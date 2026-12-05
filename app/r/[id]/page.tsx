import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getScanChecked as getScan } from "@/lib/scanstatus";
import { renderReportBody } from "@/lib/report";
import { launchPassPriceUsd } from "@/lib/launchpass";
import ReportShell from "../../components/ReportShell";
import ScanProgress from "../../components/ScanProgress";

/**
 * Per-report title and link preview (issue #65): the domain and grade show
 * when the link is shared; the preview image is ./opengraph-image.tsx.
 * Issue #7: reports are shareable by link but must not be indexed.
 */
export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const robots = { index: false, follow: false };
  const result = await getScan(id).catch(() => null);
  if (!result) return { title: "Report not found · PreLaunch Check", robots };
  const host = hostOf(result.url);
  const base = process.env.NEXT_PUBLIC_BASE_URL;
  const metadataBase = base ? new URL(base) : undefined;
  if (result.status !== "done") {
    return { title: `Scanning ${host} · PreLaunch Check`, robots, ...(metadataBase ? { metadataBase } : {}) };
  }
  const title = `${host}: grade ${result.grade}${result.partial ? " (partial)" : ""}, ${result.score}/100 · PreLaunch Check`;
  const description = previewLine(result);
  return {
    title,
    description,
    robots,
    ...(metadataBase ? { metadataBase } : {}),
    openGraph: { title, description, type: "article", url: `/r/${id}`, siteName: "PreLaunch Check" },
    twitter: { card: "summary_large_image", title, description },
  };
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** "2 blockers, 5 warnings and 3 info items from a pre-launch audit." */
function previewLine(result: { findings: Array<{ severity: string }> }): string {
  const n = (s: string) => result.findings.filter((f) => f.severity === s).length;
  const parts = [
    [n("blocker"), "blocker"],
    [n("warning"), "warning"],
    [n("info"), "info item"],
  ]
    .filter(([c]) => (c as number) > 0)
    .map(([c, w]) => `${c} ${w}${c === 1 ? "" : "s"}`);
  if (!parts.length) return "No issues found in a pre-launch audit of security, SEO, performance and launch-day traffic.";
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}` : parts[0];
  return `${list} from a pre-launch audit of security, SEO, performance and launch-day traffic.`;
}

/** Report page: /r/{id}. Public, no login required to view (per spec §5). */
export default async function ReportPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const result = await getScan(id);
  if (!result) notFound();

  if (result.status !== "done") {
    return <ScanProgress id={id} url={result.url} />;
  }

  const baseUrl = process.env.NEXT_PUBLIC_BASE_URL ?? "";
  return (
    <ReportShell
      html={renderReportBody(result, { baseUrl, monitorSlot: true, downloads: true })}
      url={result.url}
      launchPassPriceUsd={launchPassPriceUsd()}
    />
  );
}

export const dynamic = "force-dynamic";
