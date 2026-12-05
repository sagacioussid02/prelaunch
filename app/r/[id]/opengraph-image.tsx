import { ImageResponse } from "next/og";
import { getScanChecked as getScan } from "@/lib/scanstatus";

/** Link preview for a shared report (issue #65): the domain, grade and score. */
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";
export const alt = "PreLaunch Check report: grade and score";

const GRADE_COLORS: Record<string, string> = {
  "A+": "#22c55e",
  A: "#4ade80",
  B: "#a3e635",
  C: "#facc15",
  D: "#fb923c",
  F: "#f87171",
};

export default async function Image({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const result = await getScan(id).catch(() => null);
  const done = result?.status === "done";
  let host = "PreLaunch Check";
  try {
    if (result) host = new URL(result.url).host;
  } catch {
    host = result?.url ?? host;
  }
  const color = done ? (GRADE_COLORS[result.grade] ?? "#9ca3af") : "#64748b";
  const count = (s: string) => (done ? result.findings.filter((f) => f.severity === s).length : 0);

  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: "64px 72px",
          background: "linear-gradient(160deg, #142033, #0b0f14)",
          color: "#e8edf2",
          fontFamily: "sans-serif",
        }}
      >
        <div style={{ display: "flex", fontSize: 32, color: "#8fa1b5" }}>PreLaunch Check</div>
        <div style={{ display: "flex", alignItems: "center", gap: 56 }}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              width: 240,
              height: 240,
              borderRadius: 48,
              background: color,
              color: "#06130a",
              fontSize: done && result.grade.length > 1 ? 120 : 150,
              fontWeight: 800,
            }}
          >
            {done ? result.grade : "…"}
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 16, maxWidth: 760 }}>
            <div style={{ display: "flex", fontSize: host.length > 28 ? 48 : 64, fontWeight: 800, wordBreak: "break-all" }}>
              {host}
            </div>
            <div style={{ display: "flex", fontSize: 40, color: "#c3cfdc" }}>
              {done ? `${result.score} out of 100${result.partial ? " (partial)" : ""}` : "Scan in progress"}
            </div>
          </div>
        </div>
        <div style={{ display: "flex", gap: 40, fontSize: 30, color: "#8fa1b5" }}>
          {done
            ? [
                <span key="b" style={{ color: "#f87171" }}>{`${count("blocker")} blockers`}</span>,
                <span key="w" style={{ color: "#fbbf24" }}>{`${count("warning")} warnings`}</span>,
                <span key="i" style={{ color: "#60a5fa" }}>{`${count("info")} info`}</span>,
              ]
            : [<span key="p">Pre-launch audit</span>]}
        </div>
      </div>
    ),
    size,
  );
}
