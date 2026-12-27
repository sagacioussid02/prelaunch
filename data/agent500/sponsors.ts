/**
 * Sponsors of The Agent 500, one per month at most, booked through the
 * Passionfroot page (AGENT500_SPONSOR_URL). Edited by hand, one PR per
 * booking, like verified.ts.
 *
 * `from` and `until` are inclusive days (UTC). The slot shows only between
 * them, so a month ends on its own with no deploy. This repo is public:
 * put only what the sponsor approved for display here, never contract
 * terms, prices or contacts.
 */
import type { Agent500Sponsor } from "../../lib/agent500sponsor.ts";

export const SPONSORS: Agent500Sponsor[] = [
  // { name: "Example Tool", url: "https://example.com/?ref=agent500", tagline: "Ship docs agents can read.", from: "2027-02-01", until: "2027-02-28" },
];
