/**
 * Pure pieces of the Vercel integration: webhook signature check, the
 * check's conclusion, and what we say about it. No I/O, unit-tested in
 * scripts/test-vercel-integration.ts.
 *
 * Conclusion rules (one Prelaunch check per deployment):
 * - The scan failed or timed out → "neutral". A Prelaunch outage must
 *   never hold someone's production release.
 * - The deployment is protected and we hold no bypass → "neutral", with
 *   the reason on the report link's page.
 * - No baseline yet for the project (first run after install) → the
 *   existing blockers become the baseline: "neutral" when there are any,
 *   "succeeded" when there are none. Installing never blocks a release on
 *   issues that were already live.
 * - Otherwise → "failed" when the run has a blocker the baseline doesn't,
 *   "succeeded" when it doesn't.
 * A production run that isn't "failed" becomes the new baseline, so a
 * blocker that was let through (Force Promote) isn't reported again on
 * every deploy, and a fixed one drops out.
 */

import { createHmac, timingSafeEqual } from "node:crypto";
import type { Finding, ScanResult } from "../checks/types.ts";
import type { CheckConclusion } from "./api.ts";

export const CHECK_NAME = "Prelaunch";

/** x-vercel-signature: hex HMAC-SHA1 of the raw body with the integration's client secret. */
export function signatureFor(rawBody: string | Buffer, secret: string): string {
  return createHmac("sha1", secret).update(rawBody).digest("hex");
}

export function verifySignature(rawBody: string | Buffer, header: string | null, secret: string | undefined): boolean {
  if (!secret || !header) return false;
  const expected = Buffer.from(signatureFor(rawBody, secret));
  const provided = Buffer.from(header.trim().toLowerCase());
  return expected.length === provided.length && timingSafeEqual(expected, provided);
}

export const blockerKey = (f: Pick<Finding, "checkId" | "title">) => `${f.checkId}|${f.title}`;

export function blockerKeysOf(result: Pick<ScanResult, "findings">): string[] {
  return [...new Set(result.findings.filter((f) => f.severity === "blocker").map(blockerKey))];
}

export interface Decision {
  conclusion: CheckConclusion;
  /** Blockers on this run that the baseline doesn't have. */
  newBlockers: Array<Pick<Finding, "checkId" | "title" | "location">>;
  /** One plain sentence for the check record and the logs. */
  summary: string;
  /** True when this run should become the project's baseline. */
  setBaseline: boolean;
}

export function decide(opts: {
  result: ScanResult | null;
  baselineKeys: string[] | null;
  target: "production" | "preview";
}): Decision {
  const { result, baselineKeys, target } = opts;
  if (!result || result.status !== "done") {
    return {
      conclusion: "neutral",
      newBlockers: [],
      summary: result?.error
        ? `Prelaunch couldn't finish the scan: ${result.error}`
        : "Prelaunch couldn't finish the scan, so this check doesn't hold the deployment.",
      setBaseline: false,
    };
  }
  const blockers = result.findings.filter((f) => f.severity === "blocker");
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
  if (!baselineKeys) {
    return {
      conclusion: blockers.length ? "neutral" : "succeeded",
      newBlockers: [],
      summary: blockers.length
        ? `First Prelaunch run on this project: ${plural(blockers.length, "existing blocker")} recorded as the starting point. Later deploys fail only on new ones.`
        : `First Prelaunch run on this project: no blockers (grade ${result.grade}).`,
      setBaseline: target === "production",
    };
  }
  const known = new Set(baselineKeys);
  const seen = new Set<string>();
  const fresh = blockers.filter((f) => {
    const k = blockerKey(f);
    if (known.has(k) || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  if (fresh.length) {
    return {
      conclusion: "failed",
      newBlockers: fresh.map(({ checkId, title, location }) => ({ checkId, title, location })),
      summary: `${plural(fresh.length, "new blocker")} since the last production release: ${fresh
        .slice(0, 3)
        .map((f) => f.title)
        .join("; ")}${fresh.length > 3 ? "; …" : ""}`,
      setBaseline: false,
    };
  }
  return {
    conclusion: "succeeded",
    newBlockers: [],
    summary: blockers.length
      ? `No new blockers (grade ${result.grade}; ${plural(blockers.length, "known blocker")} still open).`
      : `No blockers (grade ${result.grade}).`,
    setBaseline: target === "production",
  };
}

/** True when a deployment answered with Vercel's Deployment Protection wall rather than the app. */
export function looksVercelProtected(status: number, headers: Headers): boolean {
  // Some protection modes redirect to Vercel's login instead of answering 401.
  if (status >= 300 && status < 400) {
    try {
      const host = new URL(headers.get("location") ?? "", "https://invalid.invalid").hostname;
      return host === "vercel.com" || host.endsWith(".vercel.com");
    } catch {
      return false;
    }
  }
  if (status !== 401 && status !== 403) return false;
  const server = (headers.get("server") ?? "").toLowerCase();
  const cookie = (headers.get("set-cookie") ?? "").toLowerCase();
  return server.includes("vercel") || cookie.includes("_vercel_sso");
}

export const PROTECTED_SUMMARY =
  "This deployment is behind Vercel Deployment Protection and Prelaunch has no bypass for it, so it wasn't scanned. Allow Prelaunch's bypass in the integration's settings, or add a Protection Bypass for Automation.";

/** Pure: only accept "next" redirects back to Vercel's own dashboard. */
export function safeNextUrl(next: string | null): string | null {
  if (!next) return null;
  try {
    const u = new URL(next);
    if (u.protocol !== "https:") return null;
    if (u.hostname !== "vercel.com" && !u.hostname.endsWith(".vercel.com")) return null;
    if (u.username || u.password) return null;
    return u.toString();
  } catch {
    return null;
  }
}

/** The check's target from the webhook's `target` (production | staging | null). */
export function targetOf(raw: unknown): "production" | "preview" {
  return raw === "production" ? "production" : "preview";
}
