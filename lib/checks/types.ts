/**
 * PreLaunch Check — shared types for the scan engine.
 *
 * Every check implements the Check interface: an async function taking a
 * ScanContext and returning a list of Findings. Checks are registered in
 * lib/checks/index.ts so new ones plug in without touching the runner.
 *
 * Scan modes (per the revised scan-toggle stance, 2026-10-16):
 * - "passive": anonymous paste-any-URL scans. Read-only, single GETs to
 *   public resources only — no active probing of third-party sites.
 * - "full":   site-owner scans behind ownership proof (deploy-hook
 *   integration, v2). Enables the signature checks like bundle secret
 *   scanning and RLS smoke tests.
 */

import type { SurgeForecast } from "../surge/model.ts";
import type { SiteStack } from "../fixes/stack.ts";

export type Severity = "blocker" | "warning" | "info";
export type ScanMode = "passive" | "full";
/**
 * The Vercel plan the person says the site runs on (issue #61). It can't be
 * detected from outside, so it is optional: when it's missing the traffic
 * forecast doesn't assume Hobby's hard limits apply.
 */
export type HostPlan = "hobby" | "pro" | "enterprise";
export const HOST_PLANS: readonly HostPlan[] = ["hobby", "pro", "enterprise"];

/** Accepts "hobby" | "pro" | "enterprise" (any case); anything else is "not sure". */
export function parseHostPlan(value: unknown): HostPlan | undefined {
  const v = typeof value === "string" ? value.trim().toLowerCase() : "";
  return (HOST_PLANS as readonly string[]).includes(v) ? (v as HostPlan) : undefined;
}

export interface ScanContext {
  /** Normalized target origin, e.g. "https://app.example.com" */
  target: string;
  /** "passive" for anonymous scans, "full" behind ownership proof */
  mode: ScanMode;
  /** Vercel plan the person chose for this scan; undefined = not sure */
  hostPlan?: HostPlan;
  /** Shared per-scan state (fetched pages, headers) to avoid duplicate GETs */
  cache: Map<string, CachedResponse>;
  /** Scan id, used to name saved artifacts such as screenshots */
  scanId: string;
  /** Screenshots captured by browser simulations */
  screenshots: Screenshot[];
  /** Lazily-created shared headless-browser session (see lib/checks/browser.ts) */
  session?: unknown;
  /** Memoized launch-traffic measurement (see lib/surge/measure.ts) */
  surge?: unknown;
  /** Launch traffic forecast, set by the surge-forecast check and copied to the result */
  forecast?: SurgeForecast;
  /**
   * Headline figure a check measured, by check id (e.g. "Loaded in 2.1s ·
   * LCP 1.4s"). The runner copies it onto that check's progress entry so the
   * report can show numbers, not just "Passed" (issue #64).
   */
  summaries?: Record<string, string>;
  /**
   * Set only when the site's ownership was proven for this scan: a
   * domain-verified monitor for this origin whose claim token is still
   * published at /.well-known/prelaunch-check.txt (lib/ownership.ts). The
   * Supabase data exposure test refuses to run without it.
   */
  ownership?: OwnershipProof;
}

export interface OwnershipProof {
  via: "verified-monitor";
  monitorId: string;
  /** When the well-known file was re-checked (ISO time) */
  checkedAt: string;
}

export interface Screenshot {
  /** URL-safe slug, e.g. "desktop" */
  name: string;
  label: string;
  width: number;
  height: number;
}

/**
 * Whether the live-browser layer could start Chromium for this scan
 * (issue #5). `via` names the launch path that won; `reason` is the
 * human-readable summary of why every launch path failed, surfaced in
 * the report's partial banner and the sim-load finding.
 */
export type BrowserAvailability =
  | { state: "available"; via: string }
  | { state: "unavailable"; reason: string };

export interface CheckProgress {
  id: string;
  name: string;
  category: string;
  /** What this check looks for, in plain language */
  description: string;
  status: "pending" | "running" | "done";
  /**
   * How a finished check ended: "passed" (ran, no findings), "issues" (ran,
   * found something), "failed" (errored or timed out) or "not_run" (could
   * not run, e.g. no browser, or owner scans only). Older stored results
   * lack it; use checkOutcome().
   */
  outcome?: CheckOutcome;
  /** Why a check failed or did not run, in plain language */
  reason?: string;
  /**
   * True for a check skipped because it runs only in a site-owner scan
   * (issue #63). Older stored results lack it; use isOwnerOnlySkip().
   */
  ownerOnly?: boolean;
  findingCount?: number;
  worst?: Severity;
  ms?: number;
  /** Headline figure the check measured, shown on its report card (see ScanContext.summaries) */
  summary?: string;
}

export type CheckOutcome = "passed" | "issues" | "failed" | "not_run";

/** True when a progress entry is a check skipped because it needs a site-owner scan. */
export function isOwnerOnlySkip(p: CheckProgress): boolean {
  return p.outcome === "not_run" && (p.ownerOnly === true || /site-owner scan/i.test(p.reason ?? ""));
}

/** Outcome of a progress entry, derived for results stored before `outcome` existed. */
export function checkOutcome(p: CheckProgress): CheckOutcome | undefined {
  if (p.status !== "done") return undefined;
  return p.outcome ?? (p.findingCount ? "issues" : "passed");
}

/**
 * Thrown by a check that could not run (e.g. the browser never started, or
 * the page never loaded). The runner records it as "not_run" with this
 * message as the reason instead of showing the check as clean. `findings`
 * (if any) are still reported and graded.
 */
export class CheckNotRun extends Error {
  readonly findings: Finding[];
  constructor(reason: string, findings: Finding[] = []) {
    super(reason);
    this.name = "CheckNotRun";
    this.findings = findings;
  }
}

export interface CachedResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
  url: string;
}

export interface Finding {
  checkId: string;
  severity: Severity;
  /** Human-readable title, e.g. "Missing Content-Security-Policy" */
  title: string;
  /** Where it was found — URL, header name, chunk path */
  location: string;
  /** One-line fix guidance */
  fix: string;
  /** Docs link for the fix (optional) */
  fixLink?: string;
  /**
   * One-line impact of this particular finding. Optional: when absent the
   * report falls back to the check's general "why it matters" line.
   */
  why?: string;
}

/**
 * Check packs (issue: commercial and agent readiness packs). A pack is a
 * named group of checks with its own score, shown beside the launch grade
 * rather than folded into it, so adding a pack never moves an existing
 * launch grade, verdict, monitor alert or badge. Checks without a pack are
 * the core launch checks.
 */
export type PackId = "commercial";

export interface PackResult {
  /** Display name, e.g. "Commercial readiness" */
  name: string;
  /** Same 100-minus-penalties score as the launch grade, over this pack's findings only */
  score: number;
  grade: string;
  findings: Finding[];
}

export interface Check {
  id: string;
  /** Display name for the report */
  name: string;
  /** Category, e.g. "Secrets exposure" */
  category: string;
  /** Grading weight of the category (see lib/scanner.ts) */
  categoryWeight: number;
  /** Whether the check may run in passive (anonymous) mode */
  modes: ScanMode[];
  /** Override the runner's default per-check timeout (browser simulations are slower) */
  timeoutMs?: number;
  /** Pack this check belongs to; its findings are scored there, not in the launch grade */
  pack?: PackId;
  run(ctx: ScanContext): Promise<Finding[]>;
}

export interface ScanResult {
  id: string;
  url: string;
  mode: ScanMode;
  /** Vercel plan the person chose for this scan (issue #61); absent = not sure */
  hostPlan?: HostPlan;
  status: "running" | "done" | "failed";
  startedAt: string;
  finishedAt?: string;
  durationMs?: number;
  score: number;
  grade: string;
  findings: Finding[];
  /** Per-check timing for the report metadata */
  checkTimings: Record<string, number>;
  /** Live per-check progress; final state doubles as the "what we checked" list */
  progress?: CheckProgress[];
  screenshots?: Screenshot[];
  /**
   * Set when part of the scan could not run (issue #5: browser checks
   * unavailable). The grade letter is kept, but the report must present
   * the result as partial — never as a complete grade.
   */
  partial?: string;
  /** Launch traffic forecast (lib/surge/model.ts), when that check ran */
  forecast?: SurgeForecast;
  /**
   * Check packs that ran, each with its own score and findings. Their
   * findings are NOT in `findings` above and never count toward `score`,
   * `grade` or the launch verdict. Older stored results lack it.
   */
  packs?: Partial<Record<PackId, PackResult>>;
  /** What the site is built with, read from its home page (lib/fixes/stack.ts); older results lack it */
  stack?: SiteStack;
  /** Set when status is "failed" */
  error?: string;
}

import { assertSafeHostname, MAX_REDIRECT_HOPS } from "../ssrf.ts";
import { headersForUrl } from "../originheaders.ts";

/** Fetch with a hard per-request timeout.
 *
 * Redirects are followed manually (never `redirect: "follow"`) so the SSRF
 * guard re-validates every hop: a redirect from a public host to an
 * internal/metadata address is rejected instead of followed.
 */
/**
 * True for undici's network-failure TypeError ("fetch failed"), the signature
 * of a dead keep-alive socket / reset connection. Timeouts (AbortError) and
 * SSRF-guard throws are NOT retried here.
 */
function isTransientNetworkError(err: unknown): boolean {
  return (
    err instanceof TypeError &&
    /fetch failed/i.test((err as Error).message ?? "")
  );
}

export async function fetchWithTimeout(
  url: string,
  timeoutMs: number,
  init: RequestInit = {},
): Promise<Response> {
  let current = url;
  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
    const parsed = new URL(current);
    if (!["http:", "https:"].includes(parsed.protocol)) {
      throw new Error(`SSRF guard: unsupported protocol (${parsed.protocol})`);
    }
    await assertSafeHostname(parsed.hostname);

    // Headers allowed for the scanned origin only (lib/originheaders.ts),
    // decided per hop so a redirect to another origin never carries them.
    const extra = headersForUrl(current);
    let hopInit = init;
    if (Object.keys(extra).length) {
      const merged = new Headers(init.headers);
      for (const [k, v] of Object.entries(extra)) merged.set(k, v);
      hopInit = { ...init, headers: merged };
    }

    let res: Response | undefined;
    // Retry once on transient network failure: a request can race onto a
    // keep-alive socket the server/proxy just closed ("other side closed").
    // The retry opens a fresh connection. Safe — scanner only issues GETs.
    for (let attempt = 0; attempt < 2; attempt++) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      try {
        res = await fetch(current, {
          ...hopInit,
          signal: ctrl.signal,
          redirect: "manual",
        });
        break;
      } catch (err) {
        if (attempt === 0 && isTransientNetworkError(err)) continue;
        throw err;
      } finally {
        clearTimeout(timer);
      }
    }
    if (!res) throw new Error("fetch retry exhausted without a result"); // unreachable

    const location = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && location) {
      // Drain before hopping so sockets aren't leaked.
      await res.arrayBuffer().catch(() => {});
      current = new URL(location, current).toString();
      continue;
    }
    return res;
  }
  throw new Error("SSRF guard: too many redirects");
}

/** Fetch once per scan and cache the result (status, headers, text body). */
export async function cachedGet(
  ctx: ScanContext,
  url: string,
  timeoutMs = 8000,
): Promise<CachedResponse> {
  const hit = ctx.cache.get(url);
  if (hit) return hit;
  try {
    const res = await fetchWithTimeout(url, timeoutMs, {
      // Issue #7: the UA names the privacy page (what we fetch, opt-out).
      headers: {
        "User-Agent":
          "PreLaunchCheck/0.1 (pre-launch security audit; +https://prelaunch-check.vercel.app/privacy)",
      },
    });
    const headers: Record<string, string> = {};
    res.headers.forEach((v, k) => {
      headers[k.toLowerCase()] = v;
    });
    const body = await res.text().catch(() => "");
    const cached: CachedResponse = { status: res.status, headers, body, url: res.url };
    ctx.cache.set(url, cached);
    return cached;
  } catch (err) {
    const cached: CachedResponse = {
      status: 0,
      headers: {},
      body: "",
      url,
    };
    ctx.cache.set(url, cached);
    return cached;
  }
}

/** Extract <script src="..."> URLs from HTML, resolved against base. */
export function extractScriptSrcs(html: string, base: string): string[] {
  const out = new Set<string>();
  const re = /<script[^>]+src=["']([^"']+)["']/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    try {
      out.add(new URL(m[1], base).toString());
    } catch {
      /* skip unparseable */
    }
  }
  return [...out];
}

/** Extract <meta> tags as {name|property: content}. */
export function extractMetas(html: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /<meta[^>]+>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const tag = m[0];
    const name =
      tag.match(/(?:name|property)=["']([^"']+)["']/i)?.[1]?.toLowerCase();
    const content = tag.match(/content=["']([^"']*)["']/i)?.[1];
    if (name && content !== undefined) out[name] = content;
  }
  return out;
}

/** Shannon entropy — used to separate real keys from lookalikes. */
export function entropy(s: string): number {
  if (!s.length) return 0;
  const freq = new Map<string, number>();
  for (const ch of s) freq.set(ch, (freq.get(ch) ?? 0) + 1);
  let h = 0;
  for (const count of freq.values()) {
    const p = count / s.length;
    h -= p * Math.log2(p);
  }
  return h;
}
