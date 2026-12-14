import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clearCoinGeckoCachesForTest, fetchPoolOhlcv90d } from "@/lib/coingecko";
import { evaluateSafeFormula } from "@/lib/genui-engine";
import {
  evaluateHistoricalBacktest,
  type HistoricalBacktestStrategy,
  type HistoricalCandlePoint,
  type HistoricalGoldPoint,
} from "@/lib/genui/historical-backtest";
import { computeVolatilityFromCandles } from "@/lib/genui/tools";
import { computeBasketBacktest, computeLpSimulation } from "@/lib/quant";
import {
  alignMultiAssetCandles,
  computeClmmPositionValue,
  computeProPortfolioAnalytics,
  runMonteCarloSimulation,
} from "@/lib/quant-pro";
import { SOL_MINT, USDC_MINT } from "@/lib/solana-onchain";
import type { OhlcvCandle, SolanaPool } from "@/lib/types";

const BASE_TS = 1_730_000_000; // Unix seconds

const arbPositivePrice = fc.oneof(
  fc.double({ min: 1e-5, max: 0.01, noNaN: true, noDefaultInfinity: true }),
  fc.double({ min: 0.01, max: 500, noNaN: true, noDefaultInfinity: true }),
  fc.double({ min: 500, max: 100_000, noNaN: true, noDefaultInfinity: true }),
);

function buildCandlesFromReturns(
  startPrice: number,
  logReturns: number[],
  stepSec: number,
  withWicks: boolean,
  wickAmp: number,
): HistoricalCandlePoint[] {
  const out: HistoricalCandlePoint[] = [];
  let p = startPrice;
  for (let i = 0; i <= logReturns.length; i += 1) {
    if (i > 0) {
      p = Math.max(1e-7, Math.min(1e7, p * Math.exp(logReturns[i - 1])));
    }
    const t = BASE_TS + i * stepSec;
    const h = withWicks ? p * (1 + wickAmp) : undefined;
    const l = withWicks ? Math.max(1e-8, p * (1 - Math.min(wickAmp, 0.5))) : undefined;
    out.push({
      t,
      d: `D${i}`,
      c: p,
      ...(h !== undefined && l !== undefined ? { h, l } : {}),
    });
  }
  return out;
}

function toOhlcvCandles(points: HistoricalCandlePoint[]): OhlcvCandle[] {
  return points.map((pt) => ({
    timestamp: pt.t,
    dateLabel: pt.d,
    open: pt.c,
    high: pt.h ?? pt.c * 1.01,
    low: pt.l ?? Math.max(1e-8, pt.c * 0.99),
    close: pt.c,
    volume: 100_000,
  }));
}

const arbCandleSeries = fc
  .tuple(
    arbPositivePrice,
    fc.array(fc.double({ min: -0.35, max: 0.35, noNaN: true, noDefaultInfinity: true }), {
      minLength: 2,
      maxLength: 90,
    }),
    fc.constantFrom<"day" | "hour">("day", "hour"),
    fc.boolean(),
    fc.double({ min: 0, max: 0.15, noNaN: true, noDefaultInfinity: true }),
  )
  .map(([startPrice, rets, cadence, withWicks, wickAmp]) => {
    const stepSec = cadence === "day" ? 86_400 : 14_400;
    return {
      cadence,
      stepSec,
      candles: buildCandlesFromReturns(startPrice, rets, stepSec, withWicks, wickAmp),
    };
  });

const SAMPLE_POOL: SolanaPool = {
  address: "HJPjoWUrhoZzkNfRpHuieeFk9WcZWjwy6PBjZ81ngndJ",
  name: "SOL / USDC",
  baseSymbol: "SOL",
  quoteSymbol: "USDC",
  baseMint: SOL_MINT,
  quoteMint: USDC_MINT,
  dexId: "orca",
  dexName: "Orca",
  priceUsd: 150,
  priceChange24h: 0,
  volume24hUsd: 40_000_000,
  reserveUsd: 15_000_000,
  buys24h: 8_000,
  sells24h: 7_500,
  feeTierBps: 25,
  estimatedBaseApr: 45,
  fdvUsd: 50_000_000_000,
  poolCreatedAt: "2024-01-01T00:00:00Z",
  healthScore: 95,
  healthLabel: "Strong",
  isSolPaired: false,
  geckoTerminalUrl: "https://www.geckoterminal.com/solana/pools/test",
  jupiterSwapUrl: "https://jup.ag/swap/USDC-SOL",
};

// Recursive AST Expression Arbitrary for Zero-eval Formula Evaluator fuzzing
const arbVarName = fc.constantFrom("a", "b", "c", "x", "y", "zero", "neg", "huge", "tiny");
const arbExtremeNum = fc.oneof(
  fc.constantFrom(0, -0, 1, -1, 0.5, -0.5, 1e-12, -1e-12, 1e-150, 1e12, -1e12, 1e150, -1e150, 1e308, -1e308),
  fc.double({ min: -1e6, max: 1e6, noNaN: true, noDefaultInfinity: true }),
);

const arbFormulaExpr: fc.Arbitrary<string> = fc.letrec((tie) => ({
  expr: fc.oneof(
    { depthSize: "small", withCrossShrink: true },
    arbVarName,
    fc.double({ min: 0, max: 1000, noNaN: true, noDefaultInfinity: true }).map((n) => Number(n.toFixed(4)).toString()),
    fc.tuple(fc.constantFrom("-", "+", "!"), tie("expr")).map(([op, e]) => `(${op}${e})`),
    fc
      .tuple(
        tie("expr"),
        fc.constantFrom("+", "-", "*", "/", "%", "^", "<", "<=", ">", ">=", "==", "!=", "&&", "||"),
        tie("expr"),
      )
      .map(([l, op, r]) => `(${l} ${op} ${r})`),
    fc.tuple(tie("expr"), tie("expr"), tie("expr")).map(([c, a, b]) => `(${c} ? ${a} : ${b})`),
    fc
      .tuple(fc.constantFrom("abs", "sqrt", "floor", "ceil", "round", "log", "exp"), tie("expr"))
      .map(([fn, a]) => `${fn}(${a})`),
    fc
      .tuple(fc.constantFrom("min", "max", "pow", "pct", "safeDiv"), tie("expr"), tie("expr"))
      .map(([fn, a, b]) => `${fn}(${a}, ${b})`),
    fc
      .tuple(fc.constantFrom("clamp", "if", "safeDiv"), tie("expr"), tie("expr"), tie("expr"))
      .map(([fn, a, b, c]) => `${fn}(${a}, ${b}, ${c})`),
  ),
})).expr;

describe("Layer 2 PBT — AST Engine, Historical Backtest & Quant Invariants", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    clearCoinGeckoCachesForTest();
  });

  // =========================================================================
  // 2.1 Historical Backtest (90d daily & 4h long-tail)
  // =========================================================================
  it("PBT-2.1a: evaluateHistoricalBacktest satisfies inRangePct in [0,100], maxDrawdownPct <= 0, final >= 0, 0 NaN across all strategies & cadences", () => {
    fc.assert(
      fc.property(
        arbCandleSeries,
        fc.constantFrom<HistoricalBacktestStrategy>("clmm-lp", "spot-lp-hedge", "dca", "wallet-rebalance"),
        fc.integer({ min: 100, max: 1_000_000 }),
        fc.integer({ min: 5, max: 75 }),
        fc.integer({ min: 5, max: 120 }),
        fc.integer({ min: 5, max: 200 }),
        fc.integer({ min: 0, max: 100 }),
        fc.boolean(),
        ({ candles }, strategy, capitalUsd, lowerRangePct, upperRangePct, baseAprPct, lpAllocPct, withGold) => {
          const goldCandles: HistoricalGoldPoint[] | undefined = withGold
            ? candles.map((c, idx) => ({ t: c.t, c: 2_800 * (1 + 0.001 * Math.sin(idx)) }))
            : undefined;

          const res = evaluateHistoricalBacktest(
            {
              type: "historical-backtest",
              title: "PBT Backtest",
              strategy,
              symbol: "SOL",
              capitalVar: "capitalUsd",
              lowerRangeVar: "lowerRangePct",
              upperRangeVar: "upperRangePct",
              baseAprVar: "baseAprPct",
              lpWeightVar: "lpAllocPct",
              candles,
              ...(goldCandles ? { goldCandles } : {}),
            },
            {
              capitalUsd,
              lowerRangePct,
              upperRangePct,
              baseAprPct,
              lpAllocPct,
            },
          );

          expect(Number.isFinite(res.inRangePct)).toBe(true);
          expect(res.inRangePct).toBeGreaterThanOrEqual(0);
          expect(res.inRangePct).toBeLessThanOrEqual(100);

          expect(Number.isFinite(res.maxDrawdownPct)).toBe(true);
          expect(res.maxDrawdownPct).toBeLessThanOrEqual(0);
          expect(Number.isFinite(res.benchmarkMaxDrawdownPct)).toBe(true);
          expect(res.benchmarkMaxDrawdownPct).toBeLessThanOrEqual(0);

          expect(Number.isFinite(res.finalStrategyUsd)).toBe(true);
          expect(res.finalStrategyUsd).toBeGreaterThanOrEqual(0);
          expect(Number.isFinite(res.finalBenchmarkUsd)).toBe(true);
          expect(res.finalBenchmarkUsd).toBeGreaterThanOrEqual(0);

          expect(Number.isFinite(res.totalFeesUsd)).toBe(true);
          expect(res.totalFeesUsd).toBeGreaterThanOrEqual(0);
          expect(Number.isFinite(res.netReturnUsd)).toBe(true);
          expect(Number.isFinite(res.netReturnPct)).toBe(true);
          expect(Number.isFinite(res.alphaVsHodlUsd)).toBe(true);

          for (const pt of res.points) {
            expect(Number.isFinite(pt.price)).toBe(true);
            expect(Number.isFinite(pt.strategyUsd)).toBe(true);
            expect(Number.isFinite(pt.benchmarkUsd)).toBe(true);
            expect(pt.strategyUsd).toBeGreaterThanOrEqual(0);
            expect(pt.benchmarkUsd).toBeGreaterThanOrEqual(0);
          }
        },
      ),
      { seed: 2026121201, numRuns: 200 },
    );
  });

  it("PBT-2.1b: 4h candles NEVER inflate LP fees compared to daily candles over the same elapsed time span", () => {
    fc.assert(
      fc.property(
        arbPositivePrice,
        fc.integer({ min: 2, max: 15 }),
        fc.integer({ min: 500, max: 500_000 }),
        fc.integer({ min: 10, max: 50 }),
        fc.integer({ min: 10, max: 180 }),
        (spotPrice, elapsedDays, capitalUsd, rangePct, baseAprPct) => {
          // Flat in-range price path over exact `elapsedDays` calendar days:
          // - Daily: elapsedDays + 1 bars spaced 86400s apart
          // - 4h: 6 * elapsedDays + 1 bars spaced 14400s apart (test BOTH ascending & descending CoinGecko API order!)
          const dailyCandles: HistoricalCandlePoint[] = Array.from({ length: elapsedDays + 1 }, (_, i) => ({
            t: BASE_TS + i * 86_400,
            d: `D${i}`,
            c: spotPrice,
          }));
          const fourHourCandles: HistoricalCandlePoint[] = Array.from({ length: elapsedDays * 6 + 1 }, (_, i) => ({
            t: BASE_TS + i * 14_400,
            d: `H${i}`,
            c: spotPrice,
          }));
          const fourHourDesc = [...fourHourCandles].reverse();

          const resDay = evaluateHistoricalBacktest(
            {
              type: "historical-backtest",
              title: "Day",
              strategy: "clmm-lp",
              symbol: "SOL",
              capitalVar: "capitalUsd",
              rangeVar: "rangePct",
              baseAprVar: "baseAprPct",
              candles: dailyCandles,
            },
            { capitalUsd, rangePct, baseAprPct },
          );
          const res4h = evaluateHistoricalBacktest(
            {
              type: "historical-backtest",
              title: "4h",
              strategy: "clmm-lp",
              symbol: "SOL",
              capitalVar: "capitalUsd",
              rangeVar: "rangePct",
              baseAprVar: "baseAprPct",
              candles: fourHourCandles,
            },
            { capitalUsd, rangePct, baseAprPct },
          );
          const res4hDesc = evaluateHistoricalBacktest(
            {
              type: "historical-backtest",
              title: "4h desc",
              strategy: "clmm-lp",
              symbol: "SOL",
              capitalVar: "capitalUsd",
              rangeVar: "rangePct",
              baseAprVar: "baseAprPct",
              candles: fourHourDesc,
            },
            { capitalUsd, rangePct, baseAprPct },
          );

          // 4h totalFeesUsd (asc AND desc!) MUST match daily totalFeesUsd (never 6x inflated!)
          expect(Math.abs(res4h.totalFeesUsd - resDay.totalFeesUsd)).toBeLessThanOrEqual(0.05);
          expect(Math.abs(res4hDesc.totalFeesUsd - resDay.totalFeesUsd)).toBeLessThanOrEqual(0.05);
          expect(res4h.totalFeesUsd).toBeLessThanOrEqual(resDay.totalFeesUsd + 0.05);
        },
      ),
      { seed: 2026121202, numRuns: 150 },
    );

    // Volatile random 4h series vs equivalent daily sub-series: 4h MUST NEVER accrue >1.25x daily max-in-range fees
    fc.assert(
      fc.property(
        arbPositivePrice,
        fc.array(fc.double({ min: -0.05, max: 0.05, noNaN: true, noDefaultInfinity: true }), {
          minLength: 24,
          maxLength: 72,
        }),
        fc.integer({ min: 500, max: 200_000 }),
        fc.integer({ min: 15, max: 60 }),
        fc.integer({ min: 10, max: 180 }),
        (spotPrice, stepRets, capitalUsd, rangePct, baseAprPct) => {
          const candles4h = buildCandlesFromReturns(spotPrice, stepRets, 14_400, false, 0);
          const elapsedDays = stepRets.length / 6;
          const res4h = evaluateHistoricalBacktest(
            {
              type: "historical-backtest",
              title: "4h volatile",
              strategy: "clmm-lp",
              symbol: "SOL",
              capitalVar: "capitalUsd",
              rangeVar: "rangePct",
              baseAprVar: "baseAprPct",
              candles: candles4h,
            },
            { capitalUsd, rangePct, baseAprPct },
          );
          // Upper bound: 100% in-range daily candles over the same elapsed calendar days
          const fullInRangeDaily: HistoricalCandlePoint[] = Array.from(
            { length: Math.ceil(elapsedDays) + 1 },
            (_, i) => ({ t: BASE_TS + i * 86_400, d: `D${i}`, c: spotPrice }),
          );
          const maxPossibleDaily = evaluateHistoricalBacktest(
            {
              type: "historical-backtest",
              title: "Daily cap",
              strategy: "clmm-lp",
              symbol: "SOL",
              capitalVar: "capitalUsd",
              rangeVar: "rangePct",
              baseAprVar: "baseAprPct",
              candles: fullInRangeDaily,
            },
            { capitalUsd, rangePct, baseAprPct },
          );
          expect(res4h.totalFeesUsd).toBeLessThanOrEqual(maxPossibleDaily.totalFeesUsd + 0.05);
        },
      ),
      { seed: 2026121212, numRuns: 100 },
    );
  });

  it("PBT-2.1c: < 3 candles NEVER synthesize fake sine-wave candles (evaluateHistoricalBacktest, computeBasketBacktest, fetchPoolOhlcv90d)", async () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            t: fc.integer({ min: BASE_TS, max: BASE_TS + 1_000_000 }),
            d: fc.constant("D0"),
            c: arbPositivePrice,
          }),
          { minLength: 0, maxLength: 2 },
        ),
        (shortCandles) => {
          const bt = evaluateHistoricalBacktest(
            {
              type: "historical-backtest",
              title: "Short",
              strategy: "clmm-lp",
              symbol: "SOL",
              candles: shortCandles,
            },
            { capitalUsd: 1000, rangePct: 20, baseAprPct: 40 },
          );
          if (shortCandles.length < 2) {
            expect(bt.points).toEqual([]);
            expect(bt.finalStrategyUsd).toBe(0);
          } else {
            expect(bt.points.length).toBe(2);
          }

          const basket = computeBasketBacktest({
            candles: toOhlcvCandles(shortCandles),
            activeWeightPct: 50,
            goldWeightPct: 25,
            usdcWeightPct: 25,
          });
          expect(basket.series.length).toBeLessThanOrEqual(shortCandles.length);
          if (shortCandles.length < 2) {
            expect(basket.series).toEqual([]);
          }
        },
      ),
      { seed: 2026121203, numRuns: 100 },
    );

    // Verify fetchPoolOhlcv90d with <3 upstream bars NEVER synthesizes fake sine-wave candles
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 0, max: 2 }),
        arbPositivePrice,
        async (rawLen, price) => {
          clearCoinGeckoCachesForTest();
          const rawRows = Array.from({ length: rawLen }, (_, i) => [
            (Math.floor(Date.now() / 86_400_000) - i - 1) * 86_400,
            price,
            price * 1.01,
            price * 0.99,
            price,
            1000,
          ]);
          vi.spyOn(globalThis, "fetch").mockResolvedValue(
            new Response(
              JSON.stringify({ meta: { base: { address: SOL_MINT }, quote: { address: USDC_MINT } }, data: { attributes: { ohlcv_list: rawRows } } }),
              { status: 200, headers: { "content-type": "application/json" } },
            ),
          );

          const address = `PoolShort_${rawLen}_${price.toFixed(6)}`;
          const res = await fetchPoolOhlcv90d(address, { address, baseMint: SOL_MINT, quoteMint: USDC_MINT }, true);
          expect(res.unavailableReason).toBe("short-history");
          expect(res.candles).toEqual([]);
          expect(res.source).toBe("fallback");
        },
      ),
      { seed: 2026121204, numRuns: 30 },
    );
  });

  // =========================================================================
  // 2.2 Volatility, Portfolio Analytics, CLMM Valuation & Monte Carlo
  // =========================================================================
  it("PBT-2.2a: Volatility & Portfolio Analytics produce finite sigmaAnnual >= 0, maxDrawdown <= 0, valid correlation matrix", () => {
    fc.assert(
      fc.property(
        arbCandleSeries,
        arbPositivePrice,
        ({ candles }, fallbackSpot) => {
          const vol = computeVolatilityFromCandles(
            "pool_test",
            fallbackSpot,
            candles.map((c) => ({ close: c.c, timestamp: c.t })),
            "coingecko-pro",
          );
          expect(Number.isFinite(vol.sigmaAnnualPct)).toBe(true);
          expect(vol.sigmaAnnualPct).toBeGreaterThanOrEqual(0);
          expect(Number.isFinite(vol.sigmaDailyPct)).toBe(true);
          expect(vol.sigmaDailyPct).toBeGreaterThanOrEqual(0);
          expect(Number.isFinite(vol.maxDrawdown90dPct)).toBe(true);
          expect(vol.maxDrawdown90dPct).toBeLessThanOrEqual(0);
          expect(vol.low30d).toBeLessThanOrEqual(vol.high30d + 1e-12);
          expect(Number.isFinite(vol.var95Pct)).toBe(true);
        },
      ),
      { seed: 2026121205, numRuns: 150 },
    );

    // 4h candles MUST scale volatility by sqrt(6) vs treating identical closes as daily (never understated!)
    fc.assert(
      fc.property(
        arbPositivePrice,
        fc.array(fc.double({ min: -0.06, max: 0.06, noNaN: true, noDefaultInfinity: true }), {
          minLength: 12,
          maxLength: 48,
        }),
        (startPrice, rets) => {
          const bars4h = buildCandlesFromReturns(startPrice, rets, 14_400, false, 0);
          const barsDaily = bars4h.map((b, i) => ({ close: b.c, timestamp: BASE_TS + i * 86_400 }));
          const vol4h = computeVolatilityFromCandles(
            "pool_4h",
            startPrice,
            bars4h.map((b) => ({ close: b.c, timestamp: b.t })),
            "coingecko-pro",
          );
          const vol4hDesc = computeVolatilityFromCandles(
            "pool_4h_desc",
            startPrice,
            [...bars4h].reverse().map((b) => ({ close: b.c, timestamp: b.t })),
            "coingecko-pro",
          );
          const volDay = computeVolatilityFromCandles("pool_d", startPrice, barsDaily, "coingecko-pro");
          expect(vol4h.sigmaAnnualPct).toBeGreaterThanOrEqual(volDay.sigmaAnnualPct * 2.0 - 0.5);
          expect(vol4hDesc.sigmaAnnualPct).toBe(vol4h.sigmaAnnualPct);
        },
      ),
      { seed: 2026121213, numRuns: 80 },
    );

    // Multi-asset portfolio analytics
    fc.assert(
      fc.property(
        fc.integer({ min: 3, max: 45 }),
        fc.double({ min: 100, max: 100_000, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 0.01, max: 1, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 0.01, max: 1, noNaN: true, noDefaultInfinity: true }),
        fc.array(fc.double({ min: -0.25, max: 0.25, noNaN: true, noDefaultInfinity: true }), { minLength: 45, maxLength: 45 }),
        fc.array(fc.double({ min: -0.1, max: 0.1, noNaN: true, noDefaultInfinity: true }), { minLength: 45, maxLength: 45 }),
        (days, capitalUsd, wA, wB, retA, retB) => {
          const cA = toOhlcvCandles(buildCandlesFromReturns(100, retA.slice(0, days - 1), 86_400, false, 0));
          const cB = toOhlcvCandles(buildCandlesFromReturns(3_000, retB.slice(0, days - 1), 86_400, false, 0));
          const aligned = alignMultiAssetCandles({ SOL: cA, PAXG: cB });
          const analytics = computeProPortfolioAnalytics({
            alignedCloses: aligned.alignedCloses,
            weights: { SOL: wA, PAXG: wB },
            dates: aligned.dates,
            capitalUsd,
            primaryAsset: "SOL",
          });

          expect(Number.isFinite(analytics.annualizedVolatilityPct)).toBe(true);
          expect(analytics.annualizedVolatilityPct).toBeGreaterThanOrEqual(0);
          expect(analytics.maxDrawdownPct).toBeLessThanOrEqual(0);
          expect(analytics.var99Pct).toBeLessThanOrEqual(analytics.var95Pct + 1e-9);
          expect(analytics.cvar95Pct).toBeLessThanOrEqual(analytics.var95Pct + 1e-9);

          const m = analytics.correlation.matrix;
          for (let i = 0; i < m.length; i += 1) {
            const series = i === 0 ? cA : cB;
            const returns = series.slice(1).map((c, j) => c.close / series[j].close - 1);
            if (Math.max(...returns) - Math.min(...returns) > 1e-12) expect(m[i][i]).toBe(1);
            if (m[i][i] == null) expect(Math.max(...returns) - Math.min(...returns)).toBeLessThan(1e-12);
            for (let j = 0; j < m.length; j += 1) {
              expect(m[i][j]).toBe(m[j][i]);
              if (m[i][i] == null || m[j][j] == null) { expect(m[i][j]).toBeNull(); continue; }
              expect(m[i][j]).toBeGreaterThanOrEqual(-1);
              expect(m[i][j]).toBeLessThanOrEqual(1);
            }
          }
        },
      ),
      { seed: 2026121206, numRuns: 100 },
    );
  });

  it("PBT-2.2b: Monte Carlo fanChart quantiles are strictly monotonic p5 <= p25 <= p50 <= p75 <= p95 and sigma >= 0 finite", () => {
    fc.assert(
      fc.property(
        arbCandleSeries,
        fc.double({ min: 100, max: 500_000, noNaN: true, noDefaultInfinity: true }),
        fc.integer({ min: -60, max: -5 }),
        fc.integer({ min: 5, max: 120 }),
        fc.double({ min: 0, max: 200, noNaN: true, noDefaultInfinity: true }),
        fc.integer({ min: 3, max: 30 }),
        fc.integer({ min: 1, max: 100_000 }),
        ({ candles }, capitalUsd, rangeMinPct, rangeMaxPct, feeAprPct, horizonDays, seed) => {
          const ohlcv = toOhlcvCandles(candles);
          const spotPrice = ohlcv[ohlcv.length - 1].close;
          const mc = runMonteCarloSimulation({
            candles: ohlcv,
            spotPrice,
            capitalUsd,
            rangeMinPct,
            rangeMaxPct,
            feeAprPct,
            horizonDays,
            paths: 120,
            seed,
          });

          expect(Number.isFinite(mc.empiricalDailyVolPct)).toBe(true);
          expect(mc.empiricalDailyVolPct).toBeGreaterThanOrEqual(0);
          expect(mc.probStayInRangePct).toBeGreaterThanOrEqual(0);
          expect(mc.probStayInRangePct).toBeLessThanOrEqual(100);
          expect(mc.probTouchLowerPct).toBeGreaterThanOrEqual(0);
          expect(mc.probTouchLowerPct).toBeLessThanOrEqual(100);
          expect(mc.probTouchUpperPct).toBeGreaterThanOrEqual(0);
          expect(mc.probTouchUpperPct).toBeLessThanOrEqual(100);
          expect(mc.expectedInRangeTimePct).toBeGreaterThanOrEqual(0);
          expect(mc.expectedInRangeTimePct).toBeLessThanOrEqual(100);

          expect(mc.p5LpNetUsd).toBeLessThanOrEqual(mc.p50LpNetUsd);
          expect(mc.p50LpNetUsd).toBeLessThanOrEqual(mc.p95LpNetUsd);

          expect(mc.fanChart.length).toBe(horizonDays + 1);
          for (const pt of mc.fanChart) {
            expect(Number.isFinite(pt.p5)).toBe(true);
            expect(Number.isFinite(pt.p95)).toBe(true);
            expect(pt.p5).toBeGreaterThan(0);
            expect(pt.p5).toBeLessThanOrEqual(pt.p25);
            expect(pt.p25).toBeLessThanOrEqual(pt.p50);
            expect(pt.p50).toBeLessThanOrEqual(pt.p75);
            expect(pt.p75).toBeLessThanOrEqual(pt.p95);
          }
        },
      ),
      { seed: 2026121207, numRuns: 100 },
    );
  });

  it("PBT-2.2c: computeClmmPositionValue & computeLpSimulation always satisfy IL <= 0 and finite non-negative valuations", () => {
    fc.assert(
      fc.property(
        arbPositivePrice,
        fc.double({ min: 0.05, max: 0.98, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 1.02, max: 5, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 0.02, max: 10, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 10, max: 1_000_000, noNaN: true, noDefaultInfinity: true }),
        (spotPrice, lowMul, highMul, targetMul, capitalUsd) => {
          const minPrice = spotPrice * lowMul;
          const maxPrice = spotPrice * highMul;
          // Also explicitly probe near-entry and boundary points where IEEE-754 rounding can push IL slightly > 0
          for (const targetPrice of [spotPrice * targetMul, spotPrice, spotPrice * (1 + 1e-12), minPrice, maxPrice]) {
            const val = computeClmmPositionValue({
              spotPrice,
              minPrice,
              maxPrice,
              capitalUsd,
              targetPrice,
            });
            expect(Number.isFinite(val.lpValueUsd)).toBe(true);
            expect(Number.isFinite(val.hodlValueUsd)).toBe(true);
            expect(Number.isFinite(val.ilPct)).toBe(true);
            expect(val.lpValueUsd).toBeGreaterThanOrEqual(0);
            expect(val.hodlValueUsd).toBeGreaterThanOrEqual(0);
            expect(val.ilPct).toBeLessThanOrEqual(0);
          }

          const sim = computeLpSimulation({
            pool: { ...SAMPLE_POOL, priceUsd: spotPrice },
            candles: [],
            capitalUsd,
            rangeMinPct: Math.round((lowMul - 1) * 100),
            rangeMaxPct: Math.round((highMul - 1) * 100),
          });
          expect(sim.ilAtMinPct).toBeLessThanOrEqual(0);
          expect(sim.ilAtMaxPct).toBeLessThanOrEqual(0);
          for (const pt of sim.payoffCurve) {
            expect(pt.ilPct).toBeLessThanOrEqual(0);
            expect(Number.isFinite(pt.lpValueUsd)).toBe(true);
            expect(pt.lpValueUsd).toBeGreaterThanOrEqual(0);
          }
        },
      ),
      { seed: 2026121208, numRuns: 150 },
    );
  });

  // =========================================================================
  // 2.3 Zero-eval AST Evaluator Fuzzing
  // =========================================================================
  it("PBT-2.3a: evaluateSafeFormula never throws on fuzzed AST expressions or extreme numeric scopes, always returns finite non-(-0) value", () => {
    fc.assert(
      fc.property(
        arbFormulaExpr,
        fc.record({
          a: arbExtremeNum,
          b: arbExtremeNum,
          c: arbExtremeNum,
          x: arbExtremeNum,
          y: arbExtremeNum,
          zero: fc.constant(0),
          neg: fc.double({ min: -1e6, max: -1e-6, noNaN: true, noDefaultInfinity: true }),
          huge: fc.constantFrom(1e150, 1e308, -1e308),
          tiny: fc.constantFrom(1e-150, 1e-300, -1e-300),
        }),
        fc.boolean(),
        (expr, scope, strict) => {
          const res = evaluateSafeFormula(expr, scope, { strict });
          expect(typeof res.ok).toBe("boolean");
          expect(Number.isFinite(res.value)).toBe(true);
          expect(Object.is(res.value, -0)).toBe(false);
          if (res.domainWarnings !== undefined) {
            expect(Array.isArray(res.domainWarnings)).toBe(true);
            expect(res.domainWarnings.length).toBeGreaterThan(0);
          }
        },
      ),
      { seed: 2026121209, numRuns: 200 },
    );

    // Fuzz arbitrary hostile / malformed strings & forbidden identifiers
    fc.assert(
      fc.property(
        fc.oneof(
          fc.string({ maxLength: 600 }),
          fc.constantFrom(
            "constructor",
            "__proto__",
            "prototype",
            "eval(1)",
            "Function('return 1')()",
            "process.exit(1)",
            "window.location",
            "globalThis",
            "(".repeat(100) + "1" + ")".repeat(100),
            "1 + ".repeat(200) + "1",
          ),
        ),
        (raw) => {
          const res = evaluateSafeFormula(raw, { a: 1 });
          expect(Number.isFinite(res.value)).toBe(true);
          expect(Object.is(res.value, -0)).toBe(false);
        },
      ),
      { seed: 2026121210, numRuns: 150 },
    );
  });

  it("PBT-2.3b: evaluateSafeFormula cleanly isolates domain warnings for /0, %0, sqrt(<0), log(<=0), while safeDiv avoids warnings", () => {
    fc.assert(
      fc.property(
        fc.double({ min: -1e6, max: 1e6, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: -1e6, max: -1e-9, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: -1e6, max: 0, noNaN: true, noDefaultInfinity: true }),
        (num, negVal, nonPosVal) => {
          // Division by zero
          const div0 = evaluateSafeFormula("x / 0", { x: num });
          expect(div0.ok).toBe(true);
          expect(div0.value).toBe(0);
          expect(div0.domainWarnings).toContain("Division by zero");
          expect(evaluateSafeFormula("x / 0", { x: num }, { strict: true }).ok).toBe(false);

          // Modulo by zero
          const mod0 = evaluateSafeFormula("x % 0", { x: num });
          expect(mod0.ok).toBe(true);
          expect(mod0.value).toBe(0);
          expect(mod0.domainWarnings).toContain("Modulo by zero");
          expect(evaluateSafeFormula("x % 0", { x: num }, { strict: true }).ok).toBe(false);

          // Negative sqrt
          const sqNeg = evaluateSafeFormula("sqrt(neg)", { neg: negVal });
          expect(sqNeg.ok).toBe(true);
          expect(sqNeg.value).toBe(0);
          expect(sqNeg.domainWarnings).toContain("sqrt() negative domain error");
          expect(evaluateSafeFormula("sqrt(neg)", { neg: negVal }, { strict: true }).ok).toBe(false);

          // Non-positive log
          const logBad = evaluateSafeFormula("log(v)", { v: nonPosVal });
          expect(logBad.ok).toBe(true);
          expect(logBad.value).toBe(0);
          expect(logBad.domainWarnings).toContain("log() non-positive domain error");
          expect(evaluateSafeFormula("log(v)", { v: nonPosVal }, { strict: true }).ok).toBe(false);

          // Short-circuiting operators MUST NOT evaluate or warn on untaken branches!
          const scTer = evaluateSafeFormula("0 ? (x / 0) : 7", { x: num });
          expect(scTer.ok).toBe(true);
          expect(scTer.value).toBe(7);
          expect(scTer.domainWarnings).toBeUndefined();

          const scIf = evaluateSafeFormula("if(0, sqrt(-5), 9)", { x: num });
          expect(scIf.ok).toBe(true);
          expect(scIf.value).toBe(9);
          expect(scIf.domainWarnings).toBeUndefined();

          const scAnd = evaluateSafeFormula("0 && (log(0))", { x: num });
          expect(scAnd.ok).toBe(true);
          expect(scAnd.value).toBe(0);
          expect(scAnd.domainWarnings).toBeUndefined();

          const scOr = evaluateSafeFormula("1 || (1 / 0)", { x: num });
          expect(scOr.ok).toBe(true);
          expect(scOr.value).toBe(1);
          expect(scOr.domainWarnings).toBeUndefined();

          // safeDiv(x, 0, fallback) produces NO domain warning
          const sd = evaluateSafeFormula("safeDiv(x, 0, 42)", { x: num });
          expect(sd.ok).toBe(true);
          expect(sd.value).toBe(42);
          expect(sd.domainWarnings).toBeUndefined();
        },
      ),
      { seed: 2026121211, numRuns: 150 },
    );
  });

  // Permanent shrunk counterexample regression (Bug #6)
  it("Regression #6: computeClmmPositionValue enforces ilPct <= 0 at micro-cap entry (no +1.77e-14 IEEE-754 violation)", () => {
    const val = computeClmmPositionValue({
      spotPrice: 0.00001,
      minPrice: 0.00001 * 0.05,
      maxPrice: 0.00001 * 1.02,
      capitalUsd: 10,
      targetPrice: 0.00001,
    });
    expect(val.ilPct).toBeLessThanOrEqual(0);
    expect(Object.is(val.ilPct, -0)).toBe(false);
  });

  // Permanent regressions for Review Bugs #21 & #22 (Descending 4h candle fee/vol corruption & Monte Carlo exp overflow to 0)
  it("Regressions #21 & #22: Descending 4h candles preserve exact fees & sqrt(6) vol AND extreme Monte Carlo paths never overflow to 0", () => {
    const asc4h = Array.from({ length: 61 }, (_, i) => ({
      t: BASE_TS + i * 14_400,
      d: `H${i}`,
      c: 100 * Math.exp((i % 2 === 0 ? 1 : -1) * 0.01),
    }));
    const desc4h = [...asc4h].reverse();
    const resAsc = evaluateHistoricalBacktest(
      { type: "historical-backtest", title: "Asc", strategy: "clmm-lp", symbol: "SOL", candles: asc4h },
      { capitalUsd: 10_000, rangePct: 20, baseAprPct: 50 },
    );
    const resDesc = evaluateHistoricalBacktest(
      { type: "historical-backtest", title: "Desc", strategy: "clmm-lp", symbol: "SOL", candles: desc4h },
      { capitalUsd: 10_000, rangePct: 20, baseAprPct: 50 },
    );
    expect(Math.abs(resDesc.totalFeesUsd - resAsc.totalFeesUsd)).toBeLessThanOrEqual(0.05);

    const volAsc = computeVolatilityFromCandles("p", 100, asc4h.map((x) => ({ close: x.c, timestamp: x.t })), "coingecko");
    const volDesc = computeVolatilityFromCandles("p", 100, desc4h.map((x) => ({ close: x.c, timestamp: x.t })), "coingecko");
    expect(volDesc.sigmaAnnualPct).toBe(volAsc.sigmaAnnualPct);

    // Extreme exponential candles over 250d horizon must stay strictly positive & monotonic (never Infinity -> 0)
    const expCandles: OhlcvCandle[] = Array.from({ length: 12 }, (_, i) => ({
      timestamp: BASE_TS + i * 86_400,
      dateLabel: `D${i}`,
      open: 1,
      high: 1,
      low: 1,
      close: Math.exp(i * 4),
      volume: 1000,
    }));
    const mc = runMonteCarloSimulation({
      candles: expCandles,
      spotPrice: 1e10,
      capitalUsd: 10_000,
      rangeMinPct: -30,
      rangeMaxPct: 30,
      feeAprPct: 50,
      horizonDays: 250,
      paths: 100,
      seed: 42,
    });
    for (const pt of mc.fanChart) {
      expect(pt.p5).toBeGreaterThan(0);
      expect(pt.p5).toBeLessThanOrEqual(pt.p25);
      expect(pt.p25).toBeLessThanOrEqual(pt.p50);
      expect(pt.p50).toBeLessThanOrEqual(pt.p75);
      expect(pt.p75).toBeLessThanOrEqual(pt.p95);
    }
    expect(mc.p5LpNetUsd).toBeLessThanOrEqual(mc.p50LpNetUsd);
    expect(mc.p50LpNetUsd).toBeLessThanOrEqual(mc.p95LpNetUsd);
  });
});
