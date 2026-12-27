import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AGENT500 } from "@/data/agent500/index";
import {
  activeVerification,
  badgeSpec,
  checklist,
  formatScore,
  embedSnippets,
  GRADE_COLORS,
  history,
  isReady,
  latestScore,
  normalizeDomain,
  previewAll,
  type Agent500Data,
} from "@/lib/agent500";
import { siteUrl } from "@/lib/siteurl";
import Agent500Sponsor from "../../components/Agent500Sponsor";

/** Re-render at most hourly, so a paid year that ends drops its page within the hour. */
export const revalidate = 3600;

/** "2026-12" → "December 2026" */
function monthName(m: string): string {
  const [y, mo] = m.split("-").map(Number);
  return new Date(Date.UTC(y, mo - 1, 1)).toLocaleString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
}

/**
 * Who gets a page: in production, sites with an active paid year; in
 * previews and local dev, every scanned site (noindex, with a banner).
 */
function resolve(data: Agent500Data, raw: string) {
  const domain = normalizeDomain(decodeURIComponent(raw));
  if (!domain) return null;
  const latest = latestScore(data, domain);
  if (!latest) return null;
  const verified = activeVerification(data, domain);
  const preview = previewAll();
  if (!verified && !preview) return null;
  return { domain, latest, verified, preview };
}

export async function generateMetadata({ params }: { params: Promise<{ domain: string }> }): Promise<Metadata> {
  const r = resolve(AGENT500, (await params).domain);
  if (!r) return { title: "Not found · The Agent 500", robots: { index: false, follow: false } };
  const { domain, latest } = r;
  const title = `${domain} agent readiness: grade ${latest.site.grade}, ${formatScore(latest.site.score)}/100 · The Agent 500`;
  const description = `How ready ${domain} is for AI agents, from The Agent 500's ${monthName(latest.month)} scan: ranked #${latest.site.rank} of ${AGENT500.months.at(-1)?.count ?? 500}. Rescanned every month.`;
  return {
    title,
    description,
    alternates: { canonical: `/agent500/${domain}` },
    openGraph: { title, description },
    robots: r.verified && !r.preview ? undefined : { index: false, follow: false },
  };
}

export default async function Agent500SitePage({ params }: { params: Promise<{ domain: string }> }) {
  const r = resolve(AGENT500, (await params).domain);
  if (!r) notFound();
  const { domain, latest, verified } = r;
  const { site, month } = latest;
  const score = formatScore(site.score);
  const total = AGENT500.months.find((m) => m.month === month)?.count ?? 500;
  const past = history(AGENT500, domain);
  const prev = past.length > 1 ? past[past.length - 2] : null;
  const delta = prev ? Math.round((site.score - prev.score) * 10) / 10 : null;
  const lines = checklist(site);
  const missing = lines.filter((l) => l.earned < l.max).sort((a, b) => (b.max - b.earned) - (a.max - a.earned));
  const origin = siteUrl();
  const spec = badgeSpec(AGENT500, domain, undefined, { previewAll: true });
  const embed = embedSnippets(origin, domain, spec.title);
  const latestImported = AGENT500.months.at(-1)?.month;

  return (
    <main className="page">
      {!verified && (
        <p className="muted" style={{ textAlign: "center", border: "1px dashed var(--amber)", borderRadius: 10, padding: "8px 12px", color: "var(--amber)" }}>
          Preview only: {domain} has no paid badge, so this page does not exist in production.
        </p>
      )}
      <p className="muted" style={{ textAlign: "center", textTransform: "uppercase", letterSpacing: ".08em", fontSize: 12, margin: "0 0 8px" }}>
        <a href="/agent500">The Agent 500</a> · {monthName(month)} scan
      </p>
      <h1 className="hero-title" style={{ fontSize: 38, wordBreak: "break-all" }}>{domain}</h1>
      <p className="hero-sub" style={{ fontSize: 16 }}>
        {isReady(site) ? "Agent Ready." : "Scored in The Agent 500."}{" "}
        {verified ? `Verified site, badge active through ${verified.until}.` : "Not verified."}
      </p>

      <div style={{ display: "flex", gap: 12, justifyContent: "center", flexWrap: "wrap", margin: "8px 0 4px" }}>
        <Stat label="Score" value={`${score}/100`} />
        <Stat label="Grade" value={site.grade} color={GRADE_COLORS[site.grade]} />
        <Stat label="Rank" value={`#${site.rank} of ${total}`} />
        {delta !== null && prev && (
          <Stat label={`Since ${monthName(prev.month)}`} value={delta === 0 ? "no change" : `${delta > 0 ? "+" : ""}${delta}`} />
        )}
      </div>
      {month !== latestImported && (
        <p className="muted" style={{ textAlign: "center" }}>
          {domain} was not in the {latestImported ? monthName(latestImported) : "latest"} list, so this is its last score.
        </p>
      )}

      <h2 className="section-title">What the scan checked</h2>
      <p className="muted">
        A plain HTTP agent visits the public home page, robots.txt and a few well-known files, the way an AI assistant or
        search crawler would. Nothing behind a login is tested.
      </p>
      <div className="list">
        {lines.map((l) => {
          const full = l.earned >= l.max;
          return (
            <div key={l.label} className="item">
              <span className="dot" style={{ background: full ? "var(--green)" : l.earned > 0 ? "var(--amber)" : "var(--red)" }}>
                {full ? "✓" : l.earned > 0 ? "~" : "✗"}
              </span>
              <div>
                <div className="t">{l.label}</div>
                <div className="d">{l.hint}</div>
              </div>
              <span className="cat">{fmt(l.earned)} / {l.max}</span>
            </div>
          );
        })}
      </div>

      {missing.length > 0 && (
        <>
          <h2 className="section-title">Biggest gains left</h2>
          <ol className="steps">
            {missing.slice(0, 3).map((l) => (
              <li key={l.label}>{l.label}: up to {fmt(l.max - l.earned)} more points.</li>
            ))}
          </ol>
        </>
      )}

      {past.length > 1 && (
        <>
          <h2 className="section-title">Score by month</h2>
          <div className="list">
            {[...past].reverse().map((h) => (
              <div key={h.month} className="item" style={{ alignItems: "center" }}>
                <span className="badge" style={{ background: GRADE_COLORS[h.grade] }}>{h.grade} · {formatScore(h.score)}</span>
                <div className="t">{monthName(h.month)}</div>
                <span className="cat">#{h.rank}</span>
              </div>
            ))}
          </div>
        </>
      )}

      <div className="panel">
        <h3>{verified ? "Your badge" : "Badge preview"}</h3>
        <p className="muted" style={{ margin: "0 0 10px" }}>
          The badge reads this page&apos;s data, so it updates by itself after each monthly rescan.
          {verified ? "" : " Outside a preview it shows “not verified” until the site has a paid year."}
        </p>
        <img src={`/api/agent500/badge/${domain}.svg`} alt={spec.title} height={20} />
        <label style={{ display: "block", marginTop: 14 }}>HTML</label>
        <div className="code"><span>{embed.html}</span></div>
        <label>Markdown (README)</label>
        <div className="code"><span>{embed.markdown}</span></div>
      </div>

      <div style={{ marginTop: 32 }}>
        <Agent500Sponsor />
      </div>

      <p className="muted" style={{ marginTop: 8, fontSize: 13 }}>
        Grades: A is 85 and up, B 70 to 84, C 55 to 69, D 40 to 54, F below 40. &ldquo;Agent Ready&rdquo; means grade A or B.
        Scores come from automated public checks and can miss things on unusual setups, such as an llms.txt on a separate
        docs host the home page does not link. Want the full launch audit?{" "}
        <a href="/">Run PreLaunch Check</a>.
      </p>
    </main>
  );
}

function fmt(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(1).replace(/\.0$/, "");
}

function Stat({ label, value, color }: { label: string; value: string; color?: string }) {
  return (
    <div style={{ background: "var(--card)", border: "1px solid var(--line)", borderRadius: 14, padding: "12px 18px", minWidth: 120, textAlign: "center" }}>
      <div style={{ fontSize: 26, fontWeight: 800, color: color ?? "var(--text)" }}>{value}</div>
      <div className="muted" style={{ margin: 0, fontSize: 12 }}>{label}</div>
    </div>
  );
}
