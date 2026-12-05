/**
 * Public origin of this deployment, for absolute URLs in metadata,
 * robots.txt and sitemap.xml (issue #68).
 *
 * NEXT_PUBLIC_BASE_URL wins when set. On Vercel, production uses the
 * project's production domain and previews use their own URL, so a preview
 * never advertises the production sitemap. Falls back to localhost in dev.
 */
export function siteUrl(env: Record<string, string | undefined> = process.env): string {
  const explicit = env.NEXT_PUBLIC_BASE_URL?.trim();
  if (explicit) return explicit.replace(/\/+$/, "");
  const host =
    env.VERCEL_ENV === "production"
      ? env.VERCEL_PROJECT_PRODUCTION_URL || env.VERCEL_URL
      : env.VERCEL_BRANCH_URL || env.VERCEL_URL;
  if (host) return `https://${host.replace(/^https?:\/\//, "").replace(/\/+$/, "")}`;
  return "http://localhost:3000";
}
