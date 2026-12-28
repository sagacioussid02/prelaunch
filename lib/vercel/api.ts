/**
 * The few Vercel REST API calls the integration makes (docs read Dec 2026):
 *
 * - POST /v2/oauth/access_token: swap the install `code` (valid 30 minutes,
 *   usable once) for the installation's long-lived access token.
 * - POST /v1/deployments/{id}/checks: register the Prelaunch check when a
 *   deployment is created. Must be called with the integration's OAuth2
 *   token. PATCH …/checks/{checkId}: move it to running, then completed
 *   with a conclusion.
 * - GET /v9/projects/{id} and PATCH /v1/projects/{id}/protection-bypass:
 *   find or create the integration's own Protection Bypass for Automation
 *   (scope "integration-automation-bypass", keyed to our configuration
 *   id), so protected deployments can be checked.
 *
 * Every call takes the team id when the installation belongs to a team
 * (Vercel answers 403 without it). VERCEL_API_BASE_URL overrides the host
 * for tests only. Tokens are never logged; errors carry status and the
 * API's error code, not the request.
 */

const API_TIMEOUT_MS = 10_000;

export function apiBase(env: Record<string, string | undefined> = process.env): string {
  return (env.VERCEL_API_BASE_URL || "https://api.vercel.com").replace(/\/+$/, "");
}

export class VercelApiError extends Error {
  status: number;
  code: string | null;
  constructor(status: number, code: string | null, what: string) {
    super(`Vercel API ${what} failed: ${status}${code ? ` (${code})` : ""}`);
    this.status = status;
    this.code = code;
  }
}

function withTeam(path: string, teamId: string | null): string {
  if (!teamId) return path;
  return `${path}${path.includes("?") ? "&" : "?"}teamId=${encodeURIComponent(teamId)}`;
}

async function call<T>(
  what: string,
  path: string,
  init: RequestInit & { token?: string; teamId?: string | null },
): Promise<T> {
  const { token, teamId, ...rest } = init;
  const headers = new Headers(rest.headers);
  if (token) headers.set("Authorization", `Bearer ${token}`);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), API_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(apiBase() + withTeam(path, teamId ?? null), { ...rest, headers, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
  const text = await res.text().catch(() => "");
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  if (!res.ok) {
    const code =
      body && typeof body === "object" && "error" in body
        ? String((body as { error?: { code?: unknown } }).error?.code ?? "") || null
        : null;
    throw new VercelApiError(res.status, code, what);
  }
  return body as T;
}

/* ---------------- OAuth ---------------- */

export interface Installation {
  accessToken: string;
  configurationId: string;
  teamId: string | null;
  userId: string | null;
}

export async function exchangeCode(opts: {
  code: string;
  redirectUri: string;
  clientId: string;
  clientSecret: string;
}): Promise<Installation> {
  const form = new URLSearchParams({
    client_id: opts.clientId,
    client_secret: opts.clientSecret,
    code: opts.code,
    redirect_uri: opts.redirectUri,
  });
  const body = await call<{
    access_token?: string;
    installation_id?: string;
    team_id?: string | null;
    user_id?: string | null;
  }>("token exchange", "/v2/oauth/access_token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  });
  if (!body?.access_token || !body.installation_id) {
    throw new VercelApiError(502, "bad_token_response", "token exchange");
  }
  return {
    accessToken: body.access_token,
    configurationId: body.installation_id,
    teamId: body.team_id ?? null,
    userId: body.user_id ?? null,
  };
}

/* ---------------- Checks ---------------- */

export type CheckStatus = "running" | "completed";
export type CheckConclusion = "canceled" | "failed" | "neutral" | "succeeded" | "skipped";

export async function createCheck(
  auth: { token: string; teamId: string | null },
  deploymentId: string,
  check: { name: string; blocking: boolean; rerequestable?: boolean; detailsUrl?: string; externalId?: string },
): Promise<{ id: string }> {
  const body = await call<{ id?: string }>(
    "create check",
    `/v1/deployments/${encodeURIComponent(deploymentId)}/checks`,
    {
      method: "POST",
      token: auth.token,
      teamId: auth.teamId,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rerequestable: false, ...check }),
    },
  );
  if (!body?.id) throw new VercelApiError(502, "bad_check_response", "create check");
  return { id: body.id };
}

export async function updateCheck(
  auth: { token: string; teamId: string | null },
  deploymentId: string,
  checkId: string,
  patch: { status?: CheckStatus; conclusion?: CheckConclusion; detailsUrl?: string; externalId?: string },
): Promise<void> {
  await call(
    "update check",
    `/v1/deployments/${encodeURIComponent(deploymentId)}/checks/${encodeURIComponent(checkId)}`,
    {
      method: "PATCH",
      token: auth.token,
      teamId: auth.teamId,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    },
  );
}

/* ---------------- Deployment Protection ---------------- */

type BypassMap = Record<string, { scope?: string; configurationId?: string } | undefined>;

/** Pure: the bypass secret this installation already holds on a project, if any. */
export function findIntegrationBypass(map: unknown, configurationId: string): string | null {
  if (!map || typeof map !== "object") return null;
  for (const [secret, entry] of Object.entries(map as BypassMap)) {
    if (entry?.scope === "integration-automation-bypass" && entry.configurationId === configurationId) {
      return secret;
    }
  }
  return null;
}

export const BYPASS_NOTE = "Prelaunch deployment checks";

/**
 * The integration's own Protection Bypass for Automation on a project,
 * created on first use. Null when Vercel refuses (for example the
 * installation lacks project write access): the caller then reports the
 * deployment as protected instead of failing the check.
 */
export async function ensureIntegrationBypass(
  auth: { token: string; teamId: string | null },
  projectId: string,
  configurationId: string,
): Promise<string | null> {
  const project = await call<{ protectionBypass?: unknown }>(
    "read project",
    `/v9/projects/${encodeURIComponent(projectId)}`,
    { method: "GET", token: auth.token, teamId: auth.teamId },
  );
  const existing = findIntegrationBypass(project?.protectionBypass, configurationId);
  if (existing) return existing;
  try {
    const res = await call<{ protectionBypass?: unknown }>(
      "create protection bypass",
      `/v1/projects/${encodeURIComponent(projectId)}/protection-bypass`,
      {
        method: "PATCH",
        token: auth.token,
        teamId: auth.teamId,
        headers: { "Content-Type": "application/json" },
        // No `secret`: Vercel's docs say not to send one with OAuth2 tokens.
        body: JSON.stringify({ generate: { note: BYPASS_NOTE } }),
      },
    );
    return findIntegrationBypass(res?.protectionBypass, configurationId);
  } catch (err) {
    if (err instanceof VercelApiError && (err.status === 403 || err.status === 400)) return null;
    throw err;
  }
}
