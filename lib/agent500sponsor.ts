/**
 * The Agent 500 sponsor slot: one sponsor a month, shown on the Agent 500
 * page and every score page, and named in that month's issue. Booked
 * through a Passionfroot page set in AGENT500_SPONSOR_URL.
 *
 * With no active sponsor the slot becomes a "Sponsor The Agent 500" link to
 * that page; with neither, nothing shows. Sponsor links carry
 * rel="sponsored", as search engines ask for paid links.
 */

export interface Agent500Sponsor {
  name: string;
  /** Sponsor's landing page, https only. */
  url: string;
  /** One short line, under about 80 characters. */
  tagline: string;
  /** First and last day shown, YYYY-MM-DD, inclusive (UTC). */
  from: string;
  until: string;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function isValidSponsor(s: Agent500Sponsor): boolean {
  if (!s.name?.trim() || !s.tagline?.trim() || s.tagline.length > 120) return false;
  if (!DAY.test(s.from) || !DAY.test(s.until) || s.from > s.until) return false;
  try {
    return new URL(s.url).protocol === "https:";
  } catch {
    return false;
  }
}

/** The sponsor showing on `day` (YYYY-MM-DD), if any; the earliest-starting one wins an overlap. */
export function activeSponsor(sponsors: Agent500Sponsor[], day: string): Agent500Sponsor | null {
  return sponsors
    .filter((s) => isValidSponsor(s) && s.from <= day && day <= s.until)
    .sort((a, b) => a.from.localeCompare(b.from))[0] ?? null;
}

/** The booking page (Passionfroot), https only; null when unset or not a URL. */
export function sponsorBookingUrl(env: Record<string, string | undefined> = process.env): string | null {
  const raw = env.AGENT500_SPONSOR_URL?.trim();
  if (!raw) return null;
  try {
    return new URL(raw).protocol === "https:" ? raw : null;
  } catch {
    return null;
  }
}

export type SlotView =
  | { kind: "sponsor"; name: string; url: string; tagline: string; bookingUrl: string | null }
  | { kind: "open"; bookingUrl: string }
  | { kind: "none" };

export function sponsorSlot(sponsors: Agent500Sponsor[], day: string, env: Record<string, string | undefined> = process.env): SlotView {
  const booking = sponsorBookingUrl(env);
  const s = activeSponsor(sponsors, day);
  if (s) return { kind: "sponsor", name: s.name, url: s.url, tagline: s.tagline, bookingUrl: booking };
  return booking ? { kind: "open", bookingUrl: booking } : { kind: "none" };
}
