"use client";

import { useState } from "react";

/**
 * Launch Pass reservation (pricing test; lib/launchpass.ts). Says plainly
 * that payment isn't open and nothing is charged. The price comes from
 * the server page, and the API records its own current price.
 */
export default function LaunchPassForm({
  priceUsd,
  source,
  url,
}: {
  priceUsd: number;
  source: "landing" | "report";
  url?: string;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState<"created" | "already" | null>(null);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    setBusy(true);
    setError("");
    const res = await fetch("/api/launch-pass", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: fd.get("email"), source, ...(url ? { url } : {}) }),
    }).catch(() => null);
    setBusy(false);
    if (!res || !res.ok) {
      setError(res ? await res.text() : "Could not reach the server.");
      return;
    }
    const data = (await res.json()) as { already?: boolean };
    setDone(data.already ? "already" : "created");
  }

  if (done) {
    return (
      <div className="panel">
        <h3>{done === "already" ? "Already reserved" : "Launch Pass reserved"}</h3>
        <p className="muted">
          Nothing was charged. Payment isn&rsquo;t open yet, and reserving doesn&rsquo;t commit you to buy.
        </p>
      </div>
    );
  }

  return (
    <div className="panel">
      <h3>Launch Pass — ${priceUsd} one time</h3>
      <p className="muted">
        For your launch week: a full scan, the launch-day traffic forecast, and 7 days of deploy
        monitoring around launch day. Payment isn&rsquo;t open yet. Reserve with your email and
        nothing is charged.
      </p>
      {open ? (
        <form onSubmit={onSubmit}>
          <label>Email to reserve with</label>
          <input type="email" name="email" required placeholder="you@example.com" autoComplete="email" />
          <button className="btn" type="submit" disabled={busy}>
            {busy ? "Reserving…" : `Reserve at $${priceUsd}`}
          </button>
          <p className="err">{error}</p>
        </form>
      ) : (
        <button className="btn" type="button" onClick={() => setOpen(true)}>
          Reserve a Launch Pass
        </button>
      )}
    </div>
  );
}
