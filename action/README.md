# Prelaunch Check GitHub Action

Scans each pull request's preview deployment for launch problems and
reports them on the PR before merge: exposed `.env` files and source maps,
missing security headers, SEO gaps, verbose errors, broken pages and the
launch-day traffic forecast. Scans are passive (read-only GETs), the same
checks as an anonymous scan on prelaunch-check.vercel.app.

On each run it:

- scans the URL (a Vercel preview, or one you pass),
- writes the grade and findings to the job summary,
- posts one comment on the PR and updates it on later runs,
- fails the check when it finds blockers (configurable).

## Free for public repositories

Public repositories need no key. The action asks GitHub for a short-lived
OIDC token, which proves to Prelaunch that the repository is public.

```yaml
# .github/workflows/prelaunch.yml
name: Prelaunch
on: deployment_status

permissions:
  id-token: write        # proves the repository is public (free tier)
  pull-requests: write   # the PR comment
  contents: read

jobs:
  scan:
    if: github.event.deployment_status.state == 'success'
    runs-on: ubuntu-latest
    steps:
      - uses: sagacioussid02/prelaunch/action@main
```

Vercel's GitHub integration creates a deployment for every push to a PR;
when it succeeds, this workflow scans its preview URL.

## Private repositories: Prelaunch key

Private and internal repositories need a Prelaunch key, which comes with
Prelaunch Pro. Add it as the repository secret `PRELAUNCH_API_KEY`:

```yaml
      - uses: sagacioussid02/prelaunch/action@main
        with:
          api-key: ${{ secrets.PRELAUNCH_API_KEY }}
```

`id-token: write` isn't needed with a key.

## Fix it for me: fix prompts and a fix pull request

Each blocker in the PR comment comes with a fix prompt to paste into your
coding tool, written for the app's stack and the exact URL or header. Pick
the tool with `fix-tool` (`claude-code`, `cursor`, `lovable` or `v0`), or
turn the prompts off with `fix-prompts: false`. The report page has a prompt
for every finding.

With `fix-pr: true`, Prelaunch also opens one pull request that fixes the
config findings it can fix safely:

| Finding | Fix |
| --- | --- |
| Missing HSTS, X-Frame-Options, X-Content-Type-Options, Referrer-Policy, Permissions-Policy | `vercel.json` `headers` for every path (merged into the file you have), or `public/_headers` on Netlify |
| No robots.txt | `app/robots.ts` (Next.js App Router) or `public/robots.txt` |
| No sitemap.xml | `app/sitemap.ts` listing your static pages (Next.js App Router) |
| No llms.txt | `public/llms.txt` with your site's title, summary and pages |
| No Open Graph tags | `app/opengraph-image.tsx` (Next.js 14 or later, App Router) |
| Default 404 page | `app/not-found.tsx` or `pages/404.tsx` |

It never overwrites a file that exists, leaves headers alone when
`next.config` already sets them (so they stay in one place), and doesn't
write a Content-Security-Policy, which needs your site's own sources; the
report's fix prompt covers that one. On a pull request's preview the fix PR
goes into that PR's branch; on other deployments, into the default branch.
It uses one branch, `prelaunch/fixes-<branch>`, updates the same PR on later
runs, pushes nothing when the fixes haven't changed, and doesn't reopen a fix
PR you closed. Fork PRs are skipped.

```yaml
permissions:
  id-token: write
  pull-requests: write
  contents: write        # fix-pr pushes the prelaunch/fixes-… branch

jobs:
  scan:
    if: github.event.deployment_status.state == 'success'
    runs-on: ubuntu-latest
    steps:
      - uses: sagacioussid02/prelaunch/action@main
        with:
          fix-pr: true
          # fix-pr-root: apps/web   # monorepos with more than one Next.js app
```

GitHub only lets the workflow's token open pull requests when **Allow GitHub
Actions to create and approve pull requests** is on (Settings > Actions >
General). Without it the scan still runs and the step logs a warning.

## Scanning a URL you choose

```yaml
on: pull_request
jobs:
  scan:
    runs-on: ubuntu-latest
    permissions: { id-token: write, pull-requests: write }
    steps:
      - uses: sagacioussid02/prelaunch/action@main
        with:
          url: https://staging.example.com
          fail-on: warning
```

## Batch scans and AI agents: Apify Store

The same checks are on the Apify Store as
[Prelaunch](https://apify.com/whispery_artemisia/prelaunchapi), paid per scan
($0.03 quick, $0.09 full). It takes up to 100 URLs a run and works from any
CI, a cron job or an AI agent through Apify's API and MCP server, with no
GitHub repository needed.

## Inputs

| Input | Default | |
| --- | --- | --- |
| `url` | deployment URL | What to scan. Empty on `deployment_status` uses the deployment's URL. |
| `api-key` | | Prelaunch key. Required for private repositories. |
| `fail-on` | `blocker` | `blocker`, `warning` (blockers or warnings) or `never`. With `never`, errors become warnings too. |
| `comment` | `true` | Post or update the PR comment. |
| `github-token` | `github.token` | Used to find the PR and write the comment. |
| `timeout-minutes` | `6` | How long to wait for the scan (1 to 30). |
| `fix-pr` | `false` | Open or update one pull request with the config fixes above. Needs `contents: write` and `pull-requests: write`. |
| `fix-pr-root` | | The app's folder in a monorepo, e.g. `apps/web`. |
| `fix-prompts` | `true` | A fix prompt under each blocker in the PR comment. |
| `fix-tool` | `claude-code` | Tool the prompts are worded for: `claude-code`, `cursor`, `lovable`, `v0`. |
| `prelaunch-url` | `https://prelaunch-check.vercel.app` | Prelaunch server. |

## Outputs

`grade`, `score`, `blockers`, `warnings`, `report-url`, `scan-id`, and
`fix-pr-url` when a fix pull request was opened or updated.

## Limits

- Free tier: 20 scans an hour per repository. Paid: 60 an hour per key.
- Any one site can be scanned at most 10 times an hour across all
  Prelaunch users, so a busy PR queue against a single staging URL can hit
  that; Vercel previews have a URL per deployment and rarely do.
- Vercel turns on Deployment Protection for previews by default, and a
  protected preview only shows the scanner a login page. The action spots
  this and stops with an error rather than grade the login page. Turn
  protection off for previews, or scan a URL that is public.
