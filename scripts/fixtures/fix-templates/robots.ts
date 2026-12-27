import type { MetadataRoute } from "next";

// Your production URL: set NEXT_PUBLIC_SITE_URL, or Vercel fills in
// VERCEL_PROJECT_PRODUCTION_URL on every deployment.
const site: string =
  process.env.NEXT_PUBLIC_SITE_URL ??
  (process.env.VERCEL_PROJECT_PRODUCTION_URL
    ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
    : "http://localhost:3000");

// Added by Prelaunch: lets search engines and AI search crawl the site.
export default function robots(): MetadataRoute.Robots {
  return {
    rules: { userAgent: "*", allow: "/" },
    sitemap: `${site}/sitemap.xml`,
  };
}
