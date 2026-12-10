import { describe, expect, it, vi } from "vitest";
import {
  GenUiAppSpecSchema,
  buildGenUiMarketContext,
  buildLeverageLpCashflowFallbackSpec,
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
  runDataFirstLocalFallback,
} from "@/lib/genui/heuristics";
import {
  classifyOutOfScopeOrInvalidPrompt,
  isGenUiModificationPrompt,
  isQuickVerdictPrompt,
  isUnleveragedLpVsHodlPrompt,
  resolveResponseLocale,
  shouldRouteToGenUiUpdate,
} from "@/lib/genui/intent";
import { runAgentGenUi } from "@/lib/agent-genui";
import { localizeGenUiSpecForLocale } from "@/lib/genui/localize-spec";
import {
  PLANNER_SYSTEM_PROMPT,
  callDeepSeekCompletion,
  extractJsonObject,
  runLlmReActPlanner,
  sanitizeUserFacingReply,
} from "@/lib/genui/llm-planner";
import { materializeActionPlan } from "@/lib/genui/materialize";
import {
  attachHistoricalBacktestIfAvailable,
  buildClmmLpVsHodlSpec,
  buildMultiPoolLossBudgetSpec,
  buildQuickVerdictGenUiSpec,
  buildWalletPortfolioStressSpec,
  detectBespokeGenUiFallback,
  detectCustomCalcFromPrompt,
  mergeCompatibleGenUiValues,
  resolveNodeGenUiApp,
  validatePlanGenUiApps,
} from "@/lib/genui/presets";
import { extractStructuredIntentWithLlm } from "@/lib/genui/structured-intent";
import {
  AgentToolRunner,
  computeVolatilityFromCandles,
  poolMetadataCache,
} from "@/lib/genui/tools";
import type { GatheredEvidence, LlmActionPlan } from "@/lib/genui/types";
import { verifyGenUiSpecMath } from "@/lib/harness/math-verifier";
import { buildWalletGenUiPrompt } from "@/lib/solana-wallet-client";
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
    expect(spec.inputs[1].defaultValue).toBe(20);
    expect(spec.inputs[2].defaultValue).toBe(25);

    const audit = verifyGenUiSpecMath(spec, MOCK_SOL_POOL);
    expect(audit.verified, `Quick Verdict issues: ${audit.issues.join("; ")}`).toBe(true);
    expect(audit.checksPassed).toBe(5);
    expect(audit.checksTotal).toBe(5);

    const evaluated = evaluateGenUiApp(spec, undefined, marketCtx);
    expect(evaluated.formulaErrors).toEqual([]);
    // Offline fallback uses constant-product single-pool impact (0.25% fee + AMM depth impact on TVL):
    // $2,000 * ~0.2698% ≈ $5.40; maxLoss = -(slippage + (2000 - slippage) * 0.20)
    const slip = evaluated.computed.slippageCostUsd;
    expect(slip).toBeGreaterThanOrEqual(5);
    expect(slip).toBeLessThan(6);
    expect(evaluated.computed.maxLossUsd).toBeCloseTo(-(slip + (2_000 - slip) * 0.2), 2);
    expect(evaluated.computed.targetProfitUsd).toBeCloseTo((2_000 - slip) * 0.25 - slip, 2);
    expect(evaluated.computed.rrRatio).toBeCloseTo(
      evaluated.computed.targetProfitUsd / Math.abs(evaluated.computed.maxLossUsd),
      3,
    );

    const kpiWidget = evaluated.widgets.find((w) => w.type === "kpi-grid");
    expect(kpiWidget?.type === "kpi-grid").toBe(true);
    if (kpiWidget?.type === "kpi-grid") {
      expect(kpiWidget.items).toHaveLength(4);
      expect(kpiWidget.items[0].value).toBeCloseTo(evaluated.computed.maxLossUsd, 2);
      expect(kpiWidget.items[1].value).toBeCloseTo(evaluated.computed.targetProfitUsd, 2);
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
    // Clean human reply (no robotic "KPI mặc định đã kiểm chứng" boilerplate appended)
    expect(materialized.reply).toBe("Đã kiểm tra rủi ro on-chain và thanh khoản cho SOL.");
    expect(materialized.reply).not.toMatch(/KPI mặc định đã kiểm chứng|Verified default KPIs/i);
    const matNode = materialized.nextGraph.nodes.find((n) => n.kind === "genui-app");
    const matEval = evaluateGenUiApp(matNode!.genUiApp!, undefined, buildGenUiMarketContext(MOCK_SOL_POOL));
    expect(matEval.computed.maxLossUsd).toBeLessThan(0);
    expect(matEval.computed.targetProfitUsd).toBeGreaterThan(0);
    expect(matEval.computed.rrRatio).toBeGreaterThan(1);
    expect(materialized.verdictChecklist).not.toBeNull();
  });

  it("builds a 5/5 verified bilingual CLMM LP vs HODL spec with exact V3 IL, realistic APR (even at 450% pool APR), and bilingual wallet prompts", () => {
    const lpPromptVi =
      "Mô phỏng cung cấp thanh khoản LP $5,000 vào pool SOL/USDC khoảng ±15% trong 30 ngày, tính rõ Impermanent Loss, phí LP và so sánh với HODL";
    expect(isUnleveragedLpVsHodlPrompt(lpPromptVi)).toBe(true);
    expect(
      isUnleveragedLpVsHodlPrompt("Vay $3,000 trên Kamino để rải LP SOL/USDC tính LTV"),
    ).toBe(false);

    const overrides = extractParamOverrides(lpPromptVi);
    expect(overrides.capitalUsd).toBe(5_000);
    expect(overrides.rangeMinPct).toBe(-15);
    expect(overrides.rangeMaxPct).toBe(15);
    expect(overrides.horizonDays).toBe(30);

    // Volatile 450% baseApr pool (Orca CLMM case that previously double-counted to 1,125% APR!)
    const volatilePool: SolanaPool = { ...MOCK_SOL_POOL, estimatedBaseApr: 450 };
    const volatileCtx = buildGenUiMarketContext(volatilePool);

    const specVi = buildClmmLpVsHodlSpec({
      pool: volatilePool,
      capitalUsd: 5_000,
      rangePct: 15,
      horizonDays: 30,
      isVi: true,
    });

    // 100% VI labels, zero leverage/borrow inputs
    expect(specVi.inputs.map((i) => i.key)).toEqual([
      "capitalUsd",
      "rangePct",
      "horizonDays",
      "baseAprPct",
      "shockPct",
    ]);
    expect(specVi.inputs[0].label).toContain("Vốn");
    expect(specVi.inputs[1].label).toContain("Biên");
    expect(specVi.inputs[2].label).toContain("ngày");
    expect(specVi.inputs[3].max).toBeGreaterThanOrEqual(specVi.inputs[3].defaultValue * 1.5);
    expect(specVi.notes).toBeUndefined();

    // Passes 5/5 AST verifier
    const audit = verifyGenUiSpecMath(specVi, volatilePool);
    expect(audit.verified, `CLMM LP issues: ${audit.issues.join("; ")}`).toBe(true);
    expect(audit.checksPassed).toBe(5);
    expect(audit.checksTotal).toBe(5);

    // Exact V3 IL = 0 at shockPct = 0, realistic smooth-saturated APR (< 260%) & 30d LP fees (< $1,500 on $5,000 even at 450% baseApr)
    const evalAt0 = evaluateGenUiApp(specVi, { shockPct: 0 }, volatileCtx);
    expect(evalAt0.formulaErrors).toEqual([]);
    expect(evalAt0.computed.ilUsd).toBe(0);
    expect(evalAt0.computed.effAprPct).toBeLessThan(260);
    expect(evalAt0.computed.lpFeesUsd).toBeGreaterThan(0);
    expect(evalAt0.computed.lpFeesUsd).toBeLessThan(1_500);

    // Widening range strictly reduces effective APR & fees (never flat-clamped!)
    const evalAt30 = evaluateGenUiApp(specVi, { rangePct: 30, shockPct: 0 }, volatileCtx);
    const evalAt50 = evaluateGenUiApp(specVi, { rangePct: 50, shockPct: 0 }, volatileCtx);
    expect(evalAt0.computed.effAprPct).toBeGreaterThan(evalAt30.computed.effAprPct);
    expect(evalAt30.computed.effAprPct).toBeGreaterThan(evalAt50.computed.effAprPct);
    expect(evalAt0.computed.lpFeesUsd).toBeGreaterThan(evalAt30.computed.lpFeesUsd);
    expect(evalAt30.computed.lpFeesUsd).toBeGreaterThan(evalAt50.computed.lpFeesUsd);

    // Exact V3 IL < 0 at both +15% and -15% shocks
    const evalPlus15 = evaluateGenUiApp(specVi, { shockPct: 15 }, volatileCtx);
    const evalMinus15 = evaluateGenUiApp(specVi, { shockPct: -15 }, volatileCtx);
    expect(evalPlus15.computed.ilUsd).toBeLessThan(0);
    expect(evalMinus15.computed.ilUsd).toBeLessThan(0);

    // Fallback routes unleveraged LP prompt to CLMM LP vs HODL (NEVER Leveraged Borrow preset)
    const fallbackMatch = detectBespokeGenUiFallback(lpPromptVi, volatilePool);
    expect(fallbackMatch).not.toBeNull();
    expect(fallbackMatch!.spec.inputs.some((i) => /leverage|borrow/i.test(i.key))).toBe(false);

    // Even if LLM fails verification on LP prompt, resolveNodeGenUiApp falls back to CLMM LP vs HODL
    const resolved = resolveNodeGenUiApp(
      { kind: "genui-app", title: "Broken", genUiApp: { invalid: true } },
      lpPromptVi,
      volatilePool,
    )!;
    expect(resolved.inputs.some((i) => /leverage|borrow/i.test(i.key))).toBe(false);
    expect(resolved.inputs[0].label).toContain("Vốn");

    // Hard Truth Guard: even if LLM produces a syntactically valid LP spec with positive +4.5% IL (100% SOL HODL bug),
    // resolveNodeGenUiApp catches the IL invariant failure and overrides with exact closed-form Vietnamese V3 buildClmmLpVsHodlSpec!
    const brokenPositiveIlLlmSpec = {
      version: "1.0",
      badge: "LP SOL/USDC ±15% vs HODL",
      subtitle: "Buggy positive IL",
      inputs: [
        { key: "capitalUsd", label: "Vốn LP", kind: "slider", min: 500, max: 50_000, step: 500, defaultValue: 5_000, unit: "$" },
        { key: "rangePct", label: "Biên độ", kind: "slider", min: 5, max: 50, step: 5, defaultValue: 15, unit: "%" },
      ],
      computed: [
        { key: "simPrice", formula: "spotPrice" },
        { key: "pa", formula: "spotPrice * max(1 - rangePct / 100, 0.05)" },
        { key: "pb", formula: "spotPrice * (1 + rangePct / 100)" },
        { key: "hodlValueUsd", formula: "capitalUsd * safeDiv(simPrice, spotPrice)" },
        {
          key: "lpPosUsd",
          formula:
            "if(simPrice <= pa, capitalUsd * safeDiv(simPrice, spotPrice), capitalUsd * sqrt(safeDiv(simPrice, spotPrice)))",
        },
        { key: "ilUsd", formula: "lpPosUsd - hodlValueUsd" },
        { key: "ilPct", formula: "pct(ilUsd, max(hodlValueUsd, 1))" },
      ],
      widgets: [
        {
          type: "kpi-grid",
          items: [
            { label: "LP Value", formula: "lpPosUsd", format: "usd" },
            { label: "Impermanent Loss", formula: "ilPct", format: "pct_signed" },
          ],
        },
        {
          type: "scenario-table",
          title: "Shock Matrix",
          rowVar: "simPrice",
          rowValues: [118, 143, 160, 168.5, 193.8, 219],
          rowLabel: "Giá SOL",
          rowLabelFormat: "price",
          columns: [
            { label: "Impermanent Loss", formula: "ilPct", format: "pct_signed" },
            { label: "LP", formula: "lpPosUsd", format: "usd" },
          ],
        },
      ],
    };

    const overridden = resolveNodeGenUiApp(
      { kind: "genui-app", title: "LP SOL/USDC ±15% vs HODL", genUiApp: brokenPositiveIlLlmSpec },
      lpPromptVi,
      volatilePool,
    )!;
    expect(overridden.mathAudit?.verified).toBe(true);
    expect(overridden.mathAudit?.repaired).toBe(true);
    expect(overridden.inputs[0].label).toContain("Vốn");
    expect(evaluateGenUiApp(overridden, { shockPct: 0 }, volatileCtx).computed.ilPct).toBe(0);
    expect(evaluateGenUiApp(overridden, { shockPct: -15 }, volatileCtx).computed.ilPct).toBeLessThan(0);
    expect(evaluateGenUiApp(overridden, { shockPct: -30 }, volatileCtx).computed.ilPct).toBeLessThan(0);
    expect(evaluateGenUiApp(overridden, { shockPct: 15 }, volatileCtx).computed.ilPct).toBeLessThan(0);
    expect(evaluateGenUiApp(overridden, { shockPct: 30 }, volatileCtx).computed.ilPct).toBeLessThan(0);

    // Bilingual Wallet AI Prompt (P1-3)
    const mockWallet = {
      address: "86xCnPeV69n6t3DnyGvkKobf9FdN2H9oiVDdaMpo2MMY",
      solBalance: 420.5,
      solPriceUsd: 168.5,
      totalValueUsd: 102_700,
      tokenCount: 4,
      token2022Count: 1,
      holdings: [
        {
          mint: MOCK_SOL_POOL.baseMint,
          symbol: "SOL",
          name: "Solana",
          amount: 420.5,
          decimals: 9,
          priceUsd: 168.5,
          valueUsd: 70_854,
          tokenProgram: "native-sol" as const,
        },
      ],
      rpcSource: "api.mainnet-beta.solana.com",
      fetchedAt: "2026-12-05T12:00:00Z",
    };
    const enPrompt = buildWalletGenUiPrompt(mockWallet, "en");
    const viPrompt = buildWalletGenUiPrompt(mockWallet, "vi");
    expect(enPrompt).toContain("Analyze Solana wallet portfolio");
    expect(enPrompt).not.toContain("Phân tích danh mục ví");
    expect(viPrompt).toContain("Phân tích danh mục ví Solana");
  });

  it("routes LP + IL + HODL prompt in runDataFirstLocalFallback to 1 Vietnamese CLMM LP vs HODL genui-app (NEVER 4 Tight/Wide branch tabs)", async () => {
    const prompt =
      "Mô phỏng cung cấp thanh khoản LP $5,000 vào pool SOL/USDC khoảng ±15% trong 30 ngày, tính rõ Impermanent Loss, phí LP và so sánh với HODL";
    const volatileSolPool: SolanaPool = { ...MOCK_SOL_POOL, estimatedBaseApr: 450 };
    poolMetadataCache.set(volatileSolPool.address, volatileSolPool);
    const runner = new AgentToolRunner();
    runner.evidence.primaryPool = volatileSolPool;
    runner.evidence.pools = [volatileSolPool];
    runner.evidence.volatility = {
      poolAddress: volatileSolPool.address,
      candleCount: 90,
      source: "coingecko-pro",
      spotPrice: volatileSolPool.priceUsd,
      sigmaDailyPct: 4.1,
      sigmaAnnualPct: 78,
      band30dPct: 22,
      var95Pct: -6.5,
      maxDrawdown90dPct: -28,
      periodReturnPct: 12,
      high30d: 190,
      low30d: 140,
      suggestedRangeMinPct: -15,
      suggestedRangeMaxPct: 15,
    };

    const existingGraph: WhiteboardGraphState = {
      nodes: [
        {
          id: "node_pool_root",
          kind: "pool-root",
          title: "SOL / USDC",
          poolAddress: volatileSolPool.address,
          params: { ...DEFAULT_NODE_PARAMS },
        },
      ],
      edges: [],
    };

    const res = await runDataFirstLocalFallback({
      prompt,
      currentGraph: existingGraph,
      activePoolAddress: volatileSolPool.address,
      runner,
      overrides: extractParamOverrides(prompt),
    });

    expect(res.action).not.toBe("branch");
    expect(res.nextGraph.nodes.some((n) => n.kind === "clmm-monte-carlo")).toBe(false);
    expect(res.nextGraph.nodes.some((n) => n.kind === "stress-hedge")).toBe(false);

    const genUiNodes = res.nextGraph.nodes.filter((n) => n.kind === "genui-app");
    expect(genUiNodes).toHaveLength(1);
    const spec = genUiNodes[0].genUiApp!;
    expect(spec.mathAudit?.verified).toBe(true);
    expect(spec.mathAudit?.checksPassed).toBe(5);
    expect(spec.inputs[0].label).toContain("Vốn");
    expect(spec.inputs.some((i) => /leverage|borrow|ltv/i.test(i.key))).toBe(false);

    const ctx = buildGenUiMarketContext(volatileSolPool);
    expect(evaluateGenUiApp(spec, { shockPct: 0 }, ctx).computed.ilPct).toBe(0);
    for (const shock of [-30, -15, 15, 30]) {
      expect(evaluateGenUiApp(spec, { shockPct: shock }, ctx).computed.ilPct).toBeLessThan(0);
    }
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

  it("classifies EVM addresses, invalid mints, and off-topic chatter without false positives", () => {
    expect(
      classifyOutOfScopeOrInvalidPrompt("0x1234567890abcdef1234567890abcdef12345678")
    ).toBe("evm-address");
    expect(
      classifyOutOfScopeOrInvalidPrompt("kiểm tra ví 0x1234567890abcdef1234567890abcdef12345678")
    ).toBe("evm-address");
    expect(classifyOutOfScopeOrInvalidPrompt("NOT_A_VALID_MINT_12345!!!")).toBe(
      "invalid-address"
    );
    expect(
      classifyOutOfScopeOrInvalidPrompt("check mint NOT_A_VALID_MINT_12345!!!")
    ).toBe("invalid-address");
    expect(
      classifyOutOfScopeOrInvalidPrompt("Hôm nay trời mưa ăn phở bò hay bún chả ngon hơn? 🍜🚀")
    ).toBe("off-topic");
    expect(
      classifyOutOfScopeOrInvalidPrompt("What is the weather in Tokyo today?")
    ).toBe("off-topic");

    // In-scope trading / Solana prompts must NEVER trigger the guardrail
    expect(
      classifyOutOfScopeOrInvalidPrompt("Vào $500 SOL ngay lúc này có an toàn không?")
    ).toBeNull();
    expect(
      classifyOutOfScopeOrInvalidPrompt("So11111111111111111111111111111111111111112")
    ).toBeNull();
    expect(classifyOutOfScopeOrInvalidPrompt("Phẫu thuật ví toly.sol")).toBeNull();
    expect(classifyOutOfScopeOrInvalidPrompt("Compare general market mood")).toBeNull();
    expect(classifyOutOfScopeOrInvalidPrompt("Thêm thanh trượt slippage", true)).toBeNull();
  });

  it("handles adversarial off-topic, invalid mint, and EVM prompts without spawning tabs or borrowing mathAudit", async () => {
    const existingSpec = buildQuickVerdictGenUiSpec({
      pool: MOCK_SOL_POOL,
      evidence: EMPTY_EVIDENCE,
      capitalUsd: 500,
      isVi: true,
    });
    const existingGraph: WhiteboardGraphState = {
      nodes: [
        {
          id: "node_pool_root",
          kind: "pool-root",
          title: "SOL / USDC",
          poolAddress: MOCK_SOL_POOL.address,
          params: { ...DEFAULT_NODE_PARAMS },
        },
        {
          id: "node_genui_1",
          kind: "genui-app",
          title: "Phán quyết nhanh SOL",
          poolAddress: MOCK_SOL_POOL.address,
          params: { ...DEFAULT_NODE_PARAMS },
          genUiApp: existingSpec,
        },
      ],
      edges: [{ id: "e1", source: "node_pool_root", target: "node_genui_1" }],
    };

    for (const badPrompt of [
      "Hôm nay trời mưa ăn phở bò hay bún chả ngon hơn? 🍜🚀",
      "NOT_A_VALID_MINT_12345!!!",
      "0x1234567890abcdef1234567890abcdef12345678",
    ]) {
      const res = await runAgentGenUi({
        prompt: badPrompt,
        currentGraph: existingGraph,
        activePoolAddress: MOCK_SOL_POOL.address,
        locale: "vi",
      });
      expect(res.newlyAddedNodeIds).toEqual([]);
      expect(res.nextGraph.nodes).toHaveLength(existingGraph.nodes.length);
      expect(res.mathAudit).toBeNull();
      expect(res.verdictChecklist).toBeNull();
      expect(res.reply).not.toContain("Verified default KPIs");
      expect(res.reply.length).toBeGreaterThan(20);
    }
  });

  it("bidirectionally localizes the 3-Strategy Loss-Budget Desk without leaving untranslated Vietnamese in EN mode", () => {
    const viSpec = buildMultiPoolLossBudgetSpec({
      scan: {
        scannedCount: 18,
        filteredOutCount: 3,
        jupiterSlippagePct: 0.12,
        ohlcvSource: "coingecko-pro",
        solCandles90d: [
          { t: 1700000000, d: "D1", c: 152, h: 155, l: 148 },
          { t: 1700086400, d: "D2", c: 158, h: 160, l: 150 },
          { t: 1700172800, d: "D3", c: 162, h: 165, l: 155 },
        ],
        goldCandles90d: [],
        primaryCrypto: {
          pool: MOCK_SOL_POOL,
          category: "crypto-major",
          sigmaAnnualPct: 72,
          maxDrawdown90dPct: -24,
          smoothAprWidePct: 32,
          smoothAprMidPct: 54,
          smoothAprTightPct: 86,
        },
        secondaryCrypto: null,
        equityRwa: null,
        goldRwa: {
          pool: {
            ...MOCK_SOL_POOL,
            address: "pool_paxg_test",
            name: "PAXG / USDC",
            baseSymbol: "PAXG",
          },
          category: "rwa-gold",
          sigmaAnnualPct: 14,
          maxDrawdown90dPct: -6,
          smoothAprWidePct: 5,
          smoothAprMidPct: 8,
          smoothAprTightPct: 12,
        },
      },
      capitalUsd: 3000,
      maxLossUsd: 300,
      horizonDays: 30,
      isVi: true,
    });

    const enSpec = localizeGenUiSpecForLocale(viSpec, "en");
    const serializedEn = JSON.stringify({
      badge: enSpec.badge,
      subtitle: enSpec.subtitle,
      notes: enSpec.notes,
      inputs: enSpec.inputs.map((i) => ({ label: i.label, unit: i.unit })),
      widgets: enSpec.widgets,
    });
    expect(serializedEn).not.toMatch(/[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i);
    expect(enSpec.badge).toBe("3-Strategy Loss-Budget Desk");
    expect(serializedEn).toContain("Crash -30% (ex-fees)");
    expect(serializedEn).toContain("3-Option Net PnL Across Shocks (incl. LP fees)");
    expect(enSpec.notes).toBeUndefined();

    const backToVi = localizeGenUiSpecForLocale(enSpec, "vi");
    expect(backToVi.badge).toBe("Bàn 3 Chiến Lược · Ngân Sách Lỗ");
    expect(backToVi.notes).toBeUndefined();
  });

  it("fast-paths pure unleveraged asymmetric CLMM LP vs Spot with 0 LLM tokens and respects forceLlmRetry", async () => {
    poolMetadataCache.set(MOCK_SOL_POOL.address, MOCK_SOL_POOL);
    const prevKey = process.env.LLM_API_KEY;
    process.env.LLM_API_KEY = "test-deepseek-key";

    let llmFetchCount = 0;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/chat/completions")) {
        llmFetchCount += 1;
        const cleanSpec = buildClmmLpVsHodlSpec({
          pool: MOCK_SOL_POOL,
          capitalUsd: 5_000,
          rangePct: 20,
          rangeMinPct: -12,
          rangeMaxPct: 20,
          horizonDays: 30,
          isVi: true,
        });
        return new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: "stop",
                message: {
                  content: JSON.stringify({
                    action: "replace",
                    reply: "Đã dựng mô hình nạp $5,000 vào pool LP SOL/USDC khung -12% đến +20% trong 30 ngày.",
                    newNodes: [
                      {
                        kind: "genui-app",
                        title: "CLMM LP SOL/USDC (-12%/+20%)",
                        poolAddress: MOCK_SOL_POOL.address,
                        genUiApp: cleanSpec,
                      },
                    ],
                    followUpPrompts: ["Tăng vốn lên $10,000", "Đổi khung ±15%", "Backtest 90 ngày"],
                  }),
                },
              },
            ],
            usage: { prompt_tokens: 1500, completion_tokens: 400, total_tokens: 1900 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({}), { status: 404 });
    });

    try {
      const scenario2Prompt =
        "Mô phỏng nạp $5,000 vào pool LP SOL/USDC khung bất đối xứng -12% đến +20% trong 30 ngày, so sánh với giữ Spot";

      const fastRes = await runAgentGenUi({
        prompt: scenario2Prompt,
        currentGraph: { nodes: [], edges: [] },
        activePoolAddress: MOCK_SOL_POOL.address,
        locale: "vi",
      });

      expect(llmFetchCount).toBe(0);
      expect(fastRes.llmCallsUsed).toBe(0);
      expect(fastRes.llmUsage).toBeNull();
      expect(fastRes.fallbackNotice?.isFallback).toBe(false);
      expect(fastRes.fallbackNotice?.reason).toBe("deterministic-fast-path");

      const genUiNode = fastRes.nextGraph.nodes.find((n) => n.kind === "genui-app");
      expect(genUiNode?.genUiApp).toBeTruthy();
      const spec = genUiNode!.genUiApp!;
      const capInput = spec.inputs.find((i) => i.key === "capitalUsd");
      const lowInput = spec.inputs.find((i) => i.key === "lowerRangePct");
      const highInput = spec.inputs.find((i) => i.key === "upperRangePct");
      const daysInput = spec.inputs.find((i) => i.key === "horizonDays");
      expect(capInput?.defaultValue).toBe(5000);
      expect(lowInput?.defaultValue).toBe(12);
      expect(highInput?.defaultValue).toBe(20);
      expect(daysInput?.defaultValue).toBe(30);
      // Zero Kamino/borrow/leverage hallucinations
      expect(spec.inputs.some((i) => /kamino|borrow|ltv|leverage/i.test(i.key))).toBe(false);
      expect(fastRes.mathAudit?.verified).toBe(true);
      expect(fastRes.mathAudit?.semanticFidelity?.status).toBe("exact");
      // Concise 1-line human trader reply (zero "KPI mặc định đã kiểm chứng" or "Micro-App" boilerplate)
      expect(fastRes.reply).toContain("LP SOL/USDC -12%/+20%");
      expect(fastRes.reply).toContain("$5,000");
      expect(fastRes.reply).toContain("30 ngày");
      expect(fastRes.reply).toContain("phí");
      expect(fastRes.reply).toContain("khung");
      expect(fastRes.reply).not.toMatch(/KPI mặc định đã kiểm chứng|Verified default KPIs|Micro-App/i);

      // Escape hatch: forceLlmRetry bypasses the deterministic fast-path and invokes the LLM
      const retryRes = await runAgentGenUi({
        prompt: scenario2Prompt,
        currentGraph: { nodes: [], edges: [] },
        activePoolAddress: MOCK_SOL_POOL.address,
        locale: "vi",
        forceLlmRetry: true,
      });
      expect(llmFetchCount).toBeGreaterThanOrEqual(1);
      expect(retryRes.llmCallsUsed).toBeGreaterThanOrEqual(1);
    } finally {
      fetchSpy.mockRestore();
      if (prevKey === undefined) delete process.env.LLM_API_KEY;
      else process.env.LLM_API_KEY = prevKey;
    }
  });

  it("enforces unleveraged LP & user-facing reply hygiene in PLANNER_SYSTEM_PROMPT and sanitizeUserFacingReply", () => {
    expect(PLANNER_SYSTEM_PROMPT).toContain("UNLEVERAGED LP RULE");
    expect(PLANNER_SYSTEM_PROMPT).toContain("NEVER emit Kamino, borrow, LTV");
    expect(PLANNER_SYSTEM_PROMPT).toContain("feedsLpStepId");
    expect(PLANNER_SYSTEM_PROMPT).toContain("Đã sửa:");
    expect(PLANNER_SYSTEM_PROMPT).toContain("Real Wallet");
    expect(PLANNER_SYSTEM_PROMPT).toContain("Đã kiểm chứng");

    const cleanedVi = sanitizeUserFacingReply(
      "Đã sửa: bổ sung feedsLpStepId và fundingSource cho bước nạp LP. Đã dựng mô hình LP SOL/USDC khung -12% đến +20% (price impact 0.28%). Stop: -20%. Spot vs LP rất rõ ràng.",
      { isVi: true },
    );
    expect(cleanedVi).not.toMatch(/Đã sửa|feedsLpStepId|fundingSource|price impact|Stop:|Spot vs/i);
    expect(cleanedVi).toContain("trượt giá");
    expect(cleanedVi).toContain("Cắt lỗ:");
    expect(cleanedVi).toContain("So với Spot");
    expect(cleanedVi).toContain("SOL/USDC");

    const cleanedEn = sanitizeUserFacingReply(
      "Fixed: added conditionFormula in executionSteps (AST verifier). Built the 4-step Jito -> Kamino -> Jupiter -> Orca strategy.",
      { isVi: false },
    );
    expect(cleanedEn).not.toMatch(/Fixed:|conditionFormula|executionSteps|AST/i);
    expect(cleanedEn).toBe("Built the 4-step Jito -> Kamino -> Jupiter -> Orca strategy.");

    const onlyRepairMeta = sanitizeUserFacingReply(
      "Đã sửa: cập nhật feedsLpStepId cho executionSteps.",
      { isVi: true, fallbackTitle: "CLMM LP SOL/USDC" },
    );
    expect(onlyRepairMeta).not.toMatch(/Đã sửa|feedsLpStepId|executionSteps/i);
    expect(onlyRepairMeta).toContain("CLMM LP SOL/USDC");
  });

  it("rejects Kamino leverage hallucination on unleveraged LP in runLlmReActPlanner and sanitizes repair notes from reply", async () => {
    const kaminoHallucination = buildLeverageLpCashflowFallbackSpec(MOCK_SOL_POOL, true);
    const cleanClmmSpec = buildClmmLpVsHodlSpec({
      pool: MOCK_SOL_POOL,
      capitalUsd: 5_000,
      rangePct: 20,
      rangeMinPct: -12,
      rangeMaxPct: 20,
      horizonDays: 30,
      isVi: true,
    });

    let callIdx = 0;
    const seenUserMessages: string[] = [];
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      callIdx += 1;
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        messages?: Array<{ role: string; content: string }>;
      };
      const lastUser = [...(body.messages ?? [])].reverse().find((m) => m.role === "user");
      if (lastUser?.content) seenUserMessages.push(lastUser.content);

      const planPayload =
        callIdx === 1
          ? {
              action: "replace",
              reply: "Mô hình vay Kamino 2x + LP SOL/USDC.",
              newNodes: [
                {
                  kind: "genui-app",
                  title: "Kamino Borrow + LP",
                  poolAddress: MOCK_SOL_POOL.address,
                  genUiApp: kaminoHallucination,
                },
              ],
              followUpPrompts: ["Đổi vốn", "Đổi khung", "Backtest"],
            }
          : {
              action: "replace",
              reply:
                "Đã sửa: bỏ đòn bẩy Kamino và bổ sung feedsLpStepId. Đã dựng mô hình LP SOL/USDC khung -12% đến +20% trong 30 ngày.",
              newNodes: [
                {
                  kind: "genui-app",
                  title: "CLMM LP SOL/USDC (-12%/+20%)",
                  poolAddress: MOCK_SOL_POOL.address,
                  genUiApp: cleanClmmSpec,
                },
              ],
              followUpPrompts: ["Tăng vốn $10,000", "Mở rộng ±25%", "Backtest 90d"],
            };

      return new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: "stop",
              message: { content: JSON.stringify(planPayload) },
            },
          ],
          usage: { prompt_tokens: 1200, completion_tokens: 350, total_tokens: 1550 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    try {
      const runner = new AgentToolRunner(undefined, "test-kamino-guard", "vi");
      runner.evidence.primaryPool = MOCK_SOL_POOL;
      runner.evidence.pools = [MOCK_SOL_POOL];

      const res = await runLlmReActPlanner({
        prompt:
          "Mô phỏng nạp $5,000 vào pool LP SOL/USDC khung bất đối xứng -12% đến +20% trong 30 ngày, so sánh với giữ Spot",
        currentGraph: { nodes: [], edges: [] },
        effectivePoolAddr: MOCK_SOL_POOL.address,
        activePoolMeta: MOCK_SOL_POOL,
        resolvedBoardPools: [MOCK_SOL_POOL],
        conversationHistory: [],
        runner,
        overrides: { capitalUsd: 5_000, rangeMinPct: -12, rangeMaxPct: 20, horizonDays: 30 },
        baseUrl: "https://api.deepseek.com/v1",
        apiKey: "test-key",
        model: "deepseek-chat",
        isThinkingDisabled: true,
      });

      expect(callIdx).toBe(2);
      expect(seenUserMessages[1]).toContain("MODEL CORRECTION");
      expect(seenUserMessages[1]).toContain("NEVER emit Kamino");
      expect(res.plan).not.toBeNull();
      expect(res.plan!.reply).not.toMatch(/Đã sửa|feedsLpStepId/i);
      expect(res.plan!.reply).toContain("LP SOL/USDC");
      expect(res.mathAudit?.verified).toBe(true);
      expect(res.semanticFidelity?.status).toBe("exact");
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("unifies live Jupiter priceImpactPct (0.283%) across Scenario 4 BONK Pre-Trade Verdict checklist, alert, KPI, and reply with 0 LLM tokens", async () => {
    const bonkPool: SolanaPool = {
      ...MOCK_SOL_POOL,
      address: "pool_bonk_usdc_test",
      name: "BONK / USDC",
      baseSymbol: "BONK",
      quoteSymbol: "USDC",
      baseMint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
      priceUsd: 0.0000185,
      reserveUsd: 185_000, // Deliberately in the ~1.50% single-pool TVL zone to prove live Jupiter 0.283% wins!
      volume24hUsd: 4_200_000,
      buys24h: 1_500,
      sells24h: 1_200,
      feeTierBps: 25,
    };
    poolMetadataCache.set(bonkPool.address, bonkPool);

    const prevKey = process.env.LLM_API_KEY;
    process.env.LLM_API_KEY = "test-deepseek-key";

    let llmFetchCount = 0;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/chat/completions")) {
        llmFetchCount += 1;
        return new Response(JSON.stringify({}), { status: 500 });
      }
      if (url.includes("lite-api.jup.ag/swap/v1/quote")) {
        return new Response(
          JSON.stringify({
            inputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
            outputMint: bonkPool.baseMint,
            inAmount: "1000000000",
            outAmount: "5405405405405",
            priceImpactPct: "0.00283",
            slippageBps: 50,
            swapUsdValue: "997.17",
            routePlan: [
              {
                percent: 100,
                swapInfo: {
                  ammKey: "amm_bonk",
                  label: "Orca",
                  inputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
                  outputMint: bonkPool.baseMint,
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("mainnet-beta.solana.com") || url.includes("rpc")) {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            result: {
              context: { slot: 310_000_000 },
              value: {
                owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
                data: {
                  program: "spl-token",
                  parsed: {
                    type: "mint",
                    info: {
                      decimals: 5,
                      supply: "9000000000000000000",
                      isInitialized: true,
                      mintAuthority: null,
                      freezeAuthority: null,
                    },
                  },
                },
              },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ data: null }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    try {
      const res = await runAgentGenUi({
        prompt: "Vào $1,000 BONK ngay lúc này có an toàn không?",
        currentGraph: { nodes: [], edges: [] },
        activePoolAddress: bonkPool.address,
        locale: "vi",
      });

      expect(llmFetchCount).toBe(0);
      expect(res.llmCallsUsed).toBe(0);
      expect(res.verdictChecklist).not.toBeNull();
      const slipCheck = res.verdictChecklist!.checks.find((c) => c.id === "slippage");
      expect(slipCheck?.status).toBe("pass");
      expect(res.verdictChecklist!.effectiveSlippagePct).toBeCloseTo(0.283, 3);
      expect(slipCheck?.detailVi).toContain("0.28%");
      expect(slipCheck?.detailVi).not.toContain("1.50%");

      // Alert banner severity matches verdictChecklist level & concise human reply reflects live 0.28% slippage
      const genUiNode = res.nextGraph.nodes.find((n) => n.kind === "genui-app");
      expect(genUiNode?.genUiApp).toBeTruthy();
      const alertWidget = genUiNode!.genUiApp!.widgets.find((w) => w.type === "alert");
      expect(alertWidget?.type).toBe("alert");
      if (alertWidget?.type === "alert") {
        const expectedSeverity =
          res.verdictChecklist!.level === "danger"
            ? "danger"
            : res.verdictChecklist!.level === "caution"
              ? "warning"
              : "ok";
        expect(alertWidget.severity).toBe(expectedSeverity);
      }
      expect(res.reply).toContain("BONK ($1,000):");
      expect(res.reply).toContain("trượt giá 0.28%");
      expect(res.reply).not.toMatch(/KPI mặc định đã kiểm chứng|Verified default KPIs|Micro-App|Phán quyết nhanh/i);

      // Live slippage KPI reflects 0.283% ($2.83 on $1,000), NOT 1.50% ($15)
      const evaluated = evaluateGenUiApp(
        genUiNode!.genUiApp!,
        undefined,
        buildGenUiMarketContext(bonkPool),
      );
      expect(evaluated.computed.slippageCostUsd).toBeCloseTo(2.83, 2);
    } finally {
      fetchSpy.mockRestore();
      if (prevKey === undefined) delete process.env.LLM_API_KEY;
      else process.env.LLM_API_KEY = prevKey;
    }
  });

  it("enforces strict EN locale on English BONK & Inspect prompts with 0 Vietnamese leaks and allows surgical Inspect edits past scope guard", () => {
    const bonkPrompt =
      "Analyze BONK token fundamentals, liquidity, and risks on Solana using CoinGecko data";
    const inspectEditPrompt = "Add Max Drawdown (%) metric to this KPI row";

    expect(resolveResponseLocale(bonkPrompt, "en")).toBe("en");
    expect(resolveResponseLocale(inspectEditPrompt, "en")).toBe("en");
    // Explicit Vietnamese diacritics still get Vietnamese even if UI toggle is EN
    expect(resolveResponseLocale("Phân tích BONK trên Solana", "en")).toBe("vi");

    // Inspect surgical dashboard edit prompts pass scope guard & match modification intent
    for (const editPrompt of [
      inspectEditPrompt,
      "add column for Net APR",
      "thêm chỉ số Max Drawdown vào hàng KPI này",
    ]) {
      expect(classifyOutOfScopeOrInvalidPrompt(editPrompt)).toBeNull();
      expect(isGenUiModificationPrompt(editPrompt)).toBe(true);
    }

    // Strict EN guard strips Vietnamese leakage in sanitizeUserFacingReply & materializeActionPlan
    const sanitizedEn = sanitizeUserFacingReply(
      "Phân tích BONK có độ sâu thanh khoản tốt tại -20.0%% shock.",
      { isVi: false },
    );
    expect(sanitizedEn).not.toMatch(
      /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i,
    );

    const clmmSpec = buildClmmLpVsHodlSpec({
      pool: MOCK_SOL_POOL,
      capitalUsd: 5_000,
      rangePct: 15,
      horizonDays: 30,
      isVi: false,
    });
    const baseEvidence: GatheredEvidence = {
      pools: [MOCK_SOL_POOL],
      primaryPool: MOCK_SOL_POOL,
      risk: null,
      jupiter: null,
      volatility: null,
    };
    const materialized = materializeActionPlan({
      plan: {
        action: "replace",
        reply: "Đã cập nhật bảng điều khiển với sốc {{shockPct}}% shock (-20.0%% shock).",
        newNodes: [
          {
            kind: "genui-app",
            title: "SOL/USDC LP vs Spot",
            poolAddress: MOCK_SOL_POOL.address,
            genUiApp: clmmSpec,
          },
        ],
        followUpPrompts: ["Thêm cột hoàn vốn theo ngày"],
      },
      currentGraph: { nodes: [], edges: [] },
      activePoolAddress: MOCK_SOL_POOL.address,
      evidence: baseEvidence,
      prompt: bonkPrompt,
      overrides: {},
      plannerSource: "llm",
      toolTrace: [],
      isVi: false,
    });
    expect(materialized.reply).not.toMatch(
      /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i,
    );
    expect(materialized.reply).not.toContain("%%");
    expect(
      (materialized.followUpPrompts ?? []).every(
        (p) =>
          !/[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i.test(p),
      ),
    ).toBe(true);

    // Double-percent deduplication on EN reply with {{shockPct}}% shock
    const materializedPct = materializeActionPlan({
      plan: {
        action: "replace",
        reply: "At {{shockPct}}% shock (or -20.0%% shock), LP stays hedged.",
        newNodes: [
          {
            kind: "genui-app",
            title: "SOL/USDC LP vs Spot",
            poolAddress: MOCK_SOL_POOL.address,
            genUiApp: clmmSpec,
          },
        ],
      },
      currentGraph: { nodes: [], edges: [] },
      activePoolAddress: MOCK_SOL_POOL.address,
      evidence: baseEvidence,
      prompt: "Simulate SOL LP at -20% shock",
      overrides: { shockPct: -20 },
      plannerSource: "llm",
      toolTrace: [],
      isVi: false,
    });
    expect(materializedPct.reply).not.toContain("%%");
    expect(materializedPct.reply).toContain("-20.0% shock");
  });

  it("drops CLMM effAprPct to 0 out-of-range, appends fixed backtest window label when horizonDays != window, and marks synthetic fallback candles honestly", () => {
    const candles = Array.from({ length: 90 }, (_, idx) => ({
      t: 1_700_000_000 + idx * 86_400,
      d: `D${idx + 1}`,
      c: 150 + Math.sin(idx / 5) * 12,
      h: 155 + Math.sin(idx / 5) * 12,
      l: 145 + Math.sin(idx / 5) * 12,
    }));

    const spec = buildClmmLpVsHodlSpec({
      pool: MOCK_SOL_POOL,
      capitalUsd: 5_000,
      rangePct: 15,
      horizonDays: 139,
      isVi: false,
      candles90d: candles,
      ohlcvSource: "coingecko-pro",
    });
    const market = buildGenUiMarketContext(MOCK_SOL_POOL);
    const evIn = evaluateGenUiApp(spec, { shockPct: 0, horizonDays: 139 }, market);
    const evOutDown = evaluateGenUiApp(spec, { shockPct: -30, horizonDays: 139 }, market);
    const evOutUp = evaluateGenUiApp(spec, { shockPct: 35, horizonDays: 139 }, market);

    expect(evIn.computed.effAprPct).toBeGreaterThan(0);
    expect(evOutDown.computed.effAprPct).toBe(0);
    expect(evOutDown.computed.lpFeesUsd).toBe(0);
    expect(evOutUp.computed.effAprPct).toBe(0);
    expect(evOutUp.computed.lpFeesUsd).toBe(0);

    // Fixed 90d historical window label shown when horizonDays (139) != 90
    const bt139 = evIn.widgets.find((w) => w.type === "historical-backtest");
    expect(bt139?.type).toBe("historical-backtest");
    if (bt139?.type === "historical-backtest") {
      expect(bt139.title).toContain("fixed 90d window");
    }
    const ev90 = evaluateGenUiApp(spec, { shockPct: 0, horizonDays: 90 }, market);
    const bt90 = ev90.widgets.find((w) => w.type === "historical-backtest");
    if (bt90?.type === "historical-backtest") {
      expect(bt90.title).not.toContain("fixed 90d window");
    }

    // Synthetic fallback OHLCV must NEVER be labeled "CoinGecko 90d OHLCV"
    const baseSpecNoBt = buildClmmLpVsHodlSpec({
      pool: MOCK_SOL_POOL,
      capitalUsd: 5_000,
      rangePct: 15,
      horizonDays: 30,
      isVi: false,
    });
    const withFallbackBt = attachHistoricalBacktestIfAvailable(
      baseSpecNoBt,
      {
        pools: [MOCK_SOL_POOL],
        primaryPool: MOCK_SOL_POOL,
        risk: null,
        jupiter: null,
        volatility: null,
        ohlcvCandles: candles,
        ohlcvSource: "fallback",
      },
      MOCK_SOL_POOL,
      false,
    );
    const fallbackBtWidget = withFallbackBt.widgets.find(
      (w) => w.type === "historical-backtest",
    );
    expect(fallbackBtWidget?.type).toBe("historical-backtest");
    if (fallbackBtWidget?.type === "historical-backtest") {
      expect(fallbackBtWidget.isSyntheticFallback).toBe(true);
      expect(fallbackBtWidget.source).toBe("Fallback Series");
      expect(fallbackBtWidget.source).not.toMatch(/CoinGecko/i);
    }

    // Empty candles (e.g. NVDAx) produce isSyntheticFallback: true
    const emptyVol = computeVolatilityFromCandles("pool_nvdax", 180, [], "coingecko-pro");
    expect(emptyVol.source).toBe("fallback");
    expect(emptyVol.isSyntheticFallback).toBe(true);

    // runQuantMath humanizes borrow_liquidation in tool trace
    const runnerEn = new AgentToolRunner(undefined, undefined, "en");
    runnerEn.runQuantMath({
      mode: "borrow_liquidation",
      capitalUsd: 10_000,
      spotPrice: 150,
      ltvPct: 40,
    });
    expect(runnerEn.trace[0]?.label).toContain("Kamino Borrow & Liquidation");
    expect(runnerEn.trace[0]?.label).not.toContain("borrow_liquidation");
  });

  it("fixes low-APR floor and high-LTV underwater-at-all-prices liquidation sentinel in buildLeverageLpCashflowFallbackSpec", () => {
    const spec = buildLeverageLpCashflowFallbackSpec(MOCK_SOL_POOL, false);

    // Low pool APR (2%) is NOT artificially floored at 12%
    const evLowApr = evaluateGenUiApp(spec, {}, { spotPrice: 150, baseApr: 2 });
    expect(evLowApr.computed.refBaseApr).toBeCloseTo(2, 4);

    // High LTV underwater at ALL prices (reqCollatUsd >= lpValAtPb) does NOT clamp liquidationPrice to pb ($180)
    const evUnderwater = evaluateGenUiApp(
      spec,
      { leverage: 5, borrowAprPct: 40, holdDays: 180, rangePct: 20, priceMovePct: 0 },
      { spotPrice: 150, baseApr: 40 },
    );
    expect(evUnderwater.computed.healthFactor).toBeLessThan(1);
    expect(evUnderwater.computed.isUnderwaterAtAllPrices).toBe(1);
    expect(evUnderwater.computed.liquidationPrice).toBeGreaterThanOrEqual(150 * 10);
    const dangerAlert = evUnderwater.widgets.find(
      (w) => w.type === "alert" && w.severity === "danger",
    );
    expect(dangerAlert?.type === "alert" && dangerAlert.active).toBe(true);
  });

  it("cancels callDeepSeekCompletion and extractStructuredIntentWithLlm immediately when parent AbortSignal is aborted", async () => {
    const controller = new AbortController();
    controller.abort(new Error("Client disconnected"));

    const fetchSpy = vi.spyOn(globalThis, "fetch");
    try {
      const llmRes = await callDeepSeekCompletion({
        baseUrl: "https://api.deepseek.com",
        apiKey: "test-key",
        model: "deepseek-chat",
        isThinkingDisabled: true,
        messages: [{ role: "user", content: "hello" }],
        includeTools: false,
        signal: controller.signal,
      });
      expect(llmRes.content).toBeNull();
      expect(llmRes.errorMessage).toMatch(/aborted/i);

      const intentRes = await extractStructuredIntentWithLlm(
        "Stake $10,000 SOL on Jito",
        { signal: controller.signal },
      );
      expect(intentRes.intent).toBeNull();
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
