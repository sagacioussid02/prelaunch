/**
 * The Agent 500: a monthly ranking of 500 SaaS sites by how ready they are
 * for AI agents, and the paid "Agent Ready" badge sold to those sites.
 *
 * Scores are produced outside this app by the Agent Readiness Index rescan
 * (a stdlib Python scanner run on the 1st of each month). Each month's
 * scores.csv is converted by scripts/agent500-import.ts into
 * data/agent500/months/<YYYY-MM>.ts, so a merged import PR plus its deploy
 * is what refreshes every badge and score page. No database involved.
 *
 * Paid sites are listed in data/agent500/verified.ts with a paid-through
 * date. The repo is public, so that file holds domains and dates only:
 * never buyer emails, sale ids or license keys.
 *
 * Everything in this module is pure (data passed in), so plain `node` tests
 * can exercise it without Next.js.
 */

export type Grade = "A" | "B" | "C" | "D" | "F";

/** How the scanner could read the home page. */
export type Access = "readable" | "challenge" | "robots" | "status";

/** One site in one month's scan. Field names are short on purpose: 500 rows a month ship in the bundle. */
export interface SiteScore {
  /** Score out of 100, as the scanner computed it. */
  score: number;
  grade: Grade;
  /** Rank by score among the 500 that month (ties share a rank). */
  rank: number;
  access: Access;
  /** Visible text characters in the home page HTML. */
  text: number;
  /** Points for title and meta description: 5 both, 2.5 one of them (inferred at import), 0 neither. */
  meta: 0 | 2.5 | 5;
  /** robots.txt present (inferred from the score at import). */
  robots: boolean;
  /** llms.txt on the site itself. */
  llms: boolean;
  /** Host of a docs site that has llms.txt when the main site has none, else "". */
  llmsDocs: string;
  llmsFull: boolean;
  /** Serves Markdown on Accept: text/markdown. */
  mdNeg: boolean;
  /** Links a Markdown alternate from the home page. */
  mdAlt: boolean;
  sitemap: boolean;
  jsonld: boolean;
  docs: boolean;
  mcpCard: boolean;
  mcpMention: boolean;
  /** User agents robots.txt blocks from "/", as the scanner names them. */
  blocked: string[];
}

export interface Agent500Month {
  /** YYYY-MM */
  month: string;
  /** ISO time the import ran. */
  imported: string;
  /** Number of sites in the month. */
  count: number;
  sites: Record<string, SiteScore>;
}

export interface VerifiedSite {
  domain: string;
  /** YYYY-MM-DD the badge was switched on. */
  since: string;
  /** YYYY-MM-DD the paid year runs through (inclusive). Renewal moves it on a year. */
  until: string;
}

export interface Agent500Data {
  /** Oldest first. */
  months: Agent500Month[];
  verified: VerifiedSite[];
}

/** Agents whose robots.txt access counts toward the score (same lists as the scanner). */
export const USER_AGENTS = ["ChatGPT-User", "Claude-User", "Perplexity-User"];
export const SEARCH_AGENTS = ["OAI-SearchBot", "Claude-SearchBot", "PerplexityBot"];

/** Grades that earn the "Agent Ready" wording. Below this the badge shows the plain score. */
export const READY_GRADES: readonly Grade[] = ["A", "B"];

export const GRADE_COLORS: Record<Grade, string> = {
  A: "#2ea44f",
  B: "#7cb342",
  C: "#dfb317",
  D: "#fe7d37",
  F: "#e05d44",
};
const GREY = "#9f9f9f";

// ------------------------------------------------------------------ domains

/**
 * Normalize what someone typed or put in a URL to the bare domain used as a
 * key: lowercase, no scheme, no "www.", no path, port, query or trailing dot.
 * Returns null for anything that is not a plausible hostname.
 */
export function normalizeDomain(raw: string): string | null {
  let d = String(raw ?? "").trim().toLowerCase();
  d = d.replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
  d = d.replace(/[/?#].*$/, "").replace(/:\d+$/, "").replace(/\.$/, "");
  d = d.replace(/^www\./, "");
  if (d.endsWith(".svg")) d = d.slice(0, -4);
  if (d.length < 3 || d.length > 253) return null;
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(d)) return null;
  return d;
}

// ------------------------------------------------------------------ lookups

export function latestMonth(data: Agent500Data): Agent500Month | null {
  return data.months.length ? data.months[data.months.length - 1] : null;
}

/** The site's newest score and the month it is from (a site dropped from the list keeps its last one). */
export function latestScore(data: Agent500Data, domain: string): { month: string; site: SiteScore } | null {
  for (let i = data.months.length - 1; i >= 0; i--) {
    const site = data.months[i].sites[domain];
    if (site) return { month: data.months[i].month, site };
  }
  return null;
}

/** Score per month, oldest first, only months that include the site. */
export function history(data: Agent500Data, domain: string): { month: string; score: number; grade: Grade; rank: number }[] {
  return data.months
    .filter((m) => m.sites[domain])
    .map((m) => ({ month: m.month, score: m.sites[domain].score, grade: m.sites[domain].grade, rank: m.sites[domain].rank }));
}

/** Today as YYYY-MM-DD in UTC. */
export function today(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/** The verified entry if the domain's paid year covers `day`, else null. */
export function activeVerification(data: Agent500Data, domain: string, day: string = today()): VerifiedSite | null {
  const v = data.verified.find((x) => x.domain === domain);
  if (!v) return null;
  return v.since <= day && day <= v.until ? v : null;
}

/** 92 → "92", 69.5 → "69.5": rounding would show 70 next to a grade C. */
export function formatScore(n: number): string {
  const r = Math.round(n * 10) / 10;
  return Number.isInteger(r) ? String(r) : r.toFixed(1);
}

export function isReady(site: SiteScore): boolean {
  return READY_GRADES.includes(site.grade);
}

// ------------------------------------------------------------------ checklist

export interface CheckLine {
  label: string;
  earned: number;
  max: number;
  /** One line on what the check looks for, or how to earn it. */
  hint: string;
}

/**
 * Rebuild the scanner's point breakdown from a site's row. Mirrors
 * score() in the index's site_check.py; scripts/test-agent500.ts checks
 * the lines add up to the stored score for every December site.
 */
export function checklist(s: SiteScore): CheckLine[] {
  const readable = s.access === "readable";
  const openUser = USER_AGENTS.filter((a) => !s.blocked.includes(a)).length;
  const openSearch = SEARCH_AGENTS.filter((a) => !s.blocked.includes(a)).length;
  const r2 = (n: number) => Math.round(n * 100) / 100;
  return [
    {
      label: "Home page readable by agents",
      earned: readable ? 20 : 0,
      max: 20,
      hint: readable
        ? "A plain HTTP agent gets the real home page."
        : s.access === "challenge"
          ? "Agents get a bot challenge instead of the page."
          : s.access === "robots"
            ? "robots.txt blocks generic agents from the home page."
            : "The home page answered with an error status.",
    },
    {
      label: "Content in the HTML",
      earned: readable ? (s.text >= 800 ? 10 : s.text >= 200 ? 5 : 0) : 0,
      max: 10,
      hint: "At least 800 characters of text without running JavaScript.",
    },
    {
      label: "Title and meta description",
      earned: s.meta,
      max: 5,
      hint: s.meta === 2.5 ? "Only one of the two is on the home page." : "Both present on the home page.",
    },
    { label: "robots.txt", earned: s.robots ? 5 : 0, max: 5, hint: "A robots.txt file at the site root." },
    {
      label: "Assistant browsing agents allowed",
      earned: r2((10 * openUser) / USER_AGENTS.length),
      max: 10,
      hint: `${USER_AGENTS.join(", ")} may fetch the home page.`,
    },
    {
      label: "AI search crawlers allowed",
      earned: r2((10 * openSearch) / SEARCH_AGENTS.length),
      max: 10,
      hint: `${SEARCH_AGENTS.join(", ")} may fetch the home page.`,
    },
    {
      label: "llms.txt",
      earned: s.llms ? 15 : s.llmsDocs ? 12 : 0,
      max: 15,
      hint: s.llms ? "Found at the site root." : s.llmsDocs ? `Found on ${s.llmsDocs}, not on the main site.` : "A /llms.txt guide for agents.",
    },
    { label: "llms-full.txt", earned: s.llmsFull ? 5 : 0, max: 5, hint: "The full docs in one text file." },
    {
      label: "Markdown for agents",
      earned: s.mdNeg || s.mdAlt ? 5 : 0,
      max: 5,
      hint: "Markdown on Accept: text/markdown, or a linked Markdown version.",
    },
    { label: "Sitemap", earned: s.sitemap ? 4 : 0, max: 4, hint: "A sitemap listed in robots.txt or at /sitemap.xml." },
    { label: "Structured data (JSON-LD)", earned: s.jsonld ? 4 : 0, max: 4, hint: "schema.org JSON-LD on the home page." },
    { label: "Docs link on the home page", earned: s.docs ? 4 : 0, max: 4, hint: "A visible link to documentation." },
    {
      label: "MCP server advertised",
      earned: s.mcpCard || s.mcpMention ? 3 : 0,
      max: 3,
      hint: s.mcpCard ? "/.well-known/mcp.json found." : "An MCP card at /.well-known/mcp.json, or a mention on the home page.",
    },
  ];
}

// ------------------------------------------------------------------ badge

export type BadgeKind = "ready" | "score" | "unverified";

export interface BadgeSpec {
  kind: BadgeKind;
  label: string;
  message: string;
  color: string;
  /** Accessible text, also used as the SVG <title>. */
  title: string;
}

/**
 * What the badge says for a domain today. Only a site with an active paid
 * year gets its score on the badge; "Agent Ready" also needs grade A or B,
 * so a paid badge never overstates a site that slipped. Anything else
 * (unknown domain, lapsed year) gets a grey "not verified" badge, so old
 * embeds stop vouching for a site the day its year ends.
 */
export function badgeSpec(data: Agent500Data, domain: string | null, day: string = today(), opts: { previewAll?: boolean } = {}): BadgeSpec {
  const notVerified: BadgeSpec = {
    kind: "unverified",
    label: "Agent 500",
    message: "not verified",
    color: GREY,
    title: "Agent 500: not verified",
  };
  if (!domain) return notVerified;
  const latest = latestScore(data, domain);
  if (!latest) return notVerified;
  if (!opts.previewAll && !activeVerification(data, domain, day)) return notVerified;
  const { site, month } = latest;
  const score = formatScore(site.score);
  if (isReady(site)) {
    return {
      kind: "ready",
      label: "✓ Agent Ready",
      message: `${site.grade} · ${score}/100`,
      color: GRADE_COLORS[site.grade],
      title: `Agent Ready: grade ${site.grade}, ${score}/100 in The Agent 500 (${month})`,
    };
  }
  return {
    kind: "score",
    label: "Agent 500",
    message: `${site.grade} · ${score}/100`,
    color: GRADE_COLORS[site.grade],
    title: `Agent 500: grade ${site.grade}, ${score}/100 (${month})`,
  };
}

/** Rough Verdana 11px advance widths, enough to size the two halves. */
function textWidth(s: string): number {
  let w = 0;
  for (const ch of s) {
    if (/[ilI.,:;|!'·]/.test(ch)) w += 3.7;
    else if (/[mwMW]/.test(ch)) w += 10.5;
    else if (/[A-Z0-9]/.test(ch)) w += 7.6;
    else if (ch === " ") w += 3.9;
    else if (ch === "/") w += 4.7;
    else if (ch === "✓") w += 8.5;
    else w += 6.5;
  }
  return Math.ceil(w);
}

function escXml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Shields.io-style two-part badge. Static SVG: no scripts, no external refs. */
export function renderAgent500Badge(spec: BadgeSpec): string {
  const pad = 6;
  const lw = textWidth(spec.label) + pad * 2;
  const mw = textWidth(spec.message) + pad * 2;
  const w = lw + mw;
  const label = escXml(spec.label);
  const message = escXml(spec.message);
  const title = escXml(spec.title);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="20" role="img" aria-label="${title}">
  <title>${title}</title>
  <linearGradient id="s" x2="0" y2="100%"><stop offset="0" stop-color="#bbb" stop-opacity=".1"/><stop offset="1" stop-opacity=".1"/></linearGradient>
  <clipPath id="r"><rect width="${w}" height="20" rx="3" fill="#fff"/></clipPath>
  <g clip-path="url(#r)">
    <rect width="${lw}" height="20" fill="#24292f"/>
    <rect x="${lw}" width="${mw}" height="20" fill="${spec.color}"/>
    <rect width="${w}" height="20" fill="url(#s)"/>
  </g>
  <g fill="#fff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" font-size="11">
    <text x="${lw / 2}" y="15" fill="#010101" fill-opacity=".3">${label}</text>
    <text x="${lw / 2}" y="14">${label}</text>
    <text x="${lw + mw / 2}" y="15" fill="#010101" fill-opacity=".3">${message}</text>
    <text x="${lw + mw / 2}" y="14">${message}</text>
  </g>
</svg>`;
}

/** HTML and Markdown a verified site pastes into its pages or README. */
export function embedSnippets(origin: string, domain: string, alt: string): { html: string; markdown: string; badgeUrl: string; pageUrl: string } {
  const badgeUrl = `${origin}/api/agent500/badge/${domain}.svg`;
  const pageUrl = `${origin}/agent500/${domain}`;
  const a = escXml(alt);
  return {
    badgeUrl,
    pageUrl,
    html: `<a href="${pageUrl}" target="_blank" rel="noopener"><img src="${badgeUrl}" alt="${a}" height="20"></a>`,
    markdown: `[![${alt.replace(/[[\]]/g, "")}](${badgeUrl})](${pageUrl})`,
  };
}

// ------------------------------------------------------------------ previews

/**
 * Production shows score pages and score badges only for verified sites:
 * the free summary names no laggards, and the scanner can miss an llms.txt
 * on an unusual host. Preview and local builds show every site (noindex)
 * so the pages can be reviewed before anyone buys.
 */
export function previewAll(env: Record<string, string | undefined> = process.env): boolean {
  if (env.VERCEL_ENV) return env.VERCEL_ENV !== "production";
  return env.NODE_ENV !== "production";
}
