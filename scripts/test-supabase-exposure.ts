/**
 * Supabase data exposure test (lib/checks/supabase.ts) against a fake
 * Supabase project — no network, no real project, no packages needed.
 *
 * A. Finding the project, the public key, tables and buckets in page code.
 *    A service-role key is never picked, Array.from/Buffer.from are skipped.
 * B. The probe: readable / empty / protected / missing tables, listable and
 *    closed buckets, counts from Content-Range, only reads, only the public
 *    key, only the project's host, no RPC.
 * C. Findings: blocker for personal-looking data, warning otherwise, column
 *    names but never row values, summary line.
 * D. The gate: no ownership proof (or a passive scan) means "didn't run"
 *    and not a single request to Supabase.
 * E. The real fetcher refuses any host that isn't <ref>.supabase.co.
 * F. proveOwnership: verified monitor + the file still matching, same
 *    origin only, fails closed.
 *
 * Usage: node scripts/test-supabase-exposure.ts
 */
import {
  decodeJwtPayload,
  exposureFindings,
  exposureSummary,
  findResourceNames,
  findSupabaseProject,
  isSupabaseProjectHost,
  makeSupabaseExposureCheck,
  MAX_TABLES,
  OWNERSHIP_REQUIRED_REASON,
  probeSupabase,
  supabaseFetch,
  totalFromContentRange,
} from "../lib/checks/supabase.ts";
import type { ProbeFetch, ProbeResponse } from "../lib/checks/supabase.ts";
import { CheckNotRun } from "../lib/checks/types.ts";
import type { CachedResponse, Finding, ScanContext } from "../lib/checks/types.ts";
import { proveOwnership, VERIFICATION_PATH } from "../lib/ownership.ts";

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}

// Fake keys, assembled at runtime so no JWT-shaped literal sits in source.
const b64u = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const jwt = (payload: Record<string, unknown>) =>
  `${b64u({ alg: "HS256", typ: "JWT" })}.${b64u(payload)}.${"FIXTURESIGNATURE".repeat(3)}`;
const REF = "abcdefghijklmnopqrst";
const OTHER_REF = "zyxwvutsrqponmlkjihg";
const ANON = jwt({ iss: "supabase", ref: REF, role: "anon", iat: 1, exp: 2 });
const SERVICE = jwt({ iss: "supabase", ref: REF, role: "service_role", iat: 1, exp: 2 });
const OTHER_ANON = jwt({ iss: "supabase", ref: OTHER_REF, role: "anon", iat: 1, exp: 2 });
const PUBLISHABLE = "sb_" + "publishable_" + "FIXTUREabcdefghij0123456789";
const PROJECT_URL = `https://${REF}.supabase.co`;

const BUNDLE = `
var s=createClient("${PROJECT_URL}","${ANON}");
var admin="${SERVICE}";
async function a(e){await e.from("profiles").select("*");await e.from('posts').select("id");
await e.from("orders").select();await e.from("todos").select();await e.from("ghost").select();
var x=Array.from("abc"),y=Buffer.from("aGVsbG8="),z=Uint8Array.from("xyz");
await e.storage.from("uploads").list();await e.storage.from("missing-bucket").list();}
`;

// --- A ------------------------------------------------------------------------
check("A1 decodes a JWT payload", decodeJwtPayload(ANON)?.role === "anon");
check("A2 junk isn't a JWT", decodeJwtPayload("not.a.jwt") === null);
const project = findSupabaseProject([BUNDLE]);
check("A3 finds the project URL", project?.url === PROJECT_URL && project.ref === REF);
check("A4 picks the anon key, never the service-role one", project?.key === ANON && project.keyKind === "anon-jwt");
check("A5 a service-role key alone gives no project", findSupabaseProject([`"${PROJECT_URL}" "${SERVICE}"`]) === null);
check("A6 an sb_secret_ key is never used", findSupabaseProject([`"${PROJECT_URL}" "sb_secret_FIXTUREabcdefghij0123456789"`]) === null);
const pub = findSupabaseProject([`createClient("${PROJECT_URL}","${PUBLISHABLE}")`]);
check("A7 a publishable key works with one project URL", pub?.key === PUBLISHABLE && pub.keyKind === "publishable");
check("A8 a publishable key with two project URLs is ambiguous", findSupabaseProject([`"${PROJECT_URL}" "https://${OTHER_REF}.supabase.co" "${PUBLISHABLE}"`]) === null);
const matched = findSupabaseProject([`"https://${OTHER_REF}.supabase.co" "${ANON}" "${PROJECT_URL}"`]);
check("A9 the anon key's own ref decides the project", matched?.ref === REF);
check("A10 an anon key whose ref has no URL in the code still names its project", findSupabaseProject([`"${OTHER_ANON}"`])?.url === `https://${OTHER_REF}.supabase.co`);
check("A11 lookalike host is not a project URL", findSupabaseProject([`"https://${REF}.supabase.co.evil.com" "${PUBLISHABLE}"`]) === null);
const names = findResourceNames([BUNDLE]);
check("A12 table names from .from()", names.tables.join() === "profiles,posts,orders,todos,ghost", names.tables.join());
check("A13 bucket names from .storage.from()", names.buckets.join() === "uploads,missing-bucket", names.buckets.join());

// --- B ------------------------------------------------------------------------
type Call = { url: string; method: string; headers: Record<string, string>; body?: string };
const calls: Call[] = [];
const ROWS: Record<string, Array<Record<string, unknown>>> = {
  profiles: [{ id: 1, email: "alice@example.com", full_name: "Alice Example", avatar_url: "a.png" }],
  posts: [{ id: 7, title: "Hello world", published_at: "2026-12-01" }],
};
const COUNTS: Record<string, number> = { profiles: 1204, posts: 12 };

function resp(status: number, body: unknown, headers: Record<string, string> = {}): ProbeResponse {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return { status, header: (n) => headers[n.toLowerCase()] ?? null, text: async () => text };
}

const fakeSupabase: ProbeFetch = async (url, init) => {
  calls.push({ url, method: init.method, headers: init.headers, body: init.body });
  const u = new URL(url);
  if (u.origin !== PROJECT_URL) return resp(599, "wrong host");
  if (u.pathname === "/rest/v1/") return resp(401, { message: "Access to schema is forbidden" });
  if (u.pathname === "/storage/v1/bucket") return resp(200, [{ id: "avatars", name: "avatars", public: true }]);
  const table = /^\/rest\/v1\/([^/]+)$/.exec(u.pathname)?.[1];
  if (table) {
    if (table === "orders") return resp(401, { code: "42501", message: "permission denied for table orders" });
    if (table === "ghost") return resp(404, { code: "PGRST205", message: "Could not find the table" });
    if (table === "todos") return resp(200, [], { "content-range": "*/0" });
    if (init.method === "HEAD") return resp(200, "", { "content-range": `0-0/${COUNTS[table]}` });
    return resp(200, ROWS[table].slice(0, 1), { "content-range": "0-0/*" });
  }
  const bucket = /^\/storage\/v1\/object\/list\/(.+)$/.exec(u.pathname)?.[1];
  if (bucket) {
    if (bucket === "uploads") return resp(200, [{ name: "passport-scan.pdf", id: "1" }]);
    if (bucket === "avatars") return resp(200, []);
    return resp(400, { statusCode: "404", error: "Bucket not found", message: "Bucket not found" });
  }
  return resp(404, "not found");
};

const report = await probeSupabase(project!, names, fakeSupabase);
const byName = Object.fromEntries(report.tables.map((t) => [t.name, t]));
check("B1 open table is readable, with its count", byName.profiles?.state === "readable" && byName.profiles.rows === 1204);
check("B2 public table is readable", byName.posts?.state === "readable" && byName.posts.rows === 12);
check("B3 permission-denied table is protected", byName.orders?.state === "protected");
check("B4 RLS-on table answers no rows", byName.todos?.state === "no_rows");
check("B5 unknown name is missing", byName.ghost?.state === "missing");
check("B6 only column names are kept", JSON.stringify(byName.profiles.columns) === JSON.stringify(["id", "email", "full_name", "avatar_url"]));
const buckets = Object.fromEntries(report.buckets.map((b) => [b.name, b]));
check("B7 bucket from the project's list is added, public flag kept", buckets.avatars?.state === "empty_or_protected" && buckets.avatars.public === true);
check("B8 listable bucket", buckets.uploads?.state === "listable");
check("B9 missing bucket", buckets["missing-bucket"]?.state === "missing");
check("B10 every request goes to the project only", calls.every((c) => new URL(c.url).origin === PROJECT_URL));
check("B11 only reads: GET/HEAD, POST only to storage list", calls.every((c) => c.method === "GET" || c.method === "HEAD" || (c.method === "POST" && c.url.includes("/storage/v1/object/list/"))));
check("B12 no RPC calls", !calls.some((c) => c.url.includes("/rpc/")));
check("B13 only the anon key is sent", calls.every((c) => c.headers.apikey === ANON && c.headers.Authorization === `Bearer ${ANON}`));
check("B14 the service-role key is never sent", !JSON.stringify(calls).includes(SERVICE));
check("B15 counts only run on readable tables", calls.filter((c) => c.method === "HEAD").map((c) => new URL(c.url).pathname).sort().join() === "/rest/v1/posts,/rest/v1/profiles");
check("B16 table reads ask for one row", calls.filter((c) => c.method === "GET" && /\/rest\/v1\/\w+/.test(c.url)).every((c) => c.url.endsWith("limit=1")));
check("B17 storage list asks for one entry", calls.filter((c) => c.method === "POST").every((c) => JSON.parse(c.body ?? "{}").limit === 1));

calls.length = 0;
const pubReport = await probeSupabase({ ...project!, key: PUBLISHABLE, keyKind: "publishable" }, { tables: ["posts"], buckets: [] }, fakeSupabase);
check("B18 a publishable key goes in apikey only", pubReport.tables[0]?.state === "readable" && calls.every((c) => c.headers.apikey === PUBLISHABLE && !("Authorization" in c.headers)));

const many = Array.from({ length: MAX_TABLES + 5 }, (_, i) => `t${i}`);
calls.length = 0;
const capped = await probeSupabase(project!, { tables: many, buckets: [] }, fakeSupabase);
check("B19 tables are capped", capped.tables.length === MAX_TABLES && capped.untested === 5, `${capped.tables.length} tested, ${capped.untested} untested`);
let t = 0;
const budgeted = await probeSupabase(project!, { tables: ["posts", "profiles", "todos"], buckets: [] }, fakeSupabase, { budgetMs: 10, now: () => (t += 100) });
check("B20 past the time budget no table or bucket is read", budgeted.tables.length === 0 && budgeted.buckets.length === 0 && budgeted.untested === 4, `untested ${budgeted.untested}`);
check("B21 Content-Range totals", totalFromContentRange("0-0/57") === 57 && totalFromContentRange("*/0") === 0 && totalFromContentRange("0-0/*") === null && totalFromContentRange(null) === null);

const throwing: ProbeFetch = async () => {
  throw new Error("network down");
};
const down = await probeSupabase(project!, { tables: ["posts"], buckets: ["uploads"] }, throwing);
check("B22 network errors are 'unknown', never 'safe'", down.tables[0]?.state === "unknown" && down.buckets[0]?.state === "unknown");

// --- C ------------------------------------------------------------------------
const findings = exposureFindings("supabase-data-exposure", project!, report);
const fProfiles = findings.find((f) => f.title.includes('"profiles"'));
const fPosts = findings.find((f) => f.title.includes('"posts"'));
const fUploads = findings.find((f) => f.title.includes('"uploads"'));
check("C1 personal-looking table is a blocker", fProfiles?.severity === "blocker" && /1,204 rows/.test(fProfiles.title));
check("C2 the finding names columns, personal ones first", /email, full_name/.test(fProfiles?.why ?? ""), fProfiles?.why);
check("C3 a public-looking table is a warning", fPosts?.severity === "warning");
check("C4 a listable bucket is a warning", fUploads?.severity === "warning");
check("C5 nothing protected or missing is reported", findings.length === 3, findings.map((f) => f.title).join(" | "));
const summary = exposureSummary(report);
check("C6 summary line", summary === "Tested 4 tables and 2 buckets · 2 tables readable by anyone, 1 bucket listable", summary);
const shown = JSON.stringify(findings) + summary;
check("C7 no row values or file names ever appear", !/alice@example\.com|Alice Example|Hello world|passport-scan/.test(shown));
check("C8 the key never appears in findings", !shown.includes(ANON));
check("C9 every finding has a fix and a docs link", findings.every((f: Finding) => f.fix.length > 20 && /^https:\/\/supabase\.com\/docs\//.test(f.fixLink ?? "")));
check("C10 all closed reads 'nothing readable'", exposureSummary({ tables: [{ name: "todos", state: "no_rows" }], buckets: [], untested: 0 }) === "Tested 1 table · nothing readable without signing in");

// --- D ------------------------------------------------------------------------
function ctxFor(mode: "full" | "passive", owned: boolean): ScanContext {
  const target = "https://site.test";
  const cache = new Map<string, CachedResponse>();
  cache.set(`${target}/`, { status: 200, headers: {}, url: `${target}/`, body: `<script src="/_next/static/chunks/app.js"></script>` });
  cache.set(`${target}/_next/static/chunks/app.js`, { status: 200, headers: {}, url: "", body: BUNDLE });
  return {
    target, mode, cache, scanId: "supabase-test", screenshots: [],
    ...(owned ? { ownership: { via: "verified-monitor" as const, monitorId: "m1", checkedAt: new Date(0).toISOString() } } : {}),
  };
}
async function runGate(mode: "full" | "passive", owned: boolean) {
  calls.length = 0;
  const c = makeSupabaseExposureCheck({ fetch: fakeSupabase });
  try {
    const out = await c.run(ctxFor(mode, owned));
    return { notRun: false, reason: "", findings: out };
  } catch (e) {
    return { notRun: e instanceof CheckNotRun, reason: (e as Error).message, findings: [] as Finding[] };
  }
}
const noProof = await runGate("full", false);
check("D1 full scan without ownership proof doesn't run", noProof.notRun && noProof.reason === OWNERSHIP_REQUIRED_REASON);
check("D2 ... and sends nothing to Supabase", calls.length === 0, `${calls.length} calls`);
const passive = await runGate("passive", true);
check("D3 a passive scan never runs it, even with proof", passive.notRun && calls.length === 0);
const owned = await runGate("full", true);
check("D4 owner-verified full scan runs and reports", !owned.notRun && owned.findings.length === 3 && calls.length > 0);
const c2 = makeSupabaseExposureCheck({ fetch: fakeSupabase });
check("D5 it is full-mode only in the registry sense", c2.modes.length === 1 && c2.modes[0] === "full");
const noSb = ctxFor("full", true);
noSb.cache.set("https://site.test/_next/static/chunks/app.js", { status: 200, headers: {}, url: "", body: "console.log(1)" });
calls.length = 0;
const noSbOut = await c2.run(noSb);
check("D6 a site without Supabase passes quietly", noSbOut.length === 0 && calls.length === 0 && /No Supabase/.test(noSb.summaries?.["supabase-data-exposure"] ?? ""));

// --- E ------------------------------------------------------------------------
async function refuses(url: string): Promise<boolean> {
  try {
    await supabaseFetch(url, { method: "GET", headers: {} });
    return false;
  } catch (e) {
    return /non-Supabase host/.test((e as Error).message);
  }
}
check("E1 host shape", isSupabaseProjectHost(`${REF}.supabase.co`) && !isSupabaseProjectHost("supabase.co") && !isSupabaseProjectHost(`${REF}.supabase.co.evil.com`) && !isSupabaseProjectHost("ABCDEFGHIJKLMNOPQRST.supabase.co"));
check("E2 refuses another host", await refuses("https://example.com/rest/v1/x"));
check("E3 refuses a lookalike host", await refuses(`https://${REF}.supabase.co.evil.com/rest/v1/x`));
check("E4 refuses plain http", await refuses(`http://${REF}.supabase.co/rest/v1/x`));
check("E5 refuses the metadata address", await refuses("https://169.254.169.254/latest/meta-data"));

// --- F ------------------------------------------------------------------------
const TOKEN = "claimtoken0123456789abcdef";
const files = new Map<string, { status: number; body: string }>([
  [`https://site.test${VERIFICATION_PATH}`, { status: 200, body: `${TOKEN}\n` }],
]);
const fetchFile = async (u: string) => files.get(u) ?? { status: 404, body: "" };
const verified = { id: "m1", url: "https://site.test", domainVerified: true, verificationToken: TOKEN };
const ok = await proveOwnership("https://site.test/pricing", [verified], fetchFile, () => new Date(0));
check("F1 verified monitor + matching file proves ownership", ok.ok && ok.proof.monitorId === "m1" && ok.proof.checkedAt === new Date(0).toISOString());
check("F2 unverified monitor doesn't count", !(await proveOwnership("https://site.test", [{ ...verified, domainVerified: false }], fetchFile)).ok);
check("F3 another origin doesn't count", !(await proveOwnership("https://other.test", [verified], fetchFile)).ok);
check("F4 a subdomain doesn't count", !(await proveOwnership("https://app.site.test", [verified], fetchFile)).ok);
check("F5 file taken down or changed: no proof", !(await proveOwnership("https://site.test", [{ ...verified, verificationToken: "rotated-token" }], fetchFile)).ok);
check("F6 fetch error fails closed", !(await proveOwnership("https://site.test", [verified], async () => { throw new Error("down"); })).ok);
check("F7 no monitors, no proof", !(await proveOwnership("https://site.test", [], fetchFile)).ok);
check("F8 junk URL fails closed", !(await proveOwnership("not a url", [verified], fetchFile)).ok);

console.log(failures ? `\n${failures} FAILED` : "\nAll Supabase exposure tests passed");
process.exit(failures ? 1 : 0);
