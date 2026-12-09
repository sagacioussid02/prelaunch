/**
 * Prelaunch MCP bridge for MCPize hosting.
 *
 * MCPize runs this small server behind its gateway, which sells the plans,
 * checks each subscriber's API key or OAuth token and enforces their quota.
 * The bridge forwards every MCP request, unchanged, to Prelaunch's own MCP
 * endpoint (POST /api/mcp on the Vercel deployment) and adds the shared
 * gateway secret, so Prelaunch knows the call was paid for through MCPize.
 * The scans themselves run on Prelaunch, with all of its limits and SSRF
 * protections; nothing here scans anything.
 *
 * Env:
 *   PRELAUNCH_MCP_GATEWAY_SECRET  same value as on Vercel (`mcpize secrets set`).
 *                                 Missing: every MCP call answers 503 (fail closed).
 *   PRELAUNCH_MCP_URL             optional; defaults to Prelaunch's production
 *                                 endpoint (DEFAULT_UPSTREAM). Must be https.
 *   PORT                          set by the host (default 8080)
 *
 * Plain Node (18+), no dependencies, Streamable HTTP in and out. The
 * subscriber's Authorization header (MCPize's credential) is never
 * forwarded; neither are cookies.
 */

import { createServer } from "node:http";
import { Readable } from "node:stream";

const MAX_BODY_BYTES = 64 * 1024;
/** Prelaunch's full_scan waits at most 240 s; leave room for the answer. */
const UPSTREAM_TIMEOUT_MS = 290_000;
const FORWARD_REQUEST_HEADERS = ["content-type", "accept", "mcp-protocol-version", "user-agent"];
const FORWARD_RESPONSE_HEADERS = ["content-type", "cache-control", "retry-after", "mcp-protocol-version"];

export const DEFAULT_UPSTREAM = "https://prelaunch-check.vercel.app/api/mcp";

function config() {
  const url = process.env.PRELAUNCH_MCP_URL?.trim() || DEFAULT_UPSTREAM;
  const secret = process.env.PRELAUNCH_MCP_GATEWAY_SECRET;
  if (!url || !secret) return null;
  try {
    const u = new URL(url);
    if (u.protocol !== "https:" && !(process.env.PRELAUNCH_BRIDGE_ALLOW_HTTP === "1" && u.protocol === "http:")) return null;
  } catch {
    return null;
  }
  return { url, secret };
}

function sendJsonRpcError(res, status, message) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message }, id: null }));
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function forward(req, res) {
  const cfg = config();
  if (!cfg) return sendJsonRpcError(res, 503, "bridge is not configured: set PRELAUNCH_MCP_GATEWAY_SECRET (and an https PRELAUNCH_MCP_URL if not the default)");

  const body = await readBody(req);
  if (body === null) return sendJsonRpcError(res, 413, "request body too large");

  const headers = { "x-prelaunch-gateway-secret": cfg.secret };
  for (const name of FORWARD_REQUEST_HEADERS) {
    const v = req.headers[name];
    if (typeof v === "string") headers[name] = v;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
  // If the subscriber goes away, stop waiting on Prelaunch too.
  res.on("close", () => controller.abort());

  let upstream;
  try {
    upstream = await fetch(cfg.url, { method: "POST", headers, body, signal: controller.signal, redirect: "error" });
  } catch (err) {
    clearTimeout(timer);
    if (res.headersSent || res.destroyed) return;
    console.error("bridge: upstream request failed", err?.name ?? err);
    return sendJsonRpcError(res, 502, "Prelaunch is unreachable right now; try again shortly");
  }

  const out = {};
  for (const name of FORWARD_RESPONSE_HEADERS) {
    const v = upstream.headers.get(name);
    if (v) out[name] = v;
  }
  res.writeHead(upstream.status, out);
  if (!upstream.body) {
    clearTimeout(timer);
    return res.end();
  }
  const stream = Readable.fromWeb(upstream.body);
  stream.on("error", () => res.destroy());
  stream.on("end", () => clearTimeout(timer));
  stream.pipe(res);
}

export function createBridge() {
  return createServer((req, res) => {
    const path = (req.url ?? "/").split("?")[0];
    if (req.method === "GET" && (path === "/health" || path === "/healthz")) {
      res.writeHead(200, { "content-type": "text/plain" });
      return res.end(config() ? "ok" : "not configured");
    }
    if (path !== "/mcp" && path !== "/") {
      res.writeHead(404, { "content-type": "text/plain" });
      return res.end("not found");
    }
    if (req.method !== "POST") {
      res.writeHead(405, { allow: "POST", "content-type": "text/plain" });
      return res.end("Method Not Allowed: this MCP server is stateless; send JSON-RPC with POST");
    }
    forward(req, res).catch((err) => {
      console.error("bridge: unexpected error", err);
      if (!res.headersSent) sendJsonRpcError(res, 500, "bridge error");
      else res.destroy();
    });
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.env.PORT) || 8080;
  createBridge().listen(port, () => {
    console.log(`prelaunch MCP bridge listening on :${port}${config() ? "" : " (NOT CONFIGURED: set PRELAUNCH_MCP_GATEWAY_SECRET)"}`);
  });
}
