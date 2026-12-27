// "Fix it for me" for the GitHub Action: plans the files of a fix pull
// request for the config-level findings Prelaunch can fix safely. Pure, no
// I/O: index.mjs reads the repository through GitHub's API and passes the
// file list and the few files it needs; scripts/test-fixes.ts tests this
// directly.
//
// What it fixes, and only when the repository shows how:
// - missing security headers (not CSP, which needs the site's own sources):
//   vercel.json "headers", or public/_headers on Netlify. Skipped when
//   next.config already has headers(), so headers live in one place.
// - no robots.txt, no sitemap.xml (Next.js App Router), no llms.txt, no
//   Open Graph image (Next.js 14+ App Router: app/opengraph-image.tsx) and
//   the default 404 page (app/not-found.tsx or pages/404.tsx).
// A file that already exists is never overwritten.

export const FIX_PR_MARKER = "<!-- prelaunch-fix-pr -->";
export const FIX_COMMIT_TRAILER = "Prelaunch-Fix-PR: true";
export const FIX_BRANCH_PREFIX = "prelaunch/fixes-";

// Kept in step with autoFixKind and HEADER_VALUES in lib/fixes/prompts.ts
// (scripts/test-fixes.ts checks they agree).
export const AUTO_FIX_KINDS = ["security-header", "robots", "sitemap", "llms", "og-image", "not-found"];
export const HEADER_VALUES = {
  "strict-transport-security": "max-age=63072000",
  "x-frame-options": "SAMEORIGIN",
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "permissions-policy": "camera=(), microphone=(), geolocation=(), browsing-topics=()",
};
const HEADER_CASE = {
  "strict-transport-security": "Strict-Transport-Security",
  "x-frame-options": "X-Frame-Options",
  "x-content-type-options": "X-Content-Type-Options",
  "referrer-policy": "Referrer-Policy",
  "permissions-policy": "Permissions-Policy",
};

export function autoFixKind(f) {
  const loc = String(f?.location ?? "").toLowerCase();
  const title = String(f?.title ?? "");
  if (f?.checkId === "security-headers" && title.startsWith("Missing ") && HEADER_VALUES[loc]) return "security-header";
  if (f?.checkId === "seo-basics" && title === "No robots.txt") return "robots";
  if (f?.checkId === "seo-basics" && title === "No sitemap.xml") return "sitemap";
  if (f?.checkId === "seo-basics" && title === "No Open Graph tags") return "og-image";
  if (f?.checkId === "agent-discovery" && title === "No llms.txt") return "llms";
  if (f?.checkId === "custom-404" && title === "Default 404 page detected") return "not-found";
  return null;
}

const NEXT_CONFIGS = ["next.config.ts", "next.config.mjs", "next.config.js", "next.config.cjs", "next.config.mts"];

/** Branch name for fixes on top of a base branch, e.g. prelaunch/fixes-feat-login. */
export function fixBranchName(baseRef) {
  const slug = String(baseRef ?? "main").toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
  return FIX_BRANCH_PREFIX + (slug || "main");
}

/**
 * Which directory of the repository is the app: an explicit root, the
 * repository root when it has the next.config (or no folder has one), or
 * the only folder with a next.config. null when several apps make it
 * ambiguous.
 */
/**
 * @param {string[]} tree
 * @param {string} [explicit]
 * @returns {string | null}
 */
export function findAppRoot(tree, explicit) {
  const paths = new Set(tree);
  if (explicit) return String(explicit).replace(/^\.?\/+|\/+$/g, "");
  if (NEXT_CONFIGS.some((c) => paths.has(c))) return "";
  const dirs = new Set();
  for (const p of tree) {
    const m = /^(.+)\/(next\.config\.(?:ts|mjs|js|cjs|mts))$/.exec(p);
    if (m && !/(^|\/)(node_modules|examples?|fixtures?|test|tests|__tests__)(\/|$)/.test(m[1])) dirs.add(m[1]);
  }
  if (dirs.size === 0) return "";
  return dirs.size === 1 ? [...dirs][0] : null;
}

/** The files planConfigFixes reads, given the repository's file list. */
export function filesToRead(tree, root) {
  const at = (p) => (root ? `${root}/${p}` : p);
  const paths = new Set(tree);
  return ["package.json", "vercel.json", "public/_headers", ...NEXT_CONFIGS].map(at).filter((p) => paths.has(p));
}

function nextMajor(pkg) {
  const v = pkg?.dependencies?.next ?? pkg?.devDependencies?.next;
  if (!v) return null;
  const m = /(\d+)\./.exec(String(v));
  return m ? Number(m[1]) : 99; // "latest", "canary"
}

/** What the repository shows about the app. */
export function inspectRepo(tree, files, root = "") {
  const rel = (p) => (root && p.startsWith(root + "/") ? p.slice(root.length + 1) : root ? null : p);
  const local = new Set(tree.map(rel).filter((p) => p !== null));
  let pkg = null;
  try {
    pkg = files["package.json"] ? JSON.parse(files["package.json"]) : null;
  } catch {
    pkg = null;
  }
  const nextConfig = NEXT_CONFIGS.find((c) => local.has(c)) ?? null;
  const major = nextMajor(pkg);
  const next = major !== null || nextConfig ? { major: major ?? 99, config: nextConfig } : null;
  const has = (p) => local.has(p);
  const anyExt = (base, exts) => exts.some((e) => has(`${base}.${e}`));
  const appDir = next ? (anyExt("app/layout", ["tsx", "jsx", "js", "ts"]) ? "app" : anyExt("src/app/layout", ["tsx", "jsx", "js", "ts"]) ? "src/app" : null) : null;
  const pagesDir = next && !appDir ? (["pages", "src/pages"].find((d) => [...local].some((p) => p.startsWith(d + "/"))) ?? null) : null;
  return {
    local,
    has,
    pkg,
    next,
    appDir,
    pagesDir,
    ts: has("tsconfig.json"),
    netlify: has("netlify.toml") || has("public/_headers"),
    vercelJson: has("vercel.json"),
  };
}

// Pages that sit behind a sign-in or are steps of a flow: not for a sitemap or llms.txt.
const PRIVATE_SEGMENT = /^(dashboard|account|accounts|settings|billing|admin|auth|login|logout|signin|sign-in|signout|sign-out|signup|sign-up|register|onboarding|callback|reset-password|forgot-password|verify|checkout|cart|profile|app|internal|preview|draft|drafts)$/i;

/** Static App Router pages, as URL paths ("/", "/pricing"); dynamic, private, signed-in and parallel routes left out. */
export function staticRoutes(repo, max = 200) {
  if (!repo.appDir) return [];
  const prefix = repo.appDir + "/";
  const out = new Set();
  for (const p of repo.local) {
    if (!p.startsWith(prefix)) continue;
    const m = /^(.*?)(?:^|\/)page\.(tsx|ts|jsx|js|mdx)$/.exec(p.slice(prefix.length));
    if (!m) continue;
    const segs = m[1] ? m[1].split("/") : [];
    if (segs.some((s) => s.startsWith("[") || s.startsWith("@") || s.startsWith("_") || s === "api")) continue;
    const path = segs.filter((s) => !/^\(.*\)$/.test(s));
    if (path.some((s) => PRIVATE_SEGMENT.test(s))) continue;
    out.add("/" + path.join("/"));
  }
  return [...out].sort((a, b) => (a === "/" ? -1 : b === "/" ? 1 : a.localeCompare(b))).slice(0, max);
}

/**
 * Merge headers into vercel.json text for every path. { content } or { error }.
 * @param {string | null | undefined} text
 * @param {Array<{ key: string, value: string }>} headers
 * @returns {{ content?: string, added?: string[], error?: string }}
 */
export function mergeVercelHeaders(text, headers) {
  let config = {};
  let indent = 2;
  if (text !== undefined && text !== null && String(text).trim()) {
    try {
      config = JSON.parse(text);
    } catch {
      return { error: "vercel.json isn't plain JSON (comments or a syntax error), so it was left alone" };
    }
    if (!config || typeof config !== "object" || Array.isArray(config)) return { error: "vercel.json isn't a JSON object" };
    const m = /\n([ \t]+)"/.exec(text);
    if (m) indent = m[1].includes("\t") ? "\t" : m[1].length;
  }
  if (config.headers !== undefined && !Array.isArray(config.headers)) return { error: "vercel.json \"headers\" isn't a list" };
  if (config.routes !== undefined) return { error: "vercel.json uses \"routes\", which can't be combined with \"headers\"" };
  const list = config.headers ? [...config.headers] : [];
  let entry = list.find((e) => e && e.source === "/(.*)" && Array.isArray(e.headers) && !e.has && !e.missing);
  const added = [];
  if (!entry) {
    entry = { source: "/(.*)", headers: [] };
    list.push(entry);
  } else {
    entry = { ...entry, headers: [...entry.headers] };
    list[list.findIndex((e) => e && e.source === "/(.*)" && Array.isArray(e.headers) && !e.has && !e.missing)] = entry;
  }
  for (const h of headers) {
    if (entry.headers.some((x) => String(x?.key ?? "").toLowerCase() === h.key.toLowerCase())) continue;
    entry.headers.push({ key: h.key, value: h.value });
    added.push(h.key);
  }
  if (!added.length) return { error: "vercel.json already sets these headers for every path, so they may be overridden elsewhere" };
  return { content: JSON.stringify({ ...config, headers: list }, null, indent) + "\n", added };
}

function appendNetlifyHeaders(text, headers) {
  const lines = ["/*", ...headers.map((h) => `  ${h.key}: ${h.value}`)];
  const before = text ? String(text).replace(/\s*$/, "\n\n") : "";
  return before + "# Added by Prelaunch\n" + lines.join("\n") + "\n";
}

const siteConst = (ts) => `// Your production URL: set NEXT_PUBLIC_SITE_URL, or Vercel fills in
// VERCEL_PROJECT_PRODUCTION_URL on every deployment.
const site${ts ? ": string" : ""} =
  process.env.NEXT_PUBLIC_SITE_URL ??
  (process.env.VERCEL_PROJECT_PRODUCTION_URL
    ? \`https://\${process.env.VERCEL_PROJECT_PRODUCTION_URL}\`
    : "http://localhost:3000");
`;

export function robotsTemplate({ ts, withSitemap }) {
  return `${ts ? 'import type { MetadataRoute } from "next";\n\n' : ""}${siteConst(ts)}
// Added by Prelaunch: lets search engines and AI search crawl the site.
export default function robots()${ts ? ": MetadataRoute.Robots" : ""} {
  return {
    rules: { userAgent: "*", allow: "/" },${withSitemap ? "\n    sitemap: `${site}/sitemap.xml`," : ""}
  };
}
`;
}

export function sitemapTemplate({ ts, routes }) {
  const list = (routes.length ? routes : ["/"]).map((r) => `  ${JSON.stringify(r)},`).join("\n");
  return `${ts ? 'import type { MetadataRoute } from "next";\n\n' : ""}${siteConst(ts)}
// Added by Prelaunch from the static pages in the app directory. Add dynamic
// pages (blog posts, products) by fetching them here.
const routes = [
${list}
];

export default function sitemap()${ts ? ": MetadataRoute.Sitemap" : ""} {
  return routes.map((path) => ({
    url: \`\${site}\${path === "/" ? "" : path}\`,
    lastModified: new Date(),
  }));
}
`;
}

export function notFoundTemplate({ name = "NotFound" } = {}) {
  return `import Link from "next/link";

// Added by Prelaunch: shown for any address that doesn't exist. Style it to
// match the rest of the site.
export default function ${name}() {
  return (
    <main
      style={{
        minHeight: "60vh",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: 16,
        padding: 24,
        textAlign: "center",
      }}
    >
      <h1 style={{ fontSize: 32, margin: 0 }}>Page not found</h1>
      <p style={{ margin: 0, opacity: 0.75 }}>This page doesn’t exist or has moved.</p>
      <Link href="/">Back to the home page</Link>
    </main>
  );
}
`;
}

/** @param {{ title: string, description?: string }} opts */
export function ogImageTemplate({ title, description }) {
  return `import { ImageResponse } from "next/og";

// Added by Prelaunch so shared links show a preview card (Next.js adds the
// og:image tags for it). Replace it with your own design any time.
const title = ${JSON.stringify(title)};
${description ? `const description = ${JSON.stringify(description)};\n` : ""}
export const alt = title;
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default function OpengraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "center",
          padding: 80,
          background: "#0b0f14",
          color: "#f8fafc",
        }}
      >
        <div style={{ fontSize: 72, fontWeight: 700, lineHeight: 1.1 }}>{title}</div>${
          description ? `\n        <div style={{ fontSize: 32, marginTop: 24, color: "#94a3b8" }}>{description}</div>` : ""
        }
      </div>
    ),
    size,
  );
}
`;
}

function linkName(path) {
  if (path === "/") return "Home";
  const last = path.split("/").filter(Boolean).pop() ?? path;
  const words = last.replace(/[-_]+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function llmsTemplate({ title, description, homepage, routes }) {
  const base = homepage ? String(homepage).replace(/\/+$/, "") : "";
  const pages = (routes.length ? routes : ["/"]).slice(0, 30);
  const lines = [`# ${title}`, ""];
  if (description) lines.push(`> ${description}`, "");
  lines.push("## Pages", "");
  for (const p of pages) lines.push(`- [${linkName(p)}](${base}${p})`);
  lines.push("");
  return lines.join("\n");
}

/** One line of site or repository text for a generated file: no control characters, capped. */
export function cleanText(text, max = 160) {
  let s = String(text ?? "").replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim();
  s = s.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
  if (s.length > max) s = s.slice(0, max - 1).trimEnd() + "…";
  return s;
}

/** Title and description from the home page's HTML. */
export function siteInfoFromHtml(html) {
  const h = String(html ?? "").slice(0, 300_000);
  const title = cleanText(h.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1] ?? "", 80);
  const description = cleanText(
    h.match(/<meta[^>]+name=["']description["'][^>]*content=["']([^"']*)["']/i)?.[1] ??
      h.match(/<meta[^>]+content=["']([^"']*)["'][^>]*name=["']description["']/i)?.[1] ??
      "",
    200,
  );
  return { title, description };
}

/**
 * Plan the fix pull request. Returns { changes: [{ path, content, kind, findings, note? }], skipped: [{ title, reason }] }.
 * - findings: the scan's findings
 * - tree: every file path in the repository at the base commit
 * - files: contents of the paths filesToRead() named, keyed by path relative to root
 * - root: the app's directory ("" for the repository root), or null when ambiguous
 * - site: { title, description, homepage, host } (host: the scanned site's host, from result.stack)
 * @param {{ findings: any[], tree: string[], files?: Record<string, string>, root?: string | null,
 *   site?: { title?: string, description?: string, homepage?: string, host?: string } }} opts
 * @returns {{ changes: Array<{ path: string, content: string, kind: string, findings: string[], note?: string }>, skipped: Array<{ title: string, reason: string }> }}
 */
export function planConfigFixes({ findings, tree, files = {}, root = "", site = {} }) {
  const changes = [];
  const skipped = [];
  const fixable = (findings ?? []).filter((f) => autoFixKind(f));
  if (!fixable.length) return { changes, skipped };
  if (root === null) {
    for (const f of fixable) skipped.push({ title: f.title, reason: "the repository has several apps; set fix-pr-root to the app's folder" });
    return { changes, skipped };
  }
  const repo = inspectRepo(tree, files, root);
  const at = (p) => (root ? `${root}/${p}` : p);
  const ext = repo.ts ? "ts" : "js";
  const jsx = repo.ts ? "tsx" : "jsx";
  const exists = (...paths) => paths.find((p) => repo.has(p));
  const byKind = (k) => fixable.filter((f) => autoFixKind(f) === k);
  const title = cleanText(site.title, 80) || cleanText(repo.pkg?.name, 80) || "This site";
  const description = cleanText(site.description, 200) || cleanText(repo.pkg?.description, 200);
  const routes = staticRoutes(repo);
  const skip = (list, reason) => list.forEach((f) => skipped.push({ title: f.title, reason }));
  const add = (path, content, kind, list, note) =>
    changes.push({ path: at(path), content, kind, findings: list.map((f) => f.title), ...(note ? { note } : {}) });

  // Security headers
  const headerFindings = byKind("security-header");
  if (headerFindings.length) {
    const headers = headerFindings
      .map((f) => f.location.toLowerCase())
      .filter((k, i, a) => a.indexOf(k) === i)
      .map((k) => ({ key: HEADER_CASE[k], value: HEADER_VALUES[k] }));
    const note = headers.some((h) => h.key === "Permissions-Policy")
      ? "Permissions-Policy turns off the camera, microphone and location for the site; drop an entry if the app uses it."
      : undefined;
    const nextCfg = repo.next?.config ? files[repo.next.config] ?? "" : "";
    if (repo.next?.config && /\bheaders\s*(\(|:)/.test(nextCfg)) {
      skip(headerFindings, `${repo.next.config} already sets headers; add these there so they live in one place`);
    } else if (site.host === "netlify" || (repo.netlify && !repo.vercelJson && site.host !== "vercel")) {
      add("public/_headers", appendNetlifyHeaders(files["public/_headers"], headers), "security-header", headerFindings, note);
    } else {
      const merged = mergeVercelHeaders(files["vercel.json"], headers);
      if (merged.error) skip(headerFindings, merged.error);
      else add("vercel.json", merged.content, "security-header", headerFindings, note);
    }
  }

  // robots.txt and sitemap.xml
  const robots = byKind("robots");
  const sitemap = byKind("sitemap");
  const appDir = repo.appDir;
  let addingSitemap = false;
  if (sitemap.length) {
    const found = appDir && exists(`${appDir}/sitemap.ts`, `${appDir}/sitemap.js`, `${appDir}/sitemap.xml`, "public/sitemap.xml");
    if (!appDir) skip(sitemap, "a sitemap needs the site's pages; Prelaunch writes one only for Next.js App Router apps");
    else if (found) skip(sitemap, `${at(found)} is already in the repository but the site doesn't serve it; check the deployment`);
    else {
      add(`${appDir}/sitemap.${ext}`, sitemapTemplate({ ts: repo.ts, routes }), "sitemap", sitemap);
      addingSitemap = true;
    }
  }
  if (robots.length) {
    const found = exists("public/robots.txt", ...(appDir ? [`${appDir}/robots.ts`, `${appDir}/robots.js`, `${appDir}/robots.txt`] : []));
    const hasSitemap = addingSitemap || !!(appDir && exists(`${appDir}/sitemap.ts`, `${appDir}/sitemap.js`)) || !!exists("public/sitemap.xml");
    if (found) skip(robots, `${at(found)} is already in the repository but the site doesn't serve it; check the deployment`);
    else if (appDir) add(`${appDir}/robots.${ext}`, robotsTemplate({ ts: repo.ts, withSitemap: hasSitemap }), "robots", robots);
    else if (repo.pkg || repo.next) {
      add("public/robots.txt", `# Added by Prelaunch: lets search engines and AI search crawl the site.\nUser-agent: *\nAllow: /\n`, "robots", robots);
    } else skip(robots, "the repository doesn't look like a web app Prelaunch knows (no package.json)");
  }

  // llms.txt
  const llms = byKind("llms");
  if (llms.length) {
    const found = exists("public/llms.txt", ...(appDir ? [`${appDir}/llms.txt/route.ts`, `${appDir}/llms.txt/route.js`] : []));
    if (found) skip(llms, `${at(found)} is already in the repository but the site doesn't serve it; check the deployment`);
    else if (!repo.pkg && !repo.next) skip(llms, "the repository doesn't look like a web app Prelaunch knows (no package.json)");
    else add("public/llms.txt", llmsTemplate({ title, description, homepage: site.homepage, routes }), "llms", llms, "Add a line on what each page covers, and links to your docs.");
  }

  // Open Graph image
  const og = byKind("og-image");
  if (og.length) {
    const found = appDir && repo.local && [...repo.local].find((p) => p.startsWith(`${appDir}/opengraph-image.`));
    if (!appDir) skip(og, "Prelaunch adds an Open Graph image only in Next.js App Router apps; add og: tags to the page head");
    else if (repo.next.major < 14) skip(og, `Next.js ${repo.next.major} has no next/og; upgrade to 14 or later, or add og: tags`);
    else if (found) skip(og, `${at(found)} is already in the repository but the site doesn't serve it; check the deployment`);
    else add(`${appDir}/opengraph-image.${jsx}`, ogImageTemplate({ title, description }), "og-image", og, "A plain title card; replace it with your own design any time.");
  }

  // 404 page
  const nf = byKind("not-found");
  if (nf.length) {
    if (appDir) {
      const found = exists(`${appDir}/not-found.tsx`, `${appDir}/not-found.jsx`, `${appDir}/not-found.js`);
      if (found) skip(nf, `${at(found)} is already in the repository but the site shows the default page; check the deployment`);
      else add(`${appDir}/not-found.${jsx}`, notFoundTemplate(), "not-found", nf);
    } else if (repo.pagesDir) {
      const found = exists(`${repo.pagesDir}/404.tsx`, `${repo.pagesDir}/404.jsx`, `${repo.pagesDir}/404.js`);
      if (found) skip(nf, `${at(found)} is already in the repository but the site shows the default page; check the deployment`);
      else add(`${repo.pagesDir}/404.${jsx}`, notFoundTemplate({ name: "Custom404" }), "not-found", nf);
    } else skip(nf, "Prelaunch adds a 404 page only in Next.js apps; use the fix prompt in the report");
  }

  return { changes, skipped };
}

const KIND_LABEL = {
  "security-header": "Security headers",
  robots: "robots.txt",
  sitemap: "Sitemap",
  llms: "llms.txt",
  "og-image": "Open Graph image",
  "not-found": "404 page",
};

/** Text that came from the scanned site or the repository, for the PR body. */
function md(text, max = 160) {
  return cleanText(text, max)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/@/g, "@\u200b")
    .replace(/([\\`*_[\]|])/g, "\\$1");
}

export function renderFixPrTitle(plan) {
  const n = plan.changes.reduce((a, c) => a + c.findings.length, 0);
  return `Prelaunch: fix ${n} launch finding${n === 1 ? "" : "s"}`;
}

export function renderFixPrBody(plan, { reportUrl, baseRef, scannedUrl }) {
  const lines = [FIX_PR_MARKER, ""];
  lines.push(`Prelaunch scanned ${md(scannedUrl, 200)} and found config problems it can fix safely. This pull request adds the fixes; nothing else changes.`);
  lines.push("");
  lines.push("**What changes**", "");
  for (const c of plan.changes) {
    lines.push(`- **${KIND_LABEL[c.kind]}** in \`${c.path.replace(/`/g, "'")}\`: fixes ${c.findings.map((t) => md(t)).join(", ")}.${c.note ? ` ${md(c.note, 240)}` : ""}`);
  }
  if (plan.skipped.length) {
    lines.push("", "**Left for you** (the report has a fix prompt for each)", "");
    for (const s of plan.skipped) lines.push(`- ${md(s.title)}: ${md(s.reason, 240)}`);
  }
  lines.push("");
  lines.push(
    `Merge it into \`${String(baseRef).replace(/`/g, "'")}\`; the next Prelaunch run on the new deployment should clear these findings. Prelaunch updates this pull request when it scans again, and never touches other branches.`,
  );
  lines.push("", `[Full report](${reportUrl})`, "", "<sub>Prelaunch Check · fix-pr</sub>");
  return lines.join("\n");
}

export function renderFixCommitMessage(plan) {
  const lines = [renderFixPrTitle(plan), ""];
  for (const c of plan.changes) lines.push(`- ${c.path}: ${c.findings.map((t) => cleanText(t, 100)).join(", ")}`);
  lines.push("", FIX_COMMIT_TRAILER);
  return lines.join("\n");
}
