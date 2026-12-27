import { NextRequest, NextResponse } from "next/server";
import { exchangeCode, VercelApiError } from "@/lib/vercel/api";
import { integrationConfig, mintSetupGrant, redirectUri } from "@/lib/vercel/config";
import { safeNextUrl } from "@/lib/vercel/checks";
import { saveInstall } from "@/lib/vercel/store";

/**
 * GET /api/integrations/vercel/callback — the integration's Redirect URL.
 *
 * Vercel sends the person here after they install Prelaunch, with
 * `code` (valid 30 minutes, usable once), `configurationId`, `teamId` and
 * `next` (where to send them back to finish). We swap the code for the
 * installation's access token, store it sealed (lib/secretbox.ts), and
 * show the setup page, which posts the person's choices and then returns
 * them to `next`. The setup page is reachable only with a signed grant
 * minted here, so knowing a configuration id is not enough to change its
 * settings.
 */
export async function GET(req: NextRequest) {
  const cfg = integrationConfig();
  if (!cfg.ready || !cfg.clientId || !cfg.clientSecret) {
    console.error("vercel integration: not configured; missing", cfg.missing.join(", "));
    return new NextResponse("The Prelaunch integration isn't configured on this server yet.", { status: 503 });
  }
  const sp = req.nextUrl.searchParams;
  const code = sp.get("code");
  const next = safeNextUrl(sp.get("next"));
  if (!code) return new NextResponse("missing code", { status: 400 });

  const origin = process.env.NEXT_PUBLIC_BASE_URL || req.nextUrl.origin;
  let install;
  try {
    install = await exchangeCode({
      code,
      redirectUri: redirectUri(origin),
      clientId: cfg.clientId,
      clientSecret: cfg.clientSecret,
    });
  } catch (err) {
    const status = err instanceof VercelApiError ? err.status : 0;
    console.error("vercel integration: code exchange failed", status);
    return new NextResponse(
      "Vercel didn't accept this install link. It may have expired: start the install again from Vercel.",
      { status: 400 },
    );
  }
  // The configuration id in the URL must match the one the code belongs to.
  const claimed = sp.get("configurationId");
  if (claimed && claimed !== install.configurationId) {
    return new NextResponse("install link doesn't match its installation", { status: 400 });
  }
  await saveInstall(install);

  const back = next ?? "https://vercel.com/dashboard";
  const grant = mintSetupGrant(cfg.clientSecret, install.configurationId, back);
  const setup = new URL("/integrations/vercel/setup", origin);
  setup.searchParams.set("configurationId", install.configurationId);
  setup.searchParams.set("next", back);
  setup.searchParams.set("grant", grant);
  return NextResponse.redirect(setup, 303);
}
