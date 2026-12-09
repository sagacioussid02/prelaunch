# Prelaunch MCP bridge (MCPize hosting)

A dependency-free Node server that MCPize hosts behind its gateway. It
forwards each MCP request to Prelaunch's own endpoint (`POST /api/mcp` on
Vercel) and adds the shared `X-Prelaunch-Gateway-Secret`, so Prelaunch
knows the call was paid for through MCPize. All scanning, limits and SSRF
protection stay in the main app (`lib/mcpserver.ts`, `lib/mcpauth.ts`).

- `server.mjs`: the bridge (Node 18+, Streamable HTTP in and out, streams
  progress notifications through, never forwards the subscriber's
  `Authorization` header or cookies, fails closed when the secret is unset).
- `mcpize.yaml`: MCPize deployment manifest.
- `icon.png`: 512 × 512 listing icon.

Env:

| Name | Required | Meaning |
|------|----------|---------|
| `PRELAUNCH_MCP_GATEWAY_SECRET` | yes | Same value as on Vercel. Unset: every call answers 503. |
| `PRELAUNCH_MCP_URL` | no | Upstream, default `https://prelaunch-check.vercel.app/api/mcp`. Must be https. |
| `PORT` | no | Set by the host; default 8080. |

Run locally against a local app:

```bash
PRELAUNCH_MCP_URL=http://localhost:3000/api/mcp PRELAUNCH_BRIDGE_ALLOW_HTTP=1 \
PRELAUNCH_MCP_GATEWAY_SECRET=dev-secret PORT=3200 node server.mjs
```

Deploying and listing: [docs/mcpize-listing.md](../docs/mcpize-listing.md).
Tested by `scripts/test-mcp.ts` in the main app.
