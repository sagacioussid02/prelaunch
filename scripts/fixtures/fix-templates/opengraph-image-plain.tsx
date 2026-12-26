import { ImageResponse } from "next/og";

// Added by Prelaunch so shared links show a preview card (Next.js adds the
// og:image tags for it). Replace it with your own design any time.
const title = "Acme";

export const alt = title;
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
          padding: 80,
          background: "#0b0f14",
          color: "#f8fafc",
        }}
      >
        <div style={{ fontSize: 72, fontWeight: 700, lineHeight: 1.1 }}>{title}</div>
      </div>
    ),
    size,
  );
}
