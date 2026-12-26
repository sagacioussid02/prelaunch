# The Agent 500 and the Agent Ready badge

The Agent 500 ranks 500 SaaS sites by how ready they are for AI agents, rescanned on the 1st of every month. Sites in the list can buy a yearly **Agent Ready badge**: an SVG they embed on their site or README that shows their live grade and links to their score page.

## What is where

| Path | What |
| --- | --- |
| `/agent500` | Landing page: what the list is, the verified sites, the buy button (`AGENT500_CHECKOUT_URL`). |
| `/agent500/<domain>` | A site's score page: score, grade, rank, the 13-check breakdown, month-by-month history, embed snippets. |
| `/api/agent500/badge/<domain>.svg` | The badge. Always 200, never a broken image. |
| `lib/agent500.ts` | Types, lookups, the checklist, badge wording and SVG. Pure, tested with plain node. |
| `data/agent500/months/<YYYY-MM>.ts` | One month of scores, generated. The app ships the newest 13 months. |
| `data/agent500/verified.ts` | Paid sites: domain, first day, last paid day. Domains and dates only (public repo). |
| `scripts/agent500-import.ts` | `scores.csv` from the monthly rescan → a month file + `data/agent500/index.ts`. |
| `scripts/agent500-verify.ts` | Verification token, file check, add/renew/list paid sites. |
| `scripts/test-agent500.ts` | Tests (`node scripts/test-agent500.ts`). |

## What the badge says

| Site | Badge |
| --- | --- |
| Paid year active, grade A or B | `✓ Agent Ready │ A · 92/100` in the grade's color |
| Paid year active, grade C, D or F | `Agent 500 │ C · 62/100`, no "Ready" wording |
| Not paid, year lapsed, or not in the list | grey `Agent 500 │ not verified` |

A paid badge never claims more than the latest scan found, so a site that slips below B in a rescan loses the "Agent Ready" wording that month. The day after `until`, the badge turns grey without a deploy (CDN cache is a day at most).

**Score pages in production exist only for sites with an active paid year.** The free report summary names no laggards, and the scanner can miss an llms.txt on an unusual docs host, so the app does not publish a page for every site. Vercel previews and local dev show every site, marked "Preview only" and noindex, so pages can be reviewed before anyone buys.

## Monthly refresh (after the rescan on the 1st)

The Agent Readiness Index rescan writes `scans/<M>/scores.csv`. To put it on the badges:

```sh
node scripts/agent500-import.ts /path/to/agent-readiness-index/scans/2027-01/scores.csv --month 2027-01
node scripts/test-agent500.ts
git checkout -b agent500/2027-01 && git add data/agent500 && git commit -m "Agent 500: January 2027 scores"
```

Open a PR; merging it deploys, and the deploy refreshes every badge and score page. The import stops if any row's checks don't add up to its score (that would mean the scanner's formula changed and `checklist()` in `lib/agent500.ts` needs the same change).

## Switching on a buyer

1. **Sale.** Gumroad sends the sale email with the domain the buyer entered at checkout. Check the domain is in The Agent 500 (`/agent500/<domain>` on a preview, or the list in the report).
2. **Token.** `AGENT500_VERIFY_SECRET=… node scripts/agent500-verify.ts token acme.com` prints `agent-ready-…`. Send it to the buyer by replying to their receipt, with: "Publish this as the body of https://acme.com/.well-known/agent-ready.txt and reply when it's up."
3. **Check.** `node scripts/agent500-verify.ts check acme.com` (same secret) fetches the file and prints VERIFIED or why not. It must be served on the domain itself (a `www.` redirect is fine, another domain is not).
4. **Add.** `node scripts/agent500-verify.ts add acme.com` writes `{ domain, since: today, until: a year minus a day }` to `data/agent500/verified.ts`. Commit, PR, merge. On deploy the badge and score page go live.
5. **Hand over.** Send the buyer their score page link; the HTML and Markdown snippets are on it.

Why a file and not just the purchase: anyone can type any domain at checkout. Publishing a token only the seller hands out, at a path only the site's owner can write, ties the purchase to the site. The token is an HMAC of the domain, so nothing has to be stored; keep `AGENT500_VERIFY_SECRET` out of the repo and out of Vercel (the app never needs it). It is deliberately not the Gumroad license key: Gumroad's license API returns the buyer's email to anyone holding the key, and this file is public.

## Renewals, cancellations, refunds

- **Renewal** (Gumroad membership renews yearly): `node scripts/agent500-verify.ts renew acme.com`, PR, merge. An early renewal adds a year to the current end date; a late one starts from today.
- **Cancellation:** nothing to do. The badge stays on through the paid year and turns grey the day after `until`.
- **Refund or chargeback:** delete the line from `verified.ts`, PR, merge.
- `node scripts/agent500-verify.ts list` shows every entry as active, lapsed or not started.

## Settings

| Variable | Where | What |
| --- | --- | --- |
| `AGENT500_CHECKOUT_URL` | Vercel (production) | Gumroad product URL. Turns on the "Get the badge" button on `/agent500`. Unset: "Badge sales open soon". |
| `AGENT500_SPONSOR_URL` | Vercel (production) | Passionfroot booking page for the monthly sponsor slot. Unset and no sponsor booked: no slot shows. |
| `AGENT500_VERIFY_SECRET` | Your machine only | 16+ random characters (`openssl rand -hex 24`). Changing it changes every token, so pick it once. |

## Sponsor slot

One sponsor a month, shown on `/agent500` (under the intro) and near the bottom of every score page, and named in that month's issue. Booked through Passionfroot (`AGENT500_SPONSOR_URL`).

- **Book a month:** add an entry to `data/agent500/sponsors.ts` with the name, an https link, a one-line tagline the sponsor approved, and the first and last day. PR, merge. The slot appears on the first day and goes away after the last, with no deploy.
- **No sponsor booked:** the slot becomes a small "Sponsor The Agent 500" link to the booking page; with no booking page set, nothing shows.
- Sponsor links use `rel="sponsored"`. The repo is public, so never put prices, contracts or contacts in `sponsors.ts`.
- Score pages belong to paying badge customers. Don't book a sponsor that competes with a verified site.
