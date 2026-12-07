/**
 * Agent readiness (category weight: 10). Passive.
 *
 * Can an AI agent acting for a visitor read this site and find its way
 * around? Two checks, both single read-only GETs to public paths:
 *
 * - agent-access: the home page isn't a bot challenge, and robots.txt lets
 *   user-triggered agents (ChatGPT-User, Claude-User, Perplexity-User) and
 *   AI search agents (OAI-SearchBot, Claude-SearchBot, PerplexityBot) in.
 *   Blocking AI *training* crawlers is a business choice and is never
 *   flagged.
 * - agent-discovery: llms.txt, llms-full.txt, Markdown for agents (via
 *   `Accept: text/markdown` or a Markdown alternate link), structured data,
 *   and an MCP server card at /.well-known/mcp.json when the page mentions
 *   MCP.
 *
 * Everything here is info or warning, never a blocker: a site can launch
 * without any of it. Ported from the agent-readiness scan of 500 SaaS sites
 * (December 2026).
 */

import type { Check, Finding, ScanContext } from "./types.ts";
import { cachedGet, fetchWithTimeout } from "./types.ts";

const CATEGORY = "Agent readiness";
const WEIGHT = 10;

/** Agents a person sends to read a page for them. Blocking these hides the site from its own visitors. */
export const USER_AGENTS = ["ChatGPT-User", "Claude-User", "Perplexity-User"] as const;
/** AI search crawlers: they decide whether answers can cite the site. */
export const SEARCH_AGENTS = ["OAI-SearchBot", "Claude-SearchBot", "PerplexityBot"] as const;

const LLMS_DOCS = "https://llmstxt.org/";

// ---------------------------------------------------------------------------
// robots.txt: per-agent evaluation for the path "/"
// ---------------------------------------------------------------------------

interface RobotsGroup {
  agents: string[];
  rules: Array<{ allow: boolean; path: string }>;
}

export function parseRobots(body: string): RobotsGroup[] {
  const groups: RobotsGroup[] = [];
  let current: RobotsGroup | null = null;
  let inRules = false;
  for (const raw of body.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, "").trim();
    const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const value = m[2].trim();
    if (key === "user-agent") {
      if (!current || inRules) {
        current = { agents: [], rules: [] };
        groups.push(current);
        inRules = false;
      }
      current.agents.push(value.toLowerCase());
    } else if ((key === "allow" || key === "disallow") && current) {
      inRules = true;
      if (value === "") continue; // an empty Disallow allows everything
      current.rules.push({ allow: key === "allow", path: value });
    }
  }
  return groups;
}

/**
 * True when robots.txt keeps `agent` away from the home page. The
 * User-agent group that names the agent wins, else the `*` group;
 * within it the longest matching rule wins and Allow wins a tie (RFC 9309).
 */
export function blocksHome(groups: RobotsGroup[], agent: string): boolean {
  const token = agent.toLowerCase();
  let group = groups.find((g) => g.agents.includes(token));
  group ??= groups.find((g) => g.agents.includes("*"));
  if (!group) return false;
  let best: { allow: boolean; len: number } | null = null;
  for (const r of group.rules) {
    const pattern = r.path.replace(/\*+$/, "");
    const matches = pattern === "/" || pattern === "" || pattern === "/$" || "/".startsWith(pattern);
    if (!matches) continue;
    const len = r.path.length;
    if (!best || len > best.len || (len === best.len && r.allow)) best = { allow: r.allow, len };
  }
  return best ? !best.allow : false;
}

// ---------------------------------------------------------------------------
// Bot challenge pages
// ---------------------------------------------------------------------------

const STRONG_CHALLENGE_MARKERS = [
  "<title>just a moment...</title>",
  "verify you are human",
  "vercel security checkpoint",
  "human verification",
  "px-captcha",
  "captcha-delivery.com",
];
const CHALLENGE_MARKERS = ["cf-chl", "challenge-platform", "access denied", "attention required", "_incapsula_resource", "ddos protection by"];

/** True when the response is a CDN bot challenge rather than the real page. */
export function looksLikeChallenge(status: number, headers: Record<string, string>, body: string): boolean {
  if ((headers["cf-mitigated"] ?? "").toLowerCase() === "challenge") return true;
  const head = body.slice(0, 20_000).toLowerCase();
  if (status >= 200 && status < 300) {
    return body.length < 20_000 && STRONG_CHALLENGE_MARKERS.some((m) => head.includes(m));
  }
  if ([401, 403, 405, 429, 503].includes(status)) {
    return [...CHALLENGE_MARKERS, ...STRONG_CHALLENGE_MARKERS].some((m) => head.includes(m));
  }
  return false;
}

/** Visible text length of an HTML page without running scripts. */
export function visibleTextLength(html: string): number {
  return html
    .replace(/<(script|style|noscript|template|svg)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&[a-z#0-9]+;/gi, " ")
    .replace(/\s+/g, " ")
    .trim().length;
}

/** A real llms.txt is Markdown starting with an H1, not an HTML fallback page. */
export function looksLikeLlmsTxt(status: number, headers: Record<string, string>, body: string): boolean {
  if (status !== 200 || !body.trim()) return false;
  const type = (headers["content-type"] ?? "").toLowerCase();
  if (type.includes("text/html")) return false;
  const start = body.trimStart().slice(0, 200).toLowerCase();
  if (start.startsWith("<!doctype") || start.startsWith("<html")) return false;
  return /^#\s+\S/m.test(body.slice(0, 2000));
}

function finding(ctx: ScanContext, checkId: string, severity: Finding["severity"], title: string, path: string, fix: string, extra: Partial<Finding> = {}): Finding {
  return { checkId, severity, title, location: ctx.target + path, fix, ...extra };
}

// ---------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------

const accessCheck: Check = {
  id: "agent-access",
  name: "AI agent access",
  category: CATEGORY,
  categoryWeight: WEIGHT,
  modes: ["passive", "full"],
  async run(ctx: ScanContext): Promise<Finding[]> {
    const findings: Finding[] = [];
    const home = await cachedGet(ctx, ctx.target + "/");
    if (home.status === 0) return findings;

    if (looksLikeChallenge(home.status, home.headers, home.body)) {
      findings.push(
        finding(ctx, this.id, "warning", "Home page shows a bot challenge to an identified agent", "/",
          "Let verified AI agents through your CDN's bot rules on public pages (Cloudflare: AI Crawl Control; Vercel: Firewall bot settings). Keep challenges on login and checkout.",
          { why: "An AI assistant asked about your product gets a challenge page and answers from somewhere else." }),
      );
    } else if (home.status === 200) {
      const chars = visibleTextLength(home.body);
      if (chars < 200) {
        findings.push(
          finding(ctx, this.id, "warning", `Home page has almost no text without JavaScript (${chars} characters)`, "/",
            "Render the hero, product and pricing copy on the server (static or server components) so agents that don't run JavaScript can read it."),
        );
      }
    }

    const robots = await cachedGet(ctx, ctx.target + "/robots.txt");
    if (robots.status === 200) {
      const groups = parseRobots(robots.body);
      const users = USER_AGENTS.filter((a) => blocksHome(groups, a));
      const search = SEARCH_AGENTS.filter((a) => blocksHome(groups, a));
      if (users.length) {
        findings.push(
          finding(ctx, this.id, "warning", `robots.txt blocks agents people send to read your site: ${users.join(", ")}`, "/robots.txt",
            "Allow user-triggered agents. To stay out of AI training, block GPTBot, ClaudeBot, Google-Extended and CCBot instead.",
            { fixLink: "https://www.rfc-editor.org/rfc/rfc9309" }),
        );
      }
      if (search.length) {
        findings.push(
          finding(ctx, this.id, "warning", `robots.txt blocks AI search: ${search.join(", ")}`, "/robots.txt",
            "Allow AI search crawlers so answers in ChatGPT, Claude and Perplexity can cite and link you.",
            { fixLink: "https://www.rfc-editor.org/rfc/rfc9309" }),
        );
      }
    }
    return findings;
  },
};

const discoveryCheck: Check = {
  id: "agent-discovery",
  name: "AI agent discovery",
  category: CATEGORY,
  categoryWeight: WEIGHT,
  modes: ["passive", "full"],
  async run(ctx: ScanContext): Promise<Finding[]> {
    const findings: Finding[] = [];
    const home = await cachedGet(ctx, ctx.target + "/");
    if (home.status !== 200 || looksLikeChallenge(home.status, home.headers, home.body)) return findings;

    const found: string[] = [];
    const missing: string[] = [];

    const llms = await cachedGet(ctx, ctx.target + "/llms.txt");
    if (looksLikeLlmsTxt(llms.status, llms.headers, llms.body)) {
      found.push("llms.txt");
      if (!/\]\(\s*[^)\s]+/.test(llms.body)) {
        findings.push(finding(ctx, this.id, "info", "llms.txt has no links", "/llms.txt",
          "List your key pages and docs as Markdown links so an agent knows where to go next.", { fixLink: LLMS_DOCS }));
      } else if (llms.body.length > 200_000) {
        findings.push(finding(ctx, this.id, "info", `llms.txt is very large (${Math.round(llms.body.length / 1000)} KB)`, "/llms.txt",
          "Keep llms.txt a short index and move full text to /llms-full.txt.", { fixLink: LLMS_DOCS }));
      }
    } else {
      missing.push("llms.txt");
      findings.push(finding(ctx, this.id, "info", "No llms.txt", "/llms.txt",
        "Add /llms.txt: an H1 with your product name, a one-line summary and grouped links to your key pages and docs.",
        { fixLink: LLMS_DOCS, why: "It's the map AI agents look for first; 74% of top SaaS sites have one." }));
    }

    const full = await cachedGet(ctx, ctx.target + "/llms-full.txt");
    if (looksLikeLlmsTxt(full.status, full.headers, full.body) || (full.status === 200 && full.body.length > 2000 && !(full.headers["content-type"] ?? "").includes("text/html"))) {
      found.push("llms-full.txt");
    } else {
      missing.push("llms-full.txt");
    }

    // Markdown for agents: content negotiation or an alternate link.
    let markdown = /<link[^>]+type=["']text\/markdown["']/i.test(home.body);
    if (!markdown) {
      try {
        const res = await fetchWithTimeout(ctx.target + "/", 8000, {
          headers: {
            Accept: "text/markdown",
            "User-Agent": "PreLaunchCheck/0.1 (pre-launch security audit; +https://prelaunch-check.vercel.app/privacy)",
          },
        });
        const type = (res.headers.get("content-type") ?? "").toLowerCase();
        await res.arrayBuffer().catch(() => {});
        markdown = res.status === 200 && type.includes("markdown");
      } catch {
        /* treated as not offered */
      }
    }
    if (markdown) found.push("Markdown");
    else {
      missing.push("Markdown");
      findings.push(finding(ctx, this.id, "info", "No Markdown version for agents", "/",
        "Return Markdown when a request sends Accept: text/markdown, or add <link rel=\"alternate\" type=\"text/markdown\" href=\"…\">.",
        { why: "Markdown is several times cheaper for an agent to read than rendered HTML." }));
    }

    if (/<script[^>]+type=["']application\/ld\+json["']/i.test(home.body)) found.push("structured data");
    else {
      missing.push("structured data");
      findings.push(finding(ctx, this.id, "info", "No structured data (JSON-LD)", "/",
        "Add Organization and SoftwareApplication JSON-LD with name, category and price so agents can compare you without guessing.",
        { fixLink: "https://schema.org/SoftwareApplication" }));
    }

    const mentionsMcp = /\bmcp\b|model context protocol/i.test(home.body);
    const card = await cachedGet(ctx, ctx.target + "/.well-known/mcp.json");
    let hasCard = false;
    if (card.status === 200) {
      try {
        hasCard = typeof JSON.parse(card.body) === "object";
      } catch {
        hasCard = false;
      }
    }
    if (hasCard) found.push("MCP card");
    else if (mentionsMcp) {
      missing.push("MCP card");
      findings.push(finding(ctx, this.id, "info", "Mentions MCP but has no /.well-known/mcp.json", "/.well-known/mcp.json",
        "Publish a short JSON card at /.well-known/mcp.json with your MCP server's URL, transport and auth so agents can find it.",
        { why: "Only 20 of the top 500 SaaS sites do this, though 215 mention MCP on their home page." }));
    }

    ctx.summaries ??= {};
    ctx.summaries[this.id] = found.length
      ? `Has ${found.join(", ")}${missing.length ? ` · missing ${missing.join(", ")}` : ""}`
      : `Missing ${missing.join(", ")}`;
    return findings;
  },
};

export const agentChecks: Check[] = [accessCheck, discoveryCheck];
