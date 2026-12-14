export type QuantMathMode =
  | "clmm_lp"
  | "borrow_liquidation"
  | "dca_vs_savings"
  | "spot_lp_split"
  | "rwa_yield"
  | "stake_borrow_lp_chain";

export interface QuantMathInput {
  mode: QuantMathMode;
  // Shared
  capitalUsd?: number;
  spotPrice?: number;
  horizonDays?: number;
  usdToVnd?: number;
  // clmm_lp
  rangeMinPct?: number;
  rangeMaxPct?: number;
  lowerPrice?: number;
  upperPrice?: number;
  baseAprPct?: number;
  shocksPct?: number[];
  // borrow_liquidation & stake_borrow_lp_chain
  collateralQty?: number;
  collateralPriceUsd?: number;
  debtUsd?: number;
  ltvPct?: number;
  liquidationThreshold?: number;
  borrowAprPct?: number;
  stakeApyPct?: number;
  swapToBasePct?: number;
  yieldAprPct?: number;
  monthlyWithdrawalUsd?: number;
  // dca_vs_savings
  monthlyContributionUsd?: number;
  months?: number;
  savingsAprPct?: number;
  priceTrajectory?: number[];
  startPriceUsd?: number;
  endPriceUsd?: number;
  // spot_lp_split
  spotWeightPct?: number;
  targetPriceUsd?: number;
  stopPriceUsd?: number;
  tpPct?: number;
  slPct?: number;
  lpAprPct?: number;
  // rwa_yield
  rwaWeightPct?: number;
  goldWeightPct?: number;
  usdcWeightPct?: number;
  rwaApyPct?: number;
  goldApyPct?: number;
  usdcApyPct?: number;
  equityShockPct?: number;
  goldBetaDuringCrash?: number;
}

export interface QuantMathResult {
  mode: QuantMathMode;
  summary: string;
  metrics: Record<string, number>;
  scenarios?: Array<Record<string, number | boolean>>;
  formulasUsed: string[];
}

const r2 = (n: number): number => {
  if (!Number.isFinite(n)) return 0;
  const v = Math.round(n * 100) / 100;
  return v === 0 ? 0 : v;
};
const r4 = (n: number): number => {
  if (!Number.isFinite(n)) return 0;
  const v = Math.round(n * 10_000) / 10_000;
  return v === 0 ? 0 : v;
};
const rPrice = (n: number): number => {
  if (!Number.isFinite(n) || n === 0) return 0;
  const abs = Math.abs(n);
  if (abs < 0.01) {
    const v = Number(n.toPrecision(4));
    return Object.is(v, -0) ? 0 : v;
  }
  if (abs < 1) return r4(n);
  return r2(n);
};
const rPriceMetric = (n: number): number => {
  if (!Number.isFinite(n) || n === 0) return 0;
  const abs = Math.abs(n);
  if (abs < 0.01) {
    const v = Number(n.toPrecision(4));
    return Object.is(v, -0) ? 0 : v;
  }
  return r4(n);
};
const fmtPrice = (n: number): string => {
  const v = rPrice(n);
  if (v === 0) return "0";
  const abs = Math.abs(v);
  if (abs < 1e-9) return String(v);
  if (abs < 0.01) {
    const exp = Math.floor(Math.log10(abs));
    const decimals = Math.min(12, Math.max(4, 3 - exp));
    return v.toFixed(decimals).replace(/0+$/, "").replace(/\.$/, "");
  }
  return String(v);
};
const pos = (v: number | undefined, fallback: number): number =>
  v !== undefined && Number.isFinite(v) && v > 0 ? v : fallback;
const fin = (v: number | undefined, fallback: number): number =>
  v !== undefined && Number.isFinite(v) ? v : fallback;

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

function computeClmmLp(input: QuantMathInput): QuantMathResult {
  const capitalUsd = pos(input.capitalUsd, 10_000);
  const p0 = pos(input.spotPrice, 150);
  const minPct = Math.abs(fin(input.rangeMinPct, 20));
  const maxPct = Math.abs(fin(input.rangeMaxPct, 30));
  const pa = pos(input.lowerPrice, p0 * Math.max(1 - minPct / 100, 0.05));
  const pb = pos(input.upperPrice, p0 * Math.max(1 + maxPct / 100, 1.05));
  const lower = Math.min(pa, p0 * 0.99);
  const upper = Math.max(pb, p0 * 1.01);
  const baseAprPct = Math.max(0, fin(input.baseAprPct, 35));
  const horizonDays = pos(input.horizonDays, 30);
  const shocks =
    Array.isArray(input.shocksPct) && input.shocksPct.length > 0
      ? input.shocksPct.filter(Number.isFinite)
      : [-30, -15, 0, 20, 40];

  const sqrtP0 = Math.sqrt(p0);
  const sqrtPa = Math.sqrt(lower);
  const sqrtPb = Math.sqrt(upper);

  // Exact two-sided V3 concentration normalized to +-20% with smooth monotonic APR saturation
  const {
    rawConcentration: capitalEfficiency,
    relativeMultiplier,
    effectiveAprPct,
  } = computeClmmSmoothEffectiveApr({
    spotPrice: p0,
    lowerPrice: lower,
    upperPrice: upper,
    baseAprPct,
  });

  // Solve exact virtual liquidity L from V(p0) = capitalUsd
  const unitValueAtEntry = (sqrtP0 - sqrtPa) + p0 * (1 / sqrtP0 - 1 / sqrtPb);
  const L = capitalUsd / unitValueAtEntry;
  const x0 = L * (1 / sqrtP0 - 1 / sqrtPb);
  const y0 = L * (sqrtP0 - sqrtPa);

  const evalAtPrice = (p: number) => {
    const safeP = Math.max(p, 0);
    const hodlValueUsd = x0 * safeP + y0;
    let lpValueUsd: number;
    let inRange = false;
    if (safeP <= lower) {
      lpValueUsd = L * (1 / sqrtPa - 1 / sqrtPb) * safeP;
    } else if (safeP >= upper) {
      lpValueUsd = L * (sqrtPb - sqrtPa);
    } else {
      inRange = true;
      lpValueUsd = L * (2 * Math.sqrt(safeP) - sqrtPa - safeP / sqrtPb);
    }
    const ilPct = hodlValueUsd > 0 ? ((lpValueUsd - hodlValueUsd) / hodlValueUsd) * 100 : 0;
    return { lpValueUsd, hodlValueUsd, ilPct, inRange };
  };

  const fullRangeIlAt2xPct = ((2 * Math.sqrt(2)) / 3 - 1) * 100;
  const fullHorizonFeeUsd = capitalUsd * (effectiveAprPct / 100) * (horizonDays / 365);

  const scenarios = shocks.map((shockPct) => {
    const price = Math.max(p0 * (1 + shockPct / 100), 0);
    const { lpValueUsd, hodlValueUsd, ilPct, inRange } = evalAtPrice(price);
    const feeIncomeUsd = inRange ? fullHorizonFeeUsd : 0;
    const totalValueUsd = lpValueUsd + feeIncomeUsd;
    const netPnlUsd = totalValueUsd - capitalUsd;
    const netRoiPct = (netPnlUsd / capitalUsd) * 100;
    return {
      shockPct: r2(shockPct),
      price: rPriceMetric(price),
      inRange,
      lpValueUsd: r2(lpValueUsd),
      hodlValueUsd: r2(hodlValueUsd),
      ilPct: r2(ilPct),
      feeIncomeUsd: r2(feeIncomeUsd),
      netPnlUsd: r2(netPnlUsd),
      netRoiPct: r2(netRoiPct),
    };
  });

  const at2x = evalAtPrice(p0 * 2);

  return {
    mode: "clmm_lp",
    summary: `CLMM [${fmtPrice(lower)}..${fmtPrice(upper)}] on $${r2(capitalUsd)}: efficiency ${r2(capitalEfficiency)}x (${r2(relativeMultiplier)}x vs ±20%), smooth eff APR ${r2(effectiveAprPct)}%, est ${horizonDays}d fees $${r2(fullHorizonFeeUsd)}, IL@2x ${r2(at2x.ilPct)}% (full-range ${r2(fullRangeIlAt2xPct)}%).`,
    metrics: {
      capitalUsd: r2(capitalUsd),
      spotPrice: rPriceMetric(p0),
      lowerPrice: rPriceMetric(lower),
      upperPrice: rPriceMetric(upper),
      capitalEfficiency: r4(capitalEfficiency),
      relativeMultiplier: r4(relativeMultiplier),
      effectiveAprPct: r2(effectiveAprPct),
      projectedFeesUsd: r2(fullHorizonFeeUsd),
      ilAt2xPct: r2(at2x.ilPct),
      fullRangeIlAt2xPct: r2(fullRangeIlAt2xPct),
    },
    scenarios,
    formulasUsed: [
      "rawConc = 2 / max(2 - sqrt(p_a / p_0) - sqrt(p_0 / p_b), 0.04)",
      "relMult = rawConc / 10.3787; anchoredBase = baseApr <= 200 ? baseApr : 200 + 40 * (baseApr - 200) / (40 + (baseApr - 200)); effAprPct = (260 * anchoredBase * relMult) / ((260 - anchoredBase) + anchoredBase * relMult)",
      "V_lp(p) = L * (2*sqrt(p) - sqrt(p_a) - p/sqrt(p_b)) for p in [p_a, p_b]",
      "IL(p, p_a, p_b) = (V_lp(p) - V_hodl(p)) / V_hodl(p) * 100",
    ],
  };
}

function computeBorrowLiquidation(input: QuantMathInput): QuantMathResult {
  const collateralQty = pos(input.collateralQty, 80);
  const price = pos(input.collateralPriceUsd ?? input.spotPrice, 150);
  const debtUsd = Math.max(0, fin(input.debtUsd, 3_000));
  const rawLt = pos(input.liquidationThreshold, 0.8);
  const liqThreshold = rawLt > 1 ? rawLt / 100 : rawLt;
  const borrowAprPct = Math.max(0, fin(input.borrowAprPct, 12));
  const yieldAprPct = Math.max(0, fin(input.yieldAprPct, 0));
  const monthlyWithdrawalUsd = Math.max(0, fin(input.monthlyWithdrawalUsd, 0));
  const horizonDays = pos(input.horizonDays, 90);
  const usdToVnd = pos(input.usdToVnd, 25_400);

  const collateralUsd = collateralQty * price;
  const borrowCostUsd = debtUsd * (borrowAprPct / 100) * (horizonDays / 365);
  const horizonDebtUsd = debtUsd + borrowCostUsd;
  const ltvPct = collateralUsd > 0 ? (debtUsd / collateralUsd) * 100 : 0;
  const horizonLtvPct = collateralUsd > 0 ? (horizonDebtUsd / collateralUsd) * 100 : 0;
  const healthFactor = debtUsd > 0 ? (collateralUsd * liqThreshold) / debtUsd : 999;
  const horizonHealthFactor =
    horizonDebtUsd > 0 ? (collateralUsd * liqThreshold) / horizonDebtUsd : 999;
  const liquidationPriceUsd =
    collateralQty > 0 && liqThreshold > 0 ? debtUsd / (collateralQty * liqThreshold) : 0;
  const horizonLiquidationPriceUsd =
    collateralQty > 0 && liqThreshold > 0
      ? horizonDebtUsd / (collateralQty * liqThreshold)
      : 0;
  const safetyDropBufferPct =
    price > 0 ? ((price - liquidationPriceUsd) / price) * 100 : 0;
  const horizonSafetyDropBufferPct =
    price > 0 ? ((price - horizonLiquidationPriceUsd) / price) * 100 : 0;
  const isLiquidated = healthFactor < 1 || horizonHealthFactor < 1;
  const livingWithdrawalsUsd = monthlyWithdrawalUsd * (horizonDays / 30);
  const yieldEarnedUsd = debtUsd * (yieldAprPct / 100) * (horizonDays / 365);
  const netCarryUsd = yieldEarnedUsd - borrowCostUsd - livingWithdrawalsUsd;
  const netCarryVnd = netCarryUsd * usdToVnd;
  const bufferSummary =
    horizonSafetyDropBufferPct >= 0
      ? `-${r2(horizonSafetyDropBufferPct)}% drop buffer`
      : `LIQUIDATION WARNING (${r2(Math.abs(horizonSafetyDropBufferPct))}% underwater)`;

  return {
    mode: "borrow_liquidation",
    summary: `Collateral $${r2(collateralUsd)} vs Debt $${r2(debtUsd)} (${horizonDays}d w/ interest $${r2(horizonDebtUsd)}): Spot HF ${r2(healthFactor)}, ${horizonDays}d HF ${r2(horizonHealthFactor)}, Liq Price $${fmtPrice(horizonLiquidationPriceUsd)} (${bufferSummary}), ${horizonDays}d net carry $${r2(netCarryUsd)}.`,
    metrics: {
      collateralUsd: r2(collateralUsd),
      debtUsd: r2(debtUsd),
      horizonDebtUsd: r2(horizonDebtUsd),
      ltvPct: r2(ltvPct),
      horizonLtvPct: r2(horizonLtvPct),
      liquidationThresholdPct: r2(liqThreshold * 100),
      healthFactor: r4(healthFactor),
      horizonHealthFactor: r4(horizonHealthFactor),
      liquidationPriceUsd: rPriceMetric(liquidationPriceUsd),
      horizonLiquidationPriceUsd: rPriceMetric(horizonLiquidationPriceUsd),
      safetyDropBufferPct: r2(safetyDropBufferPct),
      horizonSafetyDropBufferPct: r2(horizonSafetyDropBufferPct),
      isLiquidated: isLiquidated ? 1 : 0,
      borrowCostUsd: r2(borrowCostUsd),
      yieldEarnedUsd: r2(yieldEarnedUsd),
      livingWithdrawalsUsd: r2(livingWithdrawalsUsd),
      netCarryUsd: r2(netCarryUsd),
      netCarryVnd: Math.round(netCarryVnd),
    },
    formulasUsed: [
      "horizonDebt = debtUsd + debtUsd * (borrowAprPct / 100) * (horizonDays / 365)",
      "horizonHealthFactor = (collateralUsd * liqThreshold) / horizonDebt",
      "horizonLiquidationPrice = horizonDebt / (collateralQty * liqThreshold)",
      "safetyDropBufferPct = (spotPrice - liquidationPrice) / spotPrice * 100",
      "horizonSafetyDropBufferPct = (spotPrice - horizonLiquidationPrice) / spotPrice * 100",
      "netCarry = yieldEarned - borrowCost - livingWithdrawals",
    ],
  };
}

function computeDcaVsSavings(input: QuantMathInput): QuantMathResult {
  const rawTrajectory = Array.isArray(input.priceTrajectory)
    ? input.priceTrajectory.filter((p) => Number.isFinite(p) && p > 0)
    : [];
  const months =
    rawTrajectory.length > 0
      ? rawTrajectory.length
      : Math.max(1, Math.min(120, Math.round(pos(input.months, 12))));
  const contribution = pos(
    input.monthlyContributionUsd,
    input.capitalUsd ? input.capitalUsd / months : 500,
  );
  const savingsAprPct = Math.max(0, fin(input.savingsAprPct, 6));
  const startPrice = pos(input.startPriceUsd ?? input.spotPrice, 150);
  const endPrice = pos(
    input.endPriceUsd,
    rawTrajectory.length > 0 ? rawTrajectory[rawTrajectory.length - 1] : startPrice * 1.25,
  );

  const prices: number[] =
    rawTrajectory.length > 0
      ? rawTrajectory
      : Array.from({ length: months }, (_, i) =>
          months === 1 ? startPrice : startPrice + ((endPrice - startPrice) * i) / (months - 1),
        );

  const finalPrice = prices[prices.length - 1];
  let totalShares = 0;
  let totalInvestedUsd = 0;
  const monthlyRate = savingsAprPct / 100 / 12;
  let savingsRecurringFinalUsd = 0;

  for (let i = 0; i < prices.length; i += 1) {
    totalShares += contribution / prices[i];
    totalInvestedUsd += contribution;
    savingsRecurringFinalUsd += contribution * Math.pow(1 + monthlyRate, prices.length - i);
  }

  const averageEntryPriceUsd = totalShares > 0 ? totalInvestedUsd / totalShares : finalPrice;
  const dcaFinalValueUsd = totalShares * finalPrice;
  const dcaNetPnlUsd = dcaFinalValueUsd - totalInvestedUsd;
  const dcaRoiPct = totalInvestedUsd > 0 ? (dcaNetPnlUsd / totalInvestedUsd) * 100 : 0;
  const savingsLumpSumFinalUsd = totalInvestedUsd * Math.pow(1 + monthlyRate, months);
  const savingsRecurringPnlUsd = savingsRecurringFinalUsd - totalInvestedUsd;
  const alphaVsSavingsUsd = dcaFinalValueUsd - savingsRecurringFinalUsd;

  return {
    mode: "dca_vs_savings",
    summary: `DCA $${r2(totalInvestedUsd)} over ${months}m: avg entry $${fmtPrice(averageEntryPriceUsd)}, final $${r2(dcaFinalValueUsd)} (${r2(dcaRoiPct)}% ROI) vs ${savingsAprPct}% savings $${r2(savingsRecurringFinalUsd)}.`,
    metrics: {
      months,
      monthlyContributionUsd: r2(contribution),
      totalInvestedUsd: r2(totalInvestedUsd),
      totalShares: r4(totalShares),
      averageEntryPriceUsd: rPriceMetric(averageEntryPriceUsd),
      breakevenPriceUsd: rPriceMetric(averageEntryPriceUsd),
      finalPriceUsd: rPriceMetric(finalPrice),
      dcaFinalValueUsd: r2(dcaFinalValueUsd),
      dcaNetPnlUsd: r2(dcaNetPnlUsd),
      dcaRoiPct: r2(dcaRoiPct),
      savingsRecurringFinalUsd: r2(savingsRecurringFinalUsd),
      savingsRecurringPnlUsd: r2(savingsRecurringPnlUsd),
      savingsLumpSumFinalUsd: r2(savingsLumpSumFinalUsd),
      alphaVsSavingsUsd: r2(alphaVsSavingsUsd),
    },
    formulasUsed: [
      "shares = sum(monthlyContribution / price_i)",
      "averageEntryPrice = totalInvested / shares",
      "savingsRecurring = sum(C * (1 + r/12)^(n - i))",
      "savingsLumpSum = totalInvested * (1 + r/12)^n",
    ],
  };
}

function computeSpotLpSplit(input: QuantMathInput): QuantMathResult {
  const totalCapitalUsd = pos(input.capitalUsd, 10_000);
  const spotWeightPct = Math.min(100, Math.max(0, fin(input.spotWeightPct, 50)));
  const lpWeightPct = 100 - spotWeightPct;
  const spotPrice = pos(input.spotPrice, 150);
  const tpPct = fin(input.tpPct, 30);
  const slPct = fin(input.slPct, -20);
  const tpPrice = pos(input.targetPriceUsd, spotPrice * (1 + tpPct / 100));
  const slPrice = pos(input.stopPriceUsd, spotPrice * Math.max(1 + slPct / 100, 0.05));
  const lpAprPct = Math.max(0, fin(input.lpAprPct, 45));
  const horizonDays = pos(input.horizonDays, 30);
  const usdToVnd = pos(input.usdToVnd, 25_400);

  const spotCapitalUsd = totalCapitalUsd * (spotWeightPct / 100);
  const lpCapitalUsd = totalCapitalUsd * (lpWeightPct / 100);
  const lpFeesUsd = lpCapitalUsd * (lpAprPct / 100) * (horizonDays / 365);

  const tpRatio = tpPrice / spotPrice;
  const slRatio = slPrice / spotPrice;

  const spotTpValueUsd = spotCapitalUsd * tpRatio;
  const spotSlValueUsd = spotCapitalUsd * slRatio;

  // Use exact piecewise CLMM V3 valuation when LP range bounds are specified; V2 sqrt(ratio) only for full-range
  const hasClmmBounds =
    input.rangeMinPct !== undefined ||
    input.rangeMaxPct !== undefined ||
    input.lowerPrice !== undefined ||
    input.upperPrice !== undefined;

  let lpTpPrincipalUsd: number;
  let lpSlPrincipalUsd: number;
  let lpTpInRange = true;
  let lpSlInRange = true;

  if (hasClmmBounds && lpCapitalUsd > 0) {
    const minPct = Math.abs(fin(input.rangeMinPct, 20));
    const maxPct = Math.abs(fin(input.rangeMaxPct, 20));
    const pa = pos(
      input.lowerPrice,
      spotPrice * Math.max(1 - minPct / 100, 0.05),
    );
    const pb = pos(
      input.upperPrice,
      spotPrice * Math.max(1 + maxPct / 100, 1.05),
    );
    const lower = Math.min(pa, spotPrice * 0.99);
    const upper = Math.max(pb, spotPrice * 1.01);
    const sqrtP0 = Math.sqrt(spotPrice);
    const sqrtPa = Math.sqrt(lower);
    const sqrtPb = Math.sqrt(upper);
    const L =
      lpCapitalUsd /
      (sqrtP0 - sqrtPa + spotPrice * (1 / sqrtP0 - 1 / sqrtPb));
    const valV3 = (p: number) =>
      p <= lower
        ? L * (1 / sqrtPa - 1 / sqrtPb) * p
        : p >= upper
          ? L * (sqrtPb - sqrtPa)
          : L * (2 * Math.sqrt(p) - sqrtPa - p / sqrtPb);
    lpTpPrincipalUsd = valV3(tpPrice);
    lpSlPrincipalUsd = valV3(slPrice);
    lpTpInRange = tpPrice > lower && tpPrice < upper;
    lpSlInRange = slPrice > lower && slPrice < upper;
  } else {
    lpTpPrincipalUsd = lpCapitalUsd * Math.sqrt(tpRatio);
    lpSlPrincipalUsd = lpCapitalUsd * Math.sqrt(slRatio);
  }

  const lpTpValueUsd = lpTpPrincipalUsd + (lpTpInRange ? lpFeesUsd : 0);
  const combinedTpValueUsd = spotTpValueUsd + lpTpValueUsd;
  const combinedTpPnlUsd = combinedTpValueUsd - totalCapitalUsd;

  const lpSlValueUsd = lpSlPrincipalUsd + (lpSlInRange ? lpFeesUsd : 0);
  const combinedSlValueUsd = spotSlValueUsd + lpSlValueUsd;
  const combinedSlPnlUsd = combinedSlValueUsd - totalCapitalUsd;

  return {
    mode: "spot_lp_split",
    summary: `Split ${spotWeightPct}% Spot / ${lpWeightPct}% LP on $${r2(totalCapitalUsd)}: TP PnL +$${r2(combinedTpPnlUsd)}, SL PnL $${r2(combinedSlPnlUsd)}, ${horizonDays}d LP fees $${r2(lpFeesUsd)}.`,
    metrics: {
      totalCapitalUsd: r2(totalCapitalUsd),
      spotCapitalUsd: r2(spotCapitalUsd),
      lpCapitalUsd: r2(lpCapitalUsd),
      lpFeesUsd: r2(lpFeesUsd),
      tpPriceUsd: rPriceMetric(tpPrice),
      slPriceUsd: rPriceMetric(slPrice),
      combinedTpValueUsd: r2(combinedTpValueUsd),
      combinedTpPnlUsd: r2(combinedTpPnlUsd),
      combinedTpPnlVnd: Math.round(combinedTpPnlUsd * usdToVnd),
      combinedSlValueUsd: r2(combinedSlValueUsd),
      combinedSlPnlUsd: r2(combinedSlPnlUsd),
      combinedSlPnlVnd: Math.round(combinedSlPnlUsd * usdToVnd),
    },
    formulasUsed: [
      "spotCapital = totalCapital * (spotWeightPct / 100)",
      "lpFees = lpCapital * (lpAprPct / 100) * (horizonDays / 365)",
      "lpValue(p) = lpCapital * sqrt(p / spotPrice) + lpFees",
      "combinedPnl = spotValue + lpValue - totalCapital",
    ],
  };
}

function computeRwaYield(input: QuantMathInput): QuantMathResult {
  const capitalUsd = pos(input.capitalUsd, 20_000);
  const rawRwa = Math.max(0, fin(input.rwaWeightPct, 50));
  const rawGold = Math.max(0, fin(input.goldWeightPct, 30));
  const rawUsdc = Math.max(0, fin(input.usdcWeightPct, 20));
  const weightSum = Math.max(rawRwa + rawGold + rawUsdc, 1e-6);
  const wRwa = rawRwa / weightSum;
  const wGold = rawGold / weightSum;
  const wUsdc = rawUsdc / weightSum;

  const rwaApyPct = Math.max(0, fin(input.rwaApyPct, 5.2));
  const goldApyPct = Math.max(0, fin(input.goldApyPct, 0));
  const usdcApyPct = Math.max(0, fin(input.usdcApyPct, 4.5));
  const equityShockPct = fin(input.equityShockPct, -30);
  // Unified conservative PAXG crash beta (+0.10 = -3.0% at -30% crash, matching quant.ts & GenUI desks)
  const goldBeta = fin(input.goldBetaDuringCrash, 0.1);

  const blendedApyPct = wRwa * rwaApyPct + wGold * goldApyPct + wUsdc * usdcApyPct;
  const annualYieldUsd = capitalUsd * (blendedApyPct / 100);
  const monthlyYieldUsd = annualYieldUsd / 12;

  const goldShockPct = equityShockPct < 0 ? equityShockPct * goldBeta : equityShockPct * 0.25;
  const stressReturnPct = wRwa * equityShockPct + wGold * goldShockPct;
  const stressPortfolioPnlUsd = capitalUsd * (stressReturnPct / 100);
  const unhedgedRwaPnlUsd = capitalUsd * (equityShockPct / 100);
  const drawdownSavedUsd = stressPortfolioPnlUsd - unhedgedRwaPnlUsd;

  return {
    mode: "rwa_yield",
    summary: `Blended RWA/Gold/USDC (${r2(wRwa * 100)}/${r2(wGold * 100)}/${r2(wUsdc * 100)}%): APY ${r2(blendedApyPct)}% ($${r2(annualYieldUsd)}/yr), saves $${r2(drawdownSavedUsd)} under ${equityShockPct}% stress.`,
    metrics: {
      capitalUsd: r2(capitalUsd),
      rwaWeightPct: r2(wRwa * 100),
      goldWeightPct: r2(wGold * 100),
      usdcWeightPct: r2(wUsdc * 100),
      blendedApyPct: r2(blendedApyPct),
      annualYieldUsd: r2(annualYieldUsd),
      monthlyYieldUsd: r2(monthlyYieldUsd),
      stressReturnPct: r2(stressReturnPct),
      stressPortfolioPnlUsd: r2(stressPortfolioPnlUsd),
      unhedgedRwaPnlUsd: r2(unhedgedRwaPnlUsd),
      drawdownSavedUsd: r2(drawdownSavedUsd),
    },
    formulasUsed: [
      "blendedApy = wRwa*rwaApy + wGold*goldApy + wUsdc*usdcApy",
      "annualYield = capital * (blendedApy / 100)",
      "stressPnl = capital * (wRwa*equityShock + wGold*goldShock) / 100",
    ],
  };
}

function computeStakeBorrowLpChain(input: QuantMathInput): QuantMathResult {
  const p0 = pos(input.spotPrice ?? input.collateralPriceUsd, 150);
  const solQty =
    input.collateralQty !== undefined &&
    Number.isFinite(input.collateralQty) &&
    input.collateralQty > 0
      ? input.collateralQty
      : input.capitalUsd !== undefined &&
          Number.isFinite(input.capitalUsd) &&
          input.capitalUsd > 0
        ? input.capitalUsd / p0
        : 100;
  const initialCollateralUsd = solQty * p0;
  const stakeApyPct = Math.max(0, fin(input.stakeApyPct, 7));
  const ltvPct = Math.min(85, Math.max(0, fin(input.ltvPct, 40)));
  const borrowAprPct = Math.max(0, fin(input.borrowAprPct, 8));
  const rawLt = pos(input.liquidationThreshold, 0.8);
  const liqThreshold = Math.min(0.88, Math.max(0.65, rawLt > 1 ? rawLt / 100 : rawLt));
  const swapToBasePct = Math.min(100, Math.max(0, fin(input.swapToBasePct, 50)));
  const lowerPct = Math.min(95, Math.max(1, Math.abs(fin(input.rangeMinPct, 15))));
  const upperPct = Math.min(200, Math.max(1, Math.abs(fin(input.rangeMaxPct, 15))));
  const baseAprPct = Math.max(0, fin(input.baseAprPct, 35));
  const horizonDays = pos(input.horizonDays, 30);
  const usdToVnd = pos(input.usdToVnd, 25_400);
  const shocks =
    Array.isArray(input.shocksPct) && input.shocksPct.length > 0
      ? input.shocksPct.filter(Number.isFinite)
      : [-30, -20, -15, -10, 0, 15, 30, 40];

  // Leg 1: Jito Liquid Staking (non-rebasing LST appreciation vs SOL)
  const jitoGrowthFactor = Math.pow(1 + stakeApyPct / 100, horizonDays / 365);

  // Leg 2: Kamino Isolated Collateral & Borrow (STRICTLY isolated from Orca LP / uncollected fees)
  const borrowUsd =
    input.debtUsd !== undefined && Number.isFinite(input.debtUsd) && input.debtUsd >= 0
      ? input.debtUsd
      : initialCollateralUsd * (ltvPct / 100);
  const effectiveLtvPct =
    initialCollateralUsd > 0 ? (borrowUsd / initialCollateralUsd) * 100 : 0;
  const borrowCostUsd = borrowUsd * (borrowAprPct / 100) * (horizonDays / 365);
  const totalDebtUsd = borrowUsd + borrowCostUsd;
  const spotLiquidationPriceUsd =
    borrowUsd > 0 && solQty > 0 ? borrowUsd / (solQty * liqThreshold) : 0;
  const liquidationPriceUsd =
    totalDebtUsd > 0 && solQty > 0
      ? totalDebtUsd / (solQty * jitoGrowthFactor * liqThreshold)
      : 0;
  const dropBufferPct =
    p0 > 0 ? ((p0 - liquidationPriceUsd) / p0) * 100 : 0;

  // Leg 3 & 4: Jupiter USDC -> SOL swap + Orca CLMM V3 pairing (100% conservation of borrowed USDC)
  const pa = pos(input.lowerPrice, p0 * Math.max(1 - lowerPct / 100, 0.05));
  const pb = pos(input.upperPrice, p0 * (1 + upperPct / 100));
  const lower = Math.min(pa, p0 * 0.99);
  const upper = Math.max(pb, p0 * 1.01);
  const sqrtP0 = Math.sqrt(p0);
  const sqrtPa = Math.sqrt(lower);
  const sqrtPb = Math.sqrt(upper);

  const wBase = computeClmmBaseWeight(lowerPct, upperPct);
  const wQuote = Math.max(1 - wBase, 1e-6);
  const swapToSolUsd = borrowUsd * (swapToBasePct / 100);
  const usdcKeptUsd = Math.max(borrowUsd - swapToSolUsd, 0);
  const lpPrincipalUsd = Math.min(swapToSolUsd / wBase, usdcKeptUsd / wQuote);
  const lpBaseUsedUsd = lpPrincipalUsd * wBase;
  const lpQuoteUsedUsd = lpPrincipalUsd * wQuote;
  const residualSolUsd0 = Math.max(swapToSolUsd - lpBaseUsedUsd, 0);
  const residualUsdcUsd0 = Math.max(usdcKeptUsd - lpQuoteUsedUsd, 0);

  const {
    rawConcentration: capitalEfficiency,
    relativeMultiplier,
    effectiveAprPct,
  } = computeClmmSmoothEffectiveApr({
    spotPrice: p0,
    lowerPrice: lower,
    upperPrice: upper,
    baseAprPct,
  });

  const unitVal0 = (sqrtP0 - sqrtPa) + p0 * (1 / sqrtP0 - 1 / sqrtPb);
  const L = lpPrincipalUsd / unitVal0;
  const x0 = L * (1 / sqrtP0 - 1 / sqrtPb);
  const y0 = L * (sqrtP0 - sqrtPa);
  const fullHorizonLpFeeUsd =
    lpPrincipalUsd * (effectiveAprPct / 100) * (horizonDays / 365);

  const evalShock = (shockPct: number) => {
    const price = Math.max(p0 * (1 + shockPct / 100), 0);
    const collateralValUsd = solQty * jitoGrowthFactor * price;
    const stakingYieldUsd = solQty * (jitoGrowthFactor - 1) * price;
    const ltvAtShockPct =
      collateralValUsd > 0 ? Math.min(200, (totalDebtUsd / collateralValUsd) * 100) : 200;
    const healthFactor =
      totalDebtUsd > 0.01 ? (collateralValUsd * liqThreshold) / totalDebtUsd : 99;
    const isLiquidated = healthFactor < 1;
    const liqPenaltyUsd = isLiquidated
      ? Math.min(collateralValUsd, totalDebtUsd * 0.05)
      : 0;
    const kaminoNetEquityUsd = Math.max(
      collateralValUsd - totalDebtUsd - liqPenaltyUsd,
      0,
    );

    let lpPosUsd: number;
    let inRange = false;
    if (price <= lower) {
      lpPosUsd = L * (1 / sqrtPa - 1 / sqrtPb) * price;
    } else if (price >= upper) {
      lpPosUsd = L * (sqrtPb - sqrtPa);
    } else {
      inRange = true;
      lpPosUsd = L * (2 * Math.sqrt(price) - sqrtPa - price / sqrtPb);
    }

    const hodlLpUsd = x0 * price + y0;
    const ilUsd = Math.abs(shockPct) < 1e-4 ? 0 : Math.min(lpPosUsd - hodlLpUsd, 0);
    const ilPct = hodlLpUsd > 0 ? (ilUsd / hodlLpUsd) * 100 : 0;
    const lpFeesUsd = inRange ? fullHorizonLpFeeUsd : 0;
    const residualValUsd = residualSolUsd0 * (price / p0) + residualUsdcUsd0;

    const netEquityUsd = kaminoNetEquityUsd + lpPosUsd + lpFeesUsd + residualValUsd;
    const netPnlUsd = netEquityUsd - initialCollateralUsd;
    const netRoiPct =
      initialCollateralUsd > 0 ? (netPnlUsd / initialCollateralUsd) * 100 : 0;
    const holdSolPnlUsd = solQty * (price - p0);
    const alphaVsHoldSolUsd = netPnlUsd - holdSolPnlUsd;

    return {
      shockPct: r2(shockPct),
      price: rPriceMetric(price),
      inRange,
      isLiquidated,
      collateralValUsd: r2(collateralValUsd),
      stakingYieldUsd: r2(stakingYieldUsd),
      ltvPct: r2(ltvAtShockPct),
      healthFactor: r4(healthFactor),
      lpPosUsd: r2(lpPosUsd),
      ilUsd: r2(ilUsd),
      ilPct: r2(ilPct),
      lpFeesUsd: r2(lpFeesUsd),
      residualValUsd: r2(residualValUsd),
      netEquityUsd: r2(netEquityUsd),
      netPnlUsd: r2(netPnlUsd),
      netRoiPct: r2(netRoiPct),
      holdSolPnlUsd: r2(holdSolPnlUsd),
      alphaVsHoldSolUsd: r2(alphaVsHoldSolUsd),
    };
  };

  const baseCase = evalShock(0);
  const scenarios = shocks.map(evalShock);

  return {
    mode: "stake_borrow_lp_chain",
    summary: `Chain ${r2(solQty)} SOL ($${r2(initialCollateralUsd)}) → Jito ${stakeApyPct}% → Kamino ${r2(effectiveLtvPct)}% LTV ($${r2(borrowUsd)} USDC @ ${borrowAprPct}%, LT ${r2(liqThreshold * 100)}%) → ${swapToBasePct}% Swap → CLMM [-${r2(lowerPct)}%/+${r2(upperPct)}%]: Kamino Liq Price $${fmtPrice(liquidationPriceUsd)} (-${r2(dropBufferPct)}% buffer, HF ${r2(baseCase.healthFactor)}), ${horizonDays}d Net PnL $${r2(baseCase.netPnlUsd)} (${r2(baseCase.netRoiPct)}% ROI).`,
    metrics: {
      collateralQty: r4(solQty),
      spotPrice: rPriceMetric(p0),
      initialCollateralUsd: r2(initialCollateralUsd),
      jitoGrowthFactor: r4(jitoGrowthFactor),
      stakingYieldUsd: baseCase.stakingYieldUsd,
      borrowUsd: r2(borrowUsd),
      borrowCostUsd: r2(borrowCostUsd),
      totalDebtUsd: r2(totalDebtUsd),
      ltvPct: r2(effectiveLtvPct),
      liquidationThresholdPct: r2(liqThreshold * 100),
      healthFactor: baseCase.healthFactor,
      spotLiquidationPriceUsd: rPriceMetric(spotLiquidationPriceUsd),
      liquidationPriceUsd: rPriceMetric(liquidationPriceUsd),
      dropBufferPct: r2(dropBufferPct),
      v3BaseWeightPct: r2(wBase * 100),
      swapToSolUsd: r2(swapToSolUsd),
      usdcKeptUsd: r2(usdcKeptUsd),
      lpPrincipalUsd: r2(lpPrincipalUsd),
      lpBaseUsedUsd: r2(lpBaseUsedUsd),
      lpQuoteUsedUsd: r2(lpQuoteUsedUsd),
      residualSolUsd0: r2(residualSolUsd0),
      residualUsdcUsd0: r2(residualUsdcUsd0),
      lowerPrice: rPriceMetric(lower),
      upperPrice: rPriceMetric(upper),
      capitalEfficiency: r4(capitalEfficiency),
      relativeMultiplier: r4(relativeMultiplier),
      effectiveAprPct: r2(effectiveAprPct),
      lpFeesUsd: baseCase.lpFeesUsd,
      netCarryUsd: r2(baseCase.stakingYieldUsd + baseCase.lpFeesUsd - borrowCostUsd),
      netEquityUsd: baseCase.netEquityUsd,
      netPnlUsd: baseCase.netPnlUsd,
      netPnlVnd: Math.round(baseCase.netPnlUsd * usdToVnd),
      netRoiPct: baseCase.netRoiPct,
    },
    scenarios,
    formulasUsed: [
      "collateralVal(p, T) = solQty * (1 + stakeApy * T) * p",
      "totalDebt(T) = borrowUsd * (1 + borrowApr * T); healthFactor = (collateralVal * LT) / totalDebt",
      "liquidationPrice = totalDebt / (solQty * (1 + stakeApy * T) * LT)",
      "lpPrincipal = min(swapToSolUsd / wBase, usdcKeptUsd / (1 - wBase)); residual = borrowUsd - lpPrincipal",
      "netEquity(p, T) = max(collateralVal - totalDebt - liqPenalty, 0) + V_lp(p) + lpFees(p, T) + residualVal(p)",
      "netPnl(p, T) = netEquity(p, T) - (solQty * p0)",
    ],
  };
}

export function computeQuantMath(input: QuantMathInput): QuantMathResult {
  switch (input.mode) {
    case "clmm_lp":
      return computeClmmLp(input);
    case "borrow_liquidation":
      return computeBorrowLiquidation(input);
    case "dca_vs_savings":
      return computeDcaVsSavings(input);
    case "spot_lp_split":
      return computeSpotLpSplit(input);
    case "rwa_yield":
      return computeRwaYield(input);
    case "stake_borrow_lp_chain":
      return computeStakeBorrowLpChain(input);
  }
}
