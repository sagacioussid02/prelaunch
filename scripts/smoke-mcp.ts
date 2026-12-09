/**
 * Smoke test for a running Prelaunch MCP endpoint, with the official MCP
 * SDK client: connect, list tools, run quick_scan, optionally full_scan.
 *
 * Usage:
 *   node scripts/smoke-mcp.ts <mcp-url> <site-to-scan> [--key plk_…] [--gateway-secret …] [--full]
 * e.g.
 *   node scripts/smoke-mcp.ts https://prelaunch-check.vercel.app/api/mcp https://example.com
 *   node scripts/smoke-mcp.ts https://<bridge>.mcpize.run/mcp https://example.com --full
 *
 * Prints what the server says; exits 1 if the handshake or a call fails.
 * Uses one quick scan (and one full scan with --full) of your quota.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const [endpoint, site] = args.filter((a, i) => !a.startsWith("--") && !args[i - 1]?.startsWith("--key") && !args[i - 1]?.startsWith("--gateway-secret"));
if (!endpoint || !site) {
  console.error("usage: node scripts/smoke-mcp.ts <mcp-url> <site-to-scan> [--key plk_…] [--gateway-secret …] [--full]");
  process.exit(2);
}
const headers: Record<string, string> = {};
if (flag("--key")) headers["x-prelaunch-key"] = flag("--key")!;
if (flag("--gateway-secret")) headers["x-prelaunch-gateway-secret"] = flag("--gateway-secret")!;

const client = new Client({ name: "prelaunch-smoke", version: "1.0.0" });
await client.connect(new StreamableHTTPClientTransport(new URL(endpoint), { requestInit: { headers } }));
console.log(`connected: ${client.getServerVersion()?.name} ${client.getServerVersion()?.version}`);
console.log(`instructions: ${client.getInstructions()}`);
const tools = (await client.listTools()).tools;
console.log(`tools: ${tools.map((t) => t.name).join(", ")}`);

type Result = { isError?: boolean; content: Array<{ type: string; text?: string }>; structuredContent?: Record<string, unknown> };
let failed = false;
const quick = (await client.callTool({ name: "quick_scan", arguments: { url: site } })) as Result;
console.log(`\nquick_scan${quick.isError ? " (tool error)" : ""}: ${quick.content[0]?.text}`);
if (quick.isError) failed = true;

if (args.includes("--full")) {
  const t0 = Date.now();
  const full = (await client.callTool(
    { name: "full_scan", arguments: { url: site, wait_seconds: 200 } },
    undefined,
    {
      onprogress: (p) => console.log(`  progress: ${p.message ?? `${p.progress}/${p.total}`}`),
      resetTimeoutOnProgress: true,
      timeout: 240_000,
    },
  )) as Result;
  console.log(`full_scan${full.isError ? " (tool error)" : ""} in ${Math.round((Date.now() - t0) / 1000)}s: ${full.content[0]?.text}`);
  if (full.isError) failed = true;
}
await client.close();
process.exit(failed ? 1 : 0);
