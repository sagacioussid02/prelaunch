import type { NextConfig } from "next";

// Files a scan function needs at runtime that static tracing can't see.
const BROWSER_FILES = [
  "./node_modules/@sparticuz/chromium/bin/**",
  "./node_modules/playwright-core/**",
];

// Issue #68: Prelaunch's own site must pass its own security-headers check.
// Next.js hydrates with inline scripts and the report uses inline styles, so
// script-src and style-src allow 'unsafe-inline'; everything else is locked
// to this origin. vercel.live (and its Pusher socket) is allowed so the
// Vercel Toolbar keeps working on preview deployments. Dev mode adds
// 'unsafe-eval' for React's error overlay.
const isDev = process.env.NODE_ENV !== "production";
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""} https://vercel.live`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://vercel.live https://vercel.com",
  "font-src 'self' data: https://vercel.live https://assets.vercel.com",
  "connect-src 'self' https://vercel.live wss://ws-us3.pusher.com",
  "frame-src https://vercel.live",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join("; ");

const SECURITY_HEADERS = [
  { key: "Content-Security-Policy", value: CONTENT_SECURITY_POLICY },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()",
  },
];

const nextConfig: NextConfig = {
  // Domain is parameterized — attached only after Sidd's explicit go-ahead.
  // Prototype deploys to a private *.vercel.app with Deployment Protection on.
  // Playwright launches a native browser and must not be bundled.
  serverExternalPackages: ["playwright", "playwright-core", "@sparticuz/chromium"],
  // Issue #5: @sparticuz/chromium resolves its binary from the package's
  // bin/ files at runtime, which file tracing cannot follow statically —
  // include them explicitly in every function that can execute a scan
  // (direct scan POSTs, deploy-triggered monitor runs, the cron runner).
  //
  // Since 1.65, playwright-core ships as one bundle that loads browsers.json,
  // package.json, cli.js and files under lib/ through computed paths, which
  // tracing misses too ("Cannot find module …/playwright-core/browsers.json").
  // Include the whole package (about 14 MB) alongside the Chromium binary.
  outputFileTracingIncludes: {
    "/api/scan": BROWSER_FILES,
    // Keys are globs, so a literal "[id]" would be a character class and
    // match nothing; "*" matches the dynamic segment.
    "/api/monitor/*/deploy": BROWSER_FILES,
    "/api/cron/run-monitors": BROWSER_FILES,
    // The MCP server's full_scan tool runs the same browser checks.
    "/api/mcp": BROWSER_FILES,
  },
  // Issue #7: scan reports, monitor dashboards and API responses must never
  // be indexed — a report can describe someone else's site. The pages also
  // set robots metadata; this header covers the API routes and acts as a
  // second layer on the pages.
  async headers() {
    const noindex = [{ key: "X-Robots-Tag", value: "noindex, nofollow" }];
    return [
      { source: "/:path*", headers: SECURITY_HEADERS },
      { source: "/api/:path*", headers: noindex },
      { source: "/r/:path*", headers: noindex },
      { source: "/m/:path*", headers: noindex },
    ];
  },
};

export default nextConfig;
