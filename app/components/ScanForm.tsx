"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

export default function ScanForm() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const url = String(form.get("url") ?? "").trim();
    // Issue #61: the Vercel plan sets how the launch traffic forecast is
    // graded (a Hobby limit stops the site; Pro bills the extra traffic).
    const plan = String(form.get("plan") ?? "");
    if (!url) return;
    setBusy(true);
    setError("");
    const res = await fetch("/api/scan", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(plan ? { url, plan } : { url }),
    }).catch(() => null);
    if (!res || !res.ok) {
      setError(res ? await res.text() : "Could not reach the server.");
      setBusy(false);
      return;
    }
    const { id } = (await res.json()) as { id: string };
    router.push(`/r/${id}`);
  }

  return (
    <>
      <form id="scan-form" className="scan-form" onSubmit={onSubmit}>
        <input
          name="url"
          type="text"
          required
          placeholder="https://your-app.vercel.app"
          autoComplete="off"
          aria-label="URL of the site to audit"
        />
        <button className="btn" type="submit" disabled={busy}>
          {busy ? "Starting…" : "Audit"}
        </button>
      </form>
      <p className="muted plan-pick" style={{ fontSize: 13 }}>
        <label htmlFor="scan-plan">Hosted on Vercel? Plan:</label>{" "}
        <select id="scan-plan" name="plan" form="scan-form" defaultValue="">
          <option value="">Not sure</option>
          <option value="hobby">Hobby (free)</option>
          <option value="pro">Pro</option>
          <option value="enterprise">Enterprise</option>
        </select>{" "}
        <span>Sets how the launch traffic forecast is graded.</span>
      </p>
      <p className="err">{error}</p>
      <p className="muted" style={{ fontSize: 13 }}>
        Only scan sites you own or have permission to test.
      </p>
    </>
  );
}
