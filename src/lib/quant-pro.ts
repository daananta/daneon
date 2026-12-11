import type { OhlcvCandle } from "./types";

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function cleanZero(value: number): number {
  return Object.is(value, -0) || value === 0 ? 0 : value;
}

function round2(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return cleanZero(Number(value.toFixed(2)));
}

function round4(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return cleanZero(Number(value.toFixed(4)));
}

function roundPrice(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return cleanZero(Number(value.toPrecision(6)));
}

/**
 * Deterministic 32-bit PRNG (Mulberry32). Returns uniform floats in [0, 1).
 */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Linear-interpolation empirical quantile on an ascending sorted numeric array.
 */
export function quantile(sorted: ArrayLike<number>, q: number): number {
  const len = sorted.length;
  if (len === 0) return 0;
  if (len === 1) return sorted[0];
  const clampedQ = clamp(q, 0, 1);
  const pos = (len - 1) * clampedQ;
  const base = Math.floor(pos);
  const rest = pos - base;
  const next = base + 1 < len ? sorted[base + 1] : sorted[base];
  return sorted[base] + rest * (next - sorted[base]);
}

function toUtcDayKey(timestamp: number): string | null {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return null;
  const ms = timestamp > 1e12 ? timestamp : timestamp * 1000;
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 10);
}

function formatUtcDateLabel(dateKey: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) {
    const d = new Date(`${dateKey}T00:00:00Z`);
    if (!Number.isNaN(d.getTime())) {
      return d.toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
        timeZone: "UTC",
      });
    }
  }
  return dateKey;
}

export interface AlignedCandlesResult {
  dates: string[];
  dateLabels: string[];
  alignedCloses: Record<string, number[]>;
}

/**
 * Aligns multi-asset daily OHLCV closes by UTC day key (`YYYY-MM-DD`) so
 * cross-asset returns, correlation matrices, and portfolio backtests are strictly synchronous.
 */
export function alignMultiAssetCandles(
  seriesMap: Record<string, OhlcvCandle[]>
): AlignedCandlesResult {
  const symbols = Object.keys(seriesMap);
  if (symbols.length === 0) {
    return { dates: [], dateLabels: [], alignedCloses: {} };
  }

  // Keep latest close per UTC day for each asset
  const dayMaps = new Map<string, Map<string, { ts: number; close: number }>>();
  for (const symbol of symbols) {
    const map = new Map<string, { ts: number; close: number }>();
    const candles = seriesMap[symbol] || [];
    for (const c of candles) {
      if (!Number.isFinite(c.close) || c.close <= 0) continue;
      const dayKey = toUtcDayKey(c.timestamp);
      if (!dayKey) continue;
      const prev = map.get(dayKey);
      if (!prev || c.timestamp >= prev.ts) {
        map.set(dayKey, { ts: c.timestamp, close: c.close });
      }
    }
    dayMaps.set(symbol, map);
  }

  const firstMap = dayMaps.get(symbols[0]);
  if (!firstMap || firstMap.size === 0) {
    const emptyCloses: Record<string, number[]> = {};
    for (const sym of symbols) emptyCloses[sym] = [];
    return { dates: [], dateLabels: [], alignedCloses: emptyCloses };
  }

  const commonDates: string[] = [];
  for (const dayKey of firstMap.keys()) {
    let inAll = true;
    for (let i = 1; i < symbols.length; i++) {
      if (!dayMaps.get(symbols[i])?.has(dayKey)) {
        inAll = false;
        break;
      }
    }
    if (inAll) commonDates.push(dayKey);
  }

  commonDates.sort((a, b) => a.localeCompare(b));

  const alignedCloses: Record<string, number[]> = {};
  for (const symbol of symbols) {
    const map = dayMaps.get(symbol)!;
    alignedCloses[symbol] = commonDates.map((day) => map.get(day)!.close);
  }

  return {
    dates: commonDates,
    dateLabels: commonDates.map(formatUtcDateLabel),
    alignedCloses,
  };
}

export interface PortfolioBacktestPoint {
  date: string;
  dateLabel: string;
  basketIndex: number;
  benchmarkIndex: number;
  drawdownPct: number;
}

export interface CorrelationMatrixResult {
  labels: string[];
  matrix: number[][];
}

export interface ProPortfolioAnalyticsParams {
  alignedCloses: Record<string, number[]>;
  weights: Record<string, number>;
  dates: string[];
  capitalUsd: number;
  primaryAsset?: string;
}

export interface ProPortfolioAnalyticsResult {
  primaryAsset: string;
  weights: Record<string, number>;
  weightsPct: Record<string, number>;
  capitalUsd: number;
  sampleDays: number;
  basketReturnPct: number;
  benchmarkReturnPct: number;
  alphaPct: number;
  annualizedVolatilityPct: number;
  sharpeRatio: number;
  sortinoRatio: number;
  maxDrawdownPct: number;
  var95Pct: number;
  var95Usd: number;
  var99Pct: number;
  cvar95Pct: number;
  cvar95Usd: number;
  backtestSeries: PortfolioBacktestPoint[];
  correlation: CorrelationMatrixResult;
}

function pearsonCorrelation(xs: number[], ys: number[]): number {
  const n = Math.min(xs.length, ys.length);
  if (n < 2) return 0;

  let sumX = 0;
  let sumY = 0;
  for (let i = 0; i < n; i++) {
    sumX += xs[i];
    sumY += ys[i];
  }
  const meanX = sumX / n;
  const meanY = sumY / n;

  let cov = 0;
  let varX = 0;
  let varY = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - meanX;
    const dy = ys[i] - meanY;
    cov += dx * dy;
    varX += dx * dx;
    varY += dy * dy;
  }

  const denom = Math.sqrt(varX * varY);
  if (!Number.isFinite(denom) || denom <= 1e-14) return 0;
  return clamp(cov / denom, -1, 1);
}

/**
 * Institutional multi-asset portfolio analytics:
 * - Synchronous weighted daily portfolio return curve vs 100% primary-asset benchmark
 * - Annualized Volatility, Sharpe Ratio, Sortino Ratio (365-day crypto convention)
 * - Max Drawdown & Alpha
 * - Historical VaR (95%, 99%) and Conditional VaR / Expected Shortfall (95%)
 * - Exact NxN Pearson Correlation Matrix bounded in [-1, 1] with 1.0 diagonal
 */
export function computeProPortfolioAnalytics(
  params: ProPortfolioAnalyticsParams
): ProPortfolioAnalyticsResult {
  const { alignedCloses, weights, dates, capitalUsd } = params;
  const safeCapital = Number.isFinite(capitalUsd) && capitalUsd > 0 ? capitalUsd : 0;
  const labels = Object.keys(alignedCloses);

  if (labels.length === 0) {
    return {
      primaryAsset: params.primaryAsset || "",
      weights: {},
      weightsPct: {},
      capitalUsd: safeCapital,
      sampleDays: 0,
      basketReturnPct: 0,
      benchmarkReturnPct: 0,
      alphaPct: 0,
      annualizedVolatilityPct: 0,
      sharpeRatio: 0,
      sortinoRatio: 0,
      maxDrawdownPct: 0,
      var95Pct: 0,
      var95Usd: 0,
      var99Pct: 0,
      cvar95Pct: 0,
      cvar95Usd: 0,
      backtestSeries: [],
      correlation: { labels: [], matrix: [] },
    };
  }

  // Determine aligned length across all series and dates
  let alignedLen = dates.length;
  for (const sym of labels) {
    alignedLen = Math.min(alignedLen, (alignedCloses[sym] || []).length);
  }

  // Normalize non-negative portfolio weights (accepts either 0..1 decimals or 0..100 percentages)
  const rawWeights: Record<string, number> = {};
  let totalRawWeight = 0;
  for (const sym of labels) {
    const w = weights[sym];
    const validW = typeof w === "number" && Number.isFinite(w) && w > 0 ? w : 0;
    rawWeights[sym] = validW;
    totalRawWeight += validW;
  }

  const primaryAsset =
    (params.primaryAsset && alignedCloses[params.primaryAsset] ? params.primaryAsset : null) ||
    labels.find((sym) => rawWeights[sym] > 0) ||
    labels[0];

  const normalizedWeights: Record<string, number> = {};
  const weightsPct: Record<string, number> = {};
  if (totalRawWeight > 0) {
    for (const sym of labels) {
      normalizedWeights[sym] = rawWeights[sym] / totalRawWeight;
      weightsPct[sym] = round2(normalizedWeights[sym] * 100);
    }
  } else {
    for (const sym of labels) {
      normalizedWeights[sym] = sym === primaryAsset ? 1 : 0;
      weightsPct[sym] = sym === primaryAsset ? 100 : 0;
    }
  }

  // Build identity correlation matrix default for insufficient history
  const identityMatrix = labels.map((_, i) =>
    labels.map((__, j) => (i === j ? 1 : 0))
  );

  if (alignedLen < 2) {
    const singlePoint: PortfolioBacktestPoint[] =
      alignedLen === 1
        ? [
            {
              date: dates[0],
              dateLabel: formatUtcDateLabel(dates[0]),
              basketIndex: 100,
              benchmarkIndex: 100,
              drawdownPct: 0,
            },
          ]
        : [];
    return {
      primaryAsset,
      weights: normalizedWeights,
      weightsPct,
      capitalUsd: safeCapital,
      sampleDays: alignedLen,
      basketReturnPct: 0,
      benchmarkReturnPct: 0,
      alphaPct: 0,
      annualizedVolatilityPct: 0,
      sharpeRatio: 0,
      sortinoRatio: 0,
      maxDrawdownPct: 0,
      var95Pct: 0,
      var95Usd: 0,
      var99Pct: 0,
      cvar95Pct: 0,
      cvar95Usd: 0,
      backtestSeries: singlePoint,
      correlation: { labels, matrix: identityMatrix },
    };
  }

  // Compute exact daily simple returns for each asset
  const assetReturns: Record<string, number[]> = {};
  for (const sym of labels) {
    const closes = alignedCloses[sym];
    const rets: number[] = new Array(alignedLen - 1);
    for (let t = 1; t < alignedLen; t++) {
      const prev = closes[t - 1];
      const curr = closes[t];
      rets[t - 1] = prev > 0 && curr > 0 ? (curr - prev) / prev : 0;
    }
    assetReturns[sym] = rets;
  }

  // Weighted daily portfolio returns & compounded backtest curve vs 100% primary benchmark
  const numReturns = alignedLen - 1;
  const portfolioReturns: number[] = new Array(numReturns);
  const backtestSeries: PortfolioBacktestPoint[] = new Array(alignedLen);

  let basketValue = 100;
  let benchmarkValue = 100;
  let peakBasket = 100;
  let maxDrawdown = 0;

  backtestSeries[0] = {
    date: dates[0],
    dateLabel: formatUtcDateLabel(dates[0]),
    basketIndex: 100,
    benchmarkIndex: 100,
    drawdownPct: 0,
  };

  for (let t = 1; t < alignedLen; t++) {
    let rp = 0;
    for (const sym of labels) {
      const w = normalizedWeights[sym];
      if (w !== 0) {
        rp += w * assetReturns[sym][t - 1];
      }
    }
    portfolioReturns[t - 1] = rp;

    basketValue = Math.max(basketValue * (1 + rp), 0);
    const rb = assetReturns[primaryAsset][t - 1];
    benchmarkValue = Math.max(benchmarkValue * (1 + rb), 0);

    if (basketValue > peakBasket) {
      peakBasket = basketValue;
    }
    const ddPct = peakBasket > 0 ? ((basketValue - peakBasket) / peakBasket) * 100 : 0;
    if (ddPct < maxDrawdown) {
      maxDrawdown = ddPct;
    }

    backtestSeries[t] = {
      date: dates[t],
      dateLabel: formatUtcDateLabel(dates[t]),
      basketIndex: round2(basketValue),
      benchmarkIndex: round2(benchmarkValue),
      drawdownPct: round2(ddPct),
    };
  }

  const basketReturnPct = round2(basketValue - 100);
  const benchmarkReturnPct = round2(benchmarkValue - 100);
  const alphaPct = round2(basketReturnPct - benchmarkReturnPct);

  // Annualized volatility, Sharpe, and Sortino (365d crypto convention, MAR = 0)
  const meanDaily =
    portfolioReturns.reduce((acc, r) => acc + r, 0) / numReturns;

  let sumSqDiff = 0;
  let sumNegSq = 0;
  for (let i = 0; i < numReturns; i++) {
    const r = portfolioReturns[i];
    const diff = r - meanDaily;
    sumSqDiff += diff * diff;
    if (r < 0) {
      sumNegSq += r * r;
    }
  }

  const sampleVar = numReturns > 1 ? sumSqDiff / (numReturns - 1) : 0;
  const dailyStd = Math.sqrt(Math.max(sampleVar, 0));
  const downsideDev = Math.sqrt(sumNegSq / numReturns);

  const sqrt365 = Math.sqrt(365);
  const annualizedVolatilityPct = round2(dailyStd * sqrt365 * 100);

  const sharpeRatio =
    dailyStd > 1e-12 ? round2(clamp((meanDaily / dailyStd) * sqrt365, -20, 20)) : 0;

  let sortinoRatio = 0;
  if (downsideDev > 1e-12) {
    sortinoRatio = round2(clamp((meanDaily / downsideDev) * sqrt365, -25, 25));
  } else if (meanDaily > 1e-12) {
    // No negative return days in window; bound finitely for clean JSON serialization
    sortinoRatio = round2(clamp(Math.max(sharpeRatio * 1.5, 10), 0, 25));
  }

  // Historical Value-at-Risk (95%, 99%) and Conditional VaR / Expected Shortfall (95%)
  const sortedReturns = [...portfolioReturns].sort((a, b) => a - b);
  const var95Dec = quantile(sortedReturns, 0.05);
  const var99Dec = quantile(sortedReturns, 0.01);

  const tail95 = sortedReturns.filter((r) => r <= var95Dec);
  const effectiveTail = tail95.length > 0 ? tail95 : [sortedReturns[0]];
  const cvar95Dec =
    effectiveTail.reduce((acc, r) => acc + r, 0) / effectiveTail.length;

  const var95Pct = round2(var95Dec * 100);
  const var99Pct = Math.min(round2(var99Dec * 100), var95Pct);
  const cvar95Pct = Math.min(round2(cvar95Dec * 100), var95Pct);
  const var95Usd = round2(safeCapital * var95Dec);
  const cvar95Usd = Math.min(round2(safeCapital * cvar95Dec), var95Usd);

  // Exact symmetric NxN Pearson Correlation Matrix
  const m = labels.length;
  const matrix: number[][] = Array.from({ length: m }, () => new Array(m).fill(0));
  for (let i = 0; i < m; i++) {
    matrix[i][i] = 1;
    for (let j = i + 1; j < m; j++) {
      const corr = round4(
        pearsonCorrelation(assetReturns[labels[i]], assetReturns[labels[j]])
      );
      matrix[i][j] = corr;
      matrix[j][i] = corr;
    }
  }

  return {
    primaryAsset,
    weights: normalizedWeights,
    weightsPct,
    capitalUsd: safeCapital,
    sampleDays: alignedLen,
    basketReturnPct,
    benchmarkReturnPct,
    alphaPct,
    annualizedVolatilityPct,
    sharpeRatio,
    sortinoRatio,
    maxDrawdownPct: round2(maxDrawdown),
    var95Pct,
    var95Usd,
    var99Pct,
    cvar95Pct,
    cvar95Usd,
    backtestSeries,
    correlation: {
      labels,
      matrix,
    },
  };
}

export interface ClmmPositionParams {
  spotPrice: number;
  minPrice: number;
  maxPrice: number;
  capitalUsd: number;
  targetPrice: number;
}

export interface ClmmPositionValuation {
  virtualLiquidity: number;
  initialBaseAmount: number;
  initialQuoteAmount: number;
  baseAmount: number;
  quoteAmount: number;
  lpValueUsd: number;
  hodlValueUsd: number;
  ilPct: number;
}

/**
 * Exact Uniswap v3 / Raydium CLMM virtual liquidity L valuation at any price P > 0.
 * Continuous at Pa (minPrice) and Pb (maxPrice), and equals capitalUsd at spotPrice.
 */
export function computeClmmPositionValue(
  params: ClmmPositionParams
): ClmmPositionValuation {
  const { spotPrice, minPrice, maxPrice, capitalUsd, targetPrice } = params;
  const p0 = Math.max(spotPrice, 1e-12);
  const pa = Math.max(minPrice, 1e-12);
  const pb = Math.max(maxPrice, pa * (1 + 1e-6));
  const p = Math.max(targetPrice, 1e-12);
  const cap = Math.max(capitalUsd, 0);

  const sqrtP0 = Math.sqrt(p0);
  const sqrtPa = Math.sqrt(pa);
  const sqrtPb = Math.sqrt(pb);

  // Determine exact unit virtual liquidity value at entry spot p0
  let unitValAtEntry: number;
  let unitX0: number;
  let unitY0: number;
  if (p0 <= pa) {
    unitX0 = 1 / sqrtPa - 1 / sqrtPb;
    unitY0 = 0;
    unitValAtEntry = unitX0 * p0;
  } else if (p0 >= pb) {
    unitX0 = 0;
    unitY0 = sqrtPb - sqrtPa;
    unitValAtEntry = unitY0;
  } else {
    unitX0 = 1 / sqrtP0 - 1 / sqrtPb;
    unitY0 = sqrtP0 - sqrtPa;
    unitValAtEntry = unitX0 * p0 + unitY0;
  }

  const L = unitValAtEntry > 1e-15 ? cap / unitValAtEntry : 0;
  const initialBaseAmount = L * unitX0;
  const initialQuoteAmount = L * unitY0;

  // Evaluate position reserves & USD value at targetPrice p
  let baseAmount: number;
  let quoteAmount: number;
  if (p <= pa) {
    baseAmount = L * (1 / sqrtPa - 1 / sqrtPb);
    quoteAmount = 0;
  } else if (p >= pb) {
    baseAmount = 0;
    quoteAmount = L * (sqrtPb - sqrtPa);
  } else {
    const sqrtP = Math.sqrt(p);
    baseAmount = L * (1 / sqrtP - 1 / sqrtPb);
    quoteAmount = L * (sqrtP - sqrtPa);
  }

  const lpValueUsd = baseAmount * p + quoteAmount;
  const hodlValueUsd = initialBaseAmount * p + initialQuoteAmount;
  const rawIlPct = hodlValueUsd > 0 ? ((lpValueUsd - hodlValueUsd) / hodlValueUsd) * 100 : 0;
  const ilPct = Math.abs(rawIlPct) < 1e-12 ? 0 : Math.min(0, rawIlPct);

  return {
    virtualLiquidity: L,
    initialBaseAmount,
    initialQuoteAmount,
    baseAmount,
    quoteAmount,
    lpValueUsd,
    hodlValueUsd,
    ilPct,
  };
}

export interface MonteCarloFanPoint {
  day: number;
  p5: number;
  p25: number;
  p50: number;
  p75: number;
  p95: number;
}

export interface MonteCarloParams {
  candles: OhlcvCandle[];
  spotPrice: number;
  capitalUsd: number;
  rangeMinPct: number;
  rangeMaxPct: number;
  feeAprPct: number;
  horizonDays?: number;
  paths?: number;
  seed?: number;
}

export interface MonteCarloResult {
  method: "block-bootstrap" | "gbm-fallback";
  seed: number;
  paths: number;
  horizonDays: number;
  spotPrice: number;
  minPrice: number;
  maxPrice: number;
  empiricalDailyVolPct: number;
  fanChart: MonteCarloFanPoint[];
  probStayInRangePct: number;
  probTouchLowerPct: number;
  probTouchUpperPct: number;
  avgDaysInRange: number;
  expectedInRangeTimePct: number;
  expectedFeesUsd: number;
  expectedLpNetUsd: number;
  p5LpNetUsd: number;
  p50LpNetUsd: number;
  p95LpNetUsd: number;
  expectedLpFinalUsd: number;
  expectedHodlNetUsd: number;
}

/**
 * Deterministic 1,000-path Monte Carlo CLMM & Barrier Simulation.
 * Uses Mulberry32 seeded PRNG + 3-day circular Block Bootstrap over real CoinGecko
 * empirical log returns (preserving fat tails & volatility clustering), falling back
 * to empirical-sigma GBM only when <8 valid daily candles exist.
 */
export function runMonteCarloSimulation(
  params: MonteCarloParams
): MonteCarloResult {
  const {
    candles,
    spotPrice: rawSpot,
    capitalUsd: rawCapital,
    rangeMinPct,
    rangeMaxPct,
    feeAprPct,
  } = params;

  const horizonDays = Math.max(1, Math.min(365, Math.round(params.horizonDays ?? 30)));
  const paths = Math.max(50, Math.min(10_000, Math.round(params.paths ?? 1000)));
  const seed = params.seed ?? 42;

  const validCandles = [...(candles || [])]
    .filter((c) => Number.isFinite(c.close) && c.close > 0)
    .sort((a, b) => a.timestamp - b.timestamp);

  // Detect sub-daily candles (e.g. 4h fallback for newly launched long-tail pools)
  // so Monte Carlo daily volatility & block-bootstrap NEVER understate 30d vol by sqrt(barsPerDay).
  const rawDeltasSec: number[] = [];
  for (let i = 1; i < validCandles.length; i++) {
    const tPrev =
      validCandles[i - 1].timestamp > 1e12
        ? validCandles[i - 1].timestamp / 1000
        : validCandles[i - 1].timestamp;
    const tCurr =
      validCandles[i].timestamp > 1e12
        ? validCandles[i].timestamp / 1000
        : validCandles[i].timestamp;
    const dt = tCurr - tPrev;
    if (Number.isFinite(dt) && dt > 0) {
      rawDeltasSec.push(dt);
    }
  }
  rawDeltasSec.sort((a, b) => a - b);
  const medianDeltaSec =
    rawDeltasSec.length > 0 ? rawDeltasSec[Math.floor(rawDeltasSec.length / 2)] : 86_400;
  const isSubDailySeries = medianDeltaSec >= 60 && medianDeltaSec < 18 * 3_600;

  let dailyCandles = validCandles;
  let barsPerDayScale = 1;
  if (isSubDailySeries) {
    const byUtcDay = new Map<string, OhlcvCandle>();
    for (const c of validCandles) {
      const key = toUtcDayKey(c.timestamp);
      if (!key) continue;
      const prev = byUtcDay.get(key);
      if (!prev || c.timestamp >= prev.timestamp) {
        byUtcDay.set(key, c);
      }
    }
    const collapsed = Array.from(byUtcDay.values()).sort(
      (a, b) => a.timestamp - b.timestamp
    );
    if (collapsed.length >= 3) {
      dailyCandles = collapsed;
    } else {
      barsPerDayScale = clamp(86_400 / medianDeltaSec, 1, 24);
    }
  }

  const spotPrice =
    Number.isFinite(rawSpot) && rawSpot > 0
      ? rawSpot
      : validCandles[validCandles.length - 1]?.close || 1;
  const capitalUsd = Number.isFinite(rawCapital) && rawCapital > 0 ? rawCapital : 0;

  const minPrice = Math.max(spotPrice * (1 + rangeMinPct / 100), spotPrice * 0.001);
  const maxPrice = Math.max(spotPrice * (1 + rangeMaxPct / 100), minPrice * 1.001);

  // Extract empirical daily log returns
  const logReturns: number[] = [];
  for (let i = 1; i < dailyCandles.length; i++) {
    const prev = dailyCandles[i - 1].close;
    const curr = dailyCandles[i].close;
    if (prev > 0 && curr > 0) {
      logReturns.push(Math.log(curr / prev));
    }
  }

  // Empirical daily volatility
  let meanLogRet = 0;
  let sigmaLogRet = 0.04; // sensible fallback daily vol (~4%) when <2 returns exist
  if (logReturns.length >= 2) {
    meanLogRet = (logReturns.reduce((s, r) => s + r, 0) / logReturns.length) * barsPerDayScale;
    const rawMean = logReturns.reduce((s, r) => s + r, 0) / logReturns.length;
    const sumSq = logReturns.reduce((s, r) => s + (r - rawMean) ** 2, 0);
    sigmaLogRet =
      Math.sqrt(Math.max(sumSq / (logReturns.length - 1), 1e-10)) *
      Math.sqrt(barsPerDayScale);
  }

  const useBootstrap =
    barsPerDayScale === 1 && dailyCandles.length >= 8 && logReturns.length >= 7;
  const method: MonteCarloResult["method"] = useBootstrap
    ? "block-bootstrap"
    : "gbm-fallback";

  const rng = mulberry32(seed);
  const blockSize = 3;
  const gbmSigma = clamp(sigmaLogRet, 0.002, 0.35);
  // meanLogRet is ALREADY the empirical mean of log(P_t / P_{t-1}) = mu - 0.5*sigma^2; do NOT double-subtract Itô drift!
  const gbmDrift = clamp(meanLogRet, -0.05, 0.05);

  // Pre-compute CLMM entry reserves & virtual liquidity L once
  const entryPosition = computeClmmPositionValue({
    spotPrice,
    minPrice,
    maxPrice,
    capitalUsd,
    targetPrice: spotPrice,
  });
  const L = entryPosition.virtualLiquidity;
  const x0 = entryPosition.initialBaseAmount;
  const y0 = entryPosition.initialQuoteAmount;
  const sqrtPa = Math.sqrt(minPrice);
  const sqrtPb = Math.sqrt(maxPrice);
  const xAllBelow = L * (1 / sqrtPa - 1 / sqrtPb);
  const yAllAbove = L * (sqrtPb - sqrtPa);

  // Daily fee accrual strictly on days where simulated price stays inside [minPrice, maxPrice]
  const safeFeeApr = Number.isFinite(feeAprPct) && feeAprPct > 0 ? feeAprPct : 0;
  const dailyFeeUsd = (capitalUsd * (safeFeeApr / 100)) / 365;

  // Store price trajectories by day for fan chart percentiles
  const dayPrices: Float64Array[] = Array.from(
    { length: horizonDays + 1 },
    () => new Float64Array(paths)
  );
  const lpNetPnls = new Float64Array(paths);
  const hodlNetPnls = new Float64Array(paths);

  let stayInRangeCount = 0;
  let touchLowerCount = 0;
  let touchUpperCount = 0;
  let totalInRangeDays = 0;
  let sumLpNet = 0;
  let sumHodlNet = 0;
  let sumFees = 0;

  // Box-Muller Gaussian generator for <8-candle fallback
  let spareGaussian: number | null = null;
  const nextGaussian = (): number => {
    if (spareGaussian !== null) {
      const z = spareGaussian;
      spareGaussian = null;
      return z;
    }
    const u1 = Math.max(rng(), 1e-12);
    const u2 = rng();
    const r = Math.sqrt(-2 * Math.log(u1));
    const theta = 2 * Math.PI * u2;
    spareGaussian = r * Math.sin(theta);
    return r * Math.cos(theta);
  };

  const nRet = logReturns.length;
  const maxSimPrice = Math.min(1e150, Math.max(spotPrice * 1e12, 1e18));

  for (let p = 0; p < paths; p++) {
    let price = spotPrice;
    dayPrices[0][p] = spotPrice;

    let touchedLower = false;
    let touchedUpper = false;
    let inRangeDays = 0;

    if (useBootstrap) {
      // 3-day circular block bootstrap preserving fat tails & volatility clustering
      // RNG consumption is independent of rangeMinPct/rangeMaxPct (Common Random Numbers)
      let day = 1;
      while (day <= horizonDays) {
        const startIdx = Math.floor(rng() * nRet);
        for (let k = 0; k < blockSize && day <= horizonDays; k++, day++) {
          const r = clamp(logReturns[(startIdx + k) % nRet], -30, 30);
          price = clamp(price * Math.exp(r), 1e-12, maxSimPrice);
          dayPrices[day][p] = price;

          if (price <= minPrice) touchedLower = true;
          if (price >= maxPrice) touchedUpper = true;
          if (price >= minPrice && price <= maxPrice) inRangeDays += 1;
        }
      }
    } else {
      // Empirical-sigma Geometric Brownian Motion fallback (<8 candles)
      for (let day = 1; day <= horizonDays; day++) {
        const z = nextGaussian();
        const step = clamp(gbmDrift + gbmSigma * z, -30, 30);
        price = clamp(price * Math.exp(step), 1e-12, maxSimPrice);
        dayPrices[day][p] = price;

        if (price <= minPrice) touchedLower = true;
        if (price >= maxPrice) touchedUpper = true;
        if (price >= minPrice && price <= maxPrice) inRangeDays += 1;
      }
    }

    if (touchedLower) touchLowerCount += 1;
    if (touchedUpper) touchUpperCount += 1;
    // True barrier survival: stayed strictly inside [minPrice, maxPrice] without breaching either bound
    if (!touchedLower && !touchedUpper) stayInRangeCount += 1;
    totalInRangeDays += inRangeDays;

    // Terminal exact CLMM position valuation
    let lpTerminalValue: number;
    if (price <= minPrice) {
      lpTerminalValue = xAllBelow * price;
    } else if (price >= maxPrice) {
      lpTerminalValue = yAllAbove;
    } else {
      const sqrtP = Math.sqrt(price);
      const x = L * (1 / sqrtP - 1 / sqrtPb);
      const y = L * (sqrtP - sqrtPa);
      lpTerminalValue = x * price + y;
    }

    const accruedFees = inRangeDays * dailyFeeUsd;
    const lpNet = lpTerminalValue + accruedFees - capitalUsd;
    const hodlNet = x0 * price + y0 - capitalUsd;

    lpNetPnls[p] = lpNet;
    hodlNetPnls[p] = hodlNet;
    sumLpNet += lpNet;
    sumHodlNet += hodlNet;
    sumFees += accruedFees;
  }

  // Construct daily fan chart quantiles (p5, p25, p50, p75, p95)
  const fanChart: MonteCarloFanPoint[] = new Array(horizonDays + 1);
  for (let d = 0; d <= horizonDays; d++) {
    const sorted = Array.from(dayPrices[d]).sort((a, b) => a - b);
    fanChart[d] = {
      day: d,
      p5: roundPrice(quantile(sorted, 0.05)),
      p25: roundPrice(quantile(sorted, 0.25)),
      p50: roundPrice(quantile(sorted, 0.5)),
      p75: roundPrice(quantile(sorted, 0.75)),
      p95: roundPrice(quantile(sorted, 0.95)),
    };
  }

  const sortedLpNet = Array.from(lpNetPnls).sort((a, b) => a - b);
  const expectedLpNetUsd = round2(sumLpNet / paths);
  const expectedHodlNetUsd = round2(sumHodlNet / paths);
  const expectedFeesUsd = round2(sumFees / paths);

  return {
    method,
    seed,
    paths,
    horizonDays,
    spotPrice: roundPrice(spotPrice),
    minPrice: roundPrice(minPrice),
    maxPrice: roundPrice(maxPrice),
    empiricalDailyVolPct: round2(sigmaLogRet * 100),
    fanChart,
    probStayInRangePct: round2((stayInRangeCount / paths) * 100),
    probTouchLowerPct: round2((touchLowerCount / paths) * 100),
    probTouchUpperPct: round2((touchUpperCount / paths) * 100),
    avgDaysInRange: round2(totalInRangeDays / paths),
    expectedInRangeTimePct: round2((totalInRangeDays / (paths * horizonDays)) * 100),
    expectedFeesUsd,
    expectedLpNetUsd,
    p5LpNetUsd: round2(quantile(sortedLpNet, 0.05)),
    p50LpNetUsd: round2(quantile(sortedLpNet, 0.5)),
    p95LpNetUsd: round2(quantile(sortedLpNet, 0.95)),
    expectedLpFinalUsd: round2(capitalUsd + expectedLpNetUsd),
    expectedHodlNetUsd,
  };
}
