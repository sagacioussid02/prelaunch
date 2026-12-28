/**
 * Ownership proof helpers (Phase 0 step 4, ported from the local
 * prototype's lib/ownership.ts).
 *
 * Domain verification is the self-serve ownership path for monitors:
 * the owner asks for a claim token (POST /api/monitor/[id]/claim),
 * publishes it as the entire body of
 * https://<their site>/.well-known/prelaunch-check.txt, then calls
 * verify (POST /api/monitor/[id]/verify). The server fetches that file
 * through the same SSRF-guarded fetcher the scanner uses and marks the
 * monitor verified only when the body matches the token exactly.
 * Publishing a file on the site proves control of the site; knowing
 * the monitor id alone does not.
 *
 * The per-monitor deploy secret is NOT in this module: the repo model
 * predates the prototype here and is stronger — the deploy token is
 * stored as a SHA-256 hash and checked timing-safely in lib/monitor.ts
 * (verifyToken), never in plaintext. These helpers cover the claim
 * token (single-use proof, rotated on re-claim) and cron auth.
 */

import { randomBytes, timingSafeEqual } from "node:crypto";
import type { OwnershipProof } from "./checks/types.ts";

export const VERIFICATION_PATH = "/.well-known/prelaunch-check.txt";
export const VERIFICATION_TIMEOUT_MS = 10_000;

export function generateSecret(bytes = 24): string {
  return randomBytes(bytes).toString("hex");
}

/** Timing-safe string compare that fails closed on length mismatch. */
export function secretsEqual(provided: string | null, expected: string | null): boolean {
  if (!provided || !expected) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** True when the fetched well-known file body proves ownership. */
export function verificationBodyMatches(body: string, token: string): boolean {
  return body.trim() === token;
}

/**
 * Vercel cron auth: Vercel Cron sends `Authorization: Bearer <CRON_SECRET>`.
 * Fails closed when CRON_SECRET is unset — an unconfigured cron endpoint
 * must not become a free way to burn scan quota.
 */
export function cronSecretValid(provided: string | null): boolean {
  const expected = process.env.CRON_SECRET;
  if (!provided || !expected) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/* ---- Per-scan ownership proof (Supabase data exposure test) ---------- */

/** The monitor fields ownership proof needs (a StoredMonitor fits). */
export interface OwnershipCandidate {
  id: string;
  url: string;
  domainVerified?: boolean;
  verificationToken?: string | null;
}

export type OwnershipResult =
  | { ok: true; proof: OwnershipProof }
  | { ok: false; reason: string };

function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/**
 * Proves, at scan time, that whoever runs this scan controls `target`:
 * a monitor for the same origin must already be domain-verified, AND its
 * current claim token must still be the body of the site's well-known
 * file right now. The second check means a site that changed hands, or
 * whose owner took the file down, stops being treated as verified.
 * Fails closed on any fetch error.
 */
export async function proveOwnership(
  target: string,
  monitors: OwnershipCandidate[],
  fetchFile: (url: string) => Promise<{ status: number; body: string }>,
  now: () => Date = () => new Date(),
): Promise<OwnershipResult> {
  const origin = originOf(target);
  if (!origin) return { ok: false, reason: "invalid site URL" };
  const candidates = monitors.filter(
    (m) => m.domainVerified === true && !!m.verificationToken && originOf(m.url) === origin,
  );
  if (!candidates.length) return { ok: false, reason: "no domain-verified monitor for this site" };
  const fetched = new Map<string, { status: number; body: string } | null>();
  for (const m of candidates) {
    const fileUrl = `${m.url}${VERIFICATION_PATH}`;
    if (!fetched.has(fileUrl)) {
      fetched.set(fileUrl, await fetchFile(fileUrl).catch(() => null));
    }
    const res = fetched.get(fileUrl);
    if (res && res.status === 200 && verificationBodyMatches(res.body, m.verificationToken as string)) {
      return { ok: true, proof: { via: "verified-monitor", monitorId: m.id, checkedAt: now().toISOString() } };
    }
  }
  return { ok: false, reason: "the verification file no longer matches a verified monitor's claim token" };
}
