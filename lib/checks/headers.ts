/**
 * Headers & transport checks (category weight: 20). Passive.
 * Implemented directly — no third-party API dependency.
 */

import type { Check, Finding, ScanContext } from "./types.ts";
import { cachedGet } from "./types.ts";

const CATEGORY = "Headers & transport";
const WEIGHT = 20;

const headerChecks: Array<{
  header: string;
  title: string;
  /** What this specific missing header leaves open, for the finding's "why it matters" line */
  why: string;
  fix: string;
  fixLink?: string;
  blockerOnProduction?: boolean;
}> = [
  {
    header: "content-security-policy",
    title: "Missing Content-Security-Policy",
    why: "Without it, any script injected into the page (through a bad dependency or unescaped input) runs with full access to your users' sessions.",
    fix: "Add a CSP header (start with report-only) via next.config.js headers.",
    fixLink: "https://nextjs.org/docs/app/guides/content-security-policy",
  },
  {
    header: "strict-transport-security",
    title: "Missing Strict-Transport-Security (HSTS)",
    why: "Without it, a visitor's first request can go over plain HTTP, where someone on the same network can intercept or rewrite it.",
    fix: "Send Strict-Transport-Security: max-age=63072000; includeSubDomains; preload.",
    blockerOnProduction: true,
  },
  {
    header: "x-frame-options",
    title: "Missing X-Frame-Options",
    why: "Without it, another site can load yours in a hidden frame and trick visitors into clicking buttons they can't see (clickjacking).",
    fix: "Send X-Frame-Options: DENY (or use frame-ancestors in CSP).",
  },
  {
    header: "x-content-type-options",
    title: "Missing X-Content-Type-Options",
    why: "Without it, browsers may guess a file's type and run an uploaded or mislabeled file as a script.",
    fix: "Send X-Content-Type-Options: nosniff.",
  },
  {
    header: "referrer-policy",
    title: "Missing Referrer-Policy",
    why: "Without it, full page URLs, including any tokens or IDs in them, can leak to the third-party sites your pages link to or load from.",
    fix: "Send Referrer-Policy: strict-origin-when-cross-origin.",
  },
  {
    header: "permissions-policy",
    title: "Missing Permissions-Policy",
    why: "Without it, any embedded or injected script can ask for the camera, microphone or location under your site's name.",
    fix: "Send Permissions-Policy to lock down camera/mic/geolocation.",
  },
];

const headersCheck: Check = {
  id: "security-headers",
  name: "Security headers",
  category: CATEGORY,
  categoryWeight: WEIGHT,
  modes: ["passive", "full"],
  async run(ctx: ScanContext): Promise<Finding[]> {
    const findings: Finding[] = [];
    const home = await cachedGet(ctx, ctx.target + "/");
    if (home.status === 0) {
      return [
        {
          checkId: this.id,
          severity: "blocker",
          title: "Target unreachable",
          location: ctx.target,
          why: "The site didn't answer, so none of the header checks could run.",
          fix: "Confirm the URL is correct and the site responds to HTTPS.",
        },
      ];
    }

    const isProductionHost = !/localhost|\.vercel\.app$|\.pages\.dev$/.test(
      new URL(ctx.target).host,
    );

    for (const { header, title, why, fix, fixLink, blockerOnProduction } of headerChecks) {
      if (!home.headers[header]) {
        const severity: "blocker" | "warning" =
          blockerOnProduction && isProductionHost ? "blocker" : "warning";
        findings.push({ checkId: this.id, severity, title, location: header, fix, fixLink, why });
      }
    }

    // HTTPS enforcement: http:// must not serve the site.
    const httpRes = await cachedGet(ctx, ctx.target.replace(/^https:/, "http:"));
    if (httpRes.status === 200 && httpRes.url.startsWith("http:")) {
      findings.push({
        checkId: this.id,
        severity: "blocker",
        title: "Site serves content over plain HTTP",
        location: ctx.target.replace(/^https:/, "http:"),
        why: "Anything sent over plain HTTP, including logins and cookies, can be read or changed by anyone on the visitor's network.",
        fix: "Force HTTPS: redirect all HTTP traffic (Vercel does this by default — check config).",
      });
    }
    return findings;
  },
};

export const headerChecksList: Check[] = [headersCheck];
