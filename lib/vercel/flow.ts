/**
 * What the Vercel integration does with each webhook event.
 *
 *   deployment.created  → register a "Prelaunch" check on the deployment
 *                         (blocking only for production, and only when the
 *                         installation turned that on).
 *   deployment.ready    → mark it running, scan the deployment's own URL
 *                         (full mode: installing the integration on the
 *                         project is the ownership proof), compare blockers
 *                         with the project's baseline, complete the check
 *                         with a conclusion and a link to the report.
 *   integration-configuration.removed → forget the token and baselines.
 *
 * Vercel marks a check stale after five minutes in "running", so the scan
 * gets SCAN_BUDGET_MS and every path ends in a completed check, "neutral"
 * when anything on our side goes wrong. A retried webhook is a no-op: the
 * check record is claimed once per deployment, and a run starts only from
 * the "registered" state.
 *
 * Side effects go through `deps` so the flow is testable without Next or a
 * browser (scripts/test-vercel-integration.ts).
 */

import type { ScanResult } from "../checks/types.ts";
import { createCheck, ensureIntegrationBypass, updateCheck, type CheckConclusion } from "./api.ts";
import {
  CHECK_NAME,
  PROTECTED_SUMMARY,
  blockerKeysOf,
  decide,
  looksVercelProtected,
  targetOf,
} from "./checks.ts";
import {
  claimCheck,
  deleteInstall,
  findInstallByOwner,
  getBaseline,
  getCheck,
  getInstall,
  installBypass,
  installToken,
  releaseCheck,
  saveBaseline,
  saveCheck,
  saveInstallBypass,
  type CheckRecord,
  type StoredInstall,
} from "./store.ts";

/** Under Vercel's five-minute "running" limit, with room to report back. */
export const SCAN_BUDGET_MS = 3.5 * 60_000;
export const BYPASS_HEADER = "x-vercel-protection-bypass";

export interface FlowDeps {
  /** Public origin of Prelaunch, for report links. */
  baseUrl: string;
  newScanId: () => string;
  /** Starts a scan; `done` resolves with the stored result (null when it failed). */
  startScan: (
    url: string,
    scanId: string,
    opts: { deadlineMs: number; originHeaders?: Record<string, string> },
  ) => Promise<{ done: Promise<ScanResult | null> }>;
  /** Per-installation hourly cap; false means skip the scan this time. */
  allowScan: (configurationId: string, host: string) => Promise<boolean>;
  /** One GET of the deployment, to spot Deployment Protection before scanning. */
  probe: (url: string, headers: Record<string, string>) => Promise<{ status: number; headers: Headers }>;
}

export interface WebhookEvent {
  id?: string;
  type?: string;
  payload?: {
    installationIds?: unknown;
    team?: { id?: string | null } | null;
    user?: { id?: string | null } | null;
    deployment?: { id?: string; url?: string } | null;
    project?: { id?: string } | null;
    projectId?: string;
    target?: string | null;
    configuration?: { id?: string } | null;
  };
}

export type FlowOutcome =
  | { handled: false; reason: string }
  | { handled: true; action: string; done?: Promise<void> };

async function installFor(event: WebhookEvent): Promise<StoredInstall | null> {
  const p = event.payload ?? {};
  if (Array.isArray(p.installationIds)) {
    for (const id of p.installationIds) {
      if (typeof id === "string") {
        const rec = await getInstall(id);
        if (rec) return rec;
      }
    }
  }
  const owner = p.team?.id || p.user?.id;
  return owner ? findInstallByOwner(owner) : null;
}

function deploymentUrl(raw: string): string | null {
  const withScheme = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  try {
    const u = new URL(withScheme);
    return u.protocol === "https:" ? u.origin : null;
  } catch {
    return null;
  }
}

export async function handleEvent(event: WebhookEvent, deps: FlowDeps): Promise<FlowOutcome> {
  switch (event.type) {
    case "deployment.created":
      return onCreated(event);
    case "deployment.ready":
      return onReady(event, deps);
    case "integration-configuration.removed": {
      const id = event.payload?.configuration?.id;
      if (!id) return { handled: false, reason: "no configuration id" };
      await deleteInstall(id);
      return { handled: true, action: "uninstalled" };
    }
    default:
      return { handled: false, reason: `ignored event ${event.type ?? "(none)"}` };
  }
}

async function onCreated(event: WebhookEvent): Promise<FlowOutcome> {
  const p = event.payload ?? {};
  const deploymentId = p.deployment?.id;
  const projectId = p.project?.id || p.projectId;
  const url = p.deployment?.url ? deploymentUrl(p.deployment.url) : null;
  if (!deploymentId || !projectId || !url) return { handled: false, reason: "incomplete deployment payload" };
  const install = await installFor(event);
  if (!install) return { handled: false, reason: "no installation for this event" };
  const token = installToken(install);
  if (!token) return { handled: false, reason: "installation token unavailable" };

  const target = targetOf(p.target);
  const blocking = target === "production" && install.settings.blockProduction;
  const now = new Date().toISOString();
  const rec: CheckRecord = {
    deploymentId,
    configurationId: install.configurationId,
    projectId,
    checkId: "",
    target,
    url,
    blocking,
    state: "registered",
    createdAt: now,
    updatedAt: now,
  };
  if (!(await claimCheck(rec))) return { handled: true, action: "duplicate created event" };
  let check: { id: string };
  try {
    check = await createCheck({ token, teamId: install.teamId }, deploymentId, {
      name: CHECK_NAME,
      blocking,
      rerequestable: false,
    });
  } catch (err) {
    await releaseCheck(deploymentId);
    throw err;
  }
  rec.checkId = check.id;
  await saveCheck(rec);
  return { handled: true, action: blocking ? "registered blocking check" : "registered check" };
}

async function onReady(event: WebhookEvent, deps: FlowDeps): Promise<FlowOutcome> {
  const deploymentId = event.payload?.deployment?.id;
  if (!deploymentId) return { handled: false, reason: "no deployment id" };
  const rec = await getCheck(deploymentId);
  if (!rec || !rec.checkId) return { handled: false, reason: "no Prelaunch check on this deployment" };
  if (rec.state !== "registered") return { handled: true, action: "check already started" };
  const install = await getInstall(rec.configurationId);
  const token = install ? installToken(install) : null;
  if (!install || !token) return { handled: false, reason: "installation gone" };
  const auth = { token, teamId: install.teamId };

  // Claimed before anything can fail, so a retried webhook doesn't start a second run.
  rec.state = "running";
  await saveCheck(rec);

  /**
   * Completes the check. With a scan, its details link is the report;
   * without one, the integration page section that explains why.
   */
  const finish = async (conclusion: CheckConclusion, summary: string, scanId?: string, reason?: string) => {
    rec.state = "completed";
    rec.conclusion = conclusion;
    rec.summary = summary.slice(0, 500);
    if (scanId) rec.scanId = scanId;
    await saveCheck(rec);
    const detailsUrl = scanId
      ? `${deps.baseUrl}/r/${scanId}`
      : `${deps.baseUrl}/integrations/vercel${reason ? `#${reason}` : ""}`;
    await updateCheck(auth, deploymentId, rec.checkId, {
      status: "completed",
      conclusion,
      detailsUrl,
      ...(scanId ? { externalId: scanId } : {}),
    });
  };

  const done = (async () => {
    try {
      await updateCheck(auth, deploymentId, rec.checkId, { status: "running" });
      const host = new URL(rec.url).hostname;
      if (!(await deps.allowScan(rec.configurationId, host))) {
        await finish("skipped", "Skipped: this installation reached its hourly limit of Prelaunch checks.", undefined, "limits");
        return;
      }

      // Deployment Protection: use our own bypass, created on first need.
      let bypass = installBypass(install, rec.projectId);
      let headers: Record<string, string> = bypass ? { [BYPASS_HEADER]: bypass } : {};
      let first = await deps.probe(rec.url, headers);
      if (looksVercelProtected(first.status, first.headers) && !bypass && install.settings.allowBypass) {
        bypass = await ensureIntegrationBypass(auth, rec.projectId, rec.configurationId).catch((err) => {
          console.error("vercel integration: bypass lookup failed", String((err as Error).message ?? err));
          return null;
        });
        if (bypass) {
          await saveInstallBypass(rec.configurationId, rec.projectId, bypass);
          headers = { [BYPASS_HEADER]: bypass };
          first = await deps.probe(rec.url, headers);
        }
      }
      if (looksVercelProtected(first.status, first.headers)) {
        await finish("neutral", PROTECTED_SUMMARY, undefined, "protected");
        return;
      }

      const scanId = deps.newScanId();
      const job = await deps.startScan(rec.url, scanId, {
        deadlineMs: SCAN_BUDGET_MS,
        ...(Object.keys(headers).length ? { originHeaders: headers } : {}),
      });
      const result = await job.done;
      const baseline = await getBaseline(rec.configurationId, rec.projectId);
      const decision = decide({ result, baselineKeys: baseline?.blockerKeys ?? null, target: rec.target });
      if (decision.setBaseline && result) {
        await saveBaseline({
          configurationId: rec.configurationId,
          projectId: rec.projectId,
          deploymentId,
          scanId,
          blockerKeys: blockerKeysOf(result),
          at: new Date().toISOString(),
        });
      }
      await finish(decision.conclusion, decision.summary, scanId);
    } catch (err) {
      console.error("vercel integration: check run failed", deploymentId, String((err as Error).message ?? err));
      // Never leave the check "running" until Vercel calls it stale.
      await finish("neutral", "Prelaunch hit an error running this check, so it doesn't hold the deployment.", undefined, "errors").catch(
        (e) => console.error("vercel integration: could not complete check", deploymentId, String((e as Error).message ?? e)),
      );
    }
  })();
  return { handled: true, action: "check started", done };
}
