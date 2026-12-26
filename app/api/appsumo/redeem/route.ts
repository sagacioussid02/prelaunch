import { NextRequest, NextResponse } from "next/server";
import { licenseKeyFromCode, RedeemError, startClaim } from "@/lib/appsumo";
import { checkLimit, clientIp } from "@/lib/ratelimit";

/**
 * GET /api/appsumo/redeem?code=… — AppSumo's OAuth redirect URL. Set
 * APPSUMO_REDIRECT_URI to this route's public URL in the Partner Portal.
 *
 * Swaps the single-use code for the buyer's license key, mints a
 * one-hour claim token and sends the buyer to /appsumo to enter the email
 * they use with Prelaunch. Errors land on the same page with a message.
 */
export async function GET(req: NextRequest) {
  const origin = process.env.APP_URL ?? req.nextUrl.origin;
  const back = (params: Record<string, string>) =>
    NextResponse.redirect(`${origin}/appsumo?${new URLSearchParams(params).toString()}`, 303);

  const limit = await checkLimit(`appsumo-redeem:${clientIp(req.headers)}`, 20, 3600);
  if (!limit.allowed) return back({ error: "Too many tries from this network. Try again in an hour." });

  const code = req.nextUrl.searchParams.get("code");
  if (!code) return back({ error: "This link is missing its activation code. Start again from your AppSumo account." });
  try {
    const { licenseKey, active } = await licenseKeyFromCode(code);
    const token = await startClaim(licenseKey, { active });
    return back({ claim: token });
  } catch (err) {
    const message = err instanceof RedeemError ? err.message : "Something went wrong activating your license.";
    if (!(err instanceof RedeemError)) console.error("appsumo redeem failed", err);
    return back({ error: message });
  }
}
