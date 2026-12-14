import { solAuditFixture } from "./helpers/token-audit-fixture";
import { PAXG_POOL as priceOfGold } from "./helpers/pbt-strategy-ir-arbs";
import { describe, expect, it } from "vitest";
import {
  JITOSOL_SOLANA_MINT,
  NVDAX_SOLANA_MINT,
  PAXG_SOLANA_MINT,
  buildExecutionFlowFromGenUi,
  isMultiStepExecutionPrompt,
  resolveLiveStepMetrics,
} from "@/lib/execution-flow";
import {
  buildExecutionFlowGraph,
} from "@/lib/execution-graph";
import {
  buildLeverageLpCashflowFallbackSpec,
  type GenUiAppSpec,
} from "@/lib/genui-engine";
import type { GatheredEvidence } from "@/lib/genui/types";
import {
  compileStrategyIR,
  extractRequiredAssets,
  validateStrategyIR,
} from "@/lib/strategy-ir";
import { SOL_MINT, USDC_MINT } from "@/lib/solana-onchain";
import type { SolanaPool } from "@/lib/types";
import { DEFAULT_NODE_PARAMS } from "@/whiteboard/layout";
import type { WhiteboardNodeItem } from "@/whiteboard/types";
import { buildSimulateAllToastDescription } from "@/panels/execution/step-presentation";
import {
  normalizeCollateralAmount,
  normalizeLpRangePctBounds,
  resolveLpDisplayPairSymbols,
  resolvePipelineMetrics,
  snapshotDisplayPrices,
  stepPriceUsd,
  sanitizeDuplicateLpPairText,
} from "@/lib/execution-step-metrics";

const MOCK_ORCA_SOL_POOL: SolanaPool = {
  observation: { source: "coingecko-pro", observedAt: Date.now() },
  address: "pool_orca_sol_usdc",
  clmmObservation: { source: "solana-rpc", slot: 100, observedAt: Date.now(), address: "pool_orca_sol_usdc",
    venue: "orca", baseMint: SOL_MINT, quoteMint: USDC_MINT },
  name: "SOL / USDC",
  baseSymbol: "SOL",
  quoteSymbol: "USDC",
  baseMint: SOL_MINT,
  quoteMint: USDC_MINT,
  dexId: "orca",
  dexName: "Orca Whirlpool",
  priceUsd: 150,
  priceChange24h: 1.8,
  volume24hUsd: 38_000_000,
  reserveUsd: 18_500_000,
  fdvUsd: 82_000_000_000,
  buys24h: 9_400,
  sells24h: 8_900,
  poolCreatedAt: "2024-01-01T00:00:00Z",
  feeTierBps: 25,
  estimatedBaseApr: 48,
  healthScore: 95,
  healthLabel: "Strong",
  isSolPaired: true,
  geckoTerminalUrl: "https://www.geckoterminal.com/solana/pools/pool_orca_sol_usdc",
  jupiterSwapUrl: "https://jup.ag/swap/USDC-SOL",
};

const MOCK_NVDAX_POOL: SolanaPool = {
  ...MOCK_ORCA_SOL_POOL,
  address: "pool_nvdax_usdc",
  name: "NVDAx / USDC",
  baseSymbol: "NVDAx",
  baseMint: "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh",
  dexId: "raydium-clmm",
  dexName: "Raydium CLMM",
  priceUsd: 135,
  isSolPaired: false,
};

function makeSpotLpGenUiSpec(): GenUiAppSpec {
  return {
    version: "1.0",
    badge: "Spot + CLMM LP",
    subtitle: "Split capital across Spot SOL and Orca Whirlpool CLMM LP",
    inputs: [
      {
        key: "capitalUsd",
        label: "Tổng vốn ($)",
        kind: "slider",
        min: 1_000,
        max: 50_000,
        step: 500,
        defaultValue: 5_000,
        unit: "$",
      },
      {
        key: "spotWeightPct",
        label: "Tỷ trọng Spot (%)",
        kind: "slider",
        min: 0,
        max: 100,
        step: 5,
        defaultValue: 60,
        unit: "%",
      },
      {
        key: "rangePct",
        label: "Biên độ LP ± (%)",
        kind: "slider",
        min: 5,
        max: 50,
        step: 5,
        defaultValue: 15,
        unit: "%",
      },
    ],
    computed: [
      { key: "spotCapitalUsd", formula: "capitalUsd * (spotWeightPct / 100)" },
      { key: "lpCapitalUsd", formula: "capitalUsd * (max(100 - spotWeightPct, 0) / 100)" },
    ],
    widgets: [
      {
        type: "kpi-grid",
        items: [
          { label: "Vốn Spot", formula: "spotCapitalUsd", format: "usd" },
          { label: "Vốn LP", formula: "lpCapitalUsd", format: "usd" },
        ],
      },
    ],
  };
}

function makeGenUiNode(
  id: string,
  title: string,
  spec: GenUiAppSpec,
  pool: SolanaPool,
  genUiValues?: Record<string, number>,
): WhiteboardNodeItem {
  return {
    id,
    kind: "genui-app",
    title,
    poolAddress: pool.address,
    collapsed: false,
    params: { ...DEFAULT_NODE_PARAMS },
    genUiApp: spec,
    ...(genUiValues ? { genUiValues } : {}),
  };
}

describe("execution-flow multi-protocol strategy pipeline", () => {
  it("builds accurate multi-step flows for Spot+LP, RWA+PAXG, Kamino Borrow, JitoSOL Staking, and Quick Verdict", () => {
    // 1. Spot + LP (SOL/USDC -> Audit + Jupiter Spot + Orca Whirlpool)
    const spotLpNode = makeGenUiNode(
      "node_genui_spotlp",
      "Spot + LP SOL/USDC",
      makeSpotLpGenUiSpec(),
      MOCK_ORCA_SOL_POOL,
    );
    const spotLpFlow = buildExecutionFlowFromGenUi({
      genUiNode: spotLpNode,
      pool: MOCK_ORCA_SOL_POOL,
      prompt: "Chia $5,000: 60% mua Spot SOL + 40% rải LP Orca ±15%",
      isVi: true,
    });
    expect(spotLpFlow.sourceGenUiNodeId).toBe("node_genui_spotlp");
    // Spot + LP now includes exact V3 LP base-token prep swap (feedsLpStepId) without double-counting capital
    expect(spotLpFlow.steps.map((s) => s.protocol)).toEqual([
      "solana-audit",
      "jupiter",
      "jupiter",
      "orca",
    ]);
    expect(spotLpFlow.steps[1].amountUsd).toBe(3_000);
    // Exact V3 base weight for ±15% on $2,000 LP ≈ 46.38% = $927.51
    expect(spotLpFlow.steps[2].feedsLpStepId).toBe(spotLpFlow.steps[3].id);
    expect(spotLpFlow.steps[2].amountUsd).toBeCloseTo(927.51, 0);
    expect(spotLpFlow.steps[3].amountUsd).toBe(2_000);
    expect(spotLpFlow.steps[3].rangePct).toBe(15);

    // 2. Pure CLMM LP on Raydium pool -> Audit + Jupiter exact V3 base prep (~46.38%) + Raydium CLMM
    const raydiumSolPool: SolanaPool = {
      ...MOCK_ORCA_SOL_POOL,
      address: "pool_raydium_sol_usdc",
      clmmObservation: { ...MOCK_ORCA_SOL_POOL.clmmObservation!, address: "pool_raydium_sol_usdc", venue: "raydium" },
      dexId: "raydium-clmm",
      dexName: "Raydium CLMM",
    };
    const clmmIr = validateStrategyIR({
      mode: "strategy",
      locale: "vi",
      capital: { amount: 5_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      shockRange: { minPct: -30, maxPct: 40 },
      wantsBacktest90d: false,
      leverageAllowed: false,
      legs: [
        { id: "lp_ray", kind: "clmm-lp", dex: "raydium", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 15, upperPct: 15, funding: { source: "wallet", weightPct: 100 } },
      ],
    }).ir!;
    const clmmSpec = compileStrategyIR(clmmIr, {
      pools: [raydiumSolPool],
      primaryPool: raydiumSolPool,
      risk: null,
      jupiter: null,
      volatility: null,
    }).spec;
    const clmmNode = makeGenUiNode("node_genui_clmm", "CLMM LP SOL", clmmSpec, raydiumSolPool);
    const clmmFlow = buildExecutionFlowFromGenUi({
      genUiNode: clmmNode,
      pool: raydiumSolPool,
      isVi: true,
    });
    expect(clmmFlow.steps.map((s) => s.protocol)).toEqual([
      "solana-audit",
      "jupiter",
      "raydium",
    ]);
    // Exact V3 base leg for ±15% on $5,000 = 5000 * computeClmmBaseWeight(15, 15) ≈ $2,318.77 (NOT hardcoded 50% $2,500!)
    expect(clmmFlow.steps[1].amountUsd).toBeCloseTo(2_318.77, 0);
    expect(clmmFlow.steps[1].feedsLpStepId).toBe(clmmFlow.steps[2].id);
    expect(clmmFlow.steps[2].amountUsd).toBe(5_000);

    // 3. RWA + PAXG Gold Hedge (NVDAx -> Audit + Jupiter NVDAx + Jupiter PAXG)
    const rwaFlow = buildExecutionFlowFromGenUi({
      genUiNode: null,
      pool: MOCK_NVDAX_POOL,
      prompt: "Phân bổ $10,000 vào NVDAx và phòng vệ vàng PAXG",
      isVi: true,
    });
    expect(rwaFlow.steps.map((s) => s.protocol)).toEqual([
      "solana-audit",
      "jupiter",
      "jupiter",
    ]);
    expect(rwaFlow.steps[1].outputSymbol).toBe("NVDAx");
    expect(rwaFlow.steps[1].amountUsd).toBe(7_000);
    expect(rwaFlow.steps[2].outputSymbol).toBe("PAXG");
    expect(rwaFlow.steps[2].outputMint).toBe(PAXG_SOLANA_MINT);
    expect(rwaFlow.steps[2].amountUsd).toBe(3_000);

    // 4. Kamino Borrow / Leverage -> Audit + Jupiter Collateral + Kamino Lend
    const kaminoNode = makeGenUiNode(
      "node_genui_kamino",
      "Kamino Borrow + LP",
      buildLeverageLpCashflowFallbackSpec(MOCK_ORCA_SOL_POOL),
      MOCK_ORCA_SOL_POOL,
    );
    const kaminoFlow = buildExecutionFlowFromGenUi({
      genUiNode: kaminoNode,
      pool: MOCK_ORCA_SOL_POOL,
      prompt: "Vay Kamino với thế chấp SOL",
      isVi: true,
    });
    expect(kaminoFlow.steps.map((s) => s.protocol)).toEqual([
      "solana-audit",
      "jupiter",
      "kamino",
    ]);

    // 5. JitoSOL Liquid Staking -> Audit + Jito Stake Pool
    const jitoFlow = buildExecutionFlowFromGenUi({
      genUiNode: null,
      pool: MOCK_ORCA_SOL_POOL,
      prompt: "Stake $4,000 vào JitoSOL qua Jito",
      isVi: false,
    });
    expect(jitoFlow.steps.map((s) => s.protocol)).toEqual(["solana-audit", "jito"]);
    expect(jitoFlow.steps[1].outputMint).toBe(JITOSOL_SOLANA_MINT);
    expect(jitoFlow.steps[1].outputSymbol).toBe("JitoSOL");
    expect(jitoFlow.steps[1].amountUsd).toBe(4_000);

    // 6. Token Audit -> Audit + Jupiter Swap linked to capitalUsd
    const verdictIr = validateStrategyIR({
      mode: "token-audit",
      locale: "vi",
      capital: { amount: 2_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      shockRange: { minPct: -30, maxPct: 50 },
      wantsBacktest90d: false,
      leverageAllowed: false,
      legs: [
        { id: "entry", kind: "spot", asset: "SOL", funding: { source: "wallet", weightPct: 100 } },
      ],
    }).ir!;
    const verdictSpec = compileStrategyIR(verdictIr, solAuditFixture(MOCK_ORCA_SOL_POOL, 2000).evidence).spec;
    const verdictNode = makeGenUiNode(
      "node_genui_verdict",
      "Phán quyết SOL",
      verdictSpec,
      MOCK_ORCA_SOL_POOL,
    );
    const verdictFlow = buildExecutionFlowFromGenUi({
      genUiNode: verdictNode,
      pool: MOCK_ORCA_SOL_POOL,
      isVi: true,
    });
    expect(verdictFlow.steps[0].protocol).toBe("solana-audit");
    expect(verdictFlow.steps[1].protocol).toBe("jupiter");
    expect(verdictFlow.steps[1].amountUsd).toBe(2_000);
  });

  it("dynamically recomputes step USD amounts and LP range when linked GenUI sliders change", () => {
    const spec = makeSpotLpGenUiSpec();
    const initialNode = makeGenUiNode(
      "node_genui_live",
      "Spot + LP SOL",
      spec,
      MOCK_ORCA_SOL_POOL,
      { capitalUsd: 5_000, spotWeightPct: 60, rangePct: 15 },
    );
    const flow = buildExecutionFlowFromGenUi({
      genUiNode: initialNode,
      pool: MOCK_ORCA_SOL_POOL,
      isVi: true,
    });

    // Initial slider state: $5,000 @ 60% Spot / 40% LP (±15%)
    // Step 2 = $3,000 Spot, Step 3 = $927.51 V3 LP base prep, Step 4 = $2,000 LP (±15%)
    const step2Before = resolveLiveStepMetrics(flow.steps[1], initialNode, MOCK_ORCA_SOL_POOL);
    const step3PrepBefore = resolveLiveStepMetrics(flow.steps[2], initialNode, MOCK_ORCA_SOL_POOL);
    const step4LpBefore = resolveLiveStepMetrics(flow.steps[3], initialNode, MOCK_ORCA_SOL_POOL);
    expect(step2Before).toEqual({ amountUsd: 3_000, syncedFromGenUi: true, active: true });
    expect(step3PrepBefore.syncedFromGenUi).toBe(true);
    expect(step3PrepBefore.active).toBe(true);
    expect(step3PrepBefore.amountUsd).toBeCloseTo(927.51, 0);
    expect(step4LpBefore).toEqual({
      amountUsd: 2_000,
      rangePct: 15,
      lowerRangePct: 15,
      upperRangePct: 15,
      syncedFromGenUi: true,
      active: true,
    });

    // Drag sliders: capitalUsd 5000 -> 10000, spotWeightPct 60 -> 40, rangePct 15 -> 25
    const updatedNode: WhiteboardNodeItem = {
      ...initialNode,
      genUiValues: { capitalUsd: 10_000, spotWeightPct: 40, rangePct: 25 },
    };
    const step2After = resolveLiveStepMetrics(flow.steps[1], updatedNode, MOCK_ORCA_SOL_POOL);
    const step3PrepAfter = resolveLiveStepMetrics(flow.steps[2], updatedNode, MOCK_ORCA_SOL_POOL);
    const step4LpAfter = resolveLiveStepMetrics(flow.steps[3], updatedNode, MOCK_ORCA_SOL_POOL);
    expect(step2After).toEqual({ amountUsd: 4_000, syncedFromGenUi: true, active: true });
    // At ±25% on $6,000 LP, V3 base weight ≈ 44.08% = $2,644.63
    expect(step3PrepAfter.amountUsd).toBeCloseTo(2_644.63, 0);
    expect(step4LpAfter).toEqual({
      amountUsd: 6_000,
      rangePct: 25,
      lowerRangePct: 25,
      upperRangePct: 25,
      syncedFromGenUi: true,
      active: true,
    });

    // Graceful fallback when linked GenUI node is closed/missing
    const unlinked = resolveLiveStepMetrics(flow.steps[1], null, MOCK_ORCA_SOL_POOL);
    expect(unlinked).toEqual({ amountUsd: 3_000, syncedFromGenUi: false, active: true });
  });

  it("detects multi-step execution prompts and builds embedded pipeline directly from a unified genui-app node", () => {
    expect(
      isMultiStepExecutionPrompt(
        "Tạo luồng nhiều tab chia $10,000: 60% Spot + 40% LP và kết nối Jupiter mô phỏng giao dịch từng bước",
      ),
    ).toBe(true);
    expect(isMultiStepExecutionPrompt("Build a step by step execution flow on Orca")).toBe(true);
    expect(isMultiStepExecutionPrompt("Vay $3,000 trên Kamino")).toBe(true);
    expect(isMultiStepExecutionPrompt("Stake $5,000 vào JitoSOL")).toBe(true);
    expect(isMultiStepExecutionPrompt("Vào $2k con này an toàn không?")).toBe(false);

    const genUiNode = makeGenUiNode(
      "node_spot_lp_unified",
      "Spot + LP SOL/USDC",
      makeSpotLpGenUiSpec(),
      MOCK_ORCA_SOL_POOL,
    );
    const embeddedFlow = buildExecutionFlowFromGenUi({
      genUiNode,
      pool: MOCK_ORCA_SOL_POOL,
      isVi: true,
    });
    expect(embeddedFlow.steps.map((s) => s.protocol)).toEqual([
      "solana-audit",
      "jupiter",
      "jupiter",
      "orca",
    ]);
  });

  it("never creates duplicate PAXG + PAXG on NVDAx + PAXG portfolios even if the incoming pool is PAXG/USDC", () => {
    const prompt =
      "Chia $4,000: 70% NVDAx + 30% Vàng PAXG, tạo Micro-App phòng thủ và luồng hoán đổi Jupiter";

    // extractRequiredAssets prioritizes primary non-gold volatile asset (NVDAx) regardless of leg order
    const irNvdaxFirst = validateStrategyIR({
      mode: "strategy",
      locale: "vi",
      capital: { amount: 4_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      shockRange: { minPct: -30, maxPct: 40 },
      wantsBacktest90d: false,
      leverageAllowed: false,
      legs: [
        { id: "paxg", kind: "spot", asset: "PAXG", funding: { source: "wallet", weightPct: 30 } },
        { id: "nvdax", kind: "spot", asset: "NVDAx", funding: { source: "wallet", weightPct: 70 } },
      ],
    }).ir!;
    expect(extractRequiredAssets(irNvdaxFirst).primaryAsset).toBe("NVDAx");

    const paxgPool: SolanaPool = {
      ...MOCK_ORCA_SOL_POOL,
      address: "pool_paxg_usdc",
      name: "PAXG / USDC",
      baseSymbol: "PAXG",
      baseMint: PAXG_SOLANA_MINT,
      priceUsd: 3_765,
      isSolPaired: false,
    };

    const flow = buildExecutionFlowFromGenUi({
      genUiNode: null,
      pool: paxgPool,
      prompt,
      isVi: true,
    });

    expect(flow.baseSymbol).toBe("NVDAx");
    expect(flow.baseMint).toBe(NVDAX_SOLANA_MINT);
    expect(flow.titleVi).toContain("NVDAx + PAXG");
    expect(flow.titleVi).not.toContain("PAXG + PAXG");
    expect(flow.steps.map((s) => s.protocol)).toEqual(["solana-audit", "jupiter", "jupiter"]);
    expect(flow.steps[0].outputMint).toBe(NVDAX_SOLANA_MINT);
    expect(flow.steps[1].outputSymbol).toBe("NVDAx");
    expect(flow.steps[1].outputMint).toBe(NVDAX_SOLANA_MINT);
    expect(flow.steps[1].amountUsd).toBe(2_800);
    expect(flow.steps[2].outputSymbol).toBe("PAXG");
    expect(flow.steps[2].outputMint).toBe(PAXG_SOLANA_MINT);
    expect(flow.steps[2].amountUsd).toBe(1_200);

    // Pure PAXG-only prompt also never creates PAXG + PAXG
    const purePaxgFlow = buildExecutionFlowFromGenUi({
      genUiNode: null,
      pool: paxgPool,
      prompt: "Phân bổ $4,000 phòng thủ bằng Vàng PAXG",
      isVi: true,
    });
    expect(purePaxgFlow.steps[1].outputMint).toBe(PAXG_SOLANA_MINT);
    expect(purePaxgFlow.steps[2].outputMint).not.toBe(PAXG_SOLANA_MINT);
  });

  it("interpolates {{triggerPct}} live in Stage 2 step subtitles and updates dynamically when slider changes (VI & EN)", () => {
    const evidence: GatheredEvidence = {
      pools: [MOCK_ORCA_SOL_POOL, priceOfGold],
      primaryPool: MOCK_ORCA_SOL_POOL,
      risk: null,
      jupiter: null,
      volatility: null,
    };

    for (const locale of ["vi", "en"] as const) {
      const ir = validateStrategyIR({
        mode: "strategy",
        locale,
        capital: { amount: 20_000, denomination: "usd", symbol: "USDC" },
        horizonDays: 30,
        shockRange: { minPct: -40, maxPct: 50 },
        wantsBacktest90d: false,
        leverageAllowed: true,
        legs: [
          { id: "stake_jito", kind: "stake", protocol: "jito", inputAsset: "SOL", outputAsset: "jitoSOL", apyPct: 7, funding: { source: "wallet", weightPct: 50 } },
          { id: "borrow_kamino", kind: "borrow", protocol: "kamino", collateralLegId: "stake_jito", borrowAsset: "USDC", ltvPct: 50, borrowAprPct: 8 },
          { id: "lp_orca", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 15, upperPct: 15, swapRatioToBasePct: 50, funding: { source: "leg", legId: "borrow_kamino", sharePct: 100 } },
          { id: "spot_paxg", kind: "spot", asset: "PAXG", funding: { source: "wallet", weightPct: 30 } },
          { id: "res_usdc", kind: "reserve", asset: "USDC", funding: { source: "wallet", weightPct: 20 } },
          { id: "repay_kamino", kind: "conditional-trigger", watchAsset: "SOL", triggerPct: -25, direction: "drop", action: "repay", sourceLegId: "res_usdc", targetLegId: "borrow_kamino" },
        ],
      }).ir!;
      const built = compileStrategyIR(ir, evidence);
      const node25 = makeGenUiNode(
        `node_3branch_${locale}`,
        built.title,
        built.spec,
        MOCK_ORCA_SOL_POOL,
      );
      const flow = buildExecutionFlowFromGenUi({
        genUiNode: node25,
        pool: MOCK_ORCA_SOL_POOL,
        isVi: locale === "vi",
      });

      const repayStep = flow.steps.find((s) => s.id === "step_repay_kamino");
      expect(repayStep).toBeDefined();
      const staticSub = locale === "vi" ? repayStep!.subtitleVi : repayStep!.subtitleEn;
      expect(staticSub).toContain("SOL -25%");
      expect(staticSub).not.toContain("{{");

      // Live resolution at default -25%
      const live25 = resolveLiveStepMetrics(repayStep!, node25, MOCK_ORCA_SOL_POOL);
      expect(locale === "vi" ? live25.subtitleVi : live25.subtitleEn).toContain("SOL -25%");

      // Live resolution when user drags triggerPct slider to -15%
      const node15: WhiteboardNodeItem = {
        ...node25,
        genUiValues: { triggerPct: -15 },
      };
      const live15 = resolveLiveStepMetrics(repayStep!, node15, MOCK_ORCA_SOL_POOL);
      expect(locale === "vi" ? live15.subtitleVi : live15.subtitleEn).toContain("SOL -15%");
      expect(live15.syncedFromGenUi).toBe(true);

      // Persisted legacy step carrying raw {{triggerPct}} without subtitleTemplate also resolves live
      const legacyStep = {
        ...repayStep!,
        subtitleVi: "Kích hoạt khi SOL {{triggerPct}}%",
        subtitleEn: "Triggers at SOL {{triggerPct}}%",
        subtitleTemplateVi: undefined,
        subtitleTemplateEn: undefined,
      };
      const liveLegacy15 = resolveLiveStepMetrics(legacyStep, node15, MOCK_ORCA_SOL_POOL);
      expect(locale === "vi" ? liveLegacy15.subtitleVi : liveLegacy15.subtitleEn).toContain("-15%");

      // 2D flow graph nodes reflect updated live subtitle without raw {{...}}
      const resolvedForGraph = flow.steps.map((s) => ({
        step: s,
        live: resolveLiveStepMetrics(s, node15, MOCK_ORCA_SOL_POOL),
      }));
      const graph = buildExecutionFlowGraph(resolvedForGraph, undefined, locale);
      const repayNode = graph.nodes.find((n) => n.id === "step_repay_kamino");
      expect(repayNode?.subtitle).toContain("SOL -15%");
      expect(repayNode?.subtitle).not.toContain("{{");
    }
  });

  it("respects explicit LP DEX protocol (orca/raydium/meteora) without leaking mismatched active poolAddress", () => {
    const meteoraSolPool: SolanaPool = {
      ...MOCK_ORCA_SOL_POOL,
      address: "pool_meteora_sol_usdc",
      dexId: "meteora",
      dexName: "Meteora DLMM",
    };

    const orcaIr = validateStrategyIR({
      mode: "strategy",
      locale: "en",
      capital: { amount: 5_000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      shockRange: { minPct: -30, maxPct: 40 },
      wantsBacktest90d: false,
      leverageAllowed: false,
      legs: [
        { id: "clmm_lp", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 12, upperPct: 12, funding: { source: "wallet", weightPct: 100 } },
      ],
    }).ir!;

    // 1. Orca IR compiled with Meteora active pool does NOT leak Meteora poolAddress
    const directSpec = compileStrategyIR(orcaIr, {
      pools: [meteoraSolPool],
      primaryPool: meteoraSolPool,
      risk: null,
      jupiter: null,
      volatility: null,
    }).spec;
    const lpStep = directSpec.executionSteps?.find((s) => s.id === "step_clmm_lp");
    expect(lpStep?.protocol).toBe("orca");
    expect(lpStep?.title).toContain("Orca");
    expect(lpStep?.poolAddress).toBeUndefined();

    // 2. A different open tab must never promote an unverified plan to an executable one.
    const clmmNode = makeGenUiNode("node_orca_on_meteora", "SOL/USDC LP", directSpec, meteoraSolPool);
    const flowWithoutOrcaPool = buildExecutionFlowFromGenUi({
      genUiNode: clmmNode,
      pool: meteoraSolPool,
      allPools: [meteoraSolPool],
      isVi: false,
    });
    expect(directSpec.projectionOnly).toBe("venue");
    expect(flowWithoutOrcaPool.steps).toEqual([]);

    const flowWithOrcaPool = buildExecutionFlowFromGenUi({
      genUiNode: clmmNode,
      pool: meteoraSolPool,
      allPools: [meteoraSolPool, MOCK_ORCA_SOL_POOL],
      isVi: false,
    });
    expect(flowWithOrcaPool.steps).toEqual([]);

    // 3. When active pool ALREADY matches requested DEX, poolAddress IS attached
    const matchingSpec = compileStrategyIR(orcaIr, {
      pools: [MOCK_ORCA_SOL_POOL],
      primaryPool: MOCK_ORCA_SOL_POOL,
      risk: null,
      jupiter: null,
      volatility: null,
    }).spec;
    expect(
      matchingSpec.executionSteps?.find((s) => s.id === "step_clmm_lp")?.poolAddress,
    ).toBe(MOCK_ORCA_SOL_POOL.address);

    const bound = buildExecutionFlowFromGenUi({
      genUiNode: { ...clmmNode, genUiApp: matchingSpec }, pool: MOCK_ORCA_SOL_POOL,
      allPools: [meteoraSolPool, MOCK_ORCA_SOL_POOL], isVi: false,
    });
    expect(bound.steps.find(s => s.id === "step_clmm_lp")).toMatchObject({
      protocol: "orca", poolAddress: MOCK_ORCA_SOL_POOL.address,
    });

    // 4. Raydium & Meteora IR legs on Orca active pool never leak Orca poolAddress
    for (const dex of ["raydium", "meteora"] as const) {
      const ir = validateStrategyIR({
        mode: "strategy",
        locale: "en",
        capital: { amount: 5_000, denomination: "usd", symbol: "USDC" },
        horizonDays: 30,
        shockRange: { minPct: -30, maxPct: 40 },
        wantsBacktest90d: false,
        leverageAllowed: false,
        legs: [
          { id: "clmm_lp", kind: "clmm-lp", dex, baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 12, upperPct: 12, funding: { source: "wallet", weightPct: 100 } },
        ],
      }).ir!;
      const spec = compileStrategyIR(ir, {
        pools: [MOCK_ORCA_SOL_POOL],
        primaryPool: MOCK_ORCA_SOL_POOL,
        risk: null,
        jupiter: null,
        volatility: null,
      }).spec;
      const step = spec.executionSteps?.find((s) => s.id === "step_clmm_lp");
      expect(step?.protocol).toBe(dex);
      expect(step?.poolAddress).toBeUndefined();
    }
  });

  it("P1-3 & P1-7: fixes collateral token-qty vs USD, LP dollar-bound percentages, duplicate USDC/USDC LP labels, and handleSimulateAll toast details", () => {
    // 1) Collateral token quantity (100 jitoSOL from 100 SOL @ $60.27) NEVER formats as "$100 jitoSOL"
    const fixedCollat = normalizeCollateralAmount({
      rawCollateralVal: 100,
      collateralAmountFormula: "stakedSol",
      collateralSymbol: "jitoSOL",
      borrowAmountUsd: 2_411,
      spotPriceUsd: 60.27,
      upstreamStakeQty: 100,
      upstreamStakeUsd: 6_027,
    });
    expect(fixedCollat.collateralTokenQty).toBe(100);
    expect(fixedCollat.collateralUsd).toBe(6_027);

    // True USD collateral ($6,027) stays USD without inventing a bogus tokenQty
    const alreadyUsdCollat = normalizeCollateralAmount({
      rawCollateralVal: 6_027,
      collateralAmountFormula: "collateralUsd",
      collateralSymbol: "jitoSOL",
      borrowAmountUsd: 2_411,
      spotPriceUsd: 60.27,
      upstreamStakeQty: 100,
      upstreamStakeUsd: 6_027,
    });
    expect(alreadyUsdCollat.collateralTokenQty).toBeNull();
    expect(alreadyUsdCollat.collateralUsd).toBe(6_027);

    // 2) Dollar bounds pa=$51.23 / pb=$69.31 around SOL $60.27 convert cleanly to ±15% (NEVER -51.2%/+69.3%)
    const fixedDollarBounds = normalizeLpRangePctBounds({
      lowerRangePct: 51.23,
      upperRangePct: 69.31,
      lowerRangeFormula: "pa",
      upperRangeFormula: "pb",
      spotPriceUsd: 60.27,
      textHint: "Deposit LP SOL/USDC ±15%",
    });
    expect(fixedDollarBounds.lowerRangePct).toBeCloseTo(15, 1);
    expect(fixedDollarBounds.upperRangePct).toBeCloseTo(15, 1);
    expect(fixedDollarBounds.rangePct).toBeCloseTo(15, 1);

    // Even without formula hints, fractional dollar bounds bracketing spot convert cleanly
    const fixedNoFormulaBounds = normalizeLpRangePctBounds({
      lowerRangePct: 51.23,
      upperRangePct: 69.31,
      spotPriceUsd: 60.27,
    });
    expect(fixedNoFormulaBounds.lowerRangePct).toBeCloseTo(15, 1);
    expect(fixedNoFormulaBounds.upperRangePct).toBeCloseTo(15, 1);

    // Genuine asymmetric percentage range (-10%/+25%) is preserved untouched
    const genuineAsym = normalizeLpRangePctBounds({
      lowerRangePct: 10,
      upperRangePct: 25,
      lowerRangeFormula: "lowerRangePct",
      upperRangeFormula: "upperRangePct",
      spotPriceUsd: 60.27,
    });
    expect(genuineAsym.lowerRangePct).toBe(10);
    expect(genuineAsym.upperRangePct).toBe(25);

    // 3) Degenerate USDC/USDC LP step recovers SOL/USDC pair and sanitizes subtitle
    const fixedPair = resolveLpDisplayPairSymbols({
      inputSymbol: "USDC",
      secondaryInputSymbol: "USDC",
      outputSymbol: "SOL/USDC",
      fallbackBaseSymbol: "SOL",
    });
    expect(fixedPair).toEqual({ primarySym: "SOL", secondarySym: "USDC" });
    expect(
      sanitizeDuplicateLpPairText("Add USDC/USDC LP on Orca", fixedPair.primarySym, fixedPair.secondarySym)
    ).toBe("Add SOL/USDC LP on Orca");

    // 4) handleSimulateAll toast surfaces exact warned/failed step numbers, titles, reasons & error counts
    const warnToast = buildSimulateAllToastDescription({
      totalSteps: 5,
      okCount: 4,
      warnCount: 1,
      errCount: 0,
      warnedDetails: ["Step 1 (Verify PAXG): Caution"],
      errorDetails: [],
      latestSlot: 310_452_110,
      totalCu: 214_800,
      isVi: false,
    });
    expect(warnToast).toContain("Step 1 (Verify PAXG): Caution");
    expect(warnToast).toContain("1 notice");
    expect(warnToast).toContain("4/5 PASS");

    const errToast = buildSimulateAllToastDescription({
      totalSteps: 5,
      okCount: 3,
      warnCount: 1,
      errCount: 1,
      warnedDetails: ["Step 1 (Verify PAXG): Caution"],
      errorDetails: ["Step 3 (Kamino Lend): Insufficient balance"],
      latestSlot: 310_452_110,
      totalCu: 180_000,
      isVi: false,
    });
    expect(errToast).toContain("Step 3 (Kamino Lend): Insufficient balance");
    expect(errToast).toContain("1 error");
    expect(errToast).toContain("3/5 PASS");
  });
});

describe("execution step pricing", () => {
  const borrow = {
    id: "loan", protocol: "kamino" as const, actionKind: "kamino-borrow" as const, stepNumber: 1,
    titleVi: "Vay", titleEn: "Borrow", subtitleVi: "", subtitleEn: "",
    inputMint: JITOSOL_SOLANA_MINT, inputSymbol: "jitoSOL", outputMint: USDC_MINT, outputSymbol: "USDC",
    collateralAmountFormula: "stakedQty", collateralAmountUsd: 2, collateralSymbol: "jitoSOL",
    amountUsd: 100, deepLinkLabel: "", deepLinkUrl: "",
  };
  const config = { baseSymbol: "SOL", steps: [borrow] };

  it("retains token units without manufacturing jitoSOL dollars from SOL or the open chart", () => {
    const sol = MOCK_ORCA_SOL_POOL;
    for (const prices of [new Map(), new Map([[SOL_MINT, sol]])]) {
      const [{ live }] = resolvePipelineMetrics(config, null, sol, prices);
      expect(live.tokenAmountUi).toBe(2);
      expect(live.tokenAmountUnit).toBe("jitoSOL");
      expect(live.collateralAmountUsd).toBe(0); // No USD sizing override.
    }
  });

  it("never borrows the price of a different mint with the same symbol", () => {
    const sol = MOCK_ORCA_SOL_POOL;
    const other = { ...sol, baseMint: "unrelated", priceUsd: 2, reserveUsd: 9e9 };
    expect(stepPriceUsd(other.baseMint, "SOL", sol, new Map([[SOL_MINT, sol]]))).toBe(0);
    expect(stepPriceUsd(other.baseMint, "USDC", sol, new Map())).toBe(0);
    const result = snapshotDisplayPrices({ primaryPool: sol, pools: [other, null,
      { ...other, baseMint: SOL_MINT, suspiciousFlags: ["untrusted"] },
      { ...other, baseMint: SOL_MINT, priceUsd: Infinity }, { priceUsd: 123 }] });
    expect(result.get(SOL_MINT)?.price).toBe(150);
    expect(result.get(other.baseMint)?.price).toBe(2);
    expect(result.size).toBe(2);
  });

  it("uses a matching price and preserves explicit collateral notional", () => {
    const lst = { ...MOCK_ORCA_SOL_POOL, baseMint: JITOSOL_SOLANA_MINT, baseSymbol: "jitoSOL", priceUsd: 171 };
    const [{ live }] = resolvePipelineMetrics(config, null, MOCK_ORCA_SOL_POOL, new Map([[lst.baseMint, lst]]));
    expect(live).toMatchObject({ tokenAmountUi: 2, collateralAmountUsd: 342 });
    const usd = { ...borrow, collateralAmountFormula: "collateralUsd", collateralAmountUsd: 329 };
    const [resolved] = resolvePipelineMetrics({ ...config, steps: [usd] }, null, MOCK_ORCA_SOL_POOL, new Map());
    expect(resolved.live.collateralAmountUsd).toBe(329);
    expect(resolved.live.tokenAmountUi).toBeUndefined();
  });
});
