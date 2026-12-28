/**
 * Environment for the Vercel integration. All server-side; none of these
 * are NEXT_PUBLIC.
 *
 *   VERCEL_INTEGRATION_CLIENT_ID      Integration Console → client ID (oac_…)
 *   VERCEL_INTEGRATION_CLIENT_SECRET  Integration Console → client secret;
 *                                     also signs webhooks (x-vercel-signature)
 *   PRELAUNCH_SECRETS_KEY             32 bytes (hex or base64) that seal
 *                                     installation tokens at rest
 *   VERCEL_INTEGRATION_REDIRECT_URI   optional; defaults to
 *                                     {origin}/api/integrations/vercel/callback
 *   PRELAUNCH_VERCEL_CHECKS_PER_HOUR  optional per-installation cap (30)
 *
 * Fails closed: without the client secret no webhook verifies, and
 * without the secrets key no installation is stored.
 */

import { createHmac, timingSafeEqual } from "node:crypto";
import { secretsKeyConfigured } from "../secretbox.ts";

export function integrationConfig(env: Record<string, string | undefined> = process.env) {
  const clientId = env.VERCEL_INTEGRATION_CLIENT_ID?.trim() || null;
  const clientSecret = env.VERCEL_INTEGRATION_CLIENT_SECRET?.trim() || null;
  const missing: string[] = [];
  if (!clientId) missing.push("VERCEL_INTEGRATION_CLIENT_ID");
  if (!clientSecret) missing.push("VERCEL_INTEGRATION_CLIENT_SECRET");
  if (!secretsKeyConfigured(env)) missing.push("PRELAUNCH_SECRETS_KEY");
  return { clientId, clientSecret, missing, ready: missing.length === 0 };
}

export function redirectUri(origin: string, env: Record<string, string | undefined> = process.env): string {
  return env.VERCEL_INTEGRATION_REDIRECT_URI?.trim() || `${origin}/api/integrations/vercel/callback`;
}

export const DEFAULT_CHECKS_PER_HOUR = 30;
export function checksPerHour(env: Record<string, string | undefined> = process.env): number {
  const n = Number(env.PRELAUNCH_VERCEL_CHECKS_PER_HOUR);
  return Number.isInteger(n) && n > 0 ? n : DEFAULT_CHECKS_PER_HOUR;
}

/* ---- setup grant: lets the browser that just installed set the options ---- */

export const SETUP_GRANT_TTL_SECONDS = 30 * 60;

function signSetup(secret: string, configurationId: string, next: string, exp: number): string {
  return createHmac("sha256", secret).update(`vercel-setup:${configurationId}:${next}:${exp}`).digest("base64url");
}

/** `{exp}.{sig}` bound to one installation and its return URL. */
export function mintSetupGrant(secret: string, configurationId: string, next: string, nowMs = Date.now()): string {
  const exp = Math.floor(nowMs / 1000) + SETUP_GRANT_TTL_SECONDS;
  return `${exp}.${signSetup(secret, configurationId, next, exp)}`;
}

export function verifySetupGrant(
  secret: string | null,
  configurationId: string,
  next: string,
  grant: string | null,
  nowMs = Date.now(),
): boolean {
  if (!secret || !grant) return false;
  const m = /^(\d{1,12})\.([A-Za-z0-9_-]{20,100})$/.exec(grant);
  if (!m) return false;
  const exp = Number(m[1]);
  if (exp * 1000 <= nowMs) return false;
  const expected = Buffer.from(signSetup(secret, configurationId, next, exp));
  const provided = Buffer.from(m[2]);
  return expected.length === provided.length && timingSafeEqual(expected, provided);
}
