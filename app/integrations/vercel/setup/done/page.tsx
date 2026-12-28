import type { Metadata } from "next";
import { safeNextUrl } from "@/lib/vercel/checks";

export const metadata: Metadata = {
  title: "Prelaunch is set up",
  robots: { index: false, follow: false },
};

/**
 * Landing page after the setup form saves. The form can't redirect
 * straight to Vercel: the site's CSP has `form-action 'self'`, which
 * browsers also apply to the redirect that follows a form post. So the
 * POST lands here (same origin) and this page sends the person on.
 */
export default async function VercelSetupDonePage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}) {
  const raw = (await searchParams).next;
  const back = safeNextUrl(typeof raw === "string" ? raw : null) ?? "https://vercel.com/dashboard";
  return (
    <main className="page">
      <meta httpEquiv="refresh" content={`1;url=${back}`} />
      <h1 className="hero-title" style={{ fontSize: 34 }}>Saved</h1>
      <p className="hero-sub" style={{ fontSize: 16 }}>
        Your next deployment gets a Prelaunch check. Taking you back to Vercel…
      </p>
      <a className="btn" href={back} style={{ display: "inline-block", textDecoration: "none" }}>
        Back to Vercel
      </a>
    </main>
  );
}
