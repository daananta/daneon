import { positiveAtoms } from "./swap-intent";

/** A size is always payable in whole atoms. Never round up or quote a duplicate. */
export function comparisonSizes(amountRaw: string, minimumRaw = "1"): string[] {
  if (!positiveAtoms(amountRaw) || !positiveAtoms(minimumRaw)) return [];
  const full = BigInt(amountRaw);
  const sizes = [full / BigInt(4), full / BigInt(2), full];
  return [...new Set(sizes.filter(size => size >= BigInt(minimumRaw)).map(String))];
}

/** User-entered percentage, at most two decimal places, independent of swap slippage. */
export function costLimitBps(input: string): number | null {
  const match = /^(\d{1,3})(?:[.,](\d{1,2}))?$/.exec(input.trim());
  if (!match) return null;
  const bps = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  return bps <= 10_000 ? bps : null;
}

export function withinCostLimit(spendRaw: string, returnedRaw: string, limitBps: number | null) {
  if (!positiveAtoms(spendRaw) || !positiveAtoms(returnedRaw) || limitBps === null ||
      !Number.isInteger(limitBps) || limitBps < 0 || limitBps > 10_000) return null;
  const spend = BigInt(spendRaw);
  return (spend - BigInt(returnedRaw)) * BigInt(10_000) <= spend * BigInt(limitBps);
}

/** A shared zero baseline makes the loss bars comparable across all quoted sizes.
 * Keep the eligibility decision in atoms even when the bar lengths look identical. */
export function compareCosts(
  rows: readonly { amountRaw: string; exit: { returnedRaw: string; changePct: number } | null }[],
  limitBps: number | null,
) {
  const validLimit = limitBps !== null && Number.isInteger(limitBps) && limitBps >= 0 && limitBps <= 10_000;
  const limit = validLimit ? limitBps / 100 : null;
  const costs = rows.map(({ amountRaw, exit }) => {
    if (!exit || !positiveAtoms(amountRaw) || !positiveAtoms(exit.returnedRaw) ||
        !Number.isFinite(exit.changePct)) return null;
    return {
      lossPct: Math.max(0, -exit.changePct),
      fits: withinCostLimit(amountRaw, exit.returnedRaw, limitBps),
    };
  });
  const maximum = Math.max(limit ?? 0, ...costs.map(cost => cost?.lossPct ?? 0));
  const width = (pct: number) => maximum > 0 ? 100 * pct / maximum : 0;
  return {
    within: costs.filter(cost => cost?.fits).length,
    priced: costs.filter(Boolean).length,
    marker: limit === null ? null : width(limit),
    series: costs.map(cost => cost && ({ fits: cost.fits, width: width(cost.lossPct) })),
  };
}

/** Turnover of the selected pool, never an estimate of routed fill capacity. */
export function poolTurnover(volumeUsd: number | null, reserveUsd: number | null) {
  if (volumeUsd === null || reserveUsd === null || !Number.isFinite(volumeUsd) ||
      !Number.isFinite(reserveUsd) || volumeUsd <= 0 || reserveUsd <= 0) return null;
  const ratio = volumeUsd / reserveUsd;
  return Number.isFinite(ratio) && ratio > 0 ? ratio : null;
}

export const COMPARISON_LIFETIME_MS = 30_000;

export function comparisonIsCurrent(startedAt: number, now: number) {
  return now >= startedAt && now - startedAt < COMPARISON_LIFETIME_MS;
}
