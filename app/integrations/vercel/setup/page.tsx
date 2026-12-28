import type { Metadata } from "next";
import { integrationConfig, verifySetupGrant } from "@/lib/vercel/config";
import { getInstall } from "@/lib/vercel/store";

export const metadata: Metadata = {
  title: "Set up Prelaunch for Vercel",
  robots: { index: false, follow: false },
};

/**
 * Setup step shown right after someone installs the integration
 * (app/api/integrations/vercel/callback). Reachable only with the signed
 * grant the callback minted; the form posts to
 * /api/integrations/vercel/setup and then returns them to Vercel.
 */
export default async function VercelSetupPage({
  searchParams,
}: {
  searchParams: Promise<{ configurationId?: string; next?: string; grant?: string }>;
}) {
  const sp = await searchParams;
  const configurationId = typeof sp.configurationId === "string" ? sp.configurationId : "";
  const next = typeof sp.next === "string" ? sp.next : "";
  const grant = typeof sp.grant === "string" ? sp.grant : "";
  const ok = verifySetupGrant(integrationConfig().clientSecret, configurationId, next, grant);
  const install = ok ? await getInstall(configurationId).catch(() => null) : null;

  if (!ok || !install) {
    return (
      <main className="page">
        <h1 className="hero-title" style={{ fontSize: 34 }}>This setup link has expired</h1>
        <p className="hero-sub" style={{ fontSize: 16 }}>
          Setup links work for 30 minutes after you install Prelaunch. Open Prelaunch from your Vercel
          integrations page to start again. Your deployments are still checked with the default
          settings in the meantime.
        </p>
      </main>
    );
  }

  return (
    <main className="page">
      <h1 className="hero-title" style={{ fontSize: 34 }}>Prelaunch is installed</h1>
      <p className="hero-sub" style={{ fontSize: 16 }}>
        Every preview and production deployment now gets a <strong>Prelaunch</strong> check in Vercel,
        with a link to its full report. A check fails when a deployment has a blocker that your last
        production release didn&rsquo;t have. The first run on each project records the issues that
        are already there, so installing never fails a deploy on old problems.
      </p>

      <form method="post" action="/api/integrations/vercel/setup">
        <input type="hidden" name="configurationId" value={configurationId} />
        <input type="hidden" name="next" value={next} />
        <input type="hidden" name="grant" value={grant} />

        <h2 className="section-title">Two choices</h2>
        <div className="list">
          <label className="item" style={{ cursor: "pointer" }}>
            <input
              type="checkbox"
              name="blockProduction"
              defaultChecked={install.settings.blockProduction}
              style={{ marginRight: 12, marginTop: 4 }}
            />
            <div>
              <div className="t">Hold production releases on new blockers</div>
              <div className="d">
                Production checks become blocking: when one fails, Vercel keeps the deployment off
                your production domains until you fix it or use Force Promote. Previews are never
                held. Off by default.
              </div>
            </div>
          </label>
          <label className="item" style={{ cursor: "pointer" }}>
            <input
              type="checkbox"
              name="allowBypass"
              defaultChecked={install.settings.allowBypass}
              style={{ marginRight: 12, marginTop: 4 }}
            />
            <div>
              <div className="t">Let Prelaunch through Deployment Protection</div>
              <div className="d">
                Most preview deployments are behind Vercel Authentication. When Prelaunch meets one,
                it adds its own Protection Bypass for Automation to that project (listed in your
                project&rsquo;s Deployment Protection settings as &ldquo;Prelaunch deployment
                checks&rdquo;) and sends it only to that project&rsquo;s deployments. Without it,
                checks on protected deployments are skipped as neutral.
              </div>
            </div>
          </label>
        </div>
        <button className="btn" type="submit" style={{ marginTop: 20 }}>
          Save and go back to Vercel
        </button>
      </form>
    </main>
  );
}
