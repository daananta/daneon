import { JUP_POOL, PAXG_POOL as priceOfGold } from "./helpers/pbt-strategy-ir-arbs";
import { describe, expect, it, vi } from "vitest";
import * as engine from "@/lib/genui-engine";
import { resolvePipelineMetrics } from "@/lib/execution-step-metrics";
import {
  buildExecutionFlowFromGenUi,
  computePipelineTotalUsdcRequired,
  computePipelineDemoFundingCheck,
  type ExecutionStepSpec,
  KNOWN_SYMBOL_MINTS,
  NVDAX_SOLANA_MINT,
  PAXG_SOLANA_MINT,
  resolveLiveExecutionEdges,
  resolveLiveStepMetrics,
} from "@/lib/execution-flow";
import {
  buildGenUiMarketContext,
  evaluateGenUiApp,
  parseAndNormalizeGenUiAppSpec,
  type GenUiAppSpec,
} from "@/lib/genui-engine";
import {
  compileStrategyIR,
  validateStrategyIR,
} from "@/lib/strategy-ir";
import { computeClmmBaseWeight } from "@/lib/harness/quant-calculator";
import { verifyGenUiSpecMath } from "@/lib/harness/math-verifier";
import { isExpectedPublicDryRunQuoteVerified } from "@/lib/protocol-simulate";
import { SOL_MINT, USDC_MINT } from "@/lib/solana-onchain";
import type { SolanaPool } from "@/lib/types";
import { DEFAULT_NODE_PARAMS, type WhiteboardNodeItem } from "@/whiteboard/types";

const MOCK_SOL_POOL: SolanaPool = {
  observation: { source: "coingecko-pro", observedAt: Date.now() },
  clmmObservation: { source: "solana-rpc", venue: "orca", slot: 100, observedAt: Date.now(),
    address: "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE", baseMint: SOL_MINT, quoteMint: USDC_MINT },
  address: "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE",
  name: "SOL / USDC",
  baseSymbol: "SOL",
  quoteSymbol: "USDC",
  baseMint: SOL_MINT,
  quoteMint: USDC_MINT,
  dexId: "orca",
  dexName: "Orca",
  feeTierBps: 4,
  priceUsd: 85,
  priceChange24h: 2.1,
  volume24hUsd: 80_000_000,
  reserveUsd: 24_000_000,
  fdvUsd: 45_000_000_000,
  buys24h: 42000,
  sells24h: 39000,
  poolCreatedAt: "2023-01-01T00:00:00Z",
  estimatedBaseApr: 45,
  healthScore: 95,
  healthLabel: "Strong",
  geckoTerminalUrl: "https://www.geckoterminal.com/solana/pools/Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE",
  jupiterSwapUrl: "https://jup.ag",
  isSolPaired: false,
};

function makeSpotLpPaxgSpec(): GenUiAppSpec {
  const ir = validateStrategyIR({
    mode: "strategy",
    locale: "vi",
    capital: { amount: 5_000, denomination: "usd", symbol: "USDC" },
    horizonDays: 30,
    shockRange: { minPct: -30, maxPct: 40 },
    wantsBacktest90d: false,
    leverageAllowed: false,
    legs: [
      { id: "spot_sol", kind: "spot", asset: "SOL", funding: { source: "wallet", weightPct: 50 } },
      { id: "lp_orca", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC",
        lowerPct: 15, upperPct: 25, funding: { source: "wallet", weightPct: 30 } },
      { id: "spot_paxg", kind: "spot", asset: "PAXG", funding: { source: "wallet", weightPct: 20 } },
    ],
  }).ir!;
  return compileStrategyIR(ir, {
    pools: [MOCK_SOL_POOL, priceOfGold], primaryPool: MOCK_SOL_POOL, risk: null, jupiter: null, volatility: null,
  }).spec;
}

function makeJupNvdaxUsdcSpec(): GenUiAppSpec {
  const nvdax: SolanaPool = {
    ...JUP_POOL, address: "pool_nvdax_usdc", name: "NVDAx / USDC",
    baseMint: NVDAX_SOLANA_MINT, baseSymbol: "NVDAx", priceUsd: 135,
  };
  const ir = validateStrategyIR({
    mode: "strategy",
    locale: "vi",
    capital: { amount: 4_000, denomination: "usd", symbol: "USDC" },
    horizonDays: 30,
    shockRange: { minPct: -30, maxPct: 40 },
    wantsBacktest90d: false,
    leverageAllowed: false,
    legs: [
      { id: "jup", kind: "spot", asset: "JUP", funding: { source: "wallet", weightPct: 40 } },
      { id: "nvdax", kind: "spot", asset: "NVDAx", funding: { source: "wallet", weightPct: 40 } },
      { id: "cash", kind: "reserve", asset: "USDC", funding: { source: "wallet", weightPct: 20 } },
    ],
  }).ir!;
  return compileStrategyIR(ir, {
    pools: [JUP_POOL, nvdax], primaryPool: JUP_POOL, risk: null, jupiter: null, volatility: null,
  }).spec;
}

describe("Single Source of Truth: GenUiAppSpec.executionSteps", () => {
  it("evaluates once per pipeline and reuses the current slider scope for steps and edges", () => {
    const spec = makeSpotLpPaxgSpec();
    const node: WhiteboardNodeItem = {
      id: "live", kind: "genui-app", title: "Spot + LP", params: DEFAULT_NODE_PARAMS,
      poolAddress: MOCK_SOL_POOL.address, genUiApp: spec, genUiValues: { capitalUsd: 8_000 },
    };
    const flow = buildExecutionFlowFromGenUi({ genUiNode: node, pool: MOCK_SOL_POOL });
    expect(flow.steps).toHaveLength(5);
    expect(flow.edges?.length).toBeGreaterThan(0);
    const evaluate = vi.spyOn(engine, "evaluateGenUiApp");
    try {
      expect(resolvePipelineMetrics({ ...flow, steps: [] }, node, MOCK_SOL_POOL, new Map())).toEqual([]);
      expect(resolvePipelineMetrics(flow, null, MOCK_SOL_POOL, new Map())[1].live.syncedFromGenUi).toBe(false);
      expect(evaluate).not.toHaveBeenCalled();
      const metrics = resolvePipelineMetrics(flow, node, MOCK_SOL_POOL, new Map());
      expect(evaluate).toHaveBeenCalledTimes(1);
      expect(metrics[1].live.amountUsd).toBe(4_000);

      const updated = { ...node, genUiValues: { capitalUsd: 6_000 } };
      const snapshot = evaluateGenUiApp(spec, updated.genUiValues, buildGenUiMarketContext(MOCK_SOL_POOL));
      const edges = resolveLiveExecutionEdges(flow.edges, updated, MOCK_SOL_POOL);
      evaluate.mockClear();
      const preview = buildExecutionFlowFromGenUi({ genUiNode: updated, pool: MOCK_SOL_POOL, preEvaluated: snapshot });
      expect(preview.steps[1].amountUsd).toBe(3_000);
      expect(buildExecutionFlowFromGenUi({ genUiNode: updated, pool: JUP_POOL, preEvaluated: snapshot }))
        .toMatchObject({ titleEn: "Analysis only", steps: [], edges: [] });
      expect(resolveLiveStepMetrics(flow.steps[1], updated, MOCK_SOL_POOL, snapshot).amountUsd).toBe(3_000);
      expect(resolveLiveExecutionEdges(flow.edges, updated, MOCK_SOL_POOL, snapshot)).toEqual(edges);
      expect(evaluate).not.toHaveBeenCalled();

      const refreshed = resolvePipelineMetrics(flow, updated, MOCK_SOL_POOL, new Map());
      expect(evaluate).toHaveBeenCalledTimes(1);
      expect(refreshed[1].live.amountUsd).toBe(3_000);
    } finally {
      evaluate.mockRestore();
    }
  });

  it("evaluates 50/30/20 Spot SOL + Orca LP (-15%/+25%) + PAXG directly from AST formulas without keyword override", () => {
    const spec = parseAndNormalizeGenUiAppSpec(makeSpotLpPaxgSpec());
    expect(spec).not.toBeNull();
    expect(spec!.executionSteps).toHaveLength(4);

    // Math verifier passes 5/5 including executionSteps conservation & V3 base-weight check
    const audit = verifyGenUiSpecMath(spec!, MOCK_SOL_POOL);
    expect(audit.verified).toBe(true);
    expect(audit.issues).toEqual([]);

    const node: WhiteboardNodeItem = {
      id: "node_ssot_1",
      kind: "genui-app",
      title: "50/30/20 SOL + Orca LP + PAXG",
      poolAddress: MOCK_SOL_POOL.address,
      collapsed: false,
      expanded: true,
      params: { ...DEFAULT_NODE_PARAMS, capitalUsd: 5_000 },
      genUiApp: spec!,
      genUiValues: {},
    };

    // Even when prompt mentions "PAXG" and "backtest 90 ngày", SSOT executionSteps MUST NOT be hijacked into 70/30!
    const flow = buildExecutionFlowFromGenUi({
      genUiNode: node,
      pool: MOCK_SOL_POOL,
      prompt:
        "Tôi có $5,000 muốn chia 50% mua Spot SOL, 30% gửi LP SOL/USDC khung -15% đến +25%, và 20% mua PAXG, backtest 90 ngày",
      isVi: true,
    });

    expect(flow.steps.map((s) => s.protocol)).toEqual([
      "solana-audit",
      "jupiter",
      "jupiter",
      "orca",
      "jupiter",
    ]);

    const expectedV3Base = 1_500 * computeClmmBaseWeight(15, 25);
    expect(flow.steps[1].amountUsd).toBe(2_500);
    expect(flow.steps[1].outputSymbol).toBe("SOL");
    expect(flow.steps[2].feedsLpStepId).toBe("step_lp_orca");
    expect(flow.steps[2].amountUsd).toBeCloseTo(expectedV3Base, 0);
    expect(flow.steps[3].amountUsd).toBe(1_500);
    expect(flow.steps[3].lowerRangePct).toBe(15);
    expect(flow.steps[3].upperRangePct).toBe(25);
    expect(flow.steps[4].amountUsd).toBe(1_000);
    expect(flow.steps[4].outputSymbol).toBe("PAXG");
    expect(flow.steps[4].outputMint).toBe(PAXG_SOLANA_MINT);

    // Total pipeline USDC required equals exact $5,000 (zero LP prep double-counting!)
    const resolved = flow.steps.map((step) => ({
      step,
      live: resolveLiveStepMetrics(step, node, MOCK_SOL_POOL),
    }));
    expect(computePipelineTotalUsdcRequired(resolved)).toBe(5_000);

    // Setting LP allocation to 0% hides both the prep swap and the deposit.
    const zeroLpNode: WhiteboardNodeItem = {
      ...node,
      genUiValues: { capitalUsd: 8_000, w_spot_sol: 75, w_lp_orca: 0 },
    };
    const resolvedZeroLp = flow.steps.map((step) => ({
      step,
      live: resolveLiveStepMetrics(step, zeroLpNode, MOCK_SOL_POOL),
    }));
    expect(resolvedZeroLp[1].live).toMatchObject({ amountUsd: 6_000, active: true });
    expect(resolvedZeroLp[2].live).toMatchObject({ amountUsd: 0, active: false });
    expect(resolvedZeroLp[3].live).toMatchObject({ amountUsd: 0, active: false });
    expect(resolvedZeroLp[4].live).toMatchObject({ amountUsd: 2_000, active: true });
    expect(computePipelineTotalUsdcRequired(resolvedZeroLp)).toBe(8_000);
  });

  it("evaluates an entirely different 40/40/20 JUP + NVDAx + USDC Reserve strategy cleanly", () => {
    const spec = makeJupNvdaxUsdcSpec();
    const audit = verifyGenUiSpecMath(spec, JUP_POOL);
    expect(audit.verified).toBe(true);
    expect(audit.issues).toEqual([]);

    const evaluated = evaluateGenUiApp(spec, undefined, buildGenUiMarketContext(JUP_POOL));
    expect(evaluated.executionSteps.map((s) => [s.outputSymbol, s.amountUsd, s.protocol, s.active])).toEqual([
      ["JUP", 1_600, "jupiter", true],
      ["NVDAx", 1_600, "jupiter", true],
      ["USDC", 800, "reserve", true],
    ]);

    const node: WhiteboardNodeItem = {
      id: "node_ssot_2",
      kind: "genui-app",
      title: "JUP + NVDAx + USDC",
      poolAddress: JUP_POOL.address,
      collapsed: false,
      expanded: true,
      params: { ...DEFAULT_NODE_PARAMS, capitalUsd: 4_000 },
      genUiApp: spec,
      genUiValues: {},
    };
    const flow = buildExecutionFlowFromGenUi({ genUiNode: node, pool: JUP_POOL });
    expect(flow.steps.map((s) => [s.protocol, s.outputSymbol, s.amountUsd])).toEqual([
      ["solana-audit", "JUP", 4_000],
      ["jupiter", "JUP", 1_600],
      ["jupiter", "NVDAx", 1_600],
      ["reserve", "USDC", 800],
    ]);
    expect(flow.steps[1].outputMint).toBe(KNOWN_SYMBOL_MINTS.JUP);
    expect(flow.steps[2].outputMint).toBe(NVDAX_SOLANA_MINT);
    expect(flow.steps[3].actionKind).toBe("hold");
  });

  it("enforces physical math safety, degenerate-LP rejection, and exact 100% weight normalization in StrategyIR", () => {
    // 1. Degenerate USDC/USDC CLMM LP rejected by StrategyIR validator
    const badLp = validateStrategyIR({
      mode: "strategy",
      locale: "vi",
      capital: { amount: 5_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      shockRange: { minPct: -30, maxPct: 40 },
      wantsBacktest90d: false,
      leverageAllowed: false,
      legs: [{ id: "lp1", kind: "clmm-lp", dex: "orca", baseAsset: "USDC", quoteAsset: "USDC", lowerPct: 15, upperPct: 15, funding: { source: "wallet", weightPct: 100 } }],
    });
    expect(badLp.ok).toBe(false);

    // 2. Compiled Spot + LP + PAXG + 90d backtest preserves all 3 branches without single-LP hijacking
    const multiIr = validateStrategyIR({
      mode: "strategy",
      locale: "vi",
      capital: { amount: 5_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      shockRange: { minPct: -30, maxPct: 40 },
      wantsBacktest90d: true,
      leverageAllowed: false,
      legs: [
        { id: "spot_sol", kind: "spot", asset: "SOL", funding: { source: "wallet", weightPct: 50 } },
        { id: "lp_sol", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 15, upperPct: 25, funding: { source: "wallet", weightPct: 30 } },
        { id: "spot_paxg", kind: "spot", asset: "PAXG", funding: { source: "wallet", weightPct: 20 } },
      ],
    }).ir!;
    const compiled = compileStrategyIR(multiIr, {
      pools: [MOCK_SOL_POOL, priceOfGold],
      primaryPool: MOCK_SOL_POOL,
      risk: null,
      jupiter: null,
      volatility: null,
    });
    expect(verifyGenUiSpecMath(compiled.spec, MOCK_SOL_POOL).verified).toBe(true);
    expect(compiled.spec.executionSteps?.length).toBe(4);
    expect(compiled.spec.widgets.some((w) => w.type === "historical-backtest")).toBe(true);
  });

  it("softens expected public-dry-run unfunded Custom 6024 (0x1788) errors when Jupiter returns a valid quote", () => {
    expect(
      isExpectedPublicDryRunQuoteVerified({
        simulationMode: "public-dry-run",
        ok: false,
        outAmountUi: 29.41,
        errSummary: "Instruction #2 failed with Custom error 6024 (0x1788)",
      }),
    ).toBe(true);

    // Must NOT soften if connected wallet actually failed, or if quote failed (outAmountUi is null/0)
    expect(
      isExpectedPublicDryRunQuoteVerified({
        simulationMode: "connected-wallet",
        ok: false,
        outAmountUi: 29.41,
        errSummary: "Instruction #2 failed with Custom error 6024 (0x1788)",
      }),
    ).toBe(false);
    expect(
      isExpectedPublicDryRunQuoteVerified({
        simulationMode: "public-dry-run",
        ok: false,
        outAmountUi: null,
        errSummary: "Instruction #2 failed with Custom error 6024 (0x1788)",
      }),
    ).toBe(false);
  });

  it("allows normalized weight-sum allocation formulas, 50/30/20 breakdown partitions, and >30 computed vars without false positives", () => {
    const spec: GenUiAppSpec = {
      version: "1.0",
      badge: "50/30/20 Partition & 33 Computed Vars",
      subtitle: "Verifies complement remainder breakdown & weight-sum normalization",
      inputs: [
        { key: "capitalUsd", label: "Tổng vốn ($)", kind: "slider", min: 500, max: 50_000, step: 500, defaultValue: 5_000, unit: "$" },
        { key: "spotPct", label: "Spot (%)", kind: "slider", min: 0, max: 100, step: 5, defaultValue: 50, unit: "%" },
        { key: "lpPct", label: "LP (%)", kind: "slider", min: 0, max: 100, step: 5, defaultValue: 30, unit: "%" },
        { key: "paxgPct", label: "PAXG (%)", kind: "slider", min: 0, max: 100, step: 5, defaultValue: 20, unit: "%" },
      ],
      computed: [
        { key: "totalW", formula: "max(spotPct + lpPct + paxgPct, 1)" },
        { key: "spotUsd", formula: "capitalUsd * spotPct / totalW" },
        { key: "lpUsd", formula: "capitalUsd * lpPct / totalW" },
        { key: "paxgUsd", formula: "max(0, capitalUsd - spotUsd - lpUsd)" },
        ...Array.from({ length: 28 }, (_, i) => ({
          key: `auxVar${i + 1}`,
          formula: `spotUsd * 0 + ${i + 1}`,
        })),
        { key: "finalMetricUsd", formula: "spotUsd + lpUsd + paxgUsd" },
      ],
      widgets: [
        {
          type: "kpi-grid",
          items: [
            { label: "Tổng phân bổ", formula: "finalMetricUsd", format: "usd" },
          ],
        },
        {
          type: "breakdown",
          title: "Cấu phần vốn ban đầu",
          items: [
            { label: "Spot SOL", formula: "spotUsd", format: "usd", color: "sky" },
            { label: "LP Orca", formula: "lpUsd", format: "usd", color: "emerald" },
            { label: "PAXG Vàng", formula: "paxgUsd", format: "usd", color: "amber" },
          ],
        },
      ],
      executionSteps: [
        {
          id: "step_spot",
          protocol: "jupiter",
          action: "swap",
          title: "Mua Spot SOL",
          inputSymbol: "USDC",
          outputSymbol: "SOL",
          amountFormula: "spotUsd",
          conditionFormula: "spotUsd >= 1",
        },
        {
          id: "step_paxg",
          protocol: "jupiter",
          action: "swap",
          title: "Mua PAXG",
          inputSymbol: "USDC",
          outputSymbol: "PAXG",
          amountFormula: "paxgUsd",
          conditionFormula: "paxgUsd >= 1",
        },
      ],
    };

    const normalized = parseAndNormalizeGenUiAppSpec(spec);
    expect(normalized).not.toBeNull();
    expect(normalized!.computed?.length).toBe(33);

    const audit = verifyGenUiSpecMath(normalized!, MOCK_SOL_POOL);
    expect(audit.verified).toBe(true);
    expect(audit.issues).toEqual([]);
  });
});

describe("Wallet funding across pipeline summaries and Demo", () => {
  const stake: ExecutionStepSpec = {
    id: "stake", stepNumber: 1, protocol: "jito", actionKind: "stake", fundingSource: "wallet",
    titleEn: "Stake 10 SOL", titleVi: "Stake 10 SOL", subtitleEn: "", subtitleVi: "",
    inputSymbol: "SOL", inputMint: SOL_MINT, outputSymbol: "jitoSOL", outputMint: KNOWN_SYMBOL_MINTS.JITOSOL,
    tokenAmountUi: 10, tokenAmountUnit: "SOL", amountUsd: 850, deepLinkUrl: "", deepLinkLabel: "",
  };
  const wallet = { usdcBalance: 1_000, positions: {} };

  it("requires 10 SOL from the wallet even if USDC covers the notional", () => {
    const steps = [{ step: stake, live: { amountUsd: 850, tokenAmountUi: 10 } }];
    expect(computePipelineTotalUsdcRequired(steps)).toBe(0);
    expect(computePipelineDemoFundingCheck(steps, wallet)).toMatchObject({
      requiredUsdc: 0, hasShortfall: true, tokenShortfalls: [{ mint: SOL_MINT, requiredQty: 10 }],
    });
  });

  it("deducts completed LP prep only once, to the USDC atom", () => {
    const prep: ExecutionStepSpec = { ...stake, protocol: "jupiter", actionKind: "buy", id: "prep",
      inputMint: USDC_MINT, inputSymbol: "USDC", outputMint: SOL_MINT, outputSymbol: "SOL", feedsLpStepId: "lp" };
    const lp: ExecutionStepSpec = { ...stake, id: "lp", protocol: "orca", actionKind: "lp-deposit" };
    const steps = [
      { step: prep, live: { amountUsd: 20.000002 }, alreadyExecuted: true },
      { step: lp, live: { amountUsd: 40.000003 } },
      { step: stake, live: { amountUsd: 850, active: false } },
    ];
    expect(computePipelineTotalUsdcRequired(steps)).toBe(20.000001);
    expect(computePipelineDemoFundingCheck(steps, wallet).requiredUsdc).toBe(20.000001);
  });
});
