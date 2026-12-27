/**
 * MCP server (POST /api/mcp) and its MCPize bridge (mcpize/), end to end
 * with the official MCP TypeScript SDK client over Streamable HTTP.
 *
 * - Tiers (lib/mcpauth.ts): no credentials → free; a Pro Prelaunch key
 *   (X-Prelaunch-Key or Authorization: Bearer) → pro; a lapsed or unknown
 *   key → 402 / 403; the gateway secret → gateway, 403 when wrong, 503
 *   when the env var is unset. A non-key Authorization header (a gateway's
 *   own token) is ignored, not an error.
 * - Protocol: initialize, tools/list (four tools with input schemas and
 *   read-only annotations), tool calls answered as tool results; GET and
 *   DELETE → 405; oversize body → 413; bad JSON → 400.
 * - quick_scan: a leaky fixture gets the .env blocker and is not ready; a
 *   clean one passes the .env and sourcemap checks; private targets are
 *   refused by the SSRF guard; per-tier limits come back as readable tool
 *   errors; the shared per-host cap applies.
 * - full_scan: free and pro limits; a real passive scan of a fixture,
 *   stored, with progress notifications and a report URL; wait_seconds=0
 *   returns "running" and get_scan_result polls it to "done".
 * - get_fixes: a fix prompt per blocker of the stored scan, worded for the
 *   chosen tool, pointing back to full_scan; bad ids refused.
 * - Bridge: forwards to /api/mcp with the gateway secret (calls land on
 *   the gateway tier even when the subscriber sends an Authorization
 *   header), answers 503 when unconfigured and refuses plain http
 *   upstreams unless explicitly allowed.
 * - Logs never contain the gateway secret or a raw key.
 *
 * Self-contained: temp PRELAUNCH_DATA_DIR, in-memory limiter, loopback fixtures.
 * Run: node scripts/test-mcp.ts
 */
import { mkdtempSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { registerAliasHooks } from "./node-alias-hooks.ts";

let failures = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (cond) console.log(`PASS ${name}`);
  else {
    failures++;
    console.log(`FAIL ${name} ${detail}`);
  }
}

const GATEWAY_SECRET = "test-gateway-secret-0123456789abcdef";
const dataDir = mkdtempSync(join(tmpdir(), "pl-mcp-"));
process.env.PRELAUNCH_DATA_DIR = dataDir;
process.env.PRELAUNCH_ALLOW_LOOPBACK = "1";
process.env.PRELAUNCH_IP_HASH_SALT = "test-salt";
process.env.NEXT_PUBLIC_BASE_URL = "https://prelaunch.test";
for (const k of [
  "DATABASE_URL", "BLOB_READ_WRITE_TOKEN", "UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN",
  "KV_REST_API_URL", "KV_REST_API_TOKEN", "PRELAUNCH_MCP_GATEWAY_SECRET", "STRIPE_SECRET_KEY",
  "PRELAUNCH_API_CALLS_PER_HOUR", "PRELAUNCH_GLOBAL_SCANS_PER_HOUR",
]) delete process.env[k];
// Small limits so the tests reach them quickly.
process.env.PRELAUNCH_MCP_FREE_QUICK_SCAN = "4";
process.env.PRELAUNCH_MCP_FREE_FULL_SCAN = "1";
process.env.PRELAUNCH_MCP_PRO_FULL_SCAN = "3";
process.env.PRO_EMAILS = "pro@example.com";
await registerAliasHooks(dataDir);

const mcpauth = await import("../lib/mcpauth.ts");
const cikeys = await import("../lib/cikeys.ts");
const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/sdk/client/streamableHttp.js");

const proKey = (await cikeys.issueCiKey("pro@example.com", "mcp test")).key;
const freeEmailKey = (await cikeys.issueCiKey("lapsed@example.com", "mcp test")).key;
const revoked = await cikeys.issueCiKey("pro@example.com", "revoked");
await cikeys.revokeCiKey(revoked.record.id);

// ---------- tiers (unit) ----------
const h = (o: Record<string, string>) => new Headers(o);
const a1 = await mcpauth.authorizeMcpRequest(h({}), "198.51.100.1");
check("auth: no credentials → free", a1.ok && a1.tier === "free" && !a1.limitKey.includes("198.51.100.1"));
const a2 = await mcpauth.authorizeMcpRequest(h({ "x-prelaunch-key": proKey }), "x");
check("auth: Pro key in X-Prelaunch-Key → pro", a2.ok && a2.tier === "pro" && a2.limitKey.startsWith("mcp:key:ck_"));
const a3 = await mcpauth.authorizeMcpRequest(h({ authorization: `Bearer ${proKey}` }), "x");
check("auth: Pro key as Bearer → pro, same limit key", a3.ok && a2.ok && a3.tier === "pro" && a3.limitKey === a2.limitKey);
const a4 = await mcpauth.authorizeMcpRequest(h({ "x-prelaunch-key": freeEmailKey }), "x");
check("auth: key without Pro → 402", !a4.ok && a4.status === 402);
const a5 = await mcpauth.authorizeMcpRequest(h({ "x-prelaunch-key": revoked.key }), "x");
check("auth: revoked key → 403 (not 401, which makes clients try OAuth)", !a5.ok && a5.status === 403);
const a6 = await mcpauth.authorizeMcpRequest(h({ "x-prelaunch-key": "not-a-key" }), "x");
check("auth: malformed X-Prelaunch-Key → 403", !a6.ok && a6.status === 403);
const a7 = await mcpauth.authorizeMcpRequest(h({ authorization: "Bearer mcpize_someothertoken" }), "x");
check("auth: non-key Authorization (a gateway's own token) → free, not an error", a7.ok && a7.tier === "free");
const a8 = await mcpauth.authorizeMcpRequest(h({ "x-prelaunch-gateway-secret": GATEWAY_SECRET }), "x");
check("auth: gateway env unset → 503 even with the header", !a8.ok && a8.status === 503);
process.env.PRELAUNCH_MCP_GATEWAY_SECRET = GATEWAY_SECRET;
const a9 = await mcpauth.authorizeMcpRequest(h({ "x-prelaunch-gateway-secret": GATEWAY_SECRET.replace(/.$/, "X") }), "x");
check("auth: wrong gateway secret → 403", !a9.ok && a9.status === 403);
const a10 = await mcpauth.authorizeMcpRequest(
  h({ "x-prelaunch-gateway-secret": GATEWAY_SECRET, "x-prelaunch-key": freeEmailKey }), "x");
check("auth: right gateway secret → gateway (wins over a key)", a10.ok && a10.tier === "gateway");
check("limits: env override applies, window kept",
  mcpauth.mcpToolLimit("free", "quick_scan").limit === 4 && mcpauth.mcpToolLimit("free", "full_scan").windowSeconds === 86_400);
check("limits: defaults grow free → pro",
  mcpauth.DEFAULT_MCP_LIMITS.free.quick_scan.limit < mcpauth.DEFAULT_MCP_LIMITS.pro.quick_scan.limit &&
  mcpauth.DEFAULT_MCP_LIMITS.pro.full_scan.limit > 0);

// ---------- fixtures ----------
function listen(server: Server, host: string): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, host, () => {
      const a = server.address();
      if (!a || typeof a === "string") throw new Error("no port");
      resolve(a.port);
    });
  });
}
const leaky = createServer((req, res) => {
  if (req.url === "/.env") {
    res.writeHead(200, { "Content-Type": "text/plain" });
    return res.end("DATABASE_URL=postgres://x\nSTRIPE_SECRET_KEY=sk_test_x\n");
  }
  if (req.url === "/app.js.map") {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ version: 3, sources: ["app.ts"], sourcesContent: ["const secret = 1;"] }));
  }
  if (req.url === "/app.js") {
    res.writeHead(200, { "Content-Type": "application/javascript" });
    return res.end("console.log(1)");
  }
  if (req.url === "/") {
    res.writeHead(200, { "Content-Type": "text/html" });
    return res.end('<html><head><title>Leaky</title><script src="/app.js"></script></head><body>hi</body></html>');
  }
  res.writeHead(404);
  res.end("not found");
});
const SAFE_HEADERS = {
  "Content-Type": "text/html",
  "Content-Security-Policy": "default-src 'self'",
  "Strict-Transport-Security": "max-age=63072000",
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=()",
};
const clean = createServer((req, res) => {
  if (req.url === "/") {
    res.writeHead(200, SAFE_HEADERS);
    return res.end('<html><head><title>Clean</title></head><body>ok</body></html>');
  }
  res.writeHead(404, SAFE_HEADERS);
  res.end("not found");
});
const leakyPort = await listen(leaky, "127.0.0.1");
const cleanPort = await listen(clean, "127.0.0.1");
// Different host names give separate per-host counters.
const leakyUrl = `http://127.0.0.1:${leakyPort}`;
const cleanUrl = `http://localhost:${cleanPort}`;

const logs: string[] = [];
const origLog = console.log;
console.log = (...args: unknown[]) => {
  const line = args.map(String).join(" ");
  if (line.includes('"event":"scan_request"')) logs.push(line);
  else origLog(...args);
};
const origError = console.error;
const origWarn = console.warn;
console.error = () => {}; // expected noise from fixtures and the browser layer
console.warn = () => {};

// ---------- the route behind a real HTTP server ----------
const { NextRequest } = await import("next/server");
const route = await import("../app/api/mcp/route.ts");
let ipN = 0;
let pinnedIp: string | null = null;
async function nodeToRoute(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
  headers.set("x-forwarded-for", pinnedIp ?? `203.0.113.${++ipN % 250}`);
  const nreq = new NextRequest(`http://localhost${req.url}`, {
    method: req.method,
    headers,
    body: req.method === "POST" ? Buffer.concat(chunks) : undefined,
  });
  const handler = req.method === "POST" ? route.POST : req.method === "GET" ? route.GET : route.DELETE;
  const out: Response = await (handler as (r: unknown) => Promise<Response> | Response)(nreq);
  const outHeaders: Record<string, string> = {};
  out.headers.forEach((v, k) => (outHeaders[k] = v));
  res.writeHead(out.status, outHeaders);
  if (out.body) Readable.fromWeb(out.body as any).pipe(res);
  else res.end();
}
const app = createServer((req, res) => {
  nodeToRoute(req, res).catch((err) => {
    origError("adapter error", err);
    res.writeHead(500);
    res.end();
  });
});
const appPort = await listen(app, "127.0.0.1");
const mcpUrl = new URL(`http://127.0.0.1:${appPort}/api/mcp`);

async function connect(url: URL, headers: Record<string, string> = {}) {
  const client = new Client({ name: "prelaunch-test", version: "0.0.1" });
  await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers } }));
  return client;
}
type ToolResult = { isError?: boolean; content: Array<{ type: string; text?: string }>; structuredContent?: Record<string, any> };
const firstText = (r: ToolResult) => r.content.find((c) => c.type === "text")?.text ?? "";

try {
  // Plain HTTP edges
  const get = await fetch(mcpUrl);
  check("http: GET → 405 with Allow: POST", get.status === 405 && get.headers.get("allow") === "POST");
  const del = await fetch(mcpUrl, { method: "DELETE" });
  check("http: DELETE → 405", del.status === 405);
  const big = await fetch(mcpUrl, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping", params: { pad: "x".repeat(70_000) } }),
  });
  check("http: oversize body → 413", big.status === 413);
  const badJson = await fetch(mcpUrl, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: "{not json",
  });
  check("http: bad JSON → 400 parse error", badJson.status === 400 && ((await badJson.json()) as any).error?.code === -32700);
  const badGw = await fetch(mcpUrl, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "x-prelaunch-gateway-secret": "nope" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
  });
  check("http: wrong gateway secret → 403 JSON-RPC error", badGw.status === 403 && typeof ((await badGw.json()) as any).error?.message === "string");
  const lapsed = await fetch(mcpUrl, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "x-prelaunch-key": freeEmailKey },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
  });
  check("http: lapsed key is not an HTTP error (clients would start OAuth)", lapsed.status === 200, String(lapsed.status));
  const lapsedClient = await connect(mcpUrl, { "x-prelaunch-key": freeEmailKey });
  check("lapsed key: instructions say the key was refused", /key was refused: this Prelaunch key's subscription is not active/.test(lapsedClient.getInstructions() ?? ""));
  const lapsedCall = (await lapsedClient.callTool({ name: "quick_scan", arguments: { url: cleanUrl } })) as ToolResult;
  check("lapsed key: tool call → tool error with the reason, nothing scanned",
    lapsedCall.isError === true && /subscription is not active/.test(firstText(lapsedCall)), firstText(lapsedCall));
  const badKeyClient = await connect(mcpUrl, { "x-prelaunch-key": revoked.key });
  const badKeyCall = (await badKeyClient.callTool({ name: "full_scan", arguments: { url: cleanUrl } })) as ToolResult;
  check("revoked key: full_scan → tool error 'unknown or revoked'", badKeyCall.isError === true && /unknown or revoked/.test(firstText(badKeyCall)));
  await Promise.all([lapsedClient.close(), badKeyClient.close()]);

  // ----- free tier, with the SDK client -----
  pinnedIp = "198.51.100.7";
  const free = await connect(mcpUrl);
  check("protocol: server identifies as prelaunch", free.getServerVersion()?.name === "prelaunch");
  check("protocol: instructions name the tier", /Your tier: free/.test(free.getInstructions() ?? ""));
  const tools = (await free.listTools()).tools;
  const names = tools.map((t) => t.name).sort().join(",");
  check("tools/list: quick_scan, full_scan, get_scan_result, get_fixes", names === "full_scan,get_fixes,get_scan_result,quick_scan", names);
  const quickTool = tools.find((t) => t.name === "quick_scan");
  check("tools/list: quick_scan takes a required url", !!quickTool && (quickTool.inputSchema.required ?? []).includes("url"));
  check("tools/list: scans are marked read-only", tools.every((t) => t.annotations?.readOnlyHint === true));
  const fullTool = tools.find((t) => t.name === "full_scan");
  check("tools/list: full_scan has optional wait_seconds",
    !!fullTool && "wait_seconds" in ((fullTool.inputSchema.properties ?? {}) as object) && !(fullTool.inputSchema.required ?? []).includes("wait_seconds"));

  const leakyRes = (await free.callTool({ name: "quick_scan", arguments: { url: leakyUrl } })) as ToolResult;
  const lf = (leakyRes.structuredContent?.findings ?? []) as Array<{ checkId: string; severity: string }>;
  check("quick_scan: leaky → result, not an error", !leakyRes.isError, firstText(leakyRes));
  check("quick_scan: exposed .env is a blocker", lf.some((f) => f.checkId === "exposed-env" && f.severity === "blocker"));
  check("quick_scan: not ready, grade F", leakyRes.structuredContent?.ready === false && leakyRes.structuredContent?.grade === "F");
  check("quick_scan: summary line says NOT ready", /^NOT ready: \d+ blocker/.test(firstText(leakyRes)), firstText(leakyRes));

  const cleanRes = (await free.callTool({ name: "quick_scan", arguments: { url: cleanUrl } })) as ToolResult;
  const byId = Object.fromEntries(((cleanRes.structuredContent?.checks ?? []) as any[]).map((c) => [c.id, c.outcome]));
  check("quick_scan: clean passes .env and sourcemap", byId["exposed-env"] === "passed" && byId["sourcemap-leak"] === "passed", JSON.stringify(byId));

  const ssrf = (await free.callTool({ name: "quick_scan", arguments: { url: "http://169.254.169.254" } })) as ToolResult;
  check("quick_scan: metadata address refused as a tool error", ssrf.isError === true && /public website/.test(firstText(ssrf)), firstText(ssrf));
  const missing = await free.callTool({ name: "quick_scan", arguments: {} }).then(
    (r) => (r as ToolResult).isError === true,
    () => true,
  );
  check("quick_scan: missing url rejected", missing);

  // 3 calls used (SSRF one counts too); the 4th is the last allowed.
  await free.callTool({ name: "quick_scan", arguments: { url: cleanUrl } });
  const over = (await free.callTool({ name: "quick_scan", arguments: { url: cleanUrl } })) as ToolResult;
  check("limits: free quick_scan cap → readable tool error with upgrade hint",
    over.isError === true && /Limit reached: quick_scan allows 4 per hour on the free tier/.test(firstText(over)) && /X-Prelaunch-Key/.test(firstText(over)),
    firstText(over));
  pinnedIp = "198.51.100.8";
  const otherIp = await connect(mcpUrl);
  const fresh = (await otherIp.callTool({ name: "quick_scan", arguments: { url: cleanUrl } })) as ToolResult;
  check("limits: another IP is unaffected", !fresh.isError, firstText(fresh));

  // ----- full scan, free tier: 1 per day -----
  const progress: Array<{ progress: number; total?: number }> = [];
  const started = Date.now();
  const full = (await otherIp.callTool(
    { name: "full_scan", arguments: { url: leakyUrl, wait_seconds: 200 } },
    undefined,
    { onprogress: (p) => progress.push(p), resetTimeoutOnProgress: true, timeout: 240_000 },
  )) as ToolResult;
  const fs1 = full.structuredContent ?? {};
  check("full_scan: completes within the wait", !full.isError && fs1.status === "done", firstText(full));
  check("full_scan: not ready (the .env blocker)", fs1.ready === false && (fs1.summary?.blockers ?? 0) >= 1);
  check("full_scan: verdict and grade present", typeof fs1.verdict === "string" && /^Not ready/.test(fs1.verdict) && typeof fs1.grade === "string");
  check("full_scan: report URL on the deployment's origin",
    typeof fs1.reportUrl === "string" && fs1.reportUrl.startsWith("https://prelaunch.test/r/") && fs1.reportUrl.endsWith(fs1.scanId));
  check("full_scan: covers more checks than quick_scan", Array.isArray(fs1.checks) && fs1.checks.length > 3, String(fs1.checks?.length));
  check("full_scan: findings carry fixes", Array.isArray(fs1.findings) && fs1.findings.every((f: any) => typeof f.fix === "string"));
  check("full_scan: progress notifications sent while waiting", progress.length > 0 || Date.now() - started < 4500,
    `${progress.length} notifications in ${Date.now() - started}ms`);
  origLog(`  (full scan took ${Date.now() - started} ms, ${progress.length} progress notifications)`);

  const full2 = (await otherIp.callTool({ name: "full_scan", arguments: { url: cleanUrl } })) as ToolResult;
  check("limits: free full_scan is 1 per day here → tool error",
    full2.isError === true && /full_scan allows 1 per day on the free tier/.test(firstText(full2)), firstText(full2));

  // get_scan_result reads it back without quota
  const read = (await otherIp.callTool({ name: "get_scan_result", arguments: { scanId: fs1.scanId } })) as ToolResult;
  check("get_scan_result: reads the stored scan", !read.isError && read.structuredContent?.status === "done" && read.structuredContent?.grade === fs1.grade);
  const bogus = (await otherIp.callTool({ name: "get_scan_result", arguments: { scanId: "../../etc/passwd" } })) as ToolResult;
  check("get_scan_result: non-id refused", bogus.isError === true);
  const unknown = (await otherIp.callTool({ name: "get_scan_result", arguments: { scanId: "00000000-0000-4000-8000-000000000000" } })) as ToolResult;
  check("get_scan_result: unknown id → tool error", unknown.isError === true);

  // get_fixes: a prompt per finding of the stored scan, no quota
  const fixes = (await otherIp.callTool({ name: "get_fixes", arguments: { scanId: fs1.scanId, tool: "cursor", scope: "blocker" } })) as ToolResult;
  const fx = fixes.structuredContent ?? {};
  check("get_fixes: a prompt for the .env blocker",
    !fixes.isError && fx.tool === "get_fixes" && fx.fixTool === "cursor" && Array.isArray(fx.fixes) && fx.fixes.length >= 1 &&
      fx.fixes.every((f: any) => f.severity === "blocker" && typeof f.prompt === "string" && f.prompt.includes(fs1.url.replace(/\/$/, ""))),
    firstText(fixes));
  check("get_fixes: says to rescan with full_scan", /full_scan/.test(firstText(fixes)) && typeof fx.next === "string");
  const fixesBogus = (await otherIp.callTool({ name: "get_fixes", arguments: { scanId: "nope" } })) as ToolResult;
  check("get_fixes: non-id refused", fixesBogus.isError === true);

  // ----- pro tier: wait_seconds=0 returns a scanId to poll -----
  pinnedIp = "198.51.100.9";
  const pro = await connect(mcpUrl, { "x-prelaunch-key": proKey });
  check("pro: instructions name the tier", /Your tier: pro/.test(pro.getInstructions() ?? ""));
  const async1 = (await pro.callTool({ name: "full_scan", arguments: { url: cleanUrl, wait_seconds: 0 } })) as ToolResult;
  check("full_scan wait 0: returns running with a scanId",
    !async1.isError && async1.structuredContent?.status === "running" && typeof async1.structuredContent?.scanId === "string",
    firstText(async1));
  let polled: ToolResult | null = null;
  for (let i = 0; i < 120; i++) {
    polled = (await pro.callTool({ name: "get_scan_result", arguments: { scanId: async1.structuredContent?.scanId } })) as ToolResult;
    if (polled.structuredContent?.status !== "running") break;
    await new Promise((r) => setTimeout(r, 2000));
  }
  check("get_scan_result: polled to done", polled?.structuredContent?.status === "done", firstText(polled!));
  // The bare fixture still trips full-scan checks (plain HTTP, no browser here); what matters is the shape.
  check("get_scan_result: done result has a verdict, findings and checks",
    typeof polled?.structuredContent?.verdict === "string" && Array.isArray(polled?.structuredContent?.checks),
    JSON.stringify(polled?.structuredContent?.summary));
  origLog(`  (clean fixture full scan blockers: ${JSON.stringify((polled?.structuredContent?.findings ?? []).filter((f: any) => f.severity === "blocker").map((f: any) => f.title))})`);

  // ----- shared per-host cap (10/hour across all callers) -----
  // 127.0.0.1 so far: quick ×1, full ×1. Fill the rest through pro quick scans.
  let hostBlocked: ToolResult | null = null;
  for (let i = 0; i < 12; i++) {
    const r = (await pro.callTool({ name: "quick_scan", arguments: { url: leakyUrl } })) as ToolResult;
    if (r.isError) {
      hostBlocked = r;
      break;
    }
  }
  check("limits: shared per-host cap applies to MCP", !!hostBlocked && /checked 10 times in the last hour/.test(firstText(hostBlocked!)),
    hostBlocked ? firstText(hostBlocked) : "never blocked");

  // ----- the MCPize bridge -----
  const bridgeMod = await import("../mcpize/server.mjs");
  process.env.PRELAUNCH_MCP_URL = mcpUrl.href;
  delete process.env.PRELAUNCH_BRIDGE_ALLOW_HTTP;
  const savedSecret = process.env.PRELAUNCH_MCP_GATEWAY_SECRET;
  const bridge = bridgeMod.createBridge() as Server;
  const bridgePort = await listen(bridge, "127.0.0.1");
  const bridgeUrl = new URL(`http://127.0.0.1:${bridgePort}/mcp`);

  const httpRefused = await fetch(bridgeUrl, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
  });
  check("bridge: plain-http upstream refused unless allowed → 503", httpRefused.status === 503);
  process.env.PRELAUNCH_BRIDGE_ALLOW_HTTP = "1";
  delete process.env.PRELAUNCH_MCP_GATEWAY_SECRET; // the bridge's own env shares this process
  const noSecret = await fetch(bridgeUrl, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
  });
  check("bridge: no secret → 503", noSecret.status === 503);
  process.env.PRELAUNCH_MCP_GATEWAY_SECRET = savedSecret;
  const health = await fetch(`http://127.0.0.1:${bridgePort}/health`);
  check("bridge: health ok when configured", health.status === 200 && (await health.text()) === "ok");
  const bget = await fetch(bridgeUrl);
  check("bridge: GET → 405", bget.status === 405);

  pinnedIp = "198.51.100.10";
  const viaBridge = await connect(bridgeUrl, { authorization: "Bearer mcpize_subscriber_token" });
  check("bridge: calls land on the gateway tier (subscriber Authorization not forwarded)",
    /Your tier: gateway/.test(viaBridge.getInstructions() ?? ""), viaBridge.getInstructions() ?? "");
  const bq = (await viaBridge.callTool({ name: "quick_scan", arguments: { url: cleanUrl } })) as ToolResult;
  check("bridge: quick_scan works end to end", !bq.isError && typeof bq.structuredContent?.grade === "string", firstText(bq));
  const bprog: unknown[] = [];
  const bfull = (await viaBridge.callTool(
    { name: "full_scan", arguments: { url: `http://[::1]:${cleanPort}`, wait_seconds: 200 } },
    undefined,
    { onprogress: (p) => bprog.push(p), resetTimeoutOnProgress: true, timeout: 240_000 },
  )) as ToolResult;
  check("bridge: full_scan streams through to done", !bfull.isError && bfull.structuredContent?.status === "done", firstText(bfull));
  origLog(`  (through the bridge: ${bprog.length} progress notifications)`);
  bridge.close();

  await Promise.all([free.close(), otherIp.close(), pro.close(), viaBridge.close()]);

  // ----- progress notifications, deterministically (fake slow scan, in-memory transport) -----
  const { createPrelaunchMcpServer } = await import("../lib/mcpserver.ts");
  const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
  const saved = new Map<string, any>();
  const fakeStart = async (url: string, mode: any, id: string) => {
    const progressList = Array.from({ length: 4 }, (_, i) => ({ id: `c${i}`, name: `Check ${i}`, category: "x", description: "", status: "pending" }));
    const startedAt = new Date().toISOString();
    saved.set(id, { id, url, mode, status: "running", startedAt, score: 0, grade: "?", findings: [], checkTimings: {}, progress: progressList });
    const done = (async () => {
      for (let i = 0; i < 4; i++) {
        await new Promise((r) => setTimeout(r, 2500));
        progressList[i].status = "done";
        (progressList[i] as any).outcome = "passed";
      }
      const result = { ...saved.get(id), status: "done", finishedAt: new Date().toISOString(), score: 100, grade: "A+", durationMs: 10_000 };
      saved.set(id, result);
      return result;
    })();
    return { done };
  };
  const fakeServer = createPrelaunchMcpServer(
    { auth: { ok: true, tier: "pro", limitKey: "mcp:test:progress", subject: "t" }, ip: "192.0.2.1" },
    { startFullScan: fakeStart as any, readScan: async (id: string) => saved.get(id) ?? null, baseUrl: () => "https://prelaunch.test" },
  );
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await fakeServer.connect(st);
  const fakeClient = new Client({ name: "progress-test", version: "0.0.1" });
  await fakeClient.connect(ct);
  const seen: Array<{ progress: number; total?: number; message?: string }> = [];
  const slow = (await fakeClient.callTool(
    { name: "full_scan", arguments: { url: `http://[::1]:${leakyPort}`, wait_seconds: 30 } },
    undefined,
    { onprogress: (p) => seen.push(p), resetTimeoutOnProgress: true },
  )) as ToolResult;
  check("progress: several notifications with totals while a scan runs",
    seen.length >= 2 && seen.every((p) => p.total === 4) && /checks done/.test(seen[0].message ?? ""), JSON.stringify(seen));
  check("progress: then the finished result", slow.structuredContent?.status === "done" && slow.structuredContent?.ready === true, firstText(slow));
  const [ct2, st2] = InMemoryTransport.createLinkedPair();
  const fakeServer2 = createPrelaunchMcpServer(
    { auth: { ok: true, tier: "pro", limitKey: "mcp:test:progress2", subject: "t" }, ip: "192.0.2.1" },
    { startFullScan: fakeStart as any, readScan: async (id: string) => saved.get(id) ?? null, baseUrl: () => "https://prelaunch.test" },
  );
  await fakeServer2.connect(st2);
  const fakeClient2 = new Client({ name: "progress-test", version: "0.0.1" });
  await fakeClient2.connect(ct2);
  const short = (await fakeClient2.callTool({ name: "full_scan", arguments: { url: `http://[::1]:${cleanPort}`, wait_seconds: 3 } })) as ToolResult;
  check("full_scan: wait runs out → running with checksDone/checksTotal and a next step",
    short.structuredContent?.status === "running" && short.structuredContent?.checksTotal === 4 && /get_scan_result/.test(firstText(short)),
    firstText(short));
  await Promise.all([fakeClient.close(), fakeClient2.close()]);

  // ----- logs -----
  const all = logs.join("\n");
  check("logs: MCP requests are logged by tier and tool", /"mode":"mcp-free-quick_scan"/.test(all) && /"mode":"mcp-gateway-full_scan"/.test(all));
  check("logs: rate limits logged", /"outcome":"rate_limited_mcp"/.test(all));
  check("logs: no gateway secret, raw key or raw IP", !all.includes(GATEWAY_SECRET) && !all.includes(proKey) && !all.includes("198.51.100.7"));
} finally {
  console.log = origLog;
  console.error = origError;
  console.warn = origWarn;
  app.close();
  leaky.close();
  clean.close();
}

if (failures) {
  console.log(`${failures} FAILED (test-mcp)`);
  process.exit(1);
}
console.log("ALL PASS (test-mcp)");
process.exit(0);
