/**
 * AppSumo lifetime deal: licenses bought on AppSumo unlock a lifetime
 * Prelaunch plan (Licensing API v2, https://docs.licensing.appsumo.com).
 *
 * Two inputs, both from AppSumo:
 *   - Webhook (POST /api/appsumo/webhook): purchase, activate, upgrade,
 *     downgrade, deactivate, migrate events. Signed with HMAC-SHA256 over
 *     `X-Appsumo-Timestamp + raw body`, keyed with the product's private
 *     key (APPSUMO_PRIVATE_KEY), lowercase hex in `X-Appsumo-Signature`.
 *     Events older than the last applied one for a license (by
 *     `created_at`) are ignored; duplicates are harmless.
 *   - OAuth redirect (GET /api/appsumo/redeem?code=…): the buyer clicks
 *     Activate on AppSumo, we swap the single-use code for a token, read
 *     the license key, and mint a one-hour claim token. The buyer then
 *     enters the email they use with Prelaunch (POST /api/appsumo/claim),
 *     which links the license to that email.
 *
 * Plan resolution (lib/billing.ts planForEmailAsync) asks
 * lifetimePlanForEmail: an active license linked to the email maps its
 * tier to a lifetime plan (lib/plans.ts). The better of Stripe Pro and
 * the lifetime plan wins.
 *
 * Storage mirrors lib/billing.ts: Postgres table `appsumo_licenses` when
 * DATABASE_URL is set, else a JSON file in PRELAUNCH_DATA_DIR.
 */

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { promises as fs } from "node:fs";
import { join } from "node:path";
import { dbConfigured, dbQuery } from "./db.ts";
import { lifetimePlanForTier, type Plan } from "./plans.ts";

const DATA_DIR = process.env.PRELAUNCH_DATA_DIR ?? join(process.cwd(), ".data");
const FILE = "appsumo-licenses.json";

export const TOKEN_URL = "https://appsumo.com/openid/token/";
export const LICENSE_URL = "https://appsumo.com/openid/license_key/";
/** AppSumo rejects webhook timestamps more than 5 minutes off; so do we. */
export const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;
export const CLAIM_TTL_MS = 60 * 60 * 1000;

export type AppsumoEvent =
  | "purchase"
  | "activate"
  | "deactivate"
  | "upgrade"
  | "downgrade"
  | "migrate"
  | "renewed"
  | "past_due";

export interface AppsumoWebhook {
  license_key: string;
  prev_license_key?: string;
  event: AppsumoEvent | string;
  event_timestamp?: number;
  created_at?: number;
  license_status?: "inactive" | "active" | "deactivated" | string;
  tier?: number;
  partner_plan_name?: string;
  test?: boolean;
}

export interface AppsumoLicense {
  licenseKey: string;
  /** active once activated, deactivated after a refund or deactivate. */
  status: "inactive" | "active" | "deactivated";
  tier: number;
  /** Email the buyer linked on the redeem page; null until claimed. */
  email: string | null;
  /** created_at (ms) of the last webhook applied, for ordering. */
  lastEventAt: number;
  /** One-hour token minted by the redeem redirect, cleared on claim. */
  claimToken: string | null;
  claimExpiresAt: number | null;
  updatedAt: string;
}

export function appsumoConfigured(): boolean {
  return !!process.env.APPSUMO_PRIVATE_KEY;
}

export function oauthConfigured(): boolean {
  return !!(process.env.APPSUMO_CLIENT_ID && process.env.APPSUMO_CLIENT_SECRET && process.env.APPSUMO_REDIRECT_URI);
}

// ---------------------------------------------------------------------------
// Webhook signature
// ---------------------------------------------------------------------------

export function signWebhook(timestamp: string, rawBody: string, key: string): string {
  return createHmac("sha256", key).update(timestamp + rawBody).digest("hex");
}

export type VerifyResult = { ok: true } | { ok: false; reason: string };

export function verifyWebhook(
  rawBody: string,
  timestamp: string | null,
  signature: string | null,
  key: string,
  now: number = Date.now(),
): VerifyResult {
  if (!timestamp || !/^\d{10,16}$/.test(timestamp)) return { ok: false, reason: "missing or malformed X-Appsumo-Timestamp" };
  if (!signature || !/^[0-9a-f]{64}$/i.test(signature)) return { ok: false, reason: "missing or malformed X-Appsumo-Signature" };
  if (Math.abs(now - Number(timestamp)) > MAX_CLOCK_SKEW_MS) return { ok: false, reason: "timestamp outside the 5-minute window" };
  const expected = Buffer.from(signWebhook(timestamp, rawBody, key), "hex");
  const given = Buffer.from(signature.toLowerCase(), "hex");
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return { ok: false, reason: "signature mismatch" };
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Applying events (pure)
// ---------------------------------------------------------------------------

export type ApplyResult =
  | { action: "ignore"; reason: string }
  | { action: "save"; license: AppsumoLicense; retire?: string };

/**
 * Works out the new state of a license from a webhook, without touching
 * storage. `existing` is the stored license with the same key (or, for an
 * upgrade or downgrade that issues a new key, the previous key's license,
 * whose linked email carries over).
 */
export function applyWebhook(payload: AppsumoWebhook, existing: AppsumoLicense | null, now: Date = new Date()): ApplyResult {
  if (payload.test) return { action: "ignore", reason: "test event" };
  if (!payload.license_key || typeof payload.license_key !== "string") return { action: "ignore", reason: "no license_key" };
  const createdAt = Number(payload.created_at ?? payload.event_timestamp ?? 0);
  const ordered = !["renewed", "past_due"].includes(payload.event);
  if (existing && ordered && existing.licenseKey === payload.license_key && createdAt && createdAt < existing.lastEventAt) {
    return { action: "ignore", reason: "older than the last applied event" };
  }

  const base: AppsumoLicense = existing && existing.licenseKey === payload.license_key
    ? { ...existing }
    : {
        licenseKey: payload.license_key,
        status: "inactive",
        tier: 1,
        email: existing?.email ?? null,
        lastEventAt: 0,
        claimToken: null,
        claimExpiresAt: null,
        updatedAt: now.toISOString(),
      };
  if (Number.isInteger(payload.tier) && (payload.tier as number) > 0) base.tier = payload.tier as number;
  base.lastEventAt = Math.max(base.lastEventAt, createdAt);
  base.updatedAt = now.toISOString();

  switch (payload.event) {
    case "purchase":
      // Bought, not yet activated: the license exists but unlocks nothing
      // until the buyer activates it (or AppSumo marks it active).
      base.status = payload.license_status === "active" ? "active" : base.status === "active" ? "active" : "inactive";
      break;
    case "activate":
    case "migrate":
    case "renewed":
      base.status = "active";
      break;
    case "upgrade":
    case "downgrade":
      base.status = "active";
      if (payload.prev_license_key && payload.prev_license_key !== payload.license_key) {
        return { action: "save", license: base, retire: payload.prev_license_key };
      }
      break;
    case "deactivate":
      base.status = "deactivated";
      break;
    case "past_due":
      // Subscriptions only; lifetime deals don't send it. Keep access until
      // AppSumo deactivates.
      break;
    default:
      return { action: "ignore", reason: `unknown event ${payload.event}` };
  }
  return { action: "save", license: base };
}

// ---------------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------------

async function readAll(): Promise<AppsumoLicense[]> {
  try {
    const parsed: unknown = JSON.parse(await fs.readFile(join(DATA_DIR, FILE), "utf8"));
    return Array.isArray(parsed) ? (parsed as AppsumoLicense[]) : [];
  } catch {
    return [];
  }
}

async function writeAll(all: AppsumoLicense[]): Promise<void> {
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.writeFile(join(DATA_DIR, FILE), JSON.stringify(all, null, 2));
}

export async function getLicense(licenseKey: string): Promise<AppsumoLicense | null> {
  if (dbConfigured()) {
    const rows = await dbQuery<{ data: AppsumoLicense }>(`SELECT data FROM appsumo_licenses WHERE license_key = $1`, [licenseKey]);
    return rows[0]?.data ?? null;
  }
  return (await readAll()).find((l) => l.licenseKey === licenseKey) ?? null;
}

export async function saveLicense(license: AppsumoLicense): Promise<void> {
  if (dbConfigured()) {
    await dbQuery(
      `INSERT INTO appsumo_licenses (license_key, email, claim_token, data)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (license_key) DO UPDATE SET
         email = EXCLUDED.email, claim_token = EXCLUDED.claim_token,
         data = EXCLUDED.data, updated_at = now()`,
      [license.licenseKey, license.email, license.claimToken, license],
    );
    return;
  }
  const all = await readAll();
  const i = all.findIndex((l) => l.licenseKey === license.licenseKey);
  if (i >= 0) all[i] = license;
  else all.push(license);
  await writeAll(all);
}

export async function licensesForEmail(email: string): Promise<AppsumoLicense[]> {
  const key = email.trim().toLowerCase();
  if (dbConfigured()) {
    const rows = await dbQuery<{ data: AppsumoLicense }>(`SELECT data FROM appsumo_licenses WHERE email = $1`, [key]);
    return rows.map((r) => r.data);
  }
  return (await readAll()).filter((l) => l.email === key);
}

async function licenseForClaimToken(token: string): Promise<AppsumoLicense | null> {
  if (dbConfigured()) {
    const rows = await dbQuery<{ data: AppsumoLicense }>(`SELECT data FROM appsumo_licenses WHERE claim_token = $1`, [token]);
    return rows[0]?.data ?? null;
  }
  return (await readAll()).find((l) => l.claimToken === token) ?? null;
}

/** Applies a verified webhook and stores the result. */
export async function processWebhook(payload: AppsumoWebhook, now: Date = new Date()): Promise<ApplyResult> {
  let existing = payload.license_key ? await getLicense(payload.license_key) : null;
  if (!existing && payload.prev_license_key) existing = await getLicense(payload.prev_license_key);
  const result = applyWebhook(payload, existing, now);
  if (result.action === "save") {
    await saveLicense(result.license);
    if (result.retire) {
      const old = await getLicense(result.retire);
      if (old) await saveLicense({ ...old, status: "deactivated", email: old.email, updatedAt: now.toISOString() });
    }
  }
  return result;
}

// ---------------------------------------------------------------------------
// Redeem: OAuth code → license key → claim token → email
// ---------------------------------------------------------------------------

export class RedeemError extends Error {}

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

/** Swaps the single-use OAuth code for the buyer's license key and status. */
export async function licenseKeyFromCode(code: string, fetchImpl: FetchLike = fetch): Promise<{ licenseKey: string; active: boolean }> {
  if (!oauthConfigured()) throw new RedeemError("AppSumo redemption is not configured");
  const tokenRes = await fetchImpl(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_id: process.env.APPSUMO_CLIENT_ID,
      client_secret: process.env.APPSUMO_CLIENT_SECRET,
      redirect_uri: process.env.APPSUMO_REDIRECT_URI,
      code,
      grant_type: "authorization_code",
    }),
  });
  const token = (await tokenRes.json().catch(() => null)) as { access_token?: string; error?: string } | null;
  if (!tokenRes.ok || !token?.access_token) throw new RedeemError("AppSumo didn't accept this activation link; start again from your AppSumo account");
  const licRes = await fetchImpl(`${LICENSE_URL}?access_token=${encodeURIComponent(token.access_token)}`);
  const lic = (await licRes.json().catch(() => null)) as { license_key?: string; status?: string } | null;
  if (!licRes.ok || !lic?.license_key) throw new RedeemError("couldn't read your AppSumo license");
  return { licenseKey: lic.license_key, active: lic.status === "active" };
}

/**
 * Starts a claim for a license: stores it if the webhook hasn't arrived
 * yet (as inactive until AppSumo confirms) and mints a one-hour token.
 */
export async function startClaim(licenseKey: string, opts: { active?: boolean } = {}, now: Date = new Date()): Promise<string> {
  const token = randomBytes(24).toString("base64url");
  const existing = await getLicense(licenseKey);
  const license: AppsumoLicense = existing ?? {
    licenseKey,
    status: "inactive",
    tier: 1,
    email: null,
    lastEventAt: 0,
    claimToken: null,
    claimExpiresAt: null,
    updatedAt: now.toISOString(),
  };
  // AppSumo's license API says "active" once the buyer has activated; trust
  // it unless a webhook has since deactivated the license.
  const status = license.status === "deactivated" ? "deactivated" : opts.active ? "active" : license.status;
  await saveLicense({ ...license, status, claimToken: token, claimExpiresAt: now.getTime() + CLAIM_TTL_MS, updatedAt: now.toISOString() });
  return token;
}

/** Links the license behind a claim token to an email. */
export async function finishClaim(token: string, email: string, now: Date = new Date()): Promise<AppsumoLicense> {
  if (!token) throw new RedeemError("missing claim token");
  const license = await licenseForClaimToken(token);
  if (!license || !license.claimExpiresAt || license.claimExpiresAt < now.getTime()) {
    throw new RedeemError("this activation link has expired; activate again from your AppSumo account");
  }
  const linked: AppsumoLicense = {
    ...license,
    email: email.trim().toLowerCase(),
    claimToken: null,
    claimExpiresAt: null,
    updatedAt: now.toISOString(),
  };
  await saveLicense(linked);
  return linked;
}

/** Best lifetime plan among the email's active licenses, or null. */
export async function lifetimePlanForEmail(email: string): Promise<Plan | null> {
  const active = (await licensesForEmail(email)).filter((l) => l.status === "active");
  if (!active.length) return null;
  return lifetimePlanForTier(Math.max(...active.map((l) => l.tier)));
}
