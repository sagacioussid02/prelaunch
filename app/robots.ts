import type { MetadataRoute } from "next";
import { siteUrl } from "@/lib/siteurl";

/**
 * Issue #68: crawlers may index the marketing pages. API routes are kept
 * out; reports (/r) and monitor dashboards (/m) stay crawlable so crawlers
 * can read their noindex header and meta tag.
 */
export default function robots(): MetadataRoute.Robots {
  const base = siteUrl();
  return {
    rules: [{ userAgent: "*", allow: "/", disallow: ["/api/"] }],
    sitemap: `${base}/sitemap.xml`,
  };
}
