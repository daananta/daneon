import { computeClmmPositionValue, computeProPortfolioAnalytics } from "./quant-pro";
import { computeSinglePoolImpactPct, modeledOrderCapUsd } from "./pretrade-risk";
import Decimal from "decimal.js";
import { effectiveFeeBps, modelFeeApr } from "./market-risk/pool-fees";
import { computeClmmSmoothEffectiveApr } from "@/lib/harness/quant-calculator";
import type {
  BasketBacktestResult,
  ExecutionQualityResult,
  LpSimulationResult,
  OhlcvCandle,
  ShockwaveResult,
  SolanaPool,
} from "./types";

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Deterministic Concentrated Liquidity (CLMM) math (Uniswap v3 / Raydium CLMM / Orca Whirlpool model).
 * All numeric outputs are computed strictly in TypeScript — never hallucinated by an LLM.
 */
export function computeLpSimulation(params: {
  pool: SolanaPool;
  candles: OhlcvCandle[];
  capitalUsd: number;
  rangeMinPct: number;
  rangeMaxPct: number;
}): LpSimulationResult {
  const { pool, candles, capitalUsd, rangeMinPct, rangeMaxPct } = params;
  if (!Number.isFinite(pool.priceUsd) || pool.priceUsd <= 0 || !Number.isFinite(capitalUsd) || capitalUsd <= 0) {
    throw new RangeError("Positive spot and principal required for CLMM");
  }
  const spotPrice = pool.priceUsd;
  if (!Number.isFinite(rangeMinPct) || !Number.isFinite(rangeMaxPct) || rangeMinPct <= -100 || rangeMaxPct <= rangeMinPct) {
    throw new RangeError("Invalid CLMM interval");
  }
  const minPrice = spotPrice * (1 + rangeMinPct / 100);
  const maxPrice = spotPrice * (1 + rangeMaxPct / 100);

  // Exact two-sided Uniswap V3 / Orca CLMM efficiency & smooth strictly monotonic APR
  const gross = modelFeeApr(pool.volume24hUsd, pool.reserveUsd, effectiveFeeBps(pool));
  const baseAprPct = gross ?? 0;

  const clmmEff = computeClmmSmoothEffectiveApr({
    spotPrice,
    lowerPrice: minPrice,
    upperPrice: maxPrice,
    baseAprPct,
  });
  const capitalEfficiency = Number(clmmEff.rawConcentration.toFixed(2));

  // Closing marks in range, distinct from time in range or intrabar overlap.
  const inRangePct = candles.length && candles.every(c => Number.isFinite(c?.close) && c.close > 0)
    ? Math.round(100 * candles.filter(c => c.close > minPrice && c.close < maxPrice).length / candles.length)
    : null;
  const estFeeApr = gross == null ? null : Number(clamp(clmmEff.effectiveAprPct, 0, 260).toFixed(1));
  const estFees30dUsd = estFeeApr === null ? null : Number(((capitalUsd * (estFeeApr / 100) * 30) / 365).toFixed(2));

  const computeClmmValue = (targetPrice: number) =>
    computeClmmPositionValue({ spotPrice, minPrice, maxPrice, capitalUsd, targetPrice });

  const atMin = computeClmmValue(minPrice);
  const atMax = computeClmmValue(maxPrice);

  const shockSteps = [-40, -30, -20, -10, 0, 10, 20, 35, 50];
  const payoffCurve = shockSteps.map((pct) => {
    const simulatedPrice = spotPrice * (1 + pct / 100);
    const { lpValueUsd: lpValue, hodlValueUsd: hodlValue, ilPct } = computeClmmValue(simulatedPrice);
    const feeWeight =
      simulatedPrice > minPrice && simulatedPrice < maxPrice ? 1 : 0;
    return {
      priceChangePct: pct,
      simulatedPrice: Number(simulatedPrice.toPrecision(5)),
      lpValueUsd: Number(lpValue.toFixed(2)),
      hodlValueUsd: Number(hodlValue.toFixed(2)),
      ilPct: Number(ilPct.toFixed(2)),
      feesIncludedUsd: estFees30dUsd === null ? null : Number((lpValue + estFees30dUsd * feeWeight).toFixed(2)),
    };
  });

  // Do not infer expected PnL or a break-even point from an arbitrary fraction of boundary IL.
  const net30dExpectedUsd = null;
  const breakevenDropPct = null;

  return {
    spotPrice,
    minPrice,
    maxPrice,
    capitalUsd,
    capitalEfficiency,
    inRangePct,
    estFeeApr,
    estFees30dUsd,
    ilAtMinPct: Number(atMin.ilPct.toFixed(2)),
    ilAtMaxPct: Number(atMax.ilPct.toFixed(2)),
    net30dExpectedUsd,
    breakevenDropPct,
    payoffCurve,
  };
}

/**
 * Deterministic AMM execution depth & slippage estimator from real pool reserve USD.
 */
export function computeExecutionQuality(
  pool: SolanaPool,
  orderSizeUsd: number
): ExecutionQualityResult {
  const fee = effectiveFeeBps(pool);
  const maxSafeOrder1PctUsd = modeledOrderCapUsd(pool.reserveUsd, fee);
  const calcSlippage = (size: number) => {
    if (maxSafeOrder1PctUsd == null || !pool.reserveUsd || fee == null || !Number.isFinite(size) || size <= 0) return null;
    return computeSinglePoolImpactPct(size, pool.reserveUsd, fee);
  };
  const cost = (size: number, pct: number | null) => pct === null ? null : Number((size * pct / 100).toFixed(2));
  const estimatedSlippagePct = calcSlippage(orderSizeUsd);
  const slippageCostUsd = cost(orderSizeUsd, estimatedSlippagePct);
  const recommendedSplits = maxSafeOrder1PctUsd && estimatedSlippagePct !== null && orderSizeUsd > 0
    ? new Decimal(orderSizeUsd).div(maxSafeOrder1PctUsd).ceil().toNumber() : null;
  const verdict: ExecutionQualityResult["verdict"] = pool.reserveUsd === 0 && orderSizeUsd > 0 ? "High Slippage Risk"
    : estimatedSlippagePct === null ? "Unavailable"
    : estimatedSlippagePct >= 2.5 ? "High Slippage Risk" : estimatedSlippagePct >= 0.85 ? "Noticeable Impact" : "Clean Fill";
  const sizeSteps = [250, 1000, 2500, 5000, 10000, 25000, 50000];
  if (Number.isFinite(orderSizeUsd) && orderSizeUsd > 0 && !sizeSteps.includes(orderSizeUsd)) sizeSteps.push(orderSizeUsd);
  const depthCurve = sizeSteps.sort((a, b) => a - b).map(sizeUsd => {
    const slippagePct = calcSlippage(sizeUsd);
    return { sizeUsd, slippagePct, costUsd: cost(sizeUsd, slippagePct) };
  });

  return {
    orderSizeUsd,
    estimatedSlippagePct,
    slippageCostUsd,
    maxSafeOrder1PctUsd,
    recommendedSplits,
    verdict,
    depthCurve,
  };
}

/**
 * Domino Shockwave + AI Hedge Shield simulator.
 * Accounts for SOL-paired LP compounding exposure (when quote asset is SOL, not USDC).
 */
export function computeShockwave(params: {
  pool: SolanaPool;
  capitalUsd: number;
  shockPct: number;
  hedgeShiftPct: number;
  rangeMinPct: number;
  rangeMaxPct: number;
}): ShockwaveResult {
  const { pool, capitalUsd, shockPct, hedgeShiftPct, rangeMinPct, rangeMaxPct } = params;
  const isSolPaired = pool.isSolPaired;
  const isStableQuote = ["USDC", "USDT", "PYUSD", "USDG"].includes(
    pool.quoteSymbol.toUpperCase()
  );

  // Beta multiplier: thin pools / long-tail tokens experience amplified drawdowns during SOL shocks
  const liquidityBeta =
    pool.reserveUsd < 250_000 ? 1.85 : pool.reserveUsd < 2_000_000 ? 1.45 : 1.15;

  const baseMovePct =
    pool.baseSymbol.toUpperCase() === "SOL"
      ? shockPct
      : Number((shockPct * liquidityBeta).toFixed(1));

  // If paired with SOL, both legs drop simultaneously instead of cushioning 50% in USDC
  const lpExposurePct = isSolPaired
    ? Number((0.55 * baseMovePct + 0.45 * shockPct).toFixed(1))
    : isStableQuote
      ? Number((0.58 * baseMovePct).toFixed(1))
      : Number((0.75 * baseMovePct).toFixed(1));

  const outOfRangeTriggered = baseMovePct < rangeMinPct || baseMovePct > rangeMaxPct;
  const outOfRangePenaltyPct = outOfRangeTriggered && baseMovePct < 0 ? -3.2 : 0;

  const unhedgedImpactPct = Number(
    clamp(lpExposurePct + outOfRangePenaltyPct, -92, 120).toFixed(1)
  );
  const unhedgedPnlUsd = Number(((capitalUsd * unhedgedImpactPct) / 100).toFixed(2));

  // Hedge bucket: 50% USDC (0% move) + 50% Tokenized Gold PAXG (conservative +0.10 crash beta = -3% at -30% crash, matching GenUI desks)
  const goldSafeMovePct =
    shockPct < 0
      ? Number((shockPct * 0.1).toFixed(1))
      : Number((shockPct * 0.25).toFixed(1));
  const hedgeBucketMovePct = 0.5 * goldSafeMovePct;

  const activeWeight = (100 - hedgeShiftPct) / 100;
  const hedgeWeight = hedgeShiftPct / 100;

  const hedgedImpactPct = Number(
    (unhedgedImpactPct * activeWeight + hedgeBucketMovePct * hedgeWeight).toFixed(1)
  );
  const hedgedPnlUsd = Number(((capitalUsd * hedgedImpactPct) / 100).toFixed(2));
  const drawdownSavedUsd = Number(
    Math.max(hedgedPnlUsd - unhedgedPnlUsd, 0).toFixed(2)
  );

  const nodes: ShockwaveResult["nodes"] = [
    {
      symbol: "SOL",
      role: "core",
      impactPct: shockPct,
      note: "Primary Solana Shock Trigger",
    },
    {
      symbol: pool.baseSymbol,
      role: "paired",
      impactPct: baseMovePct,
      note: isSolPaired
        ? `SOL-paired LP (${liquidityBeta}x beta)`
        : `Spot beta ${liquidityBeta}x vs SOL`,
    },
    {
      symbol: pool.name,
      role: "paired",
      impactPct: unhedgedImpactPct,
      note: outOfRangeTriggered
        ? "Breaches LP Min-Max range"
        : "Stays inside LP fee range",
    },
    {
      symbol: "PAXG Gold",
      role: "hedge",
      impactPct: goldSafeMovePct,
      note: "Tokenized Gold defensive hedge",
    },
    {
      symbol: "USDC",
      role: "hedge",
      impactPct: 0,
      note: "Zero-beta dry powder",
    },
  ];

  return {
    shockPct,
    unhedgedImpactPct,
    unhedgedPnlUsd,
    hedgedImpactPct,
    hedgedPnlUsd,
    drawdownSavedUsd,
    outOfRangeTriggered,
    compoundSolRisk: isSolPaired && shockPct < 0,
    nodes,
  };
}

/**
 * Multi-day (up to 90d) Basket vs Benchmark Backtest using real CoinGecko / GeckoTerminal OHLCV closes.
 */
export function computeBasketBacktest(params: {
  candles: OhlcvCandle[];
  goldCandles?: OhlcvCandle[];
  activeWeightPct: number;
  goldWeightPct: number;
  usdcWeightPct: number;
}): BasketBacktestResult {
  const { candles, goldCandles, activeWeightPct, goldWeightPct, usdcWeightPct } = params;
  const unavailable: BasketBacktestResult = { available: false, series: [], basketReturnPct: null,
    benchmarkReturnPct: null, alphaPct: null, maxDrawdownPct: null, sharpeProxy: null };
  const valid = (items: OhlcvCandle[]) => items.length >= 3 && items.every((c, i) =>
    Number.isFinite(c?.close) && c.close > 0 && Number.isFinite(c.timestamp) &&
    Math.abs(c.timestamp) < 8.64e12 && (i === 0 || c.timestamp - items[i - 1].timestamp === 86_400));
  if (!valid(candles) || ![activeWeightPct, goldWeightPct, usdcWeightPct].every(w => Number.isFinite(w) && w >= 0) ||
      Math.abs(activeWeightPct + goldWeightPct + usdcWeightPct - 100) > 1e-8) return unavailable;
  const alignedCloses: Record<string, number[]> = { primary: candles.map(c => c.close), USDC: candles.map(() => 1) };
  if (goldWeightPct > 0) {
    if (!goldCandles || !valid(goldCandles)) return unavailable;
    const marks = new Map(goldCandles.map(c => [c.timestamp, c.close]));
    if (candles.some(c => !marks.has(c.timestamp))) return unavailable;
    alignedCloses.PAXG = candles.map(c => marks.get(c.timestamp)!);
  }
  let result;
  try {
    result = computeProPortfolioAnalytics({
      dates: candles.map(c => new Date(c.timestamp * 1000).toISOString().slice(0, 10)),
      alignedCloses, primaryAsset: "primary", capitalUsd: 100,
      weights: { primary: activeWeightPct, PAXG: goldWeightPct, USDC: usdcWeightPct },
    });
  } catch (error) {
    if (error instanceof RangeError) return unavailable;
    throw error;
  }
  return { available: true, basketReturnPct: result.basketReturnPct, benchmarkReturnPct: result.benchmarkReturnPct,
    alphaPct: result.alphaPct, maxDrawdownPct: result.maxDrawdownPct, sharpeProxy: result.sharpeRatio,
    series: result.backtestSeries.map(({ basketIndex, benchmarkIndex }, i) =>
      ({ dateLabel: candles[i].dateLabel, basketIndex, benchmarkIndex })) };
}
