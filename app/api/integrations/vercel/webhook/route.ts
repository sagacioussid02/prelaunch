import { NextRequest, NextResponse } from "next/server";
import { keepAlive } from "@/lib/background";
import { startScanJob } from "@/lib/jobs";
import { checkLimit, checkScanTargetLimits, RATE_WINDOW_SECONDS } from "@/lib/ratelimit";
import { logScanRequest } from "@/lib/scanlog";
import { assertSafeHostname } from "@/lib/ssrf";
import { newScanId } from "@/lib/store";
import { verifySignature } from "@/lib/vercel/checks";
import { checksPerHour, integrationConfig } from "@/lib/vercel/config";
import { handleEvent, type FlowDeps, type WebhookEvent } from "@/lib/vercel/flow";

/**
 * POST /api/integrations/vercel/webhook — the integration's webhook URL.
 *
 * Every request must carry x-vercel-signature, the hex HMAC-SHA1 of the
 * raw body with the integration's client secret; anything else is 403 and
 * never parsed. Vercel waits 30 seconds for a 2xx, so the scan for
 * deployment.ready runs after the response (keepAlive), bounded by
 * SCAN_BUDGET_MS in lib/vercel/flow.ts and this route's maxDuration.
 *
 * A 500 makes Vercel retry; the flow treats retries as no-ops, so only a
 * failure before anything was recorded (for example Vercel refusing to
 * register the check) is answered with 500.
 */
export async function POST(req: NextRequest) {
  const cfg = integrationConfig();
  const raw = await req.text();
  if (!verifySignature(raw, req.headers.get("x-vercel-signature"), cfg.clientSecret ?? undefined)) {
    return NextResponse.json({ code: "invalid_signature", error: "signature didn't match" }, { status: 403 });
  }
  let event: WebhookEvent;
  try {
    event = JSON.parse(raw) as WebhookEvent;
  } catch {
    return new NextResponse("bad json", { status: 400 });
  }

  const origin = process.env.NEXT_PUBLIC_BASE_URL || req.nextUrl.origin;
  const deps: FlowDeps = {
    baseUrl: origin,
    newScanId,
    startScan: async (url, scanId, opts) => {
      await logScanRequest({ ip: "vercel-integration", host: new URL(url).hostname, mode: "vercel", outcome: "accepted", scanId }).catch(() => {});
      // Full mode: the installation on this Vercel project is the ownership proof.
      return startScanJob(url, "full", scanId, opts);
    },
    allowScan: async (configurationId, host) => {
      const own = await checkLimit(`vercel:${configurationId}`, checksPerHour(), RATE_WINDOW_SECONDS);
      if (!own.allowed) return false;
      return (await checkScanTargetLimits(host)).allowed;
    },
    probe: async (url, headers) => {
      // One manual-redirect GET: protection can answer 401 or redirect to vercel.com's login.
      const u = new URL(url);
      await assertSafeHostname(u.hostname);
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 10_000);
      try {
        const res = await fetch(u.origin + "/", {
          headers: { "User-Agent": "PreLaunchCheck/0.1 (Vercel deployment check)", ...headers },
          redirect: "manual",
          signal: ctrl.signal,
        });
        await res.arrayBuffer().catch(() => {});
        return { status: res.status, headers: res.headers };
      } finally {
        clearTimeout(timer);
      }
    },
  };

  try {
    const outcome = await handleEvent(event, deps);
    if (outcome.handled && outcome.done) keepAlive(outcome.done);
    return NextResponse.json(outcome.handled ? { ok: true, action: outcome.action } : { ok: true, ignored: outcome.reason });
  } catch (err) {
    console.error("vercel integration: webhook failed", event.type, String((err as Error).message ?? err));
    return new NextResponse("temporary failure", { status: 500 });
  }
}

/** Covers the deployment scan run in after() (SCAN_BUDGET_MS is 3.5 minutes). */
export const maxDuration = 300;
