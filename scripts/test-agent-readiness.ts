/**
 * Agent readiness checks (lib/checks/agents.ts).
 *
 * A. robots.txt: per-agent rules for "/" (named group wins over *, longest
 *    rule wins, Allow wins a tie, empty Disallow allows).
 * B. Bot challenge detection: Cloudflare/Vercel challenge pages count, a
 *    normal page that loads a Cloudflare script does not.
 * C. A ready fixture site: no findings, summary lists what it has.
 * D. A bare fixture site: missing llms.txt, Markdown and JSON-LD reported
 *    as info; blocked user agents and AI search as warnings; MCP mentioned
 *    with no card reported; training-crawler blocks not flagged.
 * E. A challenged fixture site: one warning, discovery skipped.
 *
 * Usage: node scripts/test-agent-readiness.ts
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFileSync } from "node:fs";

process.env.PRELAUNCH_ALLOW_LOOPBACK = "1";

const { parseRobots, blocksHome, looksLikeChallenge, looksLikeLlmsTxt, agentChecks } = await import("../lib/checks/agents.ts");
type Ctx = import("../lib/checks/types.ts").ScanContext;

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}

// --- A. robots.txt --------------------------------------------------------------
const r1 = parseRobots("User-agent: *\nAllow: /\n\nUser-agent: GPTBot\nUser-agent: CCBot\nDisallow: /\n");
check("A1 training bot blocked", blocksHome(r1, "GPTBot") && blocksHome(r1, "CCBot"));
check("A2 user agent not blocked", !blocksHome(r1, "ChatGPT-User"));
const r2 = parseRobots("User-agent: *\nDisallow: /\n\nUser-agent: ChatGPT-User\nAllow: /\n");
check("A3 named group overrides *", !blocksHome(r2, "ChatGPT-User") && blocksHome(r2, "Claude-User"));
check("A4 empty Disallow allows", !blocksHome(parseRobots("User-agent: *\nDisallow:\n"), "PerplexityBot"));
check("A5 path rules don't block home", !blocksHome(parseRobots("User-agent: *\nDisallow: /api/\nDisallow: /admin\n"), "OAI-SearchBot"));
check("A6 Allow wins a tie", !blocksHome(parseRobots("User-agent: *\nDisallow: /\nAllow: /\n"), "Claude-SearchBot"));
check("A7 case-insensitive agent", blocksHome(parseRobots("User-agent: claude-user\nDisallow: /\n"), "Claude-User"));
check("A8 Disallow: /* blocks", blocksHome(parseRobots("User-agent: *\nDisallow: /*\n"), "ChatGPT-User"));

// --- B. challenge detection ---------------------------------------------------------
check("B1 Cloudflare header", looksLikeChallenge(403, { "cf-mitigated": "challenge" }, ""));
check("B2 Just a moment page", looksLikeChallenge(403, {}, "<html><title>Just a moment...</title>cf-chl</html>"));
check("B3 Vercel checkpoint on 200", looksLikeChallenge(200, {}, "<title>Vercel Security Checkpoint</title>"));
check("B4 normal page with Cloudflare script is not", !looksLikeChallenge(200, {}, "<html><title>Acme</title><script src='/cdn-cgi/challenge-platform/x.js'></script>" + "x".repeat(30000) + "</html>"));
check("B5 plain 404 is not", !looksLikeChallenge(404, {}, "not found"));
check("B6 llms.txt shape", looksLikeLlmsTxt(200, { "content-type": "text/plain" }, "# Acme\n\n> CRM\n\n- [Docs](https://acme.test/docs)\n"));
check("B7 HTML fallback is not llms.txt", !looksLikeLlmsTxt(200, { "content-type": "text/html" }, "<!doctype html><h1>Home</h1>"));

// --- fixtures -------------------------------------------------------------------------
type Site = (req: IncomingMessage, res: ServerResponse) => void;
const send = (res: ServerResponse, status: number, body: string, type = "text/html") => {
  res.writeHead(status, { "content-type": type });
  res.end(body);
};
const longText = "Acme is a CRM for small teams. ".repeat(40);

const ready: Site = (req, res) => {
  const url = req.url ?? "/";
  if (url === "/" && (req.headers.accept ?? "").includes("text/markdown")) return send(res, 200, "# Acme\n\n" + longText, "text/markdown; charset=utf-8");
  if (url === "/") return send(res, 200, `<html><head><title>Acme</title><script type="application/ld+json">{"@type":"Organization"}</script></head><body><p>${longText}</p><a href="/mcp">Our MCP server</a></body></html>`);
  if (url === "/robots.txt") return send(res, 200, "User-agent: *\nAllow: /\n\nUser-agent: GPTBot\nDisallow: /\n", "text/plain");
  if (url === "/llms.txt") return send(res, 200, "# Acme\n\n> CRM for small teams\n\n- [Docs](https://acme.test/docs)\n", "text/plain");
  if (url === "/llms-full.txt") return send(res, 200, "# Acme docs\n\n" + longText, "text/plain");
  if (url === "/.well-known/mcp.json") return send(res, 200, JSON.stringify({ name: "acme", url: "https://acme.test/mcp" }), "application/json");
  send(res, 404, "not found");
};

const bare: Site = (req, res) => {
  const url = req.url ?? "/";
  if (url === "/") return send(res, 200, `<html><head><title>Bare</title></head><body><p>${longText}</p><p>Now with MCP support.</p></body></html>`);
  if (url === "/robots.txt") return send(res, 200, "User-agent: ChatGPT-User\nDisallow: /\n\nUser-agent: PerplexityBot\nDisallow: /\n\nUser-agent: CCBot\nDisallow: /\n", "text/plain");
  // SPA-style fallback: every path answers 200 with the HTML shell.
  send(res, 200, "<!doctype html><html><body><div id=root></div></body></html>");
};

const walled: Site = (req, res) => {
  res.writeHead(403, { "content-type": "text/html", "cf-mitigated": "challenge" });
  res.end("<html><title>Just a moment...</title></html>");
};

async function serve(site: Site): Promise<{ target: string; close: () => void }> {
  const server = createServer(site);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  return { target: `http://127.0.0.1:${port}`, close: () => server.close() };
}

async function runAgents(target: string) {
  const ctx: Ctx = { target, mode: "passive", cache: new Map(), scanId: "t", screenshots: [] };
  const findings = [];
  for (const c of agentChecks) findings.push(...(await c.run(ctx)));
  return { findings, summary: ctx.summaries?.["agent-discovery"] ?? "" };
}

// Read the registry as text: importing it pulls in the browser and storage layers.
const registrySrc = readFileSync(new URL("../lib/checks/index.ts", import.meta.url), "utf8");
check("C0 registered in the check registry", /\.\.\.agentChecks/.test(registrySrc));
check("C0 passive-safe", agentChecks.every((c) => c.modes.includes("passive")));

{
  const s = await serve(ready);
  const { findings, summary } = await runAgents(s.target);
  check("C1 ready site has no findings", findings.length === 0, findings.map((f) => f.title).join(" | "));
  check("C2 summary lists what it has", /llms\.txt/.test(summary) && /Markdown/.test(summary) && /MCP card/.test(summary) && !/missing/.test(summary), summary);
  s.close();
}

{
  const s = await serve(bare);
  const { findings, summary } = await runAgents(s.target);
  const titles = findings.map((f) => f.title);
  check("D1 no llms.txt (HTML fallback ignored)", titles.includes("No llms.txt"));
  check("D2 no Markdown", titles.includes("No Markdown version for agents"));
  check("D3 no JSON-LD", titles.includes("No structured data (JSON-LD)"));
  check("D4 MCP mentioned without a card", titles.includes("Mentions MCP but has no /.well-known/mcp.json"));
  check("D5 blocked user agent is a warning", findings.some((f) => f.severity === "warning" && /ChatGPT-User/.test(f.title) && !/Claude-User/.test(f.title)));
  check("D6 blocked AI search is a warning", findings.some((f) => f.severity === "warning" && /PerplexityBot/.test(f.title)));
  check("D7 training crawler block not flagged", !titles.some((t) => /CCBot/.test(t)));
  check("D8 never a blocker", findings.every((f) => f.severity !== "blocker"));
  check("D9 summary names what's missing", /^Missing /.test(summary), summary);
  s.close();
}

{
  const s = await serve(walled);
  const { findings } = await runAgents(s.target);
  check("E1 challenge reported once as a warning", findings.length === 1 && findings[0].severity === "warning" && /bot challenge/.test(findings[0].title), findings.map((f) => f.title).join(" | "));
  s.close();
}

if (failures) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall agent readiness checks passed");
