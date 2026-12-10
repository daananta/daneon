import { describe, expect, it } from "vitest";
import {
  computeBasketBacktest,
  computeExecutionQuality,
  computeLpSimulation,
  computeShockwave,
} from "@/lib/quant";
import { SOL_MINT, USDC_MINT } from "@/lib/solana-onchain";
import type { OhlcvCandle, SolanaPool } from "@/lib/types";

function makePool(overrides: Partial<SolanaPool> = {}): SolanaPool {
  return {
    address: "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE",
    name: "SOL / USDC",
    baseSymbol: "SOL",
    quoteSymbol: "USDC",
    baseMint: SOL_MINT,
    quoteMint: USDC_MINT,
    dexId: "orca",
    dexName: "Orca",
    priceUsd: 100,
    priceChange24h: 1.5,
    volume24hUsd: 40_000_000,
    reserveUsd: 12_000_000,
    fdvUsd: 50_000_000_000,
    buys24h: 6_000,
    sells24h: 5_500,
    poolCreatedAt: "2024-01-01T00:00:00Z",
    feeTierBps: 4,
    estimatedBaseApr: 48,
    healthScore: 95,
    healthLabel: "Strong",
    isSolPaired: false,
    geckoTerminalUrl: "https://www.geckoterminal.com/solana/pools/test",
    jupiterSwapUrl: `https://jup.ag/swap/USDC-${SOL_MINT}`,
    ...overrides,
  };
}

function makeCandles(closes: number[], startTs = 1_700_000_000): OhlcvCandle[] {
  return closes.map((c, i) => ({
    timestamp: startTs + i * 86_400,
    dateLabel: `D${i + 1}`,
    open: c,
    high: c * 1.02,
    low: c * 0.98,
    close: c,
    volume: 1_000_000,
  }));
}

describe("quant.ts deterministic LP, Shockwave, Basket Backtest & Execution Math", () => {
  it("enforces strict IL <= 0 (Jensen's Inequality) across symmetric and highly asymmetric CLMM ranges", () => {
    const pool = makePool({ priceUsd: 100 });
    const candles = makeCandles([100, 102, 99, 104, 97, 101, 100]);

    for (const [rangeMinPct, rangeMaxPct] of [
      [-15, 15],
      [-5, 50],
      [-40, 5],
      [-2, 80],
    ] as const) {
      const sim = computeLpSimulation({
        pool,
        candles,
        capitalUsd: 10_000,
        rangeMinPct,
        rangeMaxPct,
      });

      expect(sim.ilAtMinPct).toBeLessThanOrEqual(0);
      expect(sim.ilAtMaxPct).toBeLessThanOrEqual(0);
      expect(sim.payoffCurve.length).toBeGreaterThan(0);
      for (const pt of sim.payoffCurve) {
        expect(pt.ilPct).toBeLessThanOrEqual(0);
      }

      // Fees 30d uses exact 30/365 convention
      const expected30d = Number(((10_000 * (sim.estFeeApr / 100) * 30) / 365).toFixed(2));
      expect(sim.estFees30dUsd).toBeCloseTo(expected30d, 2);
    }
  });

  it("uses unified conservative PAXG crash beta (-3.0% at -30% crash) and amplifies SOL-paired compound risk", () => {
    const solUsdcPool = makePool({ baseSymbol: "SOL", quoteSymbol: "USDC", isSolPaired: false });
    const memeSolPool = makePool({
      name: "MEME / SOL",
      baseSymbol: "MEME",
      quoteSymbol: "SOL",
      reserveUsd: 180_000,
      isSolPaired: true,
    });

    const usdcShock = computeShockwave({
      pool: solUsdcPool,
      capitalUsd: 10_000,
      shockPct: -30,
      hedgeShiftPct: 40,
      rangeMinPct: -15,
      rangeMaxPct: 15,
    });

    const paxgNode = usdcShock.nodes.find((n) => n.symbol === "PAXG Gold");
    expect(paxgNode?.impactPct).toBe(-3); // unified with GenUI 3-Strategy Desk & Wallet Surgery
    expect(usdcShock.drawdownSavedUsd).toBeGreaterThan(0);
    expect(usdcShock.hedgedImpactPct).toBeGreaterThan(usdcShock.unhedgedImpactPct);
    expect(usdcShock.compoundSolRisk).toBe(false);

    // Positive shock gives modest +0.25 gold upside (+5% at +20%)
    const upShock = computeShockwave({
      pool: solUsdcPool,
      capitalUsd: 10_000,
      shockPct: 20,
      hedgeShiftPct: 30,
      rangeMinPct: -15,
      rangeMaxPct: 15,
    });
    expect(upShock.nodes.find((n) => n.symbol === "PAXG Gold")?.impactPct).toBe(5);

    const solPairedShock = computeShockwave({
      pool: memeSolPool,
      capitalUsd: 10_000,
      shockPct: -30,
      hedgeShiftPct: 40,
      rangeMinPct: -15,
      rangeMaxPct: 15,
    });
    expect(solPairedShock.compoundSolRisk).toBe(true);
    expect(solPairedShock.unhedgedImpactPct).toBeLessThan(usdcShock.unhedgedImpactPct);
  });

  it("holds gold flat at 100 when goldCandles are omitted (zero fabricated sine-wave drift) and joins real goldCandles by timestamp", () => {
    const startTs = 1_700_000_000;
    const solCandles = makeCandles([100, 90, 80, 110, 120], startTs);

    // 100% Gold without real goldCandles -> strictly flat 100.0 (never synthetic sine wave!)
    const flatGold = computeBasketBacktest({
      candles: solCandles,
      activeWeightPct: 0,
      goldWeightPct: 100,
      usdcWeightPct: 0,
    });
    expect(flatGold.basketReturnPct).toBe(0);
    expect(flatGold.maxDrawdownPct).toBe(0);
    expect(flatGold.series.every((p) => p.basketIndex === 100)).toBe(true);

    // With staggered real goldCandles (only days 0, 2, 4), lookup aligns strictly by timestamp
    const goldCandles: OhlcvCandle[] = [
      { timestamp: startTs, dateLabel: "D1", open: 2000, high: 2010, low: 1990, close: 2000, volume: 100 },
      { timestamp: startTs + 2 * 86_400, dateLabel: "D3", open: 2100, high: 2110, low: 2090, close: 2100, volume: 100 },
      { timestamp: startTs + 4 * 86_400, dateLabel: "D5", open: 2200, high: 2210, low: 2190, close: 2200, volume: 100 },
    ];
    const joined = computeBasketBacktest({
      candles: solCandles,
      goldCandles,
      activeWeightPct: 50,
      goldWeightPct: 50,
      usdcWeightPct: 0,
    });
    // Day 5: SOL = 120 (+20%), Gold = 2200/2000 = 110 (+10%) => 50/50 basket = 115 (+15%)
    expect(joined.basketReturnPct).toBeCloseTo(15, 2);
    expect(joined.benchmarkReturnPct).toBeCloseTo(20, 2);
    expect(joined.series[1].basketIndex).toBeCloseTo(0.5 * 90 + 0.5 * 100, 2); // day 2 holds day 1 gold (2000)

    // Edge case: < 2 candles returns safe zeroed structure
    const empty = computeBasketBacktest({
      candles: solCandles.slice(0, 1),
      activeWeightPct: 50,
      goldWeightPct: 25,
      usdcWeightPct: 25,
    });
    expect(empty.series).toHaveLength(0);
    expect(empty.basketReturnPct).toBe(0);
  });

  it("scales execution slippage monotonically with order size and recommends splits on thin liquidity", () => {
    const thinPool = makePool({ reserveUsd: 200_000, feeTierBps: 25 });
    const small = computeExecutionQuality(thinPool, 500);
    const large = computeExecutionQuality(thinPool, 25_000);

    expect(large.estimatedSlippagePct).toBeGreaterThan(small.estimatedSlippagePct);
    expect(large.recommendedSplits).toBeGreaterThan(1);
    expect(large.verdict).toBe("High Slippage Risk");
    expect(small.verdict).toBe("Clean Fill");
  });

  it("accrues strictly 0 LP fees outside active CLMM range [rangeMin, rangeMax] while accruing positive fees inside range", () => {
    const pool = makePool({ priceUsd: 100, estimatedBaseApr: 48 });
    const candles = makeCandles([100, 102, 99, 104, 97, 101, 100]);
    const sim = computeLpSimulation({
      pool,
      candles,
      capitalUsd: 10_000,
      rangeMinPct: -15,
      rangeMaxPct: 15,
    });

    const outOfRangePts = sim.payoffCurve.filter(
      (pt) => pt.simulatedPrice < sim.minPrice || pt.simulatedPrice > sim.maxPrice,
    );
    const inRangePts = sim.payoffCurve.filter(
      (pt) => pt.simulatedPrice >= sim.minPrice && pt.simulatedPrice <= sim.maxPrice,
    );

    expect(outOfRangePts.length).toBeGreaterThan(0);
    expect(inRangePts.length).toBeGreaterThan(0);
    for (const pt of outOfRangePts) {
      expect(pt.feesIncludedUsd).toBeCloseTo(pt.lpValueUsd, 6);
    }
    for (const pt of inRangePts) {
      expect(pt.feesIncludedUsd).toBeGreaterThan(pt.lpValueUsd);
    }
  });
});
