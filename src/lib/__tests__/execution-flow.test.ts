import { describe, expect, it, vi } from "vitest";
import { runAgentGenUi } from "@/lib/agent-genui";
import { poolMetadataCache } from "@/lib/genui/tools";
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
import { buildComposableDeFiChainSpec } from "@/lib/genui/composable-chain";
import { classifyPromptIntent, extractTargetTokenSymbol } from "@/lib/genui/intent";
import { materializeActionPlan } from "@/lib/genui/materialize";
import {
  buildClmmLpVsHodlSpec,
  buildQuickVerdictGenUiSpec,
  detectBespokeGenUiFallback,
  resolveNodeGenUiApp,
} from "@/lib/genui/presets";
import { verifySpecSemanticFidelity } from "@/lib/harness/semantic-fidelity";
import type { GatheredEvidence } from "@/lib/genui/types";
import { SOL_MINT, USDC_MINT } from "@/lib/solana-onchain";
import type { SolanaPool } from "@/lib/types";
import { DEFAULT_NODE_PARAMS } from "@/whiteboard/layout";
import type { WhiteboardNodeItem } from "@/whiteboard/types";
import {
  buildSimulateAllToastDescription,
  normalizeCollateralAmount,
  normalizeLpRangePctBounds,
  resolveLpDisplayPairSymbols,
  sanitizeDuplicateLpPairText,
} from "@/panels/execution/ExecutionFlowPanel";

const MOCK_ORCA_SOL_POOL: SolanaPool = {
  address: "pool_orca_sol_usdc",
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
      dexId: "raydium-clmm",
      dexName: "Raydium CLMM",
    };
    const clmmSpec = buildClmmLpVsHodlSpec({
      pool: raydiumSolPool,
      capitalUsd: 5_000,
      rangePct: 15,
      horizonDays: 30,
      isVi: true,
    });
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

    // 6. Quick Verdict -> Audit + Jupiter Swap linked to entryUsd
    const verdictSpec = buildQuickVerdictGenUiSpec({
      pool: MOCK_ORCA_SOL_POOL,
      capitalUsd: 2_000,
      isVi: true,
    });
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
    expect(verdictFlow.steps.map((s) => s.protocol)).toEqual(["solana-audit", "jupiter"]);
    expect(verdictFlow.steps[1].amountFormula).toBe("entryUsd");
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

  it("detects multi-step execution prompts and keeps a single unified genui-app tab without spawning a duplicate companion execution-flow tab", () => {
    expect(
      isMultiStepExecutionPrompt(
        "Tạo luồng nhiều tab chia $10,000: 60% Spot + 40% LP và kết nối Jupiter mô phỏng giao dịch từng bước",
      ),
    ).toBe(true);
    expect(isMultiStepExecutionPrompt("Build a step by step execution flow on Orca")).toBe(true);
    expect(isMultiStepExecutionPrompt("Vay $3,000 trên Kamino")).toBe(true);
    expect(isMultiStepExecutionPrompt("Stake $5,000 vào JitoSOL")).toBe(true);
    expect(isMultiStepExecutionPrompt("Vào $2k con này an toàn không?")).toBe(false);

    const evidence: GatheredEvidence = {
      pools: [MOCK_ORCA_SOL_POOL],
      primaryPool: MOCK_ORCA_SOL_POOL,
      risk: null,
      jupiter: null,
      volatility: null,
    };

    const res = materializeActionPlan({
      plan: {
        action: "replace",
        reply: "Đã dựng Micro-App Spot + LP kèm luồng mô phỏng giao dịch.",
        newNodes: [
          { kind: "pool-root", title: "SOL / USDC" },
          {
            kind: "genui-app",
            title: "Spot + LP SOL/USDC",
            genUiApp: makeSpotLpGenUiSpec(),
          },
          // Even if an LLM redundantly emits a companion execution-flow, materializeActionPlan strips it!
          {
            kind: "execution-flow",
            title: "Duplicate Flow",
          },
        ],
      },
      currentGraph: { nodes: [], edges: [] },
      activePoolAddress: MOCK_ORCA_SOL_POOL.address,
      evidence,
      prompt: "Tạo luồng nhiều tab chia $5,000 Spot + LP và mô phỏng giao dịch từng bước",
      overrides: { capitalUsd: 5_000 },
      plannerSource: "llm",
      toolTrace: [],
    });

    const genUiNode = res.nextGraph.nodes.find((n) => n.kind === "genui-app");
    const flowNode = res.nextGraph.nodes.find((n) => n.kind === "execution-flow");
    expect(genUiNode).toBeDefined();
    expect(flowNode).toBeUndefined();

    // Embedded Stage 2 builds the exact pipeline directly from the unified genui-app node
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

  it("never creates duplicate PAXG + PAXG on NVDAx + PAXG prompts even if the incoming pool is PAXG/USDC", () => {
    const prompt =
      "Chia $4,000: 70% NVDAx + 30% Vàng PAXG, tạo Micro-App phòng thủ và luồng hoán đổi Jupiter";

    // extractTargetTokenSymbol prioritizes primary non-hedge asset (NVDAx) regardless of order
    expect(extractTargetTokenSymbol(prompt)).toBe("NVDAx");
    expect(extractTargetTokenSymbol("Phòng vệ 30% PAXG + 70% NVDAx")).toBe("NVDAx");
    expect(extractTargetTokenSymbol("Phân tích vàng PAXG")).toBe("PAXG");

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

  it("interpolates {{repayTriggerPct}} live in Stage 2 step subtitles and updates dynamically when slider changes (VI & EN)", () => {
    const promptVi =
      "Tôi có $20,000: 50% stake SOL qua Jito (7% APY), thế chấp jitoSOL trên Kamino vay USDC LTV 50% (8% APR), đổi 50% sang SOL qua Jupiter nạp LP Orca ±15%; 30% mua PAXG phòng thủ; 20% giữ USDC dự phòng trả nợ Kamino khi SOL giảm 25%.";
    const promptEn =
      "I have $20,000: 50% stake SOL via Jito (7% APY), collateralize jitoSOL on Kamino to borrow USDC at 50% LTV (8% APR), swap 50% to SOL via Jupiter into Orca LP ±15%; 30% buy PAXG gold hedge; 20% keep USDC reserve to repay Kamino if SOL drops 25%.";

    for (const { locale, prompt, expected25, expected15 } of [
      {
        locale: "vi" as const,
        prompt: promptVi,
        expected25: "Kích hoạt khi SOL giảm ≥ 25%",
        expected15: "Kích hoạt khi SOL giảm ≥ 15%",
      },
      {
        locale: "en" as const,
        prompt: promptEn,
        expected25: "Triggers if SOL drops ≥ 25%",
        expected15: "Triggers if SOL drops ≥ 15%",
      },
    ]) {
      const ctx = classifyPromptIntent(prompt, undefined, {
        locale,
        priceBySymbol: { SOL: MOCK_ORCA_SOL_POOL.priceUsd },
      });
      const built = buildComposableDeFiChainSpec({
        intentCtx: ctx,
        pool: MOCK_ORCA_SOL_POOL,
        prompt,
        isVi: locale === "vi",
      });
      const node25 = makeGenUiNode(
        `node_3branch_${locale}`,
        built.title,
        built.spec,
        MOCK_ORCA_SOL_POOL,
      );
      const flow = buildExecutionFlowFromGenUi({
        genUiNode: node25,
        pool: MOCK_ORCA_SOL_POOL,
        prompt,
        isVi: locale === "vi",
      });

      const repayStep = flow.steps.find((s) => s.id === "step_repay_kamino");
      expect(repayStep).toBeDefined();
      const staticSub = locale === "vi" ? repayStep!.subtitleVi : repayStep!.subtitleEn;
      expect(staticSub).toBe(expected25);
      expect(staticSub).not.toContain("{{");

      // Live resolution at default 25%
      const live25 = resolveLiveStepMetrics(repayStep!, node25, MOCK_ORCA_SOL_POOL);
      expect(locale === "vi" ? live25.subtitleVi : live25.subtitleEn).toBe(expected25);

      // Live resolution when user drags repayTriggerPct slider to 15%
      const node15: WhiteboardNodeItem = {
        ...node25,
        genUiValues: { repayTriggerPct: 15 },
      };
      const live15 = resolveLiveStepMetrics(repayStep!, node15, MOCK_ORCA_SOL_POOL);
      expect(locale === "vi" ? live15.subtitleVi : live15.subtitleEn).toBe(expected15);
      expect(live15.syncedFromGenUi).toBe(true);

      // Persisted legacy step carrying raw {{repayTriggerPct}} without subtitleTemplate also resolves live
      const legacyStep = {
        ...repayStep!,
        subtitleVi: "Kích hoạt khi SOL giảm ≥ {{repayTriggerPct}}%",
        subtitleEn: "Triggers if SOL drops ≥ {{repayTriggerPct}}%",
        subtitleTemplateVi: undefined,
        subtitleTemplateEn: undefined,
      };
      const liveLegacy15 = resolveLiveStepMetrics(legacyStep, node15, MOCK_ORCA_SOL_POOL);
      expect(locale === "vi" ? liveLegacy15.subtitleVi : liveLegacy15.subtitleEn).toBe(expected15);

      // 2D flow graph nodes reflect updated live subtitle without raw {{...}}
      const resolvedForGraph = flow.steps.map((s) => ({
        step: s,
        live: resolveLiveStepMetrics(s, node15, MOCK_ORCA_SOL_POOL),
      }));
      const graph = buildExecutionFlowGraph(resolvedForGraph, undefined, locale);
      const repayNode = graph.nodes.find((n) => n.id === "step_repay_kamino");
      expect(repayNode?.subtitle).toBe(expected15);
      expect(repayNode?.subtitle).not.toContain("{{");
    }
  });

  it("respects explicit LP DEX protocol (orca) on single CLMM LP prompt even when active pool is Meteora DLMM and passes 5/5 exact", async () => {
    const meteoraSolPool: SolanaPool = {
      ...MOCK_ORCA_SOL_POOL,
      address: "pool_meteora_sol_usdc",
      dexId: "meteora",
      dexName: "Meteora DLMM",
    };
    const prompt =
      "Deposit $5,000 into SOL/USDC Orca CLMM LP ±12% for 30 days and compare LP vs HODL with IL shock table -30% to +40%.";
    const intentCtx = classifyPromptIntent(prompt, undefined, {
      locale: "en",
      priceBySymbol: { SOL: meteoraSolPool.priceUsd },
    });
    expect(intentCtx.params.lp?.protocol).toBe("orca");

    // 1. Direct buildClmmLpVsHodlSpec respects explicit lpProtocol and does NOT leak Meteora poolAddress
    const directSpec = buildClmmLpVsHodlSpec({
      pool: meteoraSolPool,
      lpProtocol: intentCtx.params.lp?.protocol,
      capitalUsd: 5_000,
      rangePct: 12,
      horizonDays: 30,
      isVi: false,
    });
    const lpStep = directSpec.executionSteps?.find((s) => s.id === "step_clmm_lp");
    expect(lpStep?.protocol).toBe("orca");
    expect(lpStep?.subtitle).toContain("Orca Whirlpool");
    expect(lpStep?.poolAddress).toBeUndefined();

    const fidelity = verifySpecSemanticFidelity(intentCtx, directSpec, meteoraSolPool);
    expect(fidelity.status).toBe("exact");
    expect(fidelity.checksPassed).toBe(5);
    expect(fidelity.checksTotal).toBe(5);
    expect(fidelity.missingProtocols).toEqual([]);

    // 2. detectBespokeGenUiFallback passes lpProtocol cleanly and hits 5/5 exact
    const fallbackMatch = detectBespokeGenUiFallback(prompt, meteoraSolPool, undefined, intentCtx);
    expect(fallbackMatch).not.toBeNull();
    expect(
      fallbackMatch!.spec.executionSteps?.find((s) => s.id === "step_clmm_lp")?.protocol,
    ).toBe("orca");
    const fallbackFidelity = verifySpecSemanticFidelity(
      intentCtx,
      fallbackMatch!.spec,
      meteoraSolPool,
    );
    expect(fallbackFidelity.status).toBe("exact");
    expect(fallbackFidelity.checksPassed).toBe(5);
    expect(fallbackFidelity.missingProtocols).toEqual([]);

    // 3. resolveNodeGenUiApp repairs an LLM CLMM spec that mistakenly used Meteora instead of Orca
    const wrongDexSpec = buildClmmLpVsHodlSpec({
      pool: meteoraSolPool,
      capitalUsd: 5_000,
      rangePct: 12,
      horizonDays: 30,
      isVi: false,
    });
    expect(
      wrongDexSpec.executionSteps?.find((s) => s.id === "step_clmm_lp")?.protocol,
    ).toBe("meteora");
    const repairedSpec = resolveNodeGenUiApp(
      {
        kind: "genui-app",
        title: "SOL/USDC CLMM LP",
        genUiApp: wrongDexSpec,
      },
      prompt,
      meteoraSolPool,
      false,
      undefined,
      intentCtx,
    );
    expect(
      repairedSpec?.executionSteps?.find((s) => s.id === "step_clmm_lp")?.protocol,
    ).toBe("orca");
    expect(repairedSpec?.mathAudit?.semanticFidelity?.status).toBe("exact");
    expect(repairedSpec?.mathAudit?.semanticFidelity?.checksPassed).toBe(5);
    expect(repairedSpec?.mathAudit?.semanticFidelity?.missingProtocols).toEqual([]);
    expect(
      verifySpecSemanticFidelity(intentCtx, repairedSpec!, meteoraSolPool).checksPassed,
    ).toBe(5);

    // 4. buildExecutionFlowFromGenUi does not leak Meteora poolAddress onto Orca step,
    //    and picks a matching Orca pool when allPools includes one
    const clmmNode = makeGenUiNode("node_orca_on_meteora", "SOL/USDC LP", directSpec, meteoraSolPool);
    const flowWithoutOrcaPool = buildExecutionFlowFromGenUi({
      genUiNode: clmmNode,
      pool: meteoraSolPool,
      allPools: [meteoraSolPool],
      prompt,
      isVi: false,
    });
    const flowLpNoOrca = flowWithoutOrcaPool.steps.find((s) => s.id === "step_clmm_lp");
    expect(flowLpNoOrca?.protocol).toBe("orca");
    expect(flowLpNoOrca?.poolAddress).toBeUndefined();

    const flowWithOrcaPool = buildExecutionFlowFromGenUi({
      genUiNode: clmmNode,
      pool: meteoraSolPool,
      allPools: [meteoraSolPool, MOCK_ORCA_SOL_POOL],
      prompt,
      isVi: false,
    });
    const flowLpWithOrca = flowWithOrcaPool.steps.find((s) => s.id === "step_clmm_lp");
    expect(flowLpWithOrca?.protocol).toBe("orca");
    expect(flowLpWithOrca?.poolAddress).toBe(MOCK_ORCA_SOL_POOL.address);

    // 5. When active pool ALREADY matches requested DEX (or no DEX is named), poolAddress IS attached
    const matchingSpec = buildClmmLpVsHodlSpec({
      pool: MOCK_ORCA_SOL_POOL,
      lpProtocol: "orca",
      capitalUsd: 5_000,
      rangePct: 12,
      horizonDays: 30,
      isVi: false,
    });
    expect(
      matchingSpec.executionSteps?.find((s) => s.id === "step_clmm_lp")?.poolAddress,
    ).toBe(MOCK_ORCA_SOL_POOL.address);
    expect(
      wrongDexSpec.executionSteps?.find((s) => s.id === "step_clmm_lp")?.poolAddress,
    ).toBe(meteoraSolPool.address);

    // 6. End-to-end runAgentGenUi fast-path with active Meteora pool produces 5/5 exact Orca spec
    poolMetadataCache.set(meteoraSolPool.address, meteoraSolPool);
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({}), { status: 404 }),
    );
    try {
      const agentRes = await runAgentGenUi({
        prompt,
        currentGraph: { nodes: [], edges: [] },
        activePoolAddress: meteoraSolPool.address,
        activeSpotPriceUsd: meteoraSolPool.priceUsd,
        locale: "en",
      });
      const genUiNode = agentRes.nextGraph.nodes.find((n) => n.kind === "genui-app");
      expect(genUiNode?.genUiApp).toBeDefined();
      expect(genUiNode?.genUiApp?.mathAudit?.verified).toBe(true);
      expect(genUiNode?.genUiApp?.mathAudit?.semanticFidelity?.status).toBe("exact");
      expect(genUiNode?.genUiApp?.mathAudit?.semanticFidelity?.checksPassed).toBe(5);
      expect(genUiNode?.genUiApp?.mathAudit?.semanticFidelity?.missingProtocols).toEqual([]);
      const agentLpStep = genUiNode?.genUiApp?.executionSteps?.find(
        (s) => s.id === "step_clmm_lp",
      );
      expect(agentLpStep?.protocol).toBe("orca");
      expect(agentLpStep?.poolAddress).toBeUndefined();
    } finally {
      fetchSpy.mockRestore();
      poolMetadataCache.delete(meteoraSolPool.address);
    }
  });

  it("handles plural Whirlpools, cross-clause LP DEX backfill, and Raydium/Meteora prompts on an Orca active pool at 5/5 exact", () => {
    const meteoraSolPool: SolanaPool = {
      ...MOCK_ORCA_SOL_POOL,
      address: "pool_meteora_sol_usdc_edge",
      dexId: "meteora",
      dexName: "Meteora DLMM",
    };

    const cases: Array<{
      prompt: string;
      activePool: SolanaPool;
      expectedProtocol: "orca" | "raydium" | "meteora";
    }> = [
      {
        prompt:
          "Deposit $5,000 into SOL/USDC Whirlpools LP ±12% for 30 days and compare LP vs HODL with IL shock table -30% to +40%.",
        activePool: meteoraSolPool,
        expectedProtocol: "orca",
      },
      {
        prompt:
          "Deposit $5,000 into SOL/USDC CLMM LP ±12%, using Orca, and compare LP vs HODL for 30 days.",
        activePool: meteoraSolPool,
        expectedProtocol: "orca",
      },
      {
        prompt:
          "Deposit $5,000 into SOL/USDC Raydium CLMM LP ±12% for 30 days and compare LP vs HODL with IL shock table -30% to +40%.",
        activePool: MOCK_ORCA_SOL_POOL,
        expectedProtocol: "raydium",
      },
      {
        prompt:
          "Deposit $5,000 into SOL/USDC Meteora DLMM LP ±12% for 30 days and compare LP vs HODL with IL shock table -30% to +40%.",
        activePool: MOCK_ORCA_SOL_POOL,
        expectedProtocol: "meteora",
      },
    ];

    for (const { prompt, activePool, expectedProtocol } of cases) {
      const ctx = classifyPromptIntent(prompt, undefined, {
        locale: "en",
        priceBySymbol: { SOL: activePool.priceUsd },
      });
      expect(ctx.params.lp?.protocol).toBe(expectedProtocol);
      const spec = buildClmmLpVsHodlSpec({
        pool: activePool,
        lpProtocol: ctx.params.lp?.protocol,
        capitalUsd: 5_000,
        rangePct: 12,
        horizonDays: 30,
        isVi: false,
      });
      const step = spec.executionSteps?.find((s) => s.id === "step_clmm_lp");
      expect(step?.protocol).toBe(expectedProtocol);
      expect(step?.poolAddress).toBeUndefined();
      const fidelity = verifySpecSemanticFidelity(ctx, spec, activePool);
      expect(fidelity.status).toBe("exact");
      expect(fidelity.checksPassed).toBe(5);
      expect(fidelity.missingProtocols).toEqual([]);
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
