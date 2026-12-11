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
  defaultRangePct?: number;
  lowerRangeVar?: string;
  upperRangeVar?: string;
  baseAprVar?: string;
  hedgeWeightVar?: string;
  lpWeightVar?: string;
  goldShareVar?: string;
  goldShareOfHedge?: number;
  rebalanceDirection?: "derisk-to-defense" | "deploy-from-stable" | "deploy-from-gold";
  riskyBeforeUsd?: number;
  goldBeforeUsd?: number;
  stableBeforeUsd?: number;
  strategyLabel?: string;
  benchmarkLabel?: string;
  isSyntheticFallback?: boolean;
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
  isSyntheticFallback?: boolean;
  inRangePct: number;
  inRangeDays: number;
  netReturnUsd: number;
  netReturnPct: number;
  benchmarkReturnUsd: number;
  benchmarkReturnPct: number;
  totalFeesUsd: number;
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

/**
 * Precision-preserving price rounding:
 * - < 0.01 (e.g. BONK $0.00001885): 4 significant figures (never rounds to $0.00)
 * - < 1: 4 decimal places
 * - >= 1: 2 decimal places
 */
function rPrice(n: number): number {
  if (!Number.isFinite(n) || n === 0) return 0;
  const abs = Math.abs(n);
  if (abs < 0.01) {
    const v = Number(n.toPrecision(4));
    return Object.is(v, -0) ? 0 : v;
  }
  if (abs < 1) {
    const v = Math.round(n * 10_000) / 10_000;
    return Object.is(v, -0) ? 0 : v;
  }
  return r2(n);
}

function findGoldPriceAtTimestamp(
  sortedGold: HistoricalGoldPoint[],
  targetTs: number,
): number {
  if (sortedGold.length === 0) return 0;
  if (targetTs <= sortedGold[0].t) return sortedGold[0].c;
  const last = sortedGold[sortedGold.length - 1];
  if (targetTs >= last.t) return last.c;
  // Binary search for latest gold candle with t <= targetTs
  let lo = 0;
  let hi = sortedGold.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (sortedGold[mid].t <= targetTs) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return sortedGold[lo].c;
}

function buildGoldMultiplierLookup(
  goldCandles: HistoricalGoldPoint[] | undefined,
  startTs: number,
): (targetTs: number) => number {
  if (!goldCandles || goldCandles.length < 2) {
    return () => 1;
  }
  const sortedGold = goldCandles
    .filter((g) => Number.isFinite(g.t) && Number.isFinite(g.c) && g.c > 0)
    .slice()
    .sort((a, b) => a.t - b.t);
  if (sortedGold.length < 2) {
    return () => 1;
  }
  const g0 = findGoldPriceAtTimestamp(sortedGold, startTs);
  if (!Number.isFinite(g0) || g0 <= 0) {
    return () => 1;
  }
  return (targetTs: number) => {
    const gc = findGoldPriceAtTimestamp(sortedGold, targetTs);
    return Number.isFinite(gc) && gc > 0 ? gc / g0 : 1;
  };
}

/**
 * Computes intraday fraction of a daily candle inside [pa, pb] using high/low wicks when available,
 * preventing daily-close-only distortion on volatile days that wick out of range.
 */
function computeDailyInRangeFraction(
  bar: HistoricalCandlePoint,
  pa: number,
  pb: number,
): { inRange: boolean; feeFraction: number } {
  const p = bar.c;
  const hasHL =
    typeof bar.h === "number" &&
    typeof bar.l === "number" &&
    Number.isFinite(bar.h) &&
    Number.isFinite(bar.l) &&
    bar.l > 0 &&
    bar.h >= bar.l;
  if (!hasHL) {
    const inside = p > pa && p < pb;
    return { inRange: inside, feeFraction: inside ? 1 : 0 };
  }
  const low = bar.l!;
  const high = bar.h!;
  if (low >= pa && high <= pb) {
    return { inRange: true, feeFraction: 1 };
  }
  if (high <= pa || low >= pb) {
    return { inRange: false, feeFraction: 0 };
  }
  const span = Math.max(high - low, 1e-12);
  const overlap = Math.max(0, Math.min(high, pb) - Math.max(low, pa));
  const frac = clamp(overlap / span, 0, 1);
  return { inRange: frac >= 0.5 && p > pa && p < pb, feeFraction: frac };
}

function computeV3LpPositionValue(
  p: number,
  pa: number,
  pb: number,
  sqrtPa: number,
  sqrtPb: number,
  L: number,
): number {
  const safeP = Math.max(p, 1e-12);
  if (safeP <= pa) {
    return L * (1 / sqrtPa - 1 / sqrtPb) * safeP;
  }
  if (safeP >= pb) {
    return L * (sqrtPb - sqrtPa);
  }
  return L * (2 * Math.sqrt(safeP) - sqrtPa - safeP / sqrtPb);
}

function estimateCandleDurationDays(
  candles: ReadonlyArray<HistoricalCandlePoint>,
): number {
  if (candles.length < 2) return 1;
  const deltas: number[] = [];
  for (let i = 1; i < candles.length; i += 1) {
    const tPrev = candles[i - 1].t > 1e12 ? candles[i - 1].t / 1000 : candles[i - 1].t;
    const tCurr = candles[i].t > 1e12 ? candles[i].t / 1000 : candles[i].t;
    const dt = tCurr - tPrev;
    if (Number.isFinite(dt) && dt > 0) deltas.push(dt);
  }
  if (deltas.length === 0) return 1;
  deltas.sort((a, b) => a - b);
  const medianSec = deltas[Math.floor(deltas.length / 2)];
  // Guard against synthetic/degenerate timestamps (<60s or >7d); daily bars (~86400s) return exact 1
  if (medianSec < 60 || medianSec > 7 * 86_400) return 1;
  if (Math.abs(medianSec - 86_400) <= 3_600) return 1;
  return medianSec / 86_400;
}

/**
 * Deterministic 90-day historical strategy backtester running instantaneously in the browser
 * on real CoinGecko Pro daily (or sub-daily 4h) OHLCV closes (0 extra LLM calls on slider drag).
 */
export function evaluateHistoricalBacktest(
  widget: HistoricalBacktestWidgetInput,
  scope: Record<string, number>,
): EvaluatedHistoricalBacktestWidget {
  const cleanCandles = widget.candles
    .filter((c) => Number.isFinite(c.c) && c.c > 0)
    .slice()
    .sort((a, b) => a.t - b.t);
  const barCount = cleanCandles.length;
  const barDays = estimateCandleDurationDays(cleanCandles);
  const daysCount =
    barCount < 2
      ? barCount
      : Math.abs(barDays - 1) < 1e-6
        ? barCount
        : Math.max(1, Math.round(barCount * barDays));
  const fallbackSource = widget.source || "CoinGecko Pro 90d OHLCV";
  const isSyntheticFallback =
    widget.isSyntheticFallback === true ||
    /fallback|synthetic|dự phòng/i.test(fallbackSource);

  if (barCount < 2) {
    return {
      type: "historical-backtest",
      title: widget.title,
      strategy: widget.strategy,
      symbol: widget.symbol,
      source: fallbackSource,
      ...(isSyntheticFallback ? { isSyntheticFallback: true } : {}),
      daysCount,
      strategyLabel: widget.strategyLabel || "Chiến lược",
      benchmarkLabel: widget.benchmarkLabel || "HODL Spot",
      inRangePct: 0,
      inRangeDays: 0,
      netReturnUsd: 0,
      netReturnPct: 0,
      benchmarkReturnUsd: 0,
      benchmarkReturnPct: 0,
      totalFeesUsd: 0,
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

  const defaultBand =
    typeof widget.defaultRangePct === "number" && Number.isFinite(widget.defaultRangePct)
      ? widget.defaultRangePct
      : finiteOr(scope.rangePct, 15);
  const symRange = clamp(
    Math.abs(readVar(widget.rangeVar, defaultBand)),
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

  const goldMultiplierAt = buildGoldMultiplierLookup(
    widget.goldCandles,
    cleanCandles[0].t,
  );

  let hasActiveLpBounds = widget.strategy === "clmm-lp";
  let totalAccruedFees = 0;

  if (widget.strategy === "clmm-lp") {
    const unitBase0 = 1 / sqrtP0 - 1 / sqrtPb;
    const unitQuote0 = sqrtP0 - sqrtPa;
    const unitVal0 = unitQuote0 + p0 * unitBase0;
    const L = capital / Math.max(unitVal0, 1e-12);
    // Exact initial V3 LP inventory (x0 base + y0 quote) so benchmark is true initial-inventory HODL (not 100% Spot!)
    const x0 = L * unitBase0;
    const y0 = L * unitQuote0;
    const dailyFeeUsd = (capital * (effectiveAprPct / 100)) / 365;
    const perBarFeeUsd = dailyFeeUsd * barDays;
    let cumFees = 0;

    for (let i = 0; i < barCount; i += 1) {
      const bar = cleanCandles[i];
      const p = bar.c;
      const { inRange, feeFraction } = computeDailyInRangeFraction(bar, pa, pb);
      if (inRange) inRangeDays += 1;
      if (i > 0 && feeFraction > 0) {
        cumFees += perBarFeeUsd * feeFraction;
      }
      const lpPos = computeV3LpPositionValue(p, pa, pb, sqrtPa, sqrtPb, L);
      const strategyUsd = lpPos + cumFees;
      const benchmarkUsd = x0 * p + y0;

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
        price: rPrice(p),
        strategyUsd: r2(strategyUsd),
        benchmarkUsd: r2(benchmarkUsd),
        diffUsd: r2(strategyUsd - benchmarkUsd),
        inRange,
      });
    }
    totalAccruedFees = cumFees;
  } else if (widget.strategy === "spot-lp-hedge") {
    const lpWeightPct = clamp(
      readVar(widget.lpWeightVar, finiteOr(scope.balLpWeightPct ?? scope.lpAllocPct, 0)),
      0,
      100,
    );
    hasActiveLpBounds = lpWeightPct > 0;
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
    const L = lpCapital > 0 ? lpCapital / Math.max(unitVal0, 1e-12) : 0;
    const dailyFeeUsd = (lpCapital * (effectiveAprPct / 100)) / 365;
    const perBarFeeUsd = dailyFeeUsd * barDays;
    let cumFees = 0;

    for (let i = 0; i < barCount; i += 1) {
      const bar = cleanCandles[i];
      const p = bar.c;
      const { inRange, feeFraction } = computeDailyInRangeFraction(bar, pa, pb);
      if (inRange) inRangeDays += 1;
      if (i > 0 && feeFraction > 0 && lpCapital > 0) {
        cumFees += perBarFeeUsd * feeFraction;
      }

      const lpVal =
        lpCapital > 0
          ? computeV3LpPositionValue(p, pa, pb, sqrtPa, sqrtPb, L) + cumFees
          : 0;
      const spotVal = spotCapital * (p / p0);
      const goldVal = goldCapital * goldMultiplierAt(bar.t);
      const usdcVal = usdcCapital * (1 + (0.045 * i * barDays) / 365);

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
        price: rPrice(p),
        strategyUsd: r2(strategyUsd),
        benchmarkUsd: r2(benchmarkUsd),
        diffUsd: r2(strategyUsd - benchmarkUsd),
        inRange,
      });
    }
    totalAccruedFees = cumFees;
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

    const direction =
      widget.rebalanceDirection ??
      (r0 < baseTotal * 0.02 && s0 >= baseTotal * 0.5
        ? "deploy-from-stable"
        : r0 < baseTotal * 0.02 && g0 >= baseTotal * 0.5
          ? "deploy-from-gold"
          : "derisk-to-defense");

    let rAfter = r0;
    let gAfter = g0;
    let sAfter = s0;
    if (direction === "deploy-from-stable") {
      const shiftUsd = s0 * (shiftPct / 100);
      sAfter = s0 - shiftUsd;
      gAfter = g0 + shiftUsd * goldShare;
      rAfter = r0 + shiftUsd * (1 - goldShare);
    } else if (direction === "deploy-from-gold") {
      const shiftUsd = g0 * (shiftPct / 100);
      gAfter = g0 - shiftUsd;
      rAfter = r0 + shiftUsd * (1 - goldShare);
      sAfter = s0 + shiftUsd * goldShare;
    } else {
      const shiftUsd = r0 * (shiftPct / 100);
      rAfter = r0 - shiftUsd;
      gAfter = g0 + shiftUsd * goldShare;
      sAfter = s0 + shiftUsd * (1 - goldShare);
    }

    for (let i = 0; i < barCount; i += 1) {
      const bar = cleanCandles[i];
      const p = bar.c;
      const ratio = p / p0;
      const goldMult = goldMultiplierAt(bar.t);
      const usdcYield = 1 + (0.045 * i * barDays) / 365;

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
        price: rPrice(p),
        strategyUsd: r2(afterUsd),
        benchmarkUsd: r2(beforeUsd),
        diffUsd: r2(afterUsd - beforeUsd),
        inRange: protectedDay,
      });
    }
  } else {
    // "dca": equal-tranche accumulation over real OHLCV closes vs Day-0 lump-sum Spot
    const trancheBuyUsd = capital / barCount;
    let totalTokens = 0;
    let remainingCash = capital;

    for (let i = 0; i < barCount; i += 1) {
      const bar = cleanCandles[i];
      const p = bar.c;
      const buyAmt = Math.min(remainingCash, trancheBuyUsd);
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
        price: rPrice(p),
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
  const benchmarkReturnUsd = r2(finalBenchmarkUsd - capital);
  const benchmarkReturnPct = r2((benchmarkReturnUsd / Math.max(capital, 1)) * 100);
  const totalFeesUsd = r2(totalAccruedFees);
  const alphaVsHodlUsd = r2(finalStrategyUsd - finalBenchmarkUsd);
  const inRangeFrac = inRangeDays / Math.max(barCount, 1);
  const inRangePct = r2(inRangeFrac * 100);
  const resolvedInRangeDays =
    Math.abs(barDays - 1) < 1e-6
      ? inRangeDays
      : Math.min(daysCount, Math.round(inRangeFrac * daysCount));

  const scopeHorizonDays =
    typeof scope.horizonDays === "number" && Number.isFinite(scope.horizonDays)
      ? scope.horizonDays
      : typeof scope.holdDays === "number" && Number.isFinite(scope.holdDays)
        ? scope.holdDays
        : null;
  const isViTitle =
    /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]|\bngày\b/i.test(
      `${widget.title} ${widget.strategyLabel ?? ""}`,
    );
  const hasFixedWindowTag = /fixed\s*\d+d|cố\s*định/i.test(widget.title);
  const resolvedTitle =
    scopeHorizonDays !== null &&
    Math.abs(Math.round(scopeHorizonDays) - daysCount) >= 1 &&
    !hasFixedWindowTag
      ? isViTitle
        ? `${widget.title} · cố định ${daysCount} ngày`
        : `${widget.title} · fixed ${daysCount}d window`
      : widget.title;

  return {
    type: "historical-backtest",
    title: resolvedTitle,
    strategy: widget.strategy,
    symbol: widget.symbol,
    source: fallbackSource,
    ...(isSyntheticFallback ? { isSyntheticFallback: true } : {}),
    daysCount,
    strategyLabel: widget.strategyLabel || "Chiến lược",
    benchmarkLabel:
      widget.benchmarkLabel ||
      (widget.strategy === "clmm-lp"
        ? "HODL rổ LP đầu kỳ (x0·p + y0)"
        : "Giữ nguyên Spot (HODL)"),
    inRangePct,
    inRangeDays: resolvedInRangeDays,
    netReturnUsd,
    netReturnPct,
    benchmarkReturnUsd,
    benchmarkReturnPct,
    totalFeesUsd,
    maxDrawdownPct: r2(maxDrawdownPct),
    benchmarkMaxDrawdownPct: r2(benchMaxDrawdownPct),
    alphaVsHodlUsd,
    finalStrategyUsd: r2(finalStrategyUsd),
    finalBenchmarkUsd: r2(finalBenchmarkUsd),
    lowerBoundPrice: hasActiveLpBounds ? rPrice(pa) : null,
    upperBoundPrice: hasActiveLpBounds ? rPrice(pb) : null,
    points,
  };
}
