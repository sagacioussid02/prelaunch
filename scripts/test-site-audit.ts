/**
 * Issue #68: Prelaunch's own site must pass its own audit.
 *
 * A. next.config.ts sends the five security headers the headers check
 *    looks for on every route, and the CSP blocks framing.
 * B. robots.txt detection: only a bare `Disallow: /` for every crawler
 *    counts as "disallows all crawling"; Prelaunch's own robots.txt
 *    (which keeps /api/ out) does not.
 * C. siteUrl(): explicit base URL first, then Vercel's production or
 *    preview URL, then localhost.
 * D. app/robots.ts and app/sitemap.ts produce what the SEO check expects.
 * E. The homepage's inputs carry labels (the a11y simulation flagged the
 *    URL and email fields).
 *
 * Usage: node scripts/test-site-audit.ts
 */
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerAliasHooks } from "./node-alias-hooks.ts";

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}

await registerAliasHooks(mkdtempSync(join(tmpdir(), "pl-site-audit-")));

// --- A. Security headers ----------------------------------------------------
const config = (await import("../next.config.ts")).default;
const rules = (await config.headers!()) as Array<{ source: string; headers: Array<{ key: string; value: string }> }>;
const all = rules.find((r) => r.source === "/:path*");
check("A1 a rule covers every route", !!all);
const sent = new Map((all?.headers ?? []).map((h) => [h.key.toLowerCase(), h.value]));
for (const h of [
  "content-security-policy",
  "x-frame-options",
  "x-content-type-options",
  "referrer-policy",
  "permissions-policy",
]) {
  check(`A2 sends ${h}`, !!sent.get(h));
}
const csp = sent.get("content-security-policy") ?? "";
check("A3 CSP forbids framing", /frame-ancestors 'none'/.test(csp));
check("A3 CSP blocks plugins", /object-src 'none'/.test(csp));
check("A3 X-Content-Type-Options is nosniff", sent.get("x-content-type-options") === "nosniff");
check("A4 noindex rules for API, reports and dashboards are kept", ["/api/:path*", "/r/:path*", "/m/:path*"].every((s) => rules.some((r) => r.source === s)));

// --- B. robots.txt detection -------------------------------------------------
const { disallowsEverything } = await import("../lib/checks/seo.ts");
check("B1 bare Disallow: / blocks everything", disallowsEverything("User-agent: *\nDisallow: /\n"));
check("B2 Disallow: /api/ does not", !disallowsEverything("User-Agent: *\nAllow: /\nDisallow: /api/\n\nSitemap: https://x.test/sitemap.xml\n"));
check("B3 empty Disallow does not", !disallowsEverything("User-agent: *\nDisallow:\n"));
check("B4 Disallow: / for one bot only does not", !disallowsEverything("User-agent: BadBot\nDisallow: /\n\nUser-agent: *\nAllow: /\n"));
check("B5 shared group including * does", disallowsEverything("User-agent: Googlebot\nUser-agent: *\nDisallow: /   # closed\n"));
check("B6 CRLF line endings", disallowsEverything("User-agent: *\r\nDisallow: /\r\n"));

// --- C. siteUrl ----------------------------------------------------------------
const { siteUrl } = await import("../lib/siteurl.ts");
check("C1 explicit base URL wins, without a trailing slash", siteUrl({ NEXT_PUBLIC_BASE_URL: "https://pre.example/", VERCEL_ENV: "production", VERCEL_PROJECT_PRODUCTION_URL: "p.vercel.app" }) === "https://pre.example");
check("C2 production uses the production domain", siteUrl({ VERCEL_ENV: "production", VERCEL_PROJECT_PRODUCTION_URL: "prelaunch.dev", VERCEL_URL: "x-123.vercel.app" }) === "https://prelaunch.dev");
check("C3 a preview uses its own URL", siteUrl({ VERCEL_ENV: "preview", VERCEL_PROJECT_PRODUCTION_URL: "prelaunch.dev", VERCEL_BRANCH_URL: "pre-git-fix.vercel.app" }) === "https://pre-git-fix.vercel.app");
check("C4 localhost outside Vercel", siteUrl({}) === "http://localhost:3000");

// --- D. robots.ts and sitemap.ts ------------------------------------------------
process.env.NEXT_PUBLIC_BASE_URL = "https://pre.example";
const robots = (await import("../app/robots.ts")).default();
const robotsRules = Array.isArray(robots.rules) ? robots.rules : [robots.rules];
check("D1 robots allows the site", robotsRules.some((r) => r.userAgent === "*" && r.allow === "/"));
check("D1 robots names the sitemap", robots.sitemap === "https://pre.example/sitemap.xml");
const robotsTxt = robotsRules
  .map((r) => [`User-Agent: ${r.userAgent}`, `Allow: ${r.allow}`, ...[r.disallow ?? []].flat().map((d) => `Disallow: ${d}`)].join("\n"))
  .join("\n\n");
check("D2 our own robots.txt isn't flagged as blocking crawlers", !disallowsEverything(robotsTxt), robotsTxt);
const sitemap = (await import("../app/sitemap.ts")).default();
check("D3 sitemap lists the homepage", sitemap.some((e) => e.url === "https://pre.example/"));
check("D3 sitemap leaves reports and dashboards out", sitemap.every((e) => !/\/(r|m|api)\//.test(e.url)));

// --- E. Labels and page metadata ------------------------------------------------
const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
check("E1 scan URL input has an aria-label", /name="url"[\s\S]{0,200}aria-label=/.test(read("app/components/ScanForm.tsx")));
const waitlist = read("app/components/WaitlistForm.tsx");
check("E2 waitlist email label is tied to its input", /htmlFor="waitlist-email"/.test(waitlist) && /id="waitlist-email"/.test(waitlist));
const monitor = read("app/components/MonitorCta.tsx");
check("E3 every monitor form label is tied to an input", (monitor.match(/<label htmlFor=/g) ?? []).length === (monitor.match(/<label/g) ?? []).length);
const layout = read("app/layout.tsx");
check("E4 layout declares Open Graph and Twitter metadata", /openGraph:/.test(layout) && /twitter:/.test(layout));
check("E5 favicon and preview image files exist", read("app/icon.svg").includes("<svg") && read("app/opengraph-image.tsx").includes("ImageResponse"));

console.log(failures ? `\n${failures} failure(s)` : "\nAll site-audit checks passed.");
process.exit(failures ? 1 : 0);
