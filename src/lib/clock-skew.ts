export const MAX_CLOCK_SKEW_MS = 30_000;

export interface ParsedServerClock {
  serverNowMs: number | null;
  rawServerNowMs: number | null;
  httpDatePrecision: boolean;
  proxyAgeMs: number;
  invalidAge: boolean;
}

export type ResolvedServerTimestamp =
  | {
      ok: true;
      observedAt: number;
      serverObservedAt: number;
      ageMs: number;
      skewMs: number;
      normalized: boolean;
    }
  | {
      ok: false;
      reason: "invalid" | "future" | "stale" | "missing-anchor" | "invalid-age";
    };

export function parseHttpDateMs(res: Pick<Response, "headers">): number | null {
  const header = res.headers.get("date");
  if (!header) return null;
  const ms = Date.parse(header);
  return Number.isFinite(ms) && ms > 0 ? ms : null;
}

export function parseHttpAgeMs(res: Pick<Response, "headers">): number {
  const raw = res.headers.get("age");
  if (raw === null || raw.trim() === "") return 0;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return NaN;
  const sec = Number(trimmed);
  return Number.isSafeInteger(sec) && sec >= 0 ? sec * 1000 : NaN;
}

/** Parse server time anchor (X-Server-Time-Ms / body serverNowMs / HTTP Date) and apply proxy Age once. */
export function parseServerClock(
  res: Pick<Response, "headers">,
  bodyServerNowMs?: number | null,
): ParsedServerClock {
  const proxyAgeMs = parseHttpAgeMs(res);
  const invalidAge = Number.isNaN(proxyAgeMs);
  const headerHiRes = res.headers.get("x-server-time-ms");
  const parsedHeaderHiRes =
    headerHiRes && /^\d+$/.test(headerHiRes.trim()) ? Number(headerHiRes.trim()) : NaN;
  const hiResMs =
    Number.isFinite(parsedHeaderHiRes) && parsedHeaderHiRes > 0
      ? parsedHeaderHiRes
      : typeof bodyServerNowMs === "number" && Number.isFinite(bodyServerNowMs) && bodyServerNowMs > 0
        ? bodyServerNowMs
        : null;
  if (hiResMs !== null) {
    return {
      serverNowMs: invalidAge ? null : hiResMs + proxyAgeMs,
      rawServerNowMs: hiResMs,
      httpDatePrecision: false,
      proxyAgeMs,
      invalidAge,
    };
  }
  const dateMs = parseHttpDateMs(res);
  return {
    serverNowMs: dateMs !== null && !invalidAge ? dateMs + proxyAgeMs : null,
    rawServerNowMs: dateMs,
    httpDatePrecision: true,
    proxyAgeMs,
    invalidAge,
  };
}

/** Validate a server observation on the server clock BEFORE translating into client time. */
export function resolveServerTimestamp(
  serverObservedAt: number,
  clock: ParsedServerClock,
  clientReceivedAt = Date.now(),
  options?: { allowFastClient?: boolean; maxAgeMs?: number; requireAnchor?: boolean },
): ResolvedServerTimestamp {
  if (clock.invalidAge) return { ok: false, reason: "invalid-age" };
  if (!Number.isFinite(serverObservedAt) || serverObservedAt <= 0) return { ok: false, reason: "invalid" };
  if (clock.serverNowMs == null || !Number.isFinite(clock.serverNowMs) || clock.serverNowMs <= 0) {
    if (options?.requireAnchor) return { ok: false, reason: "missing-anchor" };
    return {
      ok: true,
      observedAt: serverObservedAt,
      serverObservedAt,
      ageMs: Math.max(0, clientReceivedAt - serverObservedAt),
      skewMs: 0,
      normalized: false,
    };
  }
  const resolutionSlack = clock.httpDatePrecision ? 999 : 0;
  // Server-origin future check uses the raw origin timestamp (before adding proxy Age) when available.
  const originServerNowMs = clock.rawServerNowMs ?? clock.serverNowMs;
  if (serverObservedAt > originServerNowMs + resolutionSlack) {
    return { ok: false, reason: "future" };
  }
  const ageMs = Math.max(0, clock.serverNowMs - serverObservedAt);
  if (options?.maxAgeMs !== undefined && ageMs > options.maxAgeMs) {
    return { ok: false, reason: "stale" };
  }
  const skewMs = clock.serverNowMs - clientReceivedAt;
  const allowFast = options?.allowFastClient !== false;
  if (Math.abs(skewMs) <= MAX_CLOCK_SKEW_MS) {
    if (skewMs > 0 || (allowFast && skewMs < -(1_000 + resolutionSlack)) || clock.proxyAgeMs > 0) {
      return {
        ok: true,
        observedAt: clientReceivedAt - ageMs,
        serverObservedAt,
        ageMs,
        skewMs,
        normalized: true,
      };
    }
    // Clocks aligned within 1s and no proxy Age: preserve exact observedAt without adding latency jitter.
    return {
      ok: true,
      observedAt: Math.min(serverObservedAt, clientReceivedAt),
      serverObservedAt,
      ageMs,
      skewMs,
      normalized: false,
    };
  }
  // Outside ±MAX_CLOCK_SKEW_MS: do not normalize; preserve fail-closed age/future rejection.
  return {
    ok: true,
    observedAt: serverObservedAt,
    serverObservedAt,
    ageMs,
    skewMs,
    normalized: false,
  };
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

// Runtime-only (non-persisted) verified server-clock skew registry for live plans received over HTTP/NDJSON.
const verifiedPlanSkewByBinding = new Map<string, number>();

export function registerVerifiedPlanClockSkew(binding: string | undefined, skewMs: number): void {
  if (!binding || !Number.isFinite(skewMs) || Math.abs(skewMs) > MAX_CLOCK_SKEW_MS) return;
  if (verifiedPlanSkewByBinding.size >= 64) {
    const oldest = verifiedPlanSkewByBinding.keys().next().value;
    if (oldest !== undefined) verifiedPlanSkewByBinding.delete(oldest);
  }
  verifiedPlanSkewByBinding.set(binding, skewMs);
}

export function getVerifiedPlanClockSkew(binding: string | undefined): number {
  if (!binding) return 0;
  return verifiedPlanSkewByBinding.get(binding) ?? 0;
}

export function clearVerifiedPlanClockSkewForTest(): void {
  verifiedPlanSkewByBinding.clear();
}
