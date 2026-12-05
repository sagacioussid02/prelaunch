import { APIFY_STORE_URL } from "@/lib/links";
import { initialProgress, skippedChecks } from "@/lib/scanner";
import { listNames } from "@/lib/report";
import ScanForm from "./components/ScanForm";
import LaunchPassForm from "./components/LaunchPassForm";
import { launchPassPriceUsd } from "@/lib/launchpass";

export default function Home() {
  const checks = initialProgress("passive");
  const ownerOnly = skippedChecks("passive");
  return (
    <main className="page">
      <h1 className="hero-title rise">PreLaunch Check</h1>
      <p className="hero-sub rise" style={{ ["--i" as string]: 1 }}>
        Paste a URL. We audit the live site with real HTTP checks and a real browser, then hand you a graded report.
      </p>
      <ScanForm />

      <h2 className="section-title">What we&rsquo;ll look for</h2>
      <p className="muted">
        {checks.length} checks run in parallel. You&rsquo;ll watch each one complete, then get a report that explains every finding.
        {ownerOnly.length > 0 && (
          <>
            {" "}
            {ownerOnly.length} deeper checks ({listNames(ownerOnly.map((c) => c.name))}) run only for site
            owners; your report shows how to check them yourself.
          </>
        )}
      </p>
      <div className="list">
        {checks.map((c, i) => (
          <div key={c.id} className="item rise" style={{ ["--i" as string]: i }}>
            <span className="dot">{i + 1}</span>
            <div>
              <div className="t">{c.name}</div>
              <div className="d">{c.description}</div>
            </div>
            <span className="cat">{c.category}</span>
          </div>
        ))}
      </div>

      <p className="muted" style={{ marginTop: 24 }}>
        Scanning lots of sites, or calling it from an AI agent? The same checks run on the{" "}
        <a href={APIFY_STORE_URL}>Apify Store</a>, paid per scan.
      </p>

      <LaunchPassForm priceUsd={launchPassPriceUsd()} source="landing" />

      {/* Issue #70: monitoring is live, so the homepage says what the report offers (no waitlist). */}
      <section className="panel">
        <h3>Monitor every deploy</h3>
        <p className="muted" style={{ margin: 0 }}>
          The audit above is one-off. To keep watching, turn on monitoring from your report: we re-audit the
          site after each production deploy and alert you to new blockers. Free includes 1 monitor.
        </p>
      </section>

      <footer
        className="muted"
        style={{ marginTop: 48, paddingTop: 16, borderTop: "1px solid #22303f", fontSize: 13 }}
      >
        <a href="/terms">Terms</a>
        {" · "}
        <a href="/privacy">Privacy</a>
        {" · "}
        <a href={APIFY_STORE_URL}>Apify Store</a>
        {" · "}Site owners: our scanner identifies itself as{" "}
        <code>PreLaunchCheck/0.1</code> — see Privacy for what it does and how to opt out.
      </footer>
    </main>
  );
}
