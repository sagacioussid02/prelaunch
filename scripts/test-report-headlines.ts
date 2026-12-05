/**
 * Check cards lead with numbers (issue #64): the performance card shows
 * load time, LCP and CLS, and the traffic forecast card shows how many
 * visitors Hobby absorbs, the first limit and the Pro cost.
 *
 * No network, no packages. Run: node scripts/test-report-headlines.ts
 */

const { renderReportBody, forecastHeadline } = await import("../lib/report.ts");
const { perfSummary } = await import("../lib/checks/simulations.ts").catch(() => ({ perfSummary: null }));
import type { CheckProgress, ScanResult } from "../lib/checks/types.ts";
import type { SurgeForecast } from "../lib/surge/model.ts";

let failures = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (cond) console.log(`PASS ${name}`);
  else {
    failures++;
    console.log(`FAIL ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

const row = { resource: "cdnRequests", label: "CDN requests", usage: 100_000, included: 1_000_000, share: 0.1, capacityVisitors: 100_000, overageUsd: null };
const forecast = {
  inputs: {},
  graded: { plan: "hobby", visitors: 10_000, pagesPerVisitor: 2, rows: [row], capacityVisitors: 102_400, firstLimit: "cdnRequests", estimatedMonthlyUsd: 0 },
  pro: { plan: "pro", visitors: 10_000, pagesPerVisitor: 2, rows: [], capacityVisitors: null, firstLimit: null, estimatedMonthlyUsd: 20 },
  pricingAsOf: "2026-11-12", measuredAt: "2026-12-01T00:00:00Z", requests: 4,
} as unknown as SurgeForecast;

{
  const h = forecastHeadline(forecast);
  check("forecast: visitors Hobby absorbs and the first limit", h.includes("Hobby handles about 102,000 visitors (2 pages each); first limit: CDN requests"), h);
  check("forecast: Pro cost at the launch size", h.includes("10,000 visitors on Pro: about $20 a month"), h);
}
{
  const none = { ...forecast, graded: { ...forecast.graded, capacityVisitors: null, firstLimit: null } } as SurgeForecast;
  check("forecast: no limit runs out", forecastHeadline(none).startsWith("No Hobby limit runs out"), forecastHeadline(none));
}

const progress: CheckProgress[] = [
  { id: "surge-forecast", name: "Launch traffic forecast", category: "Launch traffic", description: "", status: "done", outcome: "passed", findingCount: 0 },
  { id: "sim-perf", name: "Performance vitals", category: "Live simulations", description: "", status: "done", outcome: "passed", findingCount: 0, summary: "Loaded in 2.1s · LCP 1.4s · CLS 0.02 · 1.3 MB in 42 requests" },
  { id: "seo-basics", name: "SEO basics", category: "SEO", description: "", status: "done", outcome: "passed", findingCount: 0 },
];
const result: ScanResult = {
  id: "r1", url: "https://example.test", mode: "passive", status: "done", startedAt: "2026-12-01T00:00:00Z",
  score: 100, grade: "A+", findings: [], checkTimings: {}, progress, forecast,
};
{
  const html = renderReportBody(result, { baseUrl: "" });
  check("report: forecast card shows its headline", html.includes("Hobby handles about 102,000 visitors"));
  check("report: perf card shows its numbers", html.includes("Loaded in 2.1s · LCP 1.4s · CLS 0.02"));
  check("report: a card without a figure gets no headline line", (html.match(/pl-headline"/g) ?? []).length === 2);
}
{
  const skipped = { ...result, progress: [{ ...progress[0], outcome: "not_run" as const, reason: "no site" }] };
  check("report: no forecast headline when the check didn't run", !renderReportBody(skipped, { baseUrl: "" }).includes("Hobby handles"));
}
if (perfSummary) {
  const s = perfSummary({ loadMs: 2140, lcp: 1380, cls: 0.0213, transferKB: 1300, requestCount: 42 });
  check("perfSummary formats load, LCP, CLS, size and requests", s === "Loaded in 2.1s · LCP 1.4s · CLS 0.02 · 1.3 MB in 42 requests", s);
  const noVitals = perfSummary({ loadMs: 900, lcp: null, cls: null, transferKB: 300, requestCount: 1 });
  check("perfSummary skips missing vitals", noVitals === "Loaded in 0.9s · 300 KB in 1 request", noVitals);
} else {
  console.log("SKIP perfSummary (simulations.ts needs the npm packages installed)");
}

console.log(failures ? `\n${failures} failure(s)` : "\nall passed");
process.exit(failures ? 1 : 0);
