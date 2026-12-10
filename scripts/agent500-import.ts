/**
 * Import one month of the Agent Readiness Index into the app.
 *
 *   node scripts/agent500-import.ts <scores.csv> --month YYYY-MM
 *
 * Reads the rescan's scans/<month>/scores.csv (the columns of the December
 * 2026 baseline), writes data/agent500/months/<month>.ts and regenerates
 * data/agent500/index.ts so every month on disk is imported. Merging and
 * deploying that change is what refreshes every Agent Ready badge and
 * score page.
 *
 * The CSV has no robots.txt column, and its title_and_meta column is "yes"
 * only when both are present, so two things are inferred from the score:
 * the score minus every other check's points leaves 0, 2.5, 5 or 7.5, where
 * 5 is robots.txt present and 2.5 is a title or a meta description alone.
 * Any other remainder means the scanner's formula changed; the import then
 * stops rather than show a breakdown that does not add up.
 */
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { checklist, normalizeDomain, type Access, type Agent500Month, type Grade, type SiteScore } from "../lib/agent500.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DATA = join(ROOT, "data", "agent500");

const ACCESS: Record<string, Access> = {
  readable: "readable",
  "bot challenge": "challenge",
  "robots.txt blocks generic bots": "robots",
  "error status": "status",
};

/** Minimal RFC 4180 CSV parser (quoted fields, doubled quotes, CRLF). */
export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') q = false;
      else field += c;
    } else if (c === '"') q = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
    } else field += c;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  const [head, ...body] = rows;
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ""])));
}

const yes = (v: string) => v.trim().toLowerCase() === "yes";

/** Turn scores.csv rows into a month. Throws on rows the app cannot represent faithfully. */
export function buildMonth(rows: Record<string, string>[], month: string, imported = new Date().toISOString()): Agent500Month {
  if (!/^\d{4}-\d{2}$/.test(month)) throw new Error(`month must be YYYY-MM, got ${month}`);
  const problems: string[] = [];
  const entries: [string, SiteScore][] = [];
  for (const r of rows) {
    const domain = normalizeDomain(r.domain);
    if (!domain) { problems.push(`bad domain ${JSON.stringify(r.domain)}`); continue; }
    const access = ACCESS[r.home_page_for_agents];
    if (!access) { problems.push(`${domain}: unknown access ${JSON.stringify(r.home_page_for_agents)}`); continue; }
    const grade = r.grade as Grade;
    if (!"ABCDF".includes(grade) || grade.length !== 1) { problems.push(`${domain}: bad grade ${r.grade}`); continue; }
    const score = Number(r.score);
    if (!Number.isFinite(score)) { problems.push(`${domain}: bad score ${r.score}`); continue; }
    const site: SiteScore = {
      score,
      grade,
      rank: 0,
      access,
      text: Number(r.visible_text_chars) || 0,
      meta: yes(r.title_and_meta) ? 5 : 0,
      robots: false,
      llms: yes(r.llms_txt),
      llmsDocs: (r.llms_txt_on_docs_host || "").trim(),
      llmsFull: yes(r.llms_full_txt),
      mdNeg: yes(r.markdown_negotiation),
      mdAlt: yes(r.markdown_alternate_link),
      sitemap: yes(r.sitemap),
      jsonld: yes(r.json_ld),
      docs: yes(r.docs_link),
      mcpCard: yes(r.mcp_well_known),
      mcpMention: yes(r.mcp_mentioned),
      blocked: (r.agents_blocked_in_robots || "").split(";").map((s) => s.trim()).filter(Boolean),
    };
    const others = checklist(site).reduce((sum, c) => sum + c.earned, 0);
    const rest = Math.round((score - others) * 100) / 100;
    const near = (x: number) => Math.abs(rest - x) < 0.06;
    if (near(5) || near(7.5)) site.robots = true;
    if ((near(2.5) || near(7.5)) && site.meta === 0) site.meta = 2.5;
    if (![0, 2.5, 5, 7.5].some(near) || ((near(2.5) || near(7.5)) && site.meta !== 2.5)) {
      problems.push(`${domain}: checks add to ${others}, score is ${score}`);
    }
    entries.push([domain, site]);
  }
  if (problems.length) throw new Error(`import stopped, ${problems.length} problem(s):\n  ${problems.slice(0, 20).join("\n  ")}`);
  // Rank by score, ties share the better rank.
  const sorted = [...entries].sort((a, b) => b[1].score - a[1].score);
  sorted.forEach(([, s], i) => { s.rank = i > 0 && s.score === sorted[i - 1][1].score ? sorted[i - 1][1].rank : i + 1; });
  entries.sort((a, b) => a[1].rank - b[1].rank || a[0].localeCompare(b[0]));
  return { month, imported, count: entries.length, sites: Object.fromEntries(entries) };
}

export function monthModule(m: Agent500Month): string {
  const lines = Object.entries(m.sites).map(([d, s]) => `    ${JSON.stringify(d)}: ${JSON.stringify(s)},`);
  return `// Generated by scripts/agent500-import.ts from the Agent Readiness Index scan. Do not edit by hand.
import type { Agent500Month } from "../../../lib/agent500.ts";

const month: Agent500Month = {
  month: ${JSON.stringify(m.month)},
  imported: ${JSON.stringify(m.imported)},
  count: ${m.count},
  sites: {
${lines.join("\n")}
  },
};

export default month;
`;
}

/** Months the app ships: the newest 13, so score pages show a year of history without the bundle growing forever. */
export const MONTHS_KEPT = 13;

export function indexModule(months: string[]): string {
  const sorted = [...months].sort().slice(-MONTHS_KEPT);
  const id = (m: string) => `m${m.replace("-", "_")}`;
  return `// Generated by scripts/agent500-import.ts. Lists the newest ${MONTHS_KEPT} imported months, oldest first. Do not edit by hand.
import type { Agent500Data } from "../../lib/agent500.ts";
import { VERIFIED } from "./verified.ts";
${sorted.map((m) => `import ${id(m)} from "./months/${m}.ts";`).join("\n")}

export const AGENT500: Agent500Data = {
  months: [${sorted.map(id).join(", ")}],
  verified: VERIFIED,
};
`;
}

function main(argv: string[]): void {
  const csvPath = argv.find((a) => !a.startsWith("--"));
  const mi = argv.indexOf("--month");
  const month = mi >= 0 ? argv[mi + 1] : "";
  if (!csvPath || !month) {
    console.error("usage: node scripts/agent500-import.ts <scores.csv> --month YYYY-MM");
    process.exit(2);
  }
  const m = buildMonth(parseCsv(readFileSync(csvPath, "utf8")), month);
  mkdirSync(join(DATA, "months"), { recursive: true });
  writeFileSync(join(DATA, "months", `${month}.ts`), monthModule(m));
  const months = readdirSync(join(DATA, "months")).filter((f) => /^\d{4}-\d{2}\.ts$/.test(f)).map((f) => f.slice(0, 7));
  writeFileSync(join(DATA, "index.ts"), indexModule(months));
  const grades = Object.values(m.sites).reduce<Record<string, number>>((acc, s) => ((acc[s.grade] = (acc[s.grade] ?? 0) + 1), acc), {});
  console.log(`imported ${m.count} sites for ${month} (${Object.entries(grades).map(([g, n]) => `${g} ${n}`).join(", ")}); months on disk: ${months.sort().join(", ")}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main(process.argv.slice(2));
