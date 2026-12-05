/**
 * Issue #63: checks a public scan skips (owner-only) are explained, and the
 * check count reads the same on the homepage and in reports.
 *
 * A. Every owner-only check is flagged, says why it was skipped and has
 *    steps to check it by hand.
 * B. The report: a note near the top names the skipped checks, each card
 *    carries its "Check it yourself" steps, and the "checks ran" chip
 *    counts only the checks a public scan runs.
 * C. The homepage count matches the report's.
 *
 * Usage: node scripts/test-owner-only.ts
 */
import { readFileSync } from "node:fs";
import { registry } from "../lib/checks/index.ts";
import { CHECK_META } from "../lib/checks/meta.ts";
import { isOwnerOnlySkip } from "../lib/checks/types.ts";
import type { ScanResult } from "../lib/checks/types.ts";
import { initialProgress, scanProgress, skippedChecks, OWNER_ONLY_REASON } from "../lib/scanner.ts";
import { listNames, outcomeSummary, renderReportBody } from "../lib/report.ts";

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}

// --- A ------------------------------------------------------------------------
const ownerOnly = registry.filter((c) => !c.modes.includes("passive"));
check("A1 there are owner-only checks", ownerOnly.length === 4, ownerOnly.map((c) => c.id).join(", "));
check("A2 skippedChecks(passive) lists exactly them", skippedChecks("passive").map((c) => c.id).join() === ownerOnly.map((c) => c.id).join());
const progress = scanProgress("passive");
const skipped = progress.filter(isOwnerOnlySkip);
check("A3 skipped entries are flagged owner-only", skipped.length === ownerOnly.length && skipped.every((p) => p.ownerOnly === true));
check("A4 the reason no longer points at a deploy hook", !/deploy hook/i.test(OWNER_ONLY_REASON) && /public scan/.test(OWNER_ONLY_REASON));
for (const c of ownerOnly) {
  const self = CHECK_META[c.id]?.selfCheck;
  check(`A5 ${c.id} has steps to check it by hand`, !!self?.steps && self.steps.length > 40 && /^https:\/\//.test(self.link ?? ""));
}
check("A6 older stored results (no flag) are still recognised", isOwnerOnlySkip({ id: "x", name: "X", category: "c", description: "", status: "done", outcome: "not_run", reason: "Runs only in a site-owner scan (set up through a deploy hook), because it probes the site more deeply." }));
check("A7 a check skipped for another reason isn't owner-only", !isOwnerOnlySkip({ id: "x", name: "X", category: "c", description: "", status: "done", outcome: "not_run", reason: "The browser couldn't start" }));

// --- B ------------------------------------------------------------------------
const done = progress.map((p) => (p.status === "done" ? p : { ...p, status: "done" as const, outcome: "passed" as const, findingCount: 0 }));
const result: ScanResult = {
  id: "owner-only-test", url: "https://site.test", mode: "passive", status: "done",
  startedAt: new Date(0).toISOString(), finishedAt: new Date(0).toISOString(),
  score: 100, grade: "A+", findings: [], checkTimings: {}, progress: done,
};
const html = renderReportBody(result, { baseUrl: "" });
const ran = initialProgress("passive").length;
check("B1 chip counts the checks a public scan runs", html.includes(`<b>${ran}</b>of ${ran} checks ran`), (html.match(/<b>\d+<\/b>of \d+ checks ran/) ?? [""])[0]);
check("B2 a note near the top names what wasn't covered", html.indexOf("Not covered by this public scan") > -1 && html.indexOf("Not covered by this public scan") < html.indexOf("How to read this report"));
check("B2 the note names each skipped check", ownerOnly.every((c) => html.includes(c.name)));
check("B3 each skipped card says how to check it yourself", (html.match(/Check it yourself:/g) ?? []).length === ownerOnly.length);
check("B4 the note links to the check list", html.includes('href="#owner-only"') && html.includes('id="owner-only"'));
check("B5 summary names owner-only separately", outcomeSummary(done) === `${ran} passed · ${ownerOnly.length} owner-only, skipped`, outcomeSummary(done));
check("B6 a clean public scan still says ready to launch", html.includes("Ready to launch"));

// --- C ------------------------------------------------------------------------
const home = readFileSync(new URL("../app/page.tsx", import.meta.url), "utf8");
check("C1 homepage counts with initialProgress and names the owner-only checks", /checks\.length\} checks run/.test(home) && /skippedChecks\("passive"\)/.test(home));
check("C2 listNames joins with commas and 'and'", listNames(["A", "B", "C"]) === "A, B and C" && listNames(["A"]) === "A" && listNames(["A", "B"]) === "A and B");

console.log(failures ? `\n${failures} failure(s)` : "\nAll owner-only checks passed.");
process.exit(failures ? 1 : 0);
