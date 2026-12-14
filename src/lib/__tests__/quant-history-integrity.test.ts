import fc from "fast-check";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { POST } from "@/app/api/quant/route";
import { GET as details } from "@/app/api/terminal/pool-full/route";
import { clearCoinGeckoCachesForTest, fetchPoolOhlcv90d, fetchSolanaPools } from "../coingecko";
import { resetRateLimitStore } from "../rate-limit";
import { SOL_MINT, USDC_MINT } from "../solana-assets";
import { computeBasketBacktest, computeLpSimulation } from "../quant";
import { computeClmmPositionValue, computeProPortfolioAnalytics, runMonteCarloSimulation } from "../quant-pro";
import { computeVolatilityFromCandles } from "../genui/tools";
import { currentBasketHistory } from "../quant-history";
import { boundary, closedCandles, DAY_SEC, seriesError } from "../market-risk/closed-candles";
import { marketSnapshot, refreshMarket } from "@/terminal/pool-snapshot";
import { matchesPrefill, prepareUsdcBuy } from "@/terminal/swap-prefill";
import { SOL_POOL } from "./helpers/pbt-strategy-ir-arbs";

const address = "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE";
const other = "EP2ib6dYdEeqD8MfE2ezHCxX3kP3K2eLKkirfPm5eyMx";
const gold = "5GgRAEmv8ZxF2PR5hY72Qs5x1bnQ6UK2RbTPoqJ3wSwW";
const now = Date.parse("2026-12-13T09:30:00Z");
const through = boundary(now, DAY_SEC);
const market = { address, baseMint: SOL_MINT, quoteMint: USDC_MINT };
const primary = { ...SOL_POOL, ...market, observation: { source: "coingecko-pro" as const, observedAt: now } };
const mockPool = (pool = address, mint = SOL_MINT, symbol = "SOL") => ({
  type: "pool", id: "solana_" + pool,
  attributes: { address: pool, name: symbol + " / USDC", base_token_price_usd: "100",
    reserve_in_usd: "750000", fdv_usd: "999", market_cap_usd: "1200" },
  relationships: { base_token: { data: { id: "solana_" + mint } },
    quote_token: { data: { id: "solana_" + USDC_MINT } }, dex: { data: { id: "spot" } } },
});
const bars = (days: number[], prices: number[], base = SOL_MINT, quote = USDC_MINT) => ({
  meta: { base: { address: base }, quote: { address: quote } },
  data: { attributes: { ohlcv_list: days.map((day, i) => [through - day * DAY_SEC, ...Array(4).fill(prices[i]), 500]).reverse() } },
});
const frames = [3, 2, 1];
const closes = [100, 110, 99];
function inject(json: unknown, goldSeries?: unknown, record = mockPool()) {
  const upstream = vi.fn(async (input: string) => {
    const url = new URL(input);
    if (url.pathname.includes("/search/pools")) return Response.json({
      data: url.searchParams.get("query") === "PAXG" ? (goldSeries ? [mockPool(other, gold, "PAXG")] : []) : [record],
    });
    if (url.pathname.includes("/ohlcv/")) {
      if (url.pathname.includes(other)) return Response.json(goldSeries);
      return Response.json(json);
    }
    if (url.pathname.endsWith("/pools/" + address)) return Response.json({ data: record });
    return Response.json({ data: {} });
  });
  vi.stubGlobal("fetch", upstream);
  return upstream;
}
const route = (override: Record<string, unknown> = {}) => POST(new NextRequest("http://localhost/api/quant", {
  method: "POST", body: JSON.stringify({ poolAddress: address, baseSymbol: "SOL", spotPrice: 100,
    capitalUsd: 10000, goldWeightPct: 0, usdcWeightPct: 0, paths: 100, ...override }),
}));

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
  vi.stubEnv("COINGECKO_API_TIER", "public");
  resetRateLimitStore();
  clearCoinGeckoCachesForTest();
});
afterEach(() => {
  clearCoinGeckoCachesForTest();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("recomputes adjacent daily returns, emits warnings for two returns and separates zero fee from absent fee", async () => {
  const upstream = inject(bars(frames, closes));
  const response = await route();
  const result = await response.json();
  expect(response.status, JSON.stringify(result)).toBe(200);
  expect(result.portfolio).toMatchObject({ sampleDays: 3, returnCount: 2, basketReturnPct: -1, annualizedVolatilityPct: 270.19 });
  expect(result.markets.primary).toMatchObject({ poolAddress: address, baseMint: SOL_MINT, quoteMint: USDC_MINT,
    source: "geckoterminal-public", throughExclusive: through, observedAt: now });
  expect(result.warning).toMatch(/14 daily returns/);
  expect(result.monteCarlo).toBeNull();
  expect(result.feeAprUsedPct).toBeNull();
  const explicit = await (await route({ feeAprPct: 0, seed: 924 })).json();
  expect(explicit).toMatchObject({ feeAprUsedPct: 0, feeSource: "scenario-apr",
    monteCarlo: { seed: 924, expectedFeesUsd: 0 } });
  expect(upstream.mock.calls.filter(([url]) => url.includes("/ohlcv/"))).toHaveLength(1);
});

it.each([
  ["gap", bars([31, 2, 1], closes), "missing-intervals"],
  ["stale", bars([360, 359, 358], closes), "short-history"],
  ["wrong base", bars(frames, closes, other), "pool-mismatch"],
  ["wrong quote", bars(frames, closes, SOL_MINT, other), "pool-mismatch"],
  ["empty", bars([], []), "short-history"],
  ["open only supplies third price", bars([2, 1, 0], closes), "short-history"],
  ["future", bars([2, 1, -1], closes), "invalid-candle"],
  ["duplicate", bars([2, 1, 1], closes), "conflicting-candles"],
  ["seconds offset", bars([3, 2.5, 1], closes), "invalid-candle"],
  ["not positive", bars(frames, [100, 0, 101]), "invalid-candle"],
] as const)("refuses %s and cannot run a projection", async (_, payload, reason) => {
  inject(payload);
  const response = await route();
  expect(response.status).toBe(422);
  expect(await response.json()).toMatchObject({ code: "HISTORY_UNAVAILABLE", reason });
});

it("rejects the wrong label before requesting candles and never substitutes a missing gold allocation", async () => {
  const upstream = inject(bars(frames, closes));
  expect((await route({ baseSymbol: "PAXG", goldWeightPct: 100 })).status).toBe(422);
  expect((await route({ baseMint: other })).status).toBe(422);
  expect(upstream.mock.calls.some(([url]) => url.includes("/ohlcv/"))).toBe(false);
  expect(await (await route({ goldWeightPct: 25 })).json()).toMatchObject({ code: "HISTORY_UNAVAILABLE", missingAsset: "PAXG" });
});

it("drops the open day, matches gold by actual mint, keeps the same input series across weight changes", async () => {
  const upstream = inject(bars([4, 3, 2, 1, 0], [103, 100, 110, 99, 400]), bars(frames, [2000, 2200, 2000], gold));
  const history = await (await route({ mode: "history", goldWeightPct: 10 })).json();
  expect(history.candles.map((c: {close: number}) => c.close)).toEqual([103, 100, 110, 99]);
  expect(currentBasketHistory(history, primary, true)).toBeTruthy();
  expect(currentBasketHistory(history, { ...primary, baseMint: other }, true)).toBeNull();
  expect(currentBasketHistory(history, primary, true, now + 86_400_000)).toBeNull();
  const res = await (await route({ goldWeightPct: 25 })).json();
  expect(res.alignedDays).toBe(3);
  expect(res.markets.gold.baseMint).toBe(gold);
  expect(res.portfolio.weightsPct).toMatchObject({ SOL: 75, PAXG: 25 });
  expect(upstream.mock.calls.filter(([url]) => url.includes("/ohlcv/"))).toHaveLength(2);
});

it("agrees on the signed fifth percentile of the same 20 returns and reports the bar length", () => {
  const prices = [100, ...Array<number>(20).fill(50)];
  const series = (step = DAY_SEC) => prices.map((close, i) => ({ close, timestamp: through - (prices.length - i) * step }));
  const daily = series();
  const quant = computeProPortfolioAnalytics({ dates: daily.map(c => new Date(c.timestamp * 1000).toISOString().slice(0,10)),
    alignedCloses: { X: prices }, weights: { X: 100 }, capitalUsd: 100 });
  const agent = computeVolatilityFromCandles(address, 50, daily, "coingecko-pro");
  // [-50, 0, ..., 0] at rank (20 - 1) * 0.05 = 0.95. Interpolate 95% of the way towards 0.
  expect({ quant: quant.var95Pct, assistant: agent.var95Pct }).toEqual({ quant: -2.5, assistant: -2.5 });
  expect(quant.cvar95Pct).toBe(-50);
  expect(agent).toMatchObject({ intervalSeconds: DAY_SEC, assumedDaily: false, worstBarReturnPct: -50 });
  expect(computeVolatilityFromCandles(address, 50, series(14_400), "geckoterminal-public"))
    .toMatchObject({ intervalSeconds: 14_400, var95Pct: -2.5 });
});

it("refuses corrupt, irregular or incomplete timestamps before measuring a return distribution", () => {
  const rows = [100, 130, 100, 110].map((close, i) => ({ close, timestamp: through + (i - 4) * DAY_SEC }));
  const vol = (candles: {close: number; timestamp?: number}[]) => computeVolatilityFromCandles(address, 110, candles, "coingecko-pro");
  expect(() => vol([rows[0], rows[2], rows[3]])).toThrow();
  expect(() => vol([rows[0], rows[0], rows[2], rows[3]])).toThrow();
  expect(() => vol([...rows.slice(0, 3), { close: 90 }])).toThrow();
  expect(() => vol(rows.map((c, i) => i === 2 ? { ...c, close: 0 } : c))).toThrow();
  expect(() => vol([{ close: 1e-300 }, { close: 1e300 }, { close: 1 }])).toThrow();
  expect(vol(rows.map(c => ({ ...c, timestamp: c.timestamp * 1000 })).reverse())).toEqual(vol(rows));
});

it("keeps a no-downside series, flat series and a tiny positive variance distinct in the API and calculations", async () => {
  inject(bars(frames, [100, 110, 121]));
  const data = await (await route()).json();
  expect(data.portfolio).toMatchObject({ sharpeRatio: null, sharpeUnavailable: "zero-variance",
    sortinoRatio: null, sortinoUnavailable: "no-downside", returnCount: 2 });
  const analyze = (values: number[]) => computeProPortfolioAnalytics({
    dates: ["2026-12-01", "2026-12-02", "2026-12-03"], alignedCloses: { TEST: values },
    weights: { TEST: 100 }, capitalUsd: 100 });
  expect(analyze([30, 30, 30])).toMatchObject({ sharpeRatio: null, sortinoRatio: null, correlation: { matrix: [[null]] } });
  expect(analyze([100, 110, 121.0000001]).sharpeRatio).toBeGreaterThan(1e6);
  expect(analyze([100, 110, 99]).sortinoRatio).toBe(0);
  expect(analyze([100, 110, 125]).sortinoRatio).toBeNull();
  expect(() => analyze([100, NaN, 12])).toThrow();
  expect(() => runMonteCarloSimulation({ candles: [], capitalUsd: 1000, spotPrice: 100, feeAprPct: 0,
    rangeMinPct: -5, rangeMaxPct: 5 })).toThrow(/history/);
});

it.each([{ feeTierBps: null }, { feeAprPct: false }, { volume24hUsd: "" }, { rangeMaxPct: -20 }])(
  "rejects invalid numeric scenario %j", async params => expect((await route(params)).status).toBe(400));

it("never accepts a dropped interior trading day as adjacent", () => {
  fc.assert(fc.property(fc.integer({ min: 4, max: 91 }), fc.nat(90), (n, choice) => {
    const days = Array.from({ length: n }, (_, i) => n - i);
    days.splice(1 + choice % (n - 2), 1);
    const parsed = closedCandles(bars(days, days.map(i => 100 + i)), { ...market, through, step: DAY_SEC });
    expect(seriesError(parsed.candles!, through, DAY_SEC)).toBe("missing-intervals");
  }), { seed: 2026121319, numRuns: 300 });
});

it("isolates mint pairs in cache and never shifts a closed candle into a new day", async () => {
  const upstream = inject(bars(frames, closes));
  const data = await fetchPoolOhlcv90d(address, market, true);
  expect(data.candles).toHaveLength(3);
  const wrong = await fetchPoolOhlcv90d(address, { ...market, baseMint: other }, true);
  expect(wrong.unavailableReason).toBe("pool-mismatch");
  expect(upstream).toHaveBeenCalledOnce();
  vi.setSystemTime((through + DAY_SEC) * 1000 + 1);
  expect((await fetchPoolOhlcv90d(address, market, true)).unavailableReason).toBe("stale-history");
});

it("distinguishes missing, partial and zero readings on list, detail and the refreshed market", async () => {
  inject(bars(frames, closes));
  const result = (await fetchSolanaPools(address)).pools[0];
  expect(result).toMatchObject({ buys24h: null, sells24h: null, healthLabel: null, volume24hUsd: null,
    estimatedBaseApr: null, fdvUsd: 999, marketCapUsd: 1200, priceChange24h: null });
  const pool = mockPool();
  Object.assign(pool.attributes, {
    volume_usd: { h24: "0" }, transactions: { h24: { buys: 0, buyers: 5, sellers: 7 } },
    price_change_percentage: { h24: "0" },
  });
  inject(bars(frames, closes), undefined, pool);
  const response = await details(new NextRequest("http://localhost/api/terminal/pool-full?pool=" + address));
  const data = await response.json();
  expect(data.poolDetail).toMatchObject({ transactions: { h24: { buys: 0, sells: null, uniqueTraders: null } },
    marketCapUsd: 1200, fdvUsd: 999, volumeUsd: { h24: 0, h1: null }, priceChangePct: { h24: 0, h1: null } });
  const wrongVenue = [{ ...primary, observation: { ...primary.observation, observedAt: now - 10 } }];
  expect(refreshMarket(wrongVenue, data)).toBe(wrongVenue);
  const prior = [{ ...wrongVenue[0], dexId: "spot" }];
  const updated = refreshMarket(prior, data);
  expect(updated[0]).toMatchObject({ buys24h: 0, sells24h: null, volume24hUsd: 0, healthScore: null, priceChange24h: 0 });
  expect(refreshMarket(updated, data)).toBe(updated);
  expect(refreshMarket(prior, { ...data, stale: true })).toBe(prior);
  expect(marketSnapshot(data, other)).toBeNull();
});

it("binds a USDC buy to its target and age without rounding up the budget", () => {
  const request = prepareUsdcBuy(primary, address, SOL_MINT, 123.9876549)!;
  expect(request.amountUsdc).toBe(123.987654);
  expect(matchesPrefill(request, address, SOL_MINT, now + 29999)).toBe(true);
  expect(matchesPrefill(request, address, SOL_MINT, now + 30000)).toBe(false);
  expect(matchesPrefill(request, other, SOL_MINT, now)).toBe(false);
  expect(matchesPrefill(request, address, other, now)).toBe(false);
  expect(prepareUsdcBuy(primary, address, other, 100)).toBeNull();
  expect(prepareUsdcBuy({ ...primary, quotePriceUsd: 0.9 }, address, SOL_MINT, 100)).toBeNull();
  expect(prepareUsdcBuy(primary, address, SOL_MINT, 100, now + 120000)).toBeNull();
});

const dailyBars = (values: number[]) => values.map((close, i) => ({
  timestamp: through - (values.length - i) * DAY_SEC, dateLabel: String(i),
  open: close, high: close, low: close, close, volume: 1,
}));

it("preserves net value and fee participation under a change of token denomination", () => {
  const scenario = { capitalUsd: 10_000, rangeMinPct: -20, rangeMaxPct: 20 };
  const project = (spotPrice: number) => {
    const candles = dailyBars(Array(8).fill(spotPrice));
    const pool = { ...primary, feeTierBps: 30, volume24hUsd: 200_000, reserveUsd: 1_000_000, priceUsd: spotPrice };
    const lp = computeLpSimulation({ ...scenario, candles, pool });
    const simulation = runMonteCarloSimulation({ ...scenario, candles, spotPrice, feeAprPct: 36.5,
      paths: 100, horizonDays: 10 });
    expect(simulation).toMatchObject({ expectedFeesUsd: 100, expectedLpFinalUsd: 10100, expectedHodlNetUsd: 0,
      probStayInRangePct: 100, clippedSteps: 0 });
    expect(simulation.fanChart.every(p => p.p50 === spotPrice)).toBe(true);
    expect(lp.inRangePct).toBe(100);
    expect(lp.estFeeApr).toBe(21.9);
    const atLimit = lp.payoffCurve.find(p => p.priceChangePct === 20)!;
    expect(atLimit.feesIncludedUsd).toBe(atLimit.lpValueUsd);
    const marked = computeClmmPositionValue({ spotPrice, minPrice: 0.8 * spotPrice, maxPrice: 1.2 * spotPrice,
      capitalUsd: 10_000, targetPrice: 1.2 * spotPrice });
    expect(marked.lpValueUsd).toBeCloseTo(10_000 * (Math.sqrt(1.2) - Math.sqrt(0.8)) /
      (2 - Math.sqrt(0.8) - 1 / Math.sqrt(1.2)), 6);
    return lp.payoffCurve.map(p => [p.lpValueUsd, p.ilPct, p.hodlValueUsd]);
  };
  const reference = project(1);
  for (const spot of [1e-36, 1e-18, 1e15, 1e36]) expect(project(spot)).toEqual(reference);
});

it("does not accrue fees on the boundary and reports numerical clipping in the projection", async () => {
  const atBoundary = runMonteCarloSimulation({ candles: dailyBars([100, 100, 100]), spotPrice: 100,
    capitalUsd: 5000, rangeMinPct: 0, rangeMaxPct: 10, feeAprPct: 100, paths: 50 });
  expect(atBoundary).toMatchObject({ expectedFeesUsd: 0, expectedInRangeTimePct: 0, probTouchLowerPct: 100 });
  inject(bars(frames, [1, 1000, 1e6]));
  const projected = await (await route({ feeAprPct: 10 })).json();
  expect(projected.monteCarlo.clippedSteps).toBeGreaterThan(0);
  expect(projected.warning).toMatch(/truncated/);
  const highApr = await (await route({ feeTierBps: 30, reserveUsd: 100, volume24hUsd: 1000,
    rangeMinPct: -20, rangeMaxPct: 20 })).json();
  const preview = computeLpSimulation({ pool: { ...primary, feeTierBps: 30, reserveUsd: 100, volume24hUsd: 1000 },
    candles: [], capitalUsd: 10_000, rangeMinPct: -20, rangeMaxPct: 20 });
  expect(highApr.feeAprUsedPct).toBe(preview.estFeeApr);
  expect(highApr.feeAprUsedPct).toBeGreaterThan(230);
});

it("rejects overflow, malformed dates and damaged candle responses without showing zero", async () => {
  const values = [1e-300, 1e300, 100];
  inject(bars(frames, values));
  const response = await route();
  expect(response.status).toBe(422);
  expect(await response.json()).toMatchObject({ code: "UNREPRESENTABLE_ESTIMATE" });
  const history = await (await route({ mode: "history" })).json();
  history.candles[1] = null;
  expect(currentBasketHistory(history, primary, false)).toBeNull();
  expect(computeBasketBacktest({ candles: dailyBars(values), activeWeightPct: 100, goldWeightPct: 0, usdcWeightPct: 0 }))
    .toMatchObject({ available: false, basketReturnPct: null });
  expect(() => computeProPortfolioAnalytics({ alignedCloses: { A: [1, 1, 2] }, weights: { A: 100 },
    dates: ["2026-02-28", "2026-02-29", "2026-03-02"], capitalUsd: 100 })).toThrow(RangeError);
});
