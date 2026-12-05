/**
 * Vercel Web Analytics URL redaction (launch checklist, Dec 2026).
 *
 * A report or monitor link is the only key to it (see /terms), so page
 * views must not carry the id to the analytics store. /r/{id} and
 * /m/{id} are reported as /r/[id] and /m/[id], and every query string
 * and fragment is dropped (monitor dashboard links can carry a signed
 * run grant). Pure function so scripts/test-launch-pass.ts can check it
 * without a browser.
 */

const ID_ROUTES = ["r", "m"] as const;

export function redactAnalyticsUrl(raw: string): string {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return raw.split(/[?#]/)[0] ?? raw;
  }
  const parts = u.pathname.split("/");
  // parts[0] is "" for an absolute path; parts[1] is the first segment.
  if (parts.length >= 3 && (ID_ROUTES as readonly string[]).includes(parts[1] ?? "") && parts[2]) {
    parts[2] = "[id]";
  }
  return `${u.origin}${parts.join("/")}`;
}
