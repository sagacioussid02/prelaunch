import { ImageResponse } from "next/og";

/** Issue #68: the preview card shown when the homepage link is shared. */
export const alt = "PreLaunch Check: one-click pre-launch audit";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default function OpengraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "center",
          padding: "80px",
          background: "linear-gradient(160deg, #142033, #0b0f14)",
          color: "#e8edf2",
          fontFamily: "sans-serif",
        }}
      >
        <div style={{ fontSize: 34, color: "#4ade80", fontWeight: 700 }}>PreLaunch Check</div>
        <div style={{ fontSize: 76, fontWeight: 800, marginTop: 20, lineHeight: 1.1 }}>
          Is your site ready to launch?
        </div>
        <div style={{ fontSize: 34, color: "#8fa1b5", marginTop: 28 }}>
          Leaked secrets, insecure headers, broken pages and launch-day traffic, graded in one scan.
        </div>
      </div>
    ),
    size,
  );
}
