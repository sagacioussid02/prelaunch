import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { NextRequest, NextResponse } from "next/server";
import { authorizeMcpRequest } from "@/lib/mcpauth";
import { createPrelaunchMcpServer } from "@/lib/mcpserver";
import { clientIp } from "@/lib/ratelimit";
import { logScanRequest } from "@/lib/scanlog";

/**
 * POST /api/mcp — Prelaunch's MCP server (Streamable HTTP, stateless).
 * Tools and tiers: lib/mcpserver.ts and lib/mcpauth.ts. The MCPize listing
 * reaches this route through the bridge in mcpize/.
 *
 * Stateless means no Mcp-Session-Id and a fresh server per request, which
 * fits serverless: any instance can answer any call. GET (a standalone
 * server-to-client stream) and DELETE (ending a session) have nothing to do
 * here and answer 405, as the spec allows. A POST that calls a tool is
 * answered as an SSE stream so full_scan can send progress notifications
 * while it waits.
 *
 * Order: credentials are checked before the body is read (a bad gateway
 * secret never costs a parse; a refused Prelaunch key is connected but
 * every tool answers with the reason, see lib/mcpauth.ts); then the body
 * is size-capped and parsed; tool limits are checked inside each tool call.
 */

const MAX_BODY_BYTES = 64 * 1024;

function jsonRpcError(status: number, message: string, headers?: Record<string, string>): NextResponse {
  return NextResponse.json(
    { jsonrpc: "2.0", error: { code: -32000, message }, id: null },
    { status, headers },
  );
}

export async function POST(req: NextRequest) {
  const ip = clientIp(req.headers);

  let auth;
  try {
    auth = await authorizeMcpRequest(req.headers, ip);
  } catch (err) {
    console.error("mcp: auth store error", err);
    return jsonRpcError(503, "key check is temporarily unavailable; try again shortly", { "Retry-After": "30" });
  }
  let denial: string | undefined;
  if (!auth.ok) {
    await logScanRequest({
      ip,
      mode: "mcp",
      outcome: auth.status === 402 ? "payment_required" : "unauthorized",
    });
    // A wrong gateway secret is an operator error: plain HTTP status.
    if (auth.credential === "gateway") return jsonRpcError(auth.status, auth.reason);
    // A refused Prelaunch key: connect, and let every tool call say why
    // (clients turn a 401/403 into an OAuth prompt that hides the reason).
    denial = auth.reason;
  }

  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    return jsonRpcError(413, "request body too large");
  }
  const raw = await req.text();
  if (Buffer.byteLength(raw, "utf8") > MAX_BODY_BYTES) {
    return jsonRpcError(413, "request body too large");
  }
  let parsedBody: unknown;
  try {
    parsedBody = JSON.parse(raw);
  } catch {
    return NextResponse.json(
      { jsonrpc: "2.0", error: { code: -32700, message: "Parse error" }, id: null },
      { status: 400 },
    );
  }

  const ctx = auth.ok
    ? { auth, ip }
    : { auth: { ok: true as const, tier: "free" as const, limitKey: "mcp:denied", subject: "refused-key" }, ip, denial };
  const server = createPrelaunchMcpServer(ctx);
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  await server.connect(transport);
  return transport.handleRequest(req, { parsedBody });
}

function notAllowed(): NextResponse {
  return new NextResponse("Method Not Allowed: this MCP server is stateless; send JSON-RPC with POST", {
    status: 405,
    headers: { Allow: "POST" },
  });
}

export function GET() {
  return notAllowed();
}

export function DELETE() {
  return notAllowed();
}

/** full_scan waits at most 240 s (MAX_WAIT_SECONDS) and the scan job's own deadline is 4 minutes. */
export const maxDuration = 300;
