/**
 * Supabase data exposure test (feature 3 of the Dec 2026 feature ideas).
 *
 * The older "Supabase key review" check (lib/checks/auth.ts) only says an
 * anon key is in the bundle. This one uses that same public key to find out
 * what anyone on the internet can actually read: which tables answer a
 * one-row read, and which storage buckets let anyone list their files.
 *
 * Guard rails, all enforced here rather than by callers:
 * - Owner-verified sites only. The check runs in "full" mode AND only when
 *   the scan carries `ctx.ownership`, which /api/scan sets after it has
 *   re-checked the site's /.well-known/prelaunch-check.txt against a
 *   domain-verified monitor (lib/ownership.ts, lib/monitor.ts). Without it
 *   the check reports "didn't run" and sends nothing to Supabase.
 * - Read-only. GET and HEAD on the Data API, and storage's "list objects"
 *   (a read that happens to be a POST). No RPC calls, no writes, no auth.
 * - Public keys only. Only a legacy JWT whose role is "anon", or an
 *   sb_publishable_ key, is ever sent. A service-role or sb_secret_ key is
 *   never used (client-bundle-secrets reports those).
 * - Supabase hosts only: https://<20-char ref>.supabase.co, redirects not
 *   followed, so the key can't be sent anywhere else.
 * - Minimal data. A readable table is reported by name, an approximate row
 *   count and its column names. Row values are never kept, stored or shown;
 *   the one row a read returns is reduced to its keys at once. Bucket file
 *   names are never kept either, only whether listing works.
 * - Gentle. At most MAX_TABLES tables and MAX_BUCKETS buckets, a few
 *   requests at a time, each with a short timeout, inside a time budget.
 */

import type { Check, Finding, ScanContext } from "./types.ts";
import { CheckNotRun, cachedGet, extractScriptSrcs } from "./types.ts";
import { assertSafeHostname } from "../ssrf.ts";

const CATEGORY = "Authentication";
const WEIGHT = 25;

export const MAX_TABLES = 25;
export const MAX_BUCKETS = 10;
const MAX_CHUNKS = 12;
const REQUEST_TIMEOUT_MS = 5_000;
const PROBE_BUDGET_MS = 25_000;
const CONCURRENCY = 4;

export const OWNERSHIP_REQUIRED_REASON =
  "Runs only for a site you've verified you own, because it reads from your Supabase project. Verify the site on a monitor (publish its claim token at /.well-known/prelaunch-check.txt), then run a site-owner scan.";

/* ------------------------------------------------------------------------ */
/* Finding the project, key, tables and buckets in the page's code           */
/* ------------------------------------------------------------------------ */

export type KeyKind = "anon-jwt" | "publishable";

export interface SupabaseProject {
  /** https://<ref>.supabase.co */
  url: string;
  ref: string;
  /** The public key the site itself ships to every visitor */
  key: string;
  keyKind: KeyKind;
}

const REF_RE = /^[a-z0-9]{20}$/;
const PROJECT_URL_RE = /https:\/\/([a-z0-9]{20})\.supabase\.co(?![a-z0-9.-])/g;
const JWT_RE = /eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g;
const PUBLISHABLE_RE = /sb_publishable_[A-Za-z0-9_-]{20,}/g;

/** Decodes a JWT's payload without verifying it; null when it isn't one. */
export function decodeJwtPayload(jwt: string): Record<string, unknown> | null {
  const part = jwt.split(".")[1];
  if (!part) return null;
  try {
    const json = Buffer.from(part.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
    const v = JSON.parse(json);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** True only for the host shape of a hosted Supabase project. */
export function isSupabaseProjectHost(host: string): boolean {
  const m = /^([a-z0-9]{20})\.supabase\.co$/.exec(host);
  return !!m && REF_RE.test(m[1]);
}

/**
 * Finds the Supabase project a site talks to and the public key it uses.
 * Only an anon JWT or a publishable key counts; anything else (a
 * service-role JWT, an sb_secret_ key, an unrelated JWT) is ignored.
 */
export function findSupabaseProject(sources: string[]): SupabaseProject | null {
  const refs: string[] = [];
  const anonByRef = new Map<string, string>();
  const anonNoRef: string[] = [];
  const publishable: string[] = [];
  for (const src of sources) {
    for (const m of src.matchAll(PROJECT_URL_RE)) if (!refs.includes(m[1])) refs.push(m[1]);
    for (const m of src.matchAll(JWT_RE)) {
      const p = decodeJwtPayload(m[0]);
      if (!p || p.role !== "anon") continue;
      if (typeof p.ref === "string" && REF_RE.test(p.ref)) {
        if (!anonByRef.has(p.ref)) anonByRef.set(p.ref, m[0]);
      } else if (!anonNoRef.includes(m[0])) {
        anonNoRef.push(m[0]);
      }
    }
    for (const m of src.matchAll(PUBLISHABLE_RE)) if (!publishable.includes(m[0])) publishable.push(m[0]);
  }
  // Best: an anon key whose own ref names a project URL that's in the code.
  for (const ref of refs) {
    const key = anonByRef.get(ref);
    if (key) return { url: `https://${ref}.supabase.co`, ref, key, keyKind: "anon-jwt" };
  }
  // An anon key that names its project, even when the URL is built at runtime.
  const [firstRef, firstKey] = [...anonByRef.entries()][0] ?? [];
  if (firstRef && firstKey) return { url: `https://${firstRef}.supabase.co`, ref: firstRef, key: firstKey, keyKind: "anon-jwt" };
  // Otherwise a key that doesn't name its project needs exactly one project URL.
  if (refs.length === 1) {
    const ref = refs[0];
    if (publishable[0]) return { url: `https://${ref}.supabase.co`, ref, key: publishable[0], keyKind: "publishable" };
    if (anonNoRef[0]) return { url: `https://${ref}.supabase.co`, ref, key: anonNoRef[0], keyKind: "anon-jwt" };
  }
  return null;
}

const FROM_RE = /([\w$.]{0,40})\.from\(\s*(["'`])([^"'`\s]{1,63})\2\s*\)/g;
const NON_TABLE_OWNERS = /(?:^|\.)(?:Array|Buffer|Object|Set|Map|String|Promise|[A-Z][a-z]*\d*Array)$/;
const TABLE_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;
const BUCKET_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/;

/**
 * Table and bucket names the site's own code reads with supabase-js:
 * `.from("profiles")` for tables, `.storage.from("avatars")` for buckets.
 * Array.from / Buffer.from and friends are skipped. A wrong guess costs one
 * request that answers "not found".
 */
export function findResourceNames(sources: string[]): { tables: string[]; buckets: string[] } {
  const tables: string[] = [];
  const buckets: string[] = [];
  for (const src of sources) {
    for (const m of src.matchAll(FROM_RE)) {
      const owner = m[1];
      const name = m[3];
      if (/storage$/i.test(owner)) {
        if (BUCKET_NAME_RE.test(name) && !buckets.includes(name)) buckets.push(name);
      } else if (!NON_TABLE_OWNERS.test(owner) && TABLE_NAME_RE.test(name) && !tables.includes(name)) {
        tables.push(name);
      }
    }
  }
  return { tables, buckets };
}

/* ------------------------------------------------------------------------ */
/* The probe                                                                 */
/* ------------------------------------------------------------------------ */

/** The small slice of a fetch Response the probe needs (lets tests fake it). */
export interface ProbeResponse {
  status: number;
  header(name: string): string | null;
  text(): Promise<string>;
}
export type ProbeFetch = (
  url: string,
  init: { method: "GET" | "HEAD" | "POST"; headers: Record<string, string>; body?: string },
) => Promise<ProbeResponse>;

export type TableState = "readable" | "no_rows" | "protected" | "missing" | "unknown";
export interface TableResult {
  name: string;
  state: TableState;
  /** Rows anyone can read, from Content-Range; null when not counted */
  rows?: number | null;
  /** Column names of a readable table (never values) */
  columns?: string[];
}
export type BucketState = "listable" | "empty_or_protected" | "protected" | "missing" | "unknown";
export interface BucketResult {
  name: string;
  state: BucketState;
  public?: boolean;
}
export interface ProbeReport {
  tables: TableResult[];
  buckets: BucketResult[];
  /** Names found but not tested because of the caps or the time budget */
  untested: number;
}

function authHeaders(p: SupabaseProject): Record<string, string> {
  // Publishable keys go in apikey only; Authorization must carry a JWT.
  return p.keyKind === "anon-jwt"
    ? { apikey: p.key, Authorization: `Bearer ${p.key}` }
    : { apikey: p.key };
}

function errorCode(body: string): string | undefined {
  try {
    const v = JSON.parse(body) as { code?: unknown; statusCode?: unknown; error?: unknown };
    if (typeof v.code === "string") return v.code;
    if (typeof v.statusCode === "string") return v.statusCode;
  } catch {
    /* not JSON */
  }
  return undefined;
}

/** "0-0/1234" → 1234; "*\/0" → 0; "0-0/*" or junk → null. */
export function totalFromContentRange(v: string | null): number | null {
  const m = v ? /\/(\d+)\s*$/.exec(v) : null;
  return m ? Number(m[1]) : null;
}

/** Runs fn over items with a small pool. */
async function pool<T, R>(items: T[], n: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}

async function probeTable(p: SupabaseProject, name: string, f: ProbeFetch): Promise<TableResult> {
  const base = `${p.url}/rest/v1/${encodeURIComponent(name)}`;
  try {
    const res = await f(`${base}?select=*&limit=1`, {
      method: "GET",
      headers: { ...authHeaders(p), Accept: "application/json" },
    });
    const body = await res.text();
    const code = errorCode(body);
    if (res.status === 401 || res.status === 403 || code === "42501") return { name, state: "protected" };
    if (res.status === 404 || code === "PGRST205" || code === "42P01") return { name, state: "missing" };
    if (res.status !== 200 && res.status !== 206) return { name, state: "unknown" };
    let rows: unknown;
    try {
      rows = JSON.parse(body);
    } catch {
      return { name, state: "unknown" };
    }
    if (!Array.isArray(rows)) return { name, state: "unknown" };
    if (rows.length === 0) return { name, state: "no_rows" };
    // Keep the column names, drop the values immediately.
    const first = rows[0];
    const columns = first && typeof first === "object" ? Object.keys(first as object) : [];
    rows = undefined;
    // Only readable tables are counted, and the count reads no row data.
    let count: number | null = null;
    try {
      const head = await f(`${base}?select=*`, {
        method: "HEAD",
        headers: { ...authHeaders(p), Prefer: "count=exact", "Range-Unit": "items", Range: "0-0" },
      });
      if (head.status >= 200 && head.status < 300) count = totalFromContentRange(head.header("content-range"));
    } catch {
      /* count is a nice-to-have */
    }
    return { name, state: "readable", rows: count, columns };
  } catch {
    return { name, state: "unknown" };
  }
}

async function probeBucket(p: SupabaseProject, b: { name: string; public?: boolean }, f: ProbeFetch): Promise<BucketResult> {
  const pub = b.public === undefined ? {} : { public: b.public };
  try {
    const res = await f(`${p.url}/storage/v1/object/list/${encodeURIComponent(b.name)}`, {
      method: "POST",
      headers: { ...authHeaders(p), "Content-Type": "application/json" },
      body: JSON.stringify({ prefix: "", limit: 1, offset: 0 }),
    });
    const body = await res.text();
    if (res.status === 401 || res.status === 403) return { name: b.name, state: "protected", ...pub };
    if (res.status === 400 || res.status === 404) {
      const code = errorCode(body);
      if (res.status === 404 || code === "404" || /not.?found/i.test(body)) return { name: b.name, state: "missing", ...pub };
      return { name: b.name, state: "unknown", ...pub };
    }
    if (res.status !== 200) return { name: b.name, state: "unknown", ...pub };
    let list: unknown;
    try {
      list = JSON.parse(body);
    } catch {
      return { name: b.name, state: "unknown", ...pub };
    }
    // Only whether listing works is kept, never the file names.
    const n = Array.isArray(list) ? list.length : -1;
    list = undefined;
    if (n < 0) return { name: b.name, state: "unknown", ...pub };
    return { name: b.name, state: n > 0 ? "listable" : "empty_or_protected", ...pub };
  } catch {
    return { name: b.name, state: "unknown", ...pub };
  }
}

/**
 * Probes a project. `tables` and `buckets` are the names found in the
 * site's code; the project's own bucket list and schema are added when the
 * public key is allowed to read them.
 */
export async function probeSupabase(
  p: SupabaseProject,
  names: { tables: string[]; buckets: string[] },
  f: ProbeFetch,
  opts: { budgetMs?: number; now?: () => number } = {},
): Promise<ProbeReport> {
  const now = opts.now ?? Date.now;
  const deadline = now() + (opts.budgetMs ?? PROBE_BUDGET_MS);
  const tables = [...names.tables];
  const buckets = new Map<string, { name: string; public?: boolean }>();
  for (const b of names.buckets) buckets.set(b, { name: b });

  // The schema root (/rest/v1/) is service-role only on current projects;
  // older ones still list their tables to the anon key, so use it if offered.
  try {
    const res = await f(`${p.url}/rest/v1/`, {
      method: "GET",
      headers: { ...authHeaders(p), Accept: "application/openapi+json" },
    });
    if (res.status === 200) {
      const spec = JSON.parse(await res.text()) as { definitions?: Record<string, unknown> };
      for (const t of Object.keys(spec.definitions ?? {})) {
        if (TABLE_NAME_RE.test(t) && !tables.includes(t)) tables.push(t);
      }
    } else {
      await res.text().catch(() => "");
    }
  } catch {
    /* optional */
  }
  try {
    const res = await f(`${p.url}/storage/v1/bucket`, { method: "GET", headers: authHeaders(p) });
    const body = await res.text();
    if (res.status === 200) {
      const list = JSON.parse(body) as Array<{ id?: unknown; name?: unknown; public?: unknown }>;
      if (Array.isArray(list)) {
        for (const b of list) {
          const name = typeof b.id === "string" ? b.id : typeof b.name === "string" ? b.name : "";
          if (!BUCKET_NAME_RE.test(name)) continue;
          buckets.set(name, { name, ...(typeof b.public === "boolean" ? { public: b.public } : {}) });
        }
      }
    }
  } catch {
    /* optional */
  }

  const tableList = tables.slice(0, MAX_TABLES);
  const bucketList = [...buckets.values()].slice(0, MAX_BUCKETS);
  let untested = Math.max(0, tables.length - MAX_TABLES) + Math.max(0, buckets.size - MAX_BUCKETS);

  const tableResults = (
    await pool(tableList, CONCURRENCY, async (t) => (now() < deadline ? probeTable(p, t, f) : null))
  ).filter((r): r is TableResult => {
    if (r === null) untested++;
    return r !== null;
  });
  const bucketResults = (
    await pool(bucketList, CONCURRENCY, async (b) => (now() < deadline ? probeBucket(p, b, f) : null))
  ).filter((r): r is BucketResult => {
    if (r === null) untested++;
    return r !== null;
  });
  return { tables: tableResults, buckets: bucketResults, untested };
}

/* ------------------------------------------------------------------------ */
/* Turning results into findings                                             */
/* ------------------------------------------------------------------------ */

const SENSITIVE_COLUMN = /(e_?mail|phone|mobile|password|passwd|token|secret|api_?key|ssn|social_security|birth|dob|address|street|zip|postcode|postal|ip_addr|^ip$|card_?(?:number|no)|^card$|iban|account_number|routing|salary|income|stripe|payment|billing|passport|license|national_id|tax_id|full_name|first_name|last_name|location|lat(itude)?$|lng$|lon(gitude)?$)/i;
const SENSITIVE_TABLE = /^(users?|profiles?|accounts?|customers?|members?|orders?|payments?|invoices?|subscriptions?|messages?|chats?|contacts?|leads?|patients?|employees?|applicants?|addresses|sessions?|tokens?|api_keys|secrets?|transactions?|bookings?|reservations?)$/i;

export function sensitiveColumns(columns: string[]): string[] {
  return columns.filter((c) => SENSITIVE_COLUMN.test(c));
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
}

/** Up to 8 column names, the sensitive-looking ones first. */
function columnList(columns: string[]): string {
  const sens = sensitiveColumns(columns);
  const ordered = [...sens, ...columns.filter((c) => !sens.includes(c))];
  const shown = ordered.slice(0, 8);
  return shown.join(", ") + (ordered.length > shown.length ? ` and ${ordered.length - shown.length} more` : "");
}

export function exposureFindings(checkId: string, p: SupabaseProject, r: ProbeReport): Finding[] {
  const out: Finding[] = [];
  for (const t of r.tables) {
    if (t.state !== "readable") continue;
    const cols = t.columns ?? [];
    const sens = sensitiveColumns(cols);
    const blocker = sens.length > 0 || SENSITIVE_TABLE.test(t.name);
    const size = typeof t.rows === "number" ? ` (${plural(t.rows, "row")})` : "";
    out.push({
      checkId,
      severity: blocker ? "blocker" : "warning",
      title: `Anyone can read the "${t.name}" table in your Supabase project${size}`,
      location: `${p.url}/rest/v1/${t.name}`,
      fix: blocker
        ? "Turn on row level security for this table and add a policy that only lets each user read their own rows."
        : "If this table isn't meant to be public, turn on row level security and add a read policy. If it is, limit which columns the anon role can select.",
      fixLink: "https://supabase.com/docs/guides/database/postgres/row-level-security",
      why: cols.length
        ? `Using only the public key in your site's code, anyone can read ${sens.length ? "personal-looking " : ""}columns such as ${columnList(cols)}.`
        : "Using only the public key in your site's code, anyone can read rows from this table.",
    });
  }
  for (const b of r.buckets) {
    if (b.state !== "listable") continue;
    out.push({
      checkId,
      severity: "warning",
      title: `Anyone can list the files in the "${b.name}" storage bucket`,
      location: `${p.url}/storage/v1/object/list/${b.name}`,
      fix: "Add a storage policy so only signed-in users (or each file's owner) can select objects in this bucket, so its file names can't be listed.",
      fixLink: "https://supabase.com/docs/guides/storage/security/access-control",
      why: b.public
        ? "The bucket is public and its file list is open, so anyone can find and download every file in it."
        : "With the public key in your site's code, anyone can list this bucket's file names, and then try to download them.",
    });
  }
  return out;
}

/** One line for the check card, e.g. "Tested 9 tables and 2 buckets · 2 tables readable". */
export function exposureSummary(r: ProbeReport): string {
  const tested = r.tables.filter((t) => t.state !== "missing");
  const readable = tested.filter((t) => t.state === "readable").length;
  const buckets = r.buckets.filter((b) => b.state !== "missing");
  const listable = buckets.filter((b) => b.state === "listable").length;
  const parts = [`Tested ${plural(tested.length, "table")}${buckets.length ? ` and ${plural(buckets.length, "bucket")}` : ""}`];
  if (readable || listable) {
    const bits: string[] = [];
    if (readable) bits.push(`${plural(readable, "table")} readable by anyone`);
    if (listable) bits.push(`${plural(listable, "bucket")} listable`);
    parts.push(bits.join(", "));
  } else {
    parts.push("nothing readable without signing in");
  }
  const unknown = r.tables.filter((t) => t.state === "unknown").length + r.buckets.filter((b) => b.state === "unknown").length;
  if (unknown) parts.push(`${unknown} couldn't be tested`);
  if (r.untested) parts.push(`${r.untested} more not tested`);
  return parts.join(" · ");
}

/* ------------------------------------------------------------------------ */
/* The check                                                                 */
/* ------------------------------------------------------------------------ */

/**
 * Real fetcher: Supabase project hosts only, SSRF-guarded, never follows a
 * redirect (so the key is never sent to another host), short timeout.
 */
export const supabaseFetch: ProbeFetch = async (url, init) => {
  const u = new URL(url);
  if (u.protocol !== "https:" || !isSupabaseProjectHost(u.hostname)) {
    throw new Error("Supabase probe: refusing a non-Supabase host");
  }
  await assertSafeHostname(u.hostname);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: init.method,
      headers: {
        ...init.headers,
        "User-Agent": "PreLaunchCheck/0.1 (owner-verified Supabase exposure test; +https://prelaunch-check.vercel.app/privacy)",
      },
      ...(init.body ? { body: init.body } : {}),
      redirect: "manual",
      signal: ctrl.signal,
    });
    // Read the body inside the timeout window.
    const text = init.method === "HEAD" ? "" : await res.text().catch(() => "");
    return { status: res.status, header: (n) => res.headers.get(n), text: async () => text };
  } finally {
    clearTimeout(timer);
  }
};

/** The page and its first script chunks, from the per-scan cache. */
async function pageSources(ctx: ScanContext): Promise<string[]> {
  const home = await cachedGet(ctx, ctx.target + "/");
  if (home.status === 0 || !home.body) return [];
  const out = [home.body];
  for (const chunk of extractScriptSrcs(home.body, ctx.target).slice(0, MAX_CHUNKS)) {
    const js = await cachedGet(ctx, chunk);
    if (js.status === 200 && js.body) out.push(js.body);
  }
  return out;
}

export function makeSupabaseExposureCheck(deps: { fetch: ProbeFetch } = { fetch: supabaseFetch }): Check {
  return {
    id: "supabase-data-exposure",
    name: "Supabase data exposure test",
    category: CATEGORY,
    categoryWeight: WEIGHT,
    modes: ["full"],
    timeoutMs: 35_000,
    async run(ctx: ScanContext): Promise<Finding[]> {
      // Fail closed: no ownership proof, no request to Supabase.
      if (ctx.mode !== "full" || !ctx.ownership) throw new CheckNotRun(OWNERSHIP_REQUIRED_REASON);
      const sources = await pageSources(ctx);
      const project = findSupabaseProject(sources);
      const summaries = (ctx.summaries ??= {});
      if (!project) {
        summaries[this.id] = "No Supabase project found in the page's code";
        return [];
      }
      const names = findResourceNames(sources);
      const report = await probeSupabase(project, names, deps.fetch);
      if (!report.tables.some((t) => t.state !== "missing") && !report.buckets.some((b) => b.state !== "missing")) {
        summaries[this.id] = "Found your Supabase project, but no table or bucket names to test in the page's code";
        return [];
      }
      summaries[this.id] = exposureSummary(report);
      return exposureFindings(this.id, project, report);
    },
  };
}

export const supabaseDataExposure = makeSupabaseExposureCheck();
export const supabaseChecks: Check[] = [supabaseDataExposure];
