# Prelaunch on AppSumo: lifetime deal

A one-time "lifetime" Prelaunch plan sold on AppSumo. Buyers get monitoring (scheduled launch-readiness scans, full scans, regression alerts) for good, sized by tier. Code: `lib/appsumo.ts`, `app/api/appsumo/*`, `app/appsumo/page.tsx`, tiers in `lib/plans.ts`.

## Tiers and proposed prices (not live)

| Tier | Monitors | Checks | Full scans | Proposed price | Compare |
| --- | --- | --- | --- | --- | --- |
| 1 | 3 | hourly | yes | $49 | 5½ months of Pro |
| 2 | 10 | hourly | yes | $99 | 11 months of Pro (Pro is 10 monitors at $9/month) |
| 3 | 25 | hourly | yes | $199 | more than Pro offers |

Why: AppSumo buyers expect a low entry tier and stacking upgrades. Tier 2 matches Pro exactly, so a lifetime buyer never gets less than a subscriber, and it pays back roughly a year of Pro up front. Tier 3 is the agency tier. Scans are passive and cheap to run, so the main cost is support time.

Plan resolution: `planForEmailAsync` in `lib/billing.ts` now takes the more generous of the Stripe/PRO_EMAILS plan and the lifetime plan linked to the email. A refund (`deactivate`) drops the email back to Free; existing monitors keep running as with any lapsed plan.

## Revenue share

From AppSumo's help article on seller revenue share (read 2026-12-26), for Radar listings: 90% to you on a sale to a first-time AppSumo buyer who came through your own Promotion Link. Other sales use tiered rates by the listing's net revenue (25% on the first $50,000, then 30%, 40% and 50% in higher bands). The article doesn't spell out which side of the split those percentages are, so confirm it in the partner agreement before you accept it. Marketplace and Select listings may differ.

## How redemption works

1. Buyer purchases on AppSumo. AppSumo sends a `purchase` webhook; the license is stored as inactive.
2. Buyer clicks Activate on AppSumo and is sent to `/api/appsumo/redeem?code=…`. Prelaunch swaps the code for a token at `https://appsumo.com/openid/token/`, reads the license key from `https://appsumo.com/openid/license_key/`, and mints a one-hour claim link.
3. Buyer lands on `/appsumo`, enters the email they use with Prelaunch, and the license is linked to that email. Monitors created with that email get the tier's limits.
4. `activate`, `upgrade`, `downgrade`, `migrate` and `deactivate` webhooks keep the license in step. An upgrade that issues a new key carries the linked email over and retires the old key.

Webhook security: HMAC-SHA256 of `X-Appsumo-Timestamp` + raw body with the product's private key, lowercase hex in `X-Appsumo-Signature`; anything else or a timestamp more than 5 minutes off gets a 401. The route answers `{ "success": true, "event": … }` only after the change is saved, as AppSumo requires. Test events from the Partner Portal are verified and acknowledged without changing any license.

## Environment variables (Vercel, production)

| Variable | Where it comes from |
| --- | --- |
| `APPSUMO_PRIVATE_KEY` | Partner Portal, your product's Redemption page (API key) |
| `APPSUMO_CLIENT_ID`, `APPSUMO_CLIENT_SECRET` | Partner Portal, OAuth keys |
| `APPSUMO_REDIRECT_URI` | `https://prelaunch-check.vercel.app/api/appsumo/redeem` (must match the Portal exactly) |

Without them the webhook answers 503 and redemption shows "not configured", so merging first is safe.

## Steps for Sidd

1. Merge the PR and let Vercel deploy.
2. Apply as an AppSumo partner and create the listing (account, partner agreement and application are yours).
3. In the Partner Portal: set the OAuth redirect URL and webhook URL (`https://prelaunch-check.vercel.app/api/appsumo/webhook`), copy the keys into the Vercel environment variables above, redeploy, then save the webhook so AppSumo sends its test events. They should all come back green.
4. Set the tiers and prices in the listing.
5. Buy or get a test code from your AppSumo contact and redeem it end to end before launch.

## Listing copy (draft)

**Name:** Prelaunch

**Tagline:** Catch launch blockers before your users do, then keep watching every deploy.

**Short description:** Prelaunch scans your live site for the things that sink a launch: exposed `.env` files, leaked source maps, missing security headers, broken pages on mobile, slow loads and SEO gaps. Turn on monitoring and it rescans on a schedule and alerts you when something regresses. Built for Vercel and Next.js apps, works on any public site.

**Highlights:**
- 13 passive checks with a grade, a ready yes/no and a one-line fix for every finding
- Real-browser checks for load, mobile layout, accessibility, performance and broken links
- Scheduled rescans (hourly) with email or webhook alerts on new blockers
- AI agent readiness: can ChatGPT, Claude and Perplexity read your site
- Shareable reports for clients and teammates

**Who it's for:** indie hackers and small teams shipping on Vercel; agencies who launch client sites and want a checklist that runs itself.

**Deal terms (proposed):** lifetime access to the Prelaunch lifetime plan for your tier, all future updates to that plan, upgrade between tiers on AppSumo any time (3 → 10 → 25 monitors), 60-day money-back guarantee per AppSumo's policy.
