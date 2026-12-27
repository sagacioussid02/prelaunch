# Prelaunch for Vercel: setup and listing

Install once, and every preview and production deployment gets a **Prelaunch**
check in the Vercel dashboard, with a link to its full report.

## How it works

| Vercel event | What Prelaunch does |
| --- | --- |
| `deployment.created` | Registers a check named "Prelaunch". It is blocking only for production deployments, and only when the installation turned on "Hold production releases on new blockers". |
| `deployment.ready` | Marks the check running, scans the deployment's own URL in full mode, compares blockers with the project's baseline, and completes the check with a link to the report. |
| `integration-configuration.removed` | Deletes the installation's token, settings and baselines. |

- **Conclusion:** `failed` when the deployment has a blocker that the project's
  last production release didn't have, `succeeded` otherwise. The first run on a
  project records the existing blockers as the baseline and is `neutral`, so
  installing never fails a deploy on old issues.
- **Never holds a release by accident:** a scan that errors, times out (budget
  3.5 minutes, under Vercel's 5-minute stale limit), is over the hourly cap or
  can't get past Deployment Protection ends as `neutral` or `skipped`.
- **Deployment Protection:** with the installation's permission (on by default,
  shown on the setup page), Prelaunch creates its own Protection Bypass for
  Automation on a protected project (scope `integration-automation-bypass`, note
  "Prelaunch deployment checks"). The secret is sealed at rest and sent only to
  that deployment's exact origin, including from the headless browser; never to
  third-party hosts or cross-origin redirects.
- **Re-runs:** Vercel no longer lets new integrations subscribe to
  `deployment.check-rerequested`, so checks are registered with
  `rerequestable: false`. Redeploy to run a check again.

## Steps in the Vercel dashboard (owner only)

1. **Create the integration** in the Integration Console
   (Vercel dashboard → Integrations → Integration Console → Create). Type:
   connectable account. Category: Testing.
2. **URLs**
   - Redirect URL: `https://prelaunch-check.vercel.app/api/integrations/vercel/callback`
   - Configuration URL: `https://prelaunch-check.vercel.app/integrations/vercel`
   - Webhook URL: `https://prelaunch-check.vercel.app/api/integrations/vercel/webhook`
3. **Webhook events:** `deployment.created`, `deployment.ready`,
   `integration-configuration.removed`.
4. **API scopes**
   - Deployment Checks: Read/Write
   - Deployments: Read
   - Projects: Read/Write (to create the integration's own protection bypass)
   - Integration Configuration: Read
5. **Secrets on the prelaunch-check project (Production only)**
   - `VERCEL_INTEGRATION_CLIENT_ID`: the console's client ID (`oac_…`)
   - `VERCEL_INTEGRATION_CLIENT_SECRET`: the console's client secret (also verifies webhooks)
   - `PRELAUNCH_SECRETS_KEY`: 32 random bytes, for example `openssl rand -hex 32`. Keep a copy: losing it means every installation has to reconnect.
   - Optional: `PRELAUNCH_VERCEL_CHECKS_PER_HOUR` (default 30 per installation)
6. **Try it unlisted:** install from the integration's own install link on a
   test project, push a preview and a production deploy, and confirm the
   "Prelaunch" check shows on both with a report link.
7. **Submit the listing** (Integration Console → Submit) once the test passes.

### Testing on a preview deployment first (optional)

Create a second, private integration ("Prelaunch dev") whose three URLs use this
branch's stable preview URL. Preview deployments are protected, so append the
project's Protection Bypass for Automation to the webhook and redirect URLs as
`?x-vercel-protection-bypass=…`, and set the same three secrets for the Preview
environment. Set `VERCEL_INTEGRATION_REDIRECT_URI` to the exact redirect URL you
registered (including the query string).

## Listing copy (draft)

**Name:** Prelaunch

**Tagline:** Launch-readiness checks on every Vercel deployment.

**Description:** Prelaunch checks each preview and production deployment for the
problems that hurt a launch: secrets in client bundles, missing security
headers, broken pages and links, SEO and agent-readiness gaps, and how the site
will hold up under launch traffic. Results show as a check on the deployment,
with a link to the full report. A check fails only on blockers that are new
since your last production release, and you choose whether a failed check holds
production back.

**Category:** Testing

## Not in this version

- **Billing through the Marketplace** needs a native integration (the
  Marketplace partner API with products, resources and invoices). This version is
  a connectable account; native billing is a follow-up.
- **Changing settings after install** means reinstalling. The Configuration URL
  can't prove who opened it, so it doesn't offer a settings form yet.
