/**
 * Switch on, renew and check paid Agent Ready badges.
 *
 *   node scripts/agent500-verify.ts token <domain>    token the buyer publishes (needs AGENT500_VERIFY_SECRET)
 *   node scripts/agent500-verify.ts check <domain>    fetch https://<domain>/.well-known/agent-ready.txt and compare
 *   node scripts/agent500-verify.ts add <domain>      add to data/agent500/verified.ts for a year from today
 *   node scripts/agent500-verify.ts renew <domain>    move the paid-through date on a year
 *   node scripts/agent500-verify.ts list              every entry with its state today
 *
 * Why a file on the site: the buyer names their domain at checkout, but
 * paying proves nothing about owning it. Publishing a token only Sidd hands
 * out, at a path only the site's owner can write, ties the purchase to the
 * site (the same proof the monitor claim flow uses, lib/ownership.ts).
 *
 * The token is an HMAC of the domain, so nothing needs storing: anyone
 * with AGENT500_VERIFY_SECRET can recompute it. It is not a Gumroad
 * license key on purpose: Gumroad's license API returns the buyer's email
 * to anyone holding the key, and this file is public.
 *
 * add/renew/check only touch local files and the buyer's own site; the
 * change still goes through a PR, and the badge goes live on deploy.
 */
import { createHmac } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { activeVerification, latestScore, normalizeDomain, today, type Agent500Data, type VerifiedSite } from "../lib/agent500.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const VERIFIED_FILE = join(ROOT, "data", "agent500", "verified.ts");
export const WELL_KNOWN_PATH = "/.well-known/agent-ready.txt";

export function verifyToken(domain: string, secret: string): string {
  if (!secret || secret.length < 16) throw new Error("AGENT500_VERIFY_SECRET must be set (16+ characters)");
  return "agent-ready-" + createHmac("sha256", secret).update(`agent500:${domain}`).digest("hex").slice(0, 32);
}

/** The body proves the site when any line of it is exactly the token. */
export function bodyHasToken(body: string, token: string): boolean {
  return body.split(/\r?\n/).some((line) => line.trim() === token);
}

/** YYYY-MM-DD a year after `since`, minus a day (a year that starts Jan 5 runs through the next Jan 4). */
export function yearEnd(since: string): string {
  const d = new Date(`${since}T00:00:00Z`);
  d.setUTCFullYear(d.getUTCFullYear() + 1);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

/** Next year's paid-through date: a year on from the current one, or from today if it already lapsed. */
export function renewedUntil(v: VerifiedSite, day: string): string {
  const from = v.until >= day ? v.until : day;
  const d = new Date(`${from}T00:00:00Z`);
  d.setUTCFullYear(d.getUTCFullYear() + 1);
  return d.toISOString().slice(0, 10);
}

export function verifiedModule(list: VerifiedSite[]): string {
  const src = readFileSync(VERIFIED_FILE, "utf8");
  const head = src.slice(0, src.indexOf("export const VERIFIED"));
  const sorted = [...list].sort((a, b) => a.domain.localeCompare(b.domain));
  const lines = sorted.map((v) => `  { domain: ${JSON.stringify(v.domain)}, since: ${JSON.stringify(v.since)}, until: ${JSON.stringify(v.until)} },`);
  return `${head}export const VERIFIED: VerifiedSite[] = [\n${lines.join("\n")}${lines.length ? "\n" : ""}  // { domain: "example.com", since: "2027-01-05", until: "2028-01-04" },\n];\n`;
}

async function fetchWellKnown(domain: string): Promise<{ url: string; status: number; body: string } | { url: string; error: string }> {
  const url = `https://${domain}${WELL_KNOWN_PATH}`;
  try {
    const res = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(10_000), headers: { "User-Agent": "Agent500-Verify/1.0" } });
    const body = (await res.text()).slice(0, 10_000);
    return { url: res.url || url, status: res.status, body };
  } catch (e) {
    return { url, error: (e as Error).message };
  }
}

async function main(argv: string[]): Promise<number> {
  const [cmd, raw] = argv;
  const { AGENT500 } = (await import("../data/agent500/index.ts")) as { AGENT500: Agent500Data };
  const day = today();
  if (cmd === "list") {
    for (const v of AGENT500.verified) {
      const on = activeVerification(AGENT500, v.domain, day);
      const s = latestScore(AGENT500, v.domain);
      console.log(`${v.domain}\t${on ? "active" : v.until < day ? "lapsed" : "not started"}\t${v.since} to ${v.until}\t${s ? `${s.site.grade} ${s.site.score} (${s.month})` : "no score"}`);
    }
    if (!AGENT500.verified.length) console.log("no verified sites yet");
    return 0;
  }
  const domain = raw ? normalizeDomain(raw) : null;
  if (!cmd || !domain) {
    console.error("usage: node scripts/agent500-verify.ts token|check|add|renew <domain>  |  list");
    return 2;
  }
  const score = latestScore(AGENT500, domain);
  if (cmd === "token") {
    const t = verifyToken(domain, process.env.AGENT500_VERIFY_SECRET ?? "");
    console.log(t);
    console.error(`Ask the buyer to publish it as the body of https://${domain}${WELL_KNOWN_PATH}`);
    if (!score) console.error(`note: ${domain} is not in any imported Agent 500 month`);
    return 0;
  }
  if (cmd === "check") {
    const t = verifyToken(domain, process.env.AGENT500_VERIFY_SECRET ?? "");
    const r = await fetchWellKnown(domain);
    if ("error" in r) { console.log(`NOT VERIFIED  ${r.url}: ${r.error}`); return 1; }
    const host = new URL(r.url).hostname.replace(/^www\./, "");
    const ok = r.status === 200 && host === domain && bodyHasToken(r.body, t);
    console.log(`${ok ? "VERIFIED" : "NOT VERIFIED"}  ${r.url} answered ${r.status}${host !== domain ? ` (redirected off ${domain})` : ""}${r.status === 200 && !ok ? ", token not found in the file" : ""}`);
    return ok ? 0 : 1;
  }
  if (cmd === "add") {
    if (!score && !argv.includes("--force")) { console.error(`${domain} is not in The Agent 500; pass --force to add it anyway`); return 1; }
    if (AGENT500.verified.some((v) => v.domain === domain)) { console.error(`${domain} is already listed; use renew`); return 1; }
    const si = argv.indexOf("--since");
    const since = si >= 0 ? argv[si + 1] : day;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(since)) { console.error("--since must be YYYY-MM-DD"); return 2; }
    const entry = { domain, since, until: yearEnd(since) };
    writeFileSync(VERIFIED_FILE, verifiedModule([...AGENT500.verified, entry]));
    console.log(`added ${domain}: ${entry.since} to ${entry.until}`);
    return 0;
  }
  if (cmd === "renew") {
    const v = AGENT500.verified.find((x) => x.domain === domain);
    if (!v) { console.error(`${domain} is not listed; use add`); return 1; }
    const until = renewedUntil(v, day);
    writeFileSync(VERIFIED_FILE, verifiedModule(AGENT500.verified.map((x) => (x.domain === domain ? { ...x, until } : x))));
    console.log(`renewed ${domain}: paid through ${until}`);
    return 0;
  }
  console.error(`unknown command ${cmd}`);
  return 2;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exit(await main(process.argv.slice(2)));
