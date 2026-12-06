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
  const spotPrice = pool.priceUsd > 0 ? pool.priceUsd : 1;
  const minPrice = Math.max(spotPrice * (1 + rangeMinPct / 100), spotPrice * 0.05);
  const maxPrice = Math.max(spotPrice * (1 + rangeMaxPct / 100), minPrice * 1.04);

  // Exact two-sided Uniswap V3 / Orca CLMM efficiency & smooth strictly monotonic APR
  const feeRate = pool.feeTierBps / 10_000;
  const tvl = Math.max(pool.reserveUsd, 10_000);
  const dailyPoolFeeYield = (pool.volume24hUsd * feeRate) / tvl;
  const baseAprPct = clamp(dailyPoolFeeYield * 365 * 100, 1, 250);

  const clmmEff = computeClmmSmoothEffectiveApr({
    spotPrice,
    lowerPrice: minPrice,
    upperPrice: maxPrice,
    baseAprPct,
  });
  const capitalEfficiency = Number(clmmEff.rawConcentration.toFixed(2));

  // Measure real historical In-Range % from 30d OHLCV candles, or smooth range-dependent probability when candles are absent
  let inRangeCount = 0;
  if (candles.length > 0) {
    for (const c of candles) {
      const mid = (c.high + c.low) / 2;
      if (mid >= minPrice && mid <= maxPrice) {
        inRangeCount += 1;
      } else if (c.high >= minPrice && c.low <= maxPrice) {
        inRangeCount += 0.5;
      }
    }
  }
  const halfWidthPct = Math.max(1, (Math.abs(rangeMinPct) + Math.abs(rangeMaxPct)) / 2);
  const fallbackRangeProb = clamp(Math.round(100 * (1 - Math.exp(-halfWidthPct / 18))), 12, 98);
  const inRangePct =
    candles.length > 0
      ? clamp(Math.round((inRangeCount / candles.length) * 100), 5, 100)
      : fallbackRangeProb;

  // Active in-range APR strictly decreases as bounds widen (exact 30/365 fee convention)
  const estFeeApr = Number(clamp(clmmEff.effectiveAprPct, 0.1, 260).toFixed(1));
  const estFees30dUsd = Number(((capitalUsd * (estFeeApr / 100) * 30) / 365).toFixed(2));

  // Helper: Exact Uniswap V3 / CLMM value at target price P vs initial-inventory HODL (x0*P + y0).
  // By concavity (Jensen's Inequality), IL = (lpValue - hodlValue) / hodlValue is strictly <= 0 for ALL ranges!
  const computeClmmValue = (targetPrice: number) => {
    const p0 = spotPrice;
    const pa = minPrice;
    const pb = maxPrice;
    const safeTarget = Math.max(targetPrice, 1e-9);
    const sqrtP0 = Math.sqrt(p0);
    const sqrtPa = Math.sqrt(pa);
    const sqrtPb = Math.sqrt(pb);

    let L: number;
    let x0: number;
    let y0: number;

    if (p0 <= pa) {
      x0 = capitalUsd / p0;
      y0 = 0;
      const invDiff = 1 / sqrtPa - 1 / sqrtPb;
      L = invDiff > 1e-12 ? x0 / invDiff : 0;
    } else if (p0 >= pb) {
      x0 = 0;
      y0 = capitalUsd;
      const diff = sqrtPb - sqrtPa;
      L = diff > 1e-12 ? y0 / diff : 0;
    } else {
      const unitX0 = 1 / sqrtP0 - 1 / sqrtPb;
      const unitY0 = sqrtP0 - sqrtPa;
      const denom = unitX0 * p0 + unitY0;
      L = denom > 1e-12 ? capitalUsd / denom : 0;
      x0 = L * unitX0;
      y0 = L * unitY0;
    }

    let lpValue: number;
    if (safeTarget <= pa) {
      const xAll = L * (1 / sqrtPa - 1 / sqrtPb);
      lpValue = xAll * safeTarget;
    } else if (safeTarget >= pb) {
      const yAll = L * (sqrtPb - sqrtPa);
      lpValue = yAll;
    } else {
      const sqrtP = Math.sqrt(safeTarget);
      const x = L * (1 / sqrtP - 1 / sqrtPb);
      const y = L * (sqrtP - sqrtPa);
      lpValue = x * safeTarget + y;
    }

    const hodlValue = x0 * safeTarget + y0;
    const rawIlPct = hodlValue > 0 ? ((lpValue - hodlValue) / hodlValue) * 100 : 0;
    const ilPct = Math.abs(rawIlPct) < 1e-9 ? 0 : Math.min(0, rawIlPct);

    return { lpValue, hodlValue, ilPct };
  };

  const atMin = computeClmmValue(minPrice);
  const atMax = computeClmmValue(maxPrice);

  const shockSteps = [-40, -30, -20, -10, 0, 10, 20, 35, 50];
  const payoffCurve = shockSteps.map((pct) => {
    const simulatedPrice = spotPrice * (1 + pct / 100);
    const { lpValue, hodlValue, ilPct } = computeClmmValue(simulatedPrice);
    const feeWeight =
      simulatedPrice >= minPrice && simulatedPrice <= maxPrice ? 1 : 0.45;
    return {
      priceChangePct: pct,
      simulatedPrice: Number(simulatedPrice.toPrecision(5)),
      lpValueUsd: Number(lpValue.toFixed(2)),
      hodlValueUsd: Number(hodlValue.toFixed(2)),
      ilPct: Number(ilPct.toFixed(2)),
      feesIncludedUsd: Number((lpValue + estFees30dUsd * feeWeight).toFixed(2)),
    };
  });

  // Net expected 30d PnL assuming average drift with 30d fee offset vs mild IL
  const avgIlDragUsd = Math.abs(atMin.ilPct) * 0.25 * (capitalUsd / 100);
  const net30dExpectedUsd = Number((estFees30dUsd - avgIlDragUsd).toFixed(2));
  const breakevenDropPct = Number(
    clamp(-(estFees30dUsd / Math.max(capitalUsd, 1)) * 100 * 1.4, -35, -1).toFixed(1)
  );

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
  // Effective single-side liquidity depth in an AMM pool is ~50% of TVL (tighter for CLMM)
  const singleSideDepth = Math.max(pool.reserveUsd * 0.42, 2_500);
  const feePct = pool.feeTierBps / 100;

  const calcSlippage = (size: number) => {
    // Constant-product impact: size / (depth + size) + pool fee
    const priceImpact = (size / (singleSideDepth + size)) * 100;
    return Number(clamp(priceImpact + feePct, feePct, 65).toFixed(2));
  };

  const estimatedSlippagePct = calcSlippage(orderSizeUsd);
  const slippageCostUsd = Number(((orderSizeUsd * estimatedSlippagePct) / 100).toFixed(2));

  // Max order size keeping total price impact under ~1.0% (excluding fee)
  const maxSafeOrder1PctUsd = Math.round(singleSideDepth * 0.0101);
  const recommendedSplits =
    orderSizeUsd <= maxSafeOrder1PctUsd
      ? 1
      : clamp(Math.ceil(orderSizeUsd / Math.max(maxSafeOrder1PctUsd, 250)), 2, 12);

  let verdict: ExecutionQualityResult["verdict"] = "Clean Fill";
  if (estimatedSlippagePct >= 2.5) {
    verdict = "High Slippage Risk";
  } else if (estimatedSlippagePct >= 0.85) {
    verdict = "Noticeable Impact";
  }

  const sizeSteps = [250, 1000, 2500, 5000, 10000, 25000, 50000];
  if (!sizeSteps.includes(Math.round(orderSizeUsd))) {
    sizeSteps.push(Math.round(orderSizeUsd));
    sizeSteps.sort((a, b) => a - b);
  }

  const depthCurve = sizeSteps.map((sizeUsd) => {
    const slippagePct = calcSlippage(sizeUsd);
    return {
      sizeUsd,
      slippagePct,
      costUsd: Number(((sizeUsd * slippagePct) / 100).toFixed(2)),
    };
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
  if (candles.length < 2) {
    return {
      basketReturnPct: 0,
      benchmarkReturnPct: 0,
      alphaPct: 0,
      maxDrawdownPct: 0,
      sharpeProxy: 0,
      series: [],
    };
  }

  const totalW = Math.max(activeWeightPct + goldWeightPct + usdcWeightPct, 1);
  const wActive = activeWeightPct / totalW;
  const wGold = goldWeightPct / totalW;
  const wUsdc = usdcWeightPct / totalW;

  const firstClose = candles[0].close || 1;
  const sortedGold =
    Array.isArray(goldCandles) && goldCandles.length >= 2
      ? goldCandles
          .filter((g) => Number.isFinite(g.timestamp) && Number.isFinite(g.close) && g.close > 0)
          .slice()
          .sort((a, b) => a.timestamp - b.timestamp)
      : [];

  const lookupGoldClose = (ts: number): number | null => {
    if (sortedGold.length < 2) return null;
    if (ts <= sortedGold[0].timestamp) return sortedGold[0].close;
    const lastG = sortedGold[sortedGold.length - 1];
    if (ts >= lastG.timestamp) return lastG.close;
    let lo = 0;
    let hi = sortedGold.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (sortedGold[mid].timestamp <= ts) lo = mid;
      else hi = mid - 1;
    }
    return sortedGold[lo].close;
  };
  const goldBaseClose = lookupGoldClose(candles[0].timestamp);

  // Use real timestamp-aligned gold candles when provided; otherwise hold gold flat (100) — NEVER fabricate sine-wave drift!
  const getGoldIndex = (ts: number): number => {
    if (goldBaseClose && goldBaseClose > 0) {
      const gc = lookupGoldClose(ts);
      if (gc && gc > 0) return (gc / goldBaseClose) * 100;
    }
    return 100;
  };

  let peak = 100;
  let maxDd = 0;
  const dailyReturns: number[] = [];

  const series = candles.map((c, idx) => {
    const assetIdx = (c.close / firstClose) * 100;
    const goldIdx = getGoldIndex(c.timestamp);
    const usdcIdx = 100;

    const basketIndex = Number(
      (wActive * assetIdx + wGold * goldIdx + wUsdc * usdcIdx).toFixed(2)
    );
    const benchmarkIndex = Number(assetIdx.toFixed(2));

    if (basketIndex > peak) peak = basketIndex;
    const dd = ((basketIndex - peak) / peak) * 100;
    if (dd < maxDd) maxDd = dd;

    if (idx > 0) {
      const prevAssetIdx = (candles[idx - 1].close / firstClose) * 100;
      const prevGoldIdx = getGoldIndex(candles[idx - 1].timestamp);
      const prevBasket = wActive * prevAssetIdx + wGold * prevGoldIdx + wUsdc * 100;
      if (prevBasket > 0) {
        dailyReturns.push((basketIndex - prevBasket) / prevBasket);
      }
    }

    return {
      dateLabel: c.dateLabel,
      basketIndex,
      benchmarkIndex,
    };
  });

  const last = series[series.length - 1];
  const basketReturnPct = Number((last.basketIndex - 100).toFixed(2));
  const benchmarkReturnPct = Number((last.benchmarkIndex - 100).toFixed(2));
  const alphaPct = Number((basketReturnPct - benchmarkReturnPct).toFixed(2));

  const mean =
    dailyReturns.length > 0
      ? dailyReturns.reduce((a, b) => a + b, 0) / dailyReturns.length
      : 0;
  const variance =
    dailyReturns.length > 1
      ? dailyReturns.reduce((a, r) => a + (r - mean) ** 2, 0) / dailyReturns.length
      : 0.0001;
  const stdDev = Math.sqrt(Math.max(variance, 1e-8));
  const sharpeProxy = Number(clamp((mean / stdDev) * Math.sqrt(365), -4, 6).toFixed(2));

  return {
    basketReturnPct,
    benchmarkReturnPct,
    alphaPct,
    maxDrawdownPct: Number(maxDd.toFixed(2)),
    sharpeProxy,
    series,
  };
}
