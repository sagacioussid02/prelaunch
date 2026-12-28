/**
 * Extra request headers for the scanned origin only (Vercel integration).
 *
 * A deployment checked by the Vercel integration is usually behind
 * Deployment Protection. Vercel lets an integration hold its own
 * "Protection Bypass for Automation" secret, sent as the
 * `x-vercel-protection-bypass` header. That secret must reach the
 * deployment under test and nothing else: never a third-party script
 * host, an analytics endpoint, or a redirect target on another origin.
 *
 * runScan wraps the whole scan in runWithOriginHeaders(); every fetch
 * the checks make goes through fetchWithTimeout (lib/checks/types.ts),
 * which asks headersForUrl() per redirect hop, and the browser session's
 * route guard (lib/checks/browser.ts) does the same per request. Both
 * add the headers only when the request's origin equals the scan's
 * origin exactly (scheme, host and port).
 *
 * AsyncLocalStorage keeps concurrent scans in one function instance
 * apart: a scan without headers never sees another scan's secret.
 */

import { AsyncLocalStorage } from "node:async_hooks";

export interface OriginHeaders {
  /** Exact origin the headers may be sent to, e.g. "https://app-abc.vercel.app". */
  origin: string;
  headers: Record<string, string>;
}

const store = new AsyncLocalStorage<OriginHeaders | null>();

/** Runs `fn` with `headers` allowed for `origin` (or with none, when `headers` is empty). */
export function runWithOriginHeaders<T>(
  origin: string,
  headers: Record<string, string> | undefined,
  fn: () => Promise<T>,
): Promise<T> {
  if (!headers || Object.keys(headers).length === 0) return store.run(null, fn);
  return store.run({ origin: new URL(origin).origin, headers: { ...headers } }, fn);
}

/** The current scan's origin headers, captured for callbacks that run outside the async context. */
export function currentOriginHeaders(): OriginHeaders | null {
  return store.getStore() ?? null;
}

/** Pure: the headers to add for `url` under `scope` (empty unless the origin matches exactly). */
export function headersFor(url: string, scope: OriginHeaders | null): Record<string, string> {
  if (!scope) return {};
  let origin: string;
  try {
    origin = new URL(url).origin;
  } catch {
    return {};
  }
  return origin === scope.origin ? scope.headers : {};
}

/** Headers to add for `url` in the current scan. */
export function headersForUrl(url: string): Record<string, string> {
  return headersFor(url, currentOriginHeaders());
}
