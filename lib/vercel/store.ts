/**
 * Storage for the Vercel integration: one key/value table, three kinds of
 * record.
 *
 * - install:{configurationId}: one installation of the integration. Holds
 *   the access token sealed with lib/secretbox.ts (never plaintext), the
 *   team id and the install-time settings.
 * - check:{deploymentId}: the Prelaunch check registered on one
 *   deployment, so a retried webhook neither registers a second check nor
 *   starts a second scan.
 * - baseline:{configurationId}:{projectId}: the blockers on the project's
 *   last production run that was let through. A later run fails only on
 *   blockers that aren't in it.
 *
 * Dual backend like the rest of the app: the `vercel_records` table in
 * lib/db.ts when DATABASE_URL is set, JSON files under PRELAUNCH_DATA_DIR/vercel
 * otherwise.
 */

import { promises as fs } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { dbConfigured, dbQuery } from "../db.ts";
import { open, seal } from "../secretbox.ts";

export interface InstallSettings {
  /**
   * Register the production check as blocking, so a failed check holds the
   * deployment back from the production domains. Off by default: the
   * person turns it on in the setup page.
   */
  blockProduction: boolean;
  /**
   * Let Prelaunch create its own Protection Bypass for Automation on a
   * project whose deployments are protected. On by default (disclosed on
   * the setup page): without it most preview checks can't run.
   */
  allowBypass: boolean;
}

export const DEFAULT_SETTINGS: InstallSettings = { blockProduction: false, allowBypass: true };

export interface StoredInstall {
  configurationId: string;
  teamId: string | null;
  userId: string | null;
  /** lib/secretbox.ts sealed access token. */
  tokenSealed: string;
  settings: InstallSettings;
  /** Sealed bypass secrets, by project id. */
  bypassSealed?: Record<string, string>;
  createdAt: string;
  updatedAt: string;
}

export interface CheckRecord {
  deploymentId: string;
  configurationId: string;
  projectId: string;
  checkId: string;
  target: "production" | "preview";
  url: string;
  blocking: boolean;
  state: "registered" | "running" | "completed";
  scanId?: string;
  conclusion?: string;
  /** Short reason shown on the report page and kept for support. */
  summary?: string;
  createdAt: string;
  updatedAt: string;
}

export interface Baseline {
  configurationId: string;
  projectId: string;
  deploymentId: string;
  scanId: string;
  /** checkId|title of every blocker on that run. */
  blockerKeys: string[];
  at: string;
}

const SAFE = /^[A-Za-z0-9_-]{1,100}$/;

/** Same directory as lib/store.ts's DATA_ROOT, read per call so tests can point it elsewhere. */
function dataRoot(): string {
  return process.env.PRELAUNCH_DATA_DIR ?? join(process.cwd(), ".data");
}

function assertSafe(...parts: string[]): void {
  for (const p of parts) if (!SAFE.test(p)) throw new Error("bad vercel record id");
}

function fileFor(key: string): string {
  return join(dataRoot(), "vercel", `${key.replace(/:/g, "__")}.json`);
}

async function getRecord<T>(key: string): Promise<T | null> {
  if (dbConfigured()) {
    const rows = await dbQuery<{ data: T }>(`SELECT data FROM vercel_records WHERE key = $1`, [key]);
    return rows[0]?.data ?? null;
  }
  try {
    return JSON.parse(await fs.readFile(fileFor(key), "utf8")) as T;
  } catch {
    return null;
  }
}

async function putRecord(key: string, data: unknown): Promise<void> {
  if (dbConfigured()) {
    await dbQuery(
      `INSERT INTO vercel_records (key, data, updated_at) VALUES ($1, $2::jsonb, now())
       ON CONFLICT (key) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`,
      [key, JSON.stringify(data)],
    );
    return;
  }
  const file = fileFor(key);
  await fs.mkdir(join(dataRoot(), "vercel"), { recursive: true });
  const tmp = `${file}.${randomUUID()}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(data));
  await fs.rename(tmp, file);
}

/** Inserts only when the key is new. True when this call created it. */
async function insertRecord(key: string, data: unknown): Promise<boolean> {
  if (dbConfigured()) {
    const rows = await dbQuery<{ key: string }>(
      `INSERT INTO vercel_records (key, data) VALUES ($1, $2::jsonb)
       ON CONFLICT (key) DO NOTHING RETURNING key`,
      [key, JSON.stringify(data)],
    );
    return rows.length === 1;
  }
  const file = fileFor(key);
  await fs.mkdir(join(dataRoot(), "vercel"), { recursive: true });
  try {
    await fs.writeFile(file, JSON.stringify(data), { flag: "wx" });
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw err;
  }
}

async function deleteRecord(key: string): Promise<void> {
  if (dbConfigured()) {
    await dbQuery(`DELETE FROM vercel_records WHERE key = $1`, [key]);
    return;
  }
  await fs.rm(fileFor(key), { force: true });
}

async function deletePrefix(prefix: string): Promise<void> {
  if (dbConfigured()) {
    await dbQuery(`DELETE FROM vercel_records WHERE key LIKE $1`, [`${prefix.replace(/[%_\\]/g, "\\$&")}%`]);
    return;
  }
  const dir = join(dataRoot(), "vercel");
  let entries: string[] = [];
  try {
    entries = await fs.readdir(dir);
  } catch {
    return;
  }
  const filePrefix = prefix.replace(/:/g, "__");
  await Promise.all(
    entries
      .filter((e) => e.startsWith(filePrefix) && e.endsWith(".json"))
      .map((e) => fs.rm(join(dir, e), { force: true })),
  );
}

/* ---------------- installations ---------------- */

export async function saveInstall(opts: {
  configurationId: string;
  teamId: string | null;
  userId: string | null;
  accessToken: string;
  settings?: InstallSettings;
}): Promise<StoredInstall> {
  assertSafe(opts.configurationId);
  const prev = await getRecord<StoredInstall>(`install:${opts.configurationId}`);
  const now = new Date().toISOString();
  const rec: StoredInstall = {
    configurationId: opts.configurationId,
    teamId: opts.teamId,
    userId: opts.userId,
    tokenSealed: seal(opts.accessToken),
    settings: opts.settings ?? prev?.settings ?? { ...DEFAULT_SETTINGS },
    // A new token is a new grant: bypass secrets are looked up again.
    bypassSealed: {},
    createdAt: prev?.createdAt ?? now,
    updatedAt: now,
  };
  await putRecord(`install:${opts.configurationId}`, rec);
  // Deployment webhooks name the team (or user), not the installation:
  // index the installation by its owner so events can find it.
  const owner = opts.teamId ?? opts.userId;
  if (owner && SAFE.test(owner)) await putRecord(`owner:${owner}`, { configurationId: opts.configurationId });
  return rec;
}

/** The installation that owns events for a team (or personal account) id. */
export async function findInstallByOwner(ownerId: string): Promise<StoredInstall | null> {
  if (!SAFE.test(ownerId)) return null;
  const idx = await getRecord<{ configurationId: string }>(`owner:${ownerId}`);
  return idx ? getInstall(idx.configurationId) : null;
}

export async function getInstall(configurationId: string): Promise<StoredInstall | null> {
  if (!SAFE.test(configurationId)) return null;
  const rec = await getRecord<StoredInstall>(`install:${configurationId}`);
  if (!rec) return null;
  return { ...rec, settings: { ...DEFAULT_SETTINGS, ...rec.settings } };
}

export async function updateInstallSettings(
  configurationId: string,
  settings: InstallSettings,
): Promise<boolean> {
  const rec = await getInstall(configurationId);
  if (!rec) return false;
  rec.settings = { blockProduction: !!settings.blockProduction, allowBypass: !!settings.allowBypass };
  rec.updatedAt = new Date().toISOString();
  await putRecord(`install:${configurationId}`, rec);
  return true;
}

/** The installation's access token, or null when it can't be opened (key missing or rotated). */
export function installToken(rec: StoredInstall): string | null {
  try {
    return open(rec.tokenSealed);
  } catch {
    return null;
  }
}

export function installBypass(rec: StoredInstall, projectId: string): string | null {
  const sealed = rec.bypassSealed?.[projectId];
  if (!sealed) return null;
  try {
    return open(sealed);
  } catch {
    return null;
  }
}

export async function saveInstallBypass(configurationId: string, projectId: string, secret: string): Promise<void> {
  assertSafe(projectId);
  const rec = await getInstall(configurationId);
  if (!rec) return;
  rec.bypassSealed = { ...(rec.bypassSealed ?? {}), [projectId]: seal(secret) };
  rec.updatedAt = new Date().toISOString();
  await putRecord(`install:${configurationId}`, rec);
}

/** Uninstall: the token, settings and every baseline go. Check records age out with nothing to act on. */
export async function deleteInstall(configurationId: string): Promise<void> {
  if (!SAFE.test(configurationId)) return;
  const rec = await getInstall(configurationId);
  const owner = rec?.teamId ?? rec?.userId;
  if (owner && SAFE.test(owner)) {
    const idx = await getRecord<{ configurationId: string }>(`owner:${owner}`);
    if (idx?.configurationId === configurationId) await deleteRecord(`owner:${owner}`);
  }
  await deleteRecord(`install:${configurationId}`);
  await deletePrefix(`baseline:${configurationId}:`);
}

/* ---------------- deployment checks ---------------- */

/** Registers the check record once. False when this deployment already has one (a retried webhook). */
export async function claimCheck(rec: CheckRecord): Promise<boolean> {
  assertSafe(rec.deploymentId, rec.configurationId, rec.projectId);
  return insertRecord(`check:${rec.deploymentId}`, rec);
}

/** Undoes claimCheck when Vercel refused to register the check, so a retried webhook can try again. */
export async function releaseCheck(deploymentId: string): Promise<void> {
  if (!SAFE.test(deploymentId)) return;
  const rec = await getRecord<CheckRecord>(`check:${deploymentId}`);
  if (rec && !rec.checkId) await deleteRecord(`check:${deploymentId}`);
}

export async function getCheck(deploymentId: string): Promise<CheckRecord | null> {
  if (!SAFE.test(deploymentId)) return null;
  return getRecord<CheckRecord>(`check:${deploymentId}`);
}

export async function saveCheck(rec: CheckRecord): Promise<void> {
  assertSafe(rec.deploymentId);
  rec.updatedAt = new Date().toISOString();
  await putRecord(`check:${rec.deploymentId}`, rec);
}

/* ---------------- baselines ---------------- */

export async function getBaseline(configurationId: string, projectId: string): Promise<Baseline | null> {
  if (!SAFE.test(configurationId) || !SAFE.test(projectId)) return null;
  return getRecord<Baseline>(`baseline:${configurationId}:${projectId}`);
}

export async function saveBaseline(b: Baseline): Promise<void> {
  assertSafe(b.configurationId, b.projectId);
  await putRecord(`baseline:${b.configurationId}:${b.projectId}`, b);
}
