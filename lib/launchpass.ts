/**
 * Launch Pass reservations: the pricing test in the 30-day launch plan.
 *
 * A Launch Pass is a one-time bundle (full scan, launch-day forecast and
 * 7 days of deploy monitoring around launch day). Payment is NOT open:
 * the button only records an email and the price that was on screen, so
 * reservations per 100 scans can be compared between two prices. Nothing
 * is charged and no email is sent.
 *
 * The price shown is PRELAUNCH_LAUNCH_PASS_PRICE_USD (whole dollars,
 * 1–999, default 19). Change it in Vercel and redeploy to switch the
 * test's second half to $39. The server always records its own current
 * price, never one sent by the browser.
 *
 * Storage follows lib/waitlist.ts: Postgres (`launch_pass_reservations`,
 * lib/db.ts) when DATABASE_URL is set, else a JSON file under
 * PRELAUNCH_DATA_DIR. One row per (email, price): the same person
 * reserving again at the same price is a duplicate, at a new price it
 * counts again.
 */

import { promises as fs } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { dbConfigured, dbQuery } from "./db.ts";

export const DEFAULT_LAUNCH_PASS_PRICE_USD = 19;

export type LaunchPassSource = "landing" | "report";

export interface LaunchPassReservation {
  email: string;
  priceUsd: number;
  source: LaunchPassSource;
  /** The scanned URL, when the reservation came from a report page. */
  url?: string;
  createdAt: string;
}

const DATA_DIR = process.env.PRELAUNCH_DATA_DIR ?? join(process.cwd(), ".data");
const FILE = "launch-pass.json";

/** Current Launch Pass price in whole US dollars (read per call). */
export function launchPassPriceUsd(): number {
  const raw = process.env.PRELAUNCH_LAUNCH_PASS_PRICE_USD;
  if (raw === undefined || raw.trim() === "") return DEFAULT_LAUNCH_PASS_PRICE_USD;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 999) return DEFAULT_LAUNCH_PASS_PRICE_USD;
  return n;
}

function filePath(): string {
  return join(DATA_DIR, FILE);
}

async function listJson(): Promise<LaunchPassReservation[]> {
  try {
    const parsed: unknown = JSON.parse(await fs.readFile(filePath(), "utf8"));
    return Array.isArray(parsed) ? (parsed as LaunchPassReservation[]) : [];
  } catch {
    return [];
  }
}

export async function listLaunchPassReservations(): Promise<LaunchPassReservation[]> {
  if (dbConfigured()) {
    const rows = await dbQuery<{
      email: string;
      price_usd: number;
      source: LaunchPassSource;
      url: string | null;
      created_at: Date;
    }>(
      `SELECT email, price_usd, source, url, created_at
       FROM launch_pass_reservations ORDER BY created_at`,
    );
    return rows.map((r) => ({
      email: r.email,
      priceUsd: Number(r.price_usd),
      source: r.source,
      ...(r.url ? { url: r.url } : {}),
      createdAt: new Date(r.created_at).toISOString(),
    }));
  }
  return listJson();
}

/**
 * Record a reservation. Callers pass an address already through
 * normalizeEmail (lib/waitlist.ts). Idempotent per (email, price).
 */
export async function saveLaunchPassReservation(input: {
  email: string;
  priceUsd: number;
  source: LaunchPassSource;
  url?: string;
}): Promise<{ created: boolean }> {
  if (dbConfigured()) {
    const rows = await dbQuery<{ email: string }>(
      `INSERT INTO launch_pass_reservations (email, price_usd, source, url)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (email, price_usd) DO NOTHING
       RETURNING email`,
      [input.email, input.priceUsd, input.source, input.url ?? null],
    );
    return { created: rows.length > 0 };
  }

  await fs.mkdir(DATA_DIR, { recursive: true });
  const entries = await listJson();
  if (entries.some((e) => e.email === input.email && e.priceUsd === input.priceUsd)) {
    return { created: false };
  }
  entries.push({
    email: input.email,
    priceUsd: input.priceUsd,
    source: input.source,
    ...(input.url ? { url: input.url } : {}),
    createdAt: new Date().toISOString(),
  });
  const file = filePath();
  const tmp = `${file}.${randomUUID()}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(entries, null, 2));
  await fs.rename(tmp, file);
  return { created: true };
}
