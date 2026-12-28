/**
 * Scan runner: parallel execution with per-check timeouts, plus grading.
 *
 * Grading (from the MVP spec): 100-point scale, start at 100 and subtract
 * per finding — blocker −15, warning −5, info −1, floored at 0.
 * Bands: A+ 95+, A 90+, B 80+, C 70+, D 60+, F below.
 * The report's launch verdict (lib/verdict.ts, issue #62): a complete scan
 * with zero blockers and a D or better is ready to launch, with its
 * warnings called polish; a partial one (browser checks unavailable), or an
 * F, never is.
 */

import type { Check, CheckOutcome, CheckProgress, Finding, HostPlan, OwnershipProof, PackId, PackResult, ScanContext, ScanMode, ScanResult } from "./checks/types.ts";
import { CheckNotRun } from "./checks/types.ts";
import { registry } from "./checks/index.ts";
import { closeSession, getBrowserAvailability } from "./checks/browser.ts";
import { metaFor } from "./checks/meta.ts";
import { assertSafeHostname } from "./ssrf.ts";
import { runWithOriginHeaders } from "./originheaders.ts";
import { detectStack } from "./fixes/stack.ts";

export const CHECK_TIMEOUT_MS = 15_000;
export const TOTAL_BUDGET_MS = 45_000;

const SEVERITY_PENALTY: Record<Finding["severity"], number> = {
  blocker: 15,
  warning: 5,
  info: 1,
};

export function grade(findings: Finding[]): { score: number; grade: string } {
  let score = 100;
  for (const f of findings) score -= SEVERITY_PENALTY[f.severity];
  score = Math.max(0, score);
  const grade =
    score >= 95 ? "A+" :
    score >= 90 ? "A" :
    score >= 80 ? "B" :
    score >= 70 ? "C" :
    score >= 60 ? "D" : "F";
  return { score, grade };
}

export const PACK_NAMES: Record<PackId, string> = {
  commercial: "Commercial readiness",
};

/**
 * Groups pack findings by pack and scores each pack with the same formula
 * as the launch grade. A pack appears when at least one of its checks ran,
 * even with no findings (score 100). Exported for tests.
 */
export function buildPacks(ran: Check[], findings: Finding[]): Partial<Record<PackId, PackResult>> {
  const packs: Partial<Record<PackId, PackResult>> = {};
  const rank = { blocker: 0, warning: 1, info: 2 } as const;
  for (const c of ran) {
    if (!c.pack || packs[c.pack]) continue;
    const ids = new Set(ran.filter((x) => x.pack === c.pack).map((x) => x.id));
    const list = findings
      .filter((f) => ids.has(f.checkId))
      .sort((a, b) => rank[a.severity] - rank[b.severity] || a.checkId.localeCompare(b.checkId));
    const { score, grade: letter } = grade(list);
    packs[c.pack] = { name: PACK_NAMES[c.pack], score, grade: letter, findings: list };
  }
  return packs;
}

export function normalizeUrl(input: string): string {
  let url = input.trim();
  // Only add https:// when the input has no scheme at all. Prepending it
  // to "ftp://example.com" would silently rewrite the target to the
  // unresolvable host "ftp" instead of rejecting the scheme below.
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) url = "https://" + url;
  const parsed = new URL(url);
  if (!["http:", "https:"].includes(parsed.protocol)) {
    throw new Error("Only http(s) URLs are supported");
  }
  parsed.hash = "";
  return parsed.origin + (parsed.pathname === "/" ? "" : parsed.pathname);
}

export interface RunOutcome {
  findings: Finding[];
  ms: number;
  outcome: CheckOutcome;
  reason?: string;
}

/** Runs one check with its timeout and classifies how it ended (exported for tests). */
export async function runOne(check: Check, ctx: ScanContext): Promise<RunOutcome> {
  const start = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const findings = await Promise.race([
      check.run(ctx),
      new Promise<Finding[]>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`timed out after ${Math.round((check.timeoutMs ?? CHECK_TIMEOUT_MS) / 1000)}s`)),
          check.timeoutMs ?? CHECK_TIMEOUT_MS,
        );
      }),
    ]);
    return { findings, ms: Date.now() - start, outcome: findings.length ? "issues" : "passed" };
  } catch (err) {
    const ms = Date.now() - start;
    if (err instanceof CheckNotRun) {
      return { findings: err.findings, ms, outcome: "not_run", reason: err.message };
    }
    const reason = String((err as Error)?.message ?? err);
    return {
      findings: [
        {
          checkId: check.id,
          severity: "info" as const,
          title: `Check failed to complete: ${reason}`,
          location: ctx.target,
          fix: "Re-run the scan; if it persists, the target may be blocking automated requests.",
        },
      ],
      ms,
      outcome: "failed",
      reason,
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Checks that never run in `mode` (for passive: the owner-only ones). */
export function skippedChecks(mode: ScanMode): Check[] {
  return registry.filter((c) => !c.modes.includes(mode));
}

export function initialProgress(mode: ScanMode): CheckProgress[] {
  return registry
    .filter((c) => c.modes.includes(mode))
    .map((c) => ({
      id: c.id,
      name: c.name,
      category: c.category,
      description: metaFor(c.id).looksFor,
      status: "pending" as const,
    }));
}

/**
 * Reason shown for checks that only run in site-owner ("full") scans.
 * Issue #63: it used to point at a deploy hook, but monitors run public
 * scans too, so it now says what was skipped and why, and each card
 * carries steps to check it by hand (CHECK_META[id].selfCheck).
 */
export const OWNER_ONLY_REASON =
  "Skipped in a public scan: it probes the site more deeply, so it runs only in a site-owner scan. You can check it yourself with the steps below.";

/**
 * Progress list for a scan: every check that runs in `mode`, then the
 * checks that don't, already marked "not_run" with the reason, so the
 * report shows what was and wasn't tested.
 */
export function scanProgress(mode: ScanMode): CheckProgress[] {
  const skipped: CheckProgress[] = registry
    .filter((c) => !c.modes.includes(mode))
    .map((c) => ({
      id: c.id,
      name: c.name,
      category: c.category,
      description: metaFor(c.id).looksFor,
      status: "done" as const,
      outcome: "not_run" as const,
      reason: OWNER_ONLY_REASON,
      ownerOnly: true,
      findingCount: 0,
    }));
  return [...initialProgress(mode), ...skipped];
}

export interface RunScanOptions {
  hostPlan?: HostPlan;
  /**
   * Headers sent only to the scanned origin, e.g. a Vercel deployment's
   * protection bypass (lib/originheaders.ts). Never stored in the result.
   */
  originHeaders?: Record<string, string>;
  /**
   * Ownership proof for this scan (lib/ownership.ts). Only kept in a full
   * scan; the Supabase data exposure test refuses to run without it.
   */
  ownership?: OwnershipProof;
}

export async function runScan(
  rawUrl: string,
  mode: ScanMode,
  id: string,
  onProgress?: (progress: CheckProgress[]) => void,
  opts: RunScanOptions = {},
): Promise<ScanResult> {
  const target = normalizeUrl(rawUrl);
  return runWithOriginHeaders(target, opts.originHeaders, () =>
    runScanAt(target, mode, id, onProgress, opts),
  );
}

async function runScanAt(
  target: string,
  mode: ScanMode,
  id: string,
  onProgress: ((progress: CheckProgress[]) => void) | undefined,
  opts: RunScanOptions,
): Promise<ScanResult> {
  // Fail fast on SSRF targets (loopback/metadata/private). Every individual
  // request is re-validated in cachedGet too; this gives a clean early error.
  await assertSafeHostname(new URL(target).hostname);
  const startedAt = new Date().toISOString();
  const startedMs = Date.now();
  const ctx: ScanContext = {
    target,
    mode,
    ...(opts.hostPlan ? { hostPlan: opts.hostPlan } : {}),
    // Ownership only counts in a full scan; a passive scan never carries it.
    ...(opts.ownership && mode === "full" ? { ownership: opts.ownership } : {}),
    cache: new Map(),
    scanId: id,
    screenshots: [],
  };

  const eligible = registry.filter((c) => c.modes.includes(mode));
  const progress = scanProgress(mode);
  onProgress?.(progress);
  const results = await Promise.all(
    eligible.map(async (c) => {
      const i = progress.findIndex((p) => p.id === c.id);
      progress[i].status = "running";
      onProgress?.(progress);
      const r = await runOne(c, ctx);
      const rank = { blocker: 0, warning: 1, info: 2 } as const;
      progress[i] = {
        ...progress[i],
        status: "done",
        outcome: r.outcome,
        ...(r.reason ? { reason: r.reason } : {}),
        ...(ctx.summaries?.[c.id] ? { summary: ctx.summaries[c.id] } : {}),
        ms: r.ms,
        findingCount: r.findings.length,
        worst: r.findings.sort((a, b) => rank[a.severity] - rank[b.severity])[0]?.severity,
      };
      onProgress?.(progress);
      return r;
    }),
  ).finally(() => closeSession(ctx));

  // Pack findings are scored on their own and kept out of the launch grade.
  const packOf = new Map(eligible.map((c) => [c.id, c.pack]));
  const all = results.flatMap((r) => r.findings);
  const findings = all.filter((f) => !packOf.get(f.checkId));
  const packs = buildPacks(eligible, all);
  const checkTimings: Record<string, number> = {};
  eligible.forEach((c, i) => {
    checkTimings[c.id] = results[i].ms;
  });

  // Deterministic order: blockers first, then warnings, then info.
  const rank = { blocker: 0, warning: 1, info: 2 } as const;
  findings.sort((a, b) => rank[a.severity] - rank[b.severity] || a.checkId.localeCompare(b.checkId));

  // Issue #5: when the browser could not start, the letter grade stands
  // but the result is flagged partial — the report renders a visible
  // "browser checks unavailable" banner instead of presenting a grade
  // that silently excludes every live simulation.
  let partial: string | undefined;
  if (eligible.some((c) => c.id.startsWith("sim-"))) {
    const avail = await getBrowserAvailability(ctx).catch(() => null);
    if (avail && avail.state === "unavailable") partial = avail.reason;
  }

  const { score, grade: gradeLetter } = grade(findings);
  // "Fix it for me": the fix prompts name files for the site's stack.
  const stack = detectStack(ctx.cache.get(target + "/"));
  const finishedMs = Date.now();

  return {
    id,
    url: target,
    mode,
    ...(opts.hostPlan ? { hostPlan: opts.hostPlan } : {}),
    status: "done",
    startedAt,
    finishedAt: new Date().toISOString(),
    durationMs: finishedMs - startedMs,
    score,
    grade: gradeLetter,
    ...(partial ? { partial } : {}),
    ...(ctx.forecast ? { forecast: ctx.forecast } : {}),
    ...(Object.keys(packs).length ? { packs } : {}),
    stack,
    findings,
    checkTimings,
    progress,
    screenshots: ctx.screenshots.sort(
      (a, b) => ["desktop", "tablet", "mobile"].indexOf(a.name) - ["desktop", "tablet", "mobile"].indexOf(b.name),
    ),
  };
}
