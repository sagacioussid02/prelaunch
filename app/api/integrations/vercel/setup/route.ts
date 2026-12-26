import { NextRequest, NextResponse } from "next/server";
import { integrationConfig, verifySetupGrant } from "@/lib/vercel/config";
import { safeNextUrl } from "@/lib/vercel/checks";
import { updateInstallSettings } from "@/lib/vercel/store";

/**
 * POST /api/integrations/vercel/setup — the setup page's form. Saves the
 * installation's two options and sends the person back to Vercel. Needs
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
  const back = safeNextUrl(next) ?? "https://vercel.com/dashboard";
  return NextResponse.redirect(back, 303);
}
