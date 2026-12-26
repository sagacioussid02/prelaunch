"use client";

import { useState } from "react";

interface Claimed {
  email: string;
  active: boolean;
  plan: { name: string; maxMonitors: number };
}

export default function AppsumoClaim({ token }: { token: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [claimed, setClaimed] = useState<Claimed | null>(null);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const email = new FormData(e.currentTarget).get("email");
    setBusy(true);
    setError("");
    const res = await fetch("/api/appsumo/claim", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token, email }),
    }).catch(() => null);
    setBusy(false);
    if (!res) return setError("Could not reach the server.");
    if (!res.ok) return setError(await res.text());
    setClaimed((await res.json()) as Claimed);
  }

  if (claimed) {
    return (
      <div className="panel">
        <p>
          <strong>{claimed.plan.name}</strong> is linked to {claimed.email}: up to {claimed.plan.maxMonitors} monitors
          with hourly checks and full scans, for life.
        </p>
        {!claimed.active && (
          <p className="muted">AppSumo hasn&rsquo;t confirmed the activation yet. It usually does within a few minutes.</p>
        )}
        <p>
          <a href="/">Scan a site and set up your first monitor</a> with that email.
        </p>
      </div>
    );
  }

  return (
    <form className="panel" onSubmit={onSubmit}>
      <label htmlFor="appsumo-email">The email you&rsquo;ll use with Prelaunch</label>
      <input id="appsumo-email" name="email" type="email" required autoComplete="email" placeholder="you@company.com" />
      <button className="btn" type="submit" disabled={busy}>{busy ? "Linking…" : "Activate my lifetime plan"}</button>
      {error && <p className="err">{error}</p>}
    </form>
  );
}
