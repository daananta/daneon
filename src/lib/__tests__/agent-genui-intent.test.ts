import { describe, expect, it } from "vitest";
import {
  GenUiAppSpecSchema,
  buildGenUiMarketContext,
  evaluateGenUiApp,
} from "@/lib/genui-engine";
import {
  extractCompareSymbolsFromPrompt,
  extractParamOverrides,
  extractTargetTokenSymbol,
  inferFollowUpNodeKind,
  isRwaTokenSymbol,
  isVietnamesePrompt,
  resolveNodeCompareConfig,
  resolveNodeWhaleConfig,
} from "@/lib/genui/heuristics";
import {
  isGenUiModificationPrompt,
  isQuickVerdictPrompt,
  shouldRouteToGenUiUpdate,
} from "@/lib/genui/intent";
import { extractJsonObject } from "@/lib/genui/llm-planner";
import { materializeActionPlan } from "@/lib/genui/materialize";
import {
  buildQuickVerdictGenUiSpec,
  buildWalletPortfolioStressSpec,
  detectBespokeGenUiFallback,
  detectCustomCalcFromPrompt,
  mergeCompatibleGenUiValues,
  validatePlanGenUiApps,
} from "@/lib/genui/presets";
import type { GatheredEvidence, LlmActionPlan } from "@/lib/genui/types";
import { verifyGenUiSpecMath } from "@/lib/harness/math-verifier";
import type { SolanaPool } from "@/lib/types";
import { DEFAULT_NODE_PARAMS } from "@/whiteboard/layout";
import type { WhiteboardGraphState } from "@/whiteboard/types";

const MOCK_SOL_POOL: SolanaPool = {
  address: "pool_sol_usdc_test",
  name: "SOL / USDC",
  baseSymbol: "SOL",
  quoteSymbol: "USDC",
  baseMint: "So11111111111111111111111111111111111111112",
  quoteMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  dexId: "raydium-clmm",
  dexName: "Raydium CLMM",
  priceUsd: 168.5,
  priceChange24h: 3.1,
  volume24hUsd: 45_000_000,
  reserveUsd: 24_000_000,
  fdvUsd: 86_000_000_000,
  buys24h: 10_200,
  sells24h: 9_100,
  poolCreatedAt: "2024-01-01T00:00:00Z",
  feeTierBps: 25,
  estimatedBaseApr: 54.2,
  healthScore: 92,
  healthLabel: "Strong",
  isSolPaired: true,
  geckoTerminalUrl: "https://www.geckoterminal.com/solana/pools/pool_sol_usdc_test",
  jupiterSwapUrl: "https://jup.ag/swap/USDC-SOL",
};

const EMPTY_EVIDENCE: GatheredEvidence = {
  pools: [MOCK_SOL_POOL],
  primaryPool: MOCK_SOL_POOL,
  risk: null,
  jupiter: null,
  volatility: null,
};

describe("agent-genui VI/EN intent classification & parameter extraction", () => {
  it("classifies compare tokens, whale catalyst, borrow/leverage, RWA basket, and LP follow-up prompts", () => {
    expect(isVietnamesePrompt("So sánh volume 3 con memecoin hệ AI")).toBe(true);
    expect(isVietnamesePrompt("Compare SOL vs cbBTC vs WETH")).toBe(false);

    // Multi-compare (VI & EN)
    expect(
      inferFollowUpNodeKind("so sánh volume và holders của 3 con memecoin hot nhất hệ ai")
    ).toBe("multi-compare");
    expect(inferFollowUpNodeKind("compare chart and rsi of top 3 ai meme coins")).toBe(
      "multi-compare"
    );

    // Whale catalyst (VI & EN)
    expect(inferFollowUpNodeKind("xem ví cá voi gom mạnh lúc nến tăng đột biến")).toBe(
      "whale-catalyst"
    );
    expect(inferFollowUpNodeKind("show whale accumulator flow during candle spike")).toBe(
      "whale-catalyst"
    );

    // Borrow / leverage / DCA -> genui-app
    expect(
      inferFollowUpNodeKind("vay thêm $3,000 usdc trên kamino tính giá thanh lý và dòng tiền vnd")
    ).toBe("genui-app");
    expect(
      inferFollowUpNodeKind("build a 4-tranche dca dip ladder with take-profit moonbag")
    ).toBe("genui-app");

    // RWA gold / treasury basket
    expect(inferFollowUpNodeKind("phối rổ phòng thủ nvdax + 30% vàng paxg + 20% usdc")).toBe(
      "rwa-basket"
    );
    expect(inferFollowUpNodeKind("backtest an rwa gold basket portfolio")).toBe("rwa-basket");

    // Stress hedge & Jupiter routing & CLMM default
    expect(inferFollowUpNodeKind("nếu sol sập 25% thì lỗ bao nhiêu và phòng vệ thế nào?")).toBe(
      "stress-hedge"
    );
    expect(inferFollowUpNodeKind("kiểm tra trượt giá và đường đi jupiter cho lệnh $20k")).toBe(
      "jupiter-routing"
    );
    expect(inferFollowUpNodeKind("deploy $10,000 into a 30d sol clmm range")).toBe(
      "clmm-monte-carlo"
    );
  });

  it("extracts token symbols, RWA classification, compare configs, whale configs, and numeric overrides", () => {
    expect(extractTargetTokenSymbol("Phân tích token NVDAx với vốn $20,000")).toBe("NVDAx");
    expect(extractTargetTokenSymbol("Inspect $JUP pool safety")).toBe("JUP");
    expect(extractTargetTokenSymbol("Compare general market mood")).toBeNull();

    expect(isRwaTokenSymbol("NVDAx")).toBe(true);
    expect(isRwaTokenSymbol("PAXG")).toBe(true);
    expect(isRwaTokenSymbol("SOL")).toBe(false);
    expect(isRwaTokenSymbol("CUSTOM", ["Tokenized Gold"])).toBe(true);

    expect(extractCompareSymbolsFromPrompt("So sánh $SOL, cbBTC và WETH vs JUP")).toEqual([
      "SOL",
      "CBBTC",
      "WETH",
      "JUP",
    ]);

    expect(
      resolveNodeCompareConfig(
        { kind: "multi-compare", title: "AI Memes" },
        "So sánh 3 con memecoin hệ AI hot nhất"
      )
    ).toEqual({ preset: "ai-meme", title: "AI Memes" });

    expect(
      resolveNodeCompareConfig(
        { kind: "multi-compare", title: "Major Compare" },
        "Compare SOL vs cbBTC vs WETH"
      )
    ).toEqual({ symbols: ["SOL", "CBBTC", "WETH"], title: "Major Compare" });

    expect(
      resolveNodeWhaleConfig(
        { kind: "whale-catalyst", title: "SOL Whales" },
        EMPTY_EVIDENCE,
        MOCK_SOL_POOL.address
      )
    ).toEqual({
      symbol: "SOL",
      poolAddress: MOCK_SOL_POOL.address,
      mint: MOCK_SOL_POOL.baseMint,
    });

    const overrides = extractParamOverrides(
      "Vốn $15k, khung -12% đến +24%, SOL sập 30%, phòng vệ 35%, vàng 25%, usdc 15% trong 60 ngày"
    );
    expect(overrides).toEqual({
      capitalUsd: 15_000,
      rangeMinPct: -12,
      rangeMaxPct: 24,
      shockPct: -30,
      hedgeShiftPct: 35,
      goldWeightPct: 25,
      usdcWeightPct: 15,
      horizonDays: 60,
    });
  });
});

describe("deterministic GenUI builders, schema validation & formula evaluation", () => {
  const marketCtx = buildGenUiMarketContext(MOCK_SOL_POOL);

  it("synthesizes valid, zero-error GenUI specs for borrow/leverage, DCA ladder, and wallet stress prompts", () => {
    const prompts = [
      "Tôi giữ 80 SOL, vay thêm $4,000 USDC trên Kamino lãi 12%/năm, tính giá thanh lý và dòng tiền VND",
      "Split $12,000 into a 5-tranche DCA dip ladder with take-profit exits",
      "Mô phỏng danh mục ví Solana tổng giá trị $40,000 với kịch bản SOL sập 25%",
    ];

    for (const prompt of prompts) {
      const match = detectBespokeGenUiFallback(prompt, MOCK_SOL_POOL);
      expect(match, `expected fallback GenUI match for "${prompt}"`).not.toBeNull();
      expect(GenUiAppSpecSchema.safeParse(match!.spec).success).toBe(true);

      const evaluated = evaluateGenUiApp(match!.spec, undefined, marketCtx);
      expect(evaluated.formulaErrors).toEqual([]);
      expect(evaluated.summaryKpis.length).toBeGreaterThan(0);
    }

    const walletSpec = buildWalletPortfolioStressSpec(MOCK_SOL_POOL, 50_000);
    expect(GenUiAppSpecSchema.safeParse(walletSpec).success).toBe(true);
    expect(evaluateGenUiApp(walletSpec, { solShockPct: -35 }, marketCtx).formulaErrors).toEqual([]);
  });

  it("detects legacy custom-calc modes for goal-seek, bag-recovery, and RWA spread prompts", () => {
    expect(
      detectCustomCalcFromPrompt("Cần tối thiểu bao nhiêu vốn để kiếm $500/tháng rủi ro văng khung dưới 15%?", MOCK_SOL_POOL)?.mode
    ).toBe("goal-seek-lp");
    expect(
      detectCustomCalcFromPrompt("Mình đang đu đỉnh giá $220 với $8,000, làm sao gỡ lỗ về bờ?", MOCK_SOL_POOL)?.mode
    ).toBe("bag-recovery");
    expect(
      detectCustomCalcFromPrompt("Tính chênh lệch Nasdaq đóng cửa ở $130 để arbitrage cuối tuần", MOCK_SOL_POOL)?.mode
    ).toBe("rwa-weekend-arb");
    expect(detectCustomCalcFromPrompt("What is Solana?", MOCK_SOL_POOL)).toBeNull();
  });

  it("validates plans, catches broken GenUI formulas, and preserves compatible values on update_genui", () => {
    const validMatch = detectBespokeGenUiFallback("Kamino borrow $5,000 leverage cashflow", MOCK_SOL_POOL)!;

    const brokenPlan: LlmActionPlan = {
      action: "tail_chain",
      reply: "Broken formula test",
      newNodes: [
        {
          kind: "genui-app",
          title: "Broken App",
          genUiApp: {
            ...validMatch.spec,
            computed: [{ key: "bad", formula: "unknownVar + 1" }],
          },
        },
      ],
    };
    const badCheck = validatePlanGenUiApps(brokenPlan, EMPTY_EVIDENCE, MOCK_SOL_POOL);
    expect(badCheck.hasGenUiNodes).toBe(true);
    expect(badCheck.errors.length).toBeGreaterThan(0);

    // Materialize an in-place update_genui preserving a customized slider while adopting a new default
    const existingGraph: WhiteboardGraphState = {
      nodes: [
        {
          id: "node_pool_root",
          kind: "pool-root",
          title: "SOL / USDC",
          poolAddress: MOCK_SOL_POOL.address,
          params: { ...DEFAULT_NODE_PARAMS },
          position: { x: 0, y: 0 },
        },
        {
          id: "node_genui_1",
          kind: "genui-app",
          title: "Kamino Borrow",
          poolAddress: MOCK_SOL_POOL.address,
          params: { ...DEFAULT_NODE_PARAMS },
          genUiApp: validMatch.spec,
          genUiValues: { equityUsd: 12_000, leverage: 2 },
          position: { x: 460, y: 0 },
        },
      ],
      edges: [{ id: "edge_1", source: "node_pool_root", target: "node_genui_1" }],
    };

    const upgradedSpec = {
      ...validMatch.spec,
      inputs: [
        ...validMatch.spec.inputs.map((inp) =>
          inp.key === "leverage" ? { ...inp, defaultValue: 3 } : inp
        ),
        {
          key: "slippagePct",
          label: "Slippage",
          kind: "slider" as const,
          min: 0,
          max: 5,
          step: 0.1,
          defaultValue: 1.2,
          unit: "%",
        },
      ],
    };

    const merged = mergeCompatibleGenUiValues(
      upgradedSpec,
      { equityUsd: 12_000, leverage: 2 },
      validMatch.spec
    );
    expect(merged.equityUsd).toBe(12_000); // User-tweaked slider preserved
    expect(merged.leverage).toBe(3); // Untouched slider adopted AI's updated default
    expect(merged.slippagePct).toBe(1.2); // Newly added slider defaulted

    const res = materializeActionPlan({
      plan: {
        action: "update_genui",
        targetNodeId: "node_genui_1",
        reply: "Upgraded micro-app in place",
        newNodes: [{ kind: "genui-app", title: "Kamino Borrow v2", genUiApp: upgradedSpec }],
      },
      currentGraph: existingGraph,
      activePoolAddress: MOCK_SOL_POOL.address,
      evidence: EMPTY_EVIDENCE,
      prompt: "Thêm thanh trượt phí trượt giá 1.2%",
      overrides: {},
      plannerSource: "llm",
      toolTrace: [],
    });

    expect(res.action).toBe("update_genui");
    expect(res.newlyAddedNodeIds).toEqual(["node_genui_1"]);
    expect(res.nextGraph.nodes).toHaveLength(2);
    const updatedNode = res.nextGraph.nodes.find((n) => n.id === "node_genui_1")!;
    expect(updatedNode.title).toBe("Kamino Borrow v2");
    expect(updatedNode.genUiValues?.equityUsd).toBe(12_000);
    expect(updatedNode.genUiValues?.slippagePct).toBe(1.2);
  });

  it("routes Micro-App modification prompts like 'Thêm thanh trượt phí trượt giá 0.5%' to update_genui (NOT jupiter-routing)", () => {
    const prompt = "Thêm thanh trượt phí trượt giá 0.5%";
    expect(isGenUiModificationPrompt(prompt)).toBe(true);
    expect(isGenUiModificationPrompt("Add a 0.5% slippage slider and update formula")).toBe(true);
    expect(isGenUiModificationPrompt("Kiểm tra trượt giá và đường đi Jupiter cho lệnh $20k")).toBe(
      false,
    );

    expect(inferFollowUpNodeKind(prompt.toLowerCase(), true)).toBe("genui-app");
    expect(inferFollowUpNodeKind("kiểm tra trượt giá và đường đi jupiter cho lệnh $20k", true)).toBe(
      "jupiter-routing",
    );

    const validSpec = detectBespokeGenUiFallback("Kamino borrow $5,000 leverage cashflow", MOCK_SOL_POOL)!.spec;
    const graphWithGenUi: WhiteboardGraphState = {
      nodes: [
        {
          id: "node_pool_root",
          kind: "pool-root",
          title: "SOL / USDC",
          poolAddress: MOCK_SOL_POOL.address,
          params: { ...DEFAULT_NODE_PARAMS },
          position: { x: 0, y: 0 },
        },
        {
          id: "node_genui_1",
          kind: "genui-app",
          title: "Spot + LP Simulator",
          poolAddress: MOCK_SOL_POOL.address,
          params: { ...DEFAULT_NODE_PARAMS },
          genUiApp: validSpec,
          position: { x: 460, y: 0 },
        },
      ],
      edges: [{ id: "edge_1", source: "node_pool_root", target: "node_genui_1" }],
    };
    const graphWithoutGenUi: WhiteboardGraphState = {
      nodes: [graphWithGenUi.nodes[0]],
      edges: [],
    };

    expect(shouldRouteToGenUiUpdate(prompt, graphWithGenUi)).toBe(true);
    expect(shouldRouteToGenUiUpdate(prompt, graphWithoutGenUi)).toBe(false);

    // Even if a planner mistakenly proposes jupiter-routing on a Micro-App edit prompt,
    // materializeActionPlan guards against spawning jupiter-routing and routes to update_genui.
    const guarded = materializeActionPlan({
      plan: {
        action: "tail_chain",
        reply: "Checked slippage",
        newNodes: [{ kind: "jupiter-routing", title: "Jupiter Swap Routing" }],
      },
      currentGraph: graphWithGenUi,
      activePoolAddress: MOCK_SOL_POOL.address,
      evidence: EMPTY_EVIDENCE,
      prompt,
      overrides: {},
      plannerSource: "llm",
      toolTrace: [],
    });

    expect(guarded.action).toBe("update_genui");
    expect(guarded.nextGraph.nodes.some((n) => n.kind === "jupiter-routing")).toBe(false);
    expect(guarded.newlyAddedNodeIds).toEqual(["node_genui_1"]);
  });

  it("detects short Pre-Trade Verdict prompts and builds a 5/5 AST-verified 3-slider Verdict Micro-App", () => {
    expect(isQuickVerdictPrompt("Vào $2k con này an toàn không?")).toBe(true);
    expect(isQuickVerdictPrompt("Is $2k safe?")).toBe(true);
    expect(isQuickVerdictPrompt("Is $2k into this safe?")).toBe(true);
    expect(isQuickVerdictPrompt("Có nên mua $5,000 SOL không?")).toBe(true);
    expect(isQuickVerdictPrompt("Check risk verdict and max loss")).toBe(true);

    // Must not hijack Micro-App edit prompts or standard single-focus tools
    expect(isQuickVerdictPrompt("Thêm thanh trượt phí trượt giá 0.5%")).toBe(false);
    expect(isQuickVerdictPrompt("Kiểm tra trượt giá và đường đi Jupiter cho lệnh $20k")).toBe(false);
    expect(isQuickVerdictPrompt("Nếu SOL sập 25% thì lỗ bao nhiêu và phòng vệ thế nào?")).toBe(false);

    expect(inferFollowUpNodeKind("vào $2k con này an toàn không?")).toBe("genui-app");

    const spec = buildQuickVerdictGenUiSpec({
      pool: MOCK_SOL_POOL,
      evidence: EMPTY_EVIDENCE,
      capitalUsd: 2_000,
      isVi: true,
    });

    expect(spec.inputs).toHaveLength(3);
    expect(spec.inputs[0].defaultValue).toBe(2_000);
    expect(spec.inputs[1].defaultValue).toBe(15);
    expect(spec.inputs[2].defaultValue).toBe(25);

    const audit = verifyGenUiSpecMath(spec, MOCK_SOL_POOL);
    expect(audit.verified, `Quick Verdict issues: ${audit.issues.join("; ")}`).toBe(true);
    expect(audit.checksPassed).toBe(5);
    expect(audit.checksTotal).toBe(5);

    const evaluated = evaluateGenUiApp(spec, undefined, marketCtx);
    expect(evaluated.formulaErrors).toEqual([]);
    // At $2,000 with 0.25% pool fee ($5 slippage) and 15% SL: -(5 + 1995 * 0.15) = -$304.25
    expect(evaluated.computed.slippageCostUsd).toBeCloseTo(5, 2);
    expect(evaluated.computed.maxLossUsd).toBeCloseTo(-304.25, 2);
    expect(evaluated.computed.targetProfitUsd).toBeCloseTo(493.75, 2);
    expect(evaluated.computed.rrRatio).toBeCloseTo(493.75 / 304.25, 3);

    const kpiWidget = evaluated.widgets.find((w) => w.type === "kpi-grid");
    expect(kpiWidget?.type).toBe("kpi-grid");
    if (kpiWidget?.type === "kpi-grid") {
      expect(kpiWidget.items).toHaveLength(4);
      expect(kpiWidget.items[0].formatted).toBe("-$304.25");
      expect(kpiWidget.items[1].formatted).toBe("+$493.75");
    }

    const shockTable = evaluated.widgets.find((w) => w.type === "scenario-table");
    expect(shockTable?.type).toBe("scenario-table");
    if (shockTable?.type === "scenario-table") {
      expect(shockTable.rows).toHaveLength(6);
      expect(shockTable.rows.map((r) => r.rowValue)).toEqual([-30, -15, -5, 0, 15, 30]);
    }

    // Materialized chat reply auto-appends all 4 exact AST-evaluated KPIs (zero prose contradiction)
    const materialized = materializeActionPlan({
      plan: {
        action: "replace",
        reply: "Đã kiểm tra rủi ro on-chain và thanh khoản cho SOL.",
        newNodes: [
          { kind: "pool-root", title: "SOL / USDC" },
          { kind: "genui-app", title: "Phán quyết nhanh SOL", genUiApp: spec },
        ],
      },
      currentGraph: { nodes: [], edges: [] },
      activePoolAddress: MOCK_SOL_POOL.address,
      evidence: EMPTY_EVIDENCE,
      prompt: "Vào $2k con này an toàn không?",
      overrides: { capitalUsd: 2_000 },
      plannerSource: "llm",
      toolTrace: [],
    });
    expect(materialized.reply).toContain("Lỗ tối đa tại SL: -$304.25");
    expect(materialized.reply).toContain("Lãi ròng tại TP: +$493.75");
    expect(materialized.reply).toContain("Tỷ lệ R:R:");
    expect(materialized.verdictChecklist).not.toBeNull();
  });

  it("extracts JSON cleanly from fenced, prose-wrapped, and invalid LLM responses", () => {
    expect(extractJsonObject('```json\n{"action":"tail_chain","reply":"ok"}\n```')).toEqual({
      action: "tail_chain",
      reply: "ok",
    });
    expect(extractJsonObject('Here is the plan: {"action":"branch","reply":"done"} thanks')).toEqual({
      action: "branch",
      reply: "done",
    });
    expect(extractJsonObject("not json at all")).toBeNull();
    expect(extractJsonObject("   ")).toBeNull();
  });
});
