// Exact V3 two-sided concentration at benchmark +-20% band:
// 2 / (2 - sqrt(0.8) - sqrt(1 / 1.2)) ~= 10.378726
export const CLMM_REF_CONC_20PCT = 2 / (2 - Math.sqrt(0.8) - Math.sqrt(1 / 1.2));
export const CLMM_APR_SMOOTH_CAP = 260;
export const CLMM_APR_ANCHOR_KNEE = 200;
export const CLMM_APR_KNEE_HEADROOM = 40;

/**
 * Exact scale-invariant Uniswap V3 / Orca Whirlpool / Raydium CLMM initial base-token
 * capital share w_base(d, u) for range [P0*(1 - lowerPct/100), P0*(1 + upperPct/100)]:
 *   w_base = (1 - 1/sqrt(1 + u)) / ((1 - 1/sqrt(1 + u)) + (1 - sqrt(1 - d)))
 * Even for symmetric +-30%, w_base = 42.94% (NOT 50%).
 */
export function computeClmmBaseWeight(
  lowerPct: number,
  upperPct: number,
): number {
  const d = Math.min(0.95, Math.max(0.005, Math.abs(lowerPct) / 100));
  const u = Math.min(5.0, Math.max(0.005, Math.abs(upperPct) / 100));
  const baseUnit = 1 - 1 / Math.sqrt(1 + u);
  const quoteUnit = 1 - Math.sqrt(1 - d);
  const total = baseUnit + quoteUnit;
  if (!Number.isFinite(total) || total <= 1e-12) return 0.5;
  return baseUnit / total;
}

export function computeClmmSmoothEffectiveApr(params: {
  spotPrice: number;
  lowerPrice: number;
  upperPrice: number;
  baseAprPct: number;
}): {
  rawConcentration: number;
  relativeMultiplier: number;
  rawEffectiveAprPct: number;
  effectiveAprPct: number;
} {
  const { spotPrice, lowerPrice: pa, upperPrice: pb, baseAprPct: baseApr } = params;
  if (![spotPrice, pa, pb].every(p => Number.isFinite(p) && p > 0) || pa >= pb ||
      !Number.isFinite(baseApr) || baseApr < 0) throw new RangeError("Invalid V3 fee inputs");

  // Model one-sided fee potential at the nearest active boundary.
  // The scenario caps concentration at 50x, in line with Strategy IR.
  const p0 = Math.min(pb, Math.max(pa, spotPrice));
  const denom = Math.max(2 - Math.sqrt(pa / p0) - Math.sqrt(p0 / pb), 0.04);
  const rawConcentration = 2 / denom;
  const relativeMultiplier = rawConcentration / CLMM_REF_CONC_20PCT;
  const rawEffectiveAprPct = baseApr * relativeMultiplier;
  // C1-smooth anchored hyperbolic saturation:
  // - Exact identity at ±20% (relMult = 1): effAprPct(±20%) === baseApr for all baseApr <= 200%
  // - Strictly monotonic in both baseApr and range width, bounded below CLMM_APR_SMOOTH_CAP (260%)
  const anchoredBase =
    baseApr <= CLMM_APR_ANCHOR_KNEE
      ? baseApr
      : CLMM_APR_ANCHOR_KNEE +
        (CLMM_APR_KNEE_HEADROOM * (baseApr - CLMM_APR_ANCHOR_KNEE)) /
          (CLMM_APR_KNEE_HEADROOM + (baseApr - CLMM_APR_ANCHOR_KNEE));
  const effectiveAprPct =
    anchoredBase > 0
      ? (CLMM_APR_SMOOTH_CAP * anchoredBase * relativeMultiplier) /
        Math.max(
          CLMM_APR_SMOOTH_CAP - anchoredBase + anchoredBase * relativeMultiplier,
          1e-6,
        )
      : 0;

  return {
    rawConcentration,
    relativeMultiplier,
    rawEffectiveAprPct,
    effectiveAprPct,
  };
}
