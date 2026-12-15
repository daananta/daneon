import { buildStarterFallbackIR } from "@/lib/strategy-ir/starter-fallback";
import { describe, expect, it } from "vitest";
import { formatEdgePillText } from "@/components/execution/StrategyFlowGraph";
import {
  buildExecutionFlowFromGenUi,
  computePipelineTotalUsdcRequired,
  resolveLiveStepMetrics,
} from "@/lib/execution-flow";
import {
  buildExecutionFlowGraph,
  evaluateStepLockStatus,
  WALLET_ROOT_NODE_ID,
} from "@/lib/execution-graph";
import {
  buildGenUiMarketContext,
  evaluateGenUiApp,
  type GenUiAppSpec,
} from "@/lib/genui-engine";
import type { GatheredEvidence } from "@/lib/genui/types";
import { SOL_MINT, USDC_MINT } from "@/lib/solana-onchain";
import {
  compileStrategyIR,
  recompileGenUiSpecForLocale,
  resolveStrategyTitleForLocale,
  validateStrategyIR,
} from "@/lib/strategy-ir";
import type { SolanaPool } from "@/lib/types";
import { DEFAULT_NODE_PARAMS, type WhiteboardNodeItem } from "@/whiteboard/types";

const PAXG_MINT = "5GgRAEmv8ZxF2PR5hY72Qs5x1bnQ6UK2RbTPoqJ3wSwW";
const WIF_MINT = "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm";

const SOL_POOL: SolanaPool = {
  observation: { source: "coingecko-pro", observedAt: Date.now() },
  clmmObservation: {
    source: "solana-rpc",
    venue: "orca",
    address: "HJPjoWUrhoZzkNfRpHuieeFk9WcZWjwy6PBjZ81ngndJ",
    baseMint: SOL_MINT,
    quoteMint: USDC_MINT,
    slot: 300_000_000,
    observedAt: Date.now(),
  },
  address: "HJPjoWUrhoZzkNfRpHuieeFk9WcZWjwy6PBjZ81ngndJ",
  name: "SOL / USDC",
  baseSymbol: "SOL",
  quoteSymbol: "USDC",
  baseMint: SOL_MINT,
  quoteMint: USDC_MINT,
  dexId: "orca",
  dexName: "Orca",
  priceUsd: 100,
  priceChange24h: 1.8,
  volume24hUsd: 75_000_000,
  reserveUsd: 24_000_000,
  buys24h: 20_000,
  sells24h: 18_500,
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

const PAXG_POOL: SolanaPool = {
  ...SOL_POOL,
  clmmObservation: undefined,
  address: "PAXGPool11111111111111111111111111111111111",
  name: "PAXG / USDC",
  baseSymbol: "PAXG",
  baseMint: PAXG_MINT,
  priceUsd: 3_000,
  estimatedBaseApr: 12,
};

const WIF_POOL: SolanaPool = {
  ...SOL_POOL,
  address: "EP2ib6dYdEeqD8MfE2ezHCxX3kP3K2eLKkirfPm5eyMx",
  name: "WIF / USDC",
  baseSymbol: "WIF",
  baseMint: WIF_MINT,
  priceUsd: 0.5,
  estimatedBaseApr: 65,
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

function collectAllSpecStrings(spec: GenUiAppSpec, title?: string): string[] {
  const out: string[] = [];
  const push = (s?: string) => {
    if (s && s.trim()) out.push(s.trim());
  };
  push(title);
  push(spec.badge);
  push(spec.subtitle);
  push(spec.notes);
  for (const inp of spec.inputs) {
    push(inp.label);
    push(inp.unit);
  }
  for (const w of spec.widgets) {
    if (w.type === "kpi-grid") {
      push(w.title);
      for (const it of w.items) {
        push(it.label);
        push(it.subtitle);
      }
    } else if (w.type === "alert") {
      push(w.title);
      push(w.message);
    } else if (w.type === "gauge") {
      push(w.label);
      push(w.caption);
    } else if (w.type === "chart") {
      push(w.title);
      push(w.xLabel);
      push(w.referenceXLabel);
      push(w.secondaryReferenceXLabel);
      for (const s of w.series) push(s.label);
    } else if (w.type === "scenario-table") {
      push(w.title);
      push(w.rowLabel);
      for (const c of w.columns) push(c.label);
    } else if (w.type === "breakdown") {
      push(w.title);
      for (const it of w.items) push(it.label);
    } else if (w.type === "historical-backtest") {
      push(w.title);
      push(w.strategyLabel);
      push(w.benchmarkLabel);
    } else if (w.type === "strategy-cards") {
      push(w.title);
      for (const opt of w.options) {
        push(opt.name);
        push(opt.tagline);
      }
    }
  }
  for (const s of spec.executionSteps ?? []) {
    push(s.title);
    push(s.subtitle);
  }
  for (const e of spec.executionEdges ?? []) {
    push(e.label);
    push(e.conditionLabel);
  }
  return out;
}

const VIETNAMESE_DIACRITIC_RE =
  /[ăâđêôơưàáảãạằắẳẵặầấẩẫậèéẻẽẹềếểễệìíỉĩịòóỏõọồốổỗộờớởỡợùúủũụừứửữựỳýỷỹỵ]/i;

describe("Strategy IR Compiler Boost — 4 Architectural Invariants", () => {
  // Formatting and module size cannot prove that the offline planner kept
  // the order the trader entered. Exercise the typed plan and the ledger.
  it.each([
    ["en", "12.5 SOL Jito Kamino LTV 32% swap 35% of borrowed USDC, Orca LP ±12% for 45 days"],
    ["vi", "12,5 SOL Jito Kamino LTV 32% dùng 35% số USDC vay được, Orca LP ±12% trong 45 ngày"],
  ] as const)("preserves separate units and conserves capital through %s starter compilation", (locale, prompt) => {
    const ir = buildStarterFallbackIR(prompt, locale);
    expect(ir.capital).toEqual({ amount: 12.5, denomination: "token", symbol: "SOL" });
    expect(ir.horizonDays).toBe(45);
    expect(ir.legs[1]).toMatchObject({ kind: "borrow", ltvPct: 32 });
    expect(ir.legs[2]).toMatchObject({ kind: "clmm-lp", lowerPct: 12, upperPct: 12, swapRatioToBasePct: 35 });
    const { spec } = compileStrategyIR(ir, makeEvidence());
    const result = evaluateGenUiApp(spec, { shockPct: 0, stakeApyPct: 0, borrowAprPct: 0, baseAprPct: 0 },
      buildGenUiMarketContext(SOL_POOL));
    expect(result.computed.totalDebtUsd).toBeCloseTo(12.5 * SOL_POOL.priceUsd * 0.32, 4);
    expect(result.computed.netEquityUsd).toBeCloseTo(12.5 * SOL_POOL.priceUsd, 4);
  });

  it("keeps staking APY, LTV and borrowing APR distinct across both decimal separators", () => {
    const ir = buildStarterFallbackIR("100 SOL Jito 7.5% APY Kamino 34% LTV 8,2% borrow APR Orca LP ±14%");
    expect(ir.legs[0]).toMatchObject({ apyPct: 7.5 });
    expect(ir.legs[1]).toMatchObject({ borrowAprPct: 8.2, ltvPct: 34 });
    expect(ir.legs[2]).not.toHaveProperty("swapRatioToBasePct");
  });

  it("keeps an explicit long-tail symbol separate from the active SOL pool and refuses to price it without evidence", () => {
    const ir = buildStarterFallbackIR("backtest $500 LIME/USDC ±8%", "en", "SOL");
    expect(ir.legs[0]).toMatchObject({ baseAsset: "LIME", lowerPct: 8, upperPct: 8 });
    expect(() => compileStrategyIR(ir, makeEvidence())).toThrow(/LIME/);
  });

  it("binds loss limits to the loss field regardless of the order of the two amounts", () => {
    for (const prompt of ["max loss $25 on $500", "$500 with $25 max loss", "$500 lỗ tối đa $25"]) {
      const ir = buildStarterFallbackIR(prompt);
      expect(ir.capital.amount).toBe(500);
      expect(ir.maxLossUsd).toBe(25);
    }
  });

  it("Pillar 1 (Asset & Custody Lowering): USDC->Stake inserts Swap, SOL->Stake inserts NO Swap, SOL->Supply USDC inserts Swap", () => {
    const mkt = buildGenUiMarketContext(SOL_POOL);

    // 1A. USD/USDC -> Stake Jito (single-branch) MUST insert Jupiter Swap USDC -> SOL before Stake
    const usdcJitoIr = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 10_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      leverageAllowed: false,
      legs: [
        { id: "stake_jito", kind: "stake", protocol: "jito", inputAsset: "SOL", outputAsset: "jitoSOL", funding: { source: "wallet", weightPct: 100 } },
      ],
    }).ir!;
    const usdcJito = compileStrategyIR(usdcJitoIr, makeEvidence());
    expect(usdcJito.spec.mathAudit?.verified).toBe(true);
    const steps1a = usdcJito.spec.executionSteps ?? [];
    expect(steps1a.length).toBe(2);
    expect(steps1a[0]).toMatchObject({ protocol: "jupiter", action: "swap", inputSymbol: "USDC", outputSymbol: "SOL", fundingSource: "wallet" });
    expect(steps1a[1]).toMatchObject({ protocol: "jito", action: "stake", inputSymbol: "SOL", outputSymbol: "jitoSOL", fundingSource: "prior-step", dependsOnStepId: steps1a[0].id });
    const handoff1a = usdcJito.spec.executionEdges?.find((e) => e.from === steps1a[0].id && e.to === steps1a[1].id);
    expect(handoff1a).toMatchObject({ kind: "handoff", label: "SOL" });

    // Pipeline total USDC required must equal exact $10,000 (ZERO double-counting!)
    const node1a: WhiteboardNodeItem = {
      id: "n_1a", kind: "genui-app", title: usdcJito.title, poolAddress: SOL_POOL.address,
      params: { ...DEFAULT_NODE_PARAMS, capitalUsd: 10_000 }, genUiApp: usdcJito.spec,
    };
    const flow1a = buildExecutionFlowFromGenUi({ genUiNode: node1a, pool: SOL_POOL, allPools: [SOL_POOL], isVi: false });
    const live1a = flow1a.steps.map((step) => ({ step, live: resolveLiveStepMetrics(step, node1a, SOL_POOL) }));
    expect(computePipelineTotalUsdcRequired(live1a)).toBeCloseTo(10_000, 1);

    // 1B. USD/USDC -> Stake Marinade (mSOL) ALSO auto-inserts Jupiter Swap USDC -> SOL
    const usdcMarinadeIr = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 5_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      leverageAllowed: false,
      legs: [
        { id: "stake_m", kind: "stake", protocol: "marinade", inputAsset: "SOL", outputAsset: "mSOL", funding: { source: "wallet", weightPct: 100 } },
      ],
    }).ir!;
    const usdcMarinade = compileStrategyIR(usdcMarinadeIr, makeEvidence());
    expect(usdcMarinade.spec.mathAudit?.verified).toBe(true);
    expect(usdcMarinade.spec.executionSteps?.map((s) => `${s.action}:${s.inputSymbol}->${s.outputSymbol}`)).toEqual([
      "swap:USDC->SOL",
      "swap:SOL->mSOL",
    ]);

    // 1C. SOL capital -> Stake Jito MUST NOT insert redundant Swap
    const solJitoIr = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 100, denomination: "token", symbol: "SOL" },
      horizonDays: 30,
      leverageAllowed: false,
      legs: [
        { id: "stake_jito", kind: "stake", protocol: "jito", inputAsset: "SOL", outputAsset: "jitoSOL", funding: { source: "wallet", weightPct: 100 } },
      ],
    }).ir!;
    const solJito = compileStrategyIR(solJitoIr, makeEvidence());
    expect(solJito.spec.executionSteps?.length).toBe(1);
    expect(solJito.spec.executionSteps?.[0]).toMatchObject({ protocol: "jito", action: "stake", inputSymbol: "SOL", outputSymbol: "jitoSOL", fundingSource: "wallet" });

    // 1D. SOL capital -> Supply USDC on Kamino MUST auto-insert Jupiter Swap SOL -> USDC before Supply
    const solSupplyUsdcIr = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 50, denomination: "token", symbol: "SOL" },
      horizonDays: 30,
      leverageAllowed: false,
      legs: [
        { id: "sup_usdc", kind: "supply", protocol: "kamino", asset: "USDC", aprPct: 6.5, funding: { source: "wallet", weightPct: 100 } },
      ],
    }).ir!;
    const solSupplyUsdc = compileStrategyIR(solSupplyUsdcIr, makeEvidence());
    expect(solSupplyUsdc.spec.mathAudit?.verified).toBe(true);
    const steps1d = solSupplyUsdc.spec.executionSteps ?? [];
    expect(steps1d.length).toBe(2);
    expect(steps1d[0]).toMatchObject({ protocol: "jupiter", action: "swap", inputSymbol: "SOL", outputSymbol: "USDC", fundingSource: "wallet" });
    expect(steps1d[1]).toMatchObject({ protocol: "kamino", action: "supply", inputSymbol: "USDC", fundingSource: "prior-step", dependsOnStepId: steps1d[0].id });

    // 1E. Coalesced multi-edge lowering: 100 SOL -> 4-tranche DCA PAXG inserts ONE shared Swap SOL -> USDC
    const solDcaIr = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 100, denomination: "token", symbol: "SOL" },
      horizonDays: 30,
      leverageAllowed: false,
      legs: [
        {
          id: "dca_paxg",
          kind: "dca",
          asset: "PAXG",
          tranches: [
            { weightPct: 25, triggerDropPct: 0 },
            { weightPct: 25, triggerDropPct: -10 },
            { weightPct: 25, triggerDropPct: -20 },
            { weightPct: 25, triggerDropPct: -30 },
          ],
          funding: { source: "wallet", weightPct: 100 },
        },
      ],
    }).ir!;
    const solDca = compileStrategyIR(solDcaIr, makeEvidence());
    expect(solDca.spec.mathAudit?.verified).toBe(true);
    const dcaSwapsToUsdc = (solDca.spec.executionSteps ?? []).filter(
      (s) => s.action === "swap" && s.inputSymbol === "SOL" && s.outputSymbol === "USDC",
    );
    expect(dcaSwapsToUsdc.length).toBe(1);
    const evDca = evaluateGenUiApp(solDca.spec, undefined, mkt);
    expect(evDca.executionSteps.every((s) => s.active)).toBe(true);
  });

  it("Pillar 1 (Custody Release): supply->repay auto-inserts Withdraw (Kamino/Marginfi/Drift), reserve->repay inserts NO Withdraw, compound supply(SOL)->repay(USDC) inserts Withdraw+Swap", () => {
    const mkt = buildGenUiMarketContext(SOL_POOL);

    // 2A. Supply on Kamino/Marginfi/Drift -> Repay MUST insert Withdraw from exact protocol
    for (const supProto of ["kamino", "marginfi", "drift"] as const) {
      const ir = validateStrategyIR({
        mode: "strategy",
        locale: "en",
        capital: { amount: 20_000, denomination: "usd", symbol: "USDC" },
        horizonDays: 30,
        leverageAllowed: true,
        legs: [
          { id: "st1", kind: "stake", protocol: "jito", inputAsset: "SOL", outputAsset: "jitoSOL", funding: { source: "wallet", weightPct: 80 } },
          { id: "b1", kind: "borrow", protocol: "kamino", collateralLegId: "st1", borrowAsset: "USDC", ltvPct: 40 },
          { id: "sup1", kind: "supply", protocol: supProto, asset: "USDC", aprPct: 6.5, funding: { source: "wallet", weightPct: 20 } },
          { id: "rep1", kind: "conditional-trigger", watchAsset: "SOL", triggerPct: -25, direction: "drop", action: "repay", sourceLegId: "sup1", targetLegId: "b1" },
        ],
      }).ir!;
      const compiled = compileStrategyIR(ir, makeEvidence());
      expect(compiled.spec.mathAudit?.verified).toBe(true);
      const steps = compiled.spec.executionSteps ?? [];
      const wStep = steps.find((s) => s.action === "withdraw");
      const repStep = steps.find((s) => s.action === "repay");
      expect(wStep, `expected withdraw step for ${supProto}`).toBeDefined();
      expect(repStep).toBeDefined();
      expect(steps.indexOf(wStep!)).toBeLessThan(steps.indexOf(repStep!));
      expect(wStep!.dependsOnStepId).toBe("step_sup1");
      expect(repStep!.dependsOnStepId).toBe(wStep!.id);
      expect(repStep!.inputSymbol).toBe("USDC"); // NEVER "kUSDC"!
      if (supProto === "kamino") {
        expect(wStep!.protocol).toBe("kamino");
        expect(wStep!.title).toContain("Kamino");
      } else if (supProto === "marginfi") {
        expect(wStep!.title.toLowerCase()).toContain("marginfi");
      } else {
        expect(wStep!.title).toContain("Drift");
      }

      // Both Withdraw & Repay remain active at shockPct=0 (visible conditional contingency plan)
      const ev0 = evaluateGenUiApp(compiled.spec, { shockPct: 0 }, mkt);
      expect(ev0.executionSteps.find((s) => s.id === wStep!.id)?.active).toBe(true);
      expect(ev0.executionSteps.find((s) => s.id === repStep!.id)?.active).toBe(true);
    }

    // 2B. Wallet Reserve -> Repay MUST NOT insert redundant Withdraw
    const resRepayIr = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 20_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      leverageAllowed: true,
      legs: [
        { id: "st1", kind: "stake", protocol: "jito", inputAsset: "SOL", outputAsset: "jitoSOL", funding: { source: "wallet", weightPct: 80 } },
        { id: "b1", kind: "borrow", protocol: "kamino", collateralLegId: "st1", borrowAsset: "USDC", ltvPct: 40 },
        { id: "res1", kind: "reserve", asset: "USDC", funding: { source: "wallet", weightPct: 20 } },
        { id: "rep1", kind: "conditional-trigger", watchAsset: "SOL", triggerPct: -25, direction: "drop", action: "repay", sourceLegId: "res1", targetLegId: "b1" },
      ],
    }).ir!;
    const resRepay = compileStrategyIR(resRepayIr, makeEvidence());
    expect(resRepay.spec.executionSteps?.some((s) => s.action === "withdraw")).toBe(false);
    expect(resRepay.spec.executionSteps?.find((s) => s.action === "repay")?.dependsOnStepId).toBe("step_res1");

    // 2C. Compound mismatch: Supply SOL (Kamino) -> Repay USDC (Kamino) MUST insert Withdraw SOL -> Swap SOL->USDC -> Repay USDC
    const compoundIr = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 20_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      leverageAllowed: true,
      legs: [
        { id: "st1", kind: "stake", protocol: "jito", inputAsset: "SOL", outputAsset: "jitoSOL", funding: { source: "wallet", weightPct: 80 } },
        { id: "b1", kind: "borrow", protocol: "kamino", collateralLegId: "st1", borrowAsset: "USDC", ltvPct: 40 },
        { id: "sup_sol", kind: "supply", protocol: "kamino", asset: "SOL", aprPct: 5, funding: { source: "wallet", weightPct: 20 } },
        { id: "rep1", kind: "conditional-trigger", watchAsset: "SOL", triggerPct: -25, direction: "drop", action: "repay", sourceLegId: "sup_sol", targetLegId: "b1" },
      ],
    }).ir!;
    const compound = compileStrategyIR(compoundIr, makeEvidence());
    expect(compound.spec.mathAudit?.verified).toBe(true);
    const cSteps = compound.spec.executionSteps ?? [];
    const wSol = cSteps.find((s) => s.action === "withdraw" && s.outputSymbol === "SOL");
    const swSolUsdc = cSteps.find((s) => s.action === "swap" && s.inputSymbol === "SOL" && s.outputSymbol === "USDC");
    const repC = cSteps.find((s) => s.action === "repay");
    expect(wSol).toBeDefined();
    expect(swSolUsdc).toBeDefined();
    expect(repC).toBeDefined();
    expect(swSolUsdc!.dependsOnStepId).toBe(wSol!.id);
    expect(repC!.dependsOnStepId).toBe(swSolUsdc!.id);

    // 2D. Cross-protocol collateral: Supply SOL (marginfi) -> Borrow USDC (Kamino) inserts Withdraw from marginfi
    const crossColIr = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 100, denomination: "token", symbol: "SOL" },
      horizonDays: 30,
      leverageAllowed: true,
      legs: [
        { id: "sup_m", kind: "supply", protocol: "marginfi", asset: "SOL", aprPct: 4, funding: { source: "wallet", weightPct: 100 } },
        { id: "bor_k", kind: "borrow", protocol: "kamino", collateralLegId: "sup_m", borrowAsset: "USDC", ltvPct: 40 },
      ],
    }).ir!;
    const crossCol = compileStrategyIR(crossColIr, makeEvidence());
    expect(crossCol.spec.executionSteps?.some((s) => s.action === "withdraw" && s.title.toLowerCase().includes("marginfi"))).toBe(true);
  });

  it("Pillar 2 (Trader-First Edge Semantics): Repay->Borrow uses repay-target without deadlocking Borrow, and value/conditional edge pills preserve asset & action", () => {
    const ir = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 20_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      leverageAllowed: true,
      legs: [
        { id: "stake_jito", kind: "stake", protocol: "jito", inputAsset: "SOL", outputAsset: "jitoSOL", apyPct: 7, funding: { source: "wallet", weightPct: 50 } },
        { id: "borrow_kamino", kind: "borrow", protocol: "kamino", collateralLegId: "stake_jito", borrowAsset: "USDC", ltvPct: 40, borrowAprPct: 8 },
        { id: "lp_orca", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 15, upperPct: 15, swapRatioToBasePct: 50, funding: { source: "leg", legId: "borrow_kamino", sharePct: 100 } },
        { id: "spot_paxg", kind: "spot", asset: "PAXG", funding: { source: "wallet", weightPct: 30 } },
        { id: "supply_usdc", kind: "supply", protocol: "kamino", asset: "USDC", aprPct: 6.5, funding: { source: "wallet", weightPct: 20 } },
        { id: "repay_crash", kind: "conditional-trigger", watchAsset: "SOL", triggerPct: -25, direction: "drop", action: "repay", sourceLegId: "supply_usdc", targetLegId: "borrow_kamino" },
      ],
    }).ir!;

    const compiled = compileStrategyIR(ir, makeEvidence());
    expect(compiled.spec.mathAudit?.verified).toBe(true);
    const ev = evaluateGenUiApp(compiled.spec, undefined, buildGenUiMarketContext(SOL_POOL));
    const graph = buildExecutionFlowGraph(ev.executionSteps, ev.executionEdges, "en");

    // 1. Repay -> Borrow edge is strictly `repay-target` in the direction Repay -> Borrow (NEVER Borrow -> Repay!)
    const repayTargetEdge = graph.edges.find((e) => e.kind === "repay-target");
    expect(repayTargetEdge).toBeDefined();
    expect(repayTargetEdge!.from).toBe("step_repay_crash");
    expect(repayTargetEdge!.to).toBe("step_borrow_kamino");
    expect(
      graph.edges.some((e) => e.from === "step_borrow_kamino" && e.to === "step_repay_crash"),
    ).toBe(false);

    // 2. Borrow is NOT deadlocked by Repay: unlocks right after Stake executes!
    expect(graph.dagParentsByStepId.step_borrow_kamino).toEqual(["step_stake_jito"]);
    expect(
      evaluateStepLockStatus(
        graph,
        "step_borrow_kamino",
        new Set(["step_swap_stake_jito", "step_stake_jito"]),
      ).unlocked,
    ).toBe(true);

    // 3. Every value-flow split/merge/handoff pill explicitly displays its asset token symbol!
    const walletSplits = graph.edges.filter((e) => e.from === WALLET_ROOT_NODE_ID);
    expect(walletSplits.length).toBe(3);
    for (const edge of walletSplits) {
      const pill = formatEdgePillText(edge, false);
      expect(pill).toContain("USDC");
      expect(pill).toContain("%");
    }
    const swapToStake = graph.edges.find((e) => e.to === "step_stake_jito");
    expect(formatEdgePillText(swapToStake!, false)).toContain("SOL");
    const stakeToBorrow = graph.edges.find((e) => e.from === "step_stake_jito" && e.to === "step_borrow_kamino");
    expect(formatEdgePillText(stakeToBorrow!, false)).toContain("jitoSOL");
    const prepToLp = graph.edges.find((e) => e.from === "step_prep_lp_orca" && e.to === "step_lp_orca");
    expect(formatEdgePillText(prepToLp!, false)).toContain("SOL");
    const borrowToLp = graph.edges.find((e) => e.from === "step_borrow_kamino" && e.to === "step_lp_orca");
    expect(formatEdgePillText(borrowToLp!, false)).toContain("USDC");

    // 4. Conditional edges show BOTH condition AND action/amount (never overwritten by bare "SOL -25%")
    const condToWithdraw = graph.edges.find((e) => e.from === "step_supply_usdc" && e.kind === "conditional");
    expect(condToWithdraw).toBeDefined();
    const condPill = formatEdgePillText(condToWithdraw!, false);
    expect(condPill).toContain("SOL -25%");
    expect(condPill).toContain("Withdraw");
    expect(condPill).toContain("$4K");

    // 5. Repay-target pill clearly shows LTV reduction effect & amount
    const protectPill = formatEdgePillText(repayTargetEdge!, false);
    expect(protectPill).toContain("Lower LTV");
    expect(protectPill).toContain("-$4K");
  });

  it("Pillar 3 (Protocol & Economic Invariant Guard): catches same-protocol conflicts and negative carry generically across Kamino/Marginfi/Drift & USDC/USDT/SOL", () => {
    const mkt = buildGenUiMarketContext(SOL_POOL);

    // 3A. Kamino supply USDC (6.5%) + Kamino borrow USDC (8.0%) -> BOTH conflict & -1.5%/yr negative carry
    const kaminoConflictIr = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 20_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      leverageAllowed: true,
      legs: [
        { id: "st1", kind: "stake", protocol: "jito", inputAsset: "SOL", outputAsset: "jitoSOL", funding: { source: "wallet", weightPct: 70 } },
        { id: "b1", kind: "borrow", protocol: "kamino", collateralLegId: "st1", borrowAsset: "USDC", ltvPct: 40, borrowAprPct: 8 },
        { id: "sup1", kind: "supply", protocol: "kamino", asset: "USDC", aprPct: 6.5, funding: { source: "wallet", weightPct: 30 } },
      ],
    }).ir!;
    const kRes = compileStrategyIR(kaminoConflictIr, makeEvidence());
    expect(kRes.spec.mathAudit?.verified).toBe(true);
    expect(kRes.economicFindings?.some((f) => f.kind === "same-protocol-same-asset" && f.protocol === "kamino" && f.asset === "USDC")).toBe(true);
    expect(kRes.economicFindings?.some((f) => f.kind === "negative-carry" && f.carrySpreadPct === -1.5)).toBe(true);
    expect(kRes.spec.mathAudit?.softWarnings?.length).toBeGreaterThanOrEqual(2);

    // Live reactive carry alert: active at 6.5% vs 8%, automatically hides when user drags supplyAprPct to 9%!
    const evNeg = evaluateGenUiApp(kRes.spec, undefined, mkt);
    const activeAlertsNeg = evNeg.widgets.filter((w) => w.type === "alert" && w.active);
    expect(activeAlertsNeg.some((a) => a.type === "alert" && a.title.includes("Negative Carry") && a.title.includes("-1.5%"))).toBe(true);
    expect(activeAlertsNeg.some((a) => a.type === "alert" && a.title.includes("Kamino Lend Conflict"))).toBe(true);

    const evPos = evaluateGenUiApp(kRes.spec, { supplyAprPct: 9 }, mkt);
    const activeAlertsPos = evPos.widgets.filter((w) => w.type === "alert" && w.active);
    expect(activeAlertsPos.some((a) => a.type === "alert" && a.title.includes("Negative Carry"))).toBe(false);
    expect(activeAlertsPos.some((a) => a.type === "alert" && a.title.includes("Kamino Lend Conflict"))).toBe(true);

    // 3B. Marginfi supply SOL (4%) + Marginfi borrow SOL (7.5%) -> BOTH conflict & -3.5%/yr negative carry
    const marginfiIr = validateStrategyIR({
      mode: "strategy",
      locale: "vi",
      capital: { amount: 100, denomination: "token", symbol: "SOL" },
      horizonDays: 30,
      leverageAllowed: true,
      legs: [
        { id: "st1", kind: "stake", protocol: "marinade", inputAsset: "SOL", outputAsset: "mSOL", funding: { source: "wallet", weightPct: 70 } },
        { id: "b1", kind: "borrow", protocol: "marginfi", collateralLegId: "st1", borrowAsset: "SOL", ltvPct: 40, borrowAprPct: 7.5 },
        { id: "sup1", kind: "supply", protocol: "marginfi", asset: "SOL", aprPct: 4, funding: { source: "wallet", weightPct: 30 } },
      ],
    }).ir!;
    const mRes = compileStrategyIR(marginfiIr, makeEvidence());
    expect(mRes.economicFindings?.some((f) => f.kind === "same-protocol-same-asset" && f.protocol === "marginfi" && f.asset === "SOL")).toBe(true);
    expect(mRes.economicFindings?.some((f) => f.kind === "negative-carry" && f.carrySpreadPct === -3.5)).toBe(true);

    // 3C. Drift supply USDT (9%) + Drift borrow USDT (6%) -> Conflict ONLY, NO negative carry (positive carry!)
    const driftPosIr = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 10_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      leverageAllowed: true,
      legs: [
        { id: "sp1", kind: "spot", asset: "SOL", funding: { source: "wallet", weightPct: 70 } },
        { id: "b1", kind: "borrow", protocol: "drift", collateralLegId: "sp1", borrowAsset: "USDT", ltvPct: 40, borrowAprPct: 6 },
        { id: "sup1", kind: "supply", protocol: "drift", asset: "USDT", aprPct: 9, funding: { source: "wallet", weightPct: 30 } },
      ],
    }).ir!;
    const dRes = compileStrategyIR(driftPosIr, makeEvidence());
    expect(dRes.economicFindings?.some((f) => f.kind === "same-protocol-same-asset" && f.protocol === "drift" && f.asset === "USDT")).toBe(true);
    expect(dRes.economicFindings?.some((f) => f.kind === "negative-carry")).toBe(false);

    // 3D. Cross-protocol Marginfi supply USDC (5%) + Kamino borrow USDC (8%) -> Negative carry ONLY (NO same-protocol conflict!)
    const crossProtoIr = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 10_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      leverageAllowed: true,
      legs: [
        { id: "st1", kind: "stake", protocol: "jito", inputAsset: "SOL", outputAsset: "jitoSOL", funding: { source: "wallet", weightPct: 70 } },
        { id: "b1", kind: "borrow", protocol: "kamino", collateralLegId: "st1", borrowAsset: "USDC", ltvPct: 40, borrowAprPct: 8 },
        { id: "sup1", kind: "supply", protocol: "marginfi", asset: "USDC", aprPct: 5, funding: { source: "wallet", weightPct: 30 } },
      ],
    }).ir!;
    const cRes = compileStrategyIR(crossProtoIr, makeEvidence());
    expect(cRes.economicFindings?.some((f) => f.kind === "same-protocol-same-asset")).toBe(false);
    expect(cRes.economicFindings?.some((f) => f.kind === "negative-carry" && f.carrySpreadPct === -3)).toBe(true);

    // 3E. Different assets (Kamino supply SOL + Kamino borrow USDC) -> ZERO false warnings
    const cleanIr = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 100, denomination: "token", symbol: "SOL" },
      horizonDays: 30,
      leverageAllowed: true,
      legs: [
        { id: "sup1", kind: "supply", protocol: "kamino", asset: "SOL", aprPct: 5, funding: { source: "wallet", weightPct: 100 } },
        { id: "b1", kind: "borrow", protocol: "kamino", collateralLegId: "sup1", borrowAsset: "USDC", ltvPct: 40, borrowAprPct: 8 },
      ],
    }).ir!;
    const cleanRes = compileStrategyIR(cleanIr, makeEvidence());
    expect(cleanRes.economicFindings).toEqual([]);
  });

  it("Pillar 4 (Locale Single Source of Truth): 0ms EN <-> VI re-compilation produces 100% pure target language and preserves all user slider values & candles", () => {
    const mkt = buildGenUiMarketContext(SOL_POOL);
    const complexViIr = validateStrategyIR({
      mode: "strategy",
      locale: "vi",
      title: "Phân bổ $20k: Jito-Kamino-Orca LP + PAXG + Kamino USDC",
      capital: { amount: 20_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      shockRange: { minPct: -40, maxPct: 40 },
      wantsBacktest90d: false,
      leverageAllowed: true,
      legs: [
        { id: "stake_jito", kind: "stake", protocol: "jito", inputAsset: "SOL", outputAsset: "jitoSOL", apyPct: 7, funding: { source: "wallet", weightPct: 50 } },
        { id: "borrow_kamino", kind: "borrow", protocol: "kamino", collateralLegId: "stake_jito", borrowAsset: "USDC", ltvPct: 40, borrowAprPct: 8 },
        { id: "lp_orca", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 15, upperPct: 15, swapRatioToBasePct: 50, funding: { source: "leg", legId: "borrow_kamino", sharePct: 100 } },
        { id: "spot_paxg", kind: "spot", asset: "PAXG", funding: { source: "wallet", weightPct: 30 } },
        { id: "supply_usdc", kind: "supply", protocol: "kamino", asset: "USDC", aprPct: 6.5, funding: { source: "wallet", weightPct: 20 } },
        { id: "repay_crash", kind: "conditional-trigger", watchAsset: "SOL", triggerPct: -25, direction: "drop", action: "repay", sourceLegId: "supply_usdc", targetLegId: "borrow_kamino" },
      ],
    }).ir!;

    // Compile originally in VI (simulating Vietnamese prompt)
    const viCompiled = compileStrategyIR(complexViIr, makeEvidence());
    expect(viCompiled.spec.strategySource).toBeDefined();

    // Switch header to EN -> 0ms re-compile directly from strategyIR!
    const enRecompiled = recompileGenUiSpecForLocale(viCompiled.spec, "en");
    expect(enRecompiled.recompiled).toBe(true);
    const enStrings = collectAllSpecStrings(enRecompiled.spec, enRecompiled.title);
    expect(enStrings.length).toBeGreaterThan(25);
    const leakedViInEn = enStrings.filter((s) => VIETNAMESE_DIACRITIC_RE.test(s));
    expect(leakedViInEn, `Vietnamese leaked into EN spec: ${leakedViInEn.join(" | ")}`).toEqual([]);
    expect(resolveStrategyTitleForLocale(viCompiled.spec, "en")).not.toMatch(VIETNAMESE_DIACRITIC_RE);

    // Switch back to VI -> 0ms re-compile directly from strategyIR!
    const viRoundTrip = recompileGenUiSpecForLocale(enRecompiled.spec, "vi");
    expect(viRoundTrip.recompiled).toBe(true);
    const viStrings = collectAllSpecStrings(viRoundTrip.spec, viRoundTrip.title);
    const forbiddenEnInVi = [
      "Total Capital",
      "Horizon (days)",
      "Price Shock",
      "Borrow LTV",
      "Borrow APR",
      "Supply APR",
      "Staking APY",
      "Buy PAXG via Jupiter",
      "Withdraw USDC from",
      "Repay Kamino Lend Debt",
      "Negative Carry",
      "Lower LTV",
      "Key Quantitative Metrics",
      "Asset & Liability Breakdown",
      "Health Factor",
    ];
    for (const badEn of forbiddenEnInVi) {
      const hit = viStrings.find((s) => s.includes(badEn));
      expect(hit, `Untranslated English "${badEn}" leaked into VI spec: "${hit}"`).toBeUndefined();
    }

    // Identical input keys & EXACT numerical preservation with user's dragged slider values!
    expect(enRecompiled.spec.inputs.map((i) => i.key)).toEqual(viRoundTrip.spec.inputs.map((i) => i.key));
    const userSliders: Record<string, number> = {
      capitalUsd: 35_000,
      w_stake_jito: 60,
      w_spot_paxg: 15,
      horizonDays: 60,
      shockPct: -25,
      ltvPct: 50,
    };
    const evEn = evaluateGenUiApp(enRecompiled.spec, userSliders, mkt);
    const evVi = evaluateGenUiApp(viRoundTrip.spec, userSliders, mkt);
    expect(evEn.formulaErrors).toEqual([]);
    expect(evVi.formulaErrors).toEqual([]);
    expect(evEn.computed.netEquityUsd).toBeCloseTo(evVi.computed.netEquityUsd, 6);
    expect(evEn.computed.netPnlUsd).toBeCloseTo(evVi.computed.netPnlUsd, 6);
    expect(evEn.computed.totalDebtUsd).toBeCloseTo(evVi.computed.totalDebtUsd, 6);
    expect(evEn.executionSteps.map((s) => s.amountUsd)).toEqual(evVi.executionSteps.map((s) => s.amountUsd));

    // Also verify 90d backtest candles & loss-budget 3-option desk round-trip cleanly EN <-> VI
    const candles = Array.from({ length: 30 }, (_, i) => ({
      t: 1_730_000_000 + i * 86_400,
      d: `Day ${i + 1}`,
      c: 100 + (i % 5),
      h: 103 + (i % 5),
      l: 97 + (i % 5),
    }));
    const btIr = validateStrategyIR({
      mode: "strategy",
      locale: "vi",
      capital: { amount: 5_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 90,
      wantsBacktest90d: true,
      leverageAllowed: false,
      legs: [{ id: "lp1", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 15, upperPct: 15, funding: { source: "wallet", weightPct: 100 } }],
    }).ir!;
    const btVi = compileStrategyIR(btIr, makeEvidence({ ohlcvCandles: candles, ohlcvSource: "CoinGecko Pro" }));
    const btEn = recompileGenUiSpecForLocale(btVi.spec, "en");
    const btWidgetEn = btEn.spec.widgets.find((w) => w.type === "historical-backtest");
    expect(btWidgetEn?.type === "historical-backtest" ? btWidgetEn.candles.length : 0).toBe(30);
    expect(collectAllSpecStrings(btEn.spec, btEn.title).filter((s) => VIETNAMESE_DIACRITIC_RE.test(s))).toEqual([]);

    const lossIr = validateStrategyIR({
      mode: "strategy",
      locale: "vi",
      capital: { amount: 12_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 14,
      maxLossUsd: 1_500,
      crashShockPct: -40,
      leverageAllowed: false,
      legs: [],
    }).ir!;
    const lossVi = compileStrategyIR(lossIr, makeEvidence());
    const lossEn = recompileGenUiSpecForLocale(lossVi.spec, "en");
    expect(lossEn.recompiled).toBe(true);
    expect(collectAllSpecStrings(lossEn.spec, lossEn.title).filter((s) => VIETNAMESE_DIACRITIC_RE.test(s))).toEqual([]);

    // Poisoned LLM ir.title (wrong language or stale "$20k") MUST NEVER leak into EN or VI titles!
    const poisonedIr = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      title: "Phân bổ $20k: Jito-Kamino-Orca LP + PAXG",
      capital: { amount: 20_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      leverageAllowed: true,
      legs: [
        { id: "st1", kind: "stake", protocol: "jito", inputAsset: "SOL", outputAsset: "jitoSOL", funding: { source: "wallet", weightPct: 100 } },
        { id: "b1", kind: "borrow", protocol: "kamino", collateralLegId: "st1", borrowAsset: "USDC", ltvPct: 40 },
        { id: "lp1", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 15, upperPct: 15, funding: { source: "leg", legId: "b1", sharePct: 100 } },
      ],
    }).ir!;
    const poisonedEn = compileStrategyIR(poisonedIr, makeEvidence(), { targetLocale: "en" });
    expect(poisonedEn.title).not.toMatch(VIETNAMESE_DIACRITIC_RE);
    expect(poisonedEn.title).not.toContain("$20k");
    expect(poisonedEn.spec.badge).not.toMatch(VIETNAMESE_DIACRITIC_RE);
    const poisonedVi = recompileGenUiSpecForLocale(poisonedEn.spec, "vi");
    expect(poisonedVi.title).not.toContain("$20k");

    // Secondary pool stored ONLY in poolsByMint (absent from evidence.pools) stays bit-for-bit identical across EN <-> VI!
    const customPaxg: SolanaPool = { ...PAXG_POOL, priceUsd: 2_875 };
    const mintOnlyEvidence: GatheredEvidence = {
      pools: [SOL_POOL],
      primaryPool: SOL_POOL,
      poolsByMint: { [SOL_MINT]: SOL_POOL, [PAXG_MINT]: customPaxg },
      risk: null,
      jupiter: null,
      volatility: null,
    };
    const paxgMintIr = validateStrategyIR({
      mode: "strategy",
      locale: "vi",
      capital: { amount: 10_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      leverageAllowed: false,
      legs: [
        { id: "sp_sol", kind: "spot", asset: "SOL", funding: { source: "wallet", weightPct: 50 } },
        { id: "sp_paxg", kind: "spot", asset: "PAXG", stopLossPct: 10, funding: { source: "wallet", weightPct: 50 } },
      ],
    }).ir!;
    const pmVi = compileStrategyIR(paxgMintIr, mintOnlyEvidence);
    const pmEn = recompileGenUiSpecForLocale(pmVi.spec, "en");
    const evPmVi = evaluateGenUiApp(pmVi.spec, undefined, mkt);
    const evPmEn = evaluateGenUiApp(pmEn.spec, undefined, mkt);
    expect(evPmVi.computed.sp_paxg_slPrice).toBeCloseTo(2_875 * 0.9, 4);
    expect(evPmEn.computed.sp_paxg_slPrice).toBeCloseTo(2_875 * 0.9, 4);
  });

  it("Review Hardening: Loss-Budget SOL capital lowering, all-conditional DCA threshold preservation, LP custody withdraw, shock-conserved repay, dual loop+repay-target, >12-slider economic guard, & VI pill integrity", () => {
    const mkt = buildGenUiMarketContext(SOL_POOL);

    // A. Loss-budget strategy with 100 SOL wallet capital lowers through Asset & Custody machine
    const solLossIr = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 100, denomination: "token", symbol: "SOL" },
      horizonDays: 30,
      maxLossUsd: 1_500,
      crashShockPct: -30,
      leverageAllowed: false,
      legs: [],
    }).ir!;
    const solLoss = compileStrategyIR(solLossIr, makeEvidence());
    expect(solLoss.spec.mathAudit?.verified).toBe(true);
    const lbWalletEdges = (solLoss.spec.executionEdges ?? []).filter((e) => e.from === WALLET_ROOT_NODE_ID);
    expect(lbWalletEdges.length).toBeGreaterThanOrEqual(4);
    expect(lbWalletEdges.every((e) => e.label === "SOL")).toBe(true);
    expect(
      solLoss.spec.executionSteps?.some(
        (s) => s.action === "swap" && s.inputSymbol === "SOL" && s.outputSymbol === "USDC" && s.id.includes("swap"),
      ),
    ).toBe(true);

    // B. All-conditional multi-tranche DCA from 100 SOL preserves BOTH distinct trigger labels (-20% and -10%)
    const allCondDcaIr = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 100, denomination: "token", symbol: "SOL" },
      horizonDays: 30,
      leverageAllowed: false,
      legs: [
        {
          id: "dca_dip",
          kind: "dca",
          asset: "PAXG",
          tranches: [
            { weightPct: 50, triggerDropPct: -20 },
            { weightPct: 50, triggerDropPct: -10 },
          ],
          funding: { source: "wallet", weightPct: 100 },
        },
      ],
    }).ir!;
    const allCondDca = compileStrategyIR(allCondDcaIr, makeEvidence());
    expect(allCondDca.spec.mathAudit?.verified).toBe(true);
    const condEdges = (allCondDca.spec.executionEdges ?? []).filter((e) => e.kind === "conditional");
    expect(condEdges.map((e) => e.conditionLabel).sort()).toEqual(["PAXG -10%", "PAXG -20%"]);
    const sharedSwap = (allCondDca.spec.executionSteps ?? []).find(
      (s) => s.action === "swap" && s.inputSymbol === "SOL" && s.outputSymbol === "USDC",
    );
    expect(sharedSwap).toBeDefined();
    expect(sharedSwap!.conditionFormula).toBeUndefined();

    // C. LP custody (`custody === "lp"`) -> Conditional Stop-Loss inserts DEX Remove LP BEFORE Jupiter Swap
    const lpSlIr = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 10_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      leverageAllowed: false,
      legs: [
        { id: "lp1", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 15, upperPct: 15, funding: { source: "wallet", weightPct: 100 } },
        { id: "sl_lp", kind: "conditional-trigger", watchAsset: "SOL", triggerPct: -25, direction: "drop", action: "stop-loss", sourceLegId: "lp1" },
      ],
    }).ir!;
    const lpSl = compileStrategyIR(lpSlIr, makeEvidence());
    expect(lpSl.spec.mathAudit?.verified).toBe(true);
    const lpSteps = lpSl.spec.executionSteps ?? [];
    const rmLp = lpSteps.find((s) => s.protocol === "orca" && s.action === "withdraw");
    const slSwap = lpSteps.find((s) => s.id === "step_sl_lp");
    expect(rmLp).toBeDefined();
    expect(slSwap).toBeDefined();
    expect(slSwap!.dependsOnStepId).toBe(rmLp!.id);
    expect(slSwap!.inputSymbol).toBe("SOL"); // NEVER "SOL/USDC" on Jupiter!

    // D. Shock-adjusted Repay amount (SOL supply $4K at -25% shock = $3K, matching borrow.ts repayUsed!)
    const solRepayIr = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 20_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      leverageAllowed: true,
      legs: [
        { id: "st1", kind: "stake", protocol: "jito", inputAsset: "SOL", outputAsset: "jitoSOL", funding: { source: "wallet", weightPct: 80 } },
        { id: "b1", kind: "borrow", protocol: "kamino", collateralLegId: "st1", borrowAsset: "USDC", ltvPct: 40 },
        { id: "sup_sol", kind: "supply", protocol: "kamino", asset: "SOL", aprPct: 5, funding: { source: "wallet", weightPct: 20 } },
        { id: "rep1", kind: "conditional-trigger", watchAsset: "SOL", triggerPct: -25, direction: "drop", action: "repay", sourceLegId: "sup_sol", targetLegId: "b1" },
      ],
    }).ir!;
    const solRepay = compileStrategyIR(solRepayIr, makeEvidence());
    const evCrash = evaluateGenUiApp(solRepay.spec, { shockPct: -25 }, mkt);
    const repStepCrash = evCrash.executionSteps.find((s) => s.id === "step_rep1");
    expect(repStepCrash?.amountUsd).toBeCloseTo(3_000, 1);
    expect(evCrash.computed.b1_repayUsed).toBeCloseTo(3_000, 1);

    // E. Simultaneous loop-back (Loop x3) AND repay-target coexist cleanly without deadlock
    const dualBackIr = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 20_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      leverageAllowed: true,
      legs: [
        { id: "st1", kind: "stake", protocol: "jito", inputAsset: "SOL", outputAsset: "jitoSOL", funding: { source: "wallet", weightPct: 75 } },
        { id: "b1", kind: "borrow", protocol: "kamino", collateralLegId: "st1", borrowAsset: "USDC", ltvPct: 40, loopIterations: 3 },
        { id: "sup1", kind: "supply", protocol: "kamino", asset: "USDC", aprPct: 6, funding: { source: "wallet", weightPct: 25 } },
        { id: "rep1", kind: "conditional-trigger", watchAsset: "SOL", triggerPct: -25, direction: "drop", action: "repay", sourceLegId: "sup1", targetLegId: "b1" },
      ],
    }).ir!;
    const dualBack = compileStrategyIR(dualBackIr, makeEvidence());
    expect(dualBack.spec.mathAudit?.verified).toBe(true);
    const evDual = evaluateGenUiApp(dualBack.spec, undefined, mkt);
    const dualGraph = buildExecutionFlowGraph(evDual.executionSteps, evDual.executionEdges, "en");
    expect(dualGraph.edges.some((e) => e.kind === "loop-back")).toBe(true);
    expect(dualGraph.edges.some((e) => e.kind === "repay-target")).toBe(true);
    expect(dualGraph.dagParentsByStepId.step_b1).toEqual(["step_st1"]);

    // F. Vietnamese conditional pill NEVER splits compound verb "Trả nợ" into broken "Trả"
    const viPill = formatEdgePillText(
      { id: "e_vi", from: "a", to: "b", kind: "conditional", conditionLabel: "SOL -25%", label: "Trả nợ USDC", amountUsd: 12_500 },
      true,
    );
    expect(viPill).toContain("Trả nợ");
    expect(viPill).toContain("$12.5K");

    // G. >12 sliders (compaction) + long leg IDs in Economic Guard: 0 formula errors, 0 broken {{templates}}
    const heavyIr = validateStrategyIR({
      mode: "strategy",
      locale: "vi",
      capital: { amount: 50_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      leverageAllowed: true,
      legs: [
        { id: "stake_jito_primary", kind: "stake", protocol: "jito", inputAsset: "SOL", outputAsset: "jitoSOL", apyPct: 7, funding: { source: "wallet", weightPct: 30 } },
        { id: "borrow_kamino_lend_usdc", kind: "borrow", protocol: "kamino", collateralLegId: "stake_jito_primary", borrowAsset: "USDC", ltvPct: 40, borrowAprPct: 8.5 },
        { id: "lp_orca_sol", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 10, upperPct: 20, funding: { source: "leg", legId: "borrow_kamino_lend_usdc", sharePct: 100 } },
        { id: "supply_kamino_lend_usdc", kind: "supply", protocol: "kamino", asset: "USDC", aprPct: 6, funding: { source: "wallet", weightPct: 25 } },
        { id: "supply_marginfi_sol_res", kind: "supply", protocol: "marginfi", asset: "SOL", aprPct: 4, funding: { source: "wallet", weightPct: 25 } },
        { id: "spot_paxg_collat", kind: "spot", asset: "PAXG", funding: { source: "wallet", weightPct: 20 } },
        { id: "borrow_marginfi_sol_debt", kind: "borrow", protocol: "marginfi", collateralLegId: "spot_paxg_collat", borrowAsset: "SOL", ltvPct: 35, borrowAprPct: 7.5 },
        { id: "repay_kamino_guard", kind: "conditional-trigger", watchAsset: "SOL", triggerPct: -25, direction: "drop", action: "repay", sourceLegId: "supply_kamino_lend_usdc", targetLegId: "borrow_kamino_lend_usdc" },
      ],
    }).ir!;
    const heavyRes = compileStrategyIR(heavyIr, makeEvidence());
    expect(heavyRes.spec.mathAudit?.verified).toBe(true);
    expect(heavyRes.spec.inputs.length).toBeLessThanOrEqual(12);
    const evHeavy = evaluateGenUiApp(heavyRes.spec, undefined, mkt);
    expect(evHeavy.formulaErrors).toEqual([]);
    const heavyAlerts = evHeavy.widgets.filter((w) => w.type === "alert" && w.active);
    expect(heavyAlerts.length).toBeGreaterThanOrEqual(4);
    for (const al of heavyAlerts) {
      if (al.type === "alert") {
        expect(al.title.includes("{{")).toBe(false);
        expect(al.message.includes("{{")).toBe(false);
      }
    }

    // H. Self-same-reserve borrow without explicit supply leg (spot SOL -> borrow SOL on Kamino) triggers conflict,
    //    whereas LST collateral (jitoSOL -> borrow SOL on Kamino) produces ZERO false conflict!
    const selfConflictIr = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 100, denomination: "token", symbol: "SOL" },
      horizonDays: 30,
      leverageAllowed: true,
      legs: [
        { id: "sp_sol", kind: "spot", asset: "SOL", funding: { source: "wallet", weightPct: 100 } },
        { id: "bor_sol", kind: "borrow", protocol: "kamino", collateralLegId: "sp_sol", borrowAsset: "SOL", ltvPct: 40, borrowAprPct: 7 },
      ],
    }).ir!;
    const selfConflict = compileStrategyIR(selfConflictIr, makeEvidence());
    expect(selfConflict.economicFindings?.some((f) => f.kind === "same-protocol-same-asset" && f.asset === "SOL")).toBe(true);

    const lstLoopIr = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 100, denomination: "token", symbol: "SOL" },
      horizonDays: 30,
      leverageAllowed: true,
      legs: [
        { id: "st_jito", kind: "stake", protocol: "jito", inputAsset: "SOL", outputAsset: "jitoSOL", funding: { source: "wallet", weightPct: 100 } },
        { id: "bor_sol", kind: "borrow", protocol: "kamino", collateralLegId: "st_jito", borrowAsset: "SOL", ltvPct: 50, borrowAprPct: 6, loopIterations: 3 },
      ],
    }).ir!;
    const lstLoop = compileStrategyIR(lstLoopIr, makeEvidence());
    expect(lstLoop.economicFindings).toEqual([]);
  });
});
