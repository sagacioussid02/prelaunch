import type { MetadataRoute } from "next";
import { AGENT500 } from "@/data/agent500/index";
import { activeVerification } from "@/lib/agent500";
import { siteUrl } from "@/lib/siteurl";

/**
 * Issue #68: the public, indexable pages. Reports and dashboards are noindex and stay out.
 * The Agent 500 landing page and the score pages of verified (paid) sites are public too.
 */
export default function sitemap(): MetadataRoute.Sitemap {
  const base = siteUrl();
  const verified = AGENT500.verified
    .filter((v) => activeVerification(AGENT500, v.domain))
    .map((v) => ({ url: `${base}/agent500/${v.domain}`, changeFrequency: "monthly" as const, priority: 0.5 }));
  return [
    { url: `${base}/`, changeFrequency: "weekly", priority: 1 },
    { url: `${base}/agent500`, changeFrequency: "monthly", priority: 0.6 },
    ...verified,
    { url: `${base}/terms`, changeFrequency: "yearly", priority: 0.2 },
    { url: `${base}/privacy`, changeFrequency: "yearly", priority: 0.2 },
  ];
}
