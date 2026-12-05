import type { MetadataRoute } from "next";
import { siteUrl } from "@/lib/siteurl";

/** Issue #68: the public, indexable pages. Reports and dashboards are noindex and stay out. */
export default function sitemap(): MetadataRoute.Sitemap {
  const base = siteUrl();
  return [
    { url: `${base}/`, changeFrequency: "weekly", priority: 1 },
    { url: `${base}/terms`, changeFrequency: "yearly", priority: 0.2 },
    { url: `${base}/privacy`, changeFrequency: "yearly", priority: 0.2 },
  ];
}
