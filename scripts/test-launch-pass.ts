/**
 * Checks for the Launch Pass pricing test and the analytics URL redaction.
 *
 * Run: node scripts/test-launch-pass.ts
 *
 * Covers, on the JSON-file backend (DATABASE_URL and Upstash/KV unset):
 * - lib/analytics.ts: report and monitor ids and query strings are
 *   stripped before a page view goes to Vercel Web Analytics.
 * - lib/launchpass.ts: price parsing (default 19, env override, junk
 *   falls back), save + dedupe per (email, price), a new price counts again.
 * - app/api/launch-pass/route.ts POST through the real handler: 201, 200
 *   duplicate, 400 bad email/source, the stored price is the server's
 *   even when the body sends one, 429 after 10 per hour from one IP.
 *
 * The Postgres path is compile-verified only (same as the waitlist test).
 */
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerAliasHooks } from "./node-alias-hooks.ts";

function assert(cond: boolean, msg: string): void {
  if (!cond) {
    console.error(`FAIL: ${msg}`);
    process.exit(1);
  }
  console.log(`ok: ${msg}`);
}

const dataDir = await fs.mkdtemp(join(tmpdir(), "prelaunch-launchpass-test-"));
process.env.PRELAUNCH_DATA_DIR = dataDir;
delete process.env.DATABASE_URL;
delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.UPSTASH_REDIS_REST_TOKEN;
delete process.env.KV_REST_API_URL;
delete process.env.KV_REST_API_TOKEN;
delete process.env.PRELAUNCH_LAUNCH_PASS_PRICE_USD;
await registerAliasHooks(dataDir);

// ---- Analytics redaction ----

const { redactAnalyticsUrl } = await import("../lib/analytics.ts");
assert(
  redactAnalyticsUrl("https://prelaunch-check.vercel.app/r/abc123def") ===
    "https://prelaunch-check.vercel.app/r/[id]",
  "report id is replaced",
);
assert(
  redactAnalyticsUrl("https://prelaunch-check.vercel.app/m/mon_9?grant=123.sig#x") ===
    "https://prelaunch-check.vercel.app/m/[id]",
  "monitor id, grant query and fragment are dropped",
);
assert(
  redactAnalyticsUrl("https://prelaunch-check.vercel.app/?billing=success") ===
    "https://prelaunch-check.vercel.app/",
  "query string dropped on the home page",
);
assert(
  redactAnalyticsUrl("https://prelaunch-check.vercel.app/privacy") ===
    "https://prelaunch-check.vercel.app/privacy",
  "plain pages unchanged",
);
assert(
  redactAnalyticsUrl("https://prelaunch-check.vercel.app/r/") ===
    "https://prelaunch-check.vercel.app/r/",
  "empty id segment left alone",
);

// ---- Price ----

const lp = await import("../lib/launchpass.ts");
assert(lp.launchPassPriceUsd() === 19, "default price is $19");
process.env.PRELAUNCH_LAUNCH_PASS_PRICE_USD = "39";
assert(lp.launchPassPriceUsd() === 39, "env switches the price to $39");
for (const junk of ["", "0", "-5", "19.5", "abc", "1000"]) {
  process.env.PRELAUNCH_LAUNCH_PASS_PRICE_USD = junk;
  assert(lp.launchPassPriceUsd() === 19, `junk price ${JSON.stringify(junk)} falls back to $19`);
}
delete process.env.PRELAUNCH_LAUNCH_PASS_PRICE_USD;

// ---- Storage ----

let r = await lp.saveLaunchPassReservation({ email: "a@example.com", priceUsd: 19, source: "landing" });
assert(r.created, "first reservation created");
r = await lp.saveLaunchPassReservation({ email: "a@example.com", priceUsd: 19, source: "report" });
assert(!r.created, "same email at same price is a duplicate");
r = await lp.saveLaunchPassReservation({
  email: "a@example.com",
  priceUsd: 39,
  source: "report",
  url: "https://example.com",
});
assert(r.created, "same email at a new price counts again");
let rows = await lp.listLaunchPassReservations();
assert(rows.length === 2, "two rows stored");
assert(rows[1]?.url === "https://example.com" && rows[1]?.source === "report", "url and source kept");
const onDisk = JSON.parse(await fs.readFile(join(dataDir, "launch-pass.json"), "utf8")) as unknown[];
assert(onDisk.length === 2, "rows persisted to launch-pass.json");

// ---- Route ----

const { NextRequest } = await import("next/server");
const { POST } = await import("../app/api/launch-pass/route.ts");

function post(body: unknown, ip = "203.0.113.7") {
  return POST(
    new NextRequest("http://localhost/api/launch-pass", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": ip },
      body: JSON.stringify(body),
    }),
  );
}

process.env.PRELAUNCH_LAUNCH_PASS_PRICE_USD = "39";
let res = await post({ email: " B@Example.com ", source: "report", url: "https://b.example", priceUsd: 1 });
assert(res.status === 201, "route: 201 on a new reservation");
let json = (await res.json()) as { already: boolean; priceUsd: number };
assert(json.priceUsd === 39 && json.already === false, "route: reports the server price");
rows = await lp.listLaunchPassReservations();
const b = rows.find((x) => x.email === "b@example.com");
assert(b?.priceUsd === 39, "route: stored price is the server's, not the body's");

res = await post({ email: "b@example.com", source: "report" });
assert(res.status === 200, "route: 200 on a duplicate");
json = (await res.json()) as { already: boolean; priceUsd: number };
assert(json.already === true, "route: duplicate says already");

res = await post({ email: "not-an-email" });
assert(res.status === 400, "route: 400 on a bad email");
res = await post({ email: "c@example.com", source: "admin" });
assert(res.status === 400, "route: 400 on a bad source");

// 4 requests from this IP so far (every POST counts, valid or not); the
// limit is 10/hour, so requests 5-10 pass and the 11th is refused.
let last = 0;
for (let i = 0; i < 7; i++) {
  last = (await post({ email: `n${i}@example.com` })).status;
}
assert(last === 429, "route: 429 after 10 requests in an hour from one IP");
res = await post({ email: "other@example.com" }, "198.51.100.9");
assert(res.status === 201, "route: another IP is not limited");

await fs.rm(dataDir, { recursive: true, force: true });
console.log("ALL PASS");
