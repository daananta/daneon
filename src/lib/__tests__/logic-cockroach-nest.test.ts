import { describe, expect, it } from "vitest";
import { parsePromptParameters } from "@/lib/genui/prompt-parser";
import {
  classifyPromptIntent,
  isCrossAssetSpotVsLpPrompt,
  isUnleveragedLpVsHodlPrompt,
} from "@/lib/genui/intent";
import {
  buildGenUiMarketContext,
  evaluateGenUiApp,
  parseAndNormalizeGenUiAppSpec,
  type GenUiAppSpec,
} from "@/lib/genui-engine";
import { verifySpecSemanticFidelity } from "@/lib/harness/semantic-fidelity";
import { verifyGenUiSpecMath } from "@/lib/harness/math-verifier";
import {
  attachHistoricalBacktestIfAvailable,
  buildCalibratedLeverageFallbackSpec,
  buildClmmLpVsHodlSpec,
  buildCrossAssetSpotVsLpSpec,
  buildMultiPoolLossBudgetSpec,
  buildQuickVerdictGenUiSpec,
  buildUnleveragedMultiBranchFallbackSpec,
  detectBespokeGenUiFallback,
} from "@/lib/genui/presets";
import { localizeExecutionError } from "@/components/terminal/right-panel/helpers";
import { reconcileReplyWithEvaluatedApp } from "@/lib/genui/materialize";
import {
  buildExecutionFlowFromGenUi,
  classifyStepEdge,
  computePipelineDemoFundingCheck,
  selectAuditTargetToken,
} from "@/lib/execution-flow";
import { buildComposableDeFiChainSpec } from "@/lib/genui/composable-chain";
import { evaluatePreTradeVerdict } from "@/lib/solana-onchain";
import {
  buildSafePoolPricesByMint,
  sanitizePositionPoolAddress,
} from "@/lib/paper-wallet";
import type { SolanaPool } from "@/lib/types";
import type { GatheredEvidence, MultiPoolScanEvidence } from "@/lib/genui/types";
import { DEFAULT_NODE_PARAMS, type WhiteboardNodeItem } from "@/whiteboard/types";

const SOL_MINT = "So11111111111111111111111111111111111111112";
const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const BONK_MINT = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const PAXG_MINT = "5GgRAEmvN19bX8K31zT8dJ6y6o8bV8xH8g6M6s5u4w1r";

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
    priceUsd: 60.25,
    priceChange24h: 1.2,
    volume24hUsd: 68_000_000,
    reserveUsd: 14_500_000,
    fdvUsd: 35_000_000_000,
    buys24h: 12_000,
    sells24h: 11_500,
    poolCreatedAt: "2023-01-01T00:00:00Z",
    feeTierBps: 4,
    estimatedBaseApr: 450,
    healthScore: 95,
    healthLabel: "Strong",
    isSolPaired: false,
    geckoTerminalUrl: "https://www.geckoterminal.com/solana/pools/test",
    jupiterSwapUrl: "https://jup.ag/swap/USDC-SOL",
    ...overrides,
  };
}

const SOL_POOL = makePool();
const BONK_POOL = makePool({
  address: "8QaXeHBrShJTdtN1rWHbp3pDTbgb53Q1K7h38f2rG7jT",
  name: "Bonk / SOL",
  baseSymbol: "Bonk",
  quoteSymbol: "SOL",
  baseMint: BONK_MINT,
  quoteMint: SOL_MINT,
  priceUsd: 0.00001881,
  priceChange24h: -2.1,
  volume24hUsd: 260_000,
  reserveUsd: 185_000,
  fdvUsd: 170_000_000,
  feeTierBps: 30,
  estimatedBaseApr: 120,
  healthScore: 78,
  healthLabel: "Moderate",
  isSolPaired: true,
});
const PAXG_POOL = makePool({
  address: "H8P7k3e6M1c5D9v2R4f6N8q1T3w5Y7z9B2d4F6h8J1k3",
  name: "PAXG / USDC",
  baseSymbol: "PAXG",
  quoteSymbol: "USDC",
  baseMint: PAXG_MINT,
  quoteMint: USDC_MINT,
  priceUsd: 4700,
  priceChange24h: 0.2,
  volume24hUsd: 98_000,
  reserveUsd: 420_000,
  fdvUsd: 650_000_000,
  feeTierBps: 5,
  estimatedBaseApr: 18,
  healthScore: 86,
  healthLabel: "Strong",
});

function makeCandles90d() {
  return Array.from({ length: 30 }, (_, i) => ({
    t: 1760000000 + i * 86400,
    d: `D${i + 1}`,
    c: 60 + Math.sin(i * 0.3) * 4,
    h: 62 + Math.sin(i * 0.3) * 4,
    l: 58 + Math.sin(i * 0.3) * 4,
  }));
}

function makeGoldCandles90d() {
  return Array.from({ length: 30 }, (_, i) => ({
    t: 1760000000 + i * 86400,
    c: 4700 + i * 2,
  }));
}

describe("Systemic logic cockroach-nest regressions", () => {
  it("extracts SL 18% & TP 40% on BONK safety check without misrouting to DCA or lpRange", () => {
    const prompt =
      "Vào $1,500 BONK lúc này có an toàn không? Đặt cắt lỗ 18% và chốt lời 40%, tính lỗ tối đa gồm trượt giá thật.";
    const parsed = parsePromptParameters(prompt);
    expect(parsed.capital.principal?.amount).toBe(1500);
    expect(parsed.stopLossPct).toBe(18);
    expect(parsed.takeProfitPct).toBe(40);
    expect(parsed.lpRange).toBeNull();

    const intent = classifyPromptIntent(prompt);
    expect(intent.primaryIntent).toBe("quick-verdict");

    const evidence: GatheredEvidence = {
      pools: [SOL_POOL, BONK_POOL, PAXG_POOL],
      primaryPool: BONK_POOL,
      risk: null,
      jupiter: {
        recommendedSplits: 1,
        comparisonCurve: [],
        fetchedAt: "2026-12-09T10:00:00Z",
        quote: {
          inputMint: USDC_MINT,
          outputMint: BONK_MINT,
          amountUsd: 1500,
          inAmount: "1500000000",
          inAmountUi: 1500,
          outAmount: "7974481600000",
          outAmountUi: 79_744_816,
          outputDecimals: 5,
          swapUsdValue: 1500,
          effectivePriceUsd: 0.00001881,
          priceImpactPct: 0.0027,
          jupiterPriceImpactPct: 0.0027,
          singlePoolImpactPct: 0.25,
          slippageSavingsPct: 0.2473,
          slippageSavingsUsd: 3.71,
          slippageBps: 50,
          routePlan: [],
          dexLabels: ["Orca"],
          verdict: "Clean Direct Fill",
          verdictDetail: "Direct fill",
          source: "jupiter-live",
          contextSlot: 479000000,
          timeTakenMs: 42,
        },
      },
      volatility: null,
    };

    const spec = buildQuickVerdictGenUiSpec({
      pool: BONK_POOL,
      evidence,
      capitalUsd: 1500,
      stopLossPct: 18,
      takeProfitPct: 40,
      isVi: true,
    });
    expect(spec.inputs.find((i) => i.key === "stopLossPct")?.defaultValue).toBe(18);
    expect(spec.inputs.find((i) => i.key === "takeProfitPct")?.defaultValue).toBe(40);

    const chart = spec.widgets.find((w) => w.type === "chart");
    expect(chart && chart.type === "chart" ? chart.secondaryReferenceXFormula : undefined).toBe(
      "takeProfitPct",
    );
    const alert = spec.widgets.find((w) => w.type === "alert");
    expect(alert && alert.type === "alert" ? alert.metricFormula : undefined).toBeUndefined();
    expect(alert && alert.type === "alert" ? alert.message : "").toContain("<0.01%");
  });

  it("distinguishes Kamino USDC supply from borrow across parser, normalizer, semantic fidelity & execution flow", () => {
    const prompt =
      "Tôi có $10,000 muốn phân bổ 45% Spot SOL, 30% vàng PAXG, 25% USDC gửi Kamino lãi 9%/năm trong 90 ngày. Mô phỏng khi SOL sập -40% đến tăng +60%.";
    const parsed = parsePromptParameters(prompt);
    expect(parsed.lending).toBeNull();
    expect(parsed.horizonDays).toBe(90);

    const rawSpec = parseAndNormalizeGenUiAppSpec({
      version: "1.0",
      badge: "45/30/25 SOL · PAXG · Kamino",
      subtitle: "Danh mục 3 nhánh",
      inputs: [
        { key: "capitalUsd", label: "Vốn", kind: "number", unit: "$", min: 500, max: 50000, step: 500, defaultValue: 10000 },
        { key: "solPct", label: "Tỷ trọng SOL", kind: "slider", unit: "%", min: 0, max: 100, step: 1, defaultValue: 45 },
        { key: "paxgPct", label: "Tỷ trọng PAXG", kind: "slider", unit: "%", min: 0, max: 100, step: 1, defaultValue: 30 },
        { key: "usdcPct", label: "USDC Kamino", kind: "slider", unit: "%", min: 0, max: 100, step: 1, defaultValue: 25 },
        { key: "kaminoAprPct", label: "Kamino APR", kind: "slider", unit: "%", min: 0, max: 30, step: 0.5, defaultValue: 9 },
        { key: "horizonDays", label: "Thời gian", kind: "number", unit: "ngày", min: 7, max: 365, step: 1, defaultValue: 90 },
      ],
      computed: [
        { key: "solUsd", formula: "capitalUsd * (solPct / 100)" },
        { key: "paxgUsd", formula: "capitalUsd * (paxgPct / 100)" },
        { key: "usdcUsd", formula: "capitalUsd * (usdcPct / 100)" },
        { key: "kaminoYieldUsd", formula: "usdcUsd * (kaminoAprPct / 100) * (horizonDays / 365)" },
        { key: "totalEquityUsd", formula: "capitalUsd + kaminoYieldUsd" },
      ],
      widgets: [
        {
          type: "kpi-grid",
          items: [
            { label: "Tổng tài sản", formula: "totalEquityUsd", format: "usd" },
            { label: "Lãi Kamino 90 ngày", formula: "kaminoYieldUsd", format: "usd_signed" },
          ],
        },
        {
          type: "scenario-table",
          title: "Sốc giá SOL",
          rowVar: "shock",
          rowValues: [-40, 0, 60],
          rowLabel: "Sốc giá",
          rowLabelFormat: "pct_signed",
          columns: [
            { label: "Tổng", formula: "solUsd * (1 + shock / 100) + paxgUsd + usdcUsd + kaminoYieldUsd", format: "usd" },
          ],
        },
      ],
      executionSteps: [
        {
          id: "buy_sol",
          protocol: "jupiter",
          action: "swap",
          title: "Mua SOL Spot",
          subtitle: "45% vốn",
          inputSymbol: "USDC",
          outputSymbol: "SOL",
          amountFormula: "solUsd",
          fundingSource: "wallet",
        },
        {
          id: "buy_paxg",
          protocol: "jupiter",
          action: "swap",
          title: "Mua PAXG",
          subtitle: "30% vốn",
          inputSymbol: "USDC",
          outputSymbol: "PAXG",
          amountFormula: "paxgUsd",
          fundingSource: "wallet",
        },
        {
          id: "supply_kamino",
          protocol: "kamino",
          action: "deposit",
          title: "Gửi USDC vào Kamino",
          subtitle: "25% vốn · 9%/năm",
          inputSymbol: "USDC",
          outputSymbol: "kUSDC",
          amountFormula: "usdcUsd",
          fundingSource: "wallet",
        },
      ],
    });

    expect(rawSpec).not.toBeNull();
    const spec = rawSpec as GenUiAppSpec;
    const kaminoStep = spec.executionSteps?.find((s) => s.id === "supply_kamino");
    expect(kaminoStep?.action).toBe("supply");
    expect(kaminoStep?.protocol).toBe("kamino");

    const mathAudit = verifyGenUiSpecMath(spec, SOL_POOL);
    expect(mathAudit.verified, mathAudit.issues.join("; ")).toBe(true);

    const intentCtx = classifyPromptIntent(prompt);
    const semantic = verifySpecSemanticFidelity(intentCtx, spec, SOL_POOL);
    expect(semantic.status, semantic.issues.join("; ")).toBe("exact");

    const genUiNode: WhiteboardNodeItem = {
      id: "n1",
      kind: "genui-app",
      title: spec.badge,
      poolAddress: SOL_POOL.address,
      params: DEFAULT_NODE_PARAMS,
      genUiApp: spec,
    };
    const flow = buildExecutionFlowFromGenUi({
      genUiNode,
      pool: SOL_POOL,
      allPools: [SOL_POOL, PAXG_POOL],
      prompt,
      isVi: true,
    });
    const compiledKamino = flow.steps.find((s) => s.id === "supply_kamino");
    expect(compiledKamino?.actionKind).toBe("kamino-supply");
    expect(compiledKamino?.outputMint).toBe("");

    const auditStep = flow.steps.find((s) => s.protocol === "solana-audit");
    expect(auditStep?.outputSymbol).toBe("PAXG");
    const target = selectAuditTargetToken({
      steps: flow.steps.filter((s) => s.protocol !== "solana-audit"),
      pool: SOL_POOL,
      allPools: [SOL_POOL, PAXG_POOL],
    });
    expect(target?.symbol).toBe("PAXG");

    const buySol = flow.steps.find((s) => s.id === "buy_sol")!;
    const buyPaxg = flow.steps.find((s) => s.id === "buy_paxg")!;
    expect(classifyStepEdge(buySol, buyPaxg, flow.steps)).toBe("parallel-branch");
  });

  it("reconciles 10x LLM reply hallucinations against evaluated AST KPIs", () => {
    const spec = buildClmmLpVsHodlSpec({
      pool: SOL_POOL,
      capitalUsd: 5000,
      rangeMinPct: -12,
      rangeMaxPct: 25,
      horizonDays: 30,
      isVi: true,
    });
    const ctx = buildGenUiMarketContext(SOL_POOL);
    const evaluated = evaluateGenUiApp(spec, undefined, ctx);
    const realFee = evaluated.computed.lpFeesUsd;
    const hallucinated10x = Math.round(realFee * 10);

    const reconciled = reconcileReplyWithEvaluatedApp(
      `LP SOL/USDC -12%/+25%: phí 30 ngày +$${hallucinated10x}.`,
      spec,
      evaluated,
      ctx,
      false,
      true,
    );
    expect(reconciled).not.toContain(`+$${hallucinated10x}`);
    expect(reconciled).toContain(`$${realFee.toFixed(2)}`);

    const interpolated = reconcileReplyWithEvaluatedApp(
      "LP SOL/USDC: phí {{lpFeesUsd}}, APR {{effAprPct}}.",
      spec,
      evaluated,
      ctx,
      false,
      true,
    );
    expect(interpolated).not.toContain("{{");
    expect(interpolated).toContain(`$${realFee.toFixed(2)}`);
  });

  it("enforces max-loss budget across ALL 3 strategies in Bàn 3 Chiến Lược with zero ghost cbBTC", () => {
    const scan: MultiPoolScanEvidence = {
      primaryCrypto: {
        pool: SOL_POOL,
        category: "crypto-major",
        sigmaAnnualPct: 68,
        maxDrawdown90dPct: -34,
        smoothAprWidePct: 42,
        smoothAprMidPct: 68,
        smoothAprTightPct: 105,
      },
      secondaryCrypto: {
        pool: makePool({ baseSymbol: "cbBTC", name: "cbBTC / USDC" }),
        category: "crypto-eco",
        sigmaAnnualPct: 50,
        maxDrawdown90dPct: -22,
        smoothAprWidePct: 30,
        smoothAprMidPct: 50,
        smoothAprTightPct: 80,
      },
      goldRwa: {
        pool: PAXG_POOL,
        category: "rwa-gold",
        sigmaAnnualPct: 14,
        maxDrawdown90dPct: -6,
        smoothAprWidePct: 9,
        smoothAprMidPct: 12,
        smoothAprTightPct: 18,
      },
      equityRwa: null,
      scannedCount: 14,
      filteredOutCount: 5,
      jupiterSlippagePct: 0.04,
      solCandles90d: makeCandles90d(),
      goldCandles90d: makeGoldCandles90d(),
      ohlcvSource: "coingecko-pro",
    };

    const spec = buildMultiPoolLossBudgetSpec({
      scan,
      capitalUsd: 3000,
      maxLossUsd: 300,
      horizonDays: 30,
      isVi: true,
    });

    const ctx = buildGenUiMarketContext(SOL_POOL);
    const evaluated = evaluateGenUiApp(spec, undefined, ctx);
    expect(Math.abs(evaluated.computed.safeCrashLossUsd)).toBeLessThanOrEqual(300.01);
    expect(Math.abs(evaluated.computed.balCrashLossUsd)).toBeLessThanOrEqual(300.01);
    expect(Math.abs(evaluated.computed.aggCrashLossUsd)).toBeLessThanOrEqual(300.01);
    expect(JSON.stringify(spec)).not.toContain("cbBTC");
    expect(spec.executionSteps?.length ?? 0).toBeGreaterThanOrEqual(3);
  });

  it("sanitizes non-stable token-qty amountFormula on sell steps and blocks unrequested daily-DCA backtest hijacking", () => {
    const normalized = parseAndNormalizeGenUiAppSpec({
      version: "1.0",
      badge: "SOL DCA 4 Nhịp + TP",
      subtitle: "DCA 4 nhịp",
      inputs: [
        { key: "totalBudgetUsd", label: "Tổng vốn", kind: "number", unit: "$", min: 500, max: 50000, step: 500, defaultValue: 4000 },
      ],
      computed: [
        { key: "tp1SolQty", formula: "40.86" },
        { key: "avgEntryPrice", formula: "48.94" },
      ],
      widgets: [
        { type: "kpi-grid", items: [{ label: "SOL", formula: "tp1SolQty", format: "number" }] },
      ],
      executionSteps: [
        {
          id: "tp1",
          protocol: "jupiter",
          action: "swap",
          title: "Chốt 50% tại +25%",
          subtitle: "Bán 50% SOL",
          inputSymbol: "SOL",
          outputSymbol: "USDC",
          amountFormula: "tp1SolQty",
        },
      ],
    });
    expect(normalized).not.toBeNull();
    const tpStep = normalized!.executionSteps?.[0];
    expect(tpStep?.tokenAmountFormula).toBe("tp1SolQty");
    expect(tpStep?.tokenAmountUnit).toBe("SOL");
    expect(tpStep?.amountFormula).toContain("spotPrice");

    const evidence: GatheredEvidence = {
      pools: [SOL_POOL],
      primaryPool: SOL_POOL,
      risk: null,
      jupiter: null,
      volatility: null,
      ohlcvCandles: makeCandles90d(),
      ohlcvSource: "coingecko-pro",
    };
    const withBacktest = attachHistoricalBacktestIfAvailable(
      normalized!,
      evidence,
      SOL_POOL,
      true,
      { explicitlyRequested: false },
    );
    expect(withBacktest.widgets.some((w) => w.type === "historical-backtest")).toBe(false);
  });

  it("prevents Demo balance flicker by sanitizing mismatched poolAddress & filtering suspicious pools", () => {
    const badPool = makePool({
      baseMint: PAXG_MINT,
      baseSymbol: "PAXG",
      address: "BadPool11111111111111111111111111111111111",
      priceUsd: 85,
      reserveUsd: 500,
      suspiciousFlags: ["spoofed-tvl"],
    });
    const safeMap = buildSafePoolPricesByMint([badPool, PAXG_POOL, SOL_POOL]);
    expect(safeMap[PAXG_MINT]).toBe(4700);
    expect(safeMap[SOL_MINT]).toBe(60.25);

    const poolsByAddress = new Map([SOL_POOL, PAXG_POOL].map((p) => [p.address, p]));
    expect(
      sanitizePositionPoolAddress(PAXG_MINT, SOL_POOL.address, poolsByAddress),
    ).toBeUndefined();
    expect(
      sanitizePositionPoolAddress(PAXG_MINT, PAXG_POOL.address, poolsByAddress),
    ).toBe(PAXG_POOL.address);
  });

  it("preserves shocked scenario reply numbers without overwriting them with 0%-baseline KPIs", () => {
    const rawSpec = parseAndNormalizeGenUiAppSpec({
      version: "1.0",
      badge: "45/30/25 SOL · PAXG · Kamino",
      subtitle: "Danh mục phòng thủ",
      inputs: [
        { key: "capitalUsd", label: "Vốn", kind: "number", unit: "$", min: 500, max: 50000, step: 500, defaultValue: 10000 },
        { key: "solPct", label: "SOL", kind: "slider", unit: "%", min: 0, max: 100, step: 1, defaultValue: 45 },
        { key: "paxgPct", label: "PAXG", kind: "slider", unit: "%", min: 0, max: 100, step: 1, defaultValue: 30 },
        { key: "usdcPct", label: "USDC", kind: "slider", unit: "%", min: 0, max: 100, step: 1, defaultValue: 25 },
        { key: "kaminoAprPct", label: "Kamino APR", kind: "slider", unit: "%", min: 0, max: 30, step: 0.5, defaultValue: 9 },
        { key: "horizonDays", label: "Thời gian", kind: "number", unit: "ngày", min: 7, max: 365, step: 1, defaultValue: 90 },
      ],
      computed: [
        { key: "kaminoYieldUsd", formula: "capitalUsd * (usdcPct / 100) * (kaminoAprPct / 100) * (horizonDays / 365)" },
        { key: "totalEquityUsd", formula: "capitalUsd + kaminoYieldUsd" },
      ],
      widgets: [
        {
          type: "kpi-grid",
          items: [
            { label: "Tổng tài sản", formula: "totalEquityUsd", format: "usd" },
            { label: "Lãi Kamino 90 ngày", formula: "kaminoYieldUsd", format: "usd_signed" },
          ],
        },
      ],
    });
    expect(rawSpec).not.toBeNull();
    const spec = rawSpec as GenUiAppSpec;
    const ctx = buildGenUiMarketContext(SOL_POOL);
    const evaluated = evaluateGenUiApp(spec, undefined, ctx);

    const reply =
      "Danh mục $10,000 (45% SOL, 30% PAXG, 25% USDC Kamino lãi 9%/năm = +$555 trong 90 ngày). Khi SOL -40% → $8,255; SOL +60% → $12,755.";
    const reconciled = reconcileReplyWithEvaluatedApp(reply, spec, evaluated, ctx, false, true);
    // 10x Kamino interest hallucination ($555 -> $55.48) IS fixed:
    expect(reconciled).not.toContain("+$555");
    expect(reconciled).toContain("55.48");
    // Shocked scenario outcomes ($8,255 and $12,755) are NOT overwritten with baseline $10,055.48:
    expect(reconciled).toContain("SOL -40% → $8,255");
    expect(reconciled).toContain("SOL +60% → $12,755");
  });

  it("interpolates {{varKey}} templates in widget labels, titles, and messages", () => {
    const rawSpec = parseAndNormalizeGenUiAppSpec({
      version: "1.0",
      badge: "DCA 4 Nhịp",
      subtitle: "Phân bổ theo tỷ trọng",
      inputs: [
        { key: "totalBudgetUsd", label: "Tổng vốn", kind: "number", unit: "$", min: 500, max: 50000, step: 500, defaultValue: 4000 },
        { key: "w1Pct", label: "Nhịp 1", kind: "slider", unit: "%", min: 5, max: 50, step: 1, defaultValue: 15 },
      ],
      computed: [
        { key: "nhip1Usd", formula: "totalBudgetUsd * (w1Pct / 100)" },
      ],
      widgets: [
        {
          type: "kpi-grid",
          title: "Tổng quan ({{w1Pct}}% nhịp đầu)",
          items: [
            { label: "Nhịp 1 ({{w1Pct}}%)", subtitle: "Giải ngân {{w1Pct}}% vốn", formula: "nhip1Usd", format: "usd" },
          ],
        },
        {
          type: "breakdown",
          title: "Cơ cấu {{w1Pct}}%",
          items: [
            { label: "Nhịp 1 · {{w1Pct}}%", formula: "nhip1Usd", format: "usd" },
          ],
        },
        {
          type: "alert",
          severity: "info",
          title: "Kế hoạch {{w1Pct}}%",
          message: "Giải ngân {{w1Pct}}% ngay ở giá hiện tại.",
          conditionFormula: "1",
        },
      ],
    });
    expect(rawSpec).not.toBeNull();
    const evaluated = evaluateGenUiApp(rawSpec as GenUiAppSpec, undefined, buildGenUiMarketContext(SOL_POOL));
    const serialized = JSON.stringify(evaluated.widgets);
    expect(serialized).not.toContain("{{");
    expect(serialized).toContain("Nhịp 1 (15%)");
    expect(serialized).toContain("Giải ngân 15% vốn");
    expect(serialized).toContain("Cơ cấu 15%");
    expect(serialized).toContain("Giải ngân 15% ngay ở giá hiện tại.");
  });

  it("models unleveraged 3-branch LP + Spot JUP (SL/TP) + Kamino USDC supply without ever inverting into 2x debt", () => {
    const prompt =
      "Tôi có $8,000: 50% nạp LP SOL/USDC khung -10% đến +20% trong 45 ngày, 30% mua spot JUP đặt cắt lỗ 15% chốt lời 35%, 20% USDC gửi Kamino lãi 7%/năm. Tính lỗ/lãi ròng khi thị trường sập -35% hoặc tăng +50%, so sánh với giữ 100% Spot SOL và dựng các bước thực thi.";
    const intent = classifyPromptIntent(prompt);
    expect(intent.flags.hasLeverageOrBorrow).toBe(false);
    expect(intent.params.capital.resolvedUsd).toBe(8000);
    expect(intent.params.horizonDays).toBe(45);
    expect(intent.params.stopLossPct).toBe(15);
    expect(intent.params.takeProfitPct).toBe(35);

    const spec = buildUnleveragedMultiBranchFallbackSpec({
      prompt,
      pool: SOL_POOL,
      intentCtx: intent,
      isVi: true,
    }).spec;
    const math = verifyGenUiSpecMath(spec, SOL_POOL);
    expect(math.verified, math.issues.join("; ")).toBe(true);

    const semantic = verifySpecSemanticFidelity(intent, spec, SOL_POOL);
    expect(semantic.status, semantic.issues.join("; ")).toBe("exact");
    expect(semantic.checksPassed).toBe(semantic.checksTotal);

    const ctx = buildGenUiMarketContext(SOL_POOL);
    const eval0 = evaluateGenUiApp(spec, undefined, ctx);
    expect(eval0.formulaErrors).toEqual([]);
    expect(eval0.computed.kaminoInterestUsd).toBeCloseTo(1600 * 0.07 * (45 / 365), 1);

    const evalCrash = evaluateGenUiApp(spec, { shockPct: -35 }, ctx);
    expect(evalCrash.computed.spotLegPnlUsd).toBeCloseTo(-360, 1);

    const evalRally = evaluateGenUiApp(spec, { shockPct: 50 }, ctx);
    expect(evalRally.computed.spotLegPnlUsd).toBeCloseTo(840, 1);

    // Must include Kamino supply (NOT borrow) and JUP swap
    const kaminoStep = spec.executionSteps?.find((s) => s.protocol === "kamino");
    expect(kaminoStep?.action).toBe("supply");
    expect(spec.executionSteps?.some((s) => s.outputSymbol.toUpperCase() === "JUP")).toBe(true);

    // Negative anti-spoofing test: slapping the prompt's title onto a 2x leverage fallback MUST score mismatch
    const badLeverage = buildCalibratedLeverageFallbackSpec(SOL_POOL, true, intent);
    const spoofed: GenUiAppSpec = {
      ...badLeverage,
      badge: "$8K: 50% LP SOL/USDC ±10/20 · 30% JUP spot · 20% USDC Kamino",
    };
    const badSemantic = verifySpecSemanticFidelity(intent, spoofed, SOL_POOL);
    expect(badSemantic.status).toBe("mismatch");
    expect(badSemantic.checksPassed).toBeLessThanOrEqual(2);
    // Calibrated leverage APR must stay realistic even on 450% raw pool APR
    const levEval = evaluateGenUiApp(badLeverage, undefined, ctx);
    expect(levEval.computed.effectiveFeeApr).toBeLessThan(120);
  });

  it("routes cross-asset WIF vs SOL/USDC LP comparison cleanly without dropping WIF or certifying 5/5 on SOL-only LP", () => {
    const prompt =
      "Nên vào $2,500 vào memecoin WIF hay bỏ vào LP SOL/USDC ±8% trong 14 ngày? So sánh lỗ tối đa và lãi kỳ vọng khi giá giảm -30% hoặc đi ngang 0%.";
    const intent = classifyPromptIntent(prompt);
    expect(isCrossAssetSpotVsLpPrompt(prompt, intent.params)).toBe(true);
    expect(isUnleveragedLpVsHodlPrompt(prompt, intent.params)).toBe(false);
    expect(intent.primaryIntent).toBe("cross-asset-spot-vs-lp");

    const fallback = detectBespokeGenUiFallback(prompt, SOL_POOL, undefined, intent);
    expect(fallback).not.toBeNull();
    const spec =
      fallback?.spec ??
      buildCrossAssetSpotVsLpSpec({
        prompt,
        pool: SOL_POOL,
        intentCtx: intent,
        isVi: true,
      }).spec;

    const math = verifyGenUiSpecMath(spec, SOL_POOL);
    expect(math.verified, math.issues.join("; ")).toBe(true);
    const semantic = verifySpecSemanticFidelity(intent, spec, SOL_POOL);
    expect(semantic.status, semantic.issues.join("; ")).toBe("exact");
    expect(JSON.stringify(spec.widgets)).toContain("WIF");

    const ctx = buildGenUiMarketContext(SOL_POOL);
    const evalCrash = evaluateGenUiApp(spec, { shockPct: -30 }, ctx);
    expect(evalCrash.computed.altNetPnlUsd).toBeCloseTo(-750, 1);

    // Negative check: SOL-only CLMM LP that omits WIF MUST be rejected as mismatch (never 5/5)
    const solOnlySpec = buildClmmLpVsHodlSpec({
      pool: SOL_POOL,
      capitalUsd: 2500,
      rangePct: 8,
      horizonDays: 14,
      isVi: true,
    });
    const droppedWifSemantic = verifySpecSemanticFidelity(intent, solOnlySpec, SOL_POOL);
    expect(droppedWifSemantic.status).toBe("mismatch");
    expect(droppedWifSemantic.issues.join(" ")).toContain("WIF");
  });

  it("localizes raw AbortError and transient 502 messages without leaking English internals", () => {
    expect(localizeExecutionError("This operation was aborted", true)).toContain("RPC Solana");
    expect(localizeExecutionError("This operation was aborted", true)).not.toContain("aborted");
    expect(localizeExecutionError("HTTP 502 Bad Gateway", false)).toContain("retry");
    expect(localizeExecutionError("InsufficientFunds (0x1)", true)).toBe("InsufficientFunds (0x1)");
  });

  it("routes parallel 40% Jito / 40% LP / 20% USDC portfolio to multi-branch (never 100% Jito->Orca chain) and catches hijack", () => {
    const prompt =
      "Tôi có $6,000 muốn chia 40% stake SOL qua Jito lãi 7.5%/năm, 40% nạp LP SOL/USDC khung -12% đến +18% trong 60 ngày, 20% giữ USDC dự phòng. Tính lợi nhuận ròng 60 ngày, bảng sốc giá -35% đến +45% so với giữ 100% Spot SOL, và dựng chuỗi bước thực thi.";
    const intent = classifyPromptIntent(prompt);
    expect(intent.primaryIntent).toBe("multi-branch-allocation");
    expect(intent.flags.hasLeverageOrBorrow).toBe(false);

    const spec = buildUnleveragedMultiBranchFallbackSpec({
      prompt,
      pool: SOL_POOL,
      intentCtx: intent,
      isVi: true,
    }).spec;
    const math = verifyGenUiSpecMath(spec, SOL_POOL);
    expect(math.verified, math.issues.join("; ")).toBe(true);

    const semantic = verifySpecSemanticFidelity(intent, spec, SOL_POOL);
    expect(semantic.status, semantic.issues.join("; ")).toBe("exact");

    const ctx = buildGenUiMarketContext(SOL_POOL);
    const eval0 = evaluateGenUiApp(spec, undefined, ctx);
    expect(eval0.computed.stakeCapUsd).toBeCloseTo(2400, 1);
    expect(eval0.computed.lpCapUsd).toBeCloseTo(2400, 1);
    expect(eval0.computed.usdcCapUsd).toBeCloseTo(1200, 1);
    expect(eval0.computed.stakeYieldUsd).toBeCloseTo(2400 * 0.075 * (60 / 365), 1);

    const evalCrash = evaluateGenUiApp(spec, { shockPct: -35 }, ctx);
    expect(evalCrash.computed.spot100PnlUsd).toBeCloseTo(-2100, 1);

    const evalRally = evaluateGenUiApp(spec, { shockPct: 45 }, ctx);
    expect(evalRally.computed.spot100PnlUsd).toBeCloseTo(2700, 1);

    // Anti-hijack: sequential 100% Jito->Orca chain MUST score mismatch against a 40/40/20 prompt
    const wrongSequential = buildComposableDeFiChainSpec({
      pool: SOL_POOL,
      intentCtx: intent,
      isVi: true,
    });
    if (wrongSequential) {
      const badSemantic = verifySpecSemanticFidelity(intent, wrongSequential.spec, SOL_POOL);
      expect(badSemantic.status).toBe("mismatch");
    }
  });

  it("blocks underfunded Demo non-USDC SOL stake pipelines and treats native jitoSOL LST accurately", () => {
    const funding = computePipelineDemoFundingCheck(
      [
        {
          step: {
            id: "step_stake",
            stepNumber: 2,
            protocol: "jito",
            actionKind: "stake",
            titleVi: "Stake 97 SOL",
            titleEn: "Stake 97 SOL",
            subtitleVi: "Stake SOL -> jitoSOL",
            subtitleEn: "Stake SOL -> jitoSOL",
            inputSymbol: "SOL",
            outputSymbol: "jitoSOL",
            inputMint: SOL_MINT,
            outputMint: "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn",
            amountUsd: 6013,
            tokenAmountUi: 97,
            tokenAmountUnit: "SOL",
            fundingSource: "wallet",
            deepLinkUrl: "https://www.jito.network/staking/",
            deepLinkLabel: "Jito",
          },
          live: {
            active: true,
            amountUsd: 6013,
            tokenAmountUi: 97,
            tokenAmountUnit: "SOL",
          },
        },
      ],
      {
        usdcBalance: 925.06,
        positions: {
          [SOL_MINT]: {
            mint: SOL_MINT,
            symbol: "SOL",
            decimals: 9,
            amount: 1.2101,
            avgEntryPriceUsd: 61.98,
            costBasisUsd: 75.0,
            lastPriceUsd: 61.99,
            updatedAt: "2026-12-09T12:00:00Z",
            poolAddress: SOL_POOL.address,
          },
        },
      },
      61.99,
    );
    expect(funding.hasShortfall).toBe(true);
    expect(funding.shortfallUsd).toBeGreaterThan(5000);
    expect(funding.tokenShortfalls.length).toBe(1);
    expect(funding.tokenShortfalls[0].symbol).toBe("SOL");

    const jitoVerdict = evaluatePreTradeVerdict({
      baseMint: "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn",
      baseSymbol: "jitoSOL",
      isToken2022: false,
      mintAuthorityActive: true,
      freezeAuthorityActive: false,
      hasPermanentDelegate: false,
      hasTransferHook: false,
      transferFeeBps: 0,
      defaultAccountStateFrozen: false,
      hasMintCloseAuthority: false,
      hasConfigurableTransferFeeAuthority: false,
      top10Pct: 24,
      tvlUsd: null,
      volume24hUsd: 25_000_000,
      txns24h: 12_000,
      jupiterImpactPct: 0.03,
      isHoneypot: false,
      noSellLiquidity: false,
      tradeAmountUsd: 2400,
      stopLossPct: 20,
    });
    expect(jitoVerdict.level).toBe("safe");
    const mintCheck = jitoVerdict.checks.find((c) => c.id === "mint");
    expect(mintCheck?.status).toBe("pass");
    expect(mintCheck?.detailVi).toContain("Stake Pool PDA");
    expect(mintCheck?.detailVi).not.toContain("cầu nối");
  });
});
