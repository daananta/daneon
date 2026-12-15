/** Descriptive review thresholds, not forecasts or wallet signing rules. */
export const CONCENTRATION = { elevated: 40, high: 80 } as const;
export const BISON_SOL_USDC = "8FnX3xo2yYw3EUE6w3nQA4GfXGS9wpK6oj3veJpbFzLo";
export const MARKET = {
  changePct: 50,
  minimumPriorTrades: 100,
  minimumSample: 30,
  sellSharePct: 70,
  makerSharePct: 50,
  netOutflowPct: 10,
  maxPools: 12,
  maxAgeMs: 120_000,
  holderAgeMs: 86_400_000,
  usdcEstimateAgeMs: 900_000,
} as const;

export function fresh(observedAt: number, now: number, maxAge: number = MARKET.maxAgeMs) {
  return Number.isFinite(observedAt) && observedAt > 0 && observedAt <= now && now - observedAt < maxAge;
}

export function estimateFresh(
  estimate: { solAt: number; usdcAt: number; rpcAt: number; validUntil?: number } | null | undefined,
  now: number,
): boolean {
  if (!estimate) return false;
  if (estimate.validUntil !== undefined && (!Number.isFinite(estimate.validUntil) || now >= estimate.validUntil)) {
    return false;
  }
  return (
    fresh(estimate.rpcAt, now, MARKET.maxAgeMs) &&
    fresh(estimate.solAt, now, MARKET.maxAgeMs) &&
    fresh(estimate.usdcAt, now, MARKET.usdcEstimateAgeMs)
  );
}

export function isFreshNow(observedAt: number | null | undefined, maxAge: number = MARKET.maxAgeMs): boolean {
  return observedAt != null && fresh(observedAt, Date.now(), maxAge);
}

/** A partial top-holder list cannot establish the Top 10 share. */
export function topTenShare(holders: readonly { rank: number | null; address: string; percentage: number | null }[]) {
  const ranks = new Set<number>(), accounts = new Set<string>();
  let total = 0;
  for (const { rank, address, percentage } of holders) {
    if (rank === null || rank < 1 || rank > 10) continue;
    if (!Number.isInteger(rank) || !address || ranks.has(rank) || accounts.has(address) ||
        percentage === null || !Number.isFinite(percentage) || percentage < 0) return null;
    ranks.add(rank);
    accounts.add(address);
    total += percentage;
  }
  return ranks.size === 10 && total <= 100 ? total : null;
}

export function amount(value: unknown): number | null {
  if (typeof value !== "number" && !(typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value))) return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

export function time(value: unknown) {
  return typeof value === "string" && /(?:Z|[+-]\d\d:\d\d)$/.test(value) ? Date.parse(value) : NaN;
}
