import { computeClmmSmoothEffectiveApr } from "@/lib/harness/quant-calculator";

export interface HistoricalCandlePoint {
  t: number; // unix timestamp seconds
  d: string; // short date label (e.g. "Sep 10")
  c: number; // daily close price USD
  h?: number;
  l?: number;
}

export interface HistoricalGoldPoint {
  t: number;
  c: number;
}

export type HistoricalBacktestStrategy =
  | "clmm-lp"
  | "spot-lp-hedge"
  | "dca"
  | "wallet-rebalance";

export interface HistoricalBacktestWidgetInput {
  type: "historical-backtest";
  title: string;
  strategy: HistoricalBacktestStrategy;
  symbol: string;
  source?: string;
  capitalVar?: string;
  rangeVar?: string;
  lowerRangeVar?: string;
  upperRangeVar?: string;
  baseAprVar?: string;
  hedgeWeightVar?: string;
  lpWeightVar?: string;
  goldShareVar?: string;
  goldShareOfHedge?: number;
  riskyBeforeUsd?: number;
  goldBeforeUsd?: number;
  stableBeforeUsd?: number;
  strategyLabel?: string;
  benchmarkLabel?: string;
  candles: HistoricalCandlePoint[];
  goldCandles?: HistoricalGoldPoint[];
}

export interface HistoricalBacktestPoint {
  t: number;
  d: string;
  price: number;
  strategyUsd: number;
  benchmarkUsd: number;
  diffUsd: number;
  inRange: boolean;
}

export interface EvaluatedHistoricalBacktestWidget {
  type: "historical-backtest";
  title: string;
  strategy: HistoricalBacktestStrategy;
  symbol: string;
  source: string;
  daysCount: number;
  strategyLabel: string;
  benchmarkLabel: string;
  inRangePct: number;
  inRangeDays: number;
  netReturnUsd: number;
  netReturnPct: number;
  maxDrawdownPct: number;
  benchmarkMaxDrawdownPct: number;
  alphaVsHodlUsd: number;
  finalStrategyUsd: number;
  finalBenchmarkUsd: number;
  lowerBoundPrice: number | null;
  upperBoundPrice: number | null;
  points: HistoricalBacktestPoint[];
}

function finiteOr(v: unknown, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

function r2(n: number): number {
  if (!Number.isFinite(n)) return 0;
  const v = Math.round(n * 100) / 100;
  return Object.is(v, -0) ? 0 : v;
}

function resolveGoldMultiplier(
  goldCandles: HistoricalGoldPoint[] | undefined,
  dayIdx: number,
  totalDays: number,
): number {
  if (!goldCandles || goldCandles.length < 2) {
    // Minimal flat anchor if gold candles unavailable
    return 1;
  }
  const g0 = goldCandles[0].c;
  if (!Number.isFinite(g0) || g0 <= 0) return 1;
  const mappedIdx = Math.min(
    goldCandles.length - 1,
    Math.max(
      0,
      Math.round((dayIdx / Math.max(totalDays - 1, 1)) * (goldCandles.length - 1)),
    ),
  );
  const gc = goldCandles[mappedIdx]?.c ?? g0;
  return Number.isFinite(gc) && gc > 0 ? gc / g0 : 1;
}

function computeV3LpPositionValue(
  p: number,
  pa: number,
  pb: number,
  sqrtPa: number,
  sqrtPb: number,
  L: number,
): number {
  const safeP = Math.max(p, 1e-6);
  if (safeP <= pa) {
    return L * (1 / sqrtPa - 1 / sqrtPb) * safeP;
  }
  if (safeP >= pb) {
    return L * (sqrtPb - sqrtPa);
  }
  return L * (2 * Math.sqrt(safeP) - sqrtPa - safeP / sqrtPb);
}

/**
 * Deterministic 90-day historical strategy backtester running instantaneously in the browser
 * on real CoinGecko Pro daily OHLCV closes (0 extra LLM calls on slider drag).
 */
export function evaluateHistoricalBacktest(
  widget: HistoricalBacktestWidgetInput,
  scope: Record<string, number>,
): EvaluatedHistoricalBacktestWidget {
  const cleanCandles = widget.candles.filter(
    (c) => Number.isFinite(c.c) && c.c > 0,
  );
  const daysCount = cleanCandles.length;
  const fallbackSource = widget.source || "CoinGecko Pro 90d OHLCV";

  if (daysCount < 2) {
    return {
      type: "historical-backtest",
      title: widget.title,
      strategy: widget.strategy,
      symbol: widget.symbol,
      source: fallbackSource,
      daysCount,
      strategyLabel: widget.strategyLabel || "Chiến lược",
      benchmarkLabel: widget.benchmarkLabel || "HODL Spot",
      inRangePct: 0,
      inRangeDays: 0,
      netReturnUsd: 0,
      netReturnPct: 0,
      maxDrawdownPct: 0,
      benchmarkMaxDrawdownPct: 0,
      alphaVsHodlUsd: 0,
      finalStrategyUsd: 0,
      finalBenchmarkUsd: 0,
      lowerBoundPrice: null,
      upperBoundPrice: null,
      points: [],
    };
  }

  const readVar = (varName: string | undefined, fallback: number): number => {
    if (!varName) return fallback;
    return finiteOr(scope[varName], fallback);
  };

  const walletBaseTotal =
    widget.strategy === "wallet-rebalance" &&
    (widget.riskyBeforeUsd !== undefined ||
      widget.goldBeforeUsd !== undefined ||
      widget.stableBeforeUsd !== undefined)
      ? Math.max(
          1,
          Math.max(0, finiteOr(widget.riskyBeforeUsd, 0)) +
            Math.max(0, finiteOr(widget.goldBeforeUsd, 0)) +
            Math.max(0, finiteOr(widget.stableBeforeUsd, 0)),
        )
      : null;

  const capital = Math.max(
    1,
    widget.capitalVar
      ? readVar(widget.capitalVar, walletBaseTotal ?? 5_000)
      : walletBaseTotal !== null
        ? walletBaseTotal
        : finiteOr(
            scope.capitalUsd ??
              scope.portfolioUsd ??
              scope.totalBudgetUsd ??
              scope.entryUsd,
            5_000,
          ),
  );

  const symRange = clamp(
    Math.abs(readVar(widget.rangeVar, finiteOr(scope.rangePct, 15))),
    5,
    80,
  );
  const lowerPct = widget.lowerRangeVar
    ? clamp(Math.abs(readVar(widget.lowerRangeVar, symRange)), 5, 75)
    : symRange;
  const upperPct = widget.upperRangeVar
    ? clamp(Math.abs(readVar(widget.upperRangeVar, symRange)), 5, 120)
    : symRange;

  const rawBaseApr = Math.max(
    5,
    readVar(
      widget.baseAprVar,
      finiteOr(scope.baseAprPct ?? scope.baseApr, 45),
    ),
  );

  const p0 = cleanCandles[0].c;
  const pa = p0 * Math.max(1 - lowerPct / 100, 0.05);
  const pb = p0 * (1 + upperPct / 100);
  const sqrtP0 = Math.sqrt(p0);
  const sqrtPa = Math.sqrt(pa);
  const sqrtPb = Math.sqrt(pb);

  const { effectiveAprPct } = computeClmmSmoothEffectiveApr({
    spotPrice: p0,
    lowerPrice: pa,
    upperPrice: pb,
    baseAprPct: rawBaseApr,
  });

  const points: HistoricalBacktestPoint[] = [];
  let peakStrategy = 0;
  let maxDrawdownPct = 0;
  let peakBench = 0;
  let benchMaxDrawdownPct = 0;
  let inRangeDays = 0;

  if (widget.strategy === "clmm-lp") {
    const unitVal0 = sqrtP0 - sqrtPa + p0 * (1 / sqrtP0 - 1 / sqrtPb);
    const L = capital / Math.max(unitVal0, 1e-9);
    const dailyFeeUsd = (capital * (effectiveAprPct / 100)) / 365;
    let cumFees = 0;

    for (let i = 0; i < daysCount; i += 1) {
      const bar = cleanCandles[i];
      const p = bar.c;
      const inRange = p > pa && p < pb;
      if (inRange) inRangeDays += 1;
      if (i > 0 && inRange) {
        cumFees += dailyFeeUsd;
      }
      const lpPos = computeV3LpPositionValue(p, pa, pb, sqrtPa, sqrtPb, L);
      const strategyUsd = lpPos + cumFees;
      const benchmarkUsd = capital * (p / p0);

      if (strategyUsd > peakStrategy) peakStrategy = strategyUsd;
      if (peakStrategy > 0) {
        const dd = ((strategyUsd - peakStrategy) / peakStrategy) * 100;
        if (dd < maxDrawdownPct) maxDrawdownPct = dd;
      }
      if (benchmarkUsd > peakBench) peakBench = benchmarkUsd;
      if (peakBench > 0) {
        const bdd = ((benchmarkUsd - peakBench) / peakBench) * 100;
        if (bdd < benchMaxDrawdownPct) benchMaxDrawdownPct = bdd;
      }

      points.push({
        t: bar.t,
        d: bar.d,
        price: r2(p),
        strategyUsd: r2(strategyUsd),
        benchmarkUsd: r2(benchmarkUsd),
        diffUsd: r2(strategyUsd - benchmarkUsd),
        inRange,
      });
    }
  } else if (widget.strategy === "spot-lp-hedge") {
    const lpWeightPct = clamp(
      readVar(widget.lpWeightVar, finiteOr(scope.balLpWeightPct ?? scope.lpAllocPct, 40)),
      0,
      100,
    );
    const hedgeWeightPct = clamp(
      readVar(
        widget.hedgeWeightVar,
        finiteOr(scope.balHedgeWeightPct ?? scope.hedgeAllocPct, 100 - lpWeightPct),
      ),
      0,
      100 - lpWeightPct,
    );
    const spotWeightPct = Math.max(0, 100 - lpWeightPct - hedgeWeightPct);
    const goldShare = widget.goldShareVar
      ? clamp(readVar(widget.goldShareVar, 40) / 100, 0, 1)
      : clamp(widget.goldShareOfHedge ?? 0.4, 0, 1);

    const lpCapital = capital * (lpWeightPct / 100);
    const spotCapital = capital * (spotWeightPct / 100);
    const hedgeCapital = capital * (hedgeWeightPct / 100);
    const goldCapital = hedgeCapital * goldShare;
    const usdcCapital = hedgeCapital * (1 - goldShare);

    const unitVal0 = sqrtP0 - sqrtPa + p0 * (1 / sqrtP0 - 1 / sqrtPb);
    const L = lpCapital > 0 ? lpCapital / Math.max(unitVal0, 1e-9) : 0;
    const dailyFeeUsd = (lpCapital * (effectiveAprPct / 100)) / 365;
    let cumFees = 0;

    for (let i = 0; i < daysCount; i += 1) {
      const bar = cleanCandles[i];
      const p = bar.c;
      const inRange = p > pa && p < pb;
      if (inRange) inRangeDays += 1;
      if (i > 0 && inRange && lpCapital > 0) {
        cumFees += dailyFeeUsd;
      }

      const lpVal =
        lpCapital > 0
          ? computeV3LpPositionValue(p, pa, pb, sqrtPa, sqrtPb, L) + cumFees
          : 0;
      const spotVal = spotCapital * (p / p0);
      const goldVal =
        goldCapital * resolveGoldMultiplier(widget.goldCandles, i, daysCount);
      const usdcVal = usdcCapital * (1 + (0.045 * i) / 365);

      const strategyUsd = lpVal + spotVal + goldVal + usdcVal;
      const benchmarkUsd = capital * (p / p0);

      if (strategyUsd > peakStrategy) peakStrategy = strategyUsd;
      if (peakStrategy > 0) {
        const dd = ((strategyUsd - peakStrategy) / peakStrategy) * 100;
        if (dd < maxDrawdownPct) maxDrawdownPct = dd;
      }
      if (benchmarkUsd > peakBench) peakBench = benchmarkUsd;
      if (peakBench > 0) {
        const bdd = ((benchmarkUsd - peakBench) / peakBench) * 100;
        if (bdd < benchMaxDrawdownPct) benchMaxDrawdownPct = bdd;
      }

      points.push({
        t: bar.t,
        d: bar.d,
        price: r2(p),
        strategyUsd: r2(strategyUsd),
        benchmarkUsd: r2(benchmarkUsd),
        diffUsd: r2(strategyUsd - benchmarkUsd),
        inRange,
      });
    }
  } else if (widget.strategy === "wallet-rebalance") {
    const riskyBefore = Math.max(0, finiteOr(widget.riskyBeforeUsd, capital * 0.85));
    const goldBefore = Math.max(0, finiteOr(widget.goldBeforeUsd, capital * 0.05));
    const stableBefore = Math.max(
      0,
      finiteOr(widget.stableBeforeUsd, Math.max(0, capital - riskyBefore - goldBefore)),
    );
    const baseTotal = Math.max(1, riskyBefore + goldBefore + stableBefore);
    const scale = capital / baseTotal;

    const r0 = riskyBefore * scale;
    const g0 = goldBefore * scale;
    const s0 = stableBefore * scale;

    const shiftPct = clamp(
      readVar(widget.hedgeWeightVar, finiteOr(scope.rebalanceShiftPct, 30)),
      0,
      90,
    );
    const goldShare = widget.goldShareVar
      ? clamp(readVar(widget.goldShareVar, 40) / 100, 0, 1)
      : clamp(widget.goldShareOfHedge ?? 0.4, 0, 1);

    const shiftUsd = r0 * (shiftPct / 100);
    const rAfter = r0 - shiftUsd;
    const gAfter = g0 + shiftUsd * goldShare;
    const sAfter = s0 + shiftUsd * (1 - goldShare);

    for (let i = 0; i < daysCount; i += 1) {
      const bar = cleanCandles[i];
      const p = bar.c;
      const ratio = p / p0;
      const goldMult = resolveGoldMultiplier(widget.goldCandles, i, daysCount);
      const usdcYield = 1 + (0.045 * i) / 365;

      const beforeUsd = r0 * ratio + g0 * goldMult + s0 * usdcYield;
      const afterUsd = rAfter * ratio + gAfter * goldMult + sAfter * usdcYield;

      // For wallet rebalance, "inRangeDays" tracks days where rebalanced equity >= original or drawdown protected
      const protectedDay = afterUsd >= beforeUsd - 1e-6;
      if (protectedDay) inRangeDays += 1;

      if (afterUsd > peakStrategy) peakStrategy = afterUsd;
      if (peakStrategy > 0) {
        const dd = ((afterUsd - peakStrategy) / peakStrategy) * 100;
        if (dd < maxDrawdownPct) maxDrawdownPct = dd;
      }
      if (beforeUsd > peakBench) peakBench = beforeUsd;
      if (peakBench > 0) {
        const bdd = ((beforeUsd - peakBench) / peakBench) * 100;
        if (bdd < benchMaxDrawdownPct) benchMaxDrawdownPct = bdd;
      }

      points.push({
        t: bar.t,
        d: bar.d,
        price: r2(p),
        strategyUsd: r2(afterUsd),
        benchmarkUsd: r2(beforeUsd),
        diffUsd: r2(afterUsd - beforeUsd),
        inRange: protectedDay,
      });
    }
  } else {
    // "dca": daily equal-tranche accumulation over real 90d closes vs Day-0 lump-sum Spot
    const dailyBuyUsd = capital / daysCount;
    let totalTokens = 0;
    let remainingCash = capital;

    for (let i = 0; i < daysCount; i += 1) {
      const bar = cleanCandles[i];
      const p = bar.c;
      const buyAmt = Math.min(remainingCash, dailyBuyUsd);
      totalTokens += buyAmt / p;
      remainingCash = Math.max(0, remainingCash - buyAmt);

      const strategyUsd = totalTokens * p + remainingCash;
      const benchmarkUsd = capital * (p / p0);
      const outperforming = strategyUsd >= benchmarkUsd - 1e-6;
      if (outperforming) inRangeDays += 1;

      if (strategyUsd > peakStrategy) peakStrategy = strategyUsd;
      if (peakStrategy > 0) {
        const dd = ((strategyUsd - peakStrategy) / peakStrategy) * 100;
        if (dd < maxDrawdownPct) maxDrawdownPct = dd;
      }
      if (benchmarkUsd > peakBench) peakBench = benchmarkUsd;
      if (peakBench > 0) {
        const bdd = ((benchmarkUsd - peakBench) / peakBench) * 100;
        if (bdd < benchMaxDrawdownPct) benchMaxDrawdownPct = bdd;
      }

      points.push({
        t: bar.t,
        d: bar.d,
        price: r2(p),
        strategyUsd: r2(strategyUsd),
        benchmarkUsd: r2(benchmarkUsd),
        diffUsd: r2(strategyUsd - benchmarkUsd),
        inRange: outperforming,
      });
    }
  }

  const last = points[points.length - 1];
  const finalStrategyUsd = last?.strategyUsd ?? capital;
  const finalBenchmarkUsd = last?.benchmarkUsd ?? capital;
  const netReturnUsd = r2(finalStrategyUsd - capital);
  const netReturnPct = r2((netReturnUsd / Math.max(capital, 1)) * 100);
  const alphaVsHodlUsd = r2(finalStrategyUsd - finalBenchmarkUsd);
  const inRangePct = r2((inRangeDays / Math.max(daysCount, 1)) * 100);

  return {
    type: "historical-backtest",
    title: widget.title,
    strategy: widget.strategy,
    symbol: widget.symbol,
    source: fallbackSource,
    daysCount,
    strategyLabel: widget.strategyLabel || "Chiến lược",
    benchmarkLabel: widget.benchmarkLabel || "Giữ nguyên Spot (HODL)",
    inRangePct,
    inRangeDays,
    netReturnUsd,
    netReturnPct,
    maxDrawdownPct: r2(maxDrawdownPct),
    benchmarkMaxDrawdownPct: r2(benchMaxDrawdownPct),
    alphaVsHodlUsd,
    finalStrategyUsd: r2(finalStrategyUsd),
    finalBenchmarkUsd: r2(finalBenchmarkUsd),
    lowerBoundPrice:
      widget.strategy === "clmm-lp" || widget.strategy === "spot-lp-hedge"
        ? r2(pa)
        : null,
    upperBoundPrice:
      widget.strategy === "clmm-lp" || widget.strategy === "spot-lp-hedge"
        ? r2(pb)
        : null,
    points,
  };
}
