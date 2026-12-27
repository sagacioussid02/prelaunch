import type { MetadataRoute } from "next";

// Your production URL: set NEXT_PUBLIC_SITE_URL, or Vercel fills in
// VERCEL_PROJECT_PRODUCTION_URL on every deployment.
const site: string =
  process.env.NEXT_PUBLIC_SITE_URL ??
  (process.env.VERCEL_PROJECT_PRODUCTION_URL
    ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
    : "http://localhost:3000");

// Added by Prelaunch from the static pages in the app directory. Add dynamic
// pages (blog posts, products) by fetching them here.
const routes = [
  "/",
  "/pricing",
];

export default function sitemap(): MetadataRoute.Sitemap {
  return routes.map((path) => ({
    url: `${site}${path === "/" ? "" : path}`,
    lastModified: new Date(),
  }));
}
