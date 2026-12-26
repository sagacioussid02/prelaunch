import { NextRequest, NextResponse } from "next/server";
import { appsumoConfigured, processWebhook, verifyWebhook, type AppsumoWebhook } from "@/lib/appsumo";

/**
 * POST /api/appsumo/webhook — AppSumo Licensing v2 events (purchase,
 * activate, upgrade, downgrade, deactivate, migrate).
 *
 * Fail-closed like the Stripe webhook: no APPSUMO_PRIVATE_KEY → 503;
 * bad or stale signature → 401 (AppSumo's documented answer). A handled
 * event answers 200 { success: true, event } only after it is stored, as
 * AppSumo requires; a store failure answers 500 so AppSumo retries.
 * Test events from the Partner Portal are verified, then acknowledged
 * without touching any license.
 */
export async function POST(req: NextRequest) {
  const key = process.env.APPSUMO_PRIVATE_KEY;
  if (!appsumoConfigured() || !key) {
    return new NextResponse("AppSumo webhook is not configured: APPSUMO_PRIVATE_KEY is not set", { status: 503 });
  }
  const raw = await req.text();
  const verified = verifyWebhook(raw, req.headers.get("x-appsumo-timestamp"), req.headers.get("x-appsumo-signature"), key);
  if (!verified.ok) {
    return NextResponse.json({ success: false, error: verified.reason }, { status: 401 });
  }
  let payload: AppsumoWebhook;
  try {
    payload = JSON.parse(raw) as AppsumoWebhook;
  } catch {
    return NextResponse.json({ success: false, error: "body is not JSON" }, { status: 400 });
  }
  try {
    await processWebhook(payload);
  } catch (err) {
    console.error("appsumo webhook store failed", err);
    return NextResponse.json({ success: false, error: "could not save the event" }, { status: 500 });
  }
  return NextResponse.json({ success: true, event: payload.event });
}
