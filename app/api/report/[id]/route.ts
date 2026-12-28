import { NextResponse } from "next/server";
import { getShot } from "@/lib/store";
import { getScanChecked as getScan } from "@/lib/scanstatus";
import { renderChecklist, renderReport } from "@/lib/report";
import { buildFixes, parseFixTool, type FixScope } from "@/lib/fixes/prompts";

/**
 * GET /api/report/{id}[?format=json|md|fixes] — downloadable report. HTML embeds
 * screenshots so it works offline; md is a plain checklist for a developer;
 * fixes is a fix prompt per finding ("Fix it for me", lib/fixes/prompts.ts),
 * with ?tool=cursor|claude-code|lovable|v0 and ?scope=blocker|warning|all.
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const result = await getScan(id).catch(() => null);
  if (!result || result.status !== "done") return new NextResponse("not found", { status: 404 });

  const host = new URL(result.url).hostname.replace(/[^a-z0-9.-]/gi, "_");
  const stamp = (result.finishedAt ?? result.startedAt).slice(0, 10);
  const base = `prelaunch-${host}-${stamp}`;

  const format = new URL(req.url).searchParams.get("format");
  if (format === "md") {
    const origin = process.env.NEXT_PUBLIC_BASE_URL || new URL(req.url).origin;
    return new NextResponse(renderChecklist(result, `${origin}/r/${encodeURIComponent(id)}`), {
      headers: {
        "Content-Type": "text/markdown; charset=utf-8",
        "Content-Disposition": `attachment; filename="${base}-checklist.md"`,
      },
    });
  }

  if (format === "fixes") {
    const q = new URL(req.url).searchParams;
    const scope = (["blocker", "warning", "all"] as const).find((s) => s === q.get("scope")) as FixScope | undefined;
    const fixes = buildFixes(result, { tool: parseFixTool(q.get("tool")) ?? "claude-code", scope: scope ?? "all" });
    return NextResponse.json(fixes);
  }

  if (format === "json") {
    return new NextResponse(JSON.stringify(result, null, 2), {
      headers: {
        "Content-Type": "application/json",
        "Content-Disposition": `attachment; filename="${base}.json"`,
      },
    });
  }

  const inlineShots: Record<string, string> = {};
  for (const s of result.screenshots ?? []) {
    const data = await getShot(id, s.name).catch(() => null);
    if (data) inlineShots[s.name] = `data:image/jpeg;base64,${data.toString("base64")}`;
  }
  return new NextResponse(renderReport(result, { baseUrl: "", inlineShots }), {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Disposition": `attachment; filename="${base}.html"`,
    },
  });
}
