/**
 * Report copy polish (issue #66): no "prototype" footer, singular/plural
 * in the improvement plan, and each header finding explains its own risk.
 *
 * No network, no packages: renders synthetic results.
 * Run: node scripts/test-report-copy.ts
 */

const { renderReportBody } = await import("../lib/report.ts");
const { headerChecksList } = await import("../lib/checks/headers.ts");
import type { Finding, ScanContext, ScanResult } from "../lib/checks/types.ts";

let failures = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (cond) console.log(`PASS ${name}`);
  else {
    failures++;
    console.log(`FAIL ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

function result(score: number, findings: Finding[]): ScanResult {
  return {
    id: "r1", url: "https://example.test", mode: "passive", status: "done",
    startedAt: "2026-12-01T00:00:00Z", finishedAt: "2026-12-01T00:01:00Z", durationMs: 1000,
    score, grade: score >= 70 ? "C" : "D", findings, checkTimings: {},
  };
}
const w = (title: string, extra: Partial<Finding> = {}): Finding => ({
  checkId: "security-headers", severity: "warning", title, location: "x", fix: "do it", ...extra,
});

{
  const html = renderReportBody(result(65, [w("a")]), { baseUrl: "" });
  check("footer no longer says prototype", !/prototype/i.test(html));
  check("one item: 'Fixing this 1 item'", html.includes("Fixing this 1 item lifts it to 70"), html.match(/Fixing[^.]*\./)?.[0] ?? "");
  check("one item: never 'these 1 item'", !/these 1 item/.test(html));
}
{
  const html = renderReportBody(result(60, [w("a"), w("b")]), { baseUrl: "" });
  check("two items: 'Fixing these 2 items, in this order,'", html.includes("Fixing these 2 items, in this order, lifts it to 70"), html.match(/Fixing[^.]*\./)?.[0] ?? "");
}
{
  const html = renderReportBody(result(90, [w("a", { why: "Its own impact line." }), w("b")]), { baseUrl: "" });
  check("finding with its own why shows it", html.includes("Its own impact line."));
  check("finding without one falls back to the check's why", html.includes("These headers block clickjacking"));
}

// Every missing header gets a different "why".
{
  const ctx: ScanContext = { target: "https://example.test", mode: "passive", cache: new Map(), scanId: "t", screenshots: [] };
  const empty = { status: 200, headers: {}, body: "", url: "https://example.test/" };
  ctx.cache.set("https://example.test/", empty);
  ctx.cache.set("http://example.test", { status: 301, headers: {}, body: "", url: "https://example.test/" });
  const fs = await headerChecksList[0].run(ctx);
  const whys = fs.map((f) => f.why ?? "");
  check("every header finding has its own why", fs.length >= 6 && whys.every(Boolean), String(fs.length));
  check("header whys are all different", new Set(whys).size === whys.length, whys.join(" | "));
}

console.log(failures ? `\n${failures} failure(s)` : "\nall passed");
process.exit(failures ? 1 : 0);
