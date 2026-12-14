import { setBoundedMap } from "./rate-limit";
import { globalSingleton } from "./server-state";

type Backoff = { until: number; status: number };
const backoff = globalSingleton("rpcBackoff", () => new Map<string, Backoff>());

function activeStatus(key: string) {
  const entry = backoff.get(key);
  if (!entry) return;
  if (entry.until > Date.now()) return entry.status;
  backoff.delete(key);
}

// Preserve denied vs rate-limited diagnostics for mint reads during cooldown.
export function rpcBackoffStatus(url: string, method?: string): number | undefined {
  return activeStatus(url) ?? (method ? activeStatus(method + ":" + url) : undefined);
}

export function isRpcBackedOff(url: string, method?: string): boolean {
  return rpcBackoffStatus(url, method) !== undefined;
}

export function recordRpcFailure(
  url: string, method: string | undefined, statusOrCode: number, retryAfterHeader?: string | null
): void {
  const status = statusOrCode;
  if (![429, 403, 401, -32601].includes(status) || (status === -32601 && !method)) return;
  // Providers can restrict the token index while ordinary mint reads still work.
  const methodOnly = status === -32601 || method === "getTokenLargestAccounts";
  const key = methodOnly ? method + ":" + url : url;
  const now = Date.now();
  const hint = retryAfterHeader?.trim() ?? "";
  const delay = /^\d+$/.test(hint) ? Number(hint) * 1000 : Date.parse(hint) - now;
  const fallback = status === 429 ? 60_000 : 300_000;
  const until = now + (Number.isFinite(delay) && delay > 0 ? Math.max(1000, delay) : fallback);
  // A later failure must not shorten a pause already in effect for this key.
  if (until > (backoff.get(key)?.until ?? 0)) setBoundedMap(backoff, key, { until, status }, 32);
}
