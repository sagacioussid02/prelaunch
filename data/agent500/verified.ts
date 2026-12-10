/**
 * Sites with a paid Agent Ready badge. Edited by hand (or with
 * `node scripts/agent500-verify.ts add <domain>`), one PR per change.
 *
 * This repo is public: domains and dates only. Never put a buyer's email,
 * Gumroad sale id or license key here.
 *
 * `until` is the last day of the paid year. The badge turns grey ("not
 * verified") the day after, with no deploy needed; a renewal moves `until`
 * on a year.
 */
import type { VerifiedSite } from "../../lib/agent500.ts";

export const VERIFIED: VerifiedSite[] = [
  // { domain: "example.com", since: "2027-01-05", until: "2028-01-04" },
];
