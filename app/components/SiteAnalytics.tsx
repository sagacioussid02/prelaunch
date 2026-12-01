"use client";

import { Analytics } from "@vercel/analytics/next";
import { redactAnalyticsUrl } from "@/lib/analytics";

/**
 * Vercel Web Analytics page views (free on Hobby; counts visits so the
 * launch plan can compare scans and Launch Pass reservations to traffic).
 * Collects nothing until Web Analytics is switched on for the project in
 * the Vercel dashboard. Cookieless. Report and monitor ids and query
 * strings are stripped before anything is sent (lib/analytics.ts).
 */
export default function SiteAnalytics() {
  return <Analytics beforeSend={(event) => ({ ...event, url: redactAnalyticsUrl(event.url) })} />;
}
