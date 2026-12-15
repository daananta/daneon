import { MAX_CLOCK_SKEW_MS, parseServerClock, resolveServerTimestamp, type ParsedServerClock } from "../clock-skew";
import { DAY_SEC } from "./closed-candles";

const TIMESTAMP_KEYS = new Set(["observedAt", "solAt", "usdcAt", "rpcAt"]);

function normalizeMarketPayload<T>(raw: T, clock: ParsedServerClock, clientReceivedAt: number): T {
  const skewMs =
    clock.serverNowMs != null && !clock.invalidAge ? clock.serverNowMs - clientReceivedAt : 0;
  const applyValidUntilShift =
    clock.serverNowMs != null && !clock.invalidAge && Math.abs(skewMs) <= MAX_CLOCK_SKEW_MS &&
    (skewMs > 0 || skewMs < -1_000 || clock.proxyAgeMs > 0);

  function visit(item: unknown, parentKey?: string): unknown {
    if (!item || typeof item !== "object") return item;
    if (Array.isArray(item)) return item.map((el) => visit(el));
    const proto = Object.getPrototypeOf(item);
    if (proto !== Object.prototype && proto !== null) return item;
    const rec = item as Record<string, unknown>;

    // Validate daily history `through` against the original server UTC day BEFORE normalizing `observedAt`.
    if (
      parentKey === "history" &&
      typeof rec.observedAt === "number" &&
      typeof rec.through === "number"
    ) {
      const serverObsDay = Math.floor(rec.observedAt / (DAY_SEC * 1000)) * DAY_SEC;
      const resolved = resolveServerTimestamp(rec.observedAt, clock, clientReceivedAt, {
        allowFastClient: true,
      });
      if (!resolved.ok || rec.through !== serverObsDay) {
        return null;
      }
      const copy: Record<string, unknown> = proto === null ? Object.create(null) : { ...rec };
      for (const [k, v] of Object.entries(rec)) {
        copy[k] = k === "observedAt" ? resolved.observedAt : visit(v, k);
      }
      copy.clockSkewMs = resolved.normalized ? resolved.skewMs : 0;
      return copy;
    }

    const copy: Record<string, unknown> = proto === null ? Object.create(null) : { ...rec };
    for (const [key, val] of Object.entries(rec)) {
      if (TIMESTAMP_KEYS.has(key) && typeof val === "number") {
        const resolved = resolveServerTimestamp(val, clock, clientReceivedAt, {
          allowFastClient: true,
        });
        copy[key] = resolved.ok ? resolved.observedAt : NaN;
      } else if (key === "validUntil" && typeof val === "number" && applyValidUntilShift) {
        copy[key] = val - skewMs;
      } else {
        copy[key] = visit(val, key);
      }
    }
    return copy;
  }

  if (clock.serverNowMs == null && !clock.invalidAge) {
    // Still validate `history.through` even when response has no Date header.
    return visit(raw) as T;
  }
  return visit(raw) as T;
}

export function marketRead<T>(kind: "pool" | "history" | "routes" | "thresholds" | "kamino", params: Record<string, string>) {
  return {
    queryKey: ["market-risk", kind, params],
    queryFn: async ({ signal }: { signal: AbortSignal }) => {
      const url = "/api/terminal/market-risk?" + new URLSearchParams({ kind, ...params });
      const response = await fetch(url, { signal, cache: "no-store" });
      if (!response.ok) throw new Error("Market data unavailable");
      const clock = parseServerClock(response);
      const raw = (await response.json()) as T;
      return normalizeMarketPayload(raw, clock, Date.now());
    },
    retry: false, staleTime: kind === "history" ? 180_000 : 30_000,
    gcTime: 300_000, refetchOnWindowFocus: false,
  };
}
