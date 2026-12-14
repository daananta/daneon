import Decimal from "decimal.js";
import type { StrategyLeg } from "./schema";

/** Preserve decimal shares across validation, AST literals and the unspent parent balance. */
export function outgoingShares(legs: StrategyLeg[]) {
  const totals = new Map<string, number>();
  const errors: string[] = [];
  for (const leg of legs) {
    if (!("funding" in leg) || leg.funding.source !== "leg") continue;
    const { legId, sharePct } = leg.funding;
    if (!(sharePct > 0 && sharePct <= 100) || new Decimal(sharePct).decimalPlaces() > 8) {
      errors.push(`Invalid sharePct for "${leg.id}" (expected 0 < percent ≤ 100, up to 8 decimals)`);
      continue;
    }
    const total = new Decimal(totals.get(legId) ?? 0).plus(sharePct);
    totals.set(legId, total.toNumber());
    if (total.gt(100)) errors.push(`Total sharePct drawn from "${legId}" is ${total.toFixed()}% (> 100%)`);
  }
  return { totals, errors };
}

export const shareFraction = (pct: number) => new Decimal(pct).div(100).toFixed();
export const retainedFraction = (pct: number) => new Decimal(100).minus(pct).div(100).toFixed();
