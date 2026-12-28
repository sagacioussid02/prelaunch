import { NextRequest, NextResponse } from "next/server";
import { integrationConfig, verifySetupGrant } from "@/lib/vercel/config";
import { safeNextUrl } from "@/lib/vercel/checks";
import { updateInstallSettings } from "@/lib/vercel/store";

/**
 * POST /api/integrations/vercel/setup — the setup page's form. Saves the
 * installation's two options and sends the person back to Vercel
 * (through a same-origin page, see app/integrations/vercel/setup/done). Needs
 * the signed grant the callback minted (30 minutes, one installation, one
 * return URL).
 */
export async function POST(req: NextRequest) {
  const cfg = integrationConfig();
  const form = await req.formData().catch(() => null);
  if (!form) return new NextResponse("bad form", { status: 400 });
  const configurationId = String(form.get("configurationId") ?? "");
  const next = String(form.get("next") ?? "");
  const grant = String(form.get("grant") ?? "");
  if (!verifySetupGrant(cfg.clientSecret, configurationId, next, grant)) {
    return new NextResponse(
      "This setup link has expired. Open Prelaunch from your Vercel integrations page to start again.",
      { status: 403 },
    );
  }
  const saved = await updateInstallSettings(configurationId, {
    blockProduction: form.get("blockProduction") === "on",
    allowBypass: form.get("allowBypass") === "on",
  });
  if (!saved) return new NextResponse("installation not found", { status: 404 });
  // Same-origin landing page: the CSP's form-action 'self' also covers the
  // redirect after a form post, so a direct 303 to vercel.com is blocked.
  const back = safeNextUrl(next) ?? "https://vercel.com/dashboard";
  const done = new URL("/integrations/vercel/setup/done", process.env.NEXT_PUBLIC_BASE_URL || req.nextUrl.origin);
  done.searchParams.set("next", back);
  return NextResponse.redirect(done, 303);
}
