import { describe, expect, it, vi } from "vitest";
import { buildExecutionFlowFromGenUi } from "@/lib/execution-flow";
import { buildExecutionFlowGraph, WALLET_ROOT_NODE_ID } from "@/lib/execution-graph";
import {
  buildGenUiMarketContext,
  evaluateGenUiApp,
  resolveSpecCoupledPool,
} from "@/lib/genui-engine";
import type { GatheredEvidence } from "@/lib/genui/types";
import {
  buildStarterFallbackIR,
  compileStrategyIR,
  detectStructuralInvalidAddress,
  extractRequiredAssets,
  isLossBudgetMode,
  runAstPhysicsGuard,
  translatePromptToStrategyIR,
  tryParseExplicitCommandToIR,
  validateStrategyIR,
} from "@/lib/strategy-ir";
import { rehydratePatchedSpec, stripSpecForLlmPatch } from "@/lib/strategy-ir/computed-compactor";
import { runAgentGenUi } from "@/lib/agent-genui";
import { SOL_MINT, USDC_MINT } from "@/lib/solana-onchain";
import type { SolanaPool } from "@/lib/types";

const WIF_MINT = "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm";
const PAXG_MINT = "5GgRAEmv8ZxF2PR5hY72Qs5x1bnQ6UK2RbTPoqJ3wSwW";

const SOL_POOL: SolanaPool = {
  observation: { source: "coingecko-pro", observedAt: Date.now() },
  address: "HJPjoWUrhoZzkNfRpHuieeFk9WcZWjwy6PBjZ81ngndJ",
  name: "SOL / USDC",
  baseSymbol: "SOL",
  quoteSymbol: "USDC",
  baseMint: SOL_MINT,
  quoteMint: USDC_MINT,
  dexId: "orca",
  dexName: "Orca",
  priceUsd: 100,
  priceChange24h: 2.1,
  volume24hUsd: 80_000_000,
  reserveUsd: 25_000_000,
  buys24h: 21_000,
  sells24h: 19_000,
  feeTierBps: 25,
  estimatedBaseApr: 45,
  fdvUsd: 50_000_000_000,
  poolCreatedAt: "2024-01-01T00:00:00Z",
  healthScore: 95,
  healthLabel: "Strong",
  isSolPaired: false,
  geckoTerminalUrl: "https://www.geckoterminal.com/solana/pools/HJPjoWUrhoZzkNfRpHuieeFk9WcZWjwy6PBjZ81ngndJ",
  jupiterSwapUrl: "https://jup.ag/swap/USDC-SOL",
};

const WIF_POOL: SolanaPool = {
  ...SOL_POOL,
  address: "EP2ib6dYdEeqD8MfE2ezHCxX3kP3K2eLKkirfPm5eyMx",
  name: "WIF / USDC",
  baseSymbol: "WIF",
  baseMint: WIF_MINT,
  priceUsd: 0.1172,
  reserveUsd: 4_500_000,
  volume24hUsd: 18_000_000,
  estimatedBaseApr: 68,
};

const PAXG_POOL: SolanaPool = {
  ...SOL_POOL,
  address: "PAXGPool11111111111111111111111111111111111",
  name: "PAXG / USDC",
  baseSymbol: "PAXG",
  baseMint: PAXG_MINT,
  priceUsd: 3_050,
  reserveUsd: 6_000_000,
  volume24hUsd: 2_500_000,
  estimatedBaseApr: 12,
};

function makeEvidence(overrides: Partial<GatheredEvidence> = {}): GatheredEvidence {
  return {
    pools: [SOL_POOL, PAXG_POOL, WIF_POOL],
    primaryPool: SOL_POOL,
    poolsByMint: {
      [SOL_MINT]: SOL_POOL,
      [PAXG_MINT]: PAXG_POOL,
      [WIF_MINT]: WIF_POOL,
    },
    risk: null,
    jupiter: null,
    volatility: null,
    ...overrides,
  };
}

describe("Typed Strategy IR Validator (0 Regex invariants)", () => {
  it("hard-rejects borrow legs when leverageAllowed is false", () => {
    const res = validateStrategyIR({
      mode: "strategy",
      locale: "vi",
      capital: { amount: 10_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      shockRange: { minPct: -40, maxPct: 40 },
      wantsBacktest90d: false,
      leverageAllowed: false,
      legs: [
        { id: "sol_spot", kind: "spot", asset: "SOL", funding: { source: "wallet", weightPct: 100 } },
        { id: "bad_borrow", kind: "borrow", protocol: "kamino", collateralLegId: "sol_spot", borrowAsset: "USDC", ltvPct: 40 },
      ],
    });
    expect(res.ok).toBe(false);
    expect(res.errors.some((e) => e.includes("leverageAllowed is false"))).toBe(true);
  });

  it("rejects cycles, missing leg references, degenerate LP pairs, and LTV >= liquidation threshold", () => {
    const cycleRes = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 5_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      shockRange: { minPct: -30, maxPct: 30 },
      wantsBacktest90d: false,
      leverageAllowed: false,
      legs: [
        { id: "a", kind: "spot", asset: "SOL", funding: { source: "leg", legId: "b", sharePct: 100 } },
        { id: "b", kind: "spot", asset: "WIF", funding: { source: "leg", legId: "a", sharePct: 100 } },
      ],
    });
    expect(cycleRes.ok).toBe(false);
    expect(cycleRes.errors.some((e) => e.includes("Cyclic"))).toBe(true);

    const degLp = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 5_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      shockRange: { minPct: -30, maxPct: 30 },
      wantsBacktest90d: false,
      leverageAllowed: false,
      legs: [
        { id: "lp_bad", kind: "clmm-lp", dex: "orca", baseAsset: "USDC", quoteAsset: "USDC", lowerPct: 15, upperPct: 15, funding: { source: "wallet", weightPct: 100 } },
      ],
    });
    expect(degLp.ok).toBe(false);

    const badLtv = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 100, denomination: "token", symbol: "SOL" },
      horizonDays: 30,
      shockRange: { minPct: -30, maxPct: 30 },
      wantsBacktest90d: false,
      leverageAllowed: true,
      legs: [
        { id: "s1", kind: "stake", protocol: "jito", inputAsset: "SOL", outputAsset: "jitoSOL", funding: { source: "wallet", weightPct: 100 } },
        { id: "b1", kind: "borrow", protocol: "kamino", collateralLegId: "s1", borrowAsset: "USDC", ltvPct: 85, liquidationThresholdPct: 80 },
      ],
    });
    expect(badLtv.ok).toBe(false);
  });

  it("normalizes wallet weights to exact 100% and extracts required assets cleanly", () => {
    const res = validateStrategyIR({
      mode: "strategy",
      locale: "vi",
      capital: { amount: 9_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      shockRange: { minPct: -40, maxPct: 40 },
      wantsBacktest90d: false,
      leverageAllowed: false,
      legs: [
        { id: "l1", kind: "spot", asset: "WIF", funding: { source: "wallet", weightPct: 33 } },
        { id: "l2", kind: "spot", asset: "PAXG", funding: { source: "wallet", weightPct: 33 } },
        { id: "l3", kind: "reserve", asset: "USDC", funding: { source: "wallet", weightPct: 33 } },
      ],
    });
    expect(res.ok).toBe(true);
    const sum = res.ir!.legs.reduce(
      (acc, l) => acc + ("funding" in l && l.funding.source === "wallet" ? l.funding.weightPct : 0),
      0,
    );
    expect(sum).toBeCloseTo(100, 5);
    const req = extractRequiredAssets(res.ir!);
    expect(req.primaryAsset).toBe("WIF");
    expect(req.poolSymbols).toContain("WIF");
    expect(req.poolSymbols).toContain("PAXG");
  });
});

describe("10 Immortal Strategy Scenarios — Single Typed IR Compiler", () => {
  it("Scenario 1: WIF $2,500 + SL -15% / TP +35% binds exact WIF header pill, live slippage, and conditional TP/SL branches", () => {
    const ir = validateStrategyIR({
      mode: "token-audit",
      locale: "vi",
      capital: { amount: 2_500, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      shockRange: { minPct: -30, maxPct: 50 },
      wantsBacktest90d: false,
      leverageAllowed: false,
      legs: [
        { id: "buy_wif", kind: "spot", asset: "WIF", funding: { source: "wallet", weightPct: 100 }, stopLossPct: 15, takeProfitPct: 35 },
      ],
    }).ir!;

    const observedAt = Date.now();
    const evidence = makeEvidence({
      primaryPool: WIF_POOL,
      jupiter: {
        quote: {
          inputMint: USDC_MINT,
          outputMint: WIF_MINT,
          inAmount: "2500000000", network: "solana", inputDecimals: 6, observedAt,
          otherAmountThreshold: "21143750000",
          outAmount: "21250000000",
          inAmountUi: 2_500,
          outAmountUi: 21_250,
          outputDecimals: 6,
          amountUsd: 2_500,
          swapUsdValue: 2_500,
          effectivePriceUsd: 0.1176,
          priceImpactPct: 0.42,
          jupiterPriceImpactPct: 0.42,
          singlePoolImpactPct: 0.55,
          slippageSavingsPct: 0.13,
          slippageSavingsUsd: 3.25,
          slippageBps: 50,
          routePlan: [{ dexLabel: "Raydium", percent: 100, inputMint: USDC_MINT, outputMint: WIF_MINT, ammKey: WIF_POOL.address }],
          dexLabels: ["Raydium"],
          verdict: "Clean Direct Fill",
          verdictDetail: "Direct fill via Raydium",
          source: "jupiter-live",
          contextSlot: 310_000_000,
          timeTakenMs: 42,
        },
        comparisonCurve: [],
        fetchedAt: new Date(observedAt).toISOString(),
        recommendedSplits: 1,
      },
    });

    const compiled = compileStrategyIR(ir, evidence);
    expect(compiled.spec.mathAudit?.verified).toBe(true);
    expect(compiled.spec.evaluatedSpotSymbol).toBe("WIF");
    expect(compiled.spec.evaluatedSpotMint).toBe(WIF_MINT);
    expect(compiled.spec.evaluatedSpotPriceUsd).toBeCloseTo(0.1172, 4);
    expect(compiled.spec.swapTargetSymbol).toBe("WIF");

    // Verify coupled pool resolution NEVER binds SOL symbol with WIF price!
    const coupled = resolveSpecCoupledPool(compiled.spec, SOL_POOL, [SOL_POOL, WIF_POOL]);
    expect(coupled.symbol).toBe("WIF");
    expect(coupled.priceUsd).toBeCloseTo(0.1172, 4);

    const ev = evaluateGenUiApp(compiled.spec, undefined, buildGenUiMarketContext(WIF_POOL));
    expect(ev.formulaErrors).toEqual([]);
    expect(ev.values.slippagePct).toBeCloseTo(0.42, 2);
    expect(ev.computed.buy_wif_slPrice).toBeCloseTo(0.1172 * 0.85, 4);
    expect(ev.computed.buy_wif_tpPrice).toBeCloseTo(0.1172 * 1.35, 4);

    const graph = buildExecutionFlowGraph(ev.executionSteps, ev.executionEdges, "vi");
    expect(graph.edges.filter((e) => e.kind === "conditional").length).toBe(2);
    expect(graph.topology).toBe("conditional");
  });

  it("Scenario 2: CLMM LP SOL/USDC ±15% + real 90d CoinGecko backtest (IL <= 0, monotonic APR, 0 synthetic sine waves)", () => {
    const ir = validateStrategyIR({
      mode: "strategy",
      locale: "vi",
      capital: { amount: 5_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 90,
      shockRange: { minPct: -40, maxPct: 50 },
      wantsBacktest90d: true,
      leverageAllowed: false,
      legs: [
        { id: "lp_sol", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 15, upperPct: 15, funding: { source: "wallet", weightPct: 100 } },
      ],
    }).ir!;

    const realCandles = Array.from({ length: 30 }, (_, i) => ({
      t: 1_730_000_000 + i * 86_400,
      d: `Day ${i + 1}`,
      c: 100 * (1 + ((i % 7) - 3) * 0.025),
      h: 100 * (1 + ((i % 7) - 2) * 0.025),
      l: 100 * (1 + ((i % 7) - 4) * 0.025),
    }));

    const compiled = compileStrategyIR(ir, makeEvidence({ ohlcvCandles: realCandles, ohlcvSource: "CoinGecko Pro" }));
    expect(compiled.spec.mathAudit?.verified).toBe(true);
    const mkt = buildGenUiMarketContext(SOL_POOL);

    // Check IL <= 0 across every shock & strictly decreasing effApr as range widens
    for (const shock of [-40, -25, -15, 0, 15, 30, 50]) {
      const ev = evaluateGenUiApp(compiled.spec, { shockPct: shock }, mkt);
      expect(ev.computed.lp_sol_ilUsd).toBeLessThanOrEqual(1e-6);
      if (shock === 0) expect(Math.abs(ev.computed.lp_sol_ilUsd)).toBeLessThan(1e-6);
    }

    const aprs = [10, 15, 30, 50].map(
      (r) => evaluateGenUiApp(compiled.spec, { rangePct: r }, mkt).computed.lp_sol_effApr,
    );
    expect(aprs[0]).toBeGreaterThan(aprs[1]);
    expect(aprs[1]).toBeGreaterThan(aprs[2]);
    expect(aprs[2]).toBeGreaterThan(aprs[3]);

    // Real 90d backtest updates instantaneously on slider drag (0ms, zero synthetic fallback)
    const ev15 = evaluateGenUiApp(compiled.spec, { rangePct: 15 }, mkt);
    const ev35 = evaluateGenUiApp(compiled.spec, { rangePct: 35 }, mkt);
    const bt15 = ev15.widgets.find((w) => w.type === "historical-backtest");
    const bt35 = ev35.widgets.find((w) => w.type === "historical-backtest");
    expect(bt15?.type === "historical-backtest" && Boolean(bt15.isSyntheticFallback)).toBe(false);
    expect(bt15 && bt15.type === "historical-backtest" && bt15.points.length).toBe(30);
    if (bt15?.type === "historical-backtest" && bt35?.type === "historical-backtest") {
      expect(bt35.inRangePct).toBeGreaterThanOrEqual(bt15.inRangePct);
    }
  });

  it("Scenario 3: Loop ×3 (100 SOL -> Jito -> Kamino LTV 50% ×3, 60d) preserves exact 60d horizon, geometric leverage 1.875x, zero double-count, and loop-back edge", () => {
    const ir = validateStrategyIR({
      mode: "strategy",
      locale: "vi",
      capital: { amount: 100, denomination: "token", symbol: "SOL" },
      horizonDays: 60,
      shockRange: { minPct: -40, maxPct: 40 },
      wantsBacktest90d: false,
      leverageAllowed: true,
      legs: [
        { id: "stake_jito", kind: "stake", protocol: "jito", inputAsset: "SOL", outputAsset: "jitoSOL", apyPct: 7, funding: { source: "wallet", weightPct: 100 } },
        { id: "borrow_kamino", kind: "borrow", protocol: "kamino", collateralLegId: "stake_jito", borrowAsset: "USDC", ltvPct: 50, borrowAprPct: 8, liquidationThresholdPct: 80, loopIterations: 3 },
      ],
    }).ir!;

    const compiled = compileStrategyIR(ir, makeEvidence());
    expect(compiled.spec.mathAudit?.verified).toBe(true);
    const mkt = buildGenUiMarketContext(SOL_POOL);

    const ev = evaluateGenUiApp(compiled.spec, undefined, mkt);
    expect(ev.values.horizonDays).toBe(60);
    // M_col = 1 + 0.5 + 0.25 + 0.125 = 1.875
    expect(ev.computed.borrow_kamino_levMult).toBeCloseTo(1.875, 4);
    expect(ev.computed.borrow_kamino_debtMult).toBeCloseTo(0.875, 4);

    // Zero double-count at t=0 (horizonDays=0, shock=0): netEquity === 100 * $100 = $10,000
    const evT0 = evaluateGenUiApp(compiled.spec, { horizonDays: 1, shockPct: 0, stakeApyPct: 0, borrowAprPct: 0 }, mkt);
    expect(evT0.computed.netEquityUsd).toBeCloseTo(10_000, 2);
    expect(evT0.computed.netPnlUsd).toBeCloseTo(0, 2);

    const graph = buildExecutionFlowGraph(ev.executionSteps, ev.executionEdges, "vi");
    expect(graph.edges.some((e) => e.kind === "loop-back")).toBe(true);
    expect(graph.topology).toBe("loop");
  });

  it("Scenario 4: 4-step Diamond Chain (100 SOL: Jito -> Kamino 40% -> 50/50 Jupiter & USDC -> Orca ±15%)", () => {
    const ir = validateStrategyIR({
      mode: "strategy",
      locale: "vi",
      capital: { amount: 100, denomination: "token", symbol: "SOL" },
      horizonDays: 30,
      shockRange: { minPct: -30, maxPct: 40 },
      wantsBacktest90d: false,
      leverageAllowed: true,
      legs: [
        { id: "stake_jito", kind: "stake", protocol: "jito", inputAsset: "SOL", outputAsset: "jitoSOL", apyPct: 7, funding: { source: "wallet", weightPct: 100 } },
        { id: "borrow_kamino", kind: "borrow", protocol: "kamino", collateralLegId: "stake_jito", borrowAsset: "USDC", ltvPct: 40, borrowAprPct: 8, liquidationThresholdPct: 80, loopIterations: 1 },
        { id: "lp_orca", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 15, upperPct: 15, swapRatioToBasePct: 50, funding: { source: "leg", legId: "borrow_kamino", sharePct: 100 } },
      ],
    }).ir!;

    const compiled = compileStrategyIR(ir, makeEvidence());
    expect(compiled.spec.mathAudit?.verified).toBe(true);
    const mkt = buildGenUiMarketContext(SOL_POOL);
    const ev = evaluateGenUiApp(compiled.spec, undefined, mkt);

    // 30-day interest raises debt while staking increases collateral units.
    const projectedDebt = 4000 * (1 + 0.08 * 30 / 365);
    const projectedUnits = 100 * Math.pow(1.07, 30 / 365);
    const growth = 1 + ev.computed.stake_jito_yield / 10_000;
    expect(Math.pow(growth, 365 / 30)).toBeCloseTo(1.07, 6);
    expect(ev.computed.borrow_kamino_liq).toBeCloseTo(projectedDebt / (0.8 * projectedUnits), 6);

    // Zero double-count check: with 0 rates and 0 shock, Equity === $10,000 (NOT $14,000!)
    const evZero = evaluateGenUiApp(
      compiled.spec,
      { shockPct: 0, stakeApyPct: 0, borrowAprPct: 0, baseAprPct: 0 },
      mkt,
    );
    expect(evZero.computed.netEquityUsd).toBeCloseTo(10_000, 2);
    expect(evZero.computed.totalDebtUsd).toBeCloseTo(4_000, 2);
    expect(evZero.computed.netPnlUsd).toBeCloseTo(0, 2);

    // 4 steps & Diamond 2D DAG
    expect(ev.executionSteps.length).toBe(4);
    const graph = buildExecutionFlowGraph(ev.executionSteps, ev.executionEdges, "vi");
    expect(graph.topology).toBe("diamond");
    expect(graph.edges.filter((e) => e.kind === "merge").length).toBe(2);
    expect(graph.executionOrder).toEqual([
      "step_stake_jito",
      "step_borrow_kamino",
      "step_prep_lp_orca",
      "step_lp_orca",
    ]);
  });

  it("Scenario 5: 3-branch Y + Diamond + Conditional Repay ($20,000) — zero double-count, order-independent reserve/borrow, drag PAXG to 0% prunes branch cleanly", () => {
    // Deliberately put reserve_usdc BEFORE borrow_kamino to prove topological ordering!
    const ir = validateStrategyIR({
      mode: "strategy",
      locale: "vi",
      capital: { amount: 20_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      shockRange: { minPct: -40, maxPct: 40 },
      wantsBacktest90d: false,
      leverageAllowed: true,
      legs: [
        { id: "reserve_usdc", kind: "reserve", asset: "USDC", funding: { source: "wallet", weightPct: 20 } },
        { id: "spot_paxg", kind: "spot", asset: "PAXG", funding: { source: "wallet", weightPct: 30 } },
        { id: "stake_jito", kind: "stake", protocol: "jito", inputAsset: "SOL", outputAsset: "jitoSOL", apyPct: 7, funding: { source: "wallet", weightPct: 50 } },
        { id: "borrow_kamino", kind: "borrow", protocol: "kamino", collateralLegId: "stake_jito", borrowAsset: "USDC", ltvPct: 40, borrowAprPct: 8, liquidationThresholdPct: 80, loopIterations: 1 },
        { id: "lp_orca", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 15, upperPct: 15, swapRatioToBasePct: 50, funding: { source: "leg", legId: "borrow_kamino", sharePct: 100 } },
        { id: "repay_crash", kind: "conditional-trigger", watchAsset: "SOL", triggerPct: -25, direction: "drop", action: "repay", sourceLegId: "reserve_usdc", targetLegId: "borrow_kamino" },
      ],
    }).ir!;

    const compiled = compileStrategyIR(ir, makeEvidence());
    expect(compiled.spec.mathAudit?.verified).toBe(true);
    expect(compiled.spec.inputs.length).toBeLessThanOrEqual(12);
    const mkt = buildGenUiMarketContext(SOL_POOL);

    // Zero double-count at 0 shock & 0 rates -> EXACT $20,000 equity!
    const ev0 = evaluateGenUiApp(compiled.spec, { shockPct: 0, stakeApyPct: 0, borrowAprPct: 0 }, mkt);
    expect(ev0.formulaErrors).toEqual([]);
    // lp_orca fees accrue at default baseApr=45%, so check netEquity - lpFees === $20,000!
    expect(ev0.computed.netEquityUsd - ev0.computed.lp_orca_feesUsd).toBeCloseTo(20_000, 1);

    // At shock = -25%, conditional repay fires and pays down Kamino debt using $4,000 USDC reserve!
    const evCrash = evaluateGenUiApp(compiled.spec, { shockPct: -25 }, mkt);
    expect(evCrash.computed.borrow_kamino_repayUsed).toBeCloseTo(4_000, 1);
    expect(evCrash.computed.borrow_kamino_debt).toBeLessThan(100); // only ~30d interest left!

    // Full graph topology: wallet_root Y-split + Diamond LP merge + conditional repay edge
    const graphFull = buildExecutionFlowGraph(ev0.executionSteps, ev0.executionEdges, "vi");
    expect(graphFull.hasWalletRoot).toBe(true);
    expect(graphFull.topology).toBe("complex");
    expect(graphFull.nodes.some((n) => n.id === "step_spot_paxg")).toBe(true);
    expect(graphFull.edges.some((e) => e.from === WALLET_ROOT_NODE_ID && e.to === "step_spot_paxg")).toBe(true);
    expect(graphFull.edges.some((e) => e.kind === "conditional")).toBe(true);

    // Drag PAXG slider to 0% -> PAXG branch disappears cleanly from graph!
    const evNoPaxg = evaluateGenUiApp(compiled.spec, { w_spot_paxg: 0 }, mkt);
    const graphNoPaxg = buildExecutionFlowGraph(evNoPaxg.executionSteps, evNoPaxg.executionEdges, "vi");
    expect(graphNoPaxg.nodes.some((n) => n.id === "step_spot_paxg")).toBe(false);
    expect(graphNoPaxg.edges.some((e) => e.to === "step_spot_paxg")).toBe(false);
  });

  it("Scenario 6: Unleveraged Kamino USDC supply + 3 branches has 0% leverage and actionKind='kamino-supply'", () => {
    const ir = validateStrategyIR({
      mode: "strategy",
      locale: "vi",
      capital: { amount: 10_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      shockRange: { minPct: -40, maxPct: 40 },
      wantsBacktest90d: false,
      leverageAllowed: false,
      legs: [
        { id: "supply_kamino", kind: "supply", protocol: "kamino", asset: "USDC", aprPct: 6.5, funding: { source: "wallet", weightPct: 50 } },
        { id: "spot_paxg", kind: "spot", asset: "PAXG", funding: { source: "wallet", weightPct: 30 } },
        { id: "spot_sol", kind: "spot", asset: "SOL", funding: { source: "wallet", weightPct: 20 } },
      ],
    }).ir!;

    const compiled = compileStrategyIR(ir, makeEvidence());
    expect(compiled.spec.mathAudit?.verified).toBe(true);
    const ev = evaluateGenUiApp(compiled.spec, undefined, buildGenUiMarketContext(SOL_POOL));
    expect(ev.computed.totalDebtUsd).toBe(0);
    expect(ev.executionSteps.every((s) => s.action !== "borrow")).toBe(true);

    const flow = buildExecutionFlowFromGenUi({
      genUiNode: {
        id: "n1",
        kind: "genui-app",
        title: compiled.title,
        poolAddress: SOL_POOL.address,
        collapsed: false,
        params: { capitalUsd: 10_000, rangeMinPct: -15, rangeMaxPct: 15, shockPct: 0, hedgeShiftPct: 0, goldWeightPct: 30, usdcWeightPct: 50, horizonDays: 30 },
        genUiApp: compiled.spec,
      },
      pool: SOL_POOL,
      allPools: [SOL_POOL, PAXG_POOL],
      isVi: true,
    });
    const kaminoStep = flow.steps.find((s) => s.protocol === "kamino");
    expect(kaminoStep?.actionKind).toBe("kamino-supply");
  });

  it("Scenario 7: $12,000 over 2 weeks (14d), -40% crash scenario, $1,500 max loss — all 3 options sum to exact $12,000 and never exceed $1,500 loss", () => {
    const ir = validateStrategyIR({
      mode: "strategy",
      locale: "vi",
      capital: { amount: 12_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 14,
      shockRange: { minPct: -40, maxPct: 30 },
      maxLossUsd: 1_500,
      crashShockPct: -40,
      wantsBacktest90d: false,
      leverageAllowed: false,
      legs: [],
    }).ir!;

    const compiled = compileStrategyIR(ir, makeEvidence());
    expect(compiled.spec.mathAudit?.verified).toBe(true);
    const ev = evaluateGenUiApp(compiled.spec, undefined, buildGenUiMarketContext(SOL_POOL));
    expect(ev.values.capitalUsd).toBe(12_000);
    expect(ev.values.horizonDays).toBe(14);
    expect(ev.values.maxLossBudgetUsd).toBe(1_500);

    const cards = ev.widgets.find((w) => w.type === "strategy-cards");
    expect(cards?.type).toBe("strategy-cards");
    if (cards?.type === "strategy-cards") {
      expect(cards.options.length).toBe(3);
      for (const opt of cards.options) {
        // Exact 100% capital allocation ($12,000)
        expect(opt.lpWeightPct + opt.goldWeightPct + opt.usdcWeightPct).toBeCloseTo(100, 4);
        // Strictly within $1,500 loss budget at -40% crash!
        expect(Math.abs(opt.crashLossUsd)).toBeLessThanOrEqual(1_500.01);
        expect(opt.withinBudget).toBe(true);
      }
    }
  });

  it("Scenario 8: DCA 4 tranches + TP/SL shows all 4 active tranches in Stage 2 and exact TP profit column", () => {
    const ir = validateStrategyIR({
      mode: "strategy",
      locale: "vi",
      capital: { amount: 4_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 60,
      shockRange: { minPct: -40, maxPct: 60 },
      wantsBacktest90d: false,
      leverageAllowed: false,
      legs: [
        {
          id: "dca_sol",
          kind: "dca",
          asset: "SOL",
          tranches: [
            { weightPct: 25, triggerDropPct: 0 },
            { weightPct: 25, triggerDropPct: -10 },
            { weightPct: 25, triggerDropPct: -20 },
            { weightPct: 25, triggerDropPct: -30 },
          ],
          takeProfitPct: 40,
          stopLossPct: 35,
          funding: { source: "wallet", weightPct: 100 },
        },
      ],
    }).ir!;

    const compiled = compileStrategyIR(ir, makeEvidence());
    expect(compiled.spec.mathAudit?.verified).toBe(true);
    const ev = evaluateGenUiApp(compiled.spec, undefined, buildGenUiMarketContext(SOL_POOL));

    // All 4 DCA tranches + TP + SL are ACTIVE in Stage 2!
    const trancheSteps = ev.executionSteps.filter((s) => /^step_dca_sol_t\d+$/.test(s.id));
    expect(trancheSteps.length).toBe(4);
    expect(trancheSteps.every((s) => s.active)).toBe(true);
    expect(ev.executionSteps.some((s) => s.id === "step_dca_sol_tp" && s.active)).toBe(true);
    expect(ev.executionSteps.some((s) => s.id === "step_dca_sol_sl" && s.active)).toBe(true);

    // Scenario table has TP Profit column & scales as tranches fill
    const table = ev.widgets.find((w) => w.type === "scenario-table");
    expect(table?.type).toBe("scenario-table");
    if (table?.type === "scenario-table") {
      const tpColIdx = table.columns.findIndex((c) => c.label.includes("TP"));
      expect(tpColIdx).toBeGreaterThanOrEqual(0);
      const row0 = table.rows.find((r) => r.rowValue === 0);
      const row30 = table.rows.find((r) => r.rowValue === -30);
      expect(row0?.cells[tpColIdx].value).toBeCloseTo(400, 1); // 25% of $4k * 40%
      expect(row30?.cells[tpColIdx].value).toBeCloseTo(1_600, 1); // 100% of $4k * 40%
    }
  });

  it("Scenario 9 & 10: /compare command, EVM 0x guardrail, out-of-scope poem refusal & clean recovery, and AST physics guard", async () => {
    // Explicit /compare command -> 0 LLM calls
    const cmpIr = tryParseExplicitCommandToIR("/compare SOL PAXG JUP", "vi");
    expect(cmpIr?.mode).toBe("compare");
    expect(cmpIr?.compareSymbols).toEqual(["SOL", "PAXG", "JUP"]);

    // Structural EVM address guard
    expect(detectStructuralInvalidAddress("0x71C7656EC7ab88b098defB751B7401B5f6d8976F")).toBe("evm-address");
    expect(detectStructuralInvalidAddress("invalid_solana_mint_0OIl_1234567890")).toBe("invalid-address");

    // Out-of-scope poem refusal via runAgentGenUi with mocked LLM returning mode="out-of-scope",
    // followed immediately by clean recovery on next turn!
    const prevKey = process.env.LLM_API_KEY;
    process.env.LLM_API_KEY = "test-key";
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/chat/completions")) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    mode: "out-of-scope",
                    outOfScopeReason: "off-topic",
                    locale: "vi",
                    capital: { amount: 0, denomination: "usd", symbol: "USDC" },
                    horizonDays: 30,
                    shockRange: { minPct: -40, maxPct: 40 },
                    wantsBacktest90d: false,
                    leverageAllowed: false,
                    legs: [],
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("{}", { status: 404 });
    });

    try {
      const emptyGraph = { nodes: [], edges: [] };
      const poemRes = await runAgentGenUi({
        prompt: "Làm bài thơ về mùa thu Hà Nội",
        currentGraph: emptyGraph,
        activePoolAddress: "",
        locale: "vi",
      });
      expect(poemRes.newlyAddedNodeIds).toEqual([]);
      expect(poemRes.mathAudit).toBeNull();
      expect(poemRes.llmCallsUsed).toBe(1);
      expect(poemRes.reply.toLowerCase()).toContain("solana");

      // Next turn: /compare SOL PAXG recovers cleanly with zero leftover state
      const recoverRes = await runAgentGenUi({
        prompt: "/compare SOL PAXG",
        currentGraph: poemRes.nextGraph,
        activePoolAddress: "",
        locale: "vi",
      });
      expect(recoverRes.newlyAddedNodeIds.length).toBe(1);
      expect(recoverRes.nextGraph.nodes[0]?.kind).toBe("multi-compare");
      expect(recoverRes.nextGraph.nodes[0]?.compareConfig?.symbols).toEqual(["SOL", "PAXG"]);
    } finally {
      fetchSpy.mockRestore();
      if (prevKey === undefined) delete process.env.LLM_API_KEY;
      else process.env.LLM_API_KEY = prevKey;
    }

    // AST physics guard catches positive IL violation without regex
    const badIlSpec = compileStrategyIR(
      validateStrategyIR({
        mode: "strategy",
        locale: "en",
        capital: { amount: 5_000, denomination: "usd", symbol: "USDC" },
        horizonDays: 30,
        shockRange: { minPct: -30, maxPct: 30 },
        wantsBacktest90d: false,
        leverageAllowed: false,
        legs: [
          { id: "lp1", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 15, upperPct: 15, funding: { source: "wallet", weightPct: 100 } },
        ],
      }).ir!,
      makeEvidence(),
    ).spec;
    const tampered = {
      ...badIlSpec,
      computed: (badIlSpec.computed ?? []).map((c) =>
        c.key === "lp1_ilUsd" ? { ...c, formula: "abs(lp1_lpNoFee) + 10" } : c,
      ),
    };
    const guardAudit = runAstPhysicsGuard(tampered, SOL_POOL);
    expect(guardAudit.verified).toBe(false);
    expect(guardAudit.issues.some((i) => i.includes("IL physics violation"))).toBe(true);
  });
});

describe("Adversarial & Deep-Edge Regressions (Round 2 Hardening)", () => {
  it("compacts >60 computed vars & prunes >10 step dangling edges without dropping netEquityUsd", () => {
    const ir = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 20_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      shockRange: { minPct: -40, maxPct: 40 },
      wantsBacktest90d: false,
      leverageAllowed: true,
      legs: [
        { id: "st1", kind: "stake", protocol: "jito", inputAsset: "SOL", outputAsset: "jitoSOL", funding: { source: "wallet", weightPct: 30 } },
        { id: "b1", kind: "borrow", protocol: "kamino", collateralLegId: "st1", borrowAsset: "USDC", ltvPct: 40 },
        { id: "lp1", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 15, upperPct: 15, funding: { source: "leg", legId: "b1", sharePct: 100 } },
        { id: "st2", kind: "stake", protocol: "marinade", inputAsset: "SOL", outputAsset: "mSOL", funding: { source: "wallet", weightPct: 30 } },
        { id: "b2", kind: "borrow", protocol: "marginfi", collateralLegId: "st2", borrowAsset: "USDC", ltvPct: 40 },
        { id: "lp2", kind: "clmm-lp", dex: "raydium", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 20, upperPct: 20, funding: { source: "leg", legId: "b2", sharePct: 100 } },
        { id: "lp3", kind: "clmm-lp", dex: "meteora", baseAsset: "WIF", quoteAsset: "USDC", lowerPct: 25, upperPct: 25, funding: { source: "wallet", weightPct: 20 } },
        { id: "res1", kind: "reserve", asset: "USDC", funding: { source: "wallet", weightPct: 20 } },
      ],
    }).ir!;

    const compiled = compileStrategyIR(ir, makeEvidence());
    expect(compiled.spec.mathAudit?.verified, compiled.spec.mathAudit?.issues.join("; ")).toBe(true);
    expect(compiled.spec.computed!.length).toBeLessThanOrEqual(60);
    expect(compiled.spec.computed!.some((c) => c.key === "netEquityUsd")).toBe(true);
    const ev = evaluateGenUiApp(compiled.spec, undefined, buildGenUiMarketContext(SOL_POOL));
    expect(ev.formulaErrors).toEqual([]);
    expect(ev.computed.netEquityUsd).toBeGreaterThan(19_000);

    // AST guard catches artificially injected dangling edges
    const badEdgeSpec = {
      ...compiled.spec,
      executionEdges: [
        ...(compiled.spec.executionEdges ?? []),
        { id: "e_bad", from: WALLET_ROOT_NODE_ID, to: "nonexistent_step", kind: "split" as const },
      ],
    };
    const badAudit = runAstPhysicsGuard(badEdgeSpec, SOL_POOL);
    expect(badAudit.verified).toBe(false);
    expect(badAudit.issues.some((i) => i.includes("missing target step"))).toBe(true);
  });

  it("enforces zero double-count for looped borrow on spot/supply, supports loop+repay, rejects loop downstream consumer, and preserves unspent borrow cash", () => {
    const mkt = buildGenUiMarketContext(SOL_POOL);

    // Spot + loop borrow
    const spotLoopIr = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 100, denomination: "token", symbol: "SOL" },
      horizonDays: 30,
      shockRange: { minPct: -40, maxPct: 40 },
      wantsBacktest90d: false,
      leverageAllowed: true,
      legs: [
        { id: "sp1", kind: "spot", asset: "SOL", funding: { source: "wallet", weightPct: 100 } },
        { id: "b1", kind: "borrow", protocol: "kamino", collateralLegId: "sp1", borrowAsset: "USDC", ltvPct: 50, loopIterations: 3 },
      ],
    }).ir!;
    const spotLoopEv = evaluateGenUiApp(
      compileStrategyIR(spotLoopIr, makeEvidence()).spec,
      { shockPct: 0, borrowAprPct: 0 },
      mkt,
    );
    expect(spotLoopEv.computed.netEquityUsd).toBeCloseTo(10_000, 2);

    // Supply + loop borrow
    const supLoopIr = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 100, denomination: "token", symbol: "SOL" },
      horizonDays: 30,
      shockRange: { minPct: -40, maxPct: 40 },
      wantsBacktest90d: false,
      leverageAllowed: true,
      legs: [
        { id: "sup1", kind: "supply", protocol: "kamino", asset: "SOL", aprPct: 5, funding: { source: "wallet", weightPct: 100 } },
        { id: "b1", kind: "borrow", protocol: "kamino", collateralLegId: "sup1", borrowAsset: "USDC", ltvPct: 50, loopIterations: 3 },
      ],
    }).ir!;
    const supLoopEv = evaluateGenUiApp(
      compileStrategyIR(supLoopIr, makeEvidence()).spec,
      { shockPct: 0, supplyAprPct: 0, borrowAprPct: 0 },
      mkt,
    );
    expect(supLoopEv.computed.netEquityUsd).toBeCloseTo(10_000, 2);

    // Looped borrow + conditional repay
    const loopRepayIr = validateStrategyIR({
      mode: "strategy",
      locale: "vi",
      capital: { amount: 10_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 60,
      shockRange: { minPct: -40, maxPct: 40 },
      wantsBacktest90d: false,
      leverageAllowed: true,
      legs: [
        { id: "st1", kind: "stake", protocol: "jito", inputAsset: "SOL", outputAsset: "jitoSOL", funding: { source: "wallet", weightPct: 80 } },
        { id: "b1", kind: "borrow", protocol: "kamino", collateralLegId: "st1", borrowAsset: "USDC", ltvPct: 50, loopIterations: 3 },
        { id: "r1", kind: "reserve", asset: "USDC", funding: { source: "wallet", weightPct: 20 } },
        { id: "t1", kind: "conditional-trigger", watchAsset: "SOL", triggerPct: -25, direction: "drop", action: "repay", sourceLegId: "r1", targetLegId: "b1" },
      ],
    }).ir!;
    const loopRepaySpec = compileStrategyIR(loopRepayIr, makeEvidence()).spec;
    expect(loopRepaySpec.mathAudit?.verified).toBe(true);
    const loopRepayCrash = evaluateGenUiApp(loopRepaySpec, { shockPct: -25, stakeApyPct: 0, borrowAprPct: 0 }, mkt);
    expect(loopRepayCrash.formulaErrors).toEqual([]);
    expect(loopRepayCrash.computed.b1_repayUsed).toBeCloseTo(2_000, 1);
    expect(loopRepayCrash.computed.r1_val).toBeCloseTo(0, 1);

    // Looped borrow + downstream consumer MUST be rejected by validator
    const badLoopConsumer = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 100, denomination: "token", symbol: "SOL" },
      horizonDays: 30,
      shockRange: { minPct: -40, maxPct: 40 },
      wantsBacktest90d: false,
      leverageAllowed: true,
      legs: [
        { id: "st1", kind: "stake", protocol: "jito", inputAsset: "SOL", outputAsset: "jitoSOL", funding: { source: "wallet", weightPct: 100 } },
        { id: "b1", kind: "borrow", protocol: "kamino", collateralLegId: "st1", borrowAsset: "USDC", ltvPct: 50, loopIterations: 3 },
        { id: "sp2", kind: "spot", asset: "PAXG", funding: { source: "leg", legId: "b1", sharePct: 100 } },
      ],
    });
    expect(badLoopConsumer.ok).toBe(false);

    // Partial downstream share (60%) from non-looped borrow preserves 40% unspent cash
    const partialIr = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 100, denomination: "token", symbol: "SOL" },
      horizonDays: 30,
      shockRange: { minPct: -40, maxPct: 40 },
      wantsBacktest90d: false,
      leverageAllowed: true,
      legs: [
        { id: "st1", kind: "stake", protocol: "jito", inputAsset: "SOL", outputAsset: "jitoSOL", funding: { source: "wallet", weightPct: 100 } },
        { id: "b1", kind: "borrow", protocol: "kamino", collateralLegId: "st1", borrowAsset: "USDC", ltvPct: 40 },
        { id: "lp1", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 15, upperPct: 15, funding: { source: "leg", legId: "b1", sharePct: 60 } },
      ],
    }).ir!;
    const partialEv = evaluateGenUiApp(
      compileStrategyIR(partialIr, makeEvidence()).spec,
      { shockPct: 0, stakeApyPct: 0, borrowAprPct: 0, baseAprPct: 0 },
      mkt,
    );
    expect(partialEv.computed.netEquityUsd).toBeCloseTo(10_000, 2);
    expect(partialEv.computed.b1_cashHeld).toBeCloseTo(1_600, 2);
  });

  it("prices non-primary token capital & per-leg SL/DCA/loss-budget accurately and guards maxLossUsd on borrow", () => {
    const mkt = buildGenUiMarketContext(SOL_POOL);

    // 10 PAXG capital split 50% SOL + 50% PAXG with 10% SL
    const paxgCapIr = validateStrategyIR({
      mode: "strategy",
      locale: "vi",
      capital: { amount: 10, denomination: "token", symbol: "PAXG" },
      horizonDays: 30,
      shockRange: { minPct: -40, maxPct: 40 },
      wantsBacktest90d: false,
      leverageAllowed: false,
      legs: [
        { id: "s_sol", kind: "spot", asset: "SOL", funding: { source: "wallet", weightPct: 50 } },
        { id: "s_paxg", kind: "spot", asset: "PAXG", funding: { source: "wallet", weightPct: 50 }, stopLossPct: 10 },
      ],
    }).ir!;
    const paxgCapEv = evaluateGenUiApp(compileStrategyIR(paxgCapIr, makeEvidence()).spec, undefined, mkt);
    expect(paxgCapEv.computed.capitalUsd).toBeCloseTo(30_500, 1);
    expect(paxgCapEv.computed.s_paxg_slPrice).toBeCloseTo(3_050 * 0.9, 1);

    // 100 SOL token-denominated loss-budget scales to $10,000 (not $3,000!)
    const solLossIr = validateStrategyIR({
      mode: "strategy",
      locale: "vi",
      capital: { amount: 100, denomination: "token", symbol: "SOL" },
      horizonDays: 14,
      shockRange: { minPct: -40, maxPct: 30 },
      maxLossUsd: 1_500,
      crashShockPct: -40,
      wantsBacktest90d: false,
      leverageAllowed: false,
      legs: [],
    }).ir!;
    expect(isLossBudgetMode(solLossIr)).toBe(true);
    const solLossSpec = compileStrategyIR(solLossIr, makeEvidence()).spec;
    expect(solLossSpec.inputs.find((i) => i.key === "capitalUsd")?.defaultValue).toBe(10_000);

    // Borrow + maxLossUsd keeps borrow chain intact & adds loss-cap alert
    const borrowLossIr = validateStrategyIR({
      mode: "strategy",
      locale: "vi",
      capital: { amount: 5_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      shockRange: { minPct: -40, maxPct: 40 },
      maxLossUsd: 500,
      wantsBacktest90d: false,
      leverageAllowed: true,
      legs: [
        { id: "sp1", kind: "spot", asset: "SOL", funding: { source: "wallet", weightPct: 100 } },
        { id: "b1", kind: "borrow", protocol: "kamino", collateralLegId: "sp1", borrowAsset: "USDC", ltvPct: 40 },
      ],
    }).ir!;
    expect(isLossBudgetMode(borrowLossIr)).toBe(false);
    expect(extractRequiredAssets(borrowLossIr).needsMultiPoolScan).toBe(false);
    const borrowLossSpec = compileStrategyIR(borrowLossIr, makeEvidence()).spec;
    expect(borrowLossSpec.mathAudit?.verified).toBe(true);
    expect(borrowLossSpec.executionSteps?.some((s) => s.action === "borrow")).toBe(true);
    expect(borrowLossSpec.widgets.some((w) => w.type === "alert" && w.conditionFormula.includes("-500"))).toBe(true);
  });

  it("partitions shared reserve sequentially across 2 repay triggers, respects marginfi protocol, updates live slider labels, swaps SOL->USDC on base-funded LP, and downsamples/rehydrates >120 candles", () => {
    const mkt = buildGenUiMarketContext(SOL_POOL);

    // 1 reserve -> 2 repays (Kamino + marginfi)
    const multiRepayIr = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 20_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      shockRange: { minPct: -40, maxPct: 40 },
      wantsBacktest90d: false,
      leverageAllowed: true,
      legs: [
        { id: "st1", kind: "stake", protocol: "jito", inputAsset: "SOL", outputAsset: "jitoSOL", funding: { source: "wallet", weightPct: 40 } },
        { id: "b1", kind: "borrow", protocol: "kamino", collateralLegId: "st1", borrowAsset: "USDC", ltvPct: 40 },
        { id: "st2", kind: "stake", protocol: "marinade", inputAsset: "SOL", outputAsset: "mSOL", funding: { source: "wallet", weightPct: 40 } },
        { id: "b2", kind: "borrow", protocol: "marginfi", collateralLegId: "st2", borrowAsset: "USDC", ltvPct: 40 },
        { id: "r1", kind: "reserve", asset: "USDC", funding: { source: "wallet", weightPct: 20 } },
        { id: "t1", kind: "conditional-trigger", watchAsset: "SOL", triggerPct: -25, direction: "drop", action: "repay", sourceLegId: "r1", targetLegId: "b1" },
        { id: "t2", kind: "conditional-trigger", watchAsset: "SOL", triggerPct: -25, direction: "drop", action: "repay", sourceLegId: "r1", targetLegId: "b2" },
      ],
    }).ir!;
    const multiRepaySpec = compileStrategyIR(multiRepayIr, makeEvidence()).spec;
    expect(multiRepaySpec.mathAudit?.verified).toBe(true);
    const evPre = evaluateGenUiApp(multiRepaySpec, { shockPct: -24, st1_apyPct: 0, st2_apyPct: 0, b1_borrowAprPct: 0, b2_borrowAprPct: 0 }, mkt);
    const evPost = evaluateGenUiApp(multiRepaySpec, { shockPct: -25, st1_apyPct: 0, st2_apyPct: 0, b1_borrowAprPct: 0, b2_borrowAprPct: 0 }, mkt);
    expect(evPost.computed.b1_repayUsed + evPost.computed.b2_repayUsed).toBeCloseTo(4_000, 1);
    expect(evPost.computed.netEquityUsd).toBeLessThan(evPre.computed.netEquityUsd);
    const marginfiRepay = multiRepaySpec.executionSteps?.find((s) => s.id === "step_t2");
    expect(marginfiRepay?.protocol).toBe("reserve");
    expect(marginfiRepay?.title).toContain("marginfi");

    // Live {{var}} interpolation on DCA TP slider drag + VI supply label hygiene
    const dcaIr = validateStrategyIR({
      mode: "strategy",
      locale: "vi",
      capital: { amount: 4_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      shockRange: { minPct: -40, maxPct: 80 },
      wantsBacktest90d: false,
      leverageAllowed: false,
      legs: [
        { id: "dca_sol", kind: "dca", asset: "SOL", tranches: [{ weightPct: 50, triggerDropPct: 0 }, { weightPct: 50, triggerDropPct: -15 }], takeProfitPct: 40, stopLossPct: 25, funding: { source: "wallet", weightPct: 100 } },
      ],
    }).ir!;
    const dcaEvDragged = evaluateGenUiApp(compileStrategyIR(dcaIr, makeEvidence()).spec, { takeProfitPct: 65 }, mkt);
    expect(dcaEvDragged.executionEdges.find((e) => e.label === "TP")?.conditionLabel).toContain("+65%");
    expect(dcaEvDragged.executionSteps.find((s) => s.id === "step_dca_sol_tp")?.title).toContain("+65%");

    // Base-funded SOL -> Orca SOL/USDC LP swaps SOL -> USDC (NOT USDC -> SOL)
    const solLpIr = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 100, denomination: "token", symbol: "SOL" },
      horizonDays: 30,
      shockRange: { minPct: -30, maxPct: 40 },
      wantsBacktest90d: false,
      leverageAllowed: false,
      legs: [{ id: "lp_sol", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 15, upperPct: 15, funding: { source: "wallet", weightPct: 100 } }],
    }).ir!;
    const solLpSpec = compileStrategyIR(solLpIr, makeEvidence()).spec;
    const prepStep = solLpSpec.executionSteps?.find((s) => s.id === "step_prep_lp_sol");
    expect(prepStep?.inputSymbol).toBe("SOL");
    expect(prepStep?.outputSymbol).toBe("USDC");

    // 180 candles downsampled to <=120 & strip/rehydrate round-trip preserves all 120 candles + edges
    const candles180 = Array.from({ length: 180 }, (_, i) => ({ t: 1_730_000_000 + i * 43_200, d: `D${i + 1}`, c: 100 + (i % 10), h: 105 + (i % 10), l: 95 + (i % 10) }));
    const btIr = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 5_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 90,
      shockRange: { minPct: -40, maxPct: 50 },
      wantsBacktest90d: true,
      leverageAllowed: false,
      legs: [{ id: "lp_bt", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 15, upperPct: 15, funding: { source: "wallet", weightPct: 100 } }],
    }).ir!;
    const btCompiled = compileStrategyIR(btIr, makeEvidence({ ohlcvCandles: candles180, ohlcvSource: "CoinGecko Pro" })).spec;
    expect(btCompiled.mathAudit?.verified).toBe(true);
    const btW = btCompiled.widgets.find((w) => w.type === "historical-backtest");
    expect(btW?.type === "historical-backtest" ? btW.candles.length : 0).toBe(120);
    const stripped = stripSpecForLlmPatch(btCompiled);
    const strippedBt = stripped.widgets.find((w) => w.type === "historical-backtest");
    expect(strippedBt?.type === "historical-backtest" ? strippedBt.candles.length : -1).toBe(0);
    const rehydrated = rehydratePatchedSpec({ ...stripped, executionEdges: [] }, btCompiled);
    const rehydratedBt = rehydrated.widgets.find((w) => w.type === "historical-backtest");
    expect(rehydratedBt?.type === "historical-backtest" ? rehydratedBt.candles.length : 0).toBe(120);
    expect(rehydrated.executionEdges?.length).toBe(btCompiled.executionEdges?.length);

    // Offline Starter Fallback covers all 4 Starter Cards cleanly (0 API key)
    expect(buildStarterFallbackIR("Run a linked 4-step chain with 100 SOL: Jito -> Kamino 40% -> Orca LP", "en").legs.length).toBe(3);
    expect(buildStarterFallbackIR("I have $3,000 with $300 max loss propose 3 strategy options", "en").maxLossUsd).toBe(300);
    expect(buildStarterFallbackIR("Backtest 90 ngày lịch sử thật CoinGecko LP SOL/USDC ±15%", "vi").wantsBacktest90d).toBe(true);
    expect(buildStarterFallbackIR("Audit & rebalance toly.sol", "en").mode).toBe("wallet-audit");
  });

  it("rejects misclassified mode='compare' for LP/backtest pairs and recovers cleanly via validator feedback", async () => {
    // 1. Trading pair ["SOL", "USDC"] in mode="compare" (Scenario 2 regression) MUST be rejected
    const pairCmp = validateStrategyIR({
      mode: "compare",
      locale: "en",
      capital: { amount: 5_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 90,
      shockRange: { minPct: -40, maxPct: 50 },
      wantsBacktest90d: true,
      leverageAllowed: false,
      compareSymbols: ["SOL", "USDC"],
      legs: [],
    });
    expect(pairCmp.ok).toBe(false);
    expect(pairCmp.errors.some((e) => e.includes("wantsBacktest90d=true"))).toBe(true);
    expect(pairCmp.errors.some((e) => e.includes("capital.amount=0"))).toBe(true);
    expect(pairCmp.errors.some((e) => e.includes("trading pair"))).toBe(true);

    // 2. Even without wantsBacktest90d, ["SOL", "USDC"] pair MUST be rejected in compare mode
    const pairNoBt = validateStrategyIR({
      mode: "compare",
      locale: "en",
      compareSymbols: ["SOL", "USDC"],
      legs: [],
    });
    expect(pairNoBt.ok).toBe(false);
    expect(pairNoBt.errors.some((e) => e.includes("trading pair"))).toBe(true);

    // 2b. Capitalized strategy misclassified as compare (e.g. $5,000 SOL/JUP CLMM LP vs HODL) MUST be rejected
    const capPairCmp = validateStrategyIR({
      mode: "compare",
      locale: "en",
      capital: { amount: 5_000, denomination: "usd", symbol: "USDC" },
      compareSymbols: ["SOL", "JUP"],
      legs: [],
    });
    expect(capPairCmp.ok).toBe(false);
    expect(capPairCmp.errors.some((e) => e.includes("capital.amount=0"))).toBe(true);

    // 3. Compare mode with legs, missing compareSymbols, or duplicates collapsing to 1 symbol MUST be rejected
    const withLegs = validateStrategyIR({
      mode: "compare",
      locale: "en",
      compareSymbols: ["SOL", "PAXG"],
      legs: [{ id: "lp1", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 15, upperPct: 15, funding: { source: "wallet", weightPct: 100 } }],
    });
    expect(withLegs.ok).toBe(false);

    const dupCmp = validateStrategyIR({
      mode: "compare",
      locale: "en",
      compareSymbols: ["SOL", "sol"],
      legs: [],
    });
    expect(dupCmp.ok).toBe(false);

    const missingCmp = validateStrategyIR({
      mode: "compare",
      locale: "en",
      legs: [],
    });
    expect(missingCmp.ok).toBe(false);

    // 4. Legitimate multi-token comparisons PASS cleanly (and deduplicate case-insensitively)
    const validCmp = validateStrategyIR({
      mode: "compare",
      locale: "en",
      compareSymbols: ["SOL", "sol", "PAXG", "JUP"],
      legs: [],
    });
    expect(validCmp.ok).toBe(true);
    expect(validCmp.ir?.compareSymbols).toEqual(["SOL", "PAXG", "JUP"]);

    const validLstCmp = validateStrategyIR({
      mode: "compare",
      locale: "en",
      compareSymbols: ["jitoSOL", "mSOL"],
      legs: [],
    });
    expect(validLstCmp.ok).toBe(true);

    // 4b. Legitimate stablecoin and 3-token mixed comparisons PASS cleanly (no false out-of-scope rejection)
    expect(
      validateStrategyIR({ mode: "compare", locale: "en", compareSymbols: ["USDC", "USDT"], legs: [] }).ok,
    ).toBe(true);
    expect(
      validateStrategyIR({ mode: "compare", locale: "en", compareSymbols: ["SOL", "USDC", "USDT"], legs: [] }).ok,
    ).toBe(true);

    // 5. Translator retry recovery: if attempt 1 erroneously emits mode="compare" ["SOL","USDC"],
    //    validator rejects and feeds actionable guidance so attempt 2 compiles Scenario 2 cleanly.
    let callIdx = 0;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      callIdx += 1;
      const payload =
        callIdx === 1
          ? {
              mode: "compare",
              locale: "en",
              capital: { amount: 5_000, denomination: "usd", symbol: "USDC" },
              horizonDays: 90,
              shockRange: { minPct: -40, maxPct: 50 },
              wantsBacktest90d: true,
              leverageAllowed: false,
              compareSymbols: ["SOL", "USDC"],
              legs: [],
            }
          : {
              mode: "strategy",
              locale: "en",
              capital: { amount: 5_000, denomination: "usd", symbol: "USDC" },
              horizonDays: 90,
              shockRange: { minPct: -40, maxPct: 50 },
              wantsBacktest90d: true,
              leverageAllowed: false,
              legs: [
                { id: "lp_sol", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 15, upperPct: 15, funding: { source: "wallet", weightPct: 100 } },
              ],
            };
      return new Response(
        JSON.stringify({ choices: [{ message: { content: JSON.stringify(payload) } }] }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    try {
      const res = await translatePromptToStrategyIR({
        prompt: "Run a real 90-day CoinGecko historical backtest comparing $5,000 SOL/USDC ±15% CLMM LP vs Spot HODL",
        uiLocale: "en",
        activeSymbol: "SOL",
        config: { apiKey: "test-key", baseUrl: "https://example.invalid/v1", model: "deepseek-chat" },
      });
      expect(res.llmCallsUsed).toBe(2);
      expect(res.ir?.mode).toBe("strategy");
      expect(res.ir?.wantsBacktest90d).toBe(true);
      expect(res.ir?.horizonDays).toBe(90);
      expect(res.ir?.legs).toHaveLength(1);
      expect(res.ir?.legs[0]?.kind).toBe("clmm-lp");

      const candles = Array.from({ length: 30 }, (_, i) => ({
        t: 1_730_000_000 + i * 86_400,
        d: `Day ${i + 1}`,
        c: 100 + (i % 6) - 3,
        h: 104 + (i % 6) - 3,
        l: 96 + (i % 6) - 3,
      }));
      const compiled = compileStrategyIR(res.ir!, makeEvidence({ ohlcvCandles: candles, ohlcvSource: "CoinGecko Pro" }));
      expect(compiled.spec.mathAudit?.verified).toBe(true);
      const bt = compiled.spec.widgets.find((w) => w.type === "historical-backtest");
      expect(bt?.type).toBe("historical-backtest");
      expect(bt?.type === "historical-backtest" ? bt.isSyntheticFallback : true).toBe(false);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("enforces double-entry equity conservation for supply/spot repay triggers, CLMM invariants, and /compare slash parsing", () => {
    // 1. Repay drawn from a Kamino `supply` leg MUST deduct `repayUsed` so NetEquity never jumps up on crash!
    const supplyRepayIr = validateStrategyIR({
      mode: "strategy",
      locale: "vi",
      capital: { amount: 20_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      shockRange: { minPct: -40, maxPct: 40 },
      wantsBacktest90d: false,
      leverageAllowed: true,
      legs: [
        { id: "stake_jito", kind: "stake", protocol: "jito", inputAsset: "SOL", outputAsset: "jitoSOL", apyPct: 7, funding: { source: "wallet", weightPct: 50 } },
        { id: "borrow_kamino", kind: "borrow", protocol: "kamino", collateralLegId: "stake_jito", borrowAsset: "USDC", ltvPct: 40, borrowAprPct: 8, liquidationThresholdPct: 80, loopIterations: 1 },
        { id: "lp_orca", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 15, upperPct: 15, swapRatioToBasePct: 50, funding: { source: "leg", legId: "borrow_kamino", sharePct: 100 } },
        { id: "spot_paxg", kind: "spot", asset: "PAXG", funding: { source: "wallet", weightPct: 30 } },
        { id: "supply_usdc", kind: "supply", protocol: "kamino", asset: "USDC", aprPct: 6.5, funding: { source: "wallet", weightPct: 20 } },
        { id: "repay_crash", kind: "conditional-trigger", watchAsset: "SOL", triggerPct: -25, direction: "drop", action: "repay", sourceLegId: "supply_usdc", targetLegId: "borrow_kamino" },
      ],
    });
    expect(supplyRepayIr.ok).toBe(true);
    const supplyCompiled = compileStrategyIR(supplyRepayIr.ir!, makeEvidence({ pools: [SOL_POOL, PAXG_POOL] }));
    expect(supplyCompiled.spec.mathAudit?.verified).toBe(true);
    const mkt = buildGenUiMarketContext(SOL_POOL);
    const evBefore = evaluateGenUiApp(supplyCompiled.spec, { shockPct: -24.99 }, mkt);
    const evAfter = evaluateGenUiApp(supplyCompiled.spec, { shockPct: -25 }, mkt);
    expect(evAfter.computed.borrow_kamino_repayUsed).toBeCloseTo(4_000, 1);
    expect(evBefore.computed.supply_usdc_val - evAfter.computed.supply_usdc_val).toBeCloseTo(4_000, 1);
    // Double-entry conservation: NetEquity must be continuous across the -25% repay trigger (NO phantom +$4,000 jump!)
    expect(Math.abs(evAfter.computed.netEquityUsd - evBefore.computed.netEquityUsd)).toBeLessThan(15);

    // 2. Repay drawn from a volatile `spot` leg (PAXG) caps available repay at shocked value -> exact ΔAssets === ΔDebt
    const spotRepayIr = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 20_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      shockRange: { minPct: -40, maxPct: 40 },
      wantsBacktest90d: false,
      leverageAllowed: true,
      legs: [
        { id: "stake_jito", kind: "stake", protocol: "jito", inputAsset: "SOL", outputAsset: "jitoSOL", apyPct: 7, funding: { source: "wallet", weightPct: 80 } },
        { id: "borrow_kamino", kind: "borrow", protocol: "kamino", collateralLegId: "stake_jito", borrowAsset: "USDC", ltvPct: 40, borrowAprPct: 8, liquidationThresholdPct: 80, loopIterations: 1 },
        { id: "spot_paxg", kind: "spot", asset: "PAXG", funding: { source: "wallet", weightPct: 20 } },
        { id: "repay_paxg", kind: "conditional-trigger", watchAsset: "SOL", triggerPct: -25, direction: "drop", action: "repay", sourceLegId: "spot_paxg", targetLegId: "borrow_kamino" },
      ],
    });
    expect(spotRepayIr.ok).toBe(true);
    const spotCompiled = compileStrategyIR(spotRepayIr.ir!, makeEvidence({ pools: [SOL_POOL, PAXG_POOL] }));
    expect(spotCompiled.spec.mathAudit?.verified).toBe(true);
    const spotBefore = evaluateGenUiApp(spotCompiled.spec, { shockPct: -24.99 }, mkt);
    const spotAfter = evaluateGenUiApp(spotCompiled.spec, { shockPct: -25 }, mkt);
    expect(spotAfter.computed.spot_paxg_val).toBeCloseTo(0, 4);
    expect(Math.abs(spotAfter.computed.netEquityUsd - spotBefore.computed.netEquityUsd)).toBeLessThan(15);

    // 3. Invalid repay triggers & invalid collateral kinds rejected cleanly by validator
    expect(
      validateStrategyIR({
        mode: "strategy",
        locale: "en",
        capital: { amount: 10_000, denomination: "usd", symbol: "USDC" },
        leverageAllowed: true,
        legs: [
          { id: "spot_sol", kind: "spot", asset: "SOL", funding: { source: "wallet", weightPct: 100 } },
          { id: "borrow_k", kind: "borrow", protocol: "kamino", collateralLegId: "spot_sol", borrowAsset: "USDC", ltvPct: 40 },
          { id: "bad_repay", kind: "conditional-trigger", watchAsset: "SOL", triggerPct: -20, direction: "drop", action: "repay", sourceLegId: "spot_sol", targetLegId: "borrow_k" },
        ],
      }).ok,
    ).toBe(false);

    expect(
      validateStrategyIR({
        mode: "strategy",
        locale: "en",
        capital: { amount: 10_000, denomination: "usd", symbol: "USDC" },
        leverageAllowed: true,
        legs: [
          { id: "lp1", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 15, upperPct: 15, funding: { source: "wallet", weightPct: 100 } },
          { id: "borrow_lp", kind: "borrow", protocol: "kamino", collateralLegId: "lp1", borrowAsset: "USDC", ltvPct: 40 },
        ],
      }).ok,
    ).toBe(false);

    // 4. Inverted CLMM LP pair (USDC/SOL) normalizes to SOL/USDC so IL & value respond to SOL shock;
    //    wallet fan-out CLMM LP + Spot shares sum to exact 100%; non-USDC backtest label reflects exact pair.
    const flippedLpIr = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 10_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 90,
      wantsBacktest90d: true,
      leverageAllowed: false,
      legs: [
        { id: "lp_flip", kind: "clmm-lp", dex: "orca", baseAsset: "USDC", quoteAsset: "SOL", lowerPct: 15, upperPct: 15, funding: { source: "wallet", weightPct: 50 } },
        { id: "spot_paxg", kind: "spot", asset: "PAXG", funding: { source: "wallet", weightPct: 50 } },
      ],
    });
    expect(flippedLpIr.ok).toBe(true);
    expect(flippedLpIr.ir?.legs[0]?.kind === "clmm-lp" && flippedLpIr.ir.legs[0].baseAsset).toBe("SOL");
    expect(flippedLpIr.ir?.legs[0]?.kind === "clmm-lp" && flippedLpIr.ir.legs[0].quoteAsset).toBe("USDC");
    const fanOutCompiled = compileStrategyIR(flippedLpIr.ir!, makeEvidence({ pools: [SOL_POOL, PAXG_POOL] }));
    const evCrash = evaluateGenUiApp(fanOutCompiled.spec, { shockPct: -30 }, mkt);
    expect(evCrash.computed.lp_flip_ilUsd).toBeLessThan(-10);
    const walletEdges = (evCrash.executionEdges ?? []).filter((e) => e.from === WALLET_ROOT_NODE_ID);
    const shareSum = walletEdges.reduce((acc, e) => acc + (e.sharePct ?? 0), 0);
    expect(shareSum).toBeCloseTo(100, 1);

    const nonUsdcBtIr = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 5_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 90,
      wantsBacktest90d: true,
      leverageAllowed: false,
      legs: [{ id: "lp_wif_sol", kind: "clmm-lp", dex: "orca", baseAsset: "WIF", quoteAsset: "SOL", lowerPct: 15, upperPct: 15, funding: { source: "wallet", weightPct: 100 } }],
    }).ir!;
    const nonUsdcCompiled = compileStrategyIR(nonUsdcBtIr, makeEvidence({ primaryPool: WIF_POOL, pools: [WIF_POOL, SOL_POOL] }));
    const nonUsdcBt = nonUsdcCompiled.spec.widgets.find((w) => w.type === "historical-backtest");
    expect(nonUsdcBt?.type === "historical-backtest" ? nonUsdcBt.title : "").toContain("WIF/SOL");
    expect(nonUsdcBt?.type === "historical-backtest" ? nonUsdcBt.strategyLabel : "").toContain("WIF/SOL");

    // 5. `/compare` slash command strips connectors ("vs", "and", "và") and deduplicates tickers
    expect(tryParseExplicitCommandToIR("/compare SOL vs PAXG vs JUP", "en")?.compareSymbols).toEqual(["SOL", "PAXG", "JUP"]);
    expect(tryParseExplicitCommandToIR("/compare $SOL, $sol, and $PAXG", "en")?.compareSymbols).toEqual(["SOL", "PAXG"]);
    expect(tryParseExplicitCommandToIR("/compare USDC và USDT", "vi")?.compareSymbols).toEqual(["USDC", "USDT"]);
  });
});
