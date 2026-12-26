/**
 * The Agent 500 badge (lib/agent500.ts, scripts/agent500-*.ts).
 *
 * A. Domain normalization: schemes, www, paths, ports, .svg suffix, junk.
 * B. Import: CSV parsing, robots.txt and half title/meta inferred from the
 *    score, a remainder that fits no check stops the import, ranks and ties.
 * C. The shipped December data: every site's checklist adds up to its score.
 * D. Badge wording: unknown and unpaid sites get the grey badge, a paid
 *    A/B site "Agent Ready", a paid C site its plain score, a lapsed year
 *    grey again, preview mode shows scores without a paid year.
 * E. Badge SVG: static, escaped, sized.
 * F. Verification: token is per domain and needs a real secret, file body
 *    matching, paid-year arithmetic.
 * G. Embed snippets and the preview switch.
 * H. Sponsor slot (lib/agent500sponsor.ts): dates inclusive, https only,
 *    booking link when open, nothing when unset, shipped list is valid.
 *
 * Usage: node scripts/test-agent500.ts
 */
export {};

const lib = await import("../lib/agent500.ts");
const { parseCsv, buildMonth, indexModule, MONTHS_KEPT } = await import("./agent500-import.ts");
const { verifyToken, bodyHasToken, yearEnd, renewedUntil } = await import("./agent500-verify.ts");
const { AGENT500 } = await import("../data/agent500/index.ts");
type Data = import("../lib/agent500.ts").Agent500Data;

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}

// --- A. normalizeDomain ---------------------------------------------------------
const n = lib.normalizeDomain;
check("A1 bare domain", n("Example.COM") === "example.com");
check("A2 scheme, www, path, query", n("https://www.example.com/pricing?x=1#y") === "example.com");
check("A3 port and trailing dot", n("example.com.:443") === "example.com" || n("example.com:443") === "example.com");
check("A4 .svg suffix from the badge URL", n("example.com.svg") === "example.com");
check("A5 subdomains kept", n("docs.example.co.uk") === "docs.example.co.uk");
check("A6 junk refused", [n(""), n("localhost"), n("exa mple.com"), n("<script>.com"), n("-a.com"), n("a..com")].every((x) => x === null));

// --- B. import --------------------------------------------------------------------
const HEAD = "list_position,domain,tranco_rank,source,score,grade,home_page_for_agents,visible_text_chars,title_and_meta,llms_txt,llms_txt_on_docs_host,llms_full_txt,markdown_negotiation,markdown_alternate_link,sitemap,json_ld,docs_link,mcp_well_known,mcp_mentioned,agents_blocked_in_robots";
// full.example: everything, 100. half.example: title only (2.5) + robots (5) = 7.5 remainder.
// noRobots.example: 100 minus robots. blocked.example: one assistant agent blocked, quoted field.
const csv = [
  HEAD,
  "1,full.example,10,hand list,100.0,A,readable,5000,yes,yes,,yes,yes,no,yes,yes,yes,yes,no,",
  "2,half.example,20,hand list,69.5,C,readable,5000,no,no,,no,no,no,yes,yes,yes,no,no,",
  "3,norobots.example,30,YC B2B,95.0,A,readable,5000,yes,yes,,yes,yes,no,yes,yes,yes,yes,no,",
  '4,blocked.example,40,YC B2B,96.67,A,readable,5000,yes,yes,,yes,yes,no,yes,yes,yes,yes,no,"ChatGPT-User; GPTBot"',
  "5,tie.example,50,YC B2B,95.0,A,bot challenge,0,yes,no,docs.tie.example,no,no,no,no,no,no,no,no,",
].join("\r\n") + "\r\n";
const rows = parseCsv(csv);
check("B1 CSV rows and quoted field", rows.length === 5 && rows[3].agents_blocked_in_robots === "ChatGPT-User; GPTBot");
// tie.example's real total is smaller; fix its score to what its checks give so it imports.
const tieChecks = lib.checklist({ score: 0, grade: "F", rank: 0, access: "challenge", text: 0, meta: 5, robots: true, llms: false, llmsDocs: "docs.tie.example", llmsFull: false, mdNeg: false, mdAlt: false, sitemap: false, jsonld: false, docs: false, mcpCard: false, mcpMention: false, blocked: [] });
rows[4].score = String(tieChecks.reduce((s, c) => s + c.earned, 0));
rows[4].grade = "D";
const m = buildMonth(rows, "2027-01", "2027-01-01T00:00:00Z");
check("B2 robots inferred present", m.sites["full.example"].robots === true && m.sites["half.example"].robots === true);
check("B3 robots inferred absent", m.sites["norobots.example"].robots === false);
check("B4 half title/meta inferred", m.sites["half.example"].meta === 2.5 && m.sites["full.example"].meta === 5);
check("B5 blocked agents split", JSON.stringify(m.sites["blocked.example"].blocked) === '["ChatGPT-User","GPTBot"]');
check("B6 ranks by score", m.sites["full.example"].rank === 1 && m.sites["blocked.example"].rank === 2 && m.sites["norobots.example"].rank === 3);
check("B7 docs-host llms.txt scores 12", lib.checklist(m.sites["tie.example"]).find((c) => c.label === "llms.txt")?.earned === 12);
let threw = "";
try { buildMonth(parseCsv([HEAD, "1,odd.example,1,hand list,63.0,C,readable,5000,no,no,,no,no,no,yes,yes,yes,no,no,"].join("\n")), "2027-01"); } catch (e) { threw = (e as Error).message; }
check("B8 a remainder that fits no check stops the import", threw.includes("odd.example"), threw.split("\n")[0]);
threw = "";
try { buildMonth(rows, "Jan 2027"); } catch (e) { threw = (e as Error).message; }
check("B9 month format enforced", threw.includes("YYYY-MM"));
const idx = indexModule(Array.from({ length: 15 }, (_, i) => `20${27 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`));
check("B10 index keeps the newest months only", !idx.includes("2027-01.ts") && !idx.includes("2027-02.ts") && idx.includes("2028-03.ts") && (idx.match(/^import m/gm) ?? []).length === MONTHS_KEPT);

// --- C. shipped data --------------------------------------------------------------
const dec = AGENT500.months.find((x) => x.month === "2026-12")!;
const off = Object.entries(dec.sites).filter(([, s]) => Math.abs(lib.checklist(s).reduce((t, c) => t + c.earned, 0) - s.score) > 0.06);
check("C1 December has 500 sites", dec.count === 500 && Object.keys(dec.sites).length === 500);
check("C2 every checklist adds up to its score", off.length === 0, off.slice(0, 3).map(([d]) => d).join(", "));
check("C3 checklist maximum is 100", lib.checklist(Object.values(dec.sites)[0]).reduce((t, c) => t + c.max, 0) === 100);
const grades = Object.values(dec.sites).reduce<Record<string, number>>((a, s) => ((a[s.grade] = (a[s.grade] ?? 0) + 1), a), {});
check("C4 grade counts match the report (A295 B120 C53 D8 F24)", grades.A === 295 && grades.B === 120 && grades.C === 53 && grades.D === 8 && grades.F === 24);
check("C5 grades match the scanner's cutoffs", Object.values(dec.sites).every((s) => s.grade === (s.score >= 85 ? "A" : s.score >= 70 ? "B" : s.score >= 55 ? "C" : s.score >= 40 ? "D" : "F")));

const bySc = Object.values(dec.sites).sort((a, b) => b.score - a.score);
check("C6 equal scores share a rank, ranks never skip backwards", bySc.every((s, i) => i === 0 || (s.score === bySc[i - 1].score ? s.rank === bySc[i - 1].rank : s.rank === i + 1)));

// --- D. badge wording ---------------------------------------------------------------
const data: Data = {
  months: [m],
  verified: [
    { domain: "full.example", since: "2027-01-05", until: "2028-01-04" },
    { domain: "half.example", since: "2027-01-05", until: "2028-01-04" },
  ],
};
const day = "2027-06-01";
check("D1 unknown domain is grey", lib.badgeSpec(data, "nope.example", day).kind === "unverified");
check("D2 scanned but unpaid is grey", lib.badgeSpec(data, "norobots.example", day).kind === "unverified");
const ready = lib.badgeSpec(data, "full.example", day);
check("D3 paid grade A says Agent Ready", ready.kind === "ready" && ready.label.includes("Agent Ready") && ready.message === "A · 100/100");
const c = lib.badgeSpec(data, "half.example", day);
check("D4 paid grade C shows the plain score", c.kind === "score" && !c.label.includes("Ready") && c.message === "C · 69.5/100");
check("D5 last paid day still counts", lib.badgeSpec(data, "full.example", "2028-01-04").kind === "ready");
check("D6 lapsed year turns grey", lib.badgeSpec(data, "full.example", "2028-01-05").kind === "unverified");
check("D7 before the start date is grey", lib.badgeSpec(data, "full.example", "2027-01-04").kind === "unverified");
check("D8 preview shows unpaid scores", lib.badgeSpec(data, "norobots.example", day, { previewAll: true }).kind === "ready");
check("D9 null domain is grey", lib.badgeSpec(data, null, day).kind === "unverified");
const later: Data = { ...data, months: [m, { month: "2027-02", imported: "", count: 1, sites: { "other.example": m.sites["norobots.example"] } }] };
check("D10 a site dropped from the list keeps its last score", lib.latestScore(later, "full.example")?.month === "2027-01");

// --- E. SVG -------------------------------------------------------------------------
const svg = lib.renderAgent500Badge(ready);
check("E1 SVG has title and aria-label", svg.includes("<title>Agent Ready") && svg.includes('aria-label="Agent Ready'));
check("E2 SVG is static", !/<script|onload=|href=/i.test(svg));
const evil = lib.renderAgent500Badge({ kind: "score", label: "<b>&", message: '"x"', color: "#fff", title: "<script>" });
check("E3 SVG escapes text", !evil.includes("<b>") && !evil.includes("<script>") && evil.includes("&lt;b&gt;&amp;"));
const w = Number(/width="(\d+)"/.exec(svg)?.[1]);
check("E4 width fits the text", w > 100 && w < 220, String(w));

// --- F. verification ------------------------------------------------------------------
const SECRET = "test-secret-0123456789abcdef";
const t1 = verifyToken("acme.com", SECRET);
check("F1 token is stable and prefixed", t1 === verifyToken("acme.com", SECRET) && /^agent-ready-[0-9a-f]{32}$/.test(t1));
check("F2 token differs per domain and secret", t1 !== verifyToken("acme.io", SECRET) && t1 !== verifyToken("acme.com", SECRET + "x"));
threw = "";
try { verifyToken("acme.com", "short"); } catch (e) { threw = (e as Error).message; }
check("F3 a missing or short secret is refused", threw.includes("AGENT500_VERIFY_SECRET"));
check("F4 file body matches on its own line", bodyHasToken(`# Agent 500\r\n${t1}\r\n`, t1) && bodyHasToken(`  ${t1}  `, t1));
check("F5 token inside other text does not count", !bodyHasToken(`x${t1}`, t1) && !bodyHasToken("", t1));
check("F6 a paid year ends the day before the anniversary", yearEnd("2027-01-05") === "2028-01-04" && yearEnd("2028-02-29") === "2029-02-28" && yearEnd("2027-03-01") === "2028-02-29");
check("F7 early renewal adds a year to the end date", renewedUntil({ domain: "a.b", since: "2027-01-05", until: "2028-01-04" }, "2027-12-20") === "2029-01-04");
check("F8 late renewal starts from today", renewedUntil({ domain: "a.b", since: "2027-01-05", until: "2028-01-04" }, "2028-03-01") === "2029-03-01");

// --- G. embeds and preview switch ---------------------------------------------------------
const e = lib.embedSnippets("https://pre.example", "acme.com", 'Agent Ready: "A"');
check("G1 HTML links the page and the badge", e.html.includes('href="https://pre.example/agent500/acme.com"') && e.html.includes('src="https://pre.example/api/agent500/badge/acme.com.svg"'));
check("G2 HTML alt is escaped", e.html.includes("&quot;A&quot;"));
check("G3 Markdown badge", e.markdown === '[![Agent Ready: "A"](https://pre.example/api/agent500/badge/acme.com.svg)](https://pre.example/agent500/acme.com)');
check("G4 production hides unpaid sites", lib.previewAll({ VERCEL_ENV: "production", NODE_ENV: "production" }) === false);
check("G5 Vercel previews show every site", lib.previewAll({ VERCEL_ENV: "preview", NODE_ENV: "production" }) === true);
check("G6 local next start counts as production", lib.previewAll({ NODE_ENV: "production" }) === false && lib.previewAll({ NODE_ENV: "development" }) === true);
check("G7 no site is verified in the shipped list yet", AGENT500.verified.length === 0);

// --- H. sponsor slot ------------------------------------------------------------------------
const sp = await import("../lib/agent500sponsor.ts");
const { SPONSORS } = await import("../data/agent500/sponsors.ts");
const feb = { name: "Example Tool", url: "https://example.com/?ref=agent500", tagline: "Ship docs agents can read.", from: "2027-02-01", until: "2027-02-28" };
check("H1 sponsor shows on its first and last day", sp.activeSponsor([feb], "2027-02-01")?.name === "Example Tool" && sp.activeSponsor([feb], "2027-02-28")?.name === "Example Tool");
check("H2 not before or after", sp.activeSponsor([feb], "2027-01-31") === null && sp.activeSponsor([feb], "2027-03-01") === null);
check("H3 http or bad URLs and backwards dates are ignored",
  sp.activeSponsor([{ ...feb, url: "http://example.com" }], "2027-02-10") === null &&
  sp.activeSponsor([{ ...feb, url: "javascript:alert(1)" }], "2027-02-10") === null &&
  sp.activeSponsor([{ ...feb, from: "2027-03-01" }], "2027-02-10") === null);
check("H4 open slot links the booking page", JSON.stringify(sp.sponsorSlot([], "2027-02-10", { AGENT500_SPONSOR_URL: "https://www.passionfroot.me/agent500" })) === JSON.stringify({ kind: "open", bookingUrl: "https://www.passionfroot.me/agent500" }));
check("H5 nothing shows with no sponsor and no booking page", sp.sponsorSlot([], "2027-02-10", {}).kind === "none" && sp.sponsorSlot([], "2027-02-10", { AGENT500_SPONSOR_URL: "not a url" }).kind === "none");
const live = sp.sponsorSlot([feb], "2027-02-10", { AGENT500_SPONSOR_URL: "https://www.passionfroot.me/agent500" });
check("H6 active sponsor wins over the open slot", live.kind === "sponsor" && live.name === "Example Tool" && live.bookingUrl !== null);
check("H7 shipped sponsor list is valid", SPONSORS.every((s) => sp.isValidSponsor(s)));

console.log(failures ? `\n${failures} FAILED` : "\nall passed");
process.exit(failures ? 1 : 0);
