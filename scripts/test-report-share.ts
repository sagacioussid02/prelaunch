/**
 * Shareable reports (issue #65): the live report offers Share, Copy link,
 * the badge embed and a plain checklist; the downloaded copy doesn't.
 *
 * No network, no packages. Run: node scripts/test-report-share.ts
 */

const { renderReportBody, renderChecklist } = await import("../lib/report.ts");
import type { Finding, ScanResult } from "../lib/checks/types.ts";

let failures = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (cond) console.log(`PASS ${name}`);
  else {
    failures++;
    console.log(`FAIL ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

const findings: Finding[] = [
  { checkId: "security-headers", severity: "blocker", title: "Missing Strict-Transport-Security (HSTS)", location: "strict-transport-security", fix: "Send HSTS." },
  { checkId: "seo-basics", severity: "warning", title: "No <title>", location: "https://shop.test/", fix: "Add a title.", fixLink: "https://example.test/docs" },
];
const result: ScanResult = {
  id: "abc123", url: "https://shop.test", mode: "passive", status: "done",
  startedAt: "2026-12-04T10:00:00Z", finishedAt: "2026-12-04T10:01:00Z",
  score: 80, grade: "B", findings, checkTimings: {},
};

{
  const md = renderChecklist(result, "https://prelaunch.test/r/abc123");
  check("checklist: heading names the domain", md.startsWith("# Pre-launch checklist: shop.test\n"));
  check("checklist: grade, score and report link", md.includes("Grade B (80/100)") && md.includes("Full report: https://prelaunch.test/r/abc123"));
  check("checklist: blockers come first, as unchecked items", md.indexOf("## Blockers") < md.indexOf("## Warnings") && md.includes("- [ ] **Missing Strict-Transport-Security (HSTS)**"));
  check("checklist: where and how to fix, with the docs link", md.includes("  - Where: https://shop.test/") && md.includes("  - Fix: Add a title. (https://example.test/docs)"));
  check("checklist: no empty sections", !md.includes("## Nice to have"));
}
{
  const html = renderReportBody(result, { baseUrl: "https://prelaunch.test", downloads: true, monitorSlot: true });
  check("web report: Share button", html.includes("data-share"));
  check("web report: copyable report link", html.includes('id="pl-share-link"') && html.includes("https://prelaunch.test/r/abc123"));
  check("web report: badge preview and Markdown embed", html.includes('src="https://prelaunch.test/api/badge/abc123.svg"') && html.includes("[![PreLaunch Check grade B](https://prelaunch.test/api/badge/abc123.svg)](https://prelaunch.test/r/abc123)"));
  check("web report: checklist copy and download", html.includes('id="pl-share-checklist"') && html.includes("/api/report/abc123?format=md"));
  check("web report: checklist text is escaped", html.includes("No &lt;title&gt;") && !html.includes("**No <title>**"));
}
{
  const html = renderReportBody(result, { baseUrl: "", downloads: true });
  check("no base URL: the client fills in the origin", html.includes("{origin}/r/abc123"));
}
{
  const html = renderReportBody(result, { baseUrl: "" });
  check("downloaded report: no share block", !html.includes("data-share") && !html.includes("pl-share-checklist"));
}

console.log(failures ? `\n${failures} failure(s)` : "\nall passed");
process.exit(failures ? 1 : 0);
