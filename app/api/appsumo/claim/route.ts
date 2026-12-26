import { NextRequest, NextResponse } from "next/server";
import { finishClaim, RedeemError } from "@/lib/appsumo";
import { lifetimePlanForTier, publicPlan } from "@/lib/plans";
import { checkLimit, clientIp } from "@/lib/ratelimit";
import { normalizeEmail } from "@/lib/waitlist";

/**
 * POST /api/appsumo/claim { token, email } — links the AppSumo license
 * behind a one-hour claim token (from /api/appsumo/redeem) to the email
 * the buyer uses with Prelaunch. Monitors created with that email then
 * get the lifetime plan for the license's tier.
 */
export async function POST(req: NextRequest) {
  const limit = await checkLimit(`appsumo-claim:${clientIp(req.headers)}`, 20, 3600);
  if (!limit.allowed) return new NextResponse("rate limit exceeded", { status: 429 });
  const body = (await req.json().catch(() => null)) as { token?: string; email?: string } | null;
  const email = normalizeEmail(body?.email);
  if (!email) return new NextResponse("a valid email is required", { status: 400 });
  try {
    const license = await finishClaim(String(body?.token ?? ""), email);
    return NextResponse.json({
      email: license.email,
      active: license.status === "active",
      plan: publicPlan(lifetimePlanForTier(license.tier)),
    });
  } catch (err) {
    if (err instanceof RedeemError) return new NextResponse(err.message, { status: 400 });
    console.error("appsumo claim failed", err);
    return new NextResponse("could not link the license", { status: 500 });
  }
}
