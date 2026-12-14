import { describe, expect, it } from "vitest";
import {
  buildExecutionFlowFromGenUi,
  resolveLiveExecutionEdges,
} from "@/lib/execution-flow";
import {
  WALLET_ROOT_NODE_ID,
  buildExecutionFlowGraph,
  computeSafeExecutionOrder,
  detectFlowTopology,
  evaluateStepLockStatus,
} from "@/lib/execution-graph";
import {
  buildGenUiMarketContext,
  evaluateGenUiApp,
  parseAndNormalizeGenUiAppSpec,
  type EvaluatedExecutionEdge,
  type EvaluatedExecutionStep,
  type GenUiAppSpec,
} from "@/lib/genui-engine";
import { localizeGenUiSpecForLocale } from "@/lib/genui/localize-spec";
import type { GatheredEvidence } from "@/lib/genui/types";
import { compileStrategyIR, validateStrategyIR } from "@/lib/strategy-ir";
import type { SolanaPool } from "@/lib/types";
import {
  DEFAULT_NODE_PARAMS,
  type WhiteboardNodeItem,
} from "@/whiteboard/types";

const MOCK_SOL_POOL: SolanaPool = {
  observation: { source: "coingecko-pro", observedAt: Date.now() },
  address: "5rCf1DM8LjKTw4YqhnoLcngyZYeNnQqztScTogYHAS6",
  name: "SOL / USDC",
  baseSymbol: "SOL",
  quoteSymbol: "USDC",
  baseMint: "So11111111111111111111111111111111111111112",
  quoteMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  dexId: "orca",
  clmmObservation: { source: "solana-rpc", venue: "orca", slot: 1, observedAt: Date.now(),
    address: "5rCf1DM8LjKTw4YqhnoLcngyZYeNnQqztScTogYHAS6",
    baseMint: "So11111111111111111111111111111111111111112",
    quoteMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" },
  dexName: "Orca",
  feeTierBps: 20,
  priceUsd: 80,
  priceChange24h: 1.4,
  volume24hUsd: 24_000_000,
  reserveUsd: 8_500_000,
  fdvUsd: 45_000_000_000,
  buys24h: 12000,
  sells24h: 11200,
  poolCreatedAt: "2023-01-01T00:00:00Z",
  estimatedBaseApr: 48,
  healthScore: 95,
  healthLabel: "Strong",
  isSolPaired: false,
  geckoTerminalUrl: "https://www.geckoterminal.com/solana/pools/test",
  jupiterSwapUrl: "https://jup.ag/swap/USDC-SOL",
};

const MOCK_MARKET_CTX = buildGenUiMarketContext(MOCK_SOL_POOL);

const MOCK_EVIDENCE: GatheredEvidence = {
  pools: [MOCK_SOL_POOL],
  primaryPool: MOCK_SOL_POOL,
  risk: null,
  jupiter: null,
  volatility: null,
};

function makeStep(
  overrides: Partial<EvaluatedExecutionStep> & Pick<EvaluatedExecutionStep, "id" | "protocol" | "action" | "title">,
): EvaluatedExecutionStep {
  return {
    inputSymbol: "USDC",
    outputSymbol: "SOL",
    amountUsd: 1000,
    active: true,
    ...overrides,
  };
}

describe("execution-graph — 6 DeFi Cashflow Topologies & Multi-Parent Lock Engine", () => {
  it("1. Linear topology (A → B → C): sequential order & strict parent-by-parent locking", () => {
    const steps: EvaluatedExecutionStep[] = [
      makeStep({
        id: "step_a",
        protocol: "jupiter",
        action: "swap",
        title: "Buy SOL",
        fundingSource: "wallet",
        inputSymbol: "USDC",
        outputSymbol: "SOL",
        amountUsd: 2000,
      }),
      makeStep({
        id: "step_b",
        protocol: "jito",
        action: "stake",
        title: "Stake SOL → jitoSOL",
        fundingSource: "prior-step",
        dependsOnStepId: "step_a",
        inputSymbol: "SOL",
        outputSymbol: "jitoSOL",
        amountUsd: 2000,
      }),
      makeStep({
        id: "step_c",
        protocol: "kamino",
        action: "supply",
        title: "Supply jitoSOL",
        fundingSource: "prior-step",
        dependsOnStepId: "step_b",
        inputSymbol: "jitoSOL",
        outputSymbol: "kjitoSOL",
        amountUsd: 2000,
      }),
    ];

    const graph = buildExecutionFlowGraph(steps, undefined, "en");
    expect(graph.topology).toBe("linear");
    expect(detectFlowTopology(graph)).toBe("linear");
    expect(graph.hasWalletRoot).toBe(false);
    expect(graph.executionOrder).toEqual(["step_a", "step_b", "step_c"]);
    expect(graph.edges.map((e) => `${e.from}->${e.to}:${e.kind}`)).toEqual([
      "step_a->step_b:handoff",
      "step_b->step_c:handoff",
    ]);

    // Lock progression
    expect(evaluateStepLockStatus(graph, "step_a", new Set()).unlocked).toBe(true);
    expect(evaluateStepLockStatus(graph, "step_b", new Set())).toEqual({
      unlocked: false,
      blockingParentIds: ["step_a"],
    });
    expect(evaluateStepLockStatus(graph, "step_b", new Set(["step_a"])).unlocked).toBe(true);
    expect(evaluateStepLockStatus(graph, "step_c", new Set(["step_a"]))).toEqual({
      unlocked: false,
      blockingParentIds: ["step_b"],
    });
    expect(
      evaluateStepLockStatus(graph, "step_c", new Set(["step_a", "step_b"])).unlocked,
    ).toBe(true);
  });

  it("2. Y-shape fan-out (Wallet → 40% Jito / 40% LP / 20% USDC): auto-infers wallet_root & unlocks all 3 branches in parallel", () => {
    const steps: EvaluatedExecutionStep[] = [
      makeStep({
        id: "step_jito",
        protocol: "jito",
        action: "stake",
        title: "Stake Jito 40%",
        fundingSource: "wallet",
        branchGroup: "stake",
        inputSymbol: "SOL",
        outputSymbol: "jitoSOL",
        amountUsd: 4000,
      }),
      makeStep({
        id: "step_lp_prep",
        protocol: "jupiter",
        action: "swap",
        title: "Prep SOL for LP",
        fundingSource: "lp-prep",
        branchGroup: "lp",
        feedsLpStepId: "step_lp",
        inputSymbol: "USDC",
        outputSymbol: "SOL",
        amountUsd: 2000,
      }),
      makeStep({
        id: "step_lp",
        protocol: "orca",
        action: "lp",
        title: "Deposit Orca LP 40%",
        fundingSource: "wallet",
        branchGroup: "lp",
        dependsOnStepId: "step_lp_prep",
        inputSymbol: "SOL",
        secondaryInputSymbol: "USDC",
        outputSymbol: "SOL/USDC",
        amountUsd: 4000,
      }),
      makeStep({
        id: "step_usdc",
        protocol: "reserve",
        action: "hold",
        title: "Hold USDC 20%",
        fundingSource: "wallet",
        branchGroup: "reserve",
        inputSymbol: "USDC",
        outputSymbol: "USDC",
        amountUsd: 2000,
      }),
    ];

    const graph = buildExecutionFlowGraph(steps, undefined, "vi");
    expect(graph.topology).toBe("fan-out");
    expect(graph.hasWalletRoot).toBe(true);

    const walletNode = graph.nodes.find((n) => n.id === WALLET_ROOT_NODE_ID);
    expect(walletNode).toBeDefined();
    expect(walletNode?.amountUsd).toBe(10_000);

    const splitEdges = graph.edges.filter((e) => e.from === WALLET_ROOT_NODE_ID);
    expect(splitEdges).toHaveLength(3);
    expect(splitEdges.map((e) => e.to)).toEqual(["step_jito", "step_lp_prep", "step_usdc"]);
    expect(splitEdges.map((e) => e.sharePct)).toEqual([40, 40, 20]);
    expect(splitEdges.every((e) => e.kind === "split")).toBe(true);

    // ALL 3 independent branches unlock simultaneously (zero cross-branch locking!)
    const emptyDone = new Set<string>();
    expect(evaluateStepLockStatus(graph, "step_jito", emptyDone).unlocked).toBe(true);
    expect(evaluateStepLockStatus(graph, "step_lp_prep", emptyDone).unlocked).toBe(true);
    expect(evaluateStepLockStatus(graph, "step_usdc", emptyDone).unlocked).toBe(true);
    // LP deposit inside branch 2 waits ONLY for its own prep swap
    expect(evaluateStepLockStatus(graph, "step_lp", emptyDone)).toEqual({
      unlocked: false,
      blockingParentIds: ["step_lp_prep"],
    });
    expect(evaluateStepLockStatus(graph, "step_lp", new Set(["step_lp_prep"])).unlocked).toBe(
      true,
    );
  });

  it("3. Diamond / triangle convergence (Jito → Kamino → 50% Swap SOL + 50% USDC → Orca LP): auto-inferred AND preset explicit", () => {
    // 3a. Auto-inferred from legacy spec WITHOUT executionEdges
    const legacySteps: EvaluatedExecutionStep[] = [
      makeStep({
        id: "step_stake",
        protocol: "jito",
        action: "stake",
        title: "Stake 100 SOL → jitoSOL",
        fundingSource: "wallet",
        inputSymbol: "SOL",
        outputSymbol: "jitoSOL",
        amountUsd: 8000,
      }),
      makeStep({
        id: "step_borrow",
        protocol: "kamino",
        action: "borrow",
        title: "Borrow USDC @ 40% LTV",
        fundingSource: "prior-step",
        dependsOnStepId: "step_stake",
        inputSymbol: "jitoSOL",
        outputSymbol: "USDC",
        amountUsd: 3200,
      }),
      makeStep({
        id: "step_swap",
        protocol: "jupiter",
        action: "swap",
        title: "Swap 50% USDC → SOL",
        fundingSource: "lp-prep",
        dependsOnStepId: "step_borrow",
        feedsLpStepId: "step_lp",
        inputSymbol: "USDC",
        outputSymbol: "SOL",
        amountUsd: 1600,
      }),
      makeStep({
        id: "step_lp",
        protocol: "orca",
        action: "lp",
        title: "Deposit SOL/USDC LP ±15%",
        fundingSource: "borrowed",
        dependsOnStepId: "step_swap",
        inputSymbol: "SOL",
        secondaryInputSymbol: "USDC",
        outputSymbol: "SOL/USDC",
        amountUsd: 3200,
      }),
    ];

    const inferredGraph = buildExecutionFlowGraph(legacySteps, undefined, "vi");
    expect(inferredGraph.topology).toBe("diamond");
    const lpIncoming = inferredGraph.edges.filter((e) => e.to === "step_lp");
    expect(lpIncoming).toHaveLength(2);
    expect(lpIncoming.map((e) => e.from).sort()).toEqual(["step_borrow", "step_swap"]);
    expect(lpIncoming.every((e) => e.kind === "merge")).toBe(true);

    // Step 4 MUST stay locked until BOTH step_borrow AND step_swap are executed
    expect(
      evaluateStepLockStatus(inferredGraph, "step_lp", new Set(["step_stake", "step_borrow"])),
    ).toEqual({
      unlocked: false,
      blockingParentIds: ["step_swap"],
    });
    expect(
      evaluateStepLockStatus(inferredGraph, "step_lp", new Set(["step_stake", "step_swap"])),
    ).toEqual({
      unlocked: false,
      blockingParentIds: ["step_borrow"],
    });
    expect(
      evaluateStepLockStatus(
        inferredGraph,
        "step_lp",
        new Set(["step_stake", "step_borrow", "step_swap"]),
      ).unlocked,
    ).toBe(true);

    // 3b. Explicit compiled output from StrategyIR (4-step Diamond)
    const diamondIr = validateStrategyIR({
      mode: "strategy",
      locale: "vi",
      capital: { amount: 100, denomination: "token", symbol: "SOL" },
      horizonDays: 30,
      shockRange: { minPct: -35, maxPct: 50 },
      wantsBacktest90d: false,
      leverageAllowed: true,
      legs: [
        { id: "stake", kind: "stake", protocol: "jito", inputAsset: "SOL", outputAsset: "jitoSOL", apyPct: 7, funding: { source: "wallet", weightPct: 100 } },
        { id: "borrow", kind: "borrow", protocol: "kamino", collateralLegId: "stake", borrowAsset: "USDC", ltvPct: 40, borrowAprPct: 8 },
        { id: "lp", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 15, upperPct: 15, swapRatioToBasePct: 50, funding: { source: "leg", legId: "borrow", sharePct: 100 } },
      ],
    }).ir!;
    const built = compileStrategyIR(diamondIr, MOCK_EVIDENCE);
    expect(built.spec.executionEdges?.length).toBeGreaterThanOrEqual(4);
    const lpStepSpec = built.spec.executionSteps?.find((s) => s.id === "step_lp");
    expect(lpStepSpec?.dependsOnStepIds).toEqual(["step_borrow", "step_prep_lp"]);

    const evalBase = evaluateGenUiApp(built.spec, {}, MOCK_MARKET_CTX);
    const presetGraph = buildExecutionFlowGraph(
      evalBase.executionSteps,
      evalBase.executionEdges,
      "vi",
    );
    expect(presetGraph.topology).toBe("diamond");
    const presetLpIncoming = presetGraph.edges.filter((e) => e.to === "step_lp");
    expect(presetLpIncoming.map((e) => e.from).sort()).toEqual(["step_borrow", "step_prep_lp"]);

    // Live 0ms slider update changes edge amounts instantaneously
    const nodeForFlow: WhiteboardNodeItem = {
      id: "node_chain_1",
      kind: "genui-app",
      title: built.title,
      poolAddress: MOCK_SOL_POOL.address,
      collapsed: false,
      expanded: true,
      params: {
        ...DEFAULT_NODE_PARAMS,
        capitalUsd: 8000,
        rangeMinPct: -15,
        rangeMaxPct: 15,
        horizonDays: 30,
        shockPct: -20,
        hedgeShiftPct: 20,
      },
      genUiApp: built.spec,
      genUiValues: { ltvPct: 60 },
    };
    const flowConfig = buildExecutionFlowFromGenUi({
      genUiNode: nodeForFlow,
      pool: MOCK_SOL_POOL,
      isVi: true,
    });
    expect(flowConfig.edges?.length).toBeGreaterThanOrEqual(4);
    const liveEdgesAt60 = resolveLiveExecutionEdges(
      flowConfig.edges,
      nodeForFlow,
      MOCK_SOL_POOL,
    );
    const borrowToSwapAt60 = liveEdgesAt60.find(
      (e) => e.from === "step_borrow" && e.to === "step_prep_lp",
    );
    const borrowToSwapAt40 = evalBase.executionEdges.find(
      (e) => e.from === "step_borrow" && e.to === "step_prep_lp",
    );
    expect(borrowToSwapAt60?.amountUsd).toBeGreaterThan(borrowToSwapAt40?.amountUsd ?? 0);
  });

  it("4. Conditional TP/SL topology (Buy → If +25% TP / If -15% SL): verifies conditional edges & mathAudit", () => {
    const tpSlIr = validateStrategyIR({
      mode: "token-audit",
      locale: "vi",
      capital: { amount: 2000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      shockRange: { minPct: -30, maxPct: 50 },
      wantsBacktest90d: false,
      leverageAllowed: false,
      legs: [
        { id: "entry", kind: "spot", asset: "SOL", takeProfitPct: 25, stopLossPct: 15, funding: { source: "wallet", weightPct: 100 } },
      ],
    }).ir!;
    const { spec } = compileStrategyIR(tpSlIr, MOCK_EVIDENCE);
    expect(spec.mathAudit?.verified).toBe(true);
    expect(spec.executionSteps?.map((s) => s.id)).toEqual([
      "step_entry",
      "step_entry_tp",
      "step_entry_sl",
    ]);
    expect(spec.executionEdges?.every((e) => e.kind === "conditional")).toBe(true);

    const evaluated = evaluateGenUiApp(spec, {}, MOCK_MARKET_CTX);
    const graph = buildExecutionFlowGraph(
      evaluated.executionSteps,
      evaluated.executionEdges,
      "vi",
    );
    expect(graph.topology).toBe("conditional");
    expect(graph.edges.filter((e) => e.kind === "conditional")).toHaveLength(2);
    expect(graph.edges.find((e) => e.to === "step_entry_tp")?.conditionLabel).toContain("+25%");
    expect(graph.edges.find((e) => e.to === "step_entry_sl")?.conditionLabel).toContain("-15%");

    // Dragging TP/SL sliders updates conditional edge pills live at 0ms
    const evaluatedAt40 = evaluateGenUiApp(
      spec,
      { takeProfitPct: 40, stopLossPct: 10 },
      MOCK_MARKET_CTX,
    );
    const graphAt40 = buildExecutionFlowGraph(
      evaluatedAt40.executionSteps,
      evaluatedAt40.executionEdges,
      "vi",
    );
    expect(graphAt40.edges.find((e) => e.to === "step_entry_tp")?.conditionLabel).toContain(
      "+40%",
    );
    expect(graphAt40.edges.find((e) => e.to === "step_entry_sl")?.conditionLabel).toContain(
      "-10%",
    );

    // Both TP & SL unlock only after entry executes
    expect(evaluateStepLockStatus(graph, "step_entry", new Set()).unlocked).toBe(true);
    expect(evaluateStepLockStatus(graph, "step_entry_tp", new Set())).toEqual({
      unlocked: false,
      blockingParentIds: ["step_entry"],
    });
    expect(
      evaluateStepLockStatus(graph, "step_entry_tp", new Set(["step_entry"])).unlocked,
    ).toBe(true);
    expect(
      evaluateStepLockStatus(graph, "step_entry_sl", new Set(["step_entry"])).unlocked,
    ).toBe(true);
  });

  it("5. Looping topology (Stake → Borrow → loop-back ×3 → Stake): zero deadlock & cycle-safe topological sort", () => {
    const loopIr = validateStrategyIR({
      mode: "strategy",
      locale: "vi",
      capital: { amount: 100, denomination: "token", symbol: "SOL" },
      horizonDays: 30,
      shockRange: { minPct: -35, maxPct: 50 },
      wantsBacktest90d: false,
      leverageAllowed: true,
      legs: [
        { id: "stake", kind: "stake", protocol: "jito", inputAsset: "SOL", outputAsset: "jitoSOL", apyPct: 7, funding: { source: "wallet", weightPct: 100 } },
        { id: "borrow", kind: "borrow", protocol: "kamino", collateralLegId: "stake", borrowAsset: "USDC", ltvPct: 40, borrowAprPct: 8, loopIterations: 3 },
      ],
    }).ir!;
    const built = compileStrategyIR(loopIr, MOCK_EVIDENCE);
    const evaluated = evaluateGenUiApp(built.spec, {}, MOCK_MARKET_CTX);
    const graph = buildExecutionFlowGraph(
      evaluated.executionSteps,
      evaluated.executionEdges,
      "vi",
    );

    expect(graph.topology).toBe("loop");
    const loopEdge = graph.edges.find((e) => e.kind === "loop-back");
    expect(loopEdge).toBeDefined();
    expect(loopEdge?.from).toBe("step_borrow");
    expect(loopEdge?.to).toBe("step_stake");
    expect(loopEdge?.loopIterations).toBe(3);

    // Zero deadlock: step_stake MUST be unlocked immediately despite incoming loop-back edge!
    expect(graph.executionOrder).toEqual(["step_stake", "step_borrow"]);
    expect(graph.dagParentsByStepId.step_stake).toEqual([]);
    expect(evaluateStepLockStatus(graph, "step_stake", new Set()).unlocked).toBe(true);
    expect(evaluateStepLockStatus(graph, "step_borrow", new Set())).toEqual({
      unlocked: false,
      blockingParentIds: ["step_stake"],
    });

    // Accidental cycle in non-loop-back handoff edges MUST also break safely without deadlock
    const cyclicEdges: EvaluatedExecutionEdge[] = [
      { id: "e1", from: "step_a", to: "step_b", kind: "handoff" },
      { id: "e2", from: "step_b", to: "step_c", kind: "handoff" },
      { id: "e3", from: "step_c", to: "step_a", kind: "handoff" },
    ];
    const cyclicGraph = buildExecutionFlowGraph(
      [
        makeStep({ id: "step_a", protocol: "jito", action: "stake", title: "A" }),
        makeStep({ id: "step_b", protocol: "kamino", action: "borrow", title: "B" }),
        makeStep({ id: "step_c", protocol: "jupiter", action: "swap", title: "C" }),
      ],
      cyclicEdges,
      "en",
    );
    const safeOrder = computeSafeExecutionOrder(cyclicGraph);
    expect(safeOrder.order).toEqual(["step_a", "step_b", "step_c"]);
    expect(safeOrder.brokenCycleEdges).toEqual(["e3"]);
    expect(evaluateStepLockStatus(cyclicGraph, "step_a", new Set()).unlocked).toBe(true);
  });

  it("6. Dragging a branch slider to 0% prunes inactive steps & edges cleanly with zero dangling edges", () => {
    const yIr = validateStrategyIR({
      mode: "strategy",
      locale: "vi",
      capital: { amount: 10000, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      shockRange: { minPct: -35, maxPct: 50 },
      wantsBacktest90d: false,
      leverageAllowed: false,
      legs: [
        { id: "stake_jito", kind: "stake", protocol: "jito", inputAsset: "SOL", outputAsset: "jitoSOL", apyPct: 7, funding: { source: "wallet", weightPct: 40 } },
        { id: "lp_orca", kind: "clmm-lp", dex: "orca", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 15, upperPct: 15, funding: { source: "wallet", weightPct: 40 } },
        { id: "res_usdc", kind: "reserve", asset: "USDC", funding: { source: "wallet", weightPct: 20 } },
      ],
    }).ir!;
    const built = compileStrategyIR(yIr, MOCK_EVIDENCE);

    const evalAll = evaluateGenUiApp(built.spec, {}, MOCK_MARKET_CTX);
    const graphAll = buildExecutionFlowGraph(
      evalAll.executionSteps,
      evalAll.executionEdges,
      "vi",
    );
    expect(graphAll.hasWalletRoot).toBe(true);
    const initialWalletSplits = graphAll.edges.filter((e) => e.from === WALLET_ROOT_NODE_ID);
    expect(initialWalletSplits.length).toBeGreaterThanOrEqual(3);

    // Find the stake weight slider and drag it to 0%
    const stakeSlider = built.spec.inputs.find((inp) => inp.key === "w_stake_jito");
    expect(stakeSlider).toBeDefined();

    const evalPruned = evaluateGenUiApp(
      built.spec,
      { [stakeSlider!.key]: 0 },
      MOCK_MARKET_CTX,
    );
    const graphPruned = buildExecutionFlowGraph(
      evalPruned.executionSteps,
      evalPruned.executionEdges,
      "vi",
    );

    const activeNodeIds = new Set(graphPruned.nodes.map((n) => n.id));
    expect(activeNodeIds.has("step_stake_jito")).toBe(false);
    // Zero dangling edges
    for (const edge of graphPruned.edges) {
      expect(activeNodeIds.has(edge.from)).toBe(true);
      expect(activeNodeIds.has(edge.to)).toBe(true);
    }
    const remainingSplits = graphPruned.edges.filter((e) => e.from === WALLET_ROOT_NODE_ID);
    expect(remainingSplits.length).toBe(initialWalletSplits.length - 1);
  });

  it("7. Normalization & VI ↔ EN localization protect all new DAG/loop schema fields", () => {
    const rawSpec: GenUiAppSpec = {
      version: "1.0",
      badge: "Test DAG",
      subtitle: "Loop & conditional roundtrip",
      inputs: [
        {
          key: "capitalUsd",
          label: "Vốn ($)",
          kind: "slider",
          min: 100,
          max: 10000,
          step: 100,
          defaultValue: 2000,
          unit: "$",
        },
      ],
      widgets: [
        {
          type: "kpi-grid",
          items: [{ label: "Vốn", formula: "capitalUsd", format: "usd" }],
        },
      ],
      executionSteps: [
        {
          id: "s1",
          protocol: "jito",
          action: "stake",
          title: "Stake SOL",
          inputSymbol: "SOL",
          outputSymbol: "jitoSOL",
          amountFormula: "capitalUsd",
          branchGroup: "core",
          loopIterations: 3,
        },
        {
          id: "s2",
          protocol: "kamino",
          action: "borrow",
          title: "Vay USDC",
          inputSymbol: "jitoSOL",
          outputSymbol: "USDC",
          amountFormula: "capitalUsd * 0.4",
          dependsOnStepIds: ["s1"],
          loopIterations: 3,
        },
      ],
      executionEdges: [
        {
          id: "e_handoff",
          from: "s1",
          to: "s2",
          kind: "handoff",
          label: "jitoSOL",
          amountFormula: "capitalUsd",
        },
        {
          id: "e_loop",
          from: "s2",
          to: "s1",
          kind: "loop-back",
          label: "Lặp ×3",
          conditionLabel: "Nếu SOL -15%",
        },
      ],
    };

    const normalized = parseAndNormalizeGenUiAppSpec(rawSpec);
    expect(normalized).not.toBeNull();
    expect(normalized?.executionSteps?.[1].dependsOnStepIds).toEqual(["s1"]);
    expect(normalized?.executionSteps?.[1].dependsOnStepId).toBe("s1");
    expect(normalized?.executionSteps?.[0].branchGroup).toBe("core");
    expect(normalized?.executionSteps?.[0].loopIterations).toBe(3);
    expect(normalized?.executionEdges).toHaveLength(2);

    const localizedEn = localizeGenUiSpecForLocale(normalized!, "en");
    const loopEn = localizedEn.executionEdges?.find((e) => e.id === "e_loop");
    expect(loopEn?.label).toBe("Loop ×3");
    expect(loopEn?.conditionLabel).toBe("If SOL -15%");

    const localizedBackVi = localizeGenUiSpecForLocale(localizedEn, "vi");
    const loopVi = localizedBackVi.executionEdges?.find((e) => e.id === "e_loop");
    expect(loopVi?.label).toBe("Lặp ×3");
    expect(loopVi?.conditionLabel).toBe("Nếu SOL -15%");
  });
});
