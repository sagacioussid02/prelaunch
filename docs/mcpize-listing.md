# Prelaunch on MCPize: listing draft and setup

Draft for the MCPize marketplace listing of Prelaunch's MCP server
(`POST /api/mcp`, code in `lib/mcpserver.ts`, MCPize bridge in `mcpize/`).
Nothing here is live until the steps at the end are done.

## How it fits together

```
coding agent ──► MCPize gateway ──► mcpize/ bridge (hosted on MCPize) ──► Prelaunch /api/mcp on Vercel
 (Claude Code,     checks the          adds X-Prelaunch-Gateway-Secret       runs the scans, with the
  Cursor, …)       subscriber's key,                                         per-site, global and SSRF
                   plan and quota                                            limits the website uses
```

MCPize sells the plans, takes payment, checks each subscriber's key and
enforces their monthly quota. Prelaunch only needs to know that a call came
through MCPize (the shared gateway secret) and keeps its own safety caps.

The same endpoint also works without MCPize:

- **Free, no key:** `quick_scan` 10 an hour and `full_scan` 3 a day, per IP.
- **Prelaunch Pro key** (`X-Prelaunch-Key: plk_…`, the same keys the GitHub
  Action uses): `quick_scan` 120 an hour, `full_scan` 30 an hour.

## MCPize terms (checked 2026-12-09)

Read on MCPize's own pages:
[Monetization docs](https://mcpize.com/docs/monetization),
[Monetize MCP servers](https://mcpize.com/developers/monetize-mcp-servers),
[FAQ](https://mcpize.com/faq),
[Publish](https://mcpize.com/developers/publish-mcp-server),
[Hosting](https://mcpize.com/hosting).

- **Revenue share:** you keep 80% of subscription revenue (gross, excluding
  tax); MCPize keeps 20%. Stripe's processing fees come out of MCPize's 20%.
  New servers are on 80%; servers monetized before June 10, 2026 keep an
  older "Founding Member" rate.
- **Payouts:** through Stripe Connect, connected in the dashboard's Payouts
  section. Automatic once your balance reaches $50; 2 to 7 business days; no
  fixed payout day. Needs a bank account in a country Stripe Connect supports.
- **Tax and billing:** MCPize handles plan management, billing retries and
  tax compliance.
- **Plans:** set in the MCPize dashboard (name, price, included usage,
  overage rate, features): free, monthly or yearly. Paid plans need Stripe
  connected; free ones don't.
- **Review:** servers deployed to MCPize hosting are approved automatically
  once the deploy succeeds; a server hosted elsewhere goes through a manual
  review (usually within 24 hours). That's why this uses the small bridge.
- **Hosting the bridge:** MCPize's free hosting plan (1 server, 1 secret,
  20 compute hours and 250K requests a month, scales to zero) is enough to
  start; Starter is $9/month. The bridge only waits on Prelaunch, so compute
  hours go mostly to full scans (up to a few minutes each).

Not documented by MCPize, so not relied on: what headers its gateway adds
when it forwards a call (so Prelaunch can't tell one MCPize subscriber or
plan from another; its caps for MCPize traffic are totals), and whether
quotas count every MCP request or only tool calls. If they count every
request, a session spends 2 or 3 on connecting before its first scan.

## Suggested pricing

| Plan | Price | Included | Notes |
|------|-------|----------|-------|
| Free | $0 | 100 requests/month | Enough to try both tools on a project |
| Pro | $9/month | 2,000 requests/month | Matches Prelaunch Pro; you get $7.20 a month per subscriber |

Optional later: Team at $29/month for 10,000 requests. Overage, if MCPize
asks for one: $0.01 a request on Pro.

Why: the same price as Prelaunch Pro and the RapidAPI Pro plan, and in line
with what MCPize shows as typical (free tier, then about $9 for
1,000 requests). Quotas are higher than RapidAPI's because some requests are
connection overhead, and a coding agent tends to call `quick_scan` after
every deploy.

Prelaunch's safety caps for all MCPize traffic together default to 600 quick
scans and 60 full scans an hour (`PRELAUNCH_MCP_GATEWAY_QUICK_SCAN`,
`PRELAUNCH_MCP_GATEWAY_FULL_SCAN`), which bound the Vercel compute it can
use. Raise them if the listing grows.

## Listing copy

**Name:** Prelaunch

**Tagline (short description):**
Ask your coding agent "is this deploy ready to launch?" and get a yes or no with the fixes.

**Category:** Developer tools (or Security, if MCPize has no developer
tools category)

**Tags:** launch checklist, security headers, vercel, nextjs, deployment

**Icon:** `mcpize/icon.png` (512 × 512)

**Description:**

> Prelaunch checks a deployed website for the problems that should stop a
> launch, from inside your coding agent. After a deploy, your agent runs a
> quick scan and tells you whether anything blocks the release; before a big
> launch, it runs the full audit and hands you a shareable report.
>
> **Tools**
>
> - **quick_scan** (a few seconds): publicly readable `.env` files, public
>   JavaScript source maps that ship your original source, and missing
>   security headers (CSP, HSTS, X-Frame-Options, nosniff, Referrer-Policy,
>   Permissions-Policy) or plain-HTTP serving. Returns `ready`, a grade from
>   A+ to F, a score out of 100 and each finding with its fix.
> - **full_scan** (usually 30 to 90 seconds): the full public audit from
>   Prelaunch's website. On top of the quick checks: verbose error pages,
>   headless-browser page loads, mobile and tablet layout, accessibility
>   basics, performance vitals, broken links, generated user journeys, SEO
>   basics and the 404 page, a launch-traffic forecast and AI-agent readiness
>   (robots rules for AI agents, llms.txt, Markdown for agents).
>   Returns a plain verdict ("Ready to launch" or "Not ready: 2 blockers to
>   fix first"), the findings with fixes and a link to the full report. Sends
>   progress while it runs.
> - **get_scan_result**: reads a full scan by id, for agents that don't want
>   to wait.
> - **get_fixes**: a ready-to-apply fix for each finding of a full scan,
>   written for the site's stack (Next.js, Vite, Nuxt, SvelteKit or Astro;
>   Vercel, Netlify or Cloudflare; Lovable and v0 projects): the file or
>   setting to change, the exact header, URL or element, and how to check it
>   worked. The agent applies them, deploys and runs full_scan again.
>
> Scans are passive: Prelaunch only loads public pages and files the way a
> visitor's browser would. It never submits forms or logs in, and the quick
> scan isn't stored.
>
> **Try asking your agent**
>
> - "Deploy finished. Run a Prelaunch quick scan on https://my-app.vercel.app
>   and fix anything that blocks launch."
> - "Before we announce, run a full Prelaunch scan of our production site and
>   summarize the blockers."
> - "Add a step to our release checklist: Prelaunch quick scan must say ready."
>
> **Plans:** Free includes 100 requests a month. Pro ($9/month) includes 2,000.
>
> Only scan sites you own or are responsible for.

**Setup instructions shown to subscribers** (MCPize generates the exact
config with the subscriber's key; this is the shape):

Claude Code:

```bash
claude mcp add --transport http prelaunch https://<your-server>.mcpize.run/mcp \
  --header "Authorization: Bearer <your MCPize API key>"
```

Cursor (`.cursor/mcp.json`):

```json
{
  "mcpServers": {
    "prelaunch": {
      "url": "https://<your-server>.mcpize.run/mcp",
      "headers": { "Authorization": "Bearer <your MCPize API key>" }
    }
  }
}
```

## Setup steps (Sidd)

1. **Merge and deploy.** Merge the PR; Vercel deploys `/api/mcp` with the
   rest of the app.
2. **Make the gateway secret.** Run `openssl rand -hex 32`. Add the value as
   `PRELAUNCH_MCP_GATEWAY_SECRET` to the Vercel project's Production
   environment, then redeploy. Until it's set, MCPize traffic is refused
   (direct free and Pro-key use already works).
3. **Check production is reachable.** The endpoint has to be public (no
   Vercel Deployment Protection on production):

   ```bash
   node scripts/smoke-mcp.ts https://prelaunch-check.vercel.app/api/mcp https://prelaunch-check.vercel.app
   ```

4. **Create the MCPize account** at mcpize.com (email, GitHub or Google).
5. **Deploy the bridge** from the repo:

   ```bash
   npm install -g mcpize
   cd mcpize
   mcpize login
   mcpize secrets set PRELAUNCH_MCP_GATEWAY_SECRET   # paste the same value as on Vercel
   mcpize doctor
   mcpize deploy
   ```

   If production isn't at `prelaunch-check.vercel.app`, also set
   `PRELAUNCH_MCP_URL` to `https://<domain>/api/mcp` (that needs a hosting
   plan with 2 secrets, or edit `DEFAULT_UPSTREAM` in `mcpize/server.mjs`).
6. **Smoke-test through MCPize** with your own MCPize API key from the
   dashboard:

   ```bash
   claude mcp add --transport http prelaunch-mcpize https://<server>.mcpize.run/mcp \
     --header "Authorization: Bearer <MCPize API key>"
   claude mcp list
   ```

   Then ask Claude Code to run a quick scan of your own site. The server's
   instructions should say "Your tier: gateway".
7. **Connect payouts:** dashboard → Payouts → connect Stripe.
8. **Create the plans** (Free and Pro above, or your own numbers) in the
   dashboard.
9. **Fill in the listing** from the copy above, upload `mcpize/icon.png`, and
   set visibility to public when you're happy with it.

Rotating the secret: set the new value on Vercel and with
`mcpize secrets set`, then redeploy both (the bridge picks secrets up on its
next deploy).
