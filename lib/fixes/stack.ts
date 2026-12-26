/**
 * "Fix it for me": what a scanned site is built with, read from the home
 * page the scan already fetched (no extra requests). The fix prompts use it
 * to name the right files and settings (next.config vs vercel.json vs
 * Netlify's _headers, App Router vs Pages Router, a Lovable or v0 project).
 *
 * Every signal is a heuristic from public HTML and headers, so each field
 * can be "unknown" and prompts must still read well then.
 */

import type { CachedResponse } from "../checks/types.ts";

export type Framework = "nextjs" | "nuxt" | "sveltekit" | "astro" | "remix" | "gatsby" | "vite" | "unknown";
export type NextRouter = "app" | "pages";
export type Host = "vercel" | "netlify" | "cloudflare" | "unknown";
/** AI site builders whose projects are edited by chatting, not in an IDE. */
export type Builder = "lovable" | "v0" | "bolt" | "replit" | "framer" | "webflow";

export interface SiteStack {
  framework: Framework;
  /** Next.js only: which router the page was rendered by */
  router?: NextRouter;
  host: Host;
  builder?: Builder;
}

export const UNKNOWN_STACK: SiteStack = { framework: "unknown", host: "unknown" };

function detectHost(h: Record<string, string>, url: string): Host {
  const server = (h["server"] ?? "").toLowerCase();
  if (server === "vercel" || Object.keys(h).some((k) => k.startsWith("x-vercel-"))) return "vercel";
  if (server.includes("netlify") || h["x-nf-request-id"]) return "netlify";
  let host = "";
  try {
    host = new URL(url).hostname;
  } catch {
    /* keep empty */
  }
  if (host.endsWith(".vercel.app")) return "vercel";
  if (host.endsWith(".netlify.app")) return "netlify";
  if (host.endsWith(".pages.dev")) return "cloudflare";
  if (h["cf-ray"] && server.includes("cloudflare")) return "cloudflare";
  return "unknown";
}

function detectBuilder(body: string, url: string): Builder | undefined {
  let host = "";
  try {
    host = new URL(url).hostname;
  } catch {
    /* keep empty */
  }
  const generator = body.match(/<meta[^>]+name=["']generator["'][^>]+content=["']([^"']+)["']/i)?.[1]?.toLowerCase() ?? "";
  if (host.endsWith(".lovable.app") || /gptengineer\.js|cdn\.gpteng\.co|lovable-tagger|lovable\.dev/i.test(body)) return "lovable";
  if (host.endsWith(".v0.app") || host.endsWith(".vusercontent.net") || generator.startsWith("v0")) return "v0";
  if (host.endsWith(".bolt.new") || /bolt\.new/i.test(generator)) return "bolt";
  if (host.endsWith(".replit.app") || host.endsWith(".repl.co")) return "replit";
  if (generator.startsWith("framer") || /framerusercontent\.com/i.test(body)) return "framer";
  if (generator.startsWith("webflow") || /data-wf-page=/i.test(body)) return "webflow";
  return undefined;
}

function detectFramework(body: string, h: Record<string, string>): { framework: Framework; router?: NextRouter } {
  const powered = (h["x-powered-by"] ?? "").toLowerCase();
  if (powered.includes("next.js") || /\/_next\/static\//.test(body) || h["x-nextjs-cache"] || h["x-nextjs-prerender"]) {
    if (/self\.__next_f\b/.test(body)) return { framework: "nextjs", router: "app" };
    if (/id=["']__NEXT_DATA__["']/.test(body)) return { framework: "nextjs", router: "pages" };
    return { framework: "nextjs" };
  }
  if (/\/_nuxt\//.test(body) || /window\.__NUXT__|id=["']__nuxt["']/.test(body) || powered.includes("nuxt")) return { framework: "nuxt" };
  if (/__sveltekit|data-sveltekit/.test(body)) return { framework: "sveltekit" };
  if (/<astro-island|\/_astro\//.test(body) || /content=["']Astro v/i.test(body)) return { framework: "astro" };
  if (/window\.__remixContext|__remixManifest|window\.__reactRouterContext/.test(body)) return { framework: "remix" };
  if (/id=["']___gatsby["']/.test(body)) return { framework: "gatsby" };
  if (/<script[^>]+type=["']module["'][^>]+src=["'][^"']*\/assets\/index-[\w-]+\.js/.test(body)) return { framework: "vite" };
  return { framework: "unknown" };
}

/** Stack of the scanned site from its home page response. */
export function detectStack(home: CachedResponse | undefined): SiteStack {
  if (!home || home.status === 0) return { ...UNKNOWN_STACK };
  const body = home.body.slice(0, 400_000);
  const { framework, router } = detectFramework(body, home.headers);
  const builder = detectBuilder(body, home.url);
  // Lovable and Bolt projects are Vite + React even when the bundle names
  // don't give it away.
  const fw: Framework = framework === "unknown" && (builder === "lovable" || builder === "bolt") ? "vite" : framework;
  return {
    framework: fw,
    ...(router ? { router } : {}),
    host: detectHost(home.headers, home.url),
    ...(builder ? { builder } : {}),
  };
}

const FRAMEWORK_NAMES: Record<Framework, string> = {
  nextjs: "Next.js",
  nuxt: "Nuxt",
  sveltekit: "SvelteKit",
  astro: "Astro",
  remix: "Remix / React Router",
  gatsby: "Gatsby",
  vite: "Vite + React",
  unknown: "",
};
const HOST_NAMES: Record<Host, string> = { vercel: "Vercel", netlify: "Netlify", cloudflare: "Cloudflare Pages", unknown: "" };
const BUILDER_NAMES: Record<Builder, string> = {
  lovable: "Lovable",
  v0: "v0",
  bolt: "Bolt",
  replit: "Replit",
  framer: "Framer",
  webflow: "Webflow",
};

export function builderName(b: Builder): string {
  return BUILDER_NAMES[b];
}

/** "a Next.js (App Router) site on Vercel, built with v0", or "" when nothing is known. */
export function describeStack(s: SiteStack): string {
  const fw = FRAMEWORK_NAMES[s.framework];
  const router = s.framework === "nextjs" && s.router ? ` (${s.router === "app" ? "App Router" : "Pages Router"})` : "";
  const host = HOST_NAMES[s.host];
  const parts: string[] = [];
  if (fw) parts.push(`a ${fw}${router} site`);
  if (host) parts.push(`${parts.length ? "on" : "a site on"} ${host}`);
  if (s.builder) parts.push(`${parts.length ? ", built with" : "a site built with"} ${BUILDER_NAMES[s.builder]}`);
  return parts.join(" ").replace(" ,", ",");
}
