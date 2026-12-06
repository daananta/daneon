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
  buildLeverageLpCashflowFallbackSpec,
  type GenUiAppSpec,
} from "@/lib/genui-engine";
import { extractTargetTokenSymbol } from "@/lib/genui/intent";
import { materializeActionPlan } from "@/lib/genui/materialize";
import {
  buildClmmLpVsHodlSpec,
  buildQuickVerdictGenUiSpec,
} from "@/lib/genui/presets";
import type { GatheredEvidence } from "@/lib/genui/types";
import { SOL_MINT, USDC_MINT } from "@/lib/solana-onchain";
import type { SolanaPool } from "@/lib/types";
import { DEFAULT_NODE_PARAMS } from "@/whiteboard/layout";
import type { WhiteboardNodeItem } from "@/whiteboard/types";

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
});
