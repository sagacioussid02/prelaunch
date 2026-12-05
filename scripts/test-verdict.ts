/**
 * Issue #62: one plain-language launch verdict (lib/verdict.ts) and how the
 * report shows it.
 *
 * A. The verdict matrix: blockers, partial scans, failing grades, D grades
 *    with no blockers, and clean scans.
 * B. The report puts that verdict at the top and never pairs "no blockers"
 *    with "work through the fixes before launch".
 *
 * Usage: node scripts/test-verdict.ts
 */
import { launchVerdict, LAUNCH_READY_SCORE } from "../lib/verdict.ts";
import { grade } from "../lib/scanner.ts";
import { renderReportBody } from "../lib/report.ts";
import type { Finding, ScanResult } from "../lib/checks/types.ts";

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}

// --- A. Verdict matrix -------------------------------------------------------
const base = { blockers: 0, warnings: 0, info: 0, score: 100, grade: "A+" };
{
  const v = launchVerdict({ ...base, blockers: 1, warnings: 2, score: 75, grade: "C" });
  check("A1 one blocker → not ready, singular", !v.ready && v.tone === "bad" && v.headline === "Not ready to launch: 1 blocker to fix first", v.headline);
  check("A1 says the rest is polish", /2 other items are polish/.test(v.detail ?? ""), v.detail);
}
{
  const v = launchVerdict({ ...base, blockers: 3, score: 55, grade: "F" });
  check("A2 three blockers → plural", v.headline === "Not ready to launch: 3 blockers to fix first", v.headline);
}
{
  const v = launchVerdict({ ...base, partial: "no Chromium" });
  check("A3 partial with no blockers → no verdict yet", !v.ready && v.tone === "warn" && /No launch verdict yet/.test(v.headline));
  const b = launchVerdict({ ...base, blockers: 1, score: 85, grade: "B", partial: "no Chromium" });
  check("A4 partial with a blocker → still not ready", !b.ready && b.tone === "bad");
}
{
  // Seven warnings: 65 → D. The case from the feedback.
  const findings = Array.from({ length: 7 }, () => ({ severity: "warning" })) as Finding[];
  const g = grade(findings);
  const v = launchVerdict({ ...base, warnings: 7, score: g.score, grade: g.grade });
  check("A5 no blockers, grade D → ready to launch", g.grade === "D" && v.ready && v.tone === "ok", `${g.grade} ${v.headline}`);
  check("A5 counts the polish items", v.headline === "Ready to launch 🚀 with 7 polish items", v.headline);
  check("A5 explains the D", /grade D comes from warnings/.test(v.detail ?? ""), v.detail);
}
{
  const v = launchVerdict({ ...base, warnings: 9, info: 2, score: 53, grade: "F" });
  check("A6 no blockers, grade F → not ready yet", !v.ready && v.tone === "warn" && /add up to a grade F/.test(v.headline), v.headline);
  check("A6 counts warnings and info together", /11 smaller issues/.test(v.headline), v.headline);
}
{
  const v = launchVerdict({ ...base, warnings: 1, info: 3, score: 92, grade: "A" });
  check("A7 no blockers, grade A → ready with polish", v.ready && v.headline === "Ready to launch 🚀 with 4 polish items");
  check("A7 one polish item is singular", launchVerdict({ ...base, info: 1, score: 99 }).headline === "Ready to launch 🚀 with 1 polish item");
  check("A8 nothing found → ready, nothing to fix", launchVerdict(base).headline === "Ready to launch 🚀 Nothing to fix.");
}
check("A9 a D is the lowest ready grade", LAUNCH_READY_SCORE === 60 && launchVerdict({ ...base, warnings: 8, score: 60, grade: "D" }).ready && !launchVerdict({ ...base, warnings: 9, score: 59, grade: "F" }).ready);

// --- B. Report ------------------------------------------------------------------
function result(findings: Finding[], extra: Partial<ScanResult> = {}): ScanResult {
  const g = grade(findings);
  return {
    id: "verdict-test",
    url: "https://site.test",
    mode: "passive",
    status: "done",
    startedAt: new Date(0).toISOString(),
    finishedAt: new Date(0).toISOString(),
    score: g.score,
    grade: g.grade,
    findings,
    checkTimings: {},
    ...extra,
  };
}
const f = (severity: Finding["severity"], i: number): Finding => ({ checkId: "security-headers", severity, title: `Finding ${i}`, location: "x", fix: "y" });
{
  const html = renderReportBody(result(Array.from({ length: 7 }, (_, i) => f("warning", i))), { baseUrl: "" });
  check("B1 D with no blockers: report says ready to launch", html.includes("Ready to launch 🚀 with 7 polish items"));
  check("B1 never says work through the fixes before launch", !/before launch\./.test(html.split("How to read this report")[0]) && !html.includes("Work through the fixes below before launch"));
  check("B2 the legend no longer says fix as time allows", !html.includes("Fix as time allows"));
}
{
  const html = renderReportBody(result([f("blocker", 1), f("warning", 2)]), { baseUrl: "" });
  check("B3 a blocker: report leads with not ready", html.includes("Not ready to launch: 1 blocker to fix first") && !html.includes("Ready to launch 🚀"));
}
{
  const html = renderReportBody(result([], { partial: "no Chromium" }), { baseUrl: "" });
  check("B4 partial: no verdict", html.includes("No launch verdict yet") && !html.includes("Ready to launch"));
}

console.log(failures ? `\n${failures} failure(s)` : "\nAll verdict checks passed.");
process.exit(failures ? 1 : 0);
