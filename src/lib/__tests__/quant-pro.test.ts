import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import {
  alignMultiAssetCandles,
  computeClmmPositionValue,
  computeProPortfolioAnalytics,
  mulberry32,
  quantile,
  runMonteCarloSimulation,
} from "@/lib/quant-pro";
import type { OhlcvCandle, SolanaPool } from "@/lib/types";

function makeCandles(closes: number[], startIso = "2026-01-01T00:00:00Z", hourOffset = 0): OhlcvCandle[] {
  const startSec = Math.floor(Date.parse(startIso) / 1000) + hourOffset * 3600;
  return closes.map((close, idx) => {
    const ts = startSec + idx * 86_400;
    const prev = idx > 0 ? closes[idx - 1] : close;
    const d = new Date(ts * 1000);
    return {
      timestamp: ts,
      dateLabel: d.toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
        timeZone: "UTC",
      }),
      open: prev,
      high: Math.max(prev, close) * 1.015,
      low: Math.min(prev, close) * 0.985,
      close,
      volume: 1_500_000,
    };
  });
}

// Realistic 45-day asymmetric fat-tailed crypto price path (zero sine waves)
const REALISTIC_SOL_CLOSES = [
  142.0, 145.4, 139.8, 136.2, 141.5, 148.9, 152.3, 149.1, 143.7, 131.4,
  128.9, 134.6, 138.2, 142.0, 147.8, 155.1, 161.4, 158.0, 163.5, 169.2,
  165.4, 159.0, 146.5, 149.8, 154.2, 152.7, 158.9, 164.1, 171.0, 168.5,
  174.2, 179.6, 172.0, 167.3, 160.1, 162.8, 166.9, 171.5, 175.0, 181.2,
  176.4, 170.8, 174.5, 180.1, 184.5,
];

const REALISTIC_PAXG_CLOSES = [
  2610, 2614, 2628, 2635, 2629, 2622, 2618, 2625, 2633, 2658,
  2665, 2652, 2648, 2650, 2644, 2639, 2645, 2651, 2649, 2655,
  2662, 2674, 2698, 2690, 2682, 2686, 2680, 2675, 2678, 2684,
  2681, 2677, 2692, 2701, 2714, 2708, 2705, 2709, 2712, 2706,
  2719, 2726, 2721, 2718, 2725,
];

describe("mulberry32 & quantile primitives", () => {
  it("produces deterministic uniform [0, 1) sequences for the same seed", () => {
    const rngA = mulberry32(42);
    const rngB = mulberry32(42);
    const rngC = mulberry32(99);

    const seqA = Array.from({ length: 20 }, () => rngA());
    const seqB = Array.from({ length: 20 }, () => rngB());
    const seqC = Array.from({ length: 20 }, () => rngC());

    expect(seqA).toEqual(seqB);
    expect(seqA).not.toEqual(seqC);
    for (const v of seqA) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });

  it("interpolates quantiles accurately on sorted arrays", () => {
    const sorted = [10, 20, 30, 40, 50];
    expect(quantile(sorted, 0)).toBe(10);
    expect(quantile(sorted, 0.25)).toBe(20);
    expect(quantile(sorted, 0.5)).toBe(30);
    expect(quantile(sorted, 0.75)).toBe(40);
    expect(quantile(sorted, 1)).toBe(50);
  });
});

describe("alignMultiAssetCandles", () => {
  it("aligns asynchronous UTC timestamps onto common YYYY-MM-DD keys in chronological order", () => {
    // Asset A: Jan 1..Jan 5 at 02:00 UTC
    const assetA = makeCandles([100, 105, 110, 108, 115], "2026-01-01T00:00:00Z", 2);
    // Asset B: Jan 2..Jan 6 at 18:00 UTC (different intraday hours & staggered start/end)
    const assetB = makeCandles([2600, 2610, 2620, 2615, 2630], "2026-01-02T00:00:00Z", 18);

    const aligned = alignMultiAssetCandles({ SOL: assetA, PAXG: assetB });

    expect(aligned.dates).toEqual([
      "2026-01-02",
      "2026-01-03",
      "2026-01-04",
      "2026-01-05",
    ]);
    expect(aligned.alignedCloses.SOL).toEqual([105, 110, 108, 115]);
    expect(aligned.alignedCloses.PAXG).toEqual([2600, 2610, 2620, 2615]);
    expect(aligned.dateLabels).toHaveLength(4);
  });

  it("keeps the latest close when duplicate candles share the same UTC day", () => {
    const baseTs = Math.floor(Date.parse("2026-02-10T00:00:00Z") / 1000);
    const candles: OhlcvCandle[] = [
      { timestamp: baseTs + 3600, dateLabel: "Feb 10", open: 99, high: 101, low: 98, close: 100, volume: 10 },
      { timestamp: baseTs + 72_000, dateLabel: "Feb 10", open: 100, high: 105, low: 99, close: 104, volume: 20 },
      { timestamp: baseTs + 86_400 + 3600, dateLabel: "Feb 11", open: 104, high: 107, low: 103, close: 106, volume: 15 },
    ];

    const aligned = alignMultiAssetCandles({ SOL: candles });
    expect(aligned.dates).toEqual(["2026-02-10", "2026-02-11"]);
    expect(aligned.alignedCloses.SOL).toEqual([104, 106]);
  });
});

describe("computeProPortfolioAnalytics", () => {
  it("computes Pearson correlation for variable returns and leaves constant USDC undefined", () => {
    const solCandles = makeCandles(REALISTIC_SOL_CLOSES);
    const paxgCandles = makeCandles(REALISTIC_PAXG_CLOSES);
    // Construct an exact positive-linearly-related series and exact inverse-return series
    const aligned = alignMultiAssetCandles({ SOL: solCandles, PAXG: paxgCandles });
    const solClone = aligned.alignedCloses.SOL.map((p) => p * 2.5);
    const usdc = aligned.dates.map(() => 1.0);

    const analytics = computeProPortfolioAnalytics({
      alignedCloses: {
        SOL: aligned.alignedCloses.SOL,
        SOL2X: solClone,
        PAXG: aligned.alignedCloses.PAXG,
        USDC: usdc,
      },
      weights: { SOL: 60, PAXG: 25, USDC: 15, SOL2X: 0 },
      dates: aligned.dates,
      capitalUsd: 10_000,
    });

    const { labels, matrix } = analytics.correlation;
    expect(labels).toEqual(["SOL", "SOL2X", "PAXG", "USDC"]);
    expect(matrix).toHaveLength(4);

    for (let i = 0; i < 4; i++) {
      expect(matrix[i]).toHaveLength(4);
      expect(matrix[i][i]).toBe(i === 3 ? null : 1);
      for (let j = 0; j < 4; j++) {
        expect(matrix[i][j]).toBe(matrix[j][i]);
        if (i === 3 || j === 3) { expect(matrix[i][j]).toBeNull(); continue; }
        expect(matrix[i][j]).toBeGreaterThanOrEqual(-1);
        expect(matrix[i][j]).toBeLessThanOrEqual(1);
        expect(Number.isFinite(matrix[i][j])).toBe(true);
      }
    }

    // Scaled SOL series has identical daily returns -> correlation == 1
    expect(matrix[0][1]).toBe(1);
    // Constant USDC has no defined correlation, including with itself.
    expect(matrix[0][3]).toBeNull();
    expect(matrix[2][3]).toBeNull();
    // Defensive gold series vs volatile SOL in fixture should be negatively correlated
    expect(matrix[0][2]).toBeLessThan(0);
  });

  it("enforces Historical CVaR <= VaR (more negative tail loss) and VaR99 <= VaR95", () => {
    const solCandles = makeCandles(REALISTIC_SOL_CLOSES);
    const paxgCandles = makeCandles(REALISTIC_PAXG_CLOSES);
    const aligned = alignMultiAssetCandles({ SOL: solCandles, PAXG: paxgCandles });
    const usdc = aligned.dates.map(() => 1.0);

    const analytics = computeProPortfolioAnalytics({
      alignedCloses: {
        SOL: aligned.alignedCloses.SOL,
        PAXG: aligned.alignedCloses.PAXG,
        USDC: usdc,
      },
      weights: { SOL: 60, PAXG: 25, USDC: 15 },
      dates: aligned.dates,
      capitalUsd: 25_000,
    });

    expect(analytics.cvar95Pct).toBeLessThanOrEqual(analytics.var95Pct);
    expect(analytics.var99Pct).toBeLessThanOrEqual(analytics.var95Pct);
    expect(analytics.cvar95Usd).toBeLessThanOrEqual(analytics.var95Usd);
    expect(analytics.var95Pct).toBeLessThan(0);
    expect(analytics.cvar95Pct).toBeLessThan(0);
    expect(analytics.annualizedVolatilityPct).toBeGreaterThan(0);
    expect(analytics.maxDrawdownPct).toBeLessThan(0);
    expect(analytics.backtestSeries).toHaveLength(aligned.dates.length);
    expect(analytics.backtestSeries[0].basketIndex).toBe(100);
    expect(analytics.backtestSeries[0].benchmarkIndex).toBe(100);
    expect(analytics.backtestSeries[0].drawdownPct).toBe(0);

    const minPointDd = Math.min(...analytics.backtestSeries.map((p) => p.drawdownPct));
    expect(analytics.maxDrawdownPct).toBeCloseTo(minPointDd, 2);
  });

  it("matches exact manual calculation on a 4-day multi-asset portfolio", () => {
    // Asset A returns: +10%, -20%, +10%
    // Asset B returns:  0%, +10%,  0%
    // Weights 50/50 -> portfolio daily returns: +5%, -5%, +5%
    const analytics = computeProPortfolioAnalytics({
      alignedCloses: {
        A: [100, 110, 88, 96.8],
        B: [100, 100, 110, 110],
      },
      weights: { A: 50, B: 50 },
      dates: ["2026-03-01", "2026-03-02", "2026-03-03", "2026-03-04"],
      capitalUsd: 10_000,
    });

    // Compounded basket: 100 -> 105 -> 99.75 -> 104.7375
    expect(analytics.backtestSeries[1].basketIndex).toBeCloseTo(105, 2);
    expect(analytics.backtestSeries[2].basketIndex).toBeCloseTo(99.75, 2);
    expect(analytics.backtestSeries[3].basketIndex).toBeCloseTo(104.74, 2);
    // Benchmark (100% A): 100 -> 110 -> 88 -> 96.8
    expect(analytics.benchmarkReturnPct).toBeCloseTo(-3.2, 2);
    expect(analytics.basketReturnPct).toBeCloseTo(4.74, 2);
    expect(analytics.alphaPct).toBeCloseTo(7.94, 2);
    // Max drawdown on day 3: (99.75 - 105) / 105 = -5.0%
    expect(analytics.maxDrawdownPct).toBeCloseTo(-5.0, 2);
    // Worst return is -5%, so cvar95Pct <= var95Pct <= 0
    expect(analytics.cvar95Pct).toBeLessThanOrEqual(analytics.var95Pct);
    // Asset A and B move strictly opposite on the down day -> correlation == -1
    expect(analytics.correlation.matrix[0][1]).toBeCloseTo(-1, 3);
  });
});

describe("computeClmmPositionValue continuity & Uniswap v3 invariants", () => {
  it("equals initial capital at spot and is strictly continuous across Pa and Pb boundaries", () => {
    const spotPrice = 180;
    const minPrice = 150;
    const maxPrice = 220;
    const capitalUsd = 10_000;
    const eps = 1e-6;

    const atSpot = computeClmmPositionValue({
      spotPrice,
      minPrice,
      maxPrice,
      capitalUsd,
      targetPrice: spotPrice,
    });
    expect(atSpot.lpValueUsd).toBeCloseTo(capitalUsd, 6);
    expect(atSpot.hodlValueUsd).toBeCloseTo(capitalUsd, 6);
    expect(atSpot.ilPct).toBeCloseTo(0, 6);

    // Continuity at lower boundary Pa
    const belowPa = computeClmmPositionValue({
      spotPrice,
      minPrice,
      maxPrice,
      capitalUsd,
      targetPrice: minPrice - eps,
    });
    const exactPa = computeClmmPositionValue({
      spotPrice,
      minPrice,
      maxPrice,
      capitalUsd,
      targetPrice: minPrice,
    });
    const abovePa = computeClmmPositionValue({
      spotPrice,
      minPrice,
      maxPrice,
      capitalUsd,
      targetPrice: minPrice + eps,
    });

    expect(exactPa.quoteAmount).toBe(0);
    expect(belowPa.quoteAmount).toBe(0);
    expect(Math.abs(exactPa.lpValueUsd - belowPa.lpValueUsd)).toBeLessThan(1e-3);
    expect(Math.abs(abovePa.lpValueUsd - exactPa.lpValueUsd)).toBeLessThan(1e-3);

    // Continuity at upper boundary Pb
    const belowPb = computeClmmPositionValue({
      spotPrice,
      minPrice,
      maxPrice,
      capitalUsd,
      targetPrice: maxPrice - eps,
    });
    const exactPb = computeClmmPositionValue({
      spotPrice,
      minPrice,
      maxPrice,
      capitalUsd,
      targetPrice: maxPrice,
    });
    const abovePb = computeClmmPositionValue({
      spotPrice,
      minPrice,
      maxPrice,
      capitalUsd,
      targetPrice: maxPrice + eps,
    });

    expect(exactPb.baseAmount).toBe(0);
    expect(abovePb.baseAmount).toBe(0);
    expect(Math.abs(exactPb.lpValueUsd - belowPb.lpValueUsd)).toBeLessThan(1e-3);
    expect(Math.abs(abovePb.lpValueUsd - exactPb.lpValueUsd)).toBeLessThan(1e-6);

    // Above Pb, position is 100% quote USD so value stays flat as price climbs further
    const farAbovePb = computeClmmPositionValue({
      spotPrice,
      minPrice,
      maxPrice,
      capitalUsd,
      targetPrice: maxPrice * 2,
    });
    expect(farAbovePb.lpValueUsd).toBeCloseTo(exactPb.lpValueUsd, 6);

    // Concavity / impermanent loss invariant: V_LP(P) <= V_HODL(P) for all P != spotPrice
    for (const testPrice of [90, 140, 150, 165, 200, 220, 300]) {
      const val = computeClmmPositionValue({
        spotPrice,
        minPrice,
        maxPrice,
        capitalUsd,
        targetPrice: testPrice,
      });
      expect(val.lpValueUsd).toBeLessThanOrEqual(val.hodlValueUsd + 1e-9);
      expect(val.ilPct).toBeLessThanOrEqual(1e-9);
    }
  });
});

describe("runMonteCarloSimulation", () => {
  const solCandles = makeCandles(REALISTIC_SOL_CLOSES);

  it("is strictly deterministic for a given seed and uses 3-day block bootstrap for >=8 candles", () => {
    const params = {
      candles: solCandles,
      spotPrice: 184.5,
      capitalUsd: 10_000,
      rangeMinPct: -15,
      rangeMaxPct: 20,
      feeAprPct: 60,
      horizonDays: 30,
      paths: 1000,
      seed: 42,
    };

    const run1 = runMonteCarloSimulation(params);
    const run2 = runMonteCarloSimulation(params);
    const runOtherSeed = runMonteCarloSimulation({ ...params, seed: 1337 });

    expect(run1).toEqual(run2);
    expect(run1.method).toBe("block-bootstrap");
    expect(run1.fanChart).toHaveLength(31);
    expect(run1.fanChart[0].p50).toBeCloseTo(184.5, 4);
    expect(run1.fanChart[30].p50).not.toBe(runOtherSeed.fanChart[30].p50);

    for (const pt of run1.fanChart) {
      expect(pt.p5).toBeLessThanOrEqual(pt.p25);
      expect(pt.p25).toBeLessThanOrEqual(pt.p50);
      expect(pt.p50).toBeLessThanOrEqual(pt.p75);
      expect(pt.p75).toBeLessThanOrEqual(pt.p95);
    }

    expect(run1.p5LpNetUsd).toBeLessThanOrEqual(run1.p50LpNetUsd);
    expect(run1.p50LpNetUsd).toBeLessThanOrEqual(run1.p95LpNetUsd);
  });

  it("falls back to empirical-sigma GBM when fewer than 8 candles are provided", () => {
    const shortCandles = makeCandles([100, 103, 99, 102, 105]);
    const res = runMonteCarloSimulation({
      candles: shortCandles,
      spotPrice: 105,
      capitalUsd: 5_000,
      rangeMinPct: -15,
      rangeMaxPct: 15,
      feeAprPct: 40,
      horizonDays: 20,
      paths: 500,
      seed: 42,
    });

    expect(res.method).toBe("gbm-fallback");
    expect(res.fanChart).toHaveLength(21);
    expect(res.probStayInRangePct).toBeGreaterThanOrEqual(0);
    expect(res.probStayInRangePct).toBeLessThanOrEqual(100);
  });

  it("exhibits strict barrier probability monotonicity as the LP range widens", () => {
    const base = {
      candles: solCandles,
      spotPrice: 184.5,
      capitalUsd: 10_000,
      feeAprPct: 50,
      horizonDays: 30,
      paths: 1000,
      seed: 42,
    };

    const tight = runMonteCarloSimulation({ ...base, rangeMinPct: -5, rangeMaxPct: 5 });
    const medium = runMonteCarloSimulation({ ...base, rangeMinPct: -15, rangeMaxPct: 15 });
    const wide = runMonteCarloSimulation({ ...base, rangeMinPct: -40, rangeMaxPct: 40 });

    // Touch probabilities decrease as barriers move farther from spot
    expect(wide.probTouchLowerPct).toBeLessThanOrEqual(medium.probTouchLowerPct);
    expect(medium.probTouchLowerPct).toBeLessThanOrEqual(tight.probTouchLowerPct);
    expect(wide.probTouchLowerPct).toBeLessThan(tight.probTouchLowerPct);

    expect(wide.probTouchUpperPct).toBeLessThanOrEqual(medium.probTouchUpperPct);
    expect(medium.probTouchUpperPct).toBeLessThanOrEqual(tight.probTouchUpperPct);
    expect(wide.probTouchUpperPct).toBeLessThan(tight.probTouchUpperPct);

    // Terminal stay-in-range probability increases as range widens
    expect(tight.probStayInRangePct).toBeLessThanOrEqual(medium.probStayInRangePct);
    expect(medium.probStayInRangePct).toBeLessThanOrEqual(wide.probStayInRangePct);
    expect(wide.probStayInRangePct).toBeGreaterThan(tight.probStayInRangePct);
  });

  it("accrues daily fees strictly inside range and satisfies pure-IL bound at zero fee APR", () => {
    const base = {
      candles: solCandles,
      spotPrice: 184.5,
      capitalUsd: 10_000,
      rangeMinPct: -15,
      rangeMaxPct: 20,
      horizonDays: 30,
      paths: 1000,
      seed: 42,
    };

    const zeroFee = runMonteCarloSimulation({ ...base, feeAprPct: 0 });
    const highFee = runMonteCarloSimulation({ ...base, feeAprPct: 80 });

    expect(zeroFee.expectedFeesUsd).toBe(0);
    // With zero fees, CLMM concave value <= HODL value on every path
    expect(zeroFee.expectedLpNetUsd).toBeLessThanOrEqual(zeroFee.expectedHodlNetUsd);
    // Adding fees boosts expected LP net PnL without changing HODL net PnL
    expect(highFee.expectedFeesUsd).toBeGreaterThan(0);
    expect(highFee.expectedLpNetUsd).toBeGreaterThan(zeroFee.expectedLpNetUsd);
    expect(highFee.expectedHodlNetUsd).toBe(zeroFee.expectedHodlNetUsd);
  });
});

vi.mock("@/lib/coingecko", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/coingecko")>();
  const mockPool = (address: string, baseSymbol: string, quoteSymbol: string, priceUsd: number): SolanaPool => ({
    address,
    observation: { source: "coingecko-pro", observedAt: Date.now() },
    name: `${baseSymbol} / ${quoteSymbol}`,
    baseSymbol,
    quoteSymbol,
    baseMint: baseSymbol === "NVDAx" ? "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh" : baseSymbol === "PAXG"
      ? "5GgRAEmv8ZxF2PR5hY72Qs5x1bnQ6UK2RbTPoqJ3wSwW"
      : "So11111111111111111111111111111111111111112",
    quoteMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    dexId: "raydium",
    dexName: "Raydium CLMM",
    priceUsd,
    priceChange24h: 1.5,
    volume24hUsd: 12_000_000,
    reserveUsd: 8_000_000,
    fdvUsd: null,
    buys24h: 1200,
    sells24h: 1100,
    poolCreatedAt: "2024-01-01T00:00:00Z",
    feeTierBps: 25,
    estimatedBaseApr: 136.8,
    healthScore: 92,
    healthLabel: "Strong",
    isSolPaired: quoteSymbol === "SOL",
    geckoTerminalUrl: `https://www.geckoterminal.com/solana/pools/${address}`,
    jupiterSwapUrl: `https://jup.ag/swap/USDC-${baseSymbol}_MINT`,
  });

  const nvdaxCloses = REALISTIC_SOL_CLOSES.map((p, idx) =>
    Number((118 + (p - 142) * 0.65 + (idx % 3 === 0 ? 1.8 : -0.7)).toFixed(2))
  );

  return {
    ...actual,
    fetchSolanaPools: vi.fn(async (query?: string) => {
      if (query === "7qbRF6YsyGuLUVs6Y1q64bdVrfe4ZcUUz1JRdoVNUJnm") {
        return { pools: [mockPool(query, "NVDAx", "USDC", 145.2)], source: "coingecko-pro" as const };
      }
      if (query?.toUpperCase() === "PAXG") {
        return {
          pools: [mockPool("PAXG_POOL_1", "PAXG", "USDC", 2725)],
          source: "coingecko-pro" as const,
        };
      }
      return {
        pools: [mockPool("SOL_USDC_POOL_1", "SOL", "USDC", 184.5)],
        source: "coingecko-pro" as const,
      };
    }),
    fetchPoolOhlcv90d: vi.fn(async (poolAddress: string) => {
      const values = poolAddress === "PAXG_POOL_1" ? REALISTIC_PAXG_CLOSES
        : poolAddress === "SOL_USDC_POOL_1" ? REALISTIC_SOL_CLOSES : nvdaxCloses;
      const start = (Math.floor(Date.now() / 86_400_000) - values.length) * 86_400_000;
      return { candles: makeCandles(values, new Date(start).toISOString()),
        timeframe: "day", observedAt: Date.now(), source: "coingecko-pro" as const };
    }),
  };
});

describe("POST /api/quant route", () => {
  it("refuses to redistribute a requested gold hedge when PAXG history is unavailable", async () => {
    const { POST } = await import("@/app/api/quant/route");
    const { fetchSolanaPools } = await import("@/lib/coingecko");
    const primary = await fetchSolanaPools("7qbRF6YsyGuLUVs6Y1q64bdVrfe4ZcUUz1JRdoVNUJnm");
    vi.mocked(fetchSolanaPools).mockResolvedValueOnce(primary).mockResolvedValueOnce({ pools: [], source: "coingecko-pro" });
    const res = await POST(new NextRequest("http://localhost/api/quant", {
      method: "POST", body: JSON.stringify({
        poolAddress: "7qbRF6YsyGuLUVs6Y1q64bdVrfe4ZcUUz1JRdoVNUJnm",
        baseSymbol: "NVDAx", spotPrice: 145, goldWeightPct: 25, usdcWeightPct: 15,
      }),
    }));
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ code: "HISTORY_UNAVAILABLE", missingAsset: "PAXG" });
  });

  it("returns monteCarlo, portfolio, correlation, candleCount, source, computedAt with multi-asset alignment", async () => {
    const { POST } = await import("@/app/api/quant/route");
    const req = new NextRequest("http://localhost:3000/api/quant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        poolAddress: "7qbRF6YsyGuLUVs6Y1q64bdVrfe4ZcUUz1JRdoVNUJnm",
        baseSymbol: "NVDAx",
        spotPrice: 145.2,
        capitalUsd: 10_000,
        rangeMinPct: -15,
        rangeMaxPct: 20,
        feeTierBps: 25,
        volume24hUsd: 4_500_000,
        reserveUsd: 3_200_000,
        goldWeightPct: 25,
        usdcWeightPct: 15,
        horizonDays: 30,
      }),
    });

    const res = await POST(req);
    expect(res.status).toBe(200);
    const data = await res.json();

    expect(data.source).toBe("coingecko-pro");
    expect(data.candleCount).toBe(REALISTIC_SOL_CLOSES.length);
    expect(typeof data.computedAt).toBe("string");

    // Monte Carlo fan chart & barrier probabilities
    expect(data.monteCarlo.paths).toBe(1000);
    expect(data.monteCarlo.fanChart).toHaveLength(31);
    expect(data.monteCarlo.probStayInRangePct).toBeGreaterThanOrEqual(0);
    expect(data.monteCarlo.probStayInRangePct).toBeLessThanOrEqual(100);

    // Portfolio analytics & VaR/CVaR invariants
    expect(data.portfolio.cvar95Pct).toBeLessThanOrEqual(data.portfolio.var95Pct);
    expect(data.portfolio.backtestSeries).toHaveLength(REALISTIC_SOL_CLOSES.length);

    // 4x4 Correlation matrix: NVDAx, PAXG, SOL, USDC
    expect(data.correlation.labels).toEqual(["NVDAx", "PAXG", "SOL", "USDC"]);
    expect(data.correlation.matrix).toHaveLength(4);
    for (let i = 0; i < 4; i++) {
      expect(data.correlation.matrix[i][i]).toBe(i === 3 ? null : 1);
      for (let j = 0; j < 4; j++) {
        expect(data.correlation.matrix[i][j]).toBe(data.correlation.matrix[j][i]);
      }
    }
  });

  it("rejects invalid payloads with 400", async () => {
    const { POST } = await import("@/app/api/quant/route");
    const req = new NextRequest("http://localhost:3000/api/quant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        poolAddress: "",
        spotPrice: -5,
        capitalUsd: 1000,
        rangeMinPct: -10,
        rangeMaxPct: 10,
        goldWeightPct: 20,
        usdcWeightPct: 20,
      }),
    });

    const res = await POST(req);
    expect(res.status).toBe(400);
  });
});

describe("GET /api/terminal/trades-holders & /api/terminal/markets routes", () => {
  it("parses buy/sell base-token USD prices, Pro top_holders, and relatedPools cleanly", async () => {
    const prevKey = process.env.COINGECKO_API_KEY;
    process.env.COINGECKO_API_KEY = "test-pro-key";

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/api/v3/key")) return Response.json({
        monthly_call_credit: 500000, current_total_monthly_calls: 1, current_remaining_monthly_calls: 499999,
      });
      if (url.includes("/trades")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                attributes: {
                  tx_hash: "tx_buy_1",
                  block_timestamp: "2026-12-04T13:50:00Z",
                  kind: "buy",
                  from_token_amount: "15000",
                  to_token_amount: "13636.36",
                  price_from_in_usd: "1.0",
                  price_to_in_usd: "1.10",
                  volume_in_usd: "15000",
                  tx_from_address: "MakerBuy111",
                  is_anomalous: false,
                },
              },
              {
                attributes: {
                  tx_hash: "tx_sell_1",
                  block_timestamp: "2026-12-04T13:49:00Z",
                  kind: "sell",
                  from_token_amount: "500",
                  to_token_amount: "545",
                  price_from_in_usd: "1.09",
                  price_to_in_usd: "1.0",
                  volume_in_usd: "545",
                  tx_from_address: "MakerSell222",
                  is_anomalous: true,
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url.includes("/top_holders")) {
        return new Response(
          JSON.stringify({
            data: {
              attributes: {
                holders: [
                  {
                    rank: 1,
                    address: "Holder111",
                    label: "Jupiter Treasury",
                    amount: "50000000",
                    percentage: "12.5",
                    value: "55000000",
                  },
                  {
                    rank: 2,
                    address: "Holder222",
                    label: null,
                    amount: "10000000",
                    percentage: "2.5",
                    // No USD value supplied. Only matching pool metadata can price it.
                  },
                ],
              },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url.includes("/pools?")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "solana_8sLbNZoA1cfnvMJLPfp98ZLAnFSYCFApfJKMbiXNLwxj",
                attributes: {
                  address: "8sLbNZoA1cfnvMJLPfp98ZLAnFSYCFApfJKMbiXNLwxj",
                  name: "JUP / USDC 0.25%",
                  base_token_price_usd: "1.10",
                  quote_token_price_usd: "1.00",
                  price_change_percentage: { h24: "4.25" },
                  volume_usd: { h24: "18500000" },
                  reserve_in_usd: "9200000",
                  transactions: { h24: { buys: 4200, sells: 3800 } },
                },
                relationships: {
                  base_token: { data: { id: "solana_JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN" } },
                  quote_token: { data: { id: "solana_EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" } },
                  dex: { data: { id: "raydium-clmm" } },
                },
              },
            ],
            included: [
              { id: "solana_JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", type: "token", attributes: { symbol: "JUP", address: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN" } },
              { id: "solana_EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", type: "token", attributes: { symbol: "USDC", address: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" } },
              { id: "raydium-clmm", type: "dex", attributes: { name: "Raydium CLMM" } },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response("Not found", { status: 404 });
    });

    try {
      const { GET } = await import("@/app/api/terminal/trades-holders/route");
      const req = new NextRequest(
        "http://localhost:3000/api/terminal/trades-holders?pool=Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE&mint=JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN"
      );
      const res = await GET(req);
      expect(res.status).toBe(200);
      const body = await res.json();

      expect(body.source).toBe("coingecko-pro");
      expect(body.trades).toHaveLength(2);
      // Buy uses price_to_in_usd ($1.10), sell uses price_from_in_usd ($1.09) — never USDC $1.00
      expect(body.trades[0].priceUsd).toBe(1.1);
      expect(body.trades[0].isWhale).toBe(true);
      expect(body.trades[0].toTokenAmount).toBe(13636.36);
      expect(body.trades[1].priceUsd).toBe(1.09);
      expect(body.trades[1].isWhale).toBe(false);
      expect(body.trades[1].isAnomalous).toBe(true);

      expect(body.holders).toHaveLength(2);
      expect(body.holders[1].valueUsd).toBe(11_000_000);
      expect(body.holders[0]).toEqual({
        rank: 1,
        address: "Holder111",
        label: "Jupiter Treasury",
        amount: 50_000_000,
        percentage: 12.5,
        valueUsd: 55_000_000,
      });

      expect(body.relatedPools).toHaveLength(1);
      expect(body.relatedPools[0]).toMatchObject({
        address: "8sLbNZoA1cfnvMJLPfp98ZLAnFSYCFApfJKMbiXNLwxj",
        name: "JUP / USDC",
        dexName: "Raydium CLMM",
        priceUsd: 1.1,
        txns24h: 8000,
        feeTierBps: 25,
      });
    } finally {
      fetchSpy.mockRestore();
      if (prevKey === undefined) delete process.env.COINGECKO_API_KEY;
      else process.env.COINGECKO_API_KEY = prevKey;
    }
  });

  it("downsamples 168-pt sparklines to 42 pts, filters markets by q, and resolves symbol to pool", async () => {
    const spark168 = Array.from({ length: 168 }, (_, i) => 60 + i * 0.05);
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      return new Response(
        JSON.stringify([
          {
            id: "solana",
            symbol: "sol",
            name: "Solana",
            image: "https://example.com/sol.png",
            current_price: 68.35,
            market_cap: 35_000_000_000,
            market_cap_rank: 5,
            fully_diluted_valuation: 40_000_000_000,
            total_volume: 3_200_000_000,
            high_24h: 70.1,
            low_24h: 65.2,
            price_change_percentage_1h_in_currency: 0.45,
            price_change_percentage_24h_in_currency: 2.34,
            price_change_percentage_7d_in_currency: -4.12,
            circulating_supply: 512_000_000,
            total_supply: 590_000_000,
            max_supply: null,
            ath: 293.31,
            ath_change_percentage: -76.7,
            sparkline_in_7d: { price: spark168 },
          },
          {
            id: "jupiter-exchange-solana",
            symbol: "jup",
            name: "Jupiter",
            image: "https://example.com/jup.png",
            current_price: 1.12,
            market_cap: 3_000_000_000,
            market_cap_rank: 42,
            fully_diluted_valuation: 11_200_000_000,
            total_volume: 180_000_000,
            high_24h: 1.15,
            low_24h: 1.08,
            price_change_percentage_1h_in_currency: -0.2,
            price_change_percentage_24h_in_currency: 3.1,
            price_change_percentage_7d_in_currency: 8.5,
            circulating_supply: 2_680_000_000,
            total_supply: 10_000_000_000,
            max_supply: 10_000_000_000,
            ath: 2.0,
            ath_change_percentage: -44.0,
            sparkline_in_7d: { price: spark168 },
          },
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    });

    try {
      const { GET } = await import("@/app/api/terminal/markets/route");

      // Mode B: Category list + search filter
      const listRes = await GET(
        new NextRequest("http://localhost:3000/api/terminal/markets?category=solana-ecosystem&q=sol")
      );
      expect(listRes.status).toBe(200);
      const listBody = await listRes.json();
      expect(listBody.category).toBe("solana-ecosystem");
      expect(listBody.coins).toHaveLength(1);
      expect(listBody.coins[0].symbol).toBe("SOL");
      expect(listBody.coins[0].sparkline7d).toHaveLength(42);
      expect(listBody.coins[0].sparkline7d[0]).toBeCloseTo(spark168[0], 4);
      expect(listBody.coins[0].sparkline7d[41]).toBeCloseTo(spark168[167], 4);

      // Mode A: resolveSymbol -> highest-liquidity Solana DEX pool
      const resolveRes = await GET(
        new NextRequest("http://localhost:3000/api/terminal/markets?resolveSymbol=PAXG")
      );
      expect(resolveRes.status).toBe(200);
      const resolveBody = await resolveRes.json();
      expect(resolveBody.resolvedPool).not.toBeNull();
      expect(resolveBody.resolvedPool.baseSymbol).toBe("PAXG");
    } finally {
      fetchSpy.mockRestore();
    }
  });
});


