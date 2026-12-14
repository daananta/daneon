export const MAX_CLOCK_SKEW_MS = 30_000;

export function parseHttpDateMs(res: Pick<Response, "headers">): number | null {
  const header = res.headers.get("date");
  if (!header) return null;
  const ms = Date.parse(header);
  return Number.isFinite(ms) && ms > 0 ? ms : null;
}

/** Translate a server observation to the receiving clock without resetting its age. */
export function normalizeServerTimestamp(
  serverObservedAt: number,
  serverNowMs: number | null | undefined,
  clientReceivedAt = Date.now(),
  httpDatePrecision = false,
): number {
  if (!Number.isFinite(serverObservedAt) || serverObservedAt <= 0) return serverObservedAt;
  if (serverNowMs == null || !Number.isFinite(serverNowMs) || serverNowMs <= 0) return serverObservedAt;
  // HTTP Date truncates fractional seconds. Anything later must face the original freshness check.
  const resolutionSlack = httpDatePrecision ? 999 : 0;
  if (serverObservedAt > serverNowMs + resolutionSlack) return serverObservedAt;
  const ageMs = Math.max(0, serverNowMs - serverObservedAt);
  const skew = serverNowMs - clientReceivedAt;
  return skew > 0 && skew <= MAX_CLOCK_SKEW_MS ? clientReceivedAt - ageMs : serverObservedAt;
}

export function normalizeObservedAtDeep<T>(
  value: T,
  serverNowMs: number | null | undefined,
  clientReceivedAt = Date.now(),
  httpDatePrecision = false,
): T {
  if (serverNowMs == null || !Number.isFinite(serverNowMs) || serverNowMs <= 0) return value;

  function visit(item: unknown): unknown {
    if (!item || typeof item !== "object") return item;
    if (Array.isArray(item)) return item.map(visit);
    const proto = Object.getPrototypeOf(item);
    if (proto !== Object.prototype && proto !== null) return item;
    const copy: Record<string, unknown> = proto === null ? Object.create(null) : { ...item };
    for (const [key, val] of Object.entries(item)) {
      copy[key] = key === "observedAt" && typeof val === "number"
        ? normalizeServerTimestamp(val, serverNowMs, clientReceivedAt, httpDatePrecision)
        : visit(val);
    }
    return copy;
  }
  return visit(value) as T;
}
