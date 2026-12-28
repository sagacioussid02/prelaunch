# PreLaunch Check — prototype

One-click pre-launch audit for Vercel/Next.js apps: paste a URL, get a graded,
shareable report page. This is the **prototype** (goal step 3 of 5) — a working
scan engine + report renderer, tested against a deliberately vulnerable local
fixture.

## Layout

```
lib/checks/types.ts    Check/Finding types, fetch cache, HTML helpers, entropy
lib/checks/secrets.ts  client-bundle-secrets (FULL), exposed-env, sourcemap-leak
lib/checks/auth.ts     supabase-anon-exposed, unprotected-api, preview-protection (FULL)
lib/checks/supabase.ts supabase-data-exposure: which Supabase tables/buckets anyone can read (FULL + verified owner)
lib/checks/headers.ts  security headers + HTTPS enforcement (passive-safe)
lib/checks/seo.ts      title/meta/OG/robots/sitemap/favicon/404 (passive-safe)
lib/checks/agents.ts   agent readiness: bot challenges, AI agents in robots.txt, llms.txt, Markdown, JSON-LD, MCP card (passive-safe)
lib/checks/errors.ts   error-verboseness probes (passive-safe)
lib/checks/simulations.ts  live Chromium simulations: load, mobile/tablet, a11y, perf, links, generated journeys
lib/checks/browser.ts  shared Playwright session (SSRF-guarded, read-only journeys)
lib/surge/measure.ts   launch traffic forecast, step 1: CDN/host detection and per-route cache inspection (≤2 sequential GETs per route)
lib/surge/pricing.ts   launch traffic forecast: Vercel Hobby limits and Pro rates as data, with source and as-of date
lib/surge/model.ts     launch traffic forecast: per-visitor cost, usage at V visitors, capacity and Pro cost (pure)
lib/checks/surge.ts    surge-forecast check: grades the forecast at 10,000 visitors on Hobby
lib/checks/meta.ts     plain-language "what it looks for / why it matters" copy
lib/monitor.ts         deploy monitoring: baseline diff, new-blocker alerts
lib/jobs.ts            background scan job with live per-check progress
lib/cikeys.ts          Prelaunch keys for the GitHub Action (hashed, tied to an email)
lib/github-oidc.ts     GitHub Actions OIDC token verification (free tier for public repos)
lib/ciauth.ts          CI scan auth: key → paid, public-repo OIDC → free, limits
action/                the GitHub Action (action.yml, index.mjs, lib.mjs)
lib/quickcheck.ts      the 3-check quick launch check behind the pay-per-call API
lib/rapidapi.ts        RapidAPI gateway secret check + per-plan safety limits
lib/mcpserver.ts       MCP server tools (quick_scan, full_scan, get_scan_result) behind POST /api/mcp
lib/mcpauth.ts         MCP tiers: free per IP, Prelaunch Pro key, MCPize gateway secret; limits
mcpize/                bridge MCPize hosts in front of /api/mcp (mcpize.yaml, listing icon)
docs/                  RapidAPI, Apify Store and MCPize listing drafts, OpenAPI spec for POST /api/v1/check
.actor/                Apify Actor definition, input/dataset schemas, Dockerfile, Store README
apify/                 Apify Actor entry (pay per scan): input, billing loop, quick + full scans
extension/             Chrome extension (Manifest V3): scans the open tab in the browser, paid full report via ExtensionPay
lib/checks/index.ts    central registry — new checks plug in here
lib/scanner.ts         parallel runner (per-check timeout), grading
lib/report.ts          shareable report HTML + SVG badge renderer
lib/store.ts           storage: Neon Postgres + Vercel Blob when env is set, JSON files otherwise
lib/db.ts              Postgres pool/schema for scans + monitors (issue #3)
app/                   Next.js routes: landing, /r/[id] report, /api/scan, /api/badge
scripts/test-scan.ts   self-test: vulnerable local fixture + passive real-world check
scripts/scan-once.ts   CLI: node scripts/scan-once.ts <url> [--full] [--out report.html]
hidden/                test outputs (sample report)
```

## Scan modes (revised stance, 2026-10-16)

- `passive` (default, anonymous): read-only single GETs — headers, SEO,
  `.env`/sourcemap reachability, error verbosity. Safe for any URL.
- `full` (ownership proof required): bundle secret pattern-matching,
  Supabase key review, API probing. Prototype gates it behind
  `x-prelaunch-owner-token` == `PRELAUNCH_OWNER_TOKEN`; v2 replaces this
  with the Vercel deploy-hook ownership flow.

### Supabase data exposure test (full mode, verified owners only)

`supabase-data-exposure` goes one step past "an anon key is in the bundle":
with the site's own public key it tries a one-row read on each table the
page's code uses (`.from("…")`) and lists each storage bucket, then reports
which ones anyone on the internet can read.

- It runs only when the scan carries ownership proof: `/api/scan` in full
  mode re-fetches `/.well-known/prelaunch-check.txt` and requires it to match
  the claim token of a domain-verified monitor for the same origin
  (`confirmSiteOwnership` in lib/monitor.ts, `proveOwnership` in
  lib/ownership.ts). The owner token alone is not enough. Without proof the
  check shows "didn't run" and sends nothing to Supabase.
- Read-only: GET/HEAD on the Data API and storage's list call, no RPC.
  Only an anon JWT or `sb_publishable_` key is used, only to
  `https://<ref>.supabase.co`, redirects not followed.
- Keeps row counts and column names only; row values and file names are
  dropped as soon as they arrive. At most 25 tables and 10 buckets, 4
  requests at a time, 25-second budget.
- Test: `node scripts/test-supabase-exposure.ts` (fake project, no network) and
  `node scripts/test-supabase-recorded.ts` (responses recorded from a real
  hosted project on 2026-12-27, replayed).

## Live simulations

Needs Chromium: `npx playwright install chromium` (falls back to an installed
Google Chrome; skipped with an info finding if neither exists). Pages are
rendered at desktop/tablet/phone sizes, journeys are generated from the page's
real links and forms. Forms are filled but never submitted, non-GET requests
are blocked, and button clicking only runs in `full` mode.

## Launch traffic forecast

The `surge-forecast` check answers "what does launch day do to this site?".
It fetches the home page and up to five linked pages twice, one request at a
time and 2 s apart (never `/api`, auth, logout and the like), reads how the
CDN served each, and weighs a real page view from the desktop browser
snapshot. From that it works out what one visitor costs the host (CDN
requests, transfer, function runs, Active CPU, origin transfer, image
transformations) and projects it onto Vercel's plans (`lib/surge/pricing.ts`,
read 2026-11-12).

Grading always uses 10,000 visitors viewing 2 pages each, on Hobby, so scans
and monitor diffs stay comparable:

- **blocker**: a Hobby limit runs out at that size (Vercel sites only; Hobby
  can't buy more, so Vercel would limit the site for the rest of the month)
- **warning**: a limit passes 50%; a page skips the CDN because it sets or
  varies on cookies, or BYPASS; 3+ static files revalidate on every view;
  one page uses half the image transformations
- **info**: other uncached pages, cold starts, a partial forecast (no
  browser), and limit findings for sites not on Vercel

The whole forecast (per-visitor inputs, the Hobby projection and the same
launch on Pro) is stored as `forecast` on the scan result. It is an estimate
from a sample of pages: Active CPU per function run is assumed (50 ms), and
ISR, middleware and bot traffic aren't modelled. Pro costs use Vercel's
"starting at" rates after the $20 usage credit, so they are a floor.

## Check packs: Commercial readiness

A pack is a group of checks with its own score, shown in the report beside
the launch grade rather than folded into it (`Check.pack`,
`ScanResult.packs`, `buildPacks` in `lib/scanner.ts`). Pack findings never
count toward the launch score, grade or verdict, so adding a pack doesn't
move existing grades, monitor alerts or badges.

The first pack, **Commercial readiness** (`lib/checks/commercial.ts`), asks
whether a site can take money and be trusted with it. All seven checks are
passive (public GETs and DNS lookups for the site's own domain) and none is
a blocker:

| Check | Looks for |
| --- | --- |
| `commercial-pricing` | A pricing page (linked, or `/pricing`) that shows a price or free tier |
| `commercial-checkout` | A signup, trial or buy link; Stripe, Paddle, Lemon Squeezy, Gumroad, Polar or Chargebee checkouts (detected, never clicked) |
| `commercial-legal` | Terms and privacy pages that load and aren't unfilled templates; a refund policy when the site takes payments |
| `commercial-contact` | A `mailto:` link, a contact or support page, or an email address |
| `commercial-email-dns` | MX, SPF and DMARC records for the site's domain (skipped on shared hosts such as `*.vercel.app`) |
| `commercial-analytics` | A known analytics script in the page or its first six same-site bundles (info only) |
| `commercial-consent` | Cookie-setting trackers loaded with no consent tool |

A single-page app that answers 200 with the same shell on every path isn't
mistaken for having those pages: each candidate page is compared with a
bogus-path response, and link-based checks report "didn't run" when the
home page has almost no links without JavaScript.

The website report shows the pack as its own section. The JSON report
carries it as `packs.commercial`; the GitHub Action comment, MCP tools and
API summaries don't mention it yet.

## Deploy monitoring

On a report page, "Enable monitoring" returns a deploy-hook URL
(`/api/monitor/{id}/deploy?token=…`, shown once) plus a dashboard at `/m/{id}`.
Point a Vercel "Deployment Ready" webhook or a CI step at the hook. The first
audit is the baseline; later audits record and alert (optional Slack/Discord
webhook) only on blockers that were not in the previous run. Alerts are
rate-limited to one audit per monitor per minute.

Monitoring v2 adds two channels on top. **Email:** create a monitor with an
`email` and regressions — new blockers, or a score drop of 10+ points vs the
previous run — are emailed via Resend (`RESEND_API_KEY` + `NOTIFY_FROM`;
without them the alert is recorded as "queued" and nothing is sent). Each
incident emails once: the regression set is hashed, repeats are deduped, and
a healthy run re-arms the alert. **Scheduled runs:** once a monitor's domain
is verified (claim/verify endpoints), `/api/cron/run-monitors` (Bearer
`CRON_SECRET`, fails closed when unset) re-audits on the monitor's cadence
(`intervalMinutes`, default daily). Unverified or disabled monitors are never
run on a schedule.

**Schedules on Vercel's free Hobby plan:** Hobby allows only daily crons, so
`vercel.json` runs `/api/cron/run-monitors` once a day (06:00 UTC, a
fallback) and `/api/cron/retention` once a day (04:30 UTC). The GitHub
Actions workflow `.github/workflows/run-monitors.yml` adds a run every 6
hours (00:17, 06:17, 12:17, 18:17 UTC). It needs the repo secret
`CRON_SECRET` (same value as on Vercel) and `PRELAUNCH_URL` (the production
URL, as a repo variable or secret). `PRELAUNCH_URL` lives only in GitHub:
the app never reads it, so the Vercel project doesn't need it. Until both
are set the workflow skips with a warning. Give `PRELAUNCH_URL` the final `https://` address: an `http://` or
scheme-less value is upgraded to `https://` with a warning, and a redirect
fails the run and names where it points rather than being followed. Monitors with a shorter cadence (Pro's hourly) therefore run at most
every 6 hours. The endpoint only starts monitors that are due, so the
two triggers never double-run one; a monitor may run up to 30% of its
interval (at most 45 minutes) early, so a trigger that fires a little
earlier than the last one doesn't skip it. On the daily fallback alone, a
daily monitor can occasionally skip a day, because Hobby crons fire anywhere
in their hour. `vercel.json` also turns on Fluid
compute, which gives Hobby functions the 300s `maxDuration` the scan routes
use. GitHub pauses scheduled workflows after 60 days without repository
activity; re-enable it from the Actions tab if that happens.

**Plan limits:** when a monitor is created with an `email`, the owner is
on the Free plan (1 active monitor, passive scans, daily cadence minimum)
unless they hold Pro — Pro allows 10 monitors,
full-mode scans, and hourly cadence. Duplicates return 409; plan-cap and
full-mode-on-Free rejections return 402 with an upgrade hint, and a
cadence below the plan minimum is raised to it (noted in the response).
Limits gate creation only; runs, webhooks, and verification are never
plan-gated.

**Billing:** Pro is sold as a Stripe subscription (APIs only for now —
the landing-page upgrade UI is a later step). `POST /api/billing/checkout`
starts a hosted Checkout session for the Pro price (`STRIPE_PRICE_ID_PRO`,
suggested $9/mo), `POST /api/billing/portal` opens the Stripe Billing
Portal for the stored customer, `GET /api/billing/status?email=` reports
the resolved plan, and `POST /api/billing/webhook` (signature-verified,
fail-closed) syncs subscription state into the store. Plan resolution
reads the stored subscription first — active/trialing/past_due is Pro —
and falls back to the `PRO_EMAILS` list for manual grants. With no
Stripe keys set, billing is off (checkout/portal 503) and nothing
changes for Free users.

## GitHub Action

`action/` is a GitHub Action that scans a PR's preview deployment and
comments the result on the PR (usage: [action/README.md](action/README.md)).
It calls `POST /api/ci/scan`, then polls the same `GET /api/scan/{id}` and
`GET /api/report/{id}?format=json` endpoints the website uses.

- **Free tier, public repositories:** the Action sends a GitHub Actions
  OIDC token (audience `prelaunch`). `lib/github-oidc.ts` verifies it
  against GitHub's published keys and reads `repository_visibility`, which
  the workflow can't forge. Private or internal → 402.
- **Paid tier, any repository:** `Authorization: Bearer plk_…`. Keys
  (`lib/cikeys.ts`) are stored as SHA-256 hashes and belong to an email;
  the key scans only while that email resolves to Pro through billing, so
  a lapsed subscription turns it off without revoking it. Issue, list and
  revoke them with `node scripts/ci-key.ts issue <email> [label]`
  (`DATABASE_URL` set to write to production).
- **Limits (`lib/ciauth.ts`, `app/api/ci/scan/route.ts`):** 20 CI scans an
  hour per public repository, 60 per key (`PRELAUNCH_CI_SCANS_PER_HOUR_FREE`
  / `_PAID`), keyed on the credential instead of the IP because hosted
  runners share IPs. The per-host and global caps and the SSRF guard apply
  to CI scans unchanged, and `/api/scan` keeps its own limits. CI scans are
  passive on both tiers.

## Pay-per-call API (RapidAPI)

`POST /api/v1/check { "url": "https://example.com" }` runs three passive
checks inline and answers with a grade, a `ready` flag and the findings,
usually in a few seconds: exposed `.env` files, public sourcemaps with
original source, and missing security headers / plain-HTTP serving
(`lib/quickcheck.ts`). Same runner, timeouts, SSRF guard and grading as a
report; nothing is stored. It's meant to be sold through RapidAPI
(listing draft: [docs/rapidapi-listing.md](docs/rapidapi-listing.md),
spec: [docs/rapidapi-openapi.yaml](docs/rapidapi-openapi.yaml)).

- **Auth:** the `X-RapidAPI-Proxy-Secret` header RapidAPI adds must equal
  `RAPIDAPI_PROXY_SECRET`. Unset → every call is 503 (fail closed), so the
  endpoint is off until that env var is set.
- **Limits:** RapidAPI enforces each plan's quota; ours are a safety net.
  Per RapidAPI user per hour by `X-RapidAPI-Subscription` (BASIC 20, PRO
  120, ULTRA 400, MEGA/CUSTOM 1000), the shared 10/hour per-target-host cap
  (same counter as `/api/scan`), and a global API cap
  (`PRELAUNCH_API_CALLS_PER_HOUR`, default 1000) kept apart from the
  website's. Usernames are hashed in limiter keys and never logged.

## MCP server (coding agents, MCPize)

`POST /api/mcp` is a Model Context Protocol server (Streamable HTTP,
stateless) so a coding agent such as Claude Code or Cursor can check a
deploy itself (`lib/mcpserver.ts`, `app/api/mcp/route.ts`):

- `quick_scan { url }`: the three quick checks above, inline, in seconds.
- `full_scan { url, wait_seconds? }`: the full public scan the website runs
  (browser checks included), stored with a report link. Waits up to
  `wait_seconds` (default 45, max 240) and sends progress notifications;
  if the scan is still running it returns a `scanId`.
- `get_scan_result { scanId }`: reads a full scan; no scan quota used.
- `get_fixes { scanId, tool?, scope? }`: "Fix it for me". A ready-to-apply
  fix prompt per finding, written for the site's stack and for `tool`
  (`claude-code` by default, `cursor`, `lovable`, `v0`); `scope` is
  `blocker`, `warning` (default: blockers and warnings) or `all`. The agent
  applies them, deploys and calls `full_scan` again. No scan quota used.

Tiers (`lib/mcpauth.ts`; every number overridable with
`PRELAUNCH_MCP_<TIER>_<TOOL>`, e.g. `PRELAUNCH_MCP_PRO_FULL_SCAN=50`):

| Tier | How | quick_scan | full_scan |
|------|-----|-----------|-----------|
| free | no credentials, per IP | 10/hour | 3/day |
| pro | `X-Prelaunch-Key: plk_…` (or `Authorization: Bearer plk_…`), the GitHub Action's keys, Pro required | 120/hour per key | 30/hour per key |
| gateway | `X-Prelaunch-Gateway-Secret` = `PRELAUNCH_MCP_GATEWAY_SECRET` (MCPize) | 600/hour total | 60/hour total |

A refused key (unknown, revoked, lapsed Pro) still connects, and every tool
answers with the reason, because MCP clients turn a 401/403 into an OAuth
prompt that hides it. Limits come back as tool errors the agent can relay.
Every scan also counts against the shared per-host cap, the global caps and
the SSRF guard, like the website and the API.

```bash
claude mcp add --transport http prelaunch https://prelaunch-check.vercel.app/api/mcp \
  --header "X-Prelaunch-Key: plk_…"   # leave the header out for the free tier
```

For MCPize, `mcpize/` holds a small bridge MCPize hosts: its gateway sells
the plans and checks subscribers' keys, and the bridge forwards to
`/api/mcp` with the gateway secret. Listing copy, pricing and setup:
[docs/mcpize-listing.md](docs/mcpize-listing.md). Tests:
`node scripts/test-mcp.ts`; smoke test a deployment:
`node scripts/smoke-mcp.ts <mcp-url> <site> [--key plk_…] [--full]`.

## Apify Store Actor (pay per scan)

Live on the Apify Store: [whispery_artemisia/prelaunchapi](https://apify.com/whispery_artemisia/prelaunchapi).
The same scans as an [Apify](https://apify.com) Actor that charges per
finished scan (pay per event): `quick` runs the three quick-check tests,
`full` runs every anonymous check, including the browser simulations and
screenshots. Up to 100 URLs per run; invalid, private or unreachable URLs
get an error item and aren't charged; scans stop at the run's spending
limit. Definition in `.actor/`, code in `apify/` (it bundles `lib/` with
esbuild into the Playwright image). Prices ($0.03 per quick scan, $0.09 per full scan) and publishing steps:
[docs/apify-listing.md](docs/apify-listing.md).

## Chrome extension (Prelaunch for Chrome)

A Manifest V3 extension in `extension/` that checks the site in the open
tab from the user's own browser. It runs Prelaunch's own fetch-only
passive checks and grading (`lib/checks`, `lib/scanner.ts`), bundled with
esbuild; three server-only modules (check registry, headless browser, SSRF
guard) are swapped for browser stand-ins in `extension/src/shims`. Because
requests come from the user's browser, it can check what the hosted
scanner can't reach: localhost, Vercel previews behind Vercel
Authentication, and staging sites behind a login. Nothing is sent to
Prelaunch.

- **Free:** the three quick checks (exposed `.env`, public source maps,
  security headers) with the grade, score and counts.
- **Paid (ExtensionPay):** every fetch-only passive check (adds SEO
  basics, custom 404, error verboseness) with each finding, where it is,
  the fix, and Markdown/JSON export.

Build, load-unpacked and publishing steps: [extension/README.md](extension/README.md).
Store listing copy, permission justifications and the pricing proposal:
[docs/chrome-web-store-listing.md](docs/chrome-web-store-listing.md).

## Launch Pass and analytics (launch week)

**Launch Pass** is the launch plan's pricing test: a one-time bundle (full
scan, launch-day forecast, 7 days of deploy monitoring). Payment is not
open. The button on the home page and under each report records an email
and the price shown (`POST /api/launch-pass`, table
`launch_pass_reservations`, or `.data/launch-pass.json` without Postgres).
Nothing is charged and no email is sent. The price is
`PRELAUNCH_LAUNCH_PASS_PRICE_USD` (whole dollars, default 19); set it to 39
in Vercel and redeploy for the second half of the test. The server records
its own price, never one from the browser.

**Web Analytics:** `@vercel/analytics` is in the root layout. It collects
nothing until Web Analytics is switched on for the project in the Vercel
dashboard (free on Hobby). Report and monitor ids and query strings are
stripped before a page view is sent (`lib/analytics.ts`), because the link
is the key to a report.

## The Agent 500 and the Agent Ready badge

Monthly ranking of 500 SaaS sites by agent readiness, and a paid yearly badge
for sites in it. `/agent500` is the landing page, `/agent500/<domain>` a
verified site's live score page, `/api/agent500/badge/<domain>.svg` the
embeddable badge. Scores come from the monthly Agent Readiness Index rescan via
`node scripts/agent500-import.ts <scores.csv> --month YYYY-MM`; paid sites are
listed in `data/agent500/verified.ts`. Monthly refresh, buyer verification and
renewals: [docs/agent500.md](docs/agent500.md).

## Run the tests

```bash
node scripts/test-scan.ts        # fixture scan (expects F/0) + passive example.com scan
node scripts/test-ssrf.ts        # SSRF guard: blocked ranges, IPv4-mapped IPv6, redirect-to-private hop
node scripts/test-browser.ts     # browser (#5): serverless launch, partial-grade banner, in-browser SSRF block
node scripts/test-notifications.ts  # regression email: decision matrix, dedupe, delivery records
node scripts/test-monitor-runner.ts # scheduled runner: due-selection + live fixture run
node scripts/test-monitor-claim.ts  # domain verification: claim/publish/verify + tamper cases
node scripts/test-deploy-hooks.ts   # deploy token accept/reject + cron-secret fail-closed
node scripts/test-plans.ts       # plan limits: gate, counting, route 402/409/201
node scripts/test-billing.ts     # billing: status matrix, event routing, store, plan resolution
node scripts/test-billing-routes.ts # billing routes: checkout/portal/webhook via a stubbed Stripe
node scripts/test-background-jobs.ts # scan deadline + stale expiry, 10-scan run, monitor running flag always clears
node scripts/test-deploy-config.ts   # vercel.json crons are daily (Hobby), Fluid on, 6-hourly GitHub Actions trigger
node scripts/test-monitor-trigger.ts # 6-hourly trigger: https only, http/scheme-less upgraded, redirects fail naming the host, secret never logged
node scripts/test-retention.ts      # 30-day scan retention keeps monitor history; cron auth (add PRELAUNCH_TEST_DATABASE_URL for the Postgres cases)
node scripts/test-abuse-controls.ts # cross-instance 429, per-host + global caps, manual-run 401, hashed-IP request log
node scripts/test-surge-measure.ts  # launch traffic forecast M1: cache verdicts, ≤2 sequential GETs/route, unsafe links skipped, SSRF, real page weight
node scripts/test-surge-forecast.ts # launch traffic forecast M2: pricing data, model maths, severities, full scan stores the forecast
node scripts/test-check-outcomes.ts # each check shows passed / issues / failed / didn't run with the reason; partial scans aren't "ready to launch"
node scripts/test-ci-auth.ts     # GitHub Action server side: keys, OIDC verification, tiers, /api/ci/scan limits
node scripts/test-api-check.ts   # pay-per-call API: gateway secret, 3 checks on leaky/clean fixtures, SSRF, per-user/host/global limits
node scripts/test-ci-action.ts   # GitHub Action: target/summary helpers, full runs against stub Prelaunch + GitHub APIs
node scripts/test-apify-actor.ts # Apify Actor: input, per-scan billing + spending limit, quick/full scans, schemas (end-to-end once apify/ is built)
node scripts/test-chrome-extension.ts # Chrome extension: release manifest, built worker (free/paid tiers, host scoping, parity with the quick check), popup in jsdom (needs `npm install` in extension/)
node scripts/test-commercial-readiness.ts # Commercial readiness pack: helpers, ready/bare/SPA fixtures, fake DNS, pack scoring kept out of the launch grade
node scripts/test-launch-pass.ts # Launch Pass: price env, per-price dedupe, route ignores a browser price, 429; analytics id/query redaction
node scripts/test-agent500.ts   # Agent 500 badge: import maths on all 500 December sites, badge wording, paid-year dates, verification token
node scripts/scan-once.ts <url>  # one-off scan, writes report.html
```

Zero dependencies — runs on stock Node 22.18+ (type-stripping; no build step).
`npm install` is only needed for the Next.js app (`npm run dev`).

## Deploy checklist (next steps, not this run)

1. `npm install && npm run build`, deploy to a **private** `*.vercel.app`
   with Deployment Protection on — domain stays parameterized.
2. ~~Swap `lib/store.ts` for Postgres (Neon)~~ — done (issue #3): set
   `DATABASE_URL` for scans/monitors and `BLOB_READ_WRITE_TOKEN` for
   screenshots; unset means the JSON file store. Still to do: upgrade
   the in-memory `/api/scan` rate limit (5 scans/hour/IP) + concurrency
   cap to Upstash Ratelimit (Redis-backed) for multi-instance production.
3. Dogfood: `--full` scans of Sidd's own Vercel projects.
4. Domain (`prelaunchcheck.dev` recommended) attached only after his go-ahead.

## License

MIT — see [LICENSE](LICENSE).
