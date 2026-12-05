import { NextRequest, NextResponse } from "next/server";
import { normalizeEmail } from "@/lib/waitlist";
import {
  launchPassPriceUsd,
  saveLaunchPassReservation,
  type LaunchPassSource,
} from "@/lib/launchpass";
import {
  checkLimit,
  clientIp,
  RATE_WINDOW_SECONDS,
  WAITLIST_SIGNUPS_PER_HOUR_PER_IP,
} from "@/lib/ratelimit";

/**
 * POST /api/launch-pass { email, source?, url? }
 *
 * Records a Launch Pass reservation for the pricing test (lib/launchpass.ts).
 * No payment, no email sent. The stored price is the server's current
 * PRELAUNCH_LAUNCH_PASS_PRICE_USD, never a value from the request, so the
 * test can't be skewed from the browser.
 *
 * Responses: 201 { already: false, priceUsd } new reservation,
 * 200 { already: true, priceUsd } same email at the same price,
 * 400 invalid email/source, 429 rate-limited (same per-IP budget as the
 * waitlist, separate counter).
 */
export async function POST(req: NextRequest) {
  const limit = await checkLimit(
    `launch-pass:${clientIp(req.headers)}`,
    WAITLIST_SIGNUPS_PER_HOUR_PER_IP,
    RATE_WINDOW_SECONDS,
  );
  if (!limit.allowed) {
    return new NextResponse("rate limit exceeded", {
      status: 429,
      headers: { "Retry-After": String(limit.retryAfterSeconds ?? RATE_WINDOW_SECONDS) },
    });
  }

  const body = (await req.json().catch(() => null)) as {
    email?: unknown;
    source?: unknown;
    url?: unknown;
  } | null;

  const email = normalizeEmail(body?.email);
  if (!email) {
    return new NextResponse("invalid email", { status: 400 });
  }
  if (body?.source !== undefined && body?.source !== "landing" && body?.source !== "report") {
    return new NextResponse("invalid source", { status: 400 });
  }
  const source: LaunchPassSource = body?.source === "report" ? "report" : "landing";
  const url =
    typeof body?.url === "string" && body.url.length > 0 && body.url.length <= 2048
      ? body.url
      : undefined;

  const priceUsd = launchPassPriceUsd();
  const { created } = await saveLaunchPassReservation({ email, priceUsd, source, url });
  return NextResponse.json(
    { ok: true, already: !created, priceUsd },
    { status: created ? 201 : 200 },
  );
}
