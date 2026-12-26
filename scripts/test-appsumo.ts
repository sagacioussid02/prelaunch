/**
 * AppSumo lifetime deal (lib/appsumo.ts, app/api/appsumo/*):
 * - webhook signature: HMAC-SHA256 over timestamp + raw body, lowercase
 *   hex, 5-minute window, tamper and wrong key rejected
 * - event handling: purchase stays inactive, activate unlocks, older
 *   events ignored, deactivate locks, upgrade with a new key carries the
 *   linked email over and retires the old key, test events change nothing
 * - redeem: OAuth code → license key (fetch faked), one-hour claim token,
 *   claim links the email once, expired tokens refused
 * - plans: tiers map to 3/10/25 monitors; planForEmailAsync picks the
 *   better of Stripe Pro and the lifetime plan
 * - routes: webhook 503 unconfigured, 401 bad signature, 200 success:true
 * JSON store only, no network. Run: node scripts/test-appsumo.ts
 */
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = await mkdtemp(join(tmpdir(), "plc-appsumo-"));
process.env.PRELAUNCH_DATA_DIR = dir;
for (const k of ["DATABASE_URL", "STRIPE_SECRET_KEY", "PRO_EMAILS", "APPSUMO_PRIVATE_KEY", "APPSUMO_CLIENT_ID", "APPSUMO_CLIENT_SECRET", "APPSUMO_REDIRECT_URI"]) delete process.env[k];

const { registerAliasHooks } = await import("./node-alias-hooks.ts");
await registerAliasHooks(dir);

const a = await import("../lib/appsumo.ts");
const plans = await import("../lib/plans.ts");
const billing = await import("../lib/billing.ts");

let failures = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (cond) console.log(`PASS ${name}`);
  else {
    failures++;
    console.log(`FAIL ${name} ${detail}`);
  }
}

// ---------- signature ----------
const KEY = "c73455d8-0f64-4354-bd64-1f454a227104";
const now = 1_767_000_000_000;
const body = JSON.stringify({ license_key: "lk-1", event: "purchase", license_status: "inactive", created_at: now - 1000, tier: 1 });
const ts = String(now);
const sig = a.signWebhook(ts, body, KEY);
check("signature: 64 lowercase hex", /^[0-9a-f]{64}$/.test(sig));
check("signature: valid accepted", a.verifyWebhook(body, ts, sig, KEY, now).ok);
check("signature: uppercase hex accepted", a.verifyWebhook(body, ts, sig.toUpperCase(), KEY, now).ok);
check("signature: tampered body rejected", !a.verifyWebhook(body.replace("purchase", "activate"), ts, sig, KEY, now).ok);
check("signature: wrong key rejected", !a.verifyWebhook(body, ts, sig, "other-key", now).ok);
check("signature: stale timestamp rejected", !a.verifyWebhook(body, ts, sig, KEY, now + 6 * 60 * 1000).ok);
check("signature: missing headers rejected", !a.verifyWebhook(body, null, sig, KEY, now).ok && !a.verifyWebhook(body, ts, null, KEY, now).ok);

// ---------- events ----------
const at = (ms: number) => new Date(ms);
let r = await a.processWebhook({ license_key: "lk-1", event: "purchase", license_status: "inactive", created_at: now - 5000, tier: 1 }, at(now));
check("purchase: stored inactive", r.action === "save" && (await a.getLicense("lk-1"))?.status === "inactive");
r = await a.processWebhook({ license_key: "lk-1", event: "activate", license_status: "active", created_at: now - 4000, tier: 1 }, at(now));
check("activate: license active", (await a.getLicense("lk-1"))?.status === "active");
r = await a.processWebhook({ license_key: "lk-1", event: "deactivate", created_at: now - 4500 }, at(now));
check("ordering: older event ignored", r.action === "ignore" && (await a.getLicense("lk-1"))?.status === "active");
r = await a.processWebhook({ license_key: "lk-1", event: "deactivate", created_at: now - 4000, test: true }, at(now));
check("test event: acknowledged, nothing changed", r.action === "ignore" && (await a.getLicense("lk-1"))?.status === "active");
r = await a.processWebhook({ license_key: "lk-1", event: "mystery", created_at: now - 3000 }, at(now));
check("unknown event ignored", r.action === "ignore");

// ---------- redeem + claim ----------
process.env.APPSUMO_CLIENT_ID = "cid";
process.env.APPSUMO_CLIENT_SECRET = "secret";
process.env.APPSUMO_REDIRECT_URI = "https://prelaunch.example/api/appsumo/redeem";
const calls: string[] = [];
const fakeFetch = async (url: string, init?: RequestInit) => {
  calls.push(url);
  if (url === a.TOKEN_URL) {
    const sent = JSON.parse(String(init?.body));
    const ok = sent.code === "good-code" && sent.grant_type === "authorization_code" && sent.redirect_uri === process.env.APPSUMO_REDIRECT_URI;
    return new Response(JSON.stringify(ok ? { access_token: "tok", token_type: "bearer" } : { error: "invalid_grant" }), { status: ok ? 200 : 400 });
  }
  if (url.startsWith(a.LICENSE_URL)) return new Response(JSON.stringify({ license_key: "lk-1", status: "active", scopes: ["read_license"] }));
  return new Response("nope", { status: 404 });
};
const got = await a.licenseKeyFromCode("good-code", fakeFetch);
check("redeem: code swapped for license key", got.licenseKey === "lk-1" && got.active && calls[1] === `${a.LICENSE_URL}?access_token=tok`);
let threw = false;
try {
  await a.licenseKeyFromCode("bad-code", fakeFetch);
} catch (e) {
  threw = e instanceof a.RedeemError;
}
check("redeem: bad code → RedeemError", threw);

const token = await a.startClaim("lk-1", { active: true }, at(now));
check("claim: token minted", token.length >= 30);
const linked = await a.finishClaim(token, " Buyer@Example.com ", at(now + 1000));
check("claim: email linked, lowercased", linked.email === "buyer@example.com");
threw = false;
try {
  await a.finishClaim(token, "thief@example.com", at(now + 2000));
} catch (e) {
  threw = e instanceof a.RedeemError;
}
check("claim: token works once", threw && (await a.getLicense("lk-1"))?.email === "buyer@example.com");
const t2 = await a.startClaim("lk-1", {}, at(now));
threw = false;
try {
  await a.finishClaim(t2, "late@example.com", at(now + a.CLAIM_TTL_MS + 1));
} catch (e) {
  threw = e instanceof a.RedeemError;
}
check("claim: expired token refused", threw);

// ---------- plans ----------
check("tiers: 1 → 3, 2 → 10, 3 → 25 monitors",
  plans.lifetimePlanForTier(1).maxMonitors === 3 && plans.lifetimePlanForTier(2).maxMonitors === 10 && plans.lifetimePlanForTier(3).maxMonitors === 25);
check("tiers: out of range clamps", plans.lifetimePlanForTier(9).maxMonitors === 25 && plans.lifetimePlanForTier(0).maxMonitors === 3);
check("tiers: hourly, full scans", plans.lifetimePlanForTier(1).minIntervalMinutes === 60 && plans.lifetimePlanForTier(1).allowFullMode);
let plan = await billing.planForEmailAsync("buyer@example.com");
check("plan: linked active tier-1 license → Lifetime Tier 1", plan.id === "lifetime" && plan.maxMonitors === 3, JSON.stringify(plan));
check("plan: unlinked email stays Free", (await billing.planForEmailAsync("someone@example.com")).id === "free");
process.env.PRO_EMAILS = "buyer@example.com";
plan = await billing.planForEmailAsync("buyer@example.com");
check("plan: Pro (10) beats Lifetime Tier 1 (3)", plan.id === "pro");
delete process.env.PRO_EMAILS;

// upgrade to a new key carries the email, retires the old key
await a.processWebhook({ license_key: "lk-2", prev_license_key: "lk-1", event: "upgrade", license_status: "active", created_at: now, tier: 3 }, at(now));
check("upgrade: new key holds the email and tier 3", (await a.getLicense("lk-2"))?.email === "buyer@example.com" && (await a.getLicense("lk-2"))?.tier === 3);
check("upgrade: old key retired", (await a.getLicense("lk-1"))?.status === "deactivated");
plan = await billing.planForEmailAsync("buyer@example.com");
check("plan: after upgrade → 25 monitors", plan.maxMonitors === 25);
await a.processWebhook({ license_key: "lk-2", event: "deactivate", license_status: "deactivated", created_at: now + 10 }, at(now));
check("deactivate (refund): back to Free", (await billing.planForEmailAsync("buyer@example.com")).id === "free");

check("limit message names the lifetime plan",
  (() => {
    const c = plans.checkCreateAllowed(plans.lifetimePlanForTier(1), { existingCount: 3, duplicate: false, mode: "passive" });
    return !c.allowed && /Lifetime Tier 1 plan allows 3 monitors/.test(c.reason);
  })());

// ---------- webhook route ----------
const { POST } = await import("../app/api/appsumo/webhook/route.ts");
const { NextRequest } = await import("next/server");
const call = (b: string, headers: Record<string, string>) =>
  POST(new NextRequest("https://prelaunch.example/api/appsumo/webhook", { method: "POST", body: b, headers }));
let res = await call(body, {});
check("route: unconfigured → 503", res.status === 503);
process.env.APPSUMO_PRIVATE_KEY = KEY;
const liveTs = String(Date.now());
const liveBody = JSON.stringify({ license_key: "lk-3", event: "activate", license_status: "active", created_at: Date.now(), tier: 2 });
res = await call(liveBody, { "x-appsumo-timestamp": liveTs, "x-appsumo-signature": "0".repeat(64) });
check("route: bad signature → 401", res.status === 401);
res = await call(liveBody, { "x-appsumo-timestamp": liveTs, "x-appsumo-signature": a.signWebhook(liveTs, liveBody, KEY) });
const json = (await res.json()) as { success?: boolean; event?: string };
check("route: signed event → 200 success:true", res.status === 200 && json.success === true && json.event === "activate");
check("route: event stored", (await a.getLicense("lk-3"))?.status === "active");

if (failures) {
  console.log(`\n${failures} FAILED`);
  process.exit(1);
}
console.log("\nall appsumo tests passed");
