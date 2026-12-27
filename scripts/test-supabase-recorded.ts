/**
 * Supabase data exposure test replayed against real Supabase responses.
 *
 * The responses below were recorded on 2026-12-27 from a real hosted
 * Supabase project (Postgres 17, PostgREST + Storage as hosted), using
 * a throwaway fixture: one table with RLS off, one with RLS on, three
 * existing RLS-on tables, a missing table name, a bucket with an anon
 * list policy and one without. The project ref and keys are replaced with
 * fake ones and the fixture rows were fake to begin with. HEAD requests
 * are answered with the recorded GET + "Prefer: count=exact, Range 0-0"
 * response, which carries the same status and Content-Range.
 *
 * Usage: node scripts/test-supabase-recorded.ts
 */
import { exposureFindings, exposureSummary, findResourceNames, findSupabaseProject, probeSupabase } from "../lib/checks/supabase.ts";
import type { ProbeFetch } from "../lib/checks/supabase.ts";

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}

const b64u = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const REF = "recordedfixturerefxx";
const URL_ = `https://${REF}.supabase.co`;
const ANON = `${b64u({ alg: "HS256", typ: "JWT" })}.${b64u({ iss: "supabase", ref: REF, role: "anon", iat: 1, exp: 2 })}.${"RECORDEDSIG".repeat(4)}`;
const PUB = "sb_" + "publishable_" + "RECORDEDfixture0123456789";

const ROW = `[{"id":1,"email":"fixture@example.invalid","full_name":"Fixture Person","note":"test row"}]`;
const OBJ = `[{"name":"fixture-file.txt","id":"0e32de77-4a30-4d03-8fd9-fb99e8d35482","updated_at":"2026-12-27T02:53:57.215Z","created_at":"2026-12-27T02:53:57.215Z","last_accessed_at":"2026-12-27T02:53:57.215Z","metadata":{},"version":null,"archived_at":null,"is_delete_marker":false,"is_versioned":false}]`;
const MISSING = `{"code":"PGRST205","details":null,"hint":null,"message":"Could not find the table 'public.not_a_table' in the schema cache"}`;
type Rec = { status: number; range?: string; body: string };
const recorded = (keyKind: "anon" | "pub"): Record<string, Rec> => ({
  "GET /rest/v1/": keyKind === "anon"
    ? { status: 401, body: `{"message":"Invalid API key","hint":"Only the \`service_role\` API key can be used for this endpoint."}` }
    : { status: 401, body: `{"message":"Secret API key required","hint":"Only secret API keys can be used for this endpoint."}` },
  "GET /storage/v1/bucket": { status: 200, body: "[]" },
  "GET /rest/v1/prelaunch_probe_open?select=*&limit=1": { status: 200, range: "0-0/*", body: ROW },
  "HEAD /rest/v1/prelaunch_probe_open?select=*": { status: 206, range: "0-0/2", body: "" },
  "GET /rest/v1/prelaunch_probe_closed?select=*&limit=1": { status: 200, range: "*/*", body: "[]" },
  "GET /rest/v1/users?select=*&limit=1": { status: 200, range: "*/*", body: "[]" },
  "GET /rest/v1/orders?select=*&limit=1": { status: 200, range: "*/*", body: "[]" },
  "GET /rest/v1/apps?select=*&limit=1": { status: 200, range: "*/*", body: "[]" },
  "GET /rest/v1/not_a_table?select=*&limit=1": { status: 404, body: MISSING },
  "POST /storage/v1/object/list/prelaunch-probe-open": { status: 200, body: OBJ },
  "POST /storage/v1/object/list/prelaunch-probe-closed": { status: 200, body: "[]" },
});

const tables = ["prelaunch_probe_open", "prelaunch_probe_closed", "users", "orders", "apps", "not_a_table"];
for (const [kind, key] of [["anon", ANON], ["pub", PUB]] as const) {
  const bundle = `createClient("${URL_}","${key}");` + tables.map((t) => `e.from("${t}").select("*");`).join("") +
    `e.storage.from("prelaunch-probe-open").list();e.storage.from("prelaunch-probe-closed").list();`;
  const project = findSupabaseProject([bundle])!;
  const map = recorded(kind);
  const unmatched: string[] = [];
  const replay: ProbeFetch = async (url, init) => {
    const u = new URL(url);
    const k = `${init.method} ${u.pathname}${u.search ? decodeURIComponent(u.search) : ""}`;
    const r = map[k];
    if (!r) unmatched.push(k);
    const rec = r ?? { status: 599, body: "" };
    return { status: rec.status, header: (n) => (n.toLowerCase() === "content-range" ? rec.range ?? null : null), text: async () => rec.body };
  };
  const report = await probeSupabase(project, findResourceNames([bundle]), replay);
  const state = Object.fromEntries(report.tables.map((t) => [t.name, t.state]));
  const bstate = Object.fromEntries(report.buckets.map((b) => [b.name, b.state]));
  check(`${kind}: every request matches a recorded one`, unmatched.length === 0, unmatched.join(", "));
  check(`${kind}: RLS-off table is readable with its real count`, state.prelaunch_probe_open === "readable" && report.tables.find((t) => t.name === "prelaunch_probe_open")?.rows === 2);
  check(`${kind}: RLS-on tables answer no rows`, ["prelaunch_probe_closed", "users", "orders", "apps"].every((t) => state[t] === "no_rows"));
  check(`${kind}: unknown table name is missing`, state.not_a_table === "missing");
  check(`${kind}: bucket with an anon list policy is listable`, bstate["prelaunch-probe-open"] === "listable");
  check(`${kind}: bucket without one is closed`, bstate["prelaunch-probe-closed"] === "empty_or_protected");
  const findings = exposureFindings("supabase-data-exposure", project, report);
  check(`${kind}: one blocker (personal columns) and one bucket warning`, findings.length === 2 && findings[0].severity === "blocker" && findings[1].severity === "warning", findings.map((f) => `${f.severity}: ${f.title}`).join(" | "));
  const summary = exposureSummary(report);
  check(`${kind}: summary`, summary === "Tested 5 tables and 2 buckets · 1 table readable by anyone, 1 bucket listable", summary);
  check(`${kind}: no recorded values or file names in what's reported`, !/fixture@|Fixture Person|test row|fixture-file/.test(JSON.stringify(findings) + summary));
}

console.log(failures ? `\n${failures} FAILED` : "\nAll recorded-response tests passed");
process.exit(failures ? 1 : 0);
