import type { Metadata } from "next";
import type { ReactNode } from "react";
import { siteUrl } from "@/lib/siteurl";
import "./globals.css";
import SiteAnalytics from "./components/SiteAnalytics";

const TITLE = "PreLaunch Check — one-click pre-launch audit";
const DESCRIPTION =
  "Paste a URL, get an automated pre-launch audit: leaked secrets, missing auth, insecure headers, SEO gaps. Free scans, shareable reports.";

// Issue #68: Open Graph and Twitter tags so shared links render a preview
// card. The image comes from app/opengraph-image.tsx; the favicon from
// app/icon.svg.
export const metadata: Metadata = {
  metadataBase: new URL(siteUrl()),
  title: TITLE,
  description: DESCRIPTION,
  openGraph: {
    type: "website",
    siteName: "PreLaunch Check",
    title: TITLE,
    description: DESCRIPTION,
  },
  twitter: { card: "summary_large_image", title: TITLE, description: DESCRIPTION },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body
        style={{
          margin: 0,
          fontFamily:
            "system-ui, -apple-system, Segoe UI, Roboto, sans-serif",
          background: "#0b0f14",
          color: "#e8edf2",
        }}
      >
        {children}
        <SiteAnalytics />
      </body>
    </html>
  );
}
