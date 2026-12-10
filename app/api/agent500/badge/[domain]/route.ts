import { NextResponse } from "next/server";
import { AGENT500 } from "@/data/agent500/index";
import { badgeSpec, normalizeDomain, previewAll, renderAgent500Badge } from "@/lib/agent500";

/**
 * GET /api/agent500/badge/{domain}.svg — the embeddable Agent Ready badge.
 *
 * Always answers 200 with an SVG, so an embed never shows a broken image:
 * a verified site gets its grade and score, anything else (unknown domain,
 * lapsed year) a grey "not verified" badge. Scores change only when a new
 * month is imported and deployed, and a paid year ends at midnight UTC, so
 * an hour in browsers and a day at the CDN is fresh enough; every deploy
 * starts with an empty CDN cache.
 */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ domain: string }> },
) {
  const { domain: raw } = await params;
  const domain = normalizeDomain(decodeURIComponent(raw));
  const spec = badgeSpec(AGENT500, domain, undefined, { previewAll: previewAll() });
  return new NextResponse(renderAgent500Badge(spec), {
    headers: {
      "Content-Type": "image/svg+xml; charset=utf-8",
      "Cache-Control": "public, max-age=3600, s-maxage=86400, stale-while-revalidate=86400",
      "X-Robots-Tag": "noindex",
    },
  });
}
