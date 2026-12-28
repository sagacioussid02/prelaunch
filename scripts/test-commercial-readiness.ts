/**
 * Commercial readiness pack (lib/checks/commercial.ts) and pack scoring
 * (lib/scanner.ts buildPacks, lib/report.ts packSections).
 *
 * A. Helpers: price detection, link extraction, placeholder text, email
 *    domain, payment providers, analytics detection.
 * B. A ready fixture site: every check passes, summaries say what was found.
 * C. A bare fixture site: missing pricing, signup, terms, privacy, contact
 *    reported; template privacy page caught; trackers without consent.
 * D. An SPA fixture that answers 200 with the same shell on every path:
 *    the shell is never mistaken for a pricing or legal page, and link
 *    checks report "didn't run" instead of false warnings.
 * E. Email DNS with fake answers: all records, none, SPF only, shared host.
 * F. Packs: pack findings stay out of the launch grade; the pack has its
 *    own score; the report section says it doesn't change the grade.
 *
 * Usage: node scripts/test-commercial-readiness.ts
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

process.env.PRELAUNCH_ALLOW_LOOPBACK = "1";

const c = await import("../lib/checks/commercial.ts");
const { runOne, buildPacks } = await import("../lib/scanner.ts");
const { packSections } = await import("../lib/report.ts");
const { registry } = await import("../lib/checks/index.ts");
type Ctx = import("../lib/checks/types.ts").ScanContext;
type Finding = import("../lib/checks/types.ts").Finding;

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}

// --- A. helpers -----------------------------------------------------------------
check("A1 dollar price", c.showsPrice("Pro $19 per month"));
check("A2 per-month rate", c.showsPrice("Team 12/mo per seat"));
check("A3 euro", c.showsPrice("Starter €9"));
check("A4 free plan", c.showsPrice("Start on the free plan"));
check("A5 no price", !c.showsPrice("Contact sales for a quote"));
const links = c.extractLinks(`<a href="/pricing">Pricing</a><a class="x" href='https://buy.stripe.com/abc'><span>Buy</span> now</a><a href="mailto:hi@acme.test">Email</a>`, "https://acme.test");
check("A6 links resolved", links[0]?.href === "https://acme.test/pricing" && links[0]?.text === "pricing", JSON.stringify(links[0]));
check("A7 nested text", links[1]?.text === "buy now");
check("A8 mailto kept", links[2]?.href === "mailto:hi@acme.test");
check("A9 placeholder", c.PLACEHOLDER_RE.test("This policy applies to [Company Name] and its users"));
check("A10 lorem", c.PLACEHOLDER_RE.test("Lorem ipsum dolor sit amet"));
check("A11 real text not placeholder", !c.PLACEHOLDER_RE.test("Acme Inc. collects your email address [1] to send receipts."));
check("A12 apex domain", c.emailDomain("www.acme.com") === "acme.com");
check("A13 subdomain", c.emailDomain("app.acme.io") === "acme.io");
check("A14 two-label suffix", c.emailDomain("shop.acme.co.uk") === "acme.co.uk");
check("A15 shared host", c.emailDomain("acme.vercel.app") === null);
check("A16 IP", c.emailDomain("127.0.0.1") === null);
check("A17 Stripe link", c.paymentProviders("", links).includes("Stripe Checkout"));
check("A18 Paddle script", c.paymentProviders(`<script src="https://cdn.paddle.com/paddle/v2/paddle.js"></script>`, []).includes("Paddle"));
check("A19 Vercel Analytics in a bundle", c.analyticsFound(`e.src="/_vercel/insights/script.js"`).some((a) => a.name === "Vercel Analytics"));
check("A20 GA sets cookies", c.analyticsFound(`<script src="https://www.googletagmanager.com/gtag/js?id=G-1"></script>`).some((a) => a.setsCookies));
check("A21 nothing found", c.analyticsFound("<html>hello</html>").length === 0);

// --- fixtures ---------------------------------------------------------------------
type Site = (req: IncomingMessage, res: ServerResponse) => void;
const send = (res: ServerResponse, status: number, body: string, type = "text/html") => {
  res.writeHead(status, { "content-type": type });
  res.end(body);
};
const words = (s: string) => `${s} `.repeat(30);

const ready: Site = (req, res) => {
  const url = req.url ?? "/";
  if (url === "/")
    return send(res, 200, `<html><head><title>Acme</title><script src="/_next/app.js"></script></head><body><nav><a href="/">Home</a><a href="/pricing">Pricing</a><a href="/signup">Get started</a></nav><p>${words("Acme is a CRM for small teams.")}</p><footer><a href="/terms">Terms</a><a href="/privacy">Privacy</a><a href="mailto:support@acme.test">Support</a></footer></body></html>`);
  if (url === "/_next/app.js") return send(res, 200, `(()=>{const s=document.createElement("script");s.src="/_vercel/insights/script.js"})()`, "application/javascript");
  if (url === "/pricing") return send(res, 200, `<html><body><h1>Pricing</h1><p>${words("Free plan for one user. Pro is $19 per month.")}</p><a href="https://buy.stripe.com/test_abc">Buy Pro</a></body></html>`);
  if (url === "/terms") return send(res, 200, `<html><body><h1>Terms of service</h1><p>${words("These terms are an agreement between you and Acme Inc. Refunds are available within 14 days.")}</p></body></html>`);
  if (url === "/privacy") return send(res, 200, `<html><body><h1>Privacy policy</h1><p>${words("Acme Inc. collects your email address to send receipts and never sells personal data.")}</p></body></html>`);
  send(res, 404, "not found");
};

const bare: Site = (req, res) => {
  const url = req.url ?? "/";
  if (url === "/")
    return send(res, 200, `<html><head><script src="https://www.googletagmanager.com/gtag/js?id=G-XYZ"></script></head><body><a href="/">Home</a><a href="/blog">Blog</a><a href="/about">About</a><a href="/privacy">Privacy</a><p>${words("We build things.")}</p></body></html>`);
  if (url === "/privacy") return send(res, 200, `<html><body><h1>Privacy Policy</h1><p>${words("[Company Name] respects your privacy and personal data.")}</p></body></html>`);
  send(res, 404, "not found");
};

const shell = `<!doctype html><html><head><script src="/assets/index.js"></script></head><body><div id="root"></div><noscript>${words("You need to enable JavaScript to run this app.")}</noscript></body></html>`;
const spa: Site = (req, res) => {
  const url = req.url ?? "/";
  if (url === "/assets/index.js") return send(res, 200, "console.log('app')", "application/javascript");
  send(res, 200, shell);
};

async function serve(site: Site): Promise<{ url: string; close: () => void }> {
  const server = createServer(site);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const port = (server.address() as { port: number }).port;
  return { url: `http://127.0.0.1:${port}`, close: () => server.close() };
}

const ctxFor = (target: string): Ctx => ({ target, mode: "passive", cache: new Map(), scanId: "t", screenshots: [] });

async function runAll(target: string, ctx = ctxFor(target)) {
  const out: Record<string, Awaited<ReturnType<typeof runOne>>> = {};
  for (const chk of c.commercialChecks) out[chk.id] = await runOne(chk, ctx);
  return { out, ctx };
}

// No real DNS in tests: the fixtures are on 127.0.0.1 (no email domain) anyway.
c.setDnsForTests({ mx: async () => [], txt: async () => [] });

// --- B. ready site ----------------------------------------------------------------
{
  const s = await serve(ready);
  const { out, ctx } = await runAll(s.url);
  for (const id of ["commercial-pricing", "commercial-checkout", "commercial-legal", "commercial-contact", "commercial-analytics", "commercial-consent"]) {
    check(`B ${id} passes`, out[id].outcome === "passed", `${out[id].outcome} ${out[id].findings.map((f) => f.title).join("; ")}${out[id].reason ?? ""}`);
  }
  check("B email DNS skipped on an IP", out["commercial-email-dns"].outcome === "not_run");
  check("B pricing summary", ctx.summaries?.["commercial-pricing"] === "Found /pricing", ctx.summaries?.["commercial-pricing"]);
  check("B checkout summary names Stripe", /Stripe/.test(ctx.summaries?.["commercial-checkout"] ?? ""), ctx.summaries?.["commercial-checkout"]);
  check("B refund found inside terms (no refund finding)", !out["commercial-legal"].findings.some((f) => /refund/i.test(f.title)));
  check("B analytics found in a bundle", ctx.summaries?.["commercial-analytics"] === "Vercel Analytics", ctx.summaries?.["commercial-analytics"]);
  s.close();
}

// --- C. bare site -----------------------------------------------------------------
{
  const s = await serve(bare);
  const { out } = await runAll(s.url);
  const titles = (id: string) => out[id].findings.map((f) => f.title);
  check("C1 no pricing page", titles("commercial-pricing").includes("No pricing page found"), titles("commercial-pricing").join("; "));
  check("C2 no signup", titles("commercial-checkout").includes("No way to sign up or pay found"));
  check("C3 no terms", titles("commercial-legal").includes("No terms of service found"), titles("commercial-legal").join("; "));
  check("C4 template privacy", titles("commercial-legal").includes("Privacy policy looks like an unfilled template"));
  check("C5 no refund ask without payments", !titles("commercial-legal").some((t) => /refund/i.test(t)));
  check("C6 no contact", titles("commercial-contact").includes("No contact or support link found"));
  check("C7 GA without consent", out["commercial-consent"].findings.some((f) => f.severity === "warning" && /Google Analytics/.test(f.title)), titles("commercial-consent").join("; "));
  check("C8 no blockers anywhere", Object.values(out).every((r) => r.findings.every((f) => f.severity !== "blocker")));
  s.close();
}

// --- D. SPA shell -----------------------------------------------------------------
{
  const s = await serve(spa);
  const { out } = await runAll(s.url);
  check("D1 pricing not run (no false warning)", out["commercial-pricing"].outcome === "not_run", `${out["commercial-pricing"].outcome} ${out["commercial-pricing"].findings.map((f) => f.title)}`);
  check("D2 checkout not run", out["commercial-checkout"].outcome === "not_run");
  check("D3 legal not run, shell not taken for a policy", out["commercial-legal"].outcome === "not_run", `${out["commercial-legal"].outcome} ${out["commercial-legal"].findings.map((f) => f.title)}`);
  check("D4 contact not run", out["commercial-contact"].outcome === "not_run");
  s.close();
}

// --- E. email DNS --------------------------------------------------------------------
const dnsCheck = c.commercialChecks.find((x) => x.id === "commercial-email-dns")!;
async function dnsRun(target: string, fake: import("../lib/checks/commercial.ts").DnsLookups) {
  c.setDnsForTests(fake);
  return runOne(dnsCheck, ctxFor(target));
}
{
  const good = await dnsRun("https://www.acme.com", {
    mx: async () => ["mx.acme.com"],
    txt: async (d) => (d.startsWith("_dmarc.") ? ["v=DMARC1; p=none"] : ["google-site-verification=x", "v=spf1 include:_spf.google.com ~all"]),
  });
  check("E1 all records pass", good.outcome === "passed", good.findings.map((f) => f.title).join("; "));
  const none = await dnsRun("https://acme.com", { mx: async () => [], txt: async () => [] });
  check("E2 nothing set up is one info", none.findings.length === 1 && none.findings[0].severity === "info", none.findings.map((f) => f.title).join("; "));
  const spfOnly = await dnsRun("https://acme.com", { mx: async () => ["mx"], txt: async (d) => (d.startsWith("_dmarc.") ? [] : ["v=spf1 -all"]) });
  check("E3 missing DMARC warns", spfOnly.findings.length === 1 && spfOnly.findings[0].title === "No DMARC record");
  const broken = await dnsRun("https://acme.com", { mx: async () => { throw Object.assign(new Error("t"), { code: "ETIMEOUT" }); }, txt: async () => [] });
  check("E4 DNS timeout is not run, not a finding", broken.outcome === "not_run" && broken.findings.length === 0);
  const shared = await dnsRun("https://acme.vercel.app", { mx: async () => [], txt: async () => [] });
  check("E5 shared host not run", shared.outcome === "not_run");
  c.setDnsForTests(null);
  check("E6 NXDOMAIN on the site's own domain is a failed lookup", !c.isNoRecord("ENOTFOUND", "acme.com", "acme.com"));
  check("E7 NXDOMAIN on _dmarc means no record", c.isNoRecord("ENOTFOUND", "_dmarc.acme.com", "acme.com"));
  check("E8 ENODATA means no record", c.isNoRecord("ENODATA", "acme.com", "acme.com"));
  check("E9 timeout is never no record", !c.isNoRecord("ETIMEOUT", "_dmarc.acme.com", "acme.com"));
}

// --- F. packs ---------------------------------------------------------------------------
{
  const f = (checkId: string, severity: Finding["severity"]): Finding => ({ checkId, severity, title: checkId, location: "x", fix: "y" });
  const findings = [f("security-headers", "warning"), f("commercial-pricing", "warning"), f("commercial-legal", "warning"), f("commercial-analytics", "info")];
  const packs = buildPacks(registry, findings);
  check("F1 commercial pack scored on its own", packs.commercial?.score === 89 && packs.commercial.grade === "B", JSON.stringify(packs.commercial && { s: packs.commercial.score, g: packs.commercial.grade }));
  check("F2 pack holds only its findings", packs.commercial?.findings.length === 3 && !packs.commercial.findings.some((x) => x.checkId === "security-headers"));
  check("F3 empty pack still appears at 100", buildPacks(registry, []).commercial?.score === 100);
  check("F4 every commercial check is in the registry with a pack", c.commercialChecks.every((x) => registry.includes(x) && x.pack === "commercial"));
  check("F5 no core check has a pack", registry.filter((x) => !x.id.startsWith("commercial-")).every((x) => !x.pack));
  const html = packSections({ packs } as import("../lib/checks/types.ts").ScanResult);
  check("F6 report section names the pack and its score", html.includes("Commercial readiness") && html.includes("B · 89"));
  check("F7 report says it doesn't change the grade", /doesn&rsquo;t change your launch grade/.test(html));
  check("F8 no packs renders nothing", packSections({} as import("../lib/checks/types.ts").ScanResult) === "");
}

console.log(failures ? `\n${failures} FAILED` : "\nall passed");
process.exit(failures ? 1 : 0);
