import type { Metadata } from "next";
import AppsumoClaim from "../components/AppsumoClaim";
import { LIFETIME_TIERS } from "@/lib/plans";

export const metadata: Metadata = {
  title: "Activate your AppSumo deal — PreLaunch Check",
  description: "Link your AppSumo lifetime license to the email you use with Prelaunch.",
  robots: { index: false },
};

/**
 * Landing page for AppSumo buyers (redirected here by
 * /api/appsumo/redeem with ?claim=… or ?error=…).
 */
export default async function AppsumoPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { claim, error } = await searchParams;
  return (
    <main className="page">
      <h1 className="hero-title" style={{ fontSize: 34 }}>
        Welcome, Sumo-ling
      </h1>
      <p className="hero-sub" style={{ fontSize: 16 }}>
        Your lifetime deal unlocks Prelaunch monitoring for good: launch-readiness scans on a schedule, full scans and
        alerts when something regresses.
      </p>

      {error ? (
        <p className="err">{error}</p>
      ) : claim ? (
        <AppsumoClaim token={claim} />
      ) : (
        <p className="muted">
          Open this page from the Activate button in your AppSumo account, and you&rsquo;ll be able to link your license
          here.
        </p>
      )}

      <h2 className="section-title">What each tier includes</h2>
      <ul className="muted">
        {Object.entries(LIFETIME_TIERS).map(([tier, t]) => (
          <li key={tier}>
            Tier {tier}: up to {t.maxMonitors} monitors, hourly checks, full scans
          </li>
        ))}
      </ul>
    </main>
  );
}
