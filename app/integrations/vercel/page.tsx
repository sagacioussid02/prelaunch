import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Prelaunch for Vercel",
  description:
    "A Prelaunch check on every Vercel preview and production deployment, with a link to the full report.",
};

/**
 * Public page for the Vercel integration, and its Configuration URL. The
 * check's details link points at the sections below (#protected, #limits,
 * #errors) when a deployment wasn't scanned, so each reason has a plain
 * explanation and a way forward.
 */
export default function VercelIntegrationPage() {
  return (
    <main className="page">
      <h1 className="hero-title" style={{ fontSize: 34 }}>Prelaunch for Vercel</h1>
      <p className="hero-sub" style={{ fontSize: 16 }}>
        Install once, and every preview and production deployment gets a Prelaunch check in the Vercel
        dashboard: exposed secrets, missing security headers, broken pages, SEO and agent readiness,
        and how the site holds up under launch traffic. Each check links to its full report.
      </p>

      <h2 className="section-title">How a check decides</h2>
      <div className="list">
        <div className="item">
          <div>
            <div className="t">Fails on new blockers only</div>
            <div className="d">
              A deployment fails its check when it has a blocker that the project&rsquo;s last
              production release didn&rsquo;t have. Known issues are still in the report, but they
              don&rsquo;t fail every deploy.
            </div>
          </div>
        </div>
        <div className="item">
          <div>
            <div className="t">The first run sets the starting point</div>
            <div className="d">
              The first production check on a project records the blockers that are already live and
              passes as neutral, so installing Prelaunch never fails a deploy on old problems.
            </div>
          </div>
        </div>
        <div className="item">
          <div>
            <div className="t">Holding production is your choice</div>
            <div className="d">
              If you turned on &ldquo;Hold production releases on new blockers&rdquo; during setup,
              a failed production check keeps the deployment off your production domains until you
              fix it or choose Force Promote in Vercel. Previews are never held.
            </div>
          </div>
        </div>
      </div>

      <h2 className="section-title" id="protected">Deployment was protected</h2>
      <p className="muted">
        The deployment was behind Vercel Deployment Protection and Prelaunch had no way in, so it
        wasn&rsquo;t scanned and the check is neutral. To fix it, allow Prelaunch&rsquo;s own bypass
        when you set up the integration (it is listed in the project&rsquo;s Deployment Protection
        settings as &ldquo;Prelaunch deployment checks&rdquo;), or reinstall the integration with
        access to that project.
      </p>

      <h2 className="section-title" id="limits">Check skipped</h2>
      <p className="muted">
        Each installation can run a limited number of checks per hour, and every scanned host has its
        own hourly cap. A skipped check doesn&rsquo;t hold the deployment; the next deploy is checked
        as usual.
      </p>

      <h2 className="section-title" id="errors">Check couldn&rsquo;t finish</h2>
      <p className="muted">
        Something on Prelaunch&rsquo;s side went wrong, or the scan ran past its time limit. The check
        is neutral so it never holds your release. Redeploy to run it again.
      </p>

      <h2 className="section-title">Changing your settings</h2>
      <p className="muted">
        Settings are chosen right after you install. To change them, remove Prelaunch from the
        project&rsquo;s integrations in Vercel and add it again; your projects keep their starting
        point only while the integration stays installed.
      </p>
    </main>
  );
}
