/**
 * Who may call the MCP server (POST /api/mcp), on which tier, and how often.
 *
 * Three ways in, checked in this order:
 * - MCPize gateway: the `X-Prelaunch-Gateway-Secret` header equals
 *   PRELAUNCH_MCP_GATEWAY_SECRET. The small bridge MCPize hosts (mcpize/)
 *   adds it to every call it forwards. MCPize sells the plans, counts calls
 *   and enforces each subscriber's quota; our caps here are a safety net
 *   across all MCPize traffic, like the RapidAPI ones (lib/rapidapi.ts).
 *   A wrong secret is 403; the env var unset turns this route off (any
 *   request that presents the header is refused), so the gateway path can
 *   never be open by accident.
 *
 * A rejected Prelaunch key is not an HTTP error: MCP clients (Claude Code
 * among them) answer a 401 or 403 by starting an OAuth flow this server
 * doesn't offer, so the person would see "needs authentication" instead
 * of the reason. The route still connects such a caller, and every tool
 * call answers with the reason ("unknown or revoked Prelaunch key", "this
 * key's subscription is not active") as a tool error the agent can relay;
 * no scan runs and no quota is used. A rejected gateway secret is an
 * operator error and stays a plain 403 (503 when the gateway is off).
 * - Prelaunch key (Pro): `X-Prelaunch-Key: plk_…` or
 *   `Authorization: Bearer plk_…`. The same keys the GitHub Action uses
 *   (lib/cikeys.ts); the key's email must resolve to Pro through billing,
 *   so a lapsed subscription turns the key off without revoking it. The
 *   custom header exists because gateways in front of MCP servers often
 *   take `Authorization` for their own credential.
 * - No credentials: the free tier, limited per client IP.
 *
 * Tool access and limits per tier (hourly unless noted; all overridable
 * with PRELAUNCH_MCP_* env vars, read per call):
 *
 *   tier     quick_scan        full_scan
 *   free     10 / hour / IP    3 / day / IP
 *   pro      120 / hour / key  30 / hour / key
 *   gateway  600 / hour total  60 / hour total
 *
 * Every scan also counts against the shared per-target-host cap and a
 * global cap (lib/ratelimit.ts), exactly like the website and the API, so
 * the MCP server can't aim more traffic at one site than the website can.
 */

import { createHash, timingSafeEqual } from "node:crypto";
import { planForEmailAsync } from "./billing.ts";
import { findActiveCiKey, looksLikeCiKey } from "./cikeys.ts";
import { hashIp } from "./scanlog.ts";

export type McpTier = "free" | "pro" | "gateway";
export type McpTool = "quick_scan" | "full_scan";

export const GATEWAY_HEADER = "x-prelaunch-gateway-secret";
export const KEY_HEADER = "x-prelaunch-key";

export interface ToolLimit {
  limit: number;
  windowSeconds: number;
}

const HOUR = 3600;
const DAY = 86_400;

/** Defaults; see the table above. */
export const DEFAULT_MCP_LIMITS: Record<McpTier, Record<McpTool, ToolLimit>> = {
  free: {
    quick_scan: { limit: 10, windowSeconds: HOUR },
    full_scan: { limit: 3, windowSeconds: DAY },
  },
  pro: {
    quick_scan: { limit: 120, windowSeconds: HOUR },
    full_scan: { limit: 30, windowSeconds: HOUR },
  },
  gateway: {
    quick_scan: { limit: 600, windowSeconds: HOUR },
    full_scan: { limit: 60, windowSeconds: HOUR },
  },
};

function envInt(name: string): number | undefined {
  const n = Number(process.env[name]);
  return Number.isInteger(n) && n > 0 ? n : undefined;
}

/**
 * The limit for one tool on one tier. Env override, e.g.
 * PRELAUNCH_MCP_PRO_FULL_SCAN=50 (the window stays the default's).
 */
export function mcpToolLimit(tier: McpTier, tool: McpTool): ToolLimit {
  const base = DEFAULT_MCP_LIMITS[tier][tool];
  const override = envInt(`PRELAUNCH_MCP_${tier.toUpperCase()}_${tool.toUpperCase()}`);
  return override ? { ...base, limit: override } : base;
}

export function describeLimit(l: ToolLimit): string {
  return `${l.limit} per ${l.windowSeconds >= DAY ? "day" : "hour"}`;
}

export type McpAuth =
  | {
      ok: true;
      tier: McpTier;
      /** Rate-limit key prefix for this caller, e.g. "mcp:key:ck_…" or "mcp:ip:<hash>". */
      limitKey: string;
      /** For logs: key id, "mcpize" or "anonymous"; never a secret or a raw IP. */
      subject: string;
    }
  | { ok: false; status: 402 | 403 | 503; reason: string; credential: "key" | "gateway" };

function sha256(s: string): Buffer {
  return createHash("sha256").update(s, "utf8").digest();
}

/** Constant-time compare (hashing first makes the lengths equal). */
function secretsMatch(given: string, expected: string): boolean {
  return timingSafeEqual(sha256(given), sha256(expected));
}

/** A Prelaunch key from X-Prelaunch-Key, or from Authorization: Bearer when it is one. */
function presentedKey(headers: Headers): string | null {
  const direct = headers.get(KEY_HEADER)?.trim();
  if (direct) return direct;
  const m = /^Bearer\s+(\S+)\s*$/i.exec(headers.get("authorization") ?? "");
  return m && looksLikeCiKey(m[1]) ? m[1] : null;
}

/**
 * Resolves the caller's tier from request headers. Store errors propagate
 * so the route answers 503 rather than calling a good key bad.
 */
export async function authorizeMcpRequest(headers: Headers, ip: string): Promise<McpAuth> {
  const gatewaySecret = headers.get(GATEWAY_HEADER);
  if (gatewaySecret !== null) {
    const expected = process.env.PRELAUNCH_MCP_GATEWAY_SECRET;
    if (!expected) {
      return { ok: false, status: 503, reason: "the MCPize gateway is not enabled on this deployment", credential: "gateway" };
    }
    if (!secretsMatch(gatewaySecret, expected)) {
      return { ok: false, status: 403, reason: "invalid gateway secret", credential: "gateway" };
    }
    return { ok: true, tier: "gateway", limitKey: "mcp:gateway", subject: "mcpize" };
  }

  const key = presentedKey(headers);
  if (key !== null) {
    if (!looksLikeCiKey(key)) {
      return { ok: false, status: 403, reason: "that is not a Prelaunch key (they start with plk_)", credential: "key" };
    }
    const record = await findActiveCiKey(key);
    if (!record) return { ok: false, status: 403, reason: "unknown or revoked Prelaunch key", credential: "key" };
    const plan = await planForEmailAsync(record.email);
    if (plan.id !== "pro") {
      return {
        ok: false,
        status: 402,
        reason: "this Prelaunch key's subscription is not active; renew Pro, or remove the key to use the free tier",
        credential: "key",
      };
    }
    return { ok: true, tier: "pro", limitKey: `mcp:key:${record.id}`, subject: record.id };
  }

  // Anything else in Authorization (e.g. a gateway's own token) is ignored: free tier.
  return { ok: true, tier: "free", limitKey: `mcp:ip:${hashIp(ip)}`, subject: "anonymous" };
}
