import type { Metadata } from "next";
import { AGENT500 } from "@/data/agent500/index";
import Agent500Sponsor from "../components/Agent500Sponsor";
import { activeVerification, formatScore, GRADE_COLORS, latestMonth, latestScore, renderAgent500Badge, today } from "@/lib/agent500";

/** A sample badge drawn inline, so the landing page never depends on a real site's status. */
const SAMPLE = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
  renderAgent500Badge({ kind: "ready", label: "\u2713 Agent Ready", message: "A \u00b7 92/100", color: GRADE_COLORS.A, title: "Sample Agent Ready badge" }),
)}`;

export const revalidate = 3600;

const TITLE = "The Agent 500: Agent Ready badges for SaaS sites";
const DESCRIPTION =
  "The Agent 500 ranks 500 SaaS sites every month by how well AI agents can read and use them. Verified sites show a live Agent Ready badge.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: "/agent500" },
  openGraph: { title: TITLE, description: DESCRIPTION },
};

/**
 * Landing page for the badge: what The Agent 500 is, the verified sites,
 * and where to buy. AGENT500_CHECKOUT_URL (the Gumroad product page) turns
 * the buy button on; unset, the page says sales open soon.
 */
export default function Agent500Page() {
  const day = today();
  const month = latestMonth(AGENT500);
  const verified = AGENT500.verified
    .filter((v) => activeVerification(AGENT500, v.domain, day))
    .map((v) => ({ v, s: latestScore(AGENT500, v.domain) }))
    .filter((x) => x.s)
    .sort((a, b) => (b.s!.site.score - a.s!.site.score) || a.v.domain.localeCompare(b.v.domain));
  const checkout = process.env.AGENT500_CHECKOUT_URL?.trim();

  return (
    <main className="page">
      <h1 className="hero-title">The Agent 500</h1>
      <p className="hero-sub">
        500 SaaS sites, rescanned on the 1st of every month for how well AI agents can read and use them: robots.txt rules
        for assistants and AI search, llms.txt, Markdown, structured data, docs and MCP.
      </p>
      <Agent500Sponsor />

      <h2 className="section-title">The Agent Ready badge</h2>
      <p className="muted">
        If your site is in The Agent 500, a yearly badge shows your live grade wherever you put it, links to your score
        page, and updates itself after every monthly rescan. Sites at grade A or B show &ldquo;Agent Ready&rdquo;; below that the
        badge shows your plain score, so it never claims more than the scan found.
      </p>
      <p>
        <img src={SAMPLE} alt="Sample Agent Ready badge: grade A, 92 out of 100" height={20} />
      </p>
      <ol className="steps">
        <li>Buy the yearly badge and enter your domain at checkout.</li>
        <li>Publish the verification code you get by email at <code>/.well-known/agent-ready.txt</code> on your site.</li>
        <li>Once the file checks out, your badge and score page go live. Paste the snippet from your score page.</li>
      </ol>
      {checkout ? (
        <p><a className="btn" href={checkout} style={{ display: "inline-block", textDecoration: "none" }}>Get the badge</a></p>
      ) : (
        <p className="muted">Badge sales open soon.</p>
      )}

      <h2 className="section-title">Verified sites</h2>
      {verified.length === 0 ? (
        <p className="muted">No verified sites yet.</p>
      ) : (
        <div className="list">
          {verified.map(({ v, s }) => (
            <a key={v.domain} className="run" href={`/agent500/${v.domain}`}>
              <span className="badge" style={{ background: GRADE_COLORS[s!.site.grade] }}>{s!.site.grade} · {formatScore(s!.site.score)}</span>
              <span>{v.domain}</span>
              <span className="muted" style={{ margin: 0 }}>#{s!.site.rank}</span>
            </a>
          ))}
        </div>
      )}

      <p className="muted" style={{ marginTop: 32, fontSize: 13 }}>
        {month ? `Latest scan: ${month.month}, ${month.count} sites. ` : ""}Want to check a site that is not on the list?{" "}
        <a href="/">Run PreLaunch Check</a>.
      </p>
    </main>
  );
}
