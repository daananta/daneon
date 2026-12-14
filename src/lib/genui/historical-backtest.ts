import { computeClmmSmoothEffectiveApr } from "@/lib/harness/quant-calculator";
import { DAY_SECONDS, normalizeReplaySeries, replayCaptureIssue, type HistoricalCandlePoint, type ReplayMarket } from "./replay-series";

export type { HistoricalCandlePoint } from "./replay-series";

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
  /** Token quantity, valued using this side's USD mark at the first close. */
  capitalSide?: "base" | "quote";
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
  sellableUsd?: number;
  goldBeforeUsd?: number;
  stableBeforeUsd?: number;
  strategyLabel?: string;
  benchmarkLabel?: string;
  isSyntheticFallback?: boolean;
  market?: ReplayMarket;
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

interface LpInventory {
  base: number;
  quote: number;
}

export interface EvaluatedHistoricalBacktestWidget {
  type: "historical-backtest";
  title: string;
  strategy: HistoricalBacktestStrategy;
  symbol: string;
  source: string;
  market?: ReplayMarket;
  /** Legacy rounded bucket coverage. Returns span elapsedSeconds. */
  daysCount: number;
  elapsedSeconds: number;
  inRangeBars: number;
  effectiveFeeAprPct: number;
  inventory?: {
    initial: LpInventory;
    final: LpInventory;
    atClose: "below" | "above" | "inside";
  };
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

/** High-low overlap approximates fee participation, not duration.
 * Count only observed closes for the separate range statistic. */
function rangeObservation(bar: HistoricalCandlePoint, pa: number, pb: number) {
  const inRange = bar.c > pa && bar.c < pb;
  if (bar.h === undefined || bar.l === undefined || bar.h === bar.l) {
    return { inRange, feeFraction: inRange ? 1 : 0 };
  }
  const overlap = Math.max(0, Math.min(bar.h, pb) - Math.max(bar.l, pa));
  return { inRange, feeFraction: clamp(overlap / (bar.h - bar.l), 0, 1) };
}

function computeV3LpPositionValue(
  p: number,
  pa: number,
  pb: number,
  sqrtPa: number,
  sqrtPb: number,
  L: number,
): number {
  if (p <= pa) {
    return L * (1 / sqrtPa - 1 / sqrtPb) * p;
  }
  if (p >= pb) {
    return L * (sqrtPb - sqrtPa);
  }
  return L * (2 * Math.sqrt(p) - sqrtPa - p / sqrtPb);
}

/** Deterministic, close-to-close pricing. Slider edits require no network access. */
export function evaluateHistoricalBacktest(
  widget: HistoricalBacktestWidgetInput,
  scope: Record<string, number>,
): EvaluatedHistoricalBacktestWidget {
  const { bars: cleanCandles, intervalSeconds, error } = normalizeReplaySeries(widget.candles, widget.market);
  const barCount = cleanCandles.length;
  const barDays = intervalSeconds / DAY_SECONDS;
  const daysCount = Math.max(1, Math.round(barCount * barDays));
  const { market } = widget;
  let captureIssue: string | undefined;
  if (market && widget.strategy !== "clmm-lp") {
    captureIssue = "invalid-replay";
  } else if (market && cleanCandles.length && (market.provider || market.paths || market.through ||
      cleanCandles.some(c => c.baseUsd !== undefined || c.directQuoteUsd !== undefined))) {
    captureIssue = replayCaptureIssue(market, widget.source, widget.isSyntheticFallback);
  }
  const fallbackSource = captureIssue ?? error ?? (widget.source || "OHLCV");
  const isSyntheticFallback =
    widget.isSyntheticFallback === true ||
    /fallback|synthetic|dự phòng/i.test(fallbackSource);

  const unavailable = (source: string): EvaluatedHistoricalBacktestWidget => {
    return {
      type: "historical-backtest",
      title: widget.title,
      strategy: widget.strategy,
      symbol: widget.symbol,
      source,
      ...(isSyntheticFallback ? { isSyntheticFallback: true } : {}),
      daysCount: 0,
      market: widget.market,
      elapsedSeconds: 0,
      inRangeBars: 0,
      effectiveFeeAprPct: 0,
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
  };
  if (barCount < 2 || isSyntheticFallback || captureIssue) return unavailable(fallbackSource);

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

  const first = cleanCandles[0];
  let capital: number;
  if (widget.market) {
    const amount = scope[widget.capitalVar ?? "capitalUsd"];
    if (widget.capitalSide) {
      if (!first.quoteUsd || widget.capitalVar !== "capitalQty") return unavailable("invalid-capital");
      capital = amount * first.quoteUsd * (widget.capitalSide === "base" ? first.c : 1);
    } else {
      if (widget.capitalVar === "capitalQty") return unavailable("invalid-capital");
      capital = amount;
    }
  } else {
    if (widget.capitalSide) return unavailable("missing-quote");
    capital = widget.capitalVar
      ? readVar(widget.capitalVar, walletBaseTotal ?? 5_000)
      : walletBaseTotal ?? finiteOr(
          scope.capitalUsd ?? scope.portfolioUsd ?? scope.totalBudgetUsd ?? scope.entryUsd,
          5_000,
        );
  }
  if (!Number.isFinite(capital) || capital <= 0) return unavailable("invalid-capital");

  const defaultBand =
    typeof widget.defaultRangePct === "number" && Number.isFinite(widget.defaultRangePct)
      ? widget.defaultRangePct
      : finiteOr(scope.rangePct, 15);
  const symRange = clamp(
    Math.abs(readVar(widget.rangeVar, defaultBand)),
    2,
    85,
  );
  const lowerPct = widget.lowerRangeVar
    ? clamp(Math.abs(readVar(widget.lowerRangeVar, symRange)), 2, 85)
    : symRange;
  const upperPct = widget.upperRangeVar
    ? clamp(Math.abs(readVar(widget.upperRangeVar, symRange)), 2, 500)
    : symRange;

  const rawBaseApr = Math.max(
    0,
    readVar(
      widget.baseAprVar,
      finiteOr(scope.baseAprPct ?? (widget.market ? 0 : scope.baseApr), 0),
    ),
  );

  const p0 = cleanCandles[0].c;
  const pa = p0 * Math.max(1 - lowerPct / 100, 0.05);
  const pb = p0 * (1 + upperPct / 100);
  const sqrtP0 = Math.sqrt(p0);
  const sqrtPa = Math.sqrt(pa);
  const sqrtPb = Math.sqrt(pb);

  const { effectiveAprPct } = computeClmmSmoothEffectiveApr({
    spotPrice: 1,
    lowerPrice: pa / p0,
    upperPrice: pb / p0,
    baseAprPct: rawBaseApr,
  });

  const points: HistoricalBacktestPoint[] = [];
  let peakStrategy = 0;
  let maxDrawdownPct = 0;
  let peakBench = 0;
  let benchMaxDrawdownPct = 0;
  let inRangeBars = 0;
  let overlapSum = 0;
  let finalStrategyUsd = 0;
  let finalBenchmarkUsd = 0;

  // All strategies settle through the same ledger. Round chart points for
  // display only, never reuse rounded dollar amounts to calculate ROI or alpha.
  function record(bar: HistoricalCandlePoint, strategyUsd: number, benchmarkUsd: number, inRange: boolean) {
    const price = bar.c * (bar.quoteUsd ?? 1);
    if (![price, strategyUsd, benchmarkUsd].every(v => Number.isFinite(v) && v >= 0)) return;
    if (inRange) inRangeBars += 1;
    finalStrategyUsd = strategyUsd;
    finalBenchmarkUsd = benchmarkUsd;
    peakStrategy = Math.max(peakStrategy, strategyUsd);
    peakBench = Math.max(peakBench, benchmarkUsd);
    if (peakStrategy > 0) maxDrawdownPct = Math.min(maxDrawdownPct, (strategyUsd / peakStrategy - 1) * 100);
    if (peakBench > 0) benchMaxDrawdownPct = Math.min(benchMaxDrawdownPct, (benchmarkUsd / peakBench - 1) * 100);
    points.push({
      t: bar.t, d: bar.d, price: rPrice(price),
      strategyUsd: r2(strategyUsd), benchmarkUsd: r2(benchmarkUsd),
      diffUsd: r2(strategyUsd - benchmarkUsd), inRange,
    });
  }

  const goldMultiplierAt = buildGoldMultiplierLookup(
    widget.goldCandles,
    cleanCandles[0].t,
  );

  let hasActiveLpBounds = widget.strategy === "clmm-lp";
  let totalAccruedFees = 0;
  let inventory: EvaluatedHistoricalBacktestWidget["inventory"];

  if (widget.strategy === "clmm-lp") {
    // Normalize the pair price to 1 at entry. USD weights of the original
    // inventories follow directly from x0 and y0 of a concentrated position.
    const q0 = cleanCandles[0].quoteUsd ?? 1;
    const sqrtLower = Math.sqrt(pa / p0);
    const sqrtUpper = Math.sqrt(pb / p0);
    const liquidityUsd = capital / ((1 - 1 / sqrtUpper) + (1 - sqrtLower));
    const quantities = (ratio: number): LpInventory => {
      const root = clamp(Math.sqrt(ratio), sqrtLower, sqrtUpper);
      return {
        base: liquidityUsd * (1 / root - 1 / sqrtUpper) / (p0 * q0),
        quote: liquidityUsd * (root - sqrtLower) / q0,
      };
    };
    const initial = quantities(1);
    const dailyFeeUsd = (capital * (effectiveAprPct / 100)) / 365;

    for (let i = 0; i < barCount; i += 1) {
      const bar = cleanCandles[i];
      const ratio = bar.c / p0;
      const quoteUsd = bar.quoteUsd ?? 1;
      const position = quantities(ratio);
      const { inRange, feeFraction } = rangeObservation(bar, pa, pb);
      // Entry at the first close earns nothing from the preceding interval.
      if (i > 0) {
        overlapSum += feeFraction;
        if (barDays <= 1) totalAccruedFees += dailyFeeUsd * barDays * feeFraction;
      }
      const strategyUsd = (position.base * bar.c + position.quote) * quoteUsd + totalAccruedFees;
      const benchmarkUsd = (initial.base * bar.c + initial.quote) * quoteUsd;
      if (i === barCount - 1 && widget.market) {
        inventory = {
          initial, final: position,
          atClose: bar.c <= pa ? "below" : bar.c >= pb ? "above" : "inside",
        };
      }
      record(bar, strategyUsd, benchmarkUsd, inRange);
    }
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
    const L = lpCapital > 0 ? lpCapital / unitVal0 : 0;
    const dailyFeeUsd = (lpCapital * (effectiveAprPct / 100)) / 365;
    const perBarFeeUsd = dailyFeeUsd * barDays;
    let cumFees = 0;

    for (let i = 0; i < barCount; i += 1) {
      const bar = cleanCandles[i];
      const p = bar.c;
      const { inRange, feeFraction } = rangeObservation(bar, pa, pb);
      if (i > 0 && lpCapital > 0) {
        overlapSum += feeFraction;
        if (barDays <= 1) cumFees += perBarFeeUsd * feeFraction;
      }

      const lpVal =
        lpCapital > 0
          ? computeV3LpPositionValue(p, pa, pb, sqrtPa, sqrtPb, L) + cumFees
          : 0;
      const spotVal = spotCapital * (p / p0);
      const goldVal = goldCapital * goldMultiplierAt(bar.t);
      const usdcVal = usdcCapital;

      const strategyUsd = lpVal + spotVal + goldVal + usdcVal;
      const benchmarkUsd = capital * (p / p0);

      record(bar, strategyUsd, benchmarkUsd, inRange);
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
      const shiftUsd = clamp(widget.sellableUsd ?? r0, 0, r0) * (shiftPct / 100);
      rAfter = r0 - shiftUsd;
      gAfter = g0 + shiftUsd * goldShare;
      sAfter = s0 + shiftUsd * (1 - goldShare);
    }

    for (let i = 0; i < barCount; i += 1) {
      const bar = cleanCandles[i];
      const p = bar.c;
      const ratio = p / p0;
      const goldMult = goldMultiplierAt(bar.t);

      const beforeUsd = r0 * ratio + g0 * goldMult + s0;
      const afterUsd = rAfter * ratio + gAfter * goldMult + sAfter;

      record(bar, afterUsd, beforeUsd, afterUsd >= beforeUsd - 1e-6);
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
      record(bar, strategyUsd, benchmarkUsd, strategyUsd >= benchmarkUsd - 1e-6);
    }
  }

  if (points.length !== barCount) return unavailable("invalid-candle");
  const netReturnUsd = r2(finalStrategyUsd - capital);
  const netReturnPct = r2((finalStrategyUsd / capital - 1) * 100);
  const benchmarkReturnUsd = r2(finalBenchmarkUsd - capital);
  const benchmarkReturnPct = r2((finalBenchmarkUsd / capital - 1) * 100);
  const totalFeesUsd = r2(totalAccruedFees);
  const alphaVsHodlUsd = r2(finalStrategyUsd - finalBenchmarkUsd);
  const inRangeFrac = hasActiveLpBounds ? overlapSum / (barCount - 1) : inRangeBars / barCount;
  const inRangePct = r2(inRangeFrac * 100);
  const resolvedInRangeDays =
    Math.abs(barDays - 1) < 1e-6
      ? inRangeBars
      : Math.min(daysCount, Math.round(inRangeBars * barDays));

  const elapsedSeconds = cleanCandles[barCount - 1].t - cleanCandles[0].t;

  return {
    type: "historical-backtest",
    title: widget.title,
    market: widget.market,
    elapsedSeconds,
    inRangeBars,
    effectiveFeeAprPct: effectiveAprPct,
    ...(inventory ? { inventory } : {}),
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
