/**
 * Prelaunch as an MCP server: the tools a coding agent (Claude Code,
 * Cursor, …) calls to ask "is this deploy ready to launch?".
 *
 * Tools:
 * - quick_scan       the three passive launch-blocker checks behind the
 *                    pay-per-call API (lib/quickcheck.ts): exposed .env
 *                    files, public source maps, security headers. Seconds;
 *                    answered inline; nothing stored.
 * - full_scan        the full public scan the website runs (every passive
 *                    check, including the headless-browser page loads,
 *                    mobile layout and journeys). Stored like a website
 *                    scan, so it has a shareable report page. Waits up to
 *                    wait_seconds for the result, sending progress
 *                    notifications meanwhile; if the scan is still running
 *                    then, it answers with the scan id to poll.
 * - get_scan_result  reads a full scan by id (no scan quota used).
 * - get_fixes        "Fix it for me": a ready-to-apply fix prompt for each
 *                    finding of a full scan, written for the site's stack
 *                    (lib/fixes/prompts.ts), so the agent can fix, deploy
 *                    and run full_scan again to confirm. No scan quota used.
 *
 * Owner-only ("full" mode) checks need ownership proof and are not offered
 * here, as with the GitHub Action and the API.
 *
 * The server is built per request (stateless Streamable HTTP, see
 * app/api/mcp/route.ts) around the caller's resolved tier
 * (lib/mcpauth.ts). Every limit is checked inside the tool call, so a
 * blocked call comes back as a tool error the agent can read and relay,
 * rather than as a transport failure.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { keepAlive } from "./background.ts";
import type { ScanResult } from "./checks/types.ts";
import { checkOutcome } from "./checks/types.ts";
import { startScanJob } from "./jobs.ts";
import { describeLimit, mcpToolLimit, type McpAuth, type McpTier, type McpTool } from "./mcpauth.ts";
import { prepareTarget, QuickCheckInputError, runQuickCheck } from "./quickcheck.ts";
import { apiGlobalCallsPerHour } from "./rapidapi.ts";
import {
  checkLimit,
  checkScanTargetLimits,
  RATE_WINDOW_SECONDS,
  scanHostKey,
  SCANS_PER_HOUR_PER_HOST,
} from "./ratelimit.ts";
import { logScanRequest, type ScanRequestOutcome } from "./scanlog.ts";
import { getScanChecked } from "./scanstatus.ts";
import { siteUrl } from "./siteurl.ts";
import { newScanId } from "./store.ts";
import { launchVerdict } from "./verdict.ts";
import { buildFixes, describeFixScope, FIX_TOOLS, type FixScope, type FixTool } from "./fixes/prompts.ts";
import { describeStack } from "./fixes/stack.ts";

export const MCP_SERVER_NAME = "prelaunch";
export const MCP_SERVER_VERSION = "1.0.0";

/** Per-instance concurrency caps (same sizes as /api/v1/check and /api/scan). */
export const MAX_CONCURRENT_QUICK = 8;
export const MAX_CONCURRENT_FULL = 2;
let quickInFlight = 0;
let fullInFlight = 0;

/** How long full_scan waits for the result by default, and at most. */
export const DEFAULT_WAIT_SECONDS = 45;
export const MAX_WAIT_SECONDS = 240;
const PROGRESS_POLL_MS = 4000;

/** Status reads are cheap but still capped, per caller. */
export const SCAN_RESULT_READS_PER_HOUR = 300;

/** Findings listed inline in a full scan answer; the report page has all of them. */
const MAX_FINDINGS_INLINE = 25;

const SCAN_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface McpCallContext {
  auth: Extract<McpAuth, { ok: true }>;
  /** Client IP, only for the hashed scan log. */
  ip: string;
  /**
   * Set when the caller sent a Prelaunch key that was refused (unknown,
   * revoked, lapsed). Every tool then answers with this reason as a tool
   * error and runs nothing (see lib/mcpauth.ts for why this isn't an
   * HTTP error).
   */
  denial?: string;
}

/** Seams for tests; production uses the real scan job. */
export interface McpServerDeps {
  startFullScan?: typeof startScanJob;
  readScan?: typeof getScanChecked;
  baseUrl?: () => string;
}

const UPGRADE_HINT =
  "For more, use a Prelaunch Pro key (send it as the X-Prelaunch-Key header) or subscribe to Prelaunch on MCPize.";

function text(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value, null, 2);
}

function toolError(message: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: message }] };
}

function toolOk(summary: string, structured: Record<string, unknown>): CallToolResult {
  return {
    content: [
      { type: "text", text: summary },
      { type: "text", text: text(structured) },
    ],
    structuredContent: structured,
  };
}

function retryText(seconds?: number): string {
  if (!seconds) return "";
  return seconds >= 3600 ? ` Try again in about ${Math.ceil(seconds / 3600)} hour(s).` : ` Try again in ${Math.ceil(seconds / 60)} minute(s).`;
}

/** The caller's own quota for a tool. Returns an error result when exhausted. */
async function chargeTool(
  ctx: McpCallContext,
  tool: McpTool,
  host: string | null,
): Promise<CallToolResult | null> {
  const lim = mcpToolLimit(ctx.auth.tier, tool);
  const r = await checkLimit(`${ctx.auth.limitKey}:${tool}`, lim.limit, lim.windowSeconds);
  if (r.allowed) return null;
  await log(ctx, tool, "rate_limited_mcp", host);
  const scope = ctx.auth.tier === "gateway" ? "this server's MCPize capacity" : `the ${ctx.auth.tier} tier`;
  return toolError(
    `Limit reached: ${tool} allows ${describeLimit(lim)} on ${scope}.${retryText(r.retryAfterSeconds)}` +
      (ctx.auth.tier === "free" ? ` ${UPGRADE_HINT}` : ""),
  );
}

async function log(
  ctx: McpCallContext,
  tool: McpTool,
  outcome: ScanRequestOutcome,
  host: string | null = null,
  scanId: string | null = null,
): Promise<void> {
  await logScanRequest({ ip: ctx.ip, host, mode: `mcp-${ctx.auth.tier}-${tool}`, outcome, scanId });
}

async function quickScan(ctx: McpCallContext, rawUrl: string): Promise<CallToolResult> {
  const charged = await chargeTool(ctx, "quick_scan", null);
  if (charged) return charged;

  let target: { url: string; host: string };
  try {
    target = await prepareTarget(rawUrl);
  } catch (err) {
    await log(ctx, "quick_scan", "invalid");
    if (err instanceof QuickCheckInputError) return toolError(err.message);
    throw err;
  }

  const host = await checkLimit(`scanhost:${scanHostKey(target.host)}`, SCANS_PER_HOUR_PER_HOST, RATE_WINDOW_SECONDS);
  if (!host.allowed) {
    await log(ctx, "quick_scan", "rate_limited_host", target.host);
    return toolError(
      `This site was checked ${SCANS_PER_HOUR_PER_HOST} times in the last hour, which is the most Prelaunch allows for any one site.${retryText(host.retryAfterSeconds)}`,
    );
  }
  // Same global cap as the pay-per-call API: both run the quick checks.
  const global = await checkLimit("apiglobal", apiGlobalCallsPerHour(), RATE_WINDOW_SECONDS);
  if (!global.allowed) {
    await log(ctx, "quick_scan", "rate_limited_global", target.host);
    return toolError(`Prelaunch is at its hourly capacity for quick scans.${retryText(global.retryAfterSeconds)}`);
  }
  if (quickInFlight >= MAX_CONCURRENT_QUICK) {
    await log(ctx, "quick_scan", "busy", target.host);
    return toolError("Prelaunch is busy with other checks right now. Try again in a few seconds.");
  }

  quickInFlight++;
  try {
    const result = await runQuickCheck(target.url);
    await log(ctx, "quick_scan", "accepted", target.host);
    const s = result.summary;
    const summary =
      `${result.ready ? "No launch blockers found" : s.blockers > 0 ? `NOT ready: ${s.blockers} blocker(s)` : "No blockers, but not every check ran"} ` +
      `on ${result.url} (grade ${result.grade}, ${result.score}/100; ${s.warnings} warning(s), ${s.info} info) ` +
      `from the quick scan: exposed .env files, public source maps, security headers. ` +
      `Run full_scan for browser page loads, mobile layout, accessibility, performance, SEO and agent readiness.`;
    return toolOk(summary, { ...result, tool: "quick_scan" });
  } catch (err) {
    if (err instanceof QuickCheckInputError) {
      await log(ctx, "quick_scan", "unreachable", target.host);
      return toolError(err.message);
    }
    console.error("mcp quick_scan: unexpected error", err);
    await log(ctx, "quick_scan", "error", target.host);
    return toolError("The quick scan could not be completed. Try again.");
  } finally {
    quickInFlight--;
  }
}

/** Agent-facing shape of a stored full scan (running, failed or done). */
export function summarizeScan(scan: ScanResult, baseUrl: string): Record<string, unknown> {
  const reportUrl = `${baseUrl}/r/${encodeURIComponent(scan.id)}`;
  const base = { tool: "full_scan", scanId: scan.id, url: scan.url, status: scan.status, reportUrl };
  const progress = scan.progress ?? [];
  if (scan.status === "running") {
    const runnable = progress.filter((p) => !p.ownerOnly);
    return {
      ...base,
      checksDone: runnable.filter((p) => p.status === "done").length,
      checksTotal: runnable.length,
      next: "Call get_scan_result with this scanId in about 20 seconds.",
    };
  }
  if (scan.status === "failed") {
    return { ...base, error: scan.error ?? "The scan failed." };
  }
  const counts = {
    blockers: scan.findings.filter((f) => f.severity === "blocker").length,
    warnings: scan.findings.filter((f) => f.severity === "warning").length,
    info: scan.findings.filter((f) => f.severity === "info").length,
  };
  const verdict = launchVerdict({ ...counts, score: scan.score, grade: scan.grade, partial: scan.partial });
  return {
    ...base,
    ready: verdict.ready,
    verdict: verdict.headline,
    ...(verdict.detail ? { verdictDetail: verdict.detail } : {}),
    grade: scan.grade,
    score: scan.score,
    summary: counts,
    ...(scan.partial ? { partial: scan.partial } : {}),
    durationMs: scan.durationMs,
    findings: scan.findings.slice(0, MAX_FINDINGS_INLINE).map((f) => ({
      checkId: f.checkId,
      severity: f.severity,
      title: f.title,
      location: f.location,
      fix: f.fix,
      ...(f.fixLink ? { fixLink: f.fixLink } : {}),
    })),
    ...(scan.findings.length > MAX_FINDINGS_INLINE
      ? { moreFindings: scan.findings.length - MAX_FINDINGS_INLINE }
      : {}),
    checks: progress.map((p) => ({
      id: p.id,
      name: p.name,
      outcome: checkOutcome(p) ?? p.status,
      findings: p.findingCount ?? 0,
      ...(p.ownerOnly ? { ownerOnly: true } : {}),
    })),
    jsonUrl: `${baseUrl}/api/report/${encodeURIComponent(scan.id)}?format=json`,
  };
}

function scanSummaryLine(s: Record<string, unknown>): string {
  if (s.status === "running") {
    return `Full scan of ${s.url} is still running (${s.checksDone} of ${s.checksTotal} checks done). Call get_scan_result with scanId ${s.scanId} in about 20 seconds. Report: ${s.reportUrl}`;
  }
  if (s.status === "failed") return `Full scan of ${s.url} failed: ${s.error}`;
  const c = s.summary as { blockers: number; warnings: number; info: number };
  return `${s.verdict} for ${s.url} (grade ${s.grade}, ${s.score}/100; ${c.blockers} blocker(s), ${c.warnings} warning(s), ${c.info} info). Full report: ${s.reportUrl}`;
}

type Notify = (n: { method: "notifications/progress"; params: { progressToken: string | number; progress: number; total?: number; message?: string } }) => Promise<void>;

async function fullScan(
  ctx: McpCallContext,
  deps: Required<McpServerDeps>,
  rawUrl: string,
  waitSeconds: number,
  progressToken: string | number | undefined,
  notify: Notify,
  signal: AbortSignal,
): Promise<CallToolResult> {
  const charged = await chargeTool(ctx, "full_scan", null);
  if (charged) return charged;

  let target: { url: string; host: string };
  try {
    target = await prepareTarget(rawUrl);
  } catch (err) {
    await log(ctx, "full_scan", "invalid");
    if (err instanceof QuickCheckInputError) return toolError(err.message);
    throw err;
  }

  // Shared with the website and CI: per target host, then the global scan cap.
  const limits = await checkScanTargetLimits(target.host);
  if (!limits.allowed) {
    await log(ctx, "full_scan", limits.scope === "host" ? "rate_limited_host" : "rate_limited_global", target.host);
    return toolError(
      limits.scope === "host"
        ? `This site was scanned ${SCANS_PER_HOUR_PER_HOST} times in the last hour, which is the most Prelaunch allows for any one site.${retryText(limits.retryAfterSeconds)}`
        : `Prelaunch's scanner is at its hourly capacity.${retryText(limits.retryAfterSeconds)}`,
    );
  }
  if (fullInFlight >= MAX_CONCURRENT_FULL) {
    await log(ctx, "full_scan", "busy", target.host);
    return toolError("Prelaunch is running as many full scans as it can right now. Try again in a minute.");
  }

  const id = newScanId();
  fullInFlight++;
  let done: Promise<ScanResult | null>;
  try {
    done = (await deps.startFullScan(target.url, "passive", id)).done;
  } catch (err) {
    fullInFlight--;
    console.error("mcp full_scan: could not start", err);
    await log(ctx, "full_scan", "error", target.host);
    return toolError("The full scan could not be started. Try again.");
  }
  const tracked = done.finally(() => {
    fullInFlight--;
  });
  // Keep the scan running after the response if we stop waiting first.
  keepAlive(tracked);
  await log(ctx, "full_scan", "accepted", target.host, id);

  const deadline = Date.now() + waitSeconds * 1000;
  let finished = false;
  void tracked.then(
    () => {
      finished = true;
    },
    () => {
      finished = true;
    },
  );
  while (!finished && Date.now() < deadline && !signal.aborted) {
    const wait = Math.min(PROGRESS_POLL_MS, deadline - Date.now());
    await Promise.race([tracked.catch(() => null), new Promise((r) => setTimeout(r, wait))]);
    if (finished || progressToken === undefined) continue;
    const snap = await deps.readScan(id).catch(() => null);
    const runnable = (snap?.progress ?? []).filter((p) => !p.ownerOnly);
    if (runnable.length) {
      const doneCount = runnable.filter((p) => p.status === "done").length;
      await notify({
        method: "notifications/progress",
        params: {
          progressToken,
          progress: doneCount,
          total: runnable.length,
          message: `${doneCount} of ${runnable.length} checks done`,
        },
      }).catch(() => {});
    }
  }

  const scan = await deps.readScan(id);
  if (!scan) return toolError(`The scan ${id} could not be read back. Try get_scan_result in a moment.`);
  const s = summarizeScan(scan, deps.baseUrl());
  return toolOk(scanSummaryLine(s), s);
}

async function getScanResult(
  ctx: McpCallContext,
  deps: Required<McpServerDeps>,
  scanId: string,
): Promise<CallToolResult> {
  const r = await checkLimit(`${ctx.auth.limitKey}:get_scan_result`, SCAN_RESULT_READS_PER_HOUR, RATE_WINDOW_SECONDS);
  if (!r.allowed) return toolError(`Too many result reads this hour.${retryText(r.retryAfterSeconds)}`);
  if (!SCAN_ID_PATTERN.test(scanId)) return toolError("That is not a Prelaunch scan id.");
  const scan = await deps.readScan(scanId);
  if (!scan) return toolError("No scan with that id. Scans are kept for a limited time; run full_scan again.");
  const s = summarizeScan(scan, deps.baseUrl());
  return toolOk(scanSummaryLine(s), s);
}

async function getFixes(
  ctx: McpCallContext,
  deps: Required<McpServerDeps>,
  scanId: string,
  tool: FixTool,
  scope: FixScope,
): Promise<CallToolResult> {
  const r = await checkLimit(`${ctx.auth.limitKey}:get_fixes`, SCAN_RESULT_READS_PER_HOUR, RATE_WINDOW_SECONDS);
  if (!r.allowed) return toolError(`Too many fix requests this hour.${retryText(r.retryAfterSeconds)}`);
  if (!SCAN_ID_PATTERN.test(scanId)) return toolError("That is not a Prelaunch scan id.");
  const scan = await deps.readScan(scanId);
  if (!scan) return toolError("No scan with that id. Scans are kept for a limited time; run full_scan again.");
  if (scan.status === "running") return toolError(`The scan of ${scan.url} is still running. Call get_scan_result until it is done, then get_fixes.`);
  if (scan.status === "failed") return toolError(`The scan of ${scan.url} failed (${scan.error ?? "no reason given"}), so there is nothing to fix yet. Run full_scan again.`);
  const result = buildFixes(scan, { tool, scope });
  const reportUrl = `${deps.baseUrl()}/r/${encodeURIComponent(scan.id)}`;
  const stack = describeStack(result.stack);
  const auto = result.fixes.filter((f) => f.autoFix).length;
  const summary = result.fixes.length
    ? `${result.fixes.length} fix${result.fixes.length === 1 ? "" : "es"} for ${scan.url} (${describeFixScope(scope)})${stack ? `, written for ${stack}` : ""}. ` +
      "Apply each prompt's change, deploy, then call full_scan on the same URL to confirm the findings are gone." +
      (auto ? ` ${auto} of them can also be fixed by a pull request from Prelaunch's GitHub Action (fix-pr: true).` : "")
    : `Nothing to fix for ${scan.url} (${describeFixScope(scope)}).`;
  const { tool: fixTool, ...rest } = result;
  return toolOk(summary, { tool: "get_fixes", fixTool, ...rest, reportUrl, next: "After deploying the fixes, call full_scan on the same URL to confirm." });
}

function tierNote(tier: McpTier): string {
  const q = describeLimit(mcpToolLimit(tier, "quick_scan"));
  const f = describeLimit(mcpToolLimit(tier, "full_scan"));
  return `quick_scan ${q}, full_scan ${f}`;
}

export const SERVER_INSTRUCTIONS =
  "Prelaunch checks whether a deployed website is ready to launch. Use quick_scan after a deploy " +
  "for a fast yes/no on launch blockers (exposed .env files, public source maps, security headers). " +
  "Use full_scan before a launch or release for the full public audit, which adds headless-browser " +
  "page loads, mobile layout, accessibility, performance, broken links, SEO and AI-agent readiness, and returns a shareable report link. " +
  "After a full_scan, call get_fixes with its scanId for a fix prompt per finding, apply them, deploy and run full_scan again to confirm. " +
  "Only scan sites you own or are responsible for. Scans are read-only.";

export function createPrelaunchMcpServer(ctx: McpCallContext, deps: McpServerDeps = {}): McpServer {
  const d: Required<McpServerDeps> = {
    startFullScan: deps.startFullScan ?? startScanJob,
    readScan: deps.readScan ?? getScanChecked,
    baseUrl: deps.baseUrl ?? (() => siteUrl()),
  };
  const denied = ctx.denial
    ? `Your Prelaunch key was refused: ${ctx.denial}. No scans will run until the key is fixed or removed.`
    : null;
  const server = new McpServer(
    { name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION, title: "Prelaunch launch-readiness check" },
    {
      instructions: denied
        ? `${SERVER_INSTRUCTIONS} ${denied}`
        : `${SERVER_INSTRUCTIONS} Your tier: ${ctx.auth.tier} (${tierNote(ctx.auth.tier)}).`,
    },
  );
  const guard = <A,>(fn: (args: A, extra: any) => Promise<CallToolResult>) =>
    async (args: A, extra: any): Promise<CallToolResult> => (denied ? toolError(denied) : fn(args, extra));

  const urlArg = z
    .string()
    .min(1)
    .max(2048)
    .describe("The deployed site to check, e.g. https://my-app.vercel.app (a public URL; https:// is added if missing)");

  server.registerTool(
    "quick_scan",
    {
      title: "Quick launch check",
      description:
        "Fast launch-blocker check of a deployed site, in a few seconds: publicly readable .env files, " +
        "public JavaScript source maps, and missing security headers (CSP, HSTS, X-Frame-Options, nosniff, " +
        "Referrer-Policy, Permissions-Policy) or plain-HTTP serving. Returns ready (true when nothing blocks a " +
        "launch), a grade A+ to F, a 0-100 score and each finding with its fix. Read-only; nothing is stored.",
      inputSchema: { url: urlArg },
      annotations: { readOnlyHint: true, openWorldHint: true, idempotentHint: true },
    },
    guard(async ({ url }: { url: string }) => quickScan(ctx, url)),
  );

  server.registerTool(
    "full_scan",
    {
      title: "Full launch-readiness scan",
      description:
        "Full public launch audit of a deployed site, the same scan as Prelaunch's website: exposed .env files " +
        "and source maps, security headers, verbose error pages, headless-browser page loads, mobile and tablet " +
        "layout, accessibility basics, performance vitals, broken links, generated user journeys (forms are " +
        "never submitted), SEO basics and the 404 page, a launch-traffic forecast and AI-agent readiness. Usually takes " +
        "30 to 90 seconds. Waits up to wait_seconds for the result and sends progress notifications; if the " +
        "scan is still running then, returns status \"running\" and a scanId for get_scan_result. The result " +
        "has ready, a plain verdict, grade, score, the findings with fixes and a shareable report URL.",
      inputSchema: {
        url: urlArg,
        wait_seconds: z
          .number()
          .int()
          .min(0)
          .max(MAX_WAIT_SECONDS)
          .optional()
          .describe(`How long to wait for the result before returning a scanId to poll (default ${DEFAULT_WAIT_SECONDS}, max ${MAX_WAIT_SECONDS})`),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    guard(async ({ url, wait_seconds }: { url: string; wait_seconds?: number }, extra) =>
      fullScan(
        ctx,
        d,
        url,
        wait_seconds ?? DEFAULT_WAIT_SECONDS,
        extra._meta?.progressToken,
        extra.sendNotification as unknown as Notify,
        extra.signal,
      ),
    ),
  );

  server.registerTool(
    "get_scan_result",
    {
      title: "Get a full scan's result",
      description:
        "Reads a full scan started by full_scan, by its scanId: progress while it runs, then the verdict, " +
        "grade, findings and report URL. Does not use scan quota.",
      inputSchema: { scanId: z.string().min(1).max(64).describe("The scanId full_scan returned") },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    guard(async ({ scanId }: { scanId: string }) => getScanResult(ctx, d, scanId)),
  );

  server.registerTool(
    "get_fixes",
    {
      title: "Get fixes for a scan's findings",
      description:
        "\"Fix it for me\": for a finished full_scan, returns a ready-to-apply fix for each finding, written for the " +
        "site's stack (Next.js App or Pages Router, Vite, Nuxt, SvelteKit, Astro; Vercel, Netlify or Cloudflare; Lovable " +
        "or v0 projects): which file or setting to change, the exact header, URL or element, and how to check it worked. " +
        "Apply the changes in the user's codebase, deploy, then call full_scan on the same URL to confirm. Findings marked " +
        "autoFix can also be fixed by a pull request from Prelaunch's GitHub Action. Does not use scan quota.",
      inputSchema: {
        scanId: z.string().min(1).max(64).describe("The scanId full_scan returned"),
        tool: z
          .enum(FIX_TOOLS as unknown as [FixTool, ...FixTool[]])
          .optional()
          .describe("Which coding tool the prompts are worded for (default claude-code)"),
        scope: z
          .enum(["blocker", "warning", "all"])
          .optional()
          .describe("blocker: blockers only; warning: blockers and warnings (default); all: info items too"),
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    guard(async ({ scanId, tool, scope }: { scanId: string; tool?: FixTool; scope?: FixScope }) =>
      getFixes(ctx, d, scanId, tool ?? "claude-code", scope ?? "warning"),
    ),
  );

  return server;
}
