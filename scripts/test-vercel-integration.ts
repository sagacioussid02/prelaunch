/**
 * Vercel integration (lib/vercel/*, lib/originheaders.ts, lib/secretbox.ts).
 *
 * - Pure rules: webhook signature, conclusions (first run, new blocker,
 *   known blocker, failed scan), protection detection, safe `next` URLs,
 *   setup grants.
 * - Secretbox: round trip, tamper and missing-key failures.
 * - Origin headers: a bypass header reaches the scanned origin only, never
 *   another origin, and never a cross-origin redirect hop.
 * - Flow end to end against a fake Vercel API on loopback: install, check
 *   registered (blocking only for production with the setting on), retried
 *   webhooks are no-ops, ready → running → completed with the report link,
 *   baseline set by the first production run, a new blocker fails the next
 *   one, protected deployments get the integration's own bypass, hourly
 *   cap → skipped, a failed scan → neutral, uninstall forgets everything.
 *
 * Self-contained: temp data dir, JSON store, no packages needed (pg is
 * stubbed because the JSON store never touches it). Run:
 *   node scripts/test-vercel-integration.ts
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { register } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { AddressInfo } from "node:net";

let failures = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (cond) console.log(`PASS ${name}`);
  else {
    failures++;
    console.log(`FAIL ${name} ${detail}`);
  }
}

const dataDir = mkdtempSync(join(tmpdir(), "pl-vercel-"));
process.env.PRELAUNCH_DATA_DIR = dataDir;
process.env.PRELAUNCH_ALLOW_LOOPBACK = "1";
process.env.PRELAUNCH_SECRETS_KEY = "11".repeat(32);
delete process.env.DATABASE_URL;

// pg is only imported, never used, by the JSON-store path: stub it if absent.
const hooks = join(dataDir, "stub-hooks.mjs");
writeFileSync(
  hooks,
  `export async function resolve(s, c, next) {
  if (s === "pg") {
    try { return await next(s, c); } catch {
      return { url: "data:text/javascript,export class Pool { constructor(){ throw new Error('pg stub'); } }", shortCircuit: true };
    }
  }
  return next(s, c);
}`,
);
register(pathToFileURL(hooks));

const checks = await import("../lib/vercel/checks.ts");
const config = await import("../lib/vercel/config.ts");
const box = await import("../lib/secretbox.ts");
const oh = await import("../lib/originheaders.ts");
const { fetchWithTimeout } = await import("../lib/checks/types.ts");
const api = await import("../lib/vercel/api.ts");
const store = await import("../lib/vercel/store.ts");
const flow = await import("../lib/vercel/flow.ts");

type Finding = { checkId: string; title: string; severity: "blocker" | "warning" | "info"; location?: string; fix?: string };
const result = (findings: Finding[], status: "done" | "failed" = "done") =>
  ({ id: "s", url: "https://x", mode: "full", status, startedAt: "", score: 80, grade: "B", findings, checkTimings: {} }) as never;
const B1: Finding = { checkId: "secrets", title: "Key in bundle", severity: "blocker" };
const B2: Finding = { checkId: "headers", title: "No HSTS", severity: "blocker" };
const W1: Finding = { checkId: "seo", title: "No sitemap", severity: "warning" };

/* ---------------- pure rules ---------------- */
{
  const body = JSON.stringify({ type: "deployment.created" });
  const sig = checks.signatureFor(body, "s3cret");
  check("sig: valid", checks.verifySignature(body, sig, "s3cret"));
  check("sig: uppercase hex accepted", checks.verifySignature(body, sig.toUpperCase(), "s3cret"));
  check("sig: wrong secret", !checks.verifySignature(body, sig, "other"));
  check("sig: tampered body", !checks.verifySignature(body + " ", sig, "s3cret"));
  check("sig: missing header / secret", !checks.verifySignature(body, null, "s3cret") && !checks.verifySignature(body, sig, undefined));

  let d = checks.decide({ result: result([B1, W1]), baselineKeys: null, target: "production" });
  check("decide: first prod run with blockers → neutral + baseline", d.conclusion === "neutral" && d.setBaseline);
  d = checks.decide({ result: result([W1]), baselineKeys: null, target: "production" });
  check("decide: first prod run clean → succeeded + baseline", d.conclusion === "succeeded" && d.setBaseline);
  d = checks.decide({ result: result([B1]), baselineKeys: null, target: "preview" });
  check("decide: first preview → neutral, no baseline", d.conclusion === "neutral" && !d.setBaseline);
  d = checks.decide({ result: result([B1, B2]), baselineKeys: ["secrets|Key in bundle"], target: "preview" });
  check("decide: new blocker → failed", d.conclusion === "failed" && d.newBlockers.length === 1 && d.newBlockers[0].title === "No HSTS" && !d.setBaseline);
  d = checks.decide({ result: result([B1, W1]), baselineKeys: ["secrets|Key in bundle"], target: "production" });
  check("decide: known blocker only → succeeded + baseline", d.conclusion === "succeeded" && d.setBaseline && /known blocker/.test(d.summary));
  d = checks.decide({ result: null, baselineKeys: [], target: "production" });
  check("decide: scan failed → neutral, never failed", d.conclusion === "neutral" && !d.setBaseline);
  d = checks.decide({ result: result([], "failed"), baselineKeys: [], target: "production" });
  check("decide: failed status → neutral", d.conclusion === "neutral");

  check("protected: 401 from Vercel", checks.looksVercelProtected(401, new Headers({ server: "Vercel" })));
  check("protected: redirect to vercel.com login", checks.looksVercelProtected(307, new Headers({ location: "https://vercel.com/sso-api?url=x" })));
  check("protected: app's own 401 elsewhere is not", !checks.looksVercelProtected(401, new Headers({ server: "nginx" })));
  check("protected: 200 is not", !checks.looksVercelProtected(200, new Headers({ server: "Vercel" })));
  check("protected: redirect to app path is not", !checks.looksVercelProtected(308, new Headers({ location: "/home" })));

  check("next: vercel.com ok", checks.safeNextUrl("https://vercel.com/acme/~/integrations") !== null);
  check("next: other host refused", checks.safeNextUrl("https://evil.example/vercel.com") === null);
  check("next: lookalike refused", checks.safeNextUrl("https://vercel.com.evil.example/") === null);
  check("next: http refused", checks.safeNextUrl("http://vercel.com/") === null);
  check("next: userinfo refused", checks.safeNextUrl("https://vercel.com@evil.example/") === null);

  const g = config.mintSetupGrant("sec", "icfg_1", "https://vercel.com/x");
  check("grant: verifies", config.verifySetupGrant("sec", "icfg_1", "https://vercel.com/x", g));
  check("grant: other installation refused", !config.verifySetupGrant("sec", "icfg_2", "https://vercel.com/x", g));
  check("grant: other next refused", !config.verifySetupGrant("sec", "icfg_1", "https://vercel.com/y", g));
  check("grant: expired refused", !config.verifySetupGrant("sec", "icfg_1", "https://vercel.com/x", g, Date.now() + 31 * 60_000));
  check("grant: no secret refused", !config.verifySetupGrant(null, "icfg_1", "https://vercel.com/x", g));

  check("api: findIntegrationBypass picks ours only", api.findIntegrationBypass({
    userSecret: { scope: "automation-bypass" },
    otherInt: { scope: "integration-automation-bypass", configurationId: "icfg_other" },
    ours: { scope: "integration-automation-bypass", configurationId: "icfg_1" },
  }, "icfg_1") === "ours");
}

/* ---------------- secretbox ---------------- */
{
  const s = box.seal("tok_123");
  check("box: round trip", box.open(s) === "tok_123");
  check("box: not plaintext", !s.includes("tok_123"));
  check("box: random IV", box.seal("tok_123") !== s);
  const parts = s.split(".");
  parts[3] = Buffer.from("x").toString("base64url");
  let threw = false;
  try { box.open(parts.join(".")); } catch { threw = true; }
  check("box: tampered refused", threw);
  const k = process.env.PRELAUNCH_SECRETS_KEY;
  delete process.env.PRELAUNCH_SECRETS_KEY;
  threw = false;
  try { box.seal("x"); } catch { threw = true; }
  check("box: no key → seal throws (never plaintext)", threw);
  process.env.PRELAUNCH_SECRETS_KEY = k;
}

/* ---------------- origin headers ---------------- */
function listen(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<{ origin: string; close: () => void }> {
  const srv = createServer(handler);
  return new Promise((resolve) =>
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address() as AddressInfo;
      resolve({ origin: `http://127.0.0.1:${port}`, close: () => srv.close() });
    }),
  );
}
{
  const seen: Record<string, string | undefined> = {};
  const other = await listen((req, res) => {
    seen[`other${req.url}`] = req.headers["x-vercel-protection-bypass"] as string | undefined;
    res.end("ok");
  });
  const target = await listen((req, res) => {
    seen[`target${req.url}`] = req.headers["x-vercel-protection-bypass"] as string | undefined;
    if (req.url === "/hop") {
      res.writeHead(302, { location: `${other.origin}/landed` });
      return res.end();
    }
    res.end("ok");
  });
  await oh.runWithOriginHeaders(target.origin, { "x-vercel-protection-bypass": "byp" }, async () => {
    await fetchWithTimeout(`${target.origin}/a`, 3000);
    await fetchWithTimeout(`${other.origin}/b`, 3000);
    await fetchWithTimeout(`${target.origin}/hop`, 3000);
  });
  await fetchWithTimeout(`${target.origin}/outside`, 3000);
  check("headers: sent to the scanned origin", seen["target/a"] === "byp");
  check("headers: not sent to another origin", seen["other/b"] === undefined);
  check("headers: redirect hop to another origin drops them", seen["target/hop"] === "byp" && seen["other/landed"] === undefined);
  check("headers: none outside the scan", seen["target/outside"] === undefined);
  check("headers: pure headersFor matches exact origin only",
    Object.keys(oh.headersFor("https://a.vercel.app/x", { origin: "https://a.vercel.app", headers: { h: "v" } })).length === 1 &&
    Object.keys(oh.headersFor("https://a.vercel.app.evil.com/", { origin: "https://a.vercel.app", headers: { h: "v" } })).length === 0 &&
    Object.keys(oh.headersFor("http://a.vercel.app/", { origin: "https://a.vercel.app", headers: { h: "v" } })).length === 0);
  other.close();
  target.close();
}

/* ---------------- flow against a fake Vercel API ---------------- */
interface Call { method: string; path: string; body: Record<string, unknown> | null; auth: string | undefined }
const calls: Call[] = [];
let projectBypass: Record<string, unknown> = {};
let nextCheck = 1;
const fake = await listen((req, res) => {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    const path = req.url ?? "";
    let body: Record<string, unknown> | null = null;
    try { body = raw ? JSON.parse(raw) : null; } catch { body = Object.fromEntries(new URLSearchParams(raw)); }
    calls.push({ method: req.method ?? "", path, body, auth: req.headers.authorization });
    res.setHeader("content-type", "application/json");
    if (path.startsWith("/v2/oauth/access_token")) {
      if (body?.code !== "good") { res.statusCode = 400; return res.end(JSON.stringify({ error: { code: "bad_code" } })); }
      return res.end(JSON.stringify({ access_token: "tok_live", installation_id: "icfg_1", team_id: "team_1", user_id: "user_1" }));
    }
    if (req.method === "POST" && /\/v1\/deployments\/[^/]+\/checks/.test(path)) {
      return res.end(JSON.stringify({ id: `check_${nextCheck++}` }));
    }
    if (req.method === "PATCH" && /\/v1\/deployments\/[^/]+\/checks\//.test(path)) return res.end("{}");
    if (req.method === "GET" && path.startsWith("/v9/projects/")) return res.end(JSON.stringify({ protectionBypass: projectBypass }));
    if (req.method === "PATCH" && path.includes("/protection-bypass")) {
      projectBypass = { ...projectBypass, bypass_ours: { scope: "integration-automation-bypass", configurationId: "icfg_1" } };
      return res.end(JSON.stringify({ protectionBypass: projectBypass }));
    }
    res.statusCode = 404;
    res.end("{}");
  });
});
process.env.VERCEL_API_BASE_URL = fake.origin;

const inst = await api.exchangeCode({ code: "good", redirectUri: "https://p/cb", clientId: "oac_1", clientSecret: "cs" });
check("oauth: code exchanged", inst.accessToken === "tok_live" && inst.configurationId === "icfg_1" && inst.teamId === "team_1");
const tokenCall = calls.find((c) => c.path.startsWith("/v2/oauth"));
check("oauth: form carries client id, secret, code, redirect", tokenCall?.body?.client_id === "oac_1" && tokenCall?.body?.redirect_uri === "https://p/cb");
let threw = false;
try { await api.exchangeCode({ code: "bad", redirectUri: "x", clientId: "a", clientSecret: "b" }); } catch { threw = true; }
check("oauth: bad code throws", threw);

await store.saveInstall(inst);
const stored = await store.getInstall("icfg_1");
check("store: token sealed at rest", !!stored && !JSON.stringify(stored).includes("tok_live") && store.installToken(stored!) === "tok_live");
check("store: default settings", stored?.settings.blockProduction === false && stored?.settings.allowBypass === true);
check("store: found by team id", (await store.findInstallByOwner("team_1"))?.configurationId === "icfg_1");
await store.updateInstallSettings("icfg_1", { blockProduction: true, allowBypass: true });

// Scan behaviour is scripted per deployment url.
const scans: Array<{ url: string; headers?: Record<string, string> }> = [];
const scripted = new Map<string, Finding[] | "fail">();
const protectedUrls = new Set<string>();
let allowed = true;
const deps = {
  baseUrl: "https://prelaunch.test",
  newScanId: (() => { let n = 0; return () => `scan${++n}`; })(),
  startScan: async (url: string, _id: string, opts: { originHeaders?: Record<string, string> }) => {
    scans.push({ url, headers: opts.originHeaders });
    const f = scripted.get(url) ?? [];
    return { done: Promise.resolve(f === "fail" ? null : result(f)) };
  },
  allowScan: async () => allowed,
  probe: async (url: string, headers: Record<string, string>) => {
    const isProtected = protectedUrls.has(url) && headers["x-vercel-protection-bypass"] !== "bypass_ours";
    return { status: isProtected ? 401 : 200, headers: new Headers(isProtected ? { server: "Vercel" } : {}) };
  },
};
const ev = (type: string, id: string, target: string | null, url: string) => ({
  type,
  payload: { team: { id: "team_1" }, deployment: { id, url }, project: { id: "prj_1" }, target },
});
async function deploy(id: string, target: string | null, host: string) {
  const created = await flow.handleEvent(ev("deployment.created", id, target, host), deps);
  const ready = await flow.handleEvent(ev("deployment.ready", id, target, host), deps);
  if (ready.handled && ready.done) await ready.done;
  return { created, ready, rec: await store.getCheck(id) };
}
const lastPatch = (dpl: string) => [...calls].reverse().find((c) => c.method === "PATCH" && c.path.includes(`/deployments/${dpl}/checks/`));

// 1. First production deploy with an existing blocker → neutral, sets baseline.
scripted.set("https://app-1.vercel.app", [B1]);
let r = await deploy("dpl_1", "production", "app-1.vercel.app");
const create1 = calls.find((c) => c.method === "POST" && c.path.includes("/deployments/dpl_1/checks"));
check("flow: check registered with team id and bearer token", !!create1 && create1.path.includes("teamId=team_1") && create1.auth === "Bearer tok_live");
check("flow: production check blocking when setting on", create1?.body?.blocking === true && create1?.body?.name === "Prelaunch" && create1?.body?.rerequestable === false);
check("flow: first prod run → neutral", r.rec?.conclusion === "neutral" && r.rec.state === "completed");
const p1 = lastPatch("dpl_1");
check("flow: completed with report link + scan id", p1?.body?.status === "completed" && p1?.body?.detailsUrl === "https://prelaunch.test/r/scan1" && p1?.body?.externalId === "scan1");
check("flow: running was reported first", calls.some((c) => c.method === "PATCH" && c.path.includes("/dpl_1/") && c.body?.status === "running"));
check("flow: baseline recorded", (await store.getBaseline("icfg_1", "prj_1"))?.blockerKeys.join() === "secrets|Key in bundle");
check("flow: scanned the deployment's own https URL", scans[0]?.url === "https://app-1.vercel.app" && !scans[0].headers);

// Retries are no-ops.
const before = calls.length;
const dupCreated = await flow.handleEvent(ev("deployment.created", "dpl_1", "production", "app-1.vercel.app"), deps);
const dupReady = await flow.handleEvent(ev("deployment.ready", "dpl_1", "production", "app-1.vercel.app"), deps);
check("flow: retried created/ready do nothing", dupCreated.handled && dupReady.handled && calls.length === before && scans.length === 1);

// 2. Preview with a new blocker → failed, not blocking, baseline untouched.
scripted.set("https://app-2.vercel.app", [B1, B2]);
r = await deploy("dpl_2", null, "app-2.vercel.app");
const create2 = calls.find((c) => c.method === "POST" && c.path.includes("/deployments/dpl_2/checks"));
check("flow: preview check never blocking", create2?.body?.blocking === false);
check("flow: new blocker → failed", r.rec?.conclusion === "failed" && lastPatch("dpl_2")?.body?.conclusion === "failed");
check("flow: preview leaves baseline", (await store.getBaseline("icfg_1", "prj_1"))?.scanId === "scan1");

// 3. Production with known blocker only → succeeded.
scripted.set("https://app-3.vercel.app", [B1, W1]);
r = await deploy("dpl_3", "production", "app-3.vercel.app");
check("flow: known blocker only → succeeded", r.rec?.conclusion === "succeeded");

// 4. Protected preview → integration bypass created, used for probe and scan only.
protectedUrls.add("https://app-4.vercel.app");
scripted.set("https://app-4.vercel.app", []);
r = await deploy("dpl_4", null, "app-4.vercel.app");
const bypassCreate = calls.find((c) => c.method === "PATCH" && c.path.includes("/protection-bypass"));
check("flow: bypass generated with a note and no secret", !!bypassCreate && (bypassCreate.body?.generate as { note?: string; secret?: string })?.note === "Prelaunch deployment checks" && !(bypassCreate.body?.generate as { secret?: string })?.secret);
check("flow: scan got the bypass header", scans.at(-1)?.headers?.["x-vercel-protection-bypass"] === "bypass_ours");
check("flow: bypass stored sealed", !JSON.stringify(await store.getInstall("icfg_1")).includes("bypass_ours"));
check("flow: protected deploy scanned → succeeded", r.rec?.conclusion === "succeeded");

// 5. Protected with bypass disallowed → neutral with explanation link, no scan.
await store.updateInstallSettings("icfg_1", { blockProduction: true, allowBypass: false });
await store.saveInstall(inst); // fresh token: stored bypasses are dropped
protectedUrls.add("https://app-5.vercel.app");
const scansBefore = scans.length;
r = await deploy("dpl_5", null, "app-5.vercel.app");
check("flow: protected without bypass → neutral, not scanned", r.rec?.conclusion === "neutral" && scans.length === scansBefore);
check("flow: details link explains protection", lastPatch("dpl_5")?.body?.detailsUrl === "https://prelaunch.test/integrations/vercel#protected");
check("flow: settings survive a re-auth", (await store.getInstall("icfg_1"))?.settings.allowBypass === false);

// 6. Over the hourly cap → skipped.
allowed = false;
r = await deploy("dpl_6", "production", "app-6.vercel.app");
check("flow: over cap → skipped", r.rec?.conclusion === "skipped" && lastPatch("dpl_6")?.body?.conclusion === "skipped");
allowed = true;

// 7. Scan fails → neutral, never failed.
scripted.set("https://app-7.vercel.app", "fail");
r = await deploy("dpl_7", "production", "app-7.vercel.app");
check("flow: failed scan → neutral", r.rec?.conclusion === "neutral");

// 8. Unknown team → ignored; ready without a check → ignored.
const stranger = await flow.handleEvent({ type: "deployment.created", payload: { team: { id: "team_x" }, deployment: { id: "dpl_x", url: "x.vercel.app" }, project: { id: "prj_x" } } }, deps);
check("flow: event for another team ignored", !stranger.handled);
const orphan = await flow.handleEvent(ev("deployment.ready", "dpl_none", null, "y.vercel.app"), deps);
check("flow: ready without our check ignored", !orphan.handled);
const bogus = await flow.handleEvent({ type: "deployment.created", payload: { team: { id: "team_1" }, deployment: { id: "dpl_y", url: "javascript:alert(1)" }, project: { id: "prj_1" } } }, deps);
check("flow: non-https deployment url refused", !bogus.handled);

// 9. Uninstall forgets token, owner index and baselines.
await flow.handleEvent({ type: "integration-configuration.removed", payload: { configuration: { id: "icfg_1" } } }, deps);
check("flow: uninstall removes installation", (await store.getInstall("icfg_1")) === null && (await store.findInstallByOwner("team_1")) === null);
check("flow: uninstall removes baselines", (await store.getBaseline("icfg_1", "prj_1")) === null);
const afterUninstall = await flow.handleEvent(ev("deployment.created", "dpl_9", "production", "app-9.vercel.app"), deps);
check("flow: no checks after uninstall", !afterUninstall.handled);

fake.close();
console.log(failures ? `\n${failures} FAILED` : "\nall passed");
process.exit(failures ? 1 : 0);
