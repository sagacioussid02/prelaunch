/**
 * Commercial readiness pack. Passive.
 *
 * Can this site take money and be trusted with it? Seven checks, all
 * single read-only GETs to public pages or DNS lookups for the site's own
 * domain, so they fit the anonymous scan:
 *
 * - commercial-pricing:   a pricing page exists and shows a price.
 * - commercial-checkout:  a way to sign up or pay is linked from the home or
 *                         pricing page (hosted checkout links are detected,
 *                         never clicked).
 * - commercial-legal:     terms and privacy pages exist, load, and aren't
 *                         unfilled templates; a refund policy when the site
 *                         takes payments.
 * - commercial-contact:   a support email or contact page is linked.
 * - commercial-email-dns: the domain has MX, SPF and DMARC records, so
 *                         receipts and password resets don't land in spam.
 * - commercial-analytics: a known analytics script is present (info only).
 * - commercial-consent:   cookie-setting trackers with no consent tool.
 *
 * The pack is scored on its own (ScanResult.packs.commercial) and never
 * counts toward the launch grade or verdict. Nothing here is a blocker: a
 * site can launch without any of it, and HTML-only detection can miss links
 * and scripts that only appear with JavaScript, so every finding says so
 * where it matters.
 */

import { Resolver } from "node:dns/promises";
import type { Check, Finding, ScanContext } from "./types.ts";
import { cachedGet, CheckNotRun, extractScriptSrcs } from "./types.ts";

const CATEGORY = "Commercial readiness";
/** Not graded into the launch score; the pack has its own score (lib/scanner.ts buildPacks). */
const WEIGHT = 0;
const PACK = "commercial" as const;

// ---------------------------------------------------------------------------
// Page helpers
// ---------------------------------------------------------------------------

export interface PageLink {
  /** Absolute URL */
  href: string;
  /** Visible text, tags stripped, lower-cased and squashed */
  text: string;
}

/** Every <a href> on a page, resolved against `base`. Exported for tests. */
export function extractLinks(html: string, base: string): PageLink[] {
  const out: PageLink[] = [];
  const re = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const href = m[1].match(/\bhref\s*=\s*["']([^"']+)["']/i)?.[1];
    if (!href) continue;
    try {
      const abs = href.startsWith("mailto:") ? href : new URL(href, base).toString();
      out.push({ href: abs, text: visibleText(m[2]).toLowerCase() });
    } catch {
      /* skip unparseable */
    }
  }
  return out;
}

/** Text a reader sees: scripts, styles and tags removed, whitespace squashed. Exported for tests. */
export function visibleText(html: string): string {
  return html
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

function samePath(href: string, target: string): string | null {
  try {
    const u = new URL(href);
    return u.origin === new URL(target).origin ? u.pathname.replace(/\/+$/, "").toLowerCase() : null;
  } catch {
    return null;
  }
}

/** First same-site link whose path or text matches. */
function findLink(links: PageLink[], target: string, path: RegExp, text: RegExp): PageLink | undefined {
  return (
    links.find((l) => {
      const p = samePath(l.href, target);
      return p !== null && path.test(p);
    }) ?? links.find((l) => samePath(l.href, target) !== null && text.test(l.text))
  );
}

/**
 * Body of a bogus path on the same site, so a single-page app that answers
 * 200 with the same shell for every path isn't mistaken for having a
 * /pricing or /privacy page. Memoized per scan in the shared cache.
 */
async function shellBody(ctx: ScanContext): Promise<string> {
  const res = await cachedGet(ctx, `${ctx.target}/__prelaunch-not-a-page-7f3a`);
  return res.status === 200 ? res.body : "";
}

interface FoundPage {
  url: string;
  body: string;
  text: string;
}

/**
 * A page found by a home-page link, else by trying `fallbacks` directly.
 * Returns undefined when nothing real answers (404s, the SPA shell, empty).
 */
async function findPage(
  ctx: ScanContext,
  links: PageLink[],
  path: RegExp,
  text: RegExp,
  fallbacks: string[],
): Promise<FoundPage | undefined> {
  const shell = await shellBody(ctx);
  const candidates = [findLink(links, ctx.target, path, text)?.href, ...fallbacks.map((p) => ctx.target + p)].filter(
    (u): u is string => Boolean(u),
  );
  for (const url of [...new Set(candidates)]) {
    const res = await cachedGet(ctx, url);
    if (res.status !== 200 || !res.body) continue;
    if (shell && res.body === shell) continue;
    const t = visibleText(res.body);
    if (t.length < 80) continue;
    return { url: res.url || url, body: res.body, text: t };
  }
  return undefined;
}

async function homePage(ctx: ScanContext): Promise<{ body: string; links: PageLink[] }> {
  const home = await cachedGet(ctx, ctx.target + "/");
  if (home.status === 0 || !home.body) throw new CheckNotRun("The home page didn't load, so there was nothing to read.");
  return { body: home.body, links: extractLinks(home.body, ctx.target) };
}

/** Pages built from JavaScript have almost no links in their HTML; checks that read links skip them. */
const MIN_LINKS = 3;
const JS_ONLY = "The home page has almost no links without JavaScript, so links to pricing, signup, legal and contact pages can't be read from its HTML.";

// ---------------------------------------------------------------------------
// Pricing
// ---------------------------------------------------------------------------

const PRICING_PATH = /^\/(pricing|plans|price|prices|buy|upgrade)$/;
const PRICING_TEXT = /^(pricing|plans|plans & pricing|plans and pricing|prices)$/;

/** True when text shows a price: a currency amount, a per-month rate, or a free plan. Exported for tests. */
export function showsPrice(text: string): boolean {
  return (
    /(?:[$€£¥₹]|\bUS\$|\bA\$|\bC\$)\s?\d/.test(text) ||
    /\b\d+(?:[.,]\d{1,2})?\s?(?:usd|eur|gbp|inr|cad|aud)\b/i.test(text) ||
    /\b\d+(?:[.,]\d{1,2})?\s?(?:\/|per\s)(?:mo|month|yr|year|user|seat)\b/i.test(text) ||
    /\bfree (?:plan|tier|forever)\b/i.test(text)
  );
}

const pricingCheck: Check = {
  id: "commercial-pricing",
  name: "Pricing page",
  category: CATEGORY,
  categoryWeight: WEIGHT,
  modes: ["passive", "full"],
  pack: PACK,
  async run(ctx) {
    const { body, links } = await homePage(ctx);
    const page = await findPage(ctx, links, PRICING_PATH, PRICING_TEXT, ["/pricing"]);
    const home = visibleText(body);
    if (!page) {
      // A one-page site can carry its prices on the home page.
      if (/\bpricing\b/i.test(home) && showsPrice(home)) {
        (ctx.summaries ??= {})[this.id] = "Prices on the home page";
        return [];
      }
      if (links.length < MIN_LINKS) throw new CheckNotRun(JS_ONLY);
      return [
        {
          checkId: this.id,
          severity: "warning",
          title: "No pricing page found",
          location: ctx.target + "/",
          fix: "Add a /pricing page linked from your navigation. Even \"Free during beta\" tells visitors what to expect.",
          why: "Visitors who can't find a price usually leave rather than ask.",
        },
      ];
    }
    (ctx.summaries ??= {})[this.id] = `Found ${new URL(page.url).pathname}`;
    if (!showsPrice(page.text)) {
      return [
        {
          checkId: this.id,
          severity: "info",
          title: "Pricing page shows no price",
          location: page.url,
          fix: "Show at least a starting price or a free tier. If prices are on request, say who it's for and how to get a quote.",
        },
      ];
    }
    return [];
  },
};

// ---------------------------------------------------------------------------
// Path to pay
// ---------------------------------------------------------------------------

/** Hosted checkout and payment providers, by link host or script. Exported for tests. */
export const CHECKOUT_HOSTS: Array<{ name: string; re: RegExp }> = [
  { name: "Stripe Checkout", re: /^(checkout|buy|billing)\.stripe\.com$/ },
  { name: "Lemon Squeezy", re: /(^|\.)lemonsqueezy\.com$/ },
  { name: "Paddle", re: /(^|\.)paddle\.com$/ },
  { name: "Gumroad", re: /(^|\.)gumroad\.com$/ },
  { name: "Polar", re: /(^|\.)polar\.sh$/ },
  { name: "Chargebee", re: /\.chargebee\.com$/ },
];
const CHECKOUT_SCRIPTS: Array<{ name: string; re: RegExp }> = [
  { name: "Stripe", re: /js\.stripe\.com/ },
  { name: "Paddle", re: /cdn\.paddle\.com/ },
  { name: "Lemon Squeezy", re: /app\.lemonsqueezy\.com\/js/ },
];
const SIGNUP_PATH = /^\/(sign-?up|register|join|get-started|start|signin|sign-in|login|log-in|auth|app|dashboard|checkout|subscribe|trial|waitlist)(\/|$)/;
const SIGNUP_TEXT = /\b(sign ?up|get started|start (free|now|trial)|try (it )?(free|now)|create (an )?account|join|subscribe|buy|log ?in|sign in|join (the )?waitlist|book a demo)\b/;

/** Payment providers a page links to or loads. Exported for tests. */
export function paymentProviders(html: string, links: PageLink[]): string[] {
  const found = new Set<string>();
  for (const l of links) {
    try {
      const host = new URL(l.href).hostname.toLowerCase();
      for (const p of CHECKOUT_HOSTS) if (p.re.test(host)) found.add(p.name);
    } catch {
      /* mailto and the like */
    }
  }
  for (const p of CHECKOUT_SCRIPTS) if (p.re.test(html)) found.add(p.name);
  return [...found];
}

function hasSignup(links: PageLink[], target: string): boolean {
  return links.some((l) => {
    const p = samePath(l.href, target);
    if (p !== null && SIGNUP_PATH.test(p)) return true;
    return SIGNUP_TEXT.test(l.text);
  });
}

const checkoutCheck: Check = {
  id: "commercial-checkout",
  name: "Path to sign up or pay",
  category: CATEGORY,
  categoryWeight: WEIGHT,
  modes: ["passive", "full"],
  pack: PACK,
  async run(ctx) {
    const { body, links } = await homePage(ctx);
    const pricing = await findPage(ctx, links, PRICING_PATH, PRICING_TEXT, ["/pricing"]);
    const pricingLinks = pricing ? extractLinks(pricing.body, pricing.url) : [];
    const all = [...links, ...pricingLinks];
    const providers = paymentProviders(body + (pricing?.body ?? ""), all);
    if (providers.length) {
      (ctx.summaries ??= {})[this.id] = `Payments via ${providers.join(", ")}`;
      return [];
    }
    if (hasSignup(all, ctx.target)) {
      (ctx.summaries ??= {})[this.id] = "Signup link found";
      return [];
    }
    if (links.length < MIN_LINKS) throw new CheckNotRun(JS_ONLY);
    return [
      {
        checkId: this.id,
        severity: "warning",
        title: "No way to sign up or pay found",
        location: pricing?.url ?? ctx.target + "/",
        fix: "Link a clear signup, start-trial or buy button from the home and pricing pages, so launch traffic has somewhere to go.",
        why: "Launch visitors who like what they see need one obvious next step, or the launch traffic is wasted.",
      },
    ];
  },
};

// ---------------------------------------------------------------------------
// Legal pages
// ---------------------------------------------------------------------------

/** Signs that a legal page is an unfilled template. Exported for tests. */
export const PLACEHOLDER_RE =
  /\[(?:company|company name|your company|business name|website|website url|your name|date|email|address|jurisdiction|state|country)\]|\{\{\s*\w+\s*\}\}|lorem ipsum|insert (?:company|your|date|name)|your company name here|<company name>/i;

interface LegalDoc {
  key: "terms" | "privacy" | "refund";
  label: string;
  path: RegExp;
  text: RegExp;
  fallbacks: string[];
  /** Words the real page contains, to tell it from an unrelated page */
  mustMention: RegExp;
}

const LEGAL_DOCS: LegalDoc[] = [
  {
    key: "terms",
    label: "Terms of service",
    path: /^\/(legal\/)?(terms|tos|terms-of-service|terms-of-use|terms-and-conditions|conditions)$/,
    text: /^(terms|terms of service|terms of use|terms & conditions|terms and conditions|tos)$/,
    fallbacks: ["/terms", "/tos", "/legal/terms"],
    mustMention: /\bterms\b|\bconditions\b|\bagreement\b/i,
  },
  {
    key: "privacy",
    label: "Privacy policy",
    path: /^\/(legal\/)?(privacy|privacy-policy|privacy-notice)$/,
    text: /^(privacy|privacy policy|privacy notice)$/,
    fallbacks: ["/privacy", "/privacy-policy", "/legal/privacy"],
    mustMention: /\bprivacy\b|\bpersonal (data|information)\b/i,
  },
  {
    key: "refund",
    label: "Refund policy",
    path: /^\/(legal\/)?(refund|refunds|refund-policy|returns|cancellation|cancellation-policy)$/,
    text: /^(refunds?|refund policy|returns|cancellation policy)$/,
    fallbacks: ["/refund", "/refunds", "/refund-policy"],
    mustMention: /\brefund|\bcancel/i,
  },
];

const legalCheck: Check = {
  id: "commercial-legal",
  name: "Terms, privacy and refund pages",
  category: CATEGORY,
  categoryWeight: WEIGHT,
  modes: ["passive", "full"],
  pack: PACK,
  async run(ctx) {
    const { body, links } = await homePage(ctx);
    const pricing = await findPage(ctx, links, PRICING_PATH, PRICING_TEXT, ["/pricing"]);
    const takesPayment =
      paymentProviders(body + (pricing?.body ?? ""), links).length > 0 || Boolean(pricing && showsPrice(pricing.text));
    const findings: Finding[] = [];
    const found: string[] = [];
    for (const doc of LEGAL_DOCS) {
      const page = await findPage(ctx, links, doc.path, doc.text, doc.fallbacks);
      const real = page && doc.mustMention.test(page.text) ? page : undefined;
      if (!real) {
        if (doc.key === "refund") {
          // Many terms pages carry the refund rules; only ask when nothing mentions refunds.
          if (takesPayment && !found.includes("Terms of service with refunds")) {
            findings.push({
              checkId: this.id,
              severity: "info",
              title: "No refund policy found",
              location: ctx.target + "/",
              fix: "Say how refunds and cancellations work, on its own page or in your terms. Payment providers and buyers both look for it.",
            });
          }
          continue;
        }
        findings.push({
          checkId: this.id,
          severity: "warning",
          title: `No ${doc.label.toLowerCase()} found`,
          location: ctx.target + "/",
          fix: `Publish a ${doc.label.toLowerCase()} and link it from your footer. Stripe, app stores and most payment providers require one before you take money.`,
          why:
            doc.key === "privacy"
              ? "Collecting emails or running analytics without a privacy policy breaks GDPR and similar laws, and payment providers ask for one."
              : "Without terms you have no stated rules for refunds, abuse or liability when something goes wrong.",
        });
        continue;
      }
      found.push(doc.label);
      if (doc.key === "terms" && /\brefund/i.test(real.text)) found.push("Terms of service with refunds");
      const placeholder = real.text.match(PLACEHOLDER_RE)?.[0];
      if (placeholder) {
        findings.push({
          checkId: this.id,
          severity: "warning",
          title: `${doc.label} looks like an unfilled template`,
          location: real.url,
          fix: `Replace template text such as "${placeholder.slice(0, 40)}" with your real company name, contact and dates.`,
        });
      } else if (real.text.length < 400) {
        findings.push({
          checkId: this.id,
          severity: "info",
          title: `${doc.label} is very short`,
          location: real.url,
          fix: "Check it covers what you collect, why, who you share it with and how to reach you.",
        });
      }
    }
    const shown = found.filter((f) => !f.includes("with refunds"));
    if (shown.length) (ctx.summaries ??= {})[this.id] = `Found ${shown.join(", ").toLowerCase()}`;
    if (findings.length && links.length < MIN_LINKS && !shown.length) throw new CheckNotRun(JS_ONLY);
    return findings;
  },
};

// ---------------------------------------------------------------------------
// Contact
// ---------------------------------------------------------------------------

const CONTACT_PATH = /^\/(contact|contact-us|support|help|about\/contact)$/;
const CONTACT_TEXT = /^(contact|contact us|support|help|get in touch|talk to us)$/;
const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/;

const contactCheck: Check = {
  id: "commercial-contact",
  name: "Contact or support",
  category: CATEGORY,
  categoryWeight: WEIGHT,
  modes: ["passive", "full"],
  pack: PACK,
  async run(ctx) {
    const { body, links } = await homePage(ctx);
    if (links.some((l) => l.href.startsWith("mailto:"))) {
      (ctx.summaries ??= {})[this.id] = "Email link on the home page";
      return [];
    }
    const contact = findLink(links, ctx.target, CONTACT_PATH, CONTACT_TEXT);
    if (contact) {
      (ctx.summaries ??= {})[this.id] = `Linked ${new URL(contact.href).pathname}`;
      return [];
    }
    if (EMAIL_RE.test(visibleText(body))) {
      (ctx.summaries ??= {})[this.id] = "Email address on the home page";
      return [];
    }
    if (links.length < MIN_LINKS) throw new CheckNotRun(JS_ONLY);
    return [
      {
        checkId: this.id,
        severity: "warning",
        title: "No contact or support link found",
        location: ctx.target + "/",
        fix: "Link a support email or contact page from your footer. Payment providers require a way for customers to reach you.",
        why: "A customer with a billing problem and no way to reach you files a chargeback instead.",
      },
    ];
  },
};

// ---------------------------------------------------------------------------
// Email DNS
// ---------------------------------------------------------------------------

/** Hosting domains where every site is a subdomain, so there is no email domain to check. */
const SHARED_HOSTS = [
  "vercel.app", "netlify.app", "pages.dev", "workers.dev", "github.io", "herokuapp.com", "onrender.com",
  "fly.dev", "railway.app", "up.railway.app", "web.app", "firebaseapp.com", "replit.app", "repl.co",
  "lovable.app", "glitch.me", "surge.sh", "azurewebsites.net", "amplifyapp.com", "framer.website",
  "framer.app", "webflow.io", "wixsite.com", "squarespace.com", "carrd.co", "bubbleapps.io", "deno.dev",
];
/** Two-label public suffixes common enough to matter; a full public-suffix list isn't worth the weight here. */
const TWO_LABEL_SUFFIXES = ["co.uk", "org.uk", "ac.uk", "com.au", "net.au", "co.nz", "co.in", "co.jp", "com.br", "com.mx", "co.za", "com.sg", "com.tr", "co.kr"];

/**
 * The domain that sends and receives a site's email: the registrable
 * domain of its host, or null on a shared hosting domain or an IP address.
 * Exported for tests.
 */
export function emailDomain(hostname: string): string | null {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (/^[\d.]+$/.test(host) || host.includes(":") || !host.includes(".")) return null;
  if (SHARED_HOSTS.some((s) => host === s || host.endsWith("." + s))) return null;
  const labels = host.split(".");
  const two = labels.slice(-2).join(".");
  const keep = TWO_LABEL_SUFFIXES.includes(two) ? 3 : 2;
  return labels.slice(-keep).join(".");
}

export interface DnsLookups {
  mx(domain: string): Promise<string[]>;
  txt(domain: string): Promise<string[]>;
}

/**
 * Error codes that mean "no such record" for a name. ENODATA: the name
 * exists without that record type. ENOTFOUND (NXDOMAIN) counts only below
 * the site's own domain (_dmarc.<domain> is normally absent): the site's
 * domain itself serves a page, so NXDOMAIN there means the lookup failed,
 * not that the records are missing, and the check reports "didn't run"
 * instead of telling the owner their email is broken. Exported for tests.
 */
export function isNoRecord(code: string | undefined, name: string, domain: string): boolean {
  if (code === "ENODATA") return true;
  return (code === "ENOTFOUND" || code === "NXDOMAIN") && name !== domain;
}

function realDns(domain: string): DnsLookups {
  const resolver = new Resolver({ timeout: 3000, tries: 2 });
  const quiet = async <T>(name: string, p: Promise<T[]>): Promise<T[]> => {
    try {
      return await p;
    } catch (err) {
      if (isNoRecord((err as NodeJS.ErrnoException).code, name, domain)) return [];
      throw err;
    }
  };
  return {
    mx: async (d) => (await quiet(d, resolver.resolveMx(d))).map((r) => r.exchange),
    txt: async (d) => (await quiet(d, resolver.resolveTxt(d))).map((parts) => parts.join("")),
  };
}

let dns: DnsLookups | null = null;
/** Tests swap in fake DNS answers. */
export function setDnsForTests(fake: DnsLookups | null): void {
  dns = fake;
}

const emailDnsCheck: Check = {
  id: "commercial-email-dns",
  name: "Email deliverability",
  category: CATEGORY,
  categoryWeight: WEIGHT,
  modes: ["passive", "full"],
  pack: PACK,
  async run(ctx) {
    const domain = emailDomain(new URL(ctx.target).hostname);
    if (!domain) throw new CheckNotRun("The site is on a shared hosting address, so there's no email domain of its own to check.");
    const d = dns ?? realDns(domain);
    let mx: string[], txt: string[], dmarc: string[];
    try {
      [mx, txt, dmarc] = await Promise.all([d.mx(domain), d.txt(domain), d.txt(`_dmarc.${domain}`)]);
    } catch (err) {
      throw new CheckNotRun(`DNS lookups for ${domain} didn't answer (${(err as NodeJS.ErrnoException).code ?? "error"}).`);
    }
    const spf = txt.find((t) => /^v=spf1\b/i.test(t.trim()));
    const dmarcRec = dmarc.find((t) => /^v=dmarc1\b/i.test(t.trim()));
    const have = [mx.length ? "MX" : "", spf ? "SPF" : "", dmarcRec ? "DMARC" : ""].filter(Boolean);
    (ctx.summaries ??= {})[this.id] = have.length ? `${domain}: ${have.join(", ")}` : `${domain}: no email records`;
    const where = `DNS for ${domain}`;
    if (!mx.length && !spf && !dmarcRec) {
      return [
        {
          checkId: this.id,
          severity: "info",
          title: "Your domain has no email set up",
          location: where,
          fix: `If you'll send receipts or password resets from @${domain}, add MX, SPF and DMARC records with your email provider first.`,
        },
      ];
    }
    const findings: Finding[] = [];
    if (!mx.length) {
      findings.push({
        checkId: this.id,
        severity: "info",
        title: "No MX record: mail to your domain bounces",
        location: where,
        fix: `Add MX records so replies to support@${domain} and customer emails reach you.`,
      });
    }
    if (!spf) {
      findings.push({
        checkId: this.id,
        severity: "warning",
        title: "No SPF record",
        location: where,
        fix: "Add the SPF TXT record your email provider gives you (for example v=spf1 include:_spf.google.com ~all).",
        fixLink: "https://support.google.com/a/answer/81126",
        why: "Without SPF, Gmail and Outlook can send your receipts and password resets to spam or reject them.",
      });
    }
    if (!dmarcRec) {
      findings.push({
        checkId: this.id,
        severity: "warning",
        title: "No DMARC record",
        location: where,
        fix: `Add a TXT record at _dmarc.${domain}, starting with v=DMARC1; p=none; and a reporting address.`,
        fixLink: "https://support.google.com/a/answer/2466580",
        why: "Gmail and Yahoo require DMARC from bulk senders, and without it anyone can send email that looks like it's from you.",
      });
    }
    return findings;
  },
};

// ---------------------------------------------------------------------------
// Analytics and consent
// ---------------------------------------------------------------------------

/** Analytics tools by a script URL or marker in the page or its bundles. Exported for tests. */
export const ANALYTICS: Array<{ name: string; re: RegExp; setsCookies: boolean }> = [
  { name: "Vercel Analytics", re: /\/_vercel\/insights|va\.vercel-scripts\.com/, setsCookies: false },
  { name: "Plausible", re: /plausible\.io\/js/, setsCookies: false },
  { name: "Fathom", re: /cdn\.usefathom\.com/, setsCookies: false },
  { name: "Simple Analytics", re: /scripts\.simpleanalyticscdn\.com/, setsCookies: false },
  { name: "Umami", re: /umami\.is\/script|data-website-id=["'][0-9a-f-]{36}/, setsCookies: false },
  { name: "Cloudflare Web Analytics", re: /static\.cloudflareinsights\.com/, setsCookies: false },
  { name: "Google Analytics", re: /googletagmanager\.com\/gtag|google-analytics\.com\/(analytics|ga)\.js/, setsCookies: true },
  { name: "Google Tag Manager", re: /googletagmanager\.com\/gtm\.js/, setsCookies: true },
  { name: "PostHog", re: /posthog\.com|posthog-js|\/static\/array\.js/, setsCookies: true },
  { name: "Mixpanel", re: /cdn\.mxpnl\.com|mixpanel-browser/, setsCookies: true },
  { name: "Amplitude", re: /cdn\.amplitude\.com|@amplitude\/analytics/, setsCookies: true },
  { name: "Segment", re: /cdn\.segment\.com/, setsCookies: true },
  { name: "Microsoft Clarity", re: /clarity\.ms\/tag/, setsCookies: true },
  { name: "Hotjar", re: /static\.hotjar\.com/, setsCookies: true },
  { name: "Meta Pixel", re: /connect\.facebook\.net\/[^"']*fbevents/, setsCookies: true },
  { name: "LinkedIn Insight", re: /snap\.licdn\.com/, setsCookies: true },
  { name: "TikTok Pixel", re: /analytics\.tiktok\.com/, setsCookies: true },
];

/** Consent tools, by script or marker. Exported for tests. */
export const CONSENT_RE =
  /cookiebot|onetrust|cdn\.cookielaw\.org|osano|termly|iubenda|cookieyes|klaro|usercentrics|didomi|quantcast\.mgr|cookie-?consent|cookie-?banner|cc-banner|tarteaucitron|complianz|axeptio/i;

/**
 * The home page plus up to six of its same-site script bundles, because
 * analytics libraries such as @vercel/analytics inject their script from
 * JavaScript rather than the HTML. Shared through the scan cache.
 */
async function pageAndBundles(ctx: ScanContext): Promise<string> {
  const { body } = await homePage(ctx);
  const origin = new URL(ctx.target).origin;
  const chunks = extractScriptSrcs(body, ctx.target)
    .filter((u) => u.startsWith(origin))
    .slice(0, 6);
  const parts = [body];
  for (const c of chunks) {
    const js = await cachedGet(ctx, c);
    if (js.status === 200 && js.body) parts.push(js.body);
  }
  return parts.join("\n");
}

/** Analytics tools found in HTML/JS. Exported for tests. */
export function analyticsFound(source: string): Array<{ name: string; setsCookies: boolean }> {
  return ANALYTICS.filter((a) => a.re.test(source)).map(({ name, setsCookies }) => ({ name, setsCookies }));
}

const analyticsCheck: Check = {
  id: "commercial-analytics",
  name: "Analytics",
  category: CATEGORY,
  categoryWeight: WEIGHT,
  modes: ["passive", "full"],
  pack: PACK,
  async run(ctx) {
    const found = analyticsFound(await pageAndBundles(ctx));
    if (found.length) {
      (ctx.summaries ??= {})[this.id] = found.map((a) => a.name).join(", ");
      return [];
    }
    return [
      {
        checkId: this.id,
        severity: "info",
        title: "No analytics found",
        location: ctx.target + "/",
        fix: "Add privacy-friendly analytics (Vercel Web Analytics, Plausible or similar) before launch, so you can see where launch visitors came from and where they dropped off. If you load analytics in a way this scan can't see, ignore this.",
      },
    ];
  },
};

const consentCheck: Check = {
  id: "commercial-consent",
  name: "Cookie consent",
  category: CATEGORY,
  categoryWeight: WEIGHT,
  modes: ["passive", "full"],
  pack: PACK,
  async run(ctx) {
    const source = await pageAndBundles(ctx);
    const trackers = analyticsFound(source).filter((a) => a.setsCookies);
    if (!trackers.length) {
      (ctx.summaries ??= {})[this.id] = "No cookie-setting trackers found";
      return [];
    }
    if (CONSENT_RE.test(source) || /\bcookies?\b[^.]{0,80}\b(accept|consent|preferences|settings)\b/i.test(visibleText(source.slice(0, 400_000)))) {
      (ctx.summaries ??= {})[this.id] = "Consent tool found";
      return [];
    }
    return [
      {
        checkId: this.id,
        severity: "warning",
        title: `${trackers.map((t) => t.name).join(", ")} without a cookie consent banner`,
        location: ctx.target + "/",
        fix: "Ask for consent before loading trackers that set cookies (a consent tool, or Google Consent Mode), or switch to cookieless analytics.",
        why: "EU and UK visitors must agree before tracking cookies are set; regulators can fine sites that skip it.",
      },
    ];
  },
};

export const commercialChecks: Check[] = [
  pricingCheck,
  checkoutCheck,
  legalCheck,
  contactCheck,
  emailDnsCheck,
  analyticsCheck,
  consentCheck,
];
