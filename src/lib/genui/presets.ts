import { formatUsdCompact } from "@/lib/format";
import {
  buildDcaLadderFallbackSpec,
  buildGenUiMarketContext,
  buildLeverageLpCashflowFallbackSpec,
  evaluateGenUiApp,
  parseAndNormalizeGenUiAppSpec,
  type GenUiAppSpec,
  type GenUiMarketExtras,
  type GenUiMathAudit,
  type GenUiWidgetSpec,
  type HistoricalCandlePoint,
  type HistoricalGoldPoint,
} from "@/lib/genui-engine";
import { computeClmmBaseWeight } from "@/lib/harness/quant-calculator";
import {
  verifyAndAttachMathAudit,
  verifyGenUiSpecMath,
} from "@/lib/harness/math-verifier";
import { verifySpecSemanticFidelity } from "@/lib/harness/semantic-fidelity";
import {
  SOL_MINT,
  USDC_MINT,
  evaluatePreTradeVerdict,
  type PreTradeVerdictSummary,
} from "@/lib/solana-onchain";
import type { WalletSurgeryReport } from "@/lib/solana-wallet-surgery";
import type { SolanaPool } from "@/lib/types";
import { createDefaultCustomCalcConfig } from "@/whiteboard/layout";
import type { CustomCalcConfig, WhiteboardGraphState } from "@/whiteboard/types";
import { buildComposableDeFiChainSpec } from "./composable-chain";
import {
  clamp,
  classifyPromptIntent,
  extractParamOverrides,
  extractPromptSymbols,
  isCrossAssetSpotVsLpPrompt,
  isGenUiModificationPrompt,
  isHistoricalBacktestPrompt,
  isMultiBranchAllocationPrompt,
  isMultiPoolStrategyPrompt,
  isMultiProtocolChainPrompt,
  isQuickVerdictPrompt,
  isUnleveragedLpVsHodlPrompt,
  isWalletSurgeryPrompt,
  resolveIntentWithMarketPrices,
  type PromptIntentContext,
} from "./intent";
import type {
  BespokeGenUiFallbackMatch,
  DeclarativeNodeSpec,
  GatheredEvidence,
  LlmActionPlan,
  MultiPoolScanEvidence,
} from "./types";

export function buildDynamicFollowUpPrompts(
  graph: WhiteboardGraphState,
  symbol: string,
  capitalUsd: number,
  isVi: boolean
): string[] {
  const existingKinds = new Set(graph.nodes.map((n) => n.kind));
  const capText = `$${capitalUsd.toLocaleString("en-US")}`;
  const suggestions: string[] = [];

  if (existingKinds.has("genui-app")) {
    suggestions.push(
      isVi
        ? `Thêm thanh trượt trừ phí trượt giá 1.2% và cột so sánh với giữ USDC`
        : `Add a 1.2% slippage slider and a Hold-USDC comparison column`
    );
  }
  if (!existingKinds.has("clmm-monte-carlo")) {
    suggestions.push(
      isVi
        ? `Thế nếu đem ${capText} đi rải LP cho ${symbol} thì xác suất lọt khung 30 ngày thế nào?`
        : `What if I deploy ${capText} into a 30d ${symbol} CLMM LP range?`
    );
  }
  if (!existingKinds.has("stress-hedge")) {
    suggestions.push(
      isVi
        ? `Nếu tuần tới SOL sập 25% thì vị thế ${symbol} lỗ bao nhiêu và phòng vệ sao?`
        : `If SOL crashes 25% next week, how much does ${symbol} lose and how do I hedge?`
    );
  }
  if (!existingKinds.has("jupiter-routing")) {
    suggestions.push(
      isVi
        ? `Nối thêm bảng kiểm tra đường đi và trượt giá Jupiter cho lệnh ${capText}`
        : `Append Jupiter multi-hop routing & slippage audit for ${capText}`
    );
  }
  if (!existingKinds.has("rwa-basket")) {
    suggestions.push(
      isVi
        ? `Phối rổ phòng thủ ${symbol} + 30% Vàng PAXG + 20% USDC backtest 90 ngày`
        : `Backtest a 90d ${symbol} + 30% PAXG Gold + 20% USDC basket`
    );
  }
  if (!existingKinds.has("safety-xray")) {
    suggestions.push(
      isVi
        ? `Nối thêm bảng X-Ray kiểm tra Token-2022 và cá mập của ${symbol}`
        : `Append Token-2022 bytecode & whale tape Safety X-Ray for ${symbol}`
    );
  }
  if (suggestions.length < 3) {
    suggestions.push(
      isVi
        ? `Tách 2 nhánh What-If so sánh Tight LP vs Wide LP cho ${capText}`
        : `Fork 2 What-If branches comparing Tight LP vs Wide LP on ${capText}`
    );
  }

  return suggestions.slice(0, 3);
}

export function detectCustomCalcFromPrompt(
  prompt: string,
  pool: SolanaPool | null
): CustomCalcConfig | null {
  const lower = prompt.toLowerCase();

  // 1. Inverted Goal-Seek LP
  if (
    /cần\s*(?:tối thiểu\s*)?bao nhiêu vốn|kiếm\s*\$?\s*[\d,]+.*(?:tháng|month|mo)|target\s+monthly|goal[\s-]?seek|mục tiêu.*(?:tháng|phí)|tiền phí.*tháng|rủi ro văng khung|minimum.*capital/i.test(
      lower
    )
  ) {
    const feeMatch = prompt.match(
      /\$\s*([\d,]+(?:\.\d+)?)\s*(?:\/tháng|\/mo|mỗi tháng|per month|monthly)?|([\d,]+)\s*(?:usd|usdc)\s*(?:\/tháng|mỗi tháng)/i
    );
    const targetFee = feeMatch
      ? Math.max(
          50,
          Math.min(20000, Number((feeMatch[1] || feeMatch[2]).replace(/,/g, "")) || 400)
        )
      : 400;
    const riskMatch = prompt.match(
      /(?:dưới|under|<=|<|max|tối đa|văng khung[^\d]{0,12}|risk[^\d]{0,12})\s*(\d{1,2})\s*%/i
    );
    const maxRisk = riskMatch ? clamp(Number(riskMatch[1]) || 20, 5, 60) : 20;
    return createDefaultCustomCalcConfig("goal-seek-lp", pool, {
      varA: targetFee,
      varB: maxRisk,
    });
  }

  // 2. Underwater Bag Recovery
  if (
    /đu đỉnh|kẹp hàng|gỡ lỗ|về bờ|bag recovery|underwater|stuck|gồng lỗ|trung bình giá/i.test(
      lower
    )
  ) {
    const priceMatch = prompt.match(/(?:giá|entry|mua ở|at)\s*\$?\s*([\d,]+(?:\.\d+)?)/i);
    const entryOverride = priceMatch ? Number(priceMatch[1].replace(/,/g, "")) : undefined;
    const sizeMatch = prompt.match(/\$\s*([\d,]+(?:\.\d+)?)\s*(k)?\b/i);
    const stuckOverride = sizeMatch
      ? Number(sizeMatch[1].replace(/,/g, "")) * (sizeMatch[2] ? 1000 : 1)
      : undefined;
    return createDefaultCustomCalcConfig("bag-recovery", pool, {
      ...(entryOverride && Number.isFinite(entryOverride) ? { varA: entryOverride } : {}),
      ...(stuckOverride && Number.isFinite(stuckOverride) && stuckOverride >= 100
        ? { varB: stuckOverride }
        : {}),
    });
  }

  // 3. RWA Reference Spread
  if (
    /lệch giá|depeg|chênh lệch\s*(?:nasdaq|tradfi|giá)|tradfi|\barbitrage\b|\barb\b|premium|discount|cuối tuần/i.test(
      lower
    )
  ) {
    const refMatch = prompt.match(
      /(?:nasdaq|tradfi|close|đóng cửa|ref)\s*(?:ở|at|=|:)?\s*\$?\s*([\d,]+(?:\.\d+)?)/i
    );
    const refOverride = refMatch ? Number(refMatch[1].replace(/,/g, "")) : undefined;
    const sizeMatch = prompt.match(/(?:size|lệnh|vốn|trade)\s*\$?\s*([\d,]+(?:\.\d+)?)\s*(k)?\b/i);
    const sizeOverride = sizeMatch
      ? Number(sizeMatch[1].replace(/,/g, "")) * (sizeMatch[2] ? 1000 : 1)
      : undefined;
    return createDefaultCustomCalcConfig("rwa-weekend-arb", pool, {
      ...(refOverride && Number.isFinite(refOverride) ? { varA: refOverride } : {}),
      ...(sizeOverride && Number.isFinite(sizeOverride) ? { varB: sizeOverride } : {}),
    });
  }

  return null;
}

export function resolveNodeCustomCalc(
  spec: DeclarativeNodeSpec,
  prompt: string,
  pool: SolanaPool | null
): CustomCalcConfig | undefined {
  if (spec.kind !== "custom-calc") return undefined;
  const fromPrompt = detectCustomCalcFromPrompt(prompt, pool);
  if (spec.customCalc) {
    const defaults = createDefaultCustomCalcConfig(
      spec.customCalc.mode,
      pool,
      spec.customCalc.values
    );
    return {
      mode: spec.customCalc.mode,
      formulaNote: spec.customCalc.formulaNote || defaults.formulaNote,
      sliders:
        spec.customCalc.sliders && spec.customCalc.sliders.length > 0
          ? spec.customCalc.sliders
          : defaults.sliders,
      values: {
        ...(defaults.values ?? {}),
        ...(spec.customCalc.values ?? {}),
      },
    };
  }
  return fromPrompt ?? createDefaultCustomCalcConfig("goal-seek-lp", pool);
}

export function extractDefaultGenUiValues(spec: GenUiAppSpec): Record<string, number> {
  const values: Record<string, number> = {};
  for (const inp of spec.inputs) {
    values[inp.key] = inp.defaultValue;
  }
  return values;
}

export function mergeCompatibleGenUiValues(
  newSpec: GenUiAppSpec,
  previousValues?: Record<string, number>,
  previousSpec?: GenUiAppSpec
): Record<string, number> {
  const merged = extractDefaultGenUiValues(newSpec);
  if (!previousValues) return merged;
  const oldDefaults = new Map<string, number>();
  for (const inp of previousSpec?.inputs ?? []) {
    oldDefaults.set(inp.key, inp.defaultValue);
  }

  for (const inp of newSpec.inputs) {
    const prev = previousValues[inp.key];
    if (prev === undefined || !Number.isFinite(prev)) continue;
    const oldDefault = oldDefaults.get(inp.key);
    if (
      oldDefault !== undefined &&
      prev === oldDefault &&
      inp.defaultValue !== oldDefault
    ) {
      merged[inp.key] = inp.defaultValue;
      continue;
    }
    merged[inp.key] =
      inp.kind === "toggle" ? (prev ? 1 : 0) : clamp(prev, inp.min, inp.max);
  }
  return merged;
}

export function buildEvidenceMarketContext(
  evidence: GatheredEvidence,
  fallbackPool?: SolanaPool | null
): Record<string, number> {
  const pool = evidence.primaryPool ?? fallbackPool ?? null;
  const vol = evidence.volatility;
  const extras: GenUiMarketExtras | undefined = vol
    ? {
        sigmaAnnual: vol.sigmaAnnualPct / 100,
        high30d: vol.high30d,
        low30d: vol.low30d,
      }
    : undefined;
  return buildGenUiMarketContext(pool, extras);
}

export function buildWalletPortfolioStressSpec(
  pool: SolanaPool | null,
  initialPortfolioUsd: number,
  isVi = false,
): GenUiAppSpec {
  const sym = pool?.baseSymbol ?? "SOL";
  const maxUsd = Math.max(250_000, Math.round(initialPortfolioUsd * 2.5));
  const stepUsd = initialPortfolioUsd >= 100_000 ? 5_000 : 500;
  return {
    version: "1.0",
    badge: isVi ? "Stress-test danh mục" : "Portfolio Stress Test",
    subtitle: isVi
      ? `Kịch bản giảm giá ${sym}, phí CLMM LP & phòng vệ USDC/PAXG`
      : `${sym} drawdown stress-test, LP fees & USDC/PAXG hedge`,
    inputs: [
      {
        key: "portfolioUsd",
        label: isVi ? "Tổng giá trị ví ($)" : "Wallet Value",
        kind: "slider",
        min: 500,
        max: maxUsd,
        step: stepUsd,
        defaultValue: clamp(Math.round(initialPortfolioUsd), 500, maxUsd),
        unit: "$",
      },
      {
        key: "lpAllocPct",
        label: isVi ? "Tỷ trọng CLMM LP (%)" : "CLMM LP Allocation",
        kind: "slider",
        min: 0,
        max: 80,
        step: 1,
        defaultValue: 35,
        unit: "%",
      },
      {
        key: "hedgeAllocPct",
        label: isVi ? "Khiên USDC + PAXG (%)" : "USDC + PAXG Shield",
        kind: "slider",
        min: 0,
        max: 70,
        step: 1,
        defaultValue: 25,
        unit: "%",
      },
      {
        key: "solShockPct",
        label: isVi ? "Kịch bản biến động SOL" : "SOL Shock Scenario",
        kind: "slider",
        min: -50,
        max: 80,
        step: 1,
        defaultValue: -25,
        unit: "%",
      },
      {
        key: "horizonDays",
        label: isVi ? "Kỳ hạn mô phỏng" : "Horizon",
        kind: "slider",
        min: 14,
        max: 180,
        step: 1,
        defaultValue: 90,
        unit: isVi ? "ngày" : "d",
      },
    ],
    computed: [
      { key: "shockRatio", formula: "max(1 + solShockPct / 100, 0.05)" },
      { key: "simPrice", formula: "spotPrice * shockRatio" },
      // Strict capital conservation: effLpAllocPct + effHedgeAllocPct + spotWeightPct === 100%
      { key: "effLpAllocPct", formula: "clamp(lpAllocPct, 0, 100)" },
      { key: "effHedgeAllocPct", formula: "min(hedgeAllocPct, max(100 - effLpAllocPct, 0))" },
      { key: "spotWeightPct", formula: "max(100 - effLpAllocPct - effHedgeAllocPct, 0)" },
      { key: "unhedgedValueUsd", formula: "portfolioUsd * shockRatio" },
      {
        key: "lpFeesUsd",
        formula:
          "portfolioUsd * (effLpAllocPct / 100) * (safeDiv(160 * max(baseApr, 12), 160 + max(baseApr, 12)) / 100) * (horizonDays / 365) * if(abs(solShockPct) > 35, 0.45, 1)",
      },
      {
        key: "lpValueUsd",
        formula: "portfolioUsd * (effLpAllocPct / 100) * sqrt(shockRatio) + lpFeesUsd",
      },
      // Defensive shield: 50% USDC (0% shock) + 50% PAXG (unified +0.10 crash beta, +0.25 rally beta, 0% at 0% shock)
      {
        key: "hedgeValueUsd",
        formula:
          "portfolioUsd * (effHedgeAllocPct / 100) * (0.5 + 0.5 * (1 + (solShockPct / 100) * if(solShockPct < 0, 0.10, 0.25)))",
      },
      { key: "spotValueUsd", formula: "portfolioUsd * (spotWeightPct / 100) * shockRatio" },
      { key: "hedgedValueUsd", formula: "spotValueUsd + lpValueUsd + hedgeValueUsd" },
      { key: "netPnlUsd", formula: "hedgedValueUsd - portfolioUsd" },
      { key: "netPnlVnd", formula: "netPnlUsd * usdToVnd" },
      { key: "drawdownPct", formula: "pct(hedgedValueUsd - portfolioUsd, max(portfolioUsd, 1))" },
      { key: "drawdownSavedUsd", formula: "hedgedValueUsd - unhedgedValueUsd" },
    ],
    widgets: [
      {
        type: "kpi-grid",
        title: isVi ? "Dự phóng Lãi/Lỗ & Phòng vệ Ví" : "Wallet Stress & Yield Projection",
        items: [
          { label: isVi ? "Lãi/Lỗ ròng có phòng vệ" : "Hedged Net PnL", formula: "netPnlUsd", format: "usd_signed", positiveWhen: "gt0" },
          isVi
            ? { label: "Lãi/Lỗ ròng (VND)", formula: "netPnlVnd", format: "vnd", positiveWhen: "gt0" }
            : { label: "Hedged Return (%)", formula: "drawdownPct", format: "pct_signed", positiveWhen: "gt0" },
          { label: isVi ? "Giảm lỗ so với giữ Spot" : "Drawdown Saved vs Spot", formula: "drawdownSavedUsd", format: "usd_signed", positiveWhen: "gt0" },
          { label: isVi ? "Phí LP dự kiến" : "LP Fee Yield", formula: "lpFeesUsd", format: "usd", positiveWhen: "gt0" },
        ],
      },
      {
        type: "alert",
        conditionFormula: "drawdownPct <= -20",
        severity: "danger",
        title: isVi ? "Cảnh báo sụt giảm sâu" : "Deep Portfolio Drawdown",
        message: isVi
          ? "Mức sụt giảm danh mục vượt -20% ở kịch bản này — nên tăng tỷ trọng khiên USDC/PAXG."
          : "Wallet drawdown exceeds -20% under this SOL shock — increase USDC/PAXG shield allocation.",
        metricFormula: "drawdownPct",
        metricFormat: "pct_signed",
      },
      {
        type: "gauge",
        label: isVi ? "Mức độ sụt giảm danh mục" : "Hedged Drawdown Severity",
        valueFormula: "max(-drawdownPct, 0)",
        min: 0,
        max: 60,
        warnAt: 12,
        dangerAt: 25,
        format: "pct",
      },
      {
        type: "chart",
        title: isVi ? "LP + Phòng vệ vs Giữ Spot" : "Hedged + LP vs Spot",
        chartType: "area",
        xVar: "solShockPct",
        xMin: -50,
        xMax: 80,
        steps: 27,
        xLabel: isVi ? "Biến động SOL" : "SOL Shock",
        xFormat: "pct_signed",
        yFormat: "usd_signed",
        referenceXFormula: "solShockPct",
        referenceXLabel: isVi ? "Kịch bản" : "Shock",
        zeroLine: true,
        series: [
          { key: "hedgedPnl", label: isVi ? "LP + Phòng vệ" : "Hedged + LP PnL", formula: "netPnlUsd", color: "emerald" },
          { key: "spotPnl", label: isVi ? "Chỉ giữ Spot" : "Unhedged Spot PnL", formula: "unhedgedValueUsd - portfolioUsd", color: "rose" },
        ],
      },
      {
        type: "scenario-table",
        title: isVi ? "Sốc giá SOL" : "SOL Price Shocks",
        rowVar: "solShockPct",
        rowValues: [-50, -30, -15, 0, 30, 80],
        rowLabel: isVi ? "Biến động SOL" : "SOL Shock",
        rowLabelFormat: "pct_signed",
        columns: [
          { label: isVi ? "Giá SOL" : "SOL Price", formula: "simPrice", format: "price" },
          { label: isVi ? "Lãi/Lỗ có phòng vệ" : "Hedged PnL", formula: "netPnlUsd", format: "usd_signed", highlightNegative: true },
          isVi
            ? { label: "Lãi/Lỗ (VND)", formula: "netPnlVnd", format: "vnd", highlightNegative: true }
            : { label: "PnL (%)", formula: "drawdownPct", format: "pct_signed", highlightNegative: true },
          { label: isVi ? "Tiết kiệm so với Spot" : "Saved vs Spot", formula: "drawdownSavedUsd", format: "usd_signed" },
        ],
      },
      {
        type: "breakdown",
        title: isVi ? "Phân bổ danh mục" : "Portfolio Split",
        items: [
          { label: isVi ? "Spot" : "Spot", formula: "spotValueUsd", format: "usd", color: "sky" },
          { label: isVi ? "CLMM LP + Phí" : "CLMM LP + Fees", formula: "lpValueUsd", format: "usd", color: "emerald" },
          { label: isVi ? "USDC + PAXG" : "USDC + PAXG", formula: "hedgeValueUsd", format: "usd", color: "amber" },
        ],
      },
    ],
  };
}

export interface BuildClmmLpVsHodlOptions {
  pool: SolanaPool | null;
  capitalUsd?: number;
  rangePct?: number;
  rangeMinPct?: number;
  rangeMaxPct?: number;
  horizonDays?: number;
  isVi?: boolean;
  repaired?: boolean;
  candles90d?: HistoricalCandlePoint[];
  ohlcvSource?: string;
}

export function buildClmmLpVsHodlSpec(
  options: BuildClmmLpVsHodlOptions,
): GenUiAppSpec {
  const {
    pool,
    capitalUsd,
    rangePct,
    rangeMinPct,
    rangeMaxPct,
    horizonDays,
    isVi = true,
    repaired = false,
    candles90d,
    ohlcvSource,
  } = options;
  const sym = pool?.baseSymbol ?? "SOL";
  const quoteSym = pool?.quoteSymbol ?? "USDC";

  const rawCap =
    capitalUsd !== undefined && Number.isFinite(capitalUsd) && capitalUsd >= 500
      ? Math.round(capitalUsd)
      : 5_000;
  const maxCap = Math.max(50_000, Math.ceil((rawCap * 4) / 500) * 500);
  const capDefault = clamp(rawCap, 500, maxCap);
  const capStep =
    capDefault % 500 === 0 ? 500 : capDefault % 100 === 0 ? 100 : 50;

  const hasAsymmetricRange =
    rangeMinPct !== undefined &&
    rangeMaxPct !== undefined &&
    Number.isFinite(rangeMinPct) &&
    Number.isFinite(rangeMaxPct) &&
    Math.abs(Math.abs(rangeMinPct) - Math.abs(rangeMaxPct)) >= 1;

  const lowerDefault =
    rangeMinPct !== undefined && Number.isFinite(rangeMinPct)
      ? Math.round(clamp(Math.abs(rangeMinPct), 5, 75))
      : 15;
  const upperDefault =
    rangeMaxPct !== undefined && Number.isFinite(rangeMaxPct)
      ? Math.round(clamp(Math.abs(rangeMaxPct), 5, 120))
      : 15;

  const rawRange =
    rangePct !== undefined && Number.isFinite(rangePct)
      ? Math.round(clamp(Math.abs(rangePct), 5, 80))
      : 15;
  const rangeDefault = clamp(rawRange, 5, 80);

  const dexText = `${pool?.dexId ?? ""} ${pool?.dexName ?? ""}`.toLowerCase();
  const lpProtocol: "orca" | "raydium" | "meteora" = dexText.includes("raydium")
    ? "raydium"
    : dexText.includes("meteora")
      ? "meteora"
      : "orca";
  const lpDexLabel =
    lpProtocol === "raydium"
      ? "Raydium CLMM"
      : lpProtocol === "meteora"
        ? "Meteora DLMM"
        : "Orca Whirlpool";

  const daysDefault =
    horizonDays !== undefined && Number.isFinite(horizonDays)
      ? Math.round(clamp(horizonDays, 7, 180))
      : 30;

  const liveBaseAprRaw =
    pool && Number.isFinite(pool.estimatedBaseApr) && pool.estimatedBaseApr > 0
      ? pool.estimatedBaseApr
      : 45;
  // Cap default ±20% pool reference APR at a realistic 120% (never raw 450%)
  const baseAprDefault = Math.max(
    10,
    Math.round(clamp(liveBaseAprRaw, 10, 120) / 5) * 5,
  );
  // Always provide >= 1.65x headroom above default APR so the slider never boots pinned at 100%
  const baseAprMax = Math.max(
    200,
    Math.ceil((baseAprDefault * 1.65) / 25) * 25,
  );

  const rangeInputs: GenUiAppSpec["inputs"] = hasAsymmetricRange
    ? [
        {
          key: "lowerRangePct",
          label: isVi ? "Biên dưới khung giá (-%)" : "Lower Range Bound (-%)",
          kind: "slider",
          min: 5,
          max: 75,
          step: 1,
          defaultValue: lowerDefault,
          unit: "%",
        },
        {
          key: "upperRangePct",
          label: isVi ? "Biên trên khung giá (+%)" : "Upper Range Bound (+%)",
          kind: "slider",
          min: 5,
          max: 120,
          step: 1,
          defaultValue: upperDefault,
          unit: "%",
        },
      ]
    : [
        {
          key: "rangePct",
          label: isVi ? "Biên khung giá ± (%)" : "Price Range ± (%)",
          kind: "slider",
          min: 5,
          max: 80,
          step: 1,
          defaultValue: rangeDefault,
          unit: "%",
        },
      ];

  const spec: GenUiAppSpec = {
    version: "1.0",
    badge: isVi
      ? `LP ${sym}/${quoteSym} so với Spot`
      : `${sym}/${quoteSym} LP vs Spot`,
    subtitle: isVi
      ? `Thanh khoản tập trung ${sym}/${quoteSym} so với giữ Spot`
      : `Concentrated ${sym}/${quoteSym} liquidity vs holding Spot`,
    swapTargetSymbol: sym,
    ...(pool?.address ? { swapTargetPoolAddress: pool.address } : {}),
    inputs: [
      {
        key: "capitalUsd",
        label: isVi ? "Vốn LP ($)" : "LP Capital ($)",
        kind: "slider",
        min: 500,
        max: maxCap,
        step: capStep,
        defaultValue: capDefault,
        unit: "$",
      },
      ...rangeInputs,
      {
        key: "horizonDays",
        label: isVi ? "Số ngày giữ LP" : "Holding Horizon",
        kind: "slider",
        min: 7,
        max: 180,
        step: 1,
        defaultValue: daysDefault,
        unit: isVi ? "ngày" : "d",
      },
      {
        key: "baseAprPct",
        label: isVi ? "APR tham chiếu pool" : "Pool Reference APR",
        kind: "slider",
        min: 5,
        max: baseAprMax,
        step: 1,
        defaultValue: baseAprDefault,
        unit: "%",
      },
      {
        key: "shockPct",
        label: isVi ? "Kịch bản giá (%)" : "Price Shock (%)",
        kind: "slider",
        min: -50,
        max: 100,
        step: 1,
        defaultValue: 0,
        unit: "%",
      },
    ],
    computed: [
      {
        key: "pa",
        formula: hasAsymmetricRange
          ? "spotPrice * max(1 - lowerRangePct / 100, 0.05)"
          : "spotPrice * max(1 - rangePct / 100, 0.05)",
      },
      {
        key: "pb",
        formula: hasAsymmetricRange
          ? "spotPrice * (1 + upperRangePct / 100)"
          : "spotPrice * (1 + rangePct / 100)",
      },
      { key: "sqrtP0", formula: "sqrt(max(spotPrice, 0.000001))" },
      { key: "sqrtPa", formula: "sqrt(max(pa, 0.000001))" },
      { key: "sqrtPb", formula: "sqrt(max(pb, 0.000001))" },
      {
        key: "unitVal0",
        formula: "(sqrtP0 - sqrtPa) + spotPrice * (safeDiv(1, sqrtP0) - safeDiv(1, sqrtPb))",
      },
      { key: "L", formula: "safeDiv(capitalUsd, max(unitVal0, 0.000001))" },
      { key: "x0", formula: "L * (safeDiv(1, sqrtP0) - safeDiv(1, sqrtPb))" },
      { key: "y0", formula: "L * (sqrtP0 - sqrtPa)" },
      // Exact V3 initial deposit leg values at entry spotPrice (baseEntryUsd + quoteEntryUsd === capitalUsd)
      { key: "baseEntryUsd", formula: "x0 * spotPrice" },
      { key: "quoteEntryUsd", formula: "y0" },
      { key: "simPrice", formula: "spotPrice * max(1 + shockPct / 100, 0.05)" },
      { key: "hodlValueUsd", formula: "x0 * simPrice + y0" },
      { key: "spot100Usd", formula: "capitalUsd * safeDiv(simPrice, max(spotPrice, 0.000001))" },
      {
        key: "lpBaseValUsd",
        formula:
          "if(simPrice <= pa, L * (safeDiv(1, sqrtPa) - safeDiv(1, sqrtPb)) * simPrice, if(simPrice >= pb, 0, L * (safeDiv(1, sqrt(max(simPrice, 0.000001))) - safeDiv(1, sqrtPb)) * simPrice))",
      },
      {
        key: "lpQuoteValUsd",
        formula:
          "if(simPrice <= pa, 0, if(simPrice >= pb, L * (sqrtPb - sqrtPa), L * (sqrt(max(simPrice, 0.000001)) - sqrtPa)))",
      },
      { key: "lpPosUsd", formula: "lpBaseValUsd + lpQuoteValUsd" },
      {
        key: "ilUsd",
        formula: "if(abs(shockPct) < 0.0001, 0, min(lpPosUsd - hodlValueUsd, 0))",
      },
      { key: "ilPct", formula: "pct(ilUsd, max(hodlValueUsd, 1))" },
      {
        key: "rawConc",
        formula:
          "safeDiv(2, max(2 - sqrt(safeDiv(pa, max(spotPrice, 0.000001))) - sqrt(safeDiv(max(spotPrice, 0.000001), max(pb, 0.000001))), 0.04))",
      },
      { key: "relMult", formula: "safeDiv(rawConc, 10.3787)" },
      {
        key: "anchoredBaseApr",
        formula:
          "if(baseAprPct <= 200, baseAprPct, 200 + safeDiv(40 * (baseAprPct - 200), 40 + (baseAprPct - 200)))",
      },
      {
        key: "effAprPct",
        formula:
          "safeDiv(260 * anchoredBaseApr * relMult, max((260 - anchoredBaseApr) + anchoredBaseApr * relMult, 0.01))",
      },
      { key: "inRange", formula: "if(simPrice > pa && simPrice < pb, 1, 0)" },
      {
        key: "lpFeesUsd",
        formula: "capitalUsd * (effAprPct / 100) * (horizonDays / 365) * if(inRange == 1, 1, 0)",
      },
      { key: "lpTotalUsd", formula: "lpPosUsd + lpFeesUsd" },
      { key: "lpNetPnlUsd", formula: "lpTotalUsd - capitalUsd" },
      { key: "hodlNetPnlUsd", formula: "hodlValueUsd - capitalUsd" },
      { key: "spotNetPnlUsd", formula: "spot100Usd - capitalUsd" },
      { key: "lpVsHodlUsd", formula: "lpTotalUsd - hodlValueUsd" },
    ],
    widgets: [
      {
        type: "alert",
        conditionFormula: "inRange == 0",
        severity: "warning",
        title: isVi ? "Ngoài khung giá — tạm dừng phí LP" : "Out of range — LP fees paused",
        message: isVi
          ? "Giá ra ngoài biên độ tập trung: vị thế chuyển 100% sang một tài sản và tạm dừng tích phí LP (0%)."
          : "Price left your range: position shifted 100% into one asset and LP fee accrual paused (0%).",
        metricFormula: "ilPct",
        metricFormat: "pct_signed",
      },
      {
        type: "kpi-grid",
        title: isVi ? "Tổng quan LP" : "LP Summary",
        items: [
          {
            label: isVi ? "Lãi/Lỗ ròng LP" : "LP Net PnL",
            formula: "lpNetPnlUsd",
            format: "usd_signed",
            positiveWhen: "gt0",
          },
          {
            label: isVi ? "Phí LP dự kiến" : "Est. LP Fees",
            formula: "lpFeesUsd",
            format: "usd",
            positiveWhen: "gt0",
          },
          {
            label: "Impermanent Loss (%)",
            formula: "ilPct",
            format: "pct_signed",
            positiveWhen: "gt0",
          },
          {
            label: isVi ? "APR hiệu dụng" : "Effective APR",
            formula: "effAprPct",
            format: "pct",
            positiveWhen: "gt0",
          },
          {
            label: isVi ? "Giá sàn khung (Pa)" : "Lower Bound (Pa)",
            formula: "pa",
            format: "price",
            positiveWhen: "neutral",
          },
          {
            label: isVi ? "Giá trần khung (Pb)" : "Upper Bound (Pb)",
            formula: "pb",
            format: "price",
            positiveWhen: "neutral",
          },
        ],
      },
      ...(candles90d && candles90d.length >= 3
        ? [
            {
              type: "historical-backtest" as const,
              title: isVi
                ? `Backtest 90 ngày (${sym}/${quoteSym})`
                : `90d Backtest (${sym}/${quoteSym})`,
              strategy: "clmm-lp" as const,
              symbol: sym,
              source:
                ohlcvSource === "fallback"
                  ? isVi
                    ? "Dữ liệu dự phòng"
                    : "Fallback Series"
                  : ohlcvSource === "coingecko-pro"
                    ? "CoinGecko Pro 90d OHLCV"
                    : "CoinGecko 90d OHLCV",
              ...(ohlcvSource === "fallback" ? { isSyntheticFallback: true } : {}),
              capitalVar: "capitalUsd",
              ...(hasAsymmetricRange
                ? {
                    lowerRangeVar: "lowerRangePct",
                    upperRangeVar: "upperRangePct",
                  }
                : { rangeVar: "rangePct" }),
              baseAprVar: "baseAprPct",
              strategyLabel: isVi ? "LP + Phí" : "LP + Fees",
              benchmarkLabel: isVi
                ? `HODL đầu kỳ (${sym}+${quoteSym})`
                : `Initial Split HODL (${sym}+${quoteSym})`,
              candles: candles90d,
            },
          ]
        : []),
      {
        type: "scenario-table",
        title: isVi ? `Sốc giá ${sym}` : `${sym} Price Shocks`,
        rowVar: "shockPct",
        rowValues: [-30, -15, -5, 0, 15, 30, 40],
        rowLabel: isVi ? "Sốc giá" : "Shock",
        rowLabelFormat: "pct_signed",
        columns: [
          {
            label: isVi ? `Giá ${sym}` : `${sym} Price`,
            formula: "simPrice",
            format: "price",
          },
          {
            label: "IL (%)",
            formula: "ilPct",
            format: "pct_signed",
            highlightNegative: true,
          },
          {
            label: isVi ? "Phí LP" : "LP Fees",
            formula: "lpFeesUsd",
            format: "usd",
          },
          {
            label: isVi ? "LP ròng" : "LP Net",
            formula: "lpNetPnlUsd",
            format: "usd_signed",
            highlightNegative: true,
          },
          {
            label: isVi ? "So với Spot" : "vs Spot",
            formula: "lpTotalUsd - spot100Usd",
            format: "usd_signed",
            highlightNegative: true,
          },
        ],
      },
      {
        type: "chart",
        title: isVi
          ? `PnL so với giữ ${sym}`
          : `PnL vs Hold ${sym}`,
        chartType: "area",
        xVar: "shockPct",
        xMin: -40,
        xMax: 50,
        steps: 37,
        xLabel: isVi ? "Kịch bản giá" : "Price Shock",
        xFormat: "pct_signed",
        yFormat: "usd_signed",
        referenceXFormula: "shockPct",
        referenceXLabel: isVi ? "Kịch bản" : "Shock",
        zeroLine: true,
        series: [
          {
            key: "lpNet",
            label: isVi ? "LP + Phí" : "LP + Fees",
            formula: "lpNetPnlUsd",
            color: "emerald",
          },
          {
            key: "spotNet",
            label: isVi ? `Spot ${sym}` : `Spot ${sym}`,
            formula: "spotNetPnlUsd",
            color: "sky",
          },
          {
            key: "hodlNet",
            label: isVi ? "HODL đầu kỳ" : "Initial HODL",
            formula: "hodlNetPnlUsd",
            color: "amber",
          },
        ],
      },
      {
        type: "breakdown",
        title: isVi
          ? `Tỷ lệ nạp LP (${sym} + ${quoteSym})`
          : `LP Deposit Split (${sym} + ${quoteSym})`,
        items: [
          {
            label: sym,
            formula: "baseEntryUsd",
            format: "usd",
            color: "sky",
          },
          {
            label: quoteSym,
            formula: "quoteEntryUsd",
            format: "usd",
            color: "amber",
          },
        ],
      },
    ],
    executionSteps: [
      {
        id: "step_prep_base",
        protocol: "jupiter",
        action: "swap",
        title: isVi
          ? `Đổi ${quoteSym} → ${sym}`
          : `Swap ${quoteSym} → ${sym}`,
        subtitle: isVi
          ? `Đổi ${quoteSym} → ${sym} qua Jupiter`
          : `Swap ${quoteSym} → ${sym} via Jupiter`,
        inputSymbol: quoteSym,
        outputSymbol: sym,
        amountFormula: "baseEntryUsd",
        fundingSource: "lp-prep",
        feedsLpStepId: "step_clmm_lp",
        ...(pool?.quoteMint ? { inputMint: pool.quoteMint } : {}),
        ...(pool?.baseMint ? { outputMint: pool.baseMint } : {}),
        ...(pool?.address ? { poolAddress: pool.address } : {}),
      },
      {
        id: "step_clmm_lp",
        protocol: lpProtocol,
        action: "lp",
        title: isVi
          ? `Nạp LP ${sym}/${quoteSym}`
          : `Deposit ${sym}/${quoteSym} LP`,
        subtitle: isVi
          ? `Nạp cặp ${sym}/${quoteSym} trên ${lpDexLabel}`
          : `Add ${sym}/${quoteSym} LP on ${lpDexLabel}`,
        inputSymbol: sym,
        secondaryInputSymbol: quoteSym,
        outputSymbol: sym,
        amountFormula: "capitalUsd",
        rangeLowFormula: hasAsymmetricRange ? "lowerRangePct" : "rangePct",
        rangeHighFormula: hasAsymmetricRange ? "upperRangePct" : "rangePct",
        dependsOnStepId: "step_prep_base",
        fundingSource: "wallet",
        ...(pool?.baseMint
          ? { inputMint: pool.baseMint, outputMint: pool.baseMint }
          : {}),
        ...(pool?.quoteMint ? { secondaryInputMint: pool.quoteMint } : {}),
        ...(pool?.address ? { poolAddress: pool.address } : {}),
      },
    ],
  };

  return verifyAndAttachMathAudit(spec, pool, repaired);
}

function parseCoinGeckoAuthorityFlag(val: string | null | undefined): boolean | null {
  if (!val) return null;
  const lower = val.trim().toLowerCase();
  if (!lower || ["no", "false", "none", "revoked", "disabled", "null"].includes(lower)) {
    return false;
  }
  return true;
}

export function buildVerdictChecklistFromEvidence(
  evidence?: GatheredEvidence,
  pool?: SolanaPool | null,
  tradeAmountUsd?: number,
  stopLossPct = 20,
): PreTradeVerdictSummary {
  const poolMint = pool?.baseMint?.trim() || null;
  const primaryMint = evidence?.primaryPool?.baseMint?.trim() || null;
  const poolHasDedicatedEvidence = Boolean(
    poolMint &&
      (evidence?.risksByMint?.[poolMint] || evidence?.jupiterByMint?.[poolMint]),
  );
  const initialPool =
    pool && (!primaryMint || (poolMint !== primaryMint && poolHasDedicatedEvidence))
      ? pool
      : (evidence?.primaryPool ?? pool ?? null);
  const targetMint =
    (initialPool?.baseMint ?? evidence?.risk?.mint ?? "").trim() || null;

  // Strictly match risk & pool by mint address so multi-token comparisons NEVER mix Token A's symbol with Token B's mint
  const risk =
    (targetMint ? evidence?.risksByMint?.[targetMint] : undefined) ??
    (evidence?.risk && (!targetMint || evidence.risk.mint.trim() === targetMint)
      ? evidence.risk
      : null);
  const resolvedPool =
    initialPool ??
    (risk?.mint ? evidence?.poolsByMint?.[risk.mint.trim()] : undefined) ??
    null;

  const rawJup =
    (targetMint ? evidence?.jupiterByMint?.[targetMint]?.quote : undefined) ??
    (evidence?.jupiter?.quote &&
    (!targetMint || evidence.jupiter.quote.outputMint.trim() === targetMint)
      ? evidence.jupiter.quote
      : null);
  const jup =
    rawJup && (!targetMint || rawJup.outputMint.trim() === targetMint) ? rawJup : null;

  const mintAuthorityActive = risk
    ? risk.onChain.ok
      ? Boolean(risk.onChain.mintAuthority)
      : parseCoinGeckoAuthorityFlag(risk.coingecko.mintAuthority)
    : null;
  const freezeAuthorityActive = risk
    ? risk.onChain.ok
      ? Boolean(risk.onChain.freezeAuthority)
      : parseCoinGeckoAuthorityFlag(risk.coingecko.freezeAuthority)
    : null;

  const jupUnroutable =
    jup !== null &&
    jup.source === "amm-fallback" &&
    Number(jup.outAmount ?? "0") <= 0;

  const jupiterImpactPct =
    jup !== null && !jupUnroutable
      ? Number.isFinite(jup.jupiterPriceImpactPct)
        ? jup.jupiterPriceImpactPct
        : jup.priceImpactPct
      : null;

  const poolTxns24h =
    resolvedPool && (resolvedPool.buys24h > 0 || resolvedPool.sells24h > 0)
      ? resolvedPool.buys24h + resolvedPool.sells24h
      : null;

  const transferFeeBps =
    risk?.onChain.transferFeeBps ??
    risk?.onChain.extensions.transferFeeConfig?.transferFeeBasisPoints ??
    0;
  const hasTransferHook = Boolean(risk?.onChain.extensions.transferHook?.programId);

  return evaluatePreTradeVerdict({
    baseMint: resolvedPool?.baseMint ?? risk?.mint ?? null,
    baseSymbol: resolvedPool?.baseSymbol ?? risk?.symbol ?? null,
    mintAuthorityActive,
    freezeAuthorityActive,
    isToken2022: risk?.onChain.tokenProgram === "token-2022",
    hasPermanentDelegate: Boolean(
      risk?.onChain.extensions.permanentDelegate ?? risk?.onChain.permanentDelegate
    ),
    transferFeeBps,
    hasTransferHook,
    hasTransferHookAuthority: Boolean(
      !hasTransferHook && risk?.onChain.extensions.transferHook?.authority
    ),
    isPaused: Boolean(risk?.onChain.extensions.pausableConfig?.paused),
    defaultAccountStateFrozen:
      risk?.onChain.extensions.defaultAccountState?.toLowerCase() === "frozen",
    hasMintCloseAuthority: Boolean(
      risk?.onChain.extensions.mintCloseAuthority ?? risk?.onChain.mintCloseAuthority
    ),
    hasConfigurableTransferFeeAuthority: Boolean(
      transferFeeBps === 0 && risk?.onChain.extensions.transferFeeConfig?.configAuthority
    ),
    top10Pct: risk?.effectiveTop10Pct ?? null,
    tvlUsd: resolvedPool?.reserveUsd ?? null,
    volume24hUsd: resolvedPool && resolvedPool.volume24hUsd > 0 ? resolvedPool.volume24hUsd : null,
    txns24h: poolTxns24h,
    jupiterImpactPct,
    isHoneypot: risk?.coingecko.isHoneypot ?? null,
    noSellLiquidity: jupUnroutable,
    tradeAmountUsd: tradeAmountUsd ?? jup?.amountUsd ?? 2_000,
    stopLossPct,
  });
}

export function formatConciseVerdictTitle(
  verdict: PreTradeVerdictSummary,
  isVi: boolean,
): string {
  if (verdict.level === "danger") {
    return isVi
      ? `Rủi ro cao · ${verdict.failedCount} cảnh báo`
      : `High risk · ${verdict.failedCount} ${verdict.failedCount === 1 ? "issue" : "issues"}`;
  }
  if (verdict.level === "caution") {
    return isVi
      ? `Lưu ý · ${verdict.warnCount} cảnh báo`
      : `Note · ${verdict.warnCount} ${verdict.warnCount === 1 ? "warning" : "warnings"}`;
  }
  return isVi
    ? `An toàn · ${verdict.passedCount}/${verdict.totalCount} đạt`
    : `Safe · ${verdict.passedCount}/${verdict.totalCount} passed`;
}

export interface BuildQuickVerdictGenUiOptions {
  pool: SolanaPool | null;
  evidence?: GatheredEvidence;
  capitalUsd?: number;
  stopLossPct?: number;
  takeProfitPct?: number;
  isVi?: boolean;
}

function extractQuickVerdictSlTp(
  prompt: string,
  overrides?: { stopLossPct?: number; takeProfitPct?: number },
): { stopLossPct?: number; takeProfitPct?: number } {
  let sl = overrides?.stopLossPct;
  let tp = overrides?.takeProfitPct;

  if (sl === undefined) {
    const slMatch =
      prompt.match(
        /(?:cắt\s*lỗ|stop[\s-]*loss|\bsl\b)\s*(?:ở|tại|at|=|:|là|-)?\s*-?\s*(\d{1,2}(?:\.\d+)?)\s*%/i,
      ) ??
      prompt.match(
        /-\s*(\d{1,2}(?:\.\d+)?)\s*%\s*(?:cắt\s*lỗ|stop[\s-]*loss|\bsl\b)/i,
      );
    if (slMatch) {
      const parsed = Number(slMatch[1]);
      if (Number.isFinite(parsed) && parsed >= 2 && parsed <= 50) {
        sl = parsed;
      }
    }
  }

  if (tp === undefined) {
    const tpMatch =
      prompt.match(
        /(?:chốt\s*lời|take[\s-]*profit|mục\s*tiêu|\btp\b)\s*(?:ở|tại|at|=|:|là|\+)?\s*\+?\s*(\d{1,3}(?:\.\d+)?)\s*%/i,
      ) ??
      prompt.match(
        /\+?\s*(\d{1,3}(?:\.\d+)?)\s*%\s*(?:chốt\s*lời|take[\s-]*profit|\btp\b)/i,
      );
    if (tpMatch) {
      const parsed = Number(tpMatch[1]);
      if (Number.isFinite(parsed) && parsed >= 5 && parsed <= 500) {
        tp = parsed;
      }
    }
  }

  return {
    ...(sl !== undefined ? { stopLossPct: sl } : {}),
    ...(tp !== undefined ? { takeProfitPct: tp } : {}),
  };
}

export function buildQuickVerdictGenUiSpec(
  options: BuildQuickVerdictGenUiOptions,
): GenUiAppSpec {
  const {
    pool,
    evidence,
    capitalUsd,
    stopLossPct = 20,
    takeProfitPct = 25,
    isVi = true,
  } = options;
  const resolvedPool = pool ?? evidence?.primaryPool ?? null;
  const sym = resolvedPool?.baseSymbol ?? evidence?.risk?.symbol ?? "SOL";

  const rawEntry =
    capitalUsd !== undefined && Number.isFinite(capitalUsd) && capitalUsd >= 100
      ? Math.round(capitalUsd)
      : 2_000;
  const maxEntry = Math.max(25_000, Math.ceil((rawEntry * 4) / 1_000) * 1_000);
  const entryDefault = clamp(rawEntry, 100, maxEntry);
  const entryStep = entryDefault % 100 === 0 ? 100 : entryDefault % 50 === 0 ? 50 : 10;
  const slDefault = clamp(Math.round(stopLossPct), 2, 50);
  const tpMax = Math.max(
    150,
    Math.ceil(clamp(Math.round(takeProfitPct), 5, 500) / 10) * 10,
  );
  const tpDefault = clamp(Math.round(takeProfitPct), 5, tpMax);

  const verdict = buildVerdictChecklistFromEvidence(
    evidence,
    resolvedPool,
    entryDefault,
    slDefault,
  );
  const tvlUsd = resolvedPool?.reserveUsd ?? 0;

  // Resolve target-mint-isolated Jupiter quote & Token-2022 transfer fee consistently with checklist
  const targetMint = (resolvedPool?.baseMint ?? evidence?.risk?.mint ?? "").trim();
  const matchedRisk =
    (targetMint ? evidence?.risksByMint?.[targetMint] : undefined) ??
    (evidence?.risk && (!targetMint || evidence.risk.mint.trim() === targetMint)
      ? evidence.risk
      : null);
  const transferFeeBps =
    matchedRisk?.onChain.transferFeeBps ??
    matchedRisk?.onChain.extensions.transferFeeConfig?.transferFeeBasisPoints ??
    0;
  const transferFeePct = Number((Math.max(0, transferFeeBps) / 100).toFixed(4));

  const targetJupQuote =
    (targetMint ? evidence?.jupiterByMint?.[targetMint]?.quote : undefined) ??
    (evidence?.jupiter?.quote &&
    (!targetMint || evidence.jupiter.quote.outputMint.trim() === targetMint)
      ? evidence.jupiter.quote
      : null);
  const hasLiveJupiterImpact =
    targetJupQuote !== null &&
    targetJupQuote.source === "jupiter-live" &&
    Number.isFinite(
      targetJupQuote.jupiterPriceImpactPct ?? targetJupQuote.priceImpactPct,
    );
  const poolFeePct = (resolvedPool?.feeTierBps ?? 25) / 100;
  const rawSlippagePct = hasLiveJupiterImpact
    ? verdict.effectiveSlippagePct
    : Math.max(verdict.effectiveSlippagePct, poolFeePct);
  const effectiveSlippagePct = Number(clamp(rawSlippagePct, 0, 99.99).toFixed(4));
  const totalFrictionPct = Number(
    clamp(effectiveSlippagePct + transferFeePct, 0, 100).toFixed(4),
  );

  const severity: "danger" | "warning" | "ok" =
    verdict.level === "danger"
      ? "danger"
      : verdict.level === "caution"
        ? "warning"
        : "ok";

  const verdictTitle = formatConciseVerdictTitle(verdict, isVi);

  const topFails = verdict.checks
    .filter((c) => c.status === "fail" || c.status === "warn")
    .slice(0, 2)
    .map((c) => (isVi ? c.detailVi : c.detailEn));

  const formattedSlippagePct =
    effectiveSlippagePct > 0 && effectiveSlippagePct < 0.01
      ? "<0.01%"
      : `${effectiveSlippagePct.toFixed(2)}%`;

  const summaryBits = [
    isVi
      ? `Đạt ${verdict.passedCount}/${verdict.totalCount}`
      : `${verdict.passedCount}/${verdict.totalCount} passed`,
    tvlUsd > 0 ? `TVL ${formatUsdCompact(tvlUsd)}` : null,
    isVi
      ? `Trượt giá ${formattedSlippagePct}`
      : `Slippage ${formattedSlippagePct}`,
    ...topFails,
  ].filter(Boolean);

  const verdictMessage = `${sym}: ${summaryBits.join(" · ")}.`;

  const quickVerdictChartWidget: Extract<GenUiWidgetSpec, { type: "chart" }> = {
    type: "chart",
    title: isVi ? `PnL theo giá ${sym}` : `${sym} PnL Curve`,
    chartType: "area",
    xVar: "shockPct",
    xMinFormula: "-max(stopLossPct + 10, 40)",
    xMaxFormula: "max(takeProfitPct + 10, 40)",
    steps: 25,
    xLabel: isVi ? "Kịch bản giá" : "Price Shock",
    xFormat: "pct_signed",
    yFormat: "usd_signed",
    referenceXFormula: "-stopLossPct",
    referenceXLabel: isVi ? "Cắt lỗ" : "Stop",
    secondaryReferenceXFormula: "takeProfitPct",
    secondaryReferenceXLabel: isVi ? "Chốt lời" : "Target",
    secondaryReferenceColor: "emerald",
    zeroLine: true,
    series: [
      {
        key: "pnlUsd",
        label: isVi ? "PnL ròng (USD)" : "Net PnL (USD)",
        formula: "shockPnlUsd",
        color: verdict.level === "danger" ? "rose" : "sky",
      },
    ],
  };

  const spec: GenUiAppSpec = {
    version: "1.0",
    badge: isVi ? `Đánh giá ${sym}` : `${sym} Check`,
    subtitle: isVi
      ? `Kiểm tra on-chain, trượt giá & cắt lỗ ${sym}`
      : `On-chain check, live slippage & stop-loss for ${sym}`,
    swapTargetSymbol: sym,
    ...(resolvedPool?.address ? { swapTargetPoolAddress: resolvedPool.address } : {}),
    inputs: [
      {
        key: "entryUsd",
        label: isVi ? "Số vốn vào lệnh ($)" : "Position Size ($)",
        kind: "slider",
        min: 100,
        max: maxEntry,
        step: entryStep,
        defaultValue: entryDefault,
        unit: "$",
      },
      {
        key: "stopLossPct",
        label: isVi ? "Mức cắt lỗ (%)" : "Stop Loss (%)",
        kind: "slider",
        min: 2,
        max: 50,
        step: 1,
        defaultValue: slDefault,
        unit: "%",
      },
      {
        key: "takeProfitPct",
        label: isVi ? "Mức chốt lời (%)" : "Take Profit (%)",
        kind: "slider",
        min: 5,
        max: tpMax,
        step: 1,
        defaultValue: tpDefault,
        unit: "%",
      },
    ],
    computed: [
      { key: "shockPct", formula: "0" },
      { key: "simPrice", formula: "spotPrice * max(1 + shockPct / 100, 0.05)" },
      {
        key: "slippageCostUsd",
        formula: `min(entryUsd, entryUsd * (${totalFrictionPct} / 100))`,
      },
      { key: "effectiveEntryUsd", formula: "max(entryUsd - slippageCostUsd, 0)" },
      {
        key: "maxLossUsd",
        formula: "-min(entryUsd, slippageCostUsd + effectiveEntryUsd * (stopLossPct / 100))",
      },
      {
        key: "targetProfitUsd",
        formula: "effectiveEntryUsd * (takeProfitPct / 100) - slippageCostUsd",
      },
      {
        key: "rrRatio",
        formula: "safeDiv(max(targetProfitUsd, 0), max(abs(maxLossUsd), 1))",
      },
      {
        key: "shockPnlUsd",
        formula: "effectiveEntryUsd * (shockPct / 100) - slippageCostUsd",
      },
      { key: "shockPnlVnd", formula: "shockPnlUsd * usdToVnd" },
      { key: "shockRoiPct", formula: "pct(shockPnlUsd, max(entryUsd, 1))" },
    ],
    widgets: [
      {
        type: "alert",
        conditionFormula: "entryUsd > 0",
        severity,
        title: verdictTitle,
        message: verdictMessage,
      },
      {
        type: "kpi-grid",
        title: isVi ? "Chỉ số rủi ro & mục tiêu" : "Risk & Target KPIs",
        items: [
          {
            label: isVi ? "Lỗ tối đa tại SL" : "Max Loss at SL",
            formula: "maxLossUsd",
            format: "usd_signed",
            positiveWhen: "gt0",
          },
          {
            label: isVi ? "Lãi ròng tại TP" : "Net Profit at TP",
            formula: "targetProfitUsd",
            format: "usd_signed",
            positiveWhen: "gt0",
          },
          {
            label: isVi ? "Chi phí trượt giá" : "Slippage Cost",
            formula: "slippageCostUsd",
            format: "usd",
            positiveWhen: "lt0",
          },
          {
            label: isVi ? "Tỷ lệ R:R" : "Risk / Reward",
            formula: "rrRatio",
            format: "number",
            positiveWhen: "gt0",
          },
        ],
      },
      quickVerdictChartWidget,
      {
        type: "scenario-table",
        title: isVi ? `Sốc giá ${sym}` : `${sym} Price Shocks`,
        rowVar: "shockPct",
        rowValues: [-30, -15, -5, 0, 15, 30],
        rowLabel: isVi ? "Kịch bản giá" : "Price Shock",
        rowLabelFormat: "pct_signed",
        columns: [
          {
            label: isVi ? `Giá ${sym}` : `${sym} Price`,
            formula: "simPrice",
            format: "price",
          },
          {
            label: isVi ? "Lời / Lỗ (USD)" : "Net PnL (USD)",
            formula: "shockPnlUsd",
            format: "usd_signed",
            highlightNegative: true,
          },
          isVi
            ? {
                label: "Lời / Lỗ (VND)",
                formula: "shockPnlVnd",
                format: "vnd",
                highlightNegative: true,
              }
            : {
                label: "ROI (%)",
                formula: "shockRoiPct",
                format: "pct_signed",
                highlightNegative: true,
              },
        ],
      },
    ],
    ...(sym.toUpperCase() !== "USDC"
      ? {
          executionSteps: [
            {
              id: "step_swap_entry",
              protocol: "jupiter" as const,
              action: "swap" as const,
              title: isVi ? `Đổi USDC → ${sym}` : `Swap USDC → ${sym}`,
              subtitle: isVi
                ? `Mua ${sym} qua Jupiter theo vốn đã chọn`
                : `Buy ${sym} via Jupiter at selected position size`,
              inputSymbol: "USDC",
              outputSymbol: sym,
              amountFormula: "entryUsd",
              fundingSource: "wallet" as const,
              conditionFormula: "entryUsd >= 1",
              ...(targetMint ? { outputMint: targetMint } : {}),
              ...(resolvedPool?.address ? { poolAddress: resolvedPool.address } : {}),
            },
          ],
        }
      : {}),
  };

  return verifyAndAttachMathAudit(spec, resolvedPool, false, {
    expectedSlippagePct: hasLiveJupiterImpact ? effectiveSlippagePct : null,
  });
}

export interface BuildMultiPoolLossBudgetOptions {
  scan: MultiPoolScanEvidence;
  capitalUsd?: number;
  maxLossUsd?: number;
  horizonDays?: number;
  crashShockPct?: number;
  isVi?: boolean;
}

export function buildMultiPoolLossBudgetSpec(
  options: BuildMultiPoolLossBudgetOptions,
): GenUiAppSpec {
  const { scan, capitalUsd, maxLossUsd, horizonDays, crashShockPct, isVi = true } = options;
  const primary = scan.primaryCrypto;
  const gold = scan.goldRwa;

  const crashDepthPct =
    crashShockPct !== undefined && Number.isFinite(crashShockPct) && crashShockPct !== 0
      ? Math.round(clamp(Math.abs(crashShockPct), 10, 75))
      : 30;
  const crashShock = -crashDepthPct;
  const crashRatio = Number((1 - crashDepthPct / 100).toFixed(4));
  // Unified PAXG crash beta = 0.10 of crypto crash depth (e.g. 0.03 at -30%, 0.045 at -45%)
  const goldCrashLossRate = Number(((crashDepthPct / 100) * 0.10).toFixed(4));
  const budgetRatioCap = Math.max(0.45, Number((crashDepthPct / 100).toFixed(2)));

  const primarySym = primary.pool.baseSymbol;
  const quoteSym = primary.pool.quoteSymbol || "USDC";
  const goldSym = gold?.pool.baseSymbol ?? "PAXG";

  const dexText = `${primary.pool.dexId ?? ""} ${primary.pool.dexName ?? ""}`.toLowerCase();
  const lpProtocol: "orca" | "raydium" | "meteora" = dexText.includes("raydium")
    ? "raydium"
    : dexText.includes("meteora")
      ? "meteora"
      : "orca";
  const lpDexLabel =
    lpProtocol === "raydium"
      ? "Raydium CLMM"
      : lpProtocol === "meteora"
        ? "Meteora DLMM"
        : "Orca Whirlpool";

  const rawCap =
    capitalUsd !== undefined && Number.isFinite(capitalUsd) && capitalUsd >= 500
      ? Math.round(capitalUsd)
      : 3_000;
  const maxCap = Math.max(50_000, Math.ceil((rawCap * 4) / 500) * 500);
  const capDefault = Math.round(clamp(rawCap, 500, maxCap) / 500) * 500;

  const rawLossBudget =
    maxLossUsd !== undefined && Number.isFinite(maxLossUsd) && maxLossUsd >= 50
      ? Math.round(maxLossUsd)
      : Math.round(capDefault * 0.1);
  const maxBudget = Math.max(
    5_000,
    Math.ceil((Math.max(rawLossBudget * 3, capDefault * 0.5)) / 50) * 50,
  );
  const lossBudgetDefault = Math.round(clamp(rawLossBudget, 50, maxBudget) / 50) * 50;

  const daysDefault =
    horizonDays !== undefined && Number.isFinite(horizonDays)
      ? Math.round(clamp(horizonDays, 7, 180))
      : 30;

  // Honest single-pool APRs directly from primary SOL/USDC live telemetry (zero ghost secondary asset blend!)
  const safeApr = Number(clamp(primary.smoothAprWidePct, 8, 220).toFixed(1));
  const balApr = Number(clamp(primary.smoothAprMidPct, 10, 235).toFixed(1));
  const aggApr = Number(clamp(primary.smoothAprTightPct, 12, 250).toFixed(1));

  const safePoolsLabel = `${primarySym}/${quoteSym} (±35%) + ${goldSym} + USDC`;
  const balPoolsLabel = `${primarySym}/${quoteSym} (±22%) + ${goldSym} + USDC`;
  const aggPoolsLabel = `${primarySym}/${quoteSym} (±12%) + ${goldSym} + USDC`;

  // Exact piecewise Uniswap V3 CLMM crash loss rates at crashRatio matching safeV3Ret / balV3Ret / aggV3Ret
  const computeV3CrashLossRate = (r: number): number => {
    const sqA = Math.sqrt(1 - r);
    const sqB = Math.sqrt(1 + r);
    const u0 = (1 - sqA) + (1 - 1 / sqB);
    const valRatio =
      crashRatio <= 1 - r
        ? ((1 / sqA - 1 / sqB) / u0) * crashRatio
        : (2 * Math.sqrt(crashRatio) - sqA - crashRatio / sqB) / u0;
    return Number(Math.max(0.01, 1 - valRatio).toFixed(4));
  };
  const safeLossRate = computeV3CrashLossRate(0.35);
  const balLossRate = computeV3CrashLossRate(0.22);
  const aggLossRate = computeV3CrashLossRate(0.12);
  const balBaseWeight = computeClmmBaseWeight(22, 22);
  const shockTableRows =
    crashDepthPct === 30
      ? [-40, -30, -15, 0, 25]
      : Array.from(new Set([crashShock, -30, -15, 0, 25])).sort((a, b) => a - b);

  const spec: GenUiAppSpec = {
    version: "1.0",
    badge: isVi ? "Bàn 3 Chiến Lược · Ngân Sách Lỗ" : "3-Strategy Loss-Budget Desk",
    subtitle: isVi
      ? `Quét ${scan.scannedCount} pool Solana & RWA (lọc ${scan.filteredOutCount} pool rủi ro) · Tự cân tỷ trọng LP + Vàng ${goldSym} + USDC theo trần chịu lỗ`
      : `Scanned ${scan.scannedCount} Solana & RWA pools (filtered ${scan.filteredOutCount} risky) · Auto-sizes LP + ${goldSym} Gold + USDC to fit max loss budget`,
    swapTargetSymbol: primarySym,
    ...(primary.pool.address ? { swapTargetPoolAddress: primary.pool.address } : {}),
    inputs: [
      {
        key: "capitalUsd",
        label: isVi ? "Tổng vốn ($)" : "Total Capital ($)",
        kind: "slider",
        min: 500,
        max: maxCap,
        step: 500,
        defaultValue: capDefault,
        unit: "$",
      },
      {
        key: "maxLossBudgetUsd",
        label: isVi ? `Ngưỡng lỗ tối đa (-${crashDepthPct}%)` : `Max Loss Budget (-${crashDepthPct}%)`,
        kind: "slider",
        min: 50,
        max: maxBudget,
        step: 50,
        defaultValue: lossBudgetDefault,
        unit: "$",
      },
      {
        key: "horizonDays",
        label: isVi ? "Kỳ hạn dòng tiền" : "Cashflow Horizon",
        kind: "slider",
        min: 7,
        max: 180,
        step: 1,
        defaultValue: daysDefault,
        unit: isVi ? "ngày" : "d",
      },
      {
        key: "goldShareOfHedgePct",
        label: isVi ? `Tỷ lệ ${goldSym} trong khiên (%)` : `${goldSym} % of Shield`,
        kind: "slider",
        min: 0,
        max: 80,
        step: 1,
        defaultValue: 40,
        unit: "%",
      },
    ],
    computed: [
      { key: "hedgeLossRate", formula: `(goldShareOfHedgePct / 100) * ${goldCrashLossRate}` },
      { key: "budgetRatio", formula: `clamp(safeDiv(maxLossBudgetUsd, max(capitalUsd, 1)), 0, ${budgetRatioCap})` },
      // Tier 1: An toàn (Safe, ±35%) — budget-constrained frontier at ~60% of max loss cap
      {
        key: "safeLpWeightPct",
        formula: `clamp(floor(safeDiv(max(budgetRatio * 0.60 - hedgeLossRate, 0), max(${safeLossRate} - hedgeLossRate, 0.05)) * 100), 0, 50)`,
      },
      {
        key: "safeGoldWeightPct",
        formula: `min(round((100 - safeLpWeightPct) * (goldShareOfHedgePct / 100)), floor(clamp(safeDiv(max(budgetRatio * 0.605 - (safeLpWeightPct / 100) * ${safeLossRate}, 0), ${goldCrashLossRate}) * 100, 0, 100 - safeLpWeightPct)))`,
      },
      {
        key: "safeUsdcWeightPct",
        formula: "max(0, 100 - safeLpWeightPct - safeGoldWeightPct)",
      },
      {
        key: "safeCrashLossUsd",
        formula: `-(capitalUsd * (safeLpWeightPct / 100) * ${safeLossRate} + capitalUsd * (safeGoldWeightPct / 100) * ${goldCrashLossRate})`,
      },
      {
        key: "safeLpFeeUsd",
        formula: `capitalUsd * (safeLpWeightPct / 100) * (${safeApr} / 100) * (horizonDays / 365)`,
      },
      {
        key: "safeUsdcYieldUsd",
        formula: "capitalUsd * (safeUsdcWeightPct / 100) * 0.045 * (horizonDays / 365)",
      },
      {
        key: "safeExpectedYieldUsd",
        formula: "safeLpFeeUsd + safeUsdcYieldUsd",
      },
      // Tier 2: Cân bằng (Balanced, ±22%, Recommended) — budget-constrained frontier at ~88% of max loss cap
      {
        key: "balLpWeightPct",
        formula: `clamp(floor(safeDiv(max(budgetRatio * 0.88 - hedgeLossRate, 0), max(${balLossRate} - hedgeLossRate, 0.05)) * 100), 0, 75)`,
      },
      { key: "balHedgeWeightPct", formula: "100 - balLpWeightPct" },
      {
        key: "balGoldWeightPct",
        formula: `min(round(balHedgeWeightPct * (goldShareOfHedgePct / 100)), floor(clamp(safeDiv(max(budgetRatio * 0.885 - (balLpWeightPct / 100) * ${balLossRate}, 0), ${goldCrashLossRate}) * 100, 0, balHedgeWeightPct)))`,
      },
      {
        key: "balUsdcWeightPct",
        formula: "max(0, 100 - balLpWeightPct - balGoldWeightPct)",
      },
      {
        key: "balCrashLossUsd",
        formula: `-(capitalUsd * (balLpWeightPct / 100) * ${balLossRate} + capitalUsd * (balGoldWeightPct / 100) * ${goldCrashLossRate})`,
      },
      {
        key: "balLpFeeUsd",
        formula: `capitalUsd * (balLpWeightPct / 100) * (${balApr} / 100) * (horizonDays / 365)`,
      },
      {
        key: "balUsdcYieldUsd",
        formula: "capitalUsd * (balUsdcWeightPct / 100) * 0.045 * (horizonDays / 365)",
      },
      {
        key: "balExpectedYieldUsd",
        formula: "balLpFeeUsd + balUsdcYieldUsd",
      },
      // Tier 3: Tối ưu phí (Max Fee, ±12%) — budget-constrained frontier right at ~98–99% of max loss cap (strictly <= budget!)
      {
        key: "aggLpWeightPct",
        formula: `clamp(floor(safeDiv(max(budgetRatio * 0.99 - hedgeLossRate, 0), max(${aggLossRate} - hedgeLossRate, 0.05)) * 100), 0, 90)`,
      },
      {
        key: "aggGoldWeightPct",
        formula: `min(round((100 - aggLpWeightPct) * (goldShareOfHedgePct / 100)), floor(clamp(safeDiv(max(budgetRatio * 0.995 - (aggLpWeightPct / 100) * ${aggLossRate}, 0), ${goldCrashLossRate}) * 100, 0, 100 - aggLpWeightPct)))`,
      },
      {
        key: "aggUsdcWeightPct",
        formula: "max(0, 100 - aggLpWeightPct - aggGoldWeightPct)",
      },
      {
        key: "aggCrashLossUsd",
        formula: `-(capitalUsd * (aggLpWeightPct / 100) * ${aggLossRate} + capitalUsd * (aggGoldWeightPct / 100) * ${goldCrashLossRate})`,
      },
      {
        key: "aggLpFeeUsd",
        formula: `capitalUsd * (aggLpWeightPct / 100) * (${aggApr} / 100) * (horizonDays / 365)`,
      },
      {
        key: "aggUsdcYieldUsd",
        formula: "capitalUsd * (aggUsdcWeightPct / 100) * 0.045 * (horizonDays / 365)",
      },
      {
        key: "aggExpectedYieldUsd",
        formula: "aggLpFeeUsd + aggUsdcYieldUsd",
      },
      // Balanced USD breakdown & SSOT execution amounts (3 mutually exclusive buckets, sum = capitalUsd)
      { key: "balLpCapitalUsd", formula: "capitalUsd * (balLpWeightPct / 100)" },
      { key: "balLpBaseEntryUsd", formula: `balLpCapitalUsd * ${balBaseWeight.toFixed(6)}` },
      { key: "balGoldCapitalUsd", formula: "capitalUsd * (balGoldWeightPct / 100)" },
      { key: "balUsdcCapitalUsd", formula: "capitalUsd * (balUsdcWeightPct / 100)" },
      { key: "balWithinBudget", formula: "if(abs(balCrashLossUsd) <= maxLossBudgetUsd + 0.5, 1, 0)" },
      // Multi-shock stress evaluation across all 3 tiers using EXACT piecewise Uniswap V3 CLMM payoff
      // (strictly capped above upper bound Pb, 100% base-asset slope below Pa, 0% LP fees out of range)
      { key: "shockPct", formula: String(crashShock) },
      { key: "shockRatio", formula: "max(1 + shockPct / 100, 0.05)" },
      { key: "holdBaseShockPnlUsd", formula: "capitalUsd * (shockPct / 100)" },
      ...([
        { key: "safeV3Ret", r: 0.35 },
        { key: "balV3Ret", r: 0.22 },
        { key: "aggV3Ret", r: 0.12 },
      ].map(({ key, r }) => {
        const sqA = Math.sqrt(1 - r);
        const sqB = Math.sqrt(1 + r);
        const u0 = (1 - sqA) + (1 - 1 / sqB);
        const belowSlope = (1 / sqA - 1 / sqB) / u0;
        const aboveVal = (sqB - sqA) / u0;
        const invU0 = 1 / u0;
        return {
          key,
          formula: `if(shockRatio <= ${(1 - r).toFixed(2)}, ${belowSlope.toFixed(6)} * shockRatio - 1, if(shockRatio >= ${(1 + r).toFixed(2)}, ${(aboveVal - 1).toFixed(6)}, ${invU0.toFixed(6)} * (2 * sqrt(shockRatio) - ${sqA.toFixed(6)} - shockRatio / ${sqB.toFixed(6)}) - 1))`,
        };
      })),
      {
        key: "safeShockPnlUsd",
        formula: "capitalUsd * (safeLpWeightPct / 100) * safeV3Ret + capitalUsd * (safeGoldWeightPct / 100) * (shockPct / 100) * if(shockPct < 0, 0.10, 0.25) + safeLpFeeUsd * if(abs(shockPct) < 35, 1, 0) + safeUsdcYieldUsd",
      },
      {
        key: "balShockPnlUsd",
        formula: "capitalUsd * (balLpWeightPct / 100) * balV3Ret + capitalUsd * (balGoldWeightPct / 100) * (shockPct / 100) * if(shockPct < 0, 0.10, 0.25) + balLpFeeUsd * if(abs(shockPct) < 22, 1, 0) + balUsdcYieldUsd",
      },
      {
        key: "aggShockPnlUsd",
        formula: "capitalUsd * (aggLpWeightPct / 100) * aggV3Ret + capitalUsd * (aggGoldWeightPct / 100) * (shockPct / 100) * if(shockPct < 0, 0.10, 0.25) + aggLpFeeUsd * if(abs(shockPct) < 12, 1, 0) + aggUsdcYieldUsd",
      },
    ],
    widgets: [
      {
        type: "alert",
        conditionFormula: "balWithinBudget == 0",
        severity: "warning",
        title: isVi
          ? "Ngưỡng lỗ rất chặt so với quy mô vốn"
          : "Very Tight Loss Budget vs Capital",
        message: isVi
          ? "Trần lỗ hiện tại thấp hơn mức sàn phòng thủ tối thiểu — hệ thống đã tự hạ tỷ trọng LP xuống mức tối thiểu để giữ an toàn vốn."
          : "Current loss budget is below the minimum defensive floor — LP allocation has been automatically reduced to protect principal.",
        metricFormula: "balCrashLossUsd",
        metricFormat: "usd_signed",
      },
      {
        type: "kpi-grid",
        title: isVi ? "Tóm tắt Phương án Cân bằng (Khuyên dùng)" : "Balanced Option Summary (Recommended)",
        items: [
          {
            label: isVi ? "Dòng tiền dự kiến" : "Est. Cashflow",
            formula: "balExpectedYieldUsd",
            format: "usd",
            positiveWhen: "gt0",
          },
          {
            label: isVi ? `Lỗ giá khi sập -${crashDepthPct}% (chưa phí)` : `Crash Price Loss (-${crashDepthPct}%, ex-fees)`,
            formula: "balCrashLossUsd",
            format: "usd_signed",
            positiveWhen: "gt0",
          },
          {
            label: isVi ? "Vốn đưa vào LP" : "LP Capital",
            formula: "balLpCapitalUsd",
            format: "usd",
            positiveWhen: "neutral",
          },
          {
            label: isVi ? "Khiên phòng thủ" : "Defensive Shield",
            formula: "balGoldCapitalUsd + balUsdcCapitalUsd",
            format: "usd",
            positiveWhen: "neutral",
          },
        ],
      },
      {
        type: "strategy-cards",
        title: isVi
          ? "So sánh 3 Phương án theo Ngân sách chịu lỗ"
          : "3-Option Loss-Budget Comparison",
        options: [
          {
            id: "safe",
            tier: "safe",
            name: isVi ? "An toàn" : "Conservative",
            tagline: isVi
              ? `Khung rộng ±35%, giữ lỗ sập -${crashDepthPct}% dưới 60% ngân sách`
              : `Wide ±35% band, caps -${crashDepthPct}% crash loss under 60% of budget`,
            poolsSummary: safePoolsLabel,
            lpWeightFormula: "safeLpWeightPct",
            goldWeightFormula: "safeGoldWeightPct",
            usdcWeightFormula: "safeUsdcWeightPct",
            expectedYieldUsdFormula: "safeExpectedYieldUsd",
            effectiveAprFormula: "pct(safeExpectedYieldUsd * safeDiv(365, max(horizonDays, 1)), max(capitalUsd, 1))",
            crashLossUsdFormula: "safeCrashLossUsd",
            withinBudgetFormula: "if(abs(safeCrashLossUsd) <= maxLossBudgetUsd + 0.5, 1, 0)",
            swapAmountUsdFormula: `round(capitalUsd * (safeLpWeightPct / 100) * ${computeClmmBaseWeight(35, 35).toFixed(4)})`,
            targetPoolAddress: primary.pool.address,
          },
          {
            id: "balanced",
            tier: "balanced",
            name: isVi ? "Cân bằng" : "Balanced",
            tagline: isVi
              ? "Cân bằng dòng tiền LP ±22% trong ~88% trần chịu lỗ"
              : "Balances ±22% LP cashflow within ~88% of your loss cap",
            poolsSummary: balPoolsLabel,
            lpWeightFormula: "balLpWeightPct",
            goldWeightFormula: "balGoldWeightPct",
            usdcWeightFormula: "balUsdcWeightPct",
            expectedYieldUsdFormula: "balExpectedYieldUsd",
            effectiveAprFormula: "pct(balExpectedYieldUsd * safeDiv(365, max(horizonDays, 1)), max(capitalUsd, 1))",
            crashLossUsdFormula: "balCrashLossUsd",
            withinBudgetFormula: "balWithinBudget",
            swapAmountUsdFormula: "round(balLpBaseEntryUsd)",
            targetPoolAddress: primary.pool.address,
          },
          {
            id: "yield",
            tier: "yield",
            name: isVi ? "Tối ưu phí" : "Max Fee Yield",
            tagline: isVi
              ? "Tập trung khung ±12% tối đa phí ngay sát trần lỗ"
              : "Concentrated ±12% band for max fees right at your loss cap",
            poolsSummary: aggPoolsLabel,
            lpWeightFormula: "aggLpWeightPct",
            goldWeightFormula: "aggGoldWeightPct",
            usdcWeightFormula: "aggUsdcWeightPct",
            expectedYieldUsdFormula: "aggExpectedYieldUsd",
            effectiveAprFormula: "pct(aggExpectedYieldUsd * safeDiv(365, max(horizonDays, 1)), max(capitalUsd, 1))",
            crashLossUsdFormula: "aggCrashLossUsd",
            withinBudgetFormula: "if(abs(aggCrashLossUsd) <= maxLossBudgetUsd + 0.5, 1, 0)",
            swapAmountUsdFormula: `round(capitalUsd * (aggLpWeightPct / 100) * ${computeClmmBaseWeight(12, 12).toFixed(4)})`,
            targetPoolAddress: primary.pool.address,
          },
        ],
      },
      ...(scan.solCandles90d.length >= 3
        ? [
            {
              type: "historical-backtest" as const,
              title: isVi
                ? `Backtest 90 ngày: Cân bằng vs HODL ${primarySym}`
                : `90d Backtest: Balanced vs ${primarySym} HODL`,
              strategy: "spot-lp-hedge" as const,
              symbol: primarySym,
              source:
                scan.ohlcvSource === "fallback"
                  ? isVi
                    ? "⚠ Chuỗi mô phỏng dự phòng (OHLCV không khả dụng)"
                    : "⚠ Synthetic Fallback Series (OHLCV unavailable)"
                  : scan.ohlcvSource === "coingecko-pro"
                    ? "CoinGecko Pro 90d OHLCV"
                    : "CoinGecko 90d OHLCV",
              ...(scan.ohlcvSource === "fallback" ? { isSyntheticFallback: true } : {}),
              capitalVar: "capitalUsd",
              defaultRangePct: 22,
              lpWeightVar: "balLpWeightPct",
              hedgeWeightVar: "balHedgeWeightPct",
              goldShareVar: "goldShareOfHedgePct",
              strategyLabel: isVi ? `Cân bằng (LP + ${goldSym} + USDC)` : `Balanced (LP + ${goldSym} + USDC)`,
              benchmarkLabel: isVi ? `Giữ 100% Spot ${primarySym}` : `100% Spot ${primarySym} (HODL)`,
              candles: scan.solCandles90d,
              ...(scan.goldCandles90d.length >= 2
                ? { goldCandles: scan.goldCandles90d }
                : {}),
            },
          ]
        : []),
      {
        type: "scenario-table",
        title: isVi
          ? "So sánh Lãi/Lỗ ròng 3 Phương án (đã gồm phí LP)"
          : "3-Option Net PnL Across Shocks (incl. LP fees)",
        rowVar: "shockPct",
        rowValues: shockTableRows,
        rowLabel: isVi ? "Sốc giá" : "Shock",
        rowLabelFormat: "pct_signed",
        columns: [
          {
            label: isVi ? "An toàn ($)" : "Safe ($)",
            formula: "safeShockPnlUsd",
            format: "usd_signed",
            highlightNegative: true,
          },
          {
            label: isVi ? "Cân bằng ($)" : "Balanced ($)",
            formula: "balShockPnlUsd",
            format: "usd_signed",
            highlightNegative: true,
          },
          {
            label: isVi ? "Tối ưu phí ($)" : "Max Fee ($)",
            formula: "aggShockPnlUsd",
            format: "usd_signed",
            highlightNegative: true,
          },
          {
            label: isVi ? `Giữ 100% ${primarySym}` : `Hold 100% ${primarySym}`,
            formula: "holdBaseShockPnlUsd",
            format: "usd_signed",
            highlightNegative: true,
          },
        ],
      },
      {
        type: "breakdown",
        title: isVi
          ? `Phân bổ vốn Phương án Cân bằng (${primarySym} LP + ${goldSym} + USDC)`
          : `Balanced Capital Split (${primarySym} LP + ${goldSym} + USDC)`,
        items: [
          {
            label: isVi ? `CLMM LP (${primarySym}/${quoteSym})` : `CLMM LP (${primarySym}/${quoteSym})`,
            formula: "balLpCapitalUsd",
            format: "usd",
            color: "emerald",
          },
          {
            label: isVi ? `Vàng RWA (${goldSym})` : `RWA Gold (${goldSym})`,
            formula: "balGoldCapitalUsd",
            format: "usd",
            color: "amber",
          },
          {
            label: isVi ? "USDC dự phòng" : "USDC Reserve",
            formula: "balUsdcCapitalUsd",
            format: "usd",
            color: "sky",
          },
        ],
      },
    ],
    executionSteps: [
      {
        id: "step_prep_lp_base",
        protocol: "jupiter",
        action: "swap",
        title: isVi
          ? `Đổi ${quoteSym} → ${primarySym} (LP)`
          : `Swap ${quoteSym} → ${primarySym} (LP)`,
        subtitle: isVi
          ? `Đổi ${quoteSym} → ${primarySym} qua Jupiter`
          : `Swap ${quoteSym} → ${primarySym} via Jupiter`,
        inputSymbol: quoteSym,
        outputSymbol: primarySym,
        amountFormula: "balLpBaseEntryUsd",
        fundingSource: "lp-prep",
        feedsLpStepId: "step_clmm_lp",
        conditionFormula: "balLpBaseEntryUsd >= 1",
        ...(primary.pool.quoteMint ? { inputMint: primary.pool.quoteMint } : {}),
        ...(primary.pool.baseMint ? { outputMint: primary.pool.baseMint } : {}),
        ...(primary.pool.address ? { poolAddress: primary.pool.address } : {}),
      },
      {
        id: "step_clmm_lp",
        protocol: lpProtocol,
        action: "lp",
        title: isVi
          ? `Nạp LP ${primarySym}/${quoteSym}`
          : `Deposit ${primarySym}/${quoteSym} LP`,
        subtitle: isVi
          ? `Nạp cặp ${primarySym}/${quoteSym} trên ${lpDexLabel}`
          : `Add ${primarySym}/${quoteSym} LP on ${lpDexLabel}`,
        inputSymbol: primarySym,
        secondaryInputSymbol: quoteSym,
        outputSymbol: `${primarySym}/${quoteSym}`,
        amountFormula: "balLpCapitalUsd",
        rangeLowFormula: "22",
        rangeHighFormula: "22",
        fundingSource: "wallet",
        dependsOnStepId: "step_prep_lp_base",
        conditionFormula: "balLpCapitalUsd >= 1",
        ...(primary.pool.baseMint
          ? { inputMint: primary.pool.baseMint, outputMint: primary.pool.baseMint }
          : {}),
        ...(primary.pool.quoteMint ? { secondaryInputMint: primary.pool.quoteMint } : {}),
        ...(primary.pool.address ? { poolAddress: primary.pool.address } : {}),
      },
      {
        id: "step_swap_gold",
        protocol: "jupiter",
        action: "swap",
        title: isVi ? `Mua ${goldSym}` : `Buy ${goldSym}`,
        subtitle: isVi
          ? `Đổi ${quoteSym} → ${goldSym} qua Jupiter`
          : `Swap ${quoteSym} → ${goldSym} via Jupiter`,
        inputSymbol: quoteSym,
        outputSymbol: goldSym,
        amountFormula: "balGoldCapitalUsd",
        fundingSource: "wallet",
        conditionFormula: "balGoldCapitalUsd >= 1",
        ...(primary.pool.quoteMint ? { inputMint: primary.pool.quoteMint } : {}),
        ...(gold?.pool.baseMint ? { outputMint: gold.pool.baseMint } : {}),
        ...(gold?.pool.address ? { poolAddress: gold.pool.address } : {}),
      },
      {
        id: "step_hold_usdc",
        protocol: "reserve",
        action: "hold",
        title: isVi ? "Giữ / Gửi USDC lấy lãi" : "Hold / Earn USDC Yield",
        subtitle: isVi
          ? "Giữ phần vốn phòng thủ bằng USDC hưởng lãi ~4.5%/năm"
          : "Keep defensive USDC reserve earning ~4.5% APY",
        inputSymbol: "USDC",
        outputSymbol: "USDC",
        amountFormula: "balUsdcCapitalUsd",
        fundingSource: "wallet",
        conditionFormula: "balUsdcCapitalUsd >= 1",
      },
    ],
  };

  return verifyAndAttachMathAudit(spec, primary.pool);
}

export interface BuildWalletSurgeryOptions {
  report: WalletSurgeryReport;
  pool?: SolanaPool | null;
  rebalanceTargetPool?: SolanaPool | null;
  isVi?: boolean;
}

export function buildWalletSurgerySpec(
  options: BuildWalletSurgeryOptions,
): GenUiAppSpec {
  const { report, pool = null, rebalanceTargetPool = null, isVi = true } = options;
  const r0 = Math.max(0, Number(report.riskyBeforeUsd.toFixed(2)));
  const g0 = Math.max(0, Number(report.goldBeforeUsd.toFixed(2)));
  const rawS0 = Math.max(0, Number(report.stableBeforeUsd.toFixed(2)));
  // Strict capital conservation: total0 === r0 + g0 + s0 (zero dust phantom loss or penny drift!)
  const total0 = Number((r0 + g0 + rawS0).toFixed(2));
  const s0 = rawS0;

  // Distinguish 3 wallet treasury states accurately (never treat 100% PAXG as 100% USDC!)
  const isStableTreasury = total0 > 0 && r0 < total0 * 0.02 && s0 >= total0 * 0.5;
  const isGoldTreasury =
    !isStableTreasury && total0 > 0 && r0 < total0 * 0.02 && g0 >= total0 * 0.5;
  const rebalanceDirection: "deploy-from-stable" | "deploy-from-gold" | "derisk-to-defense" =
    isStableTreasury
      ? "deploy-from-stable"
      : isGoldTreasury
        ? "deploy-from-gold"
        : "derisk-to-defense";

  const defaultShiftPct =
    isStableTreasury || isGoldTreasury
      ? 35
      : report.riskySharePct >= 75
        ? 35
        : report.riskySharePct >= 45
          ? 25
          : 20;

  const auditItems = (
    report.auditedHoldings.length > 0
      ? report.auditedHoldings
      : [
          {
            symbol: "USDC",
            mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
            valueUsd: total0,
            weightPct: 100,
            bucket: "stable" as const,
            tokenProgram: "spl-token" as const,
            exitSlippagePct: 0,
            riskLevel: "ok" as const,
            flagsVi: [],
            flagsEn: [],
          },
        ]
  )
    .slice(0, 8)
    .map((h) => ({
      symbol: h.symbol,
      mint: h.mint,
      valueUsd: h.valueUsd,
      weightPct: h.weightPct,
      bucket: h.bucket,
      tokenProgram: h.tokenProgram,
      exitSlippagePct: h.exitSlippagePct,
      riskLevel: h.riskLevel,
      flags: (isVi ? h.flagsVi : h.flagsEn).slice(0, 4),
    }));

  const showRiskAlert =
    !isStableTreasury &&
    !isGoldTreasury &&
    (report.redFlagCount > 0 || report.riskySharePct >= 65);

  const alertSeverity: "danger" | "warning" =
    report.auditedHoldings.some((h) => h.riskLevel === "danger") ||
    report.riskySharePct >= 85
      ? "danger"
      : "warning";

  const alertTitle = isVi
    ? report.redFlagCount > 0
      ? `Phát hiện ${report.redFlagCount} cảnh báo on-chain · Rủi ro ${report.riskySharePct.toFixed(0)}%`
      : `Tập trung rủi ro cao (${report.riskySharePct.toFixed(0)}% tài sản biến động)`
    : report.redFlagCount > 0
      ? `${report.redFlagCount} On-Chain Alert(s) · ${report.riskySharePct.toFixed(0)}% Volatile Exposure`
      : `High Risk Concentration (${report.riskySharePct.toFixed(0)}% Volatile Exposure)`;

  const alertMsg = isVi
    ? `Tài sản lớn nhất ${report.topRiskSymbol} (${report.topRiskSharePct.toFixed(0)}%) · ${report.token2022Count} Token-2022 · Trượt giá thoát lệnh tối đa ${report.maxExitSlippagePct.toFixed(2)}%. Kéo thanh tái cân bằng để giảm lỗ khi thị trường sập.`
    : `Top exposure ${report.topRiskSymbol} (${report.topRiskSharePct.toFixed(0)}%) · ${report.token2022Count} Token-2022 · Max exit slippage ${report.maxExitSlippagePct.toFixed(2)}%. Drag the rebalance slider to protect downside.`;

  const computedVars: GenUiAppSpec["computed"] = isStableTreasury
    ? [
        { key: "shiftUsd", formula: `${s0} * (rebalanceShiftPct / 100)` },
        { key: "goldAfterUsd", formula: `${g0} + shiftUsd * (goldSharePct / 100)` },
        { key: "riskyAfterUsd", formula: `${r0} + shiftUsd * (1 - goldSharePct / 100)` },
        { key: "stableAfterUsd", formula: `max(${s0} - shiftUsd, 0)` },
        { key: "shockMult", formula: "max(1 + shockPct / 100, 0.05)" },
        { key: "goldShockMult", formula: "1 + (shockPct / 100) * if(shockPct < 0, 0.10, 0.25)" },
        { key: "beforeValueUsd", formula: `${r0} * shockMult + ${g0} * goldShockMult + ${s0}` },
        { key: "afterValueUsd", formula: "riskyAfterUsd * shockMult + goldAfterUsd * goldShockMult + stableAfterUsd" },
        { key: "beforePnlUsd", formula: `beforeValueUsd - ${total0}` },
        { key: "afterPnlUsd", formula: `afterValueUsd - ${total0}` },
        { key: "drawdownSavedUsd", formula: "afterValueUsd - beforeValueUsd" },
        { key: "beforeCrash30LossUsd", formula: `-(${r0} * 0.30 + ${g0} * 0.03)` },
        { key: "afterCrash30LossUsd", formula: "-(riskyAfterUsd * 0.30 + goldAfterUsd * 0.03)" },
        { key: "crash30SavedUsd", formula: "afterCrash30LossUsd - beforeCrash30LossUsd" },
      ]
    : isGoldTreasury
      ? [
          { key: "shiftUsd", formula: `${g0} * (rebalanceShiftPct / 100)` },
          { key: "goldAfterUsd", formula: `max(${g0} - shiftUsd, 0)` },
          { key: "stableAfterUsd", formula: `${s0} + shiftUsd * (goldSharePct / 100)` },
          { key: "riskyAfterUsd", formula: `${r0} + shiftUsd * (1 - goldSharePct / 100)` },
          { key: "shockMult", formula: "max(1 + shockPct / 100, 0.05)" },
          { key: "goldShockMult", formula: "1 + (shockPct / 100) * if(shockPct < 0, 0.10, 0.25)" },
          { key: "beforeValueUsd", formula: `${r0} * shockMult + ${g0} * goldShockMult + ${s0}` },
          { key: "afterValueUsd", formula: "riskyAfterUsd * shockMult + goldAfterUsd * goldShockMult + stableAfterUsd" },
          { key: "beforePnlUsd", formula: `beforeValueUsd - ${total0}` },
          { key: "afterPnlUsd", formula: `afterValueUsd - ${total0}` },
          { key: "drawdownSavedUsd", formula: "afterValueUsd - beforeValueUsd" },
          { key: "beforeCrash30LossUsd", formula: `-(${r0} * 0.30 + ${g0} * 0.03)` },
          { key: "afterCrash30LossUsd", formula: "-(riskyAfterUsd * 0.30 + goldAfterUsd * 0.03)" },
          { key: "crash30SavedUsd", formula: "afterCrash30LossUsd - beforeCrash30LossUsd" },
        ]
      : [
          { key: "shiftUsd", formula: `${r0} * (rebalanceShiftPct / 100)` },
          { key: "riskyAfterUsd", formula: `max(${r0} - shiftUsd, 0)` },
          { key: "goldAfterUsd", formula: `${g0} + shiftUsd * (goldSharePct / 100)` },
          { key: "stableAfterUsd", formula: `${s0} + shiftUsd * (1 - goldSharePct / 100)` },
          { key: "shockMult", formula: "max(1 + shockPct / 100, 0.05)" },
          { key: "goldShockMult", formula: "1 + (shockPct / 100) * if(shockPct < 0, 0.10, 0.25)" },
          { key: "beforeValueUsd", formula: `${r0} * shockMult + ${g0} * goldShockMult + ${s0}` },
          { key: "afterValueUsd", formula: "riskyAfterUsd * shockMult + goldAfterUsd * goldShockMult + stableAfterUsd" },
          { key: "beforePnlUsd", formula: `beforeValueUsd - ${total0}` },
          { key: "afterPnlUsd", formula: `afterValueUsd - ${total0}` },
          { key: "drawdownSavedUsd", formula: "afterValueUsd - beforeValueUsd" },
          { key: "beforeCrash30LossUsd", formula: `-(${r0} * 0.30 + ${g0} * 0.03)` },
          { key: "afterCrash30LossUsd", formula: "-(riskyAfterUsd * 0.30 + goldAfterUsd * 0.03)" },
          { key: "crash30SavedUsd", formula: "afterCrash30LossUsd - beforeCrash30LossUsd" },
        ];

  const swapTargetSym =
    rebalanceTargetPool?.baseSymbol || (isStableTreasury ? "SOL" : "PAXG");
  const swapTargetAddr = rebalanceTargetPool?.address || undefined;

  const spec: GenUiAppSpec = {
    version: "1.0",
    badge: isVi ? `Tái cân bằng Ví · ${report.label}` : `Wallet Rebalance · ${report.label}`,
    subtitle: isVi
      ? `Chẩn đoán ${report.tokenCount} token (${formatUsdCompact(total0)}) qua Solana RPC Token-2022 & Jupiter · Mô phỏng tái cân bằng Trước → Sau`
      : `Audited ${report.tokenCount} holdings (${formatUsdCompact(total0)}) via Solana RPC Token-2022 & Jupiter · Before → After Rebalance`,
    swapTargetSymbol: swapTargetSym,
    ...(swapTargetAddr ? { swapTargetPoolAddress: swapTargetAddr } : {}),
    inputs: [
      {
        key: "rebalanceShiftPct",
        label: isStableTreasury
          ? isVi
            ? "Phân bổ sang SOL+PAXG"
            : "Deploy to SOL+PAXG"
          : isGoldTreasury
            ? isVi
              ? "Đa dạng hóa sang SOL+USDC"
              : "Diversify to SOL+USDC"
            : isVi
              ? "Chuyển sang phòng thủ"
              : "Shift to Defense",
        kind: "slider",
        min: 0,
        max: 80,
        step: 1,
        defaultValue: defaultShiftPct,
        unit: "%",
      },
      {
        key: "goldSharePct",
        label: isGoldTreasury
          ? isVi
            ? "Tỷ trọng USDC (%)"
            : "USDC Share (%)"
          : isVi
            ? "Tỷ trọng PAXG (%)"
            : "PAXG Share (%)",
        kind: "slider",
        min: 0,
        max: 80,
        step: 1,
        defaultValue: 40,
        unit: "%",
      },
      {
        key: "shockPct",
        label: isVi ? "Kịch bản sốc giá" : "Market Shock",
        kind: "slider",
        min: -50,
        max: 40,
        step: 1,
        defaultValue: -30,
        unit: "%",
      },
    ],
    computed: computedVars,
    widgets: [
      ...(showRiskAlert
        ? [
            {
              type: "alert" as const,
              conditionFormula: "rebalanceShiftPct <= 80",
              severity: alertSeverity,
              title: alertTitle,
              message: alertMsg,
              metricFormula: "beforeCrash30LossUsd",
              metricFormat: "usd_signed" as const,
            },
          ]
        : []),
      {
        type: "kpi-grid",
        title: isVi ? "Hiệu quả Tái cân bằng (Trước → Sau)" : "Rebalance Impact (Before → After)",
        items: [
          {
            label: isVi ? "PnL kịch bản Trước" : "Scenario PnL Before",
            formula: "beforePnlUsd",
            format: "usd_signed",
            positiveWhen: "gt0",
          },
          {
            label: isVi ? "PnL kịch bản Sau" : "Scenario PnL After",
            formula: "afterPnlUsd",
            format: "usd_signed",
            positiveWhen: "gt0",
          },
          {
            label: isStableTreasury
              ? isVi
                ? "Chênh lệch kịch bản"
                : "Scenario Delta"
              : isVi
                ? "Tiền cứu được (vs ví cũ)"
                : "Saved vs Original",
            formula: "drawdownSavedUsd",
            format: "usd_signed",
            positiveWhen: "gt0",
          },
          {
            label: isVi ? "Lệnh Swap tái cân bằng" : "Rebalance Swap Size",
            formula: "shiftUsd",
            format: "usd",
            positiveWhen: "neutral",
          },
        ],
      },
      {
        type: "holdings-audit",
        title: isVi
          ? `Chẩn đoán On-Chain & Trượt giá thoát (${report.label})`
          : `On-Chain & Exit Slippage Audit (${report.label})`,
        walletLabel: report.label,
        items: auditItems,
      },
      ...(report.solCandles90d.length >= 3
        ? [
            {
              type: "historical-backtest" as const,
              title: isVi
                ? "Backtest 90 ngày: Sau vs Trước tái cân bằng"
                : "90d Backtest: Rebalanced vs Original Wallet",
              strategy: "wallet-rebalance" as const,
              symbol: report.topRiskSymbol === "USDC" || report.topRiskSymbol === "PAXG" ? "SOL" : report.topRiskSymbol || "SOL",
              source:
                report.ohlcvSource === "fallback"
                  ? isVi
                    ? "⚠ Chuỗi mô phỏng dự phòng (OHLCV không khả dụng)"
                    : "⚠ Synthetic Fallback Series (OHLCV unavailable)"
                  : report.ohlcvSource === "geckoterminal-public"
                    ? "CoinGecko 90d OHLCV"
                    : "CoinGecko Pro 90d OHLCV",
              ...(report.ohlcvSource === "fallback" ? { isSyntheticFallback: true } : {}),
              hedgeWeightVar: "rebalanceShiftPct",
              goldShareVar: "goldSharePct",
              rebalanceDirection,
              riskyBeforeUsd: r0,
              goldBeforeUsd: g0,
              stableBeforeUsd: s0,
              strategyLabel: isVi ? "Sau tái cân bằng (PAXG + USDC)" : "After Rebalance (PAXG + USDC)",
              benchmarkLabel: isVi ? "Giữ nguyên ví ban đầu" : "Original Wallet",
              candles: report.solCandles90d,
              ...(report.goldCandles90d.length >= 2
                ? { goldCandles: report.goldCandles90d }
                : {}),
            },
          ]
        : []),
      {
        type: "scenario-table",
        title: isVi
          ? "So sánh Trước vs Sau Tái cân bằng theo kịch bản thị trường"
          : "Before vs After Rebalance Across Market Shocks",
        rowVar: "shockPct",
        rowValues: [-40, -30, -15, 0, 20, 40],
        rowLabel: isVi ? "Sốc giá" : "Shock",
        rowLabelFormat: "pct_signed",
        columns: [
          {
            label: isVi ? "PnL Trước ($)" : "Before PnL ($)",
            formula: "beforePnlUsd",
            format: "usd_signed",
            highlightNegative: true,
          },
          {
            label: isVi ? "PnL Sau ($)" : "After PnL ($)",
            formula: "afterPnlUsd",
            format: "usd_signed",
            highlightNegative: true,
          },
          {
            label: isVi ? "Chênh lệch ($)" : "Saved / Diff ($)",
            formula: "drawdownSavedUsd",
            format: "usd_signed",
            highlightNegative: true,
          },
        ],
      },
      {
        type: "chart",
        title: isVi ? "Đường cong Lời/Lỗ: Sau vs Trước Tái cân bằng" : "Payoff Curve: After vs Before Rebalance",
        chartType: "area",
        xVar: "shockPct",
        xMin: -50,
        xMax: 40,
        steps: 19,
        xLabel: isVi ? "Sốc thị trường" : "Market Shock",
        xFormat: "pct_signed",
        yFormat: "usd_signed",
        referenceXFormula: "shockPct",
        referenceXLabel: isVi ? "Kịch bản" : "Shock",
        zeroLine: true,
        series: [
          {
            key: "afterPnl",
            label: isVi ? "Sau tái cân bằng" : "After Rebalance",
            formula: "afterPnlUsd",
            color: "emerald",
          },
          {
            key: "beforePnl",
            label: isVi ? "Trước tái cân bằng" : "Before Rebalance",
            formula: "beforePnlUsd",
            color: "rose",
          },
        ],
      },
      {
        type: "breakdown",
        title: isVi
          ? "Cơ cấu ví Sau tái cân bằng (Crypto + Vàng PAXG + USDC)"
          : "Post-Rebalance Wallet Split (Crypto + PAXG Gold + USDC)",
        items: [
          {
            label: isVi ? "Nhóm tài sản biến động" : "Volatile Crypto",
            formula: "riskyAfterUsd",
            format: "usd",
            color: "sky",
          },
          {
            label: isVi ? "Vàng RWA (PAXG)" : "RWA Gold (PAXG)",
            formula: "goldAfterUsd",
            format: "usd",
            color: "amber",
          },
          {
            label: isVi ? "USDC / Stablecoin" : "USDC / Stablecoins",
            formula: "stableAfterUsd",
            format: "usd",
            color: "emerald",
          },
        ],
      },
    ],
  };

  return verifyAndAttachMathAudit(spec, pool);
}

export interface AttachHistoricalBacktestOptions {
  explicitlyRequested?: boolean;
  isVi?: boolean;
}

export function attachHistoricalBacktestIfAvailable(
  spec: GenUiAppSpec,
  evidence?: GatheredEvidence,
  pool?: SolanaPool | null,
  isViOrOptions: boolean | AttachHistoricalBacktestOptions = true,
  extraOptions?: AttachHistoricalBacktestOptions,
): GenUiAppSpec {
  const isVi =
    typeof isViOrOptions === "boolean"
      ? isViOrOptions
      : (isViOrOptions?.isVi ?? true);
  const options: AttachHistoricalBacktestOptions | undefined =
    typeof isViOrOptions === "object" && isViOrOptions !== null
      ? isViOrOptions
      : extraOptions;
  const explicitlyRequested = Boolean(options?.explicitlyRequested);

  const existingBtIdx = spec.widgets.findIndex((w) => w.type === "historical-backtest");
  if (existingBtIdx >= 0) {
    // Ensure explicit/flagship historical-backtest sits ABOVE scenario-table (directly after kpi-grid) for above-the-fold visibility on 1440×900
    const firstTableIdx = spec.widgets.findIndex((w) => w.type === "scenario-table");
    if (firstTableIdx >= 0 && existingBtIdx > firstTableIdx) {
      const nextWidgets = [...spec.widgets];
      const [btWidget] = nextWidgets.splice(existingBtIdx, 1);
      const kpiIdx = nextWidgets.findIndex((w) => w.type === "kpi-grid");
      nextWidgets.splice(kpiIdx >= 0 ? kpiIdx + 1 : 0, 0, btWidget);
      return { ...spec, widgets: nextWidgets };
    }
    return spec;
  }
  const candles = evidence?.ohlcvCandles;
  if (!candles || candles.length < 3) return spec;
  if (spec.widgets.length >= 12) return spec;

  const sym = pool?.baseSymbol ?? evidence?.primaryPool?.baseSymbol ?? "SOL";
  const quoteSym = pool?.quoteSymbol ?? evidence?.primaryPool?.quoteSymbol ?? "USDC";
  const inputKeys = new Set(spec.inputs.map((i) => i.key));
  const computedKeys = new Set((spec.computed ?? []).map((c) => c.key));
  const hasLeverageOrBorrow =
    spec.inputs.some((i) => /leverage|borrow|ltv/i.test(i.key)) ||
    (spec.executionSteps?.some(
      (s) => s.action === "borrow" || s.protocol === "kamino",
    ) ?? false);
  if (hasLeverageOrBorrow) return spec;
  const hasAnyVar = (key: string) => inputKeys.has(key) || computedKeys.has(key);
  const pickAnyVar = (candidates: string[]): string | undefined =>
    candidates.find((k) => hasAnyVar(k));

  const lowerRangeVar = pickAnyVar(["lowerRangePct", "rangeMinPct", "lowerPct"]);
  const upperRangeVar = pickAnyVar(["upperRangePct", "rangeMaxPct", "upperPct"]);
  const symRangeVar = pickAnyVar(["rangePct", "bandPct", "clmmRangePct", "lpRangePct"]);
  const hasRange = Boolean(symRangeVar || (lowerRangeVar && upperRangeVar));

  const lpWeightVar = pickAnyVar([
    "lpWeightPct",
    "lpPct",
    "lpAllocPct",
    "balLpWeightPct",
    "clmmWeightPct",
  ]);
  const hedgeWeightVar = pickAnyVar([
    "paxgWeightPct",
    "goldWeightPct",
    "hedgeWeightPct",
    "hedgeAllocPct",
    "balHedgeWeightPct",
    "defensiveWeightPct",
    "paxgPct",
    "goldPct",
    "hedgePct",
  ]);
  const baseAprVar = pickAnyVar(["baseAprPct", "poolAprPct", "lpAprPct", "baseApr"]);

  const isDca =
    inputKeys.has("totalBudgetUsd") ||
    spec.inputs.some((i) => /tranche|rung|dip|dca|ladder/i.test(i.key)) ||
    /\bdca\b|ladder|bậc thang|rải lệnh|chia lệnh|bắt đáy/i.test(`${spec.badge} ${spec.subtitle}`);
  // Never hijack bespoke multi-tranche dip DCA + TP models with a generic daily-buy DCA backtest unless explicitly requested
  if (isDca && !explicitlyRequested) return spec;

  const hasLpLeg =
    Boolean(lpWeightVar || hasRange) ||
    (spec.executionSteps?.some((s) => s.action === "lp") ?? false);

  const isMultiLegSpotLpHedge =
    Boolean(lpWeightVar || hedgeWeightVar) ||
    /hedge|phòng vệ|phòng thủ|paxg|vàng|gold|stress|spot\s*\+\s*lp/i.test(
      `${spec.badge} ${spec.subtitle}`,
    );

  // Never inject a "spot-lp-hedge" backtest onto non-LP specs unless explicitly requested
  if (isMultiLegSpotLpHedge && !hasLpLeg && !explicitlyRequested) return spec;

  if (!hasRange && !isDca && !isMultiLegSpotLpHedge) return spec;

  const strategy = isDca
    ? "dca"
    : isMultiLegSpotLpHedge
      ? "spot-lp-hedge"
      : "clmm-lp";
  const capitalVar = pickAnyVar([
    "capitalUsd",
    "totalCapitalUsd",
    "totalCapital",
    "portfolioUsd",
    "totalBudgetUsd",
    "equityUsd",
    "entryUsd",
    "budgetUsd",
  ]);
  const hedgeIsPureGold =
    Boolean(hedgeWeightVar && /paxg|gold/i.test(hedgeWeightVar)) ||
    (spec.executionSteps?.some(
      (s) => s.outputSymbol.toUpperCase() === "PAXG" && s.action === "swap",
    ) &&
      !spec.executionSteps?.some((s) => s.protocol === "reserve" || s.action === "hold"));

  const backtestWidget: GenUiAppSpec["widgets"][number] = {
    type: "historical-backtest",
    title: isVi
      ? `Backtest 90 ngày (${sym}/${quoteSym})`
      : `90d Backtest (${sym}/${quoteSym})`,
    strategy,
    symbol: sym,
    source:
      evidence?.ohlcvSource === "coingecko-pro"
        ? "CoinGecko Pro 90d OHLCV"
        : "CoinGecko 90d OHLCV",
    ...(capitalVar ? { capitalVar } : {}),
    ...(lowerRangeVar && upperRangeVar
      ? { lowerRangeVar, upperRangeVar }
      : symRangeVar
        ? { rangeVar: symRangeVar }
        : {}),
    ...(baseAprVar ? { baseAprVar } : {}),
    ...(lpWeightVar ? { lpWeightVar } : {}),
    ...(hedgeWeightVar ? { hedgeWeightVar } : {}),
    ...(strategy === "spot-lp-hedge" && hedgeIsPureGold
      ? { goldShareOfHedge: 1 }
      : {}),
    strategyLabel:
      strategy === "dca"
        ? isVi
          ? "DCA hàng ngày"
          : "Daily DCA"
        : strategy === "spot-lp-hedge"
          ? isVi
            ? "Danh mục kết hợp"
            : "Blended Strategy"
          : isVi
            ? "Chiến lược LP + Phí"
            : "LP + Fees Strategy",
    benchmarkLabel:
      strategy === "clmm-lp"
        ? isVi
          ? `HODL rổ LP đầu kỳ (${sym}+${quoteSym})`
          : `Initial LP Inventory HODL (${sym}+${quoteSym})`
        : isVi
          ? `Giữ nguyên Spot ${sym}`
          : `Hold Spot ${sym} (HODL)`,
    candles,
    ...(evidence?.goldOhlcvCandles && evidence.goldOhlcvCandles.length >= 2
      ? { goldCandles: evidence.goldOhlcvCandles as HistoricalGoldPoint[] }
      : {}),
  };

  const nextWidgets = [...spec.widgets];
  if (explicitlyRequested) {
    // Explicitly requested backtest: promote directly after kpi-grid as Hero
    const kpiIdx = nextWidgets.findIndex((w) => w.type === "kpi-grid");
    nextWidgets.splice(kpiIdx >= 0 ? kpiIdx + 1 : 0, 0, backtestWidget);
  } else {
    // Supplemental auto-attached backtest: append AFTER primary chart and scenario-table so it never hijacks the Hero slot
    let lastChartOrTableIdx = -1;
    for (let i = 0; i < nextWidgets.length; i += 1) {
      if (
        nextWidgets[i].type === "chart" ||
        nextWidgets[i].type === "scenario-table"
      ) {
        lastChartOrTableIdx = i;
      }
    }
    if (lastChartOrTableIdx >= 0) {
      nextWidgets.splice(lastChartOrTableIdx + 1, 0, backtestWidget);
    } else {
      nextWidgets.push(backtestWidget);
    }
  }

  return verifyAndAttachMathAudit(
    {
      ...spec,
      widgets: nextWidgets,
    },
    pool ?? evidence?.primaryPool ?? null,
    Boolean(spec.mathAudit?.repaired),
  );
}

/**
 * General parameterized Single-Source-of-Truth fallback for arbitrary multi-branch allocation prompts
 * (e.g. Spot + CLMM LP + optional RWA/PAXG or USDC buffer) when the LLM planner is unavailable or times out.
 * Dynamically parses user weights, capital, range, and horizon instead of falling back to 100% Spot SL/TP.
 */
export function buildMultiBranchAllocationFallbackSpec(options: {
  prompt: string;
  pool: SolanaPool | null;
  capitalUsd?: number;
  rangeMinPct?: number;
  rangeMaxPct?: number;
  horizonDays?: number;
  isVi?: boolean;
  repaired?: boolean;
}): { spec: GenUiAppSpec; title: string; edgeLabel: string } {
  const {
    prompt,
    pool,
    capitalUsd,
    rangeMinPct,
    rangeMaxPct,
    horizonDays,
    isVi = true,
    repaired = false,
  } = options;
  const sym = pool?.baseSymbol ?? "SOL";
  const quoteSym = pool?.quoteSymbol ?? "USDC";
  const capDefault = clamp(Math.round(capitalUsd ?? 5_000), 500, 1_000_000);
  const maxCap = Math.max(50_000, Math.ceil((capDefault * 4) / 5_000) * 5_000);
  const daysDefault = clamp(Math.round(horizonDays ?? 30), 7, 180);

  // Strip CLMM price-range bounds before reading allocation weights
  const withoutRanges = prompt
    .replace(/(?:±|\+\/-)\s*\d+(?:\.\d+)?\s*%?/gi, " ")
    .replace(
      /(?:khung|range|biên|band)?\s*-\s*\d+(?:\.\d+)?\s*%?\s*(?:đến|tới|to|\/|~|-|–)\s*\+?\s*\d+(?:\.\d+)?\s*%/gi,
      " ",
    );

  const extractLabeledPct = (re: RegExp): number | null => {
    const m = withoutRanges.match(re);
    if (!m) return null;
    const raw = Number(m[1] ?? m[2]);
    return Number.isFinite(raw) ? clamp(Math.round(raw), 0, 100) : null;
  };

  const rawSpotPct = extractLabeledPct(
    /\b(100|\d{1,2}(?:\.\d+)?)\s*%\s*(?:mua\s*)?(?:spot|giữ\s*thẳng|hold)|(?:spot|giữ\s*thẳng)\s*(?:sol|[a-z0-9x]+)?\s*\b(100|\d{1,2}(?:\.\d+)?)\s*%/i,
  );
  const rawLpPct = extractLabeledPct(
    /\b(100|\d{1,2}(?:\.\d+)?)\s*%\s*(?:gửi\s*|rải\s*|nạp\s*)?(?:lp|clmm|whirlpool|orca|raydium|meteora|thanh\s*khoản)|(?:lp|clmm|whirlpool|orca|raydium|meteora)\s*(?:[a-z0-9/]+)?\s*\b(100|\d{1,2}(?:\.\d+)?)\s*%/i,
  );
  const rawPaxgPct = extractLabeledPct(
    /\b(100|\d{1,2}(?:\.\d+)?)\s*%\s*(?:vàng\s*)?(?:paxg|gold|rwa|vàng)|(?:paxg|gold|vàng)\s*\b(100|\d{1,2}(?:\.\d+)?)\s*%/i,
  );
  const hasPaxgBranch =
    /\b(?:paxg|gold|vàng)\b/i.test(withoutRanges) || (rawPaxgPct !== null && rawPaxgPct > 0);
  const hasLpBranch =
    /\b(?:lp|clmm|whirlpool|orca|raydium|meteora)\b|thanh\s*khoản/i.test(prompt);

  // Support slash weight shorthand (e.g. "Build a 50/50 SOL + PAXG portfolio" or "50/30/20 SOL + LP + PAXG")
  let slashSpotPct: number | null = null;
  let slashLpPct: number | null = null;
  let slashPaxgPct: number | null = null;
  if (rawSpotPct === null && rawLpPct === null && rawPaxgPct === null) {
    const slashMatch = withoutRanges.match(
      /\b(\d{1,2})\s*\/\s*(\d{1,2})(?:\s*\/\s*(\d{1,2}))?\b/,
    );
    if (slashMatch) {
      const a = Number(slashMatch[1]);
      const b = Number(slashMatch[2]);
      const c = slashMatch[3] ? Number(slashMatch[3]) : null;
      const total = a + b + (c ?? 0);
      if (Number.isFinite(total) && Math.abs(total - 100) < 0.01 && a > 0 && b > 0) {
        if (c !== null && c > 0) {
          slashSpotPct = a;
          slashLpPct = hasLpBranch ? b : 0;
          slashPaxgPct = hasPaxgBranch ? c : 0;
        } else if (hasLpBranch && !hasPaxgBranch) {
          slashSpotPct = a;
          slashLpPct = b;
        } else if (!hasLpBranch && hasPaxgBranch) {
          slashSpotPct = a;
          slashLpPct = 0;
          slashPaxgPct = b;
        } else {
          slashSpotPct = a;
          slashLpPct = hasLpBranch ? b : 0;
        }
      }
    }
  }

  let spotPct = rawSpotPct ?? slashSpotPct ?? (hasLpBranch ? 50 : 60);
  let lpPct =
    rawLpPct ??
    slashLpPct ??
    (hasLpBranch ? (hasPaxgBranch ? 30 : 100 - spotPct) : 0);
  let hedgePct = hasPaxgBranch
    ? (rawPaxgPct ?? slashPaxgPct ?? Math.max(0, 100 - spotPct - lpPct))
    : Math.max(0, 100 - spotPct - lpPct);

  // Normalize cleanly if user supplied weights summing != 100
  const sumW = spotPct + lpPct + hedgePct;
  if (sumW > 100) {
    spotPct = Math.round((spotPct / sumW) * 100);
    lpPct = Math.round((lpPct / sumW) * 100);
    hedgePct = Math.max(0, 100 - spotPct - lpPct);
  } else if (sumW < 100 && !hasPaxgBranch && hasLpBranch && rawSpotPct !== null && rawLpPct === null) {
    lpPct = 100 - spotPct;
    hedgePct = 0;
  }

  const lowerRangeDefault = clamp(Math.round(Math.abs(rangeMinPct ?? 15)), 5, 60);
  const upperRangeDefault = clamp(Math.round(Math.abs(rangeMaxPct ?? 15)), 5, 120);
  const hasAsymmetricRange = lowerRangeDefault !== upperRangeDefault;
  const rawBaseApr =
    pool && pool.reserveUsd > 0 && pool.volume24hUsd > 0
      ? ((pool.volume24hUsd * ((pool.feeTierBps || 25) / 10_000)) / pool.reserveUsd) * 365 * 100
      : 42;
  const baseAprDefault = clamp(Math.round(rawBaseApr / 5) * 5, 10, 120);
  const baseAprMax = Math.max(180, Math.ceil((baseAprDefault * 2) / 20) * 20);
  const hedgeSymbol = hasPaxgBranch ? "PAXG" : "USDC";

  const lpProtocol: "orca" | "raydium" | "meteora" = /raydium/i.test(prompt)
    ? "raydium"
    : /meteora/i.test(prompt)
      ? "meteora"
      : "orca";
  const lpDexName =
    lpProtocol === "raydium" ? "Raydium" : lpProtocol === "meteora" ? "Meteora" : "Orca";

  const rangeFormulaLow = hasAsymmetricRange ? "lowerRangePct" : "rangePct";
  const rangeFormulaHigh = hasAsymmetricRange ? "upperRangePct" : "rangePct";

  const spec: GenUiAppSpec = {
    version: "1.0",
    badge: hasPaxgBranch
      ? lpPct > 0
        ? `Spot + LP + ${hedgeSymbol}`
        : `${sym} + ${hedgeSymbol}`
      : lpPct > 0
        ? `Spot + CLMM LP · ${sym}`
        : `Spot · ${sym}`,
    subtitle: isVi
      ? `${sym} (${spotPct}% Spot / ${lpPct}% LP ${lpDexName}${hedgePct > 0 ? ` / ${hedgePct}% ${hedgeSymbol}` : ""})`
      : `${sym} (${spotPct}% Spot / ${lpPct}% ${lpDexName} LP${hedgePct > 0 ? ` / ${hedgePct}% ${hedgeSymbol}` : ""})`,
    inputs: [
      {
        key: "capitalUsd",
        label: isVi ? "Tổng vốn ($)" : "Total Capital ($)",
        kind: "slider",
        min: 500,
        max: maxCap,
        step: 250,
        defaultValue: capDefault,
        unit: "$",
      },
      {
        key: "spotPct",
        label: isVi ? `Tỷ trọng Spot ${sym} (%)` : `${sym} Spot Share (%)`,
        kind: "slider",
        min: 0,
        max: 100,
        step: 1,
        defaultValue: spotPct,
        unit: "%",
      },
      {
        key: "lpPct",
        label: isVi ? `Tỷ trọng LP ${lpDexName} (%)` : `${lpDexName} LP Share (%)`,
        kind: "slider",
        min: 0,
        max: 100,
        step: 1,
        defaultValue: lpPct,
        unit: "%",
      },
      ...(hasAsymmetricRange
        ? [
            {
              key: "lowerRangePct",
              label: isVi ? "Biên dưới LP (%)" : "LP Lower Bound (%)",
              kind: "slider" as const,
              min: 5,
              max: 60,
              step: 1,
              defaultValue: lowerRangeDefault,
              unit: "%",
            },
            {
              key: "upperRangePct",
              label: isVi ? "Biên trên LP (%)" : "LP Upper Bound (%)",
              kind: "slider" as const,
              min: 5,
              max: 120,
              step: 1,
              defaultValue: upperRangeDefault,
              unit: "%",
            },
          ]
        : [
            {
              key: "rangePct",
              label: isVi ? "Biên khung LP (±%)" : "LP Range Width (±%)",
              kind: "slider" as const,
              min: 5,
              max: 60,
              step: 1,
              defaultValue: lowerRangeDefault,
              unit: "%",
            },
          ]),
      {
        key: "horizonDays",
        label: isVi ? "Kỳ hạn (ngày)" : "Horizon (days)",
        kind: "slider",
        min: 7,
        max: 180,
        step: 1,
        defaultValue: daysDefault,
        unit: isVi ? "ngày" : "d",
      },
      {
        key: "baseAprPct",
        label: isVi ? "APR tham chiếu pool" : "Pool Reference APR",
        kind: "slider",
        min: 5,
        max: baseAprMax,
        step: 1,
        defaultValue: baseAprDefault,
        unit: "%",
      },
      {
        key: "shockPct",
        label: isVi ? "Kịch bản giá (%)" : "Price Shock (%)",
        kind: "slider",
        min: -50,
        max: 100,
        step: 1,
        defaultValue: 0,
        unit: "%",
      },
    ],
    computed: [
      { key: "effSpotPct", formula: "min(spotPct, 100)" },
      { key: "effLpPct", formula: "min(lpPct, max(100 - effSpotPct, 0))" },
      { key: "effReservePct", formula: "max(100 - effSpotPct - effLpPct, 0)" },
      { key: "spotCapUsd", formula: "capitalUsd * (effSpotPct / 100)" },
      { key: "lpCapUsd", formula: "capitalUsd * (effLpPct / 100)" },
      { key: "reserveCapUsd", formula: "capitalUsd * (effReservePct / 100)" },
      { key: "pa", formula: `spotPrice * max(1 - ${rangeFormulaLow} / 100, 0.05)` },
      { key: "pb", formula: `spotPrice * (1 + ${rangeFormulaHigh} / 100)` },
      { key: "sqrtP0", formula: "sqrt(max(spotPrice, 0.000001))" },
      { key: "sqrtPa", formula: "sqrt(max(pa, 0.000001))" },
      { key: "sqrtPb", formula: "sqrt(max(pb, 0.000001))" },
      {
        key: "unitVal0",
        formula: "(sqrtP0 - sqrtPa) + spotPrice * (safeDiv(1, sqrtP0) - safeDiv(1, sqrtPb))",
      },
      { key: "L", formula: "safeDiv(lpCapUsd, max(unitVal0, 0.000001))" },
      { key: "x0", formula: "L * (safeDiv(1, sqrtP0) - safeDiv(1, sqrtPb))" },
      { key: "y0", formula: "L * (sqrtP0 - sqrtPa)" },
      { key: "lpBaseEntryUsd", formula: "x0 * spotPrice" },
      { key: "lpQuoteEntryUsd", formula: "y0" },
      { key: "totalBaseSwapUsd", formula: "spotCapUsd + lpBaseEntryUsd" },
      { key: "simPrice", formula: "spotPrice * max(1 + shockPct / 100, 0.05)" },
      { key: "spotValUsd", formula: "spotCapUsd * safeDiv(simPrice, max(spotPrice, 0.000001))" },
      {
        key: "lpBaseValUsd",
        formula:
          "if(simPrice <= pa, L * (safeDiv(1, sqrtPa) - safeDiv(1, sqrtPb)) * simPrice, if(simPrice >= pb, 0, L * (safeDiv(1, sqrt(max(simPrice, 0.000001))) - safeDiv(1, sqrtPb)) * simPrice))",
      },
      {
        key: "lpQuoteValUsd",
        formula:
          "if(simPrice <= pa, 0, if(simPrice >= pb, L * (sqrtPb - sqrtPa), L * (sqrt(max(simPrice, 0.000001)) - sqrtPa)))",
      },
      { key: "lpPosUsd", formula: "lpBaseValUsd + lpQuoteValUsd" },
      { key: "lpHodlUsd", formula: "x0 * simPrice + y0" },
      { key: "ilUsd", formula: "if(abs(shockPct) < 0.0001, 0, min(lpPosUsd - lpHodlUsd, 0))" },
      {
        key: "rawConc",
        formula:
          "safeDiv(2, max(2 - sqrt(safeDiv(pa, max(spotPrice, 0.000001))) - sqrt(safeDiv(max(spotPrice, 0.000001), max(pb, 0.000001))), 0.04))",
      },
      { key: "relMult", formula: "safeDiv(rawConc, 10.3787)" },
      {
        key: "anchoredBaseApr",
        formula:
          "if(baseAprPct <= 200, baseAprPct, 200 + safeDiv(40 * (baseAprPct - 200), 40 + (baseAprPct - 200)))",
      },
      {
        key: "effectiveAprPct",
        formula:
          "if(lpCapUsd <= 0, 0, safeDiv(260 * anchoredBaseApr * relMult, max((260 - anchoredBaseApr) + anchoredBaseApr * relMult, 0.01)))",
      },
      {
        key: "inRangeRatio",
        formula: "if(simPrice > pa && simPrice < pb, 1, 0)",
      },
      {
        key: "lpFeesUsd",
        formula: "lpCapUsd * (effectiveAprPct / 100) * (horizonDays / 365) * inRangeRatio",
      },
      {
        key: "reserveValUsd",
        formula: hasPaxgBranch
          ? "reserveCapUsd * (1 + (shockPct / 100) * if(shockPct < 0, 0.10, 0.25))"
          : "reserveCapUsd",
      },
      { key: "totalPortValUsd", formula: "spotValUsd + lpPosUsd + lpFeesUsd + reserveValUsd" },
      { key: "netPnlUsd", formula: "totalPortValUsd - capitalUsd" },
      {
        key: "pureSpotPnlUsd",
        formula: "capitalUsd * (safeDiv(simPrice, max(spotPrice, 0.000001)) - 1)",
      },
    ],
    widgets: [
      {
        type: "kpi-grid",
        title: isVi ? "Tóm tắt chiến lược đa nhánh" : "Multi-Branch Strategy Summary",
        items: [
          {
            label: isVi ? `Vốn Spot ${sym}` : `${sym} Spot Capital`,
            formula: "spotCapUsd",
            format: "usd",
          },
          {
            label: isVi ? `Vốn LP ${lpDexName}` : `${lpDexName} LP Capital`,
            formula: "lpCapUsd",
            format: "usd",
          },
          {
            label: isVi ? "Phí LP dự kiến" : "Est. LP Fees",
            formula: "lpFeesUsd",
            format: "usd",
            positiveWhen: "gt0",
          },
          {
            label: isVi ? "APR hiệu dụng LP" : "Effective LP APR",
            formula: "effectiveAprPct",
            format: "pct",
            positiveWhen: "gt0",
          },
        ],
      },
      {
        type: "alert",
        conditionFormula: "spotPct + lpPct > 100",
        severity: "warning",
        title: isVi
          ? "Tổng tỷ trọng vượt 100% — tự động chuẩn hóa"
          : "Total Weights Exceed 100% — Auto-Normalized",
        message: isVi
          ? "Tổng tỷ trọng Spot + LP đang vượt 100%; nhánh LP tự động giới hạn theo phần vốn còn lại để bảo toàn 100% tổng vốn."
          : "Combined Spot + LP weights exceed 100%; the LP leg is automatically capped to remaining capital so total principal stays conserved at 100%.",
        metricFormula: "spotPct + lpPct",
        metricFormat: "pct",
      },
      {
        type: "chart",
        title: isVi
          ? `PnL so với 100% Spot ${sym}`
          : `PnL vs 100% Spot ${sym}`,
        chartType: "area",
        xVar: "shockPct",
        xMin: -40,
        xMax: 50,
        steps: 37,
        xLabel: isVi ? "Kịch bản giá" : "Price Shock",
        xFormat: "pct_signed",
        yFormat: "usd_signed",
        referenceXFormula: "shockPct",
        referenceXLabel: isVi ? "Kịch bản" : "Shock",
        zeroLine: true,
        series: [
          {
            key: "comboNet",
            label: isVi ? "Danh mục kết hợp" : "Combined Portfolio",
            formula: "netPnlUsd",
            color: "emerald",
          },
          {
            key: "spot100Net",
            label: isVi ? `100% Spot ${sym}` : `100% Spot ${sym}`,
            formula: "pureSpotPnlUsd",
            color: "sky",
          },
        ],
      },
      {
        type: "breakdown",
        title: isVi ? "Phân bổ vốn" : "Capital Split",
        items: [
          {
            label: isVi ? `Spot ${sym}` : `${sym} Spot`,
            formula: "spotCapUsd",
            format: "usd",
            color: "sky",
          },
          {
            label: isVi ? `LP ${lpDexName} (${sym}+${quoteSym})` : `${lpDexName} LP (${sym}+${quoteSym})`,
            formula: "lpCapUsd",
            format: "usd",
            color: "emerald",
          },
          {
            label: hasPaxgBranch
              ? isVi
                ? "Vàng RWA (PAXG)"
                : "RWA Gold (PAXG)"
              : isVi
                ? "USDC dự phòng"
                : "USDC Reserve",
            formula: "reserveCapUsd",
            format: "usd",
            color: "amber",
          },
        ],
      },
      {
        type: "scenario-table",
        title: isVi ? `Sốc giá ${sym}` : `${sym} Price Shocks`,
        rowVar: "shockPct",
        rowValues: [-30, -15, -5, 0, 15, 30, 40],
        rowLabel: isVi ? "Sốc giá" : "Shock",
        rowLabelFormat: "pct_signed",
        columns: [
          {
            label: isVi ? `Giá ${sym}` : `${sym} Price`,
            formula: "simPrice",
            format: "price",
          },
          {
            label: isVi ? "Phí LP" : "LP Fees",
            formula: "lpFeesUsd",
            format: "usd",
          },
          {
            label: "IL ($)",
            formula: "ilUsd",
            format: "usd_signed",
            highlightNegative: true,
          },
          {
            label: isVi ? "PnL ròng" : "Net PnL",
            formula: "netPnlUsd",
            format: "usd_signed",
            highlightNegative: true,
          },
          {
            label: isVi ? "So với 100% Spot" : "vs 100% Spot",
            formula: "netPnlUsd - pureSpotPnlUsd",
            format: "usd_signed",
            highlightNegative: true,
          },
        ],
      },
    ],
    executionSteps: [
      {
        id: "step_swap_spot",
        protocol: "jupiter",
        action: "swap",
        title: isVi ? `Mua Spot ${sym}` : `Buy Spot ${sym}`,
        subtitle: isVi ? `Đổi USDC → ${sym} qua Jupiter` : `Swap USDC → ${sym} via Jupiter`,
        inputSymbol: "USDC",
        outputSymbol: sym,
        amountFormula: "spotCapUsd",
        conditionFormula: "spotCapUsd > 1",
      },
      {
        id: "step_swap_lp_prep",
        protocol: "jupiter",
        action: "swap",
        title: isVi ? `Đổi USDC → ${sym} (LP)` : `Swap USDC → ${sym} (LP)`,
        subtitle: isVi
          ? `Đổi ${quoteSym} → ${sym} qua Jupiter`
          : `Swap ${quoteSym} → ${sym} via Jupiter`,
        inputSymbol: "USDC",
        outputSymbol: sym,
        amountFormula: "lpBaseEntryUsd",
        feedsLpStepId: "step_open_lp",
        conditionFormula: "lpBaseEntryUsd > 1",
      },
      {
        id: "step_open_lp",
        protocol: lpProtocol,
        action: "lp",
        title: isVi
          ? `Nạp LP ${sym}/${quoteSym}`
          : `Deposit ${sym}/${quoteSym} LP`,
        subtitle: isVi
          ? `Nạp cặp ${sym}/${quoteSym} trên ${lpDexName}`
          : `Add ${sym}/${quoteSym} LP on ${lpDexName}`,
        inputSymbol: sym,
        outputSymbol: `${sym}/${quoteSym}`,
        amountFormula: "lpCapUsd",
        rangeLowFormula: rangeFormulaLow,
        rangeHighFormula: rangeFormulaHigh,
        conditionFormula: "lpCapUsd > 1",
      },
      ...(hasPaxgBranch
        ? [
            {
              id: "step_swap_paxg",
              protocol: "jupiter" as const,
              action: "swap" as const,
              title: isVi ? "Mua PAXG" : "Buy PAXG",
              subtitle: isVi ? "Đổi USDC → PAXG qua Jupiter" : "Swap USDC → PAXG via Jupiter",
              inputSymbol: "USDC",
              outputSymbol: "PAXG",
              amountFormula: "reserveCapUsd",
              conditionFormula: "reserveCapUsd > 1",
            },
          ]
        : [
            {
              id: "step_hold_reserve",
              protocol: "reserve" as const,
              action: "hold" as const,
              title: isVi ? "Giữ USDC dự phòng" : "Hold USDC Reserve",
              subtitle: isVi ? "Giữ phần vốn dự phòng bằng USDC" : "Keep reserve capital in USDC",
              inputSymbol: "USDC",
              outputSymbol: "USDC",
              amountFormula: "reserveCapUsd",
              conditionFormula: "reserveCapUsd > 1",
            },
          ]),
    ],
  };

  const title = isVi
    ? hasPaxgBranch
      ? `${sym} ${spotPct}% Spot + ${lpPct}% LP + ${hedgePct}% PAXG`
      : `${sym} ${spotPct}% Spot + ${lpPct}% LP (${hasAsymmetricRange ? `-${lowerRangeDefault}%/+${upperRangeDefault}%` : `±${lowerRangeDefault}%`})`
    : hasPaxgBranch
      ? `${sym} ${spotPct}% Spot + ${lpPct}% LP + ${hedgePct}% PAXG`
      : `${sym} ${spotPct}% Spot + ${lpPct}% LP (${hasAsymmetricRange ? `-${lowerRangeDefault}%/+${upperRangeDefault}%` : `±${lowerRangeDefault}%`})`;

  return {
    spec: verifyAndAttachMathAudit(spec, pool, repaired),
    title,
    edgeLabel: isVi ? "Đa nhánh" : "Multi-Branch",
  };
}

const PRESET_STABLE_SYMBOLS = new Set(["USDC", "USDT", "PYUSD", "USDY", "USD"]);

/**
 * Calibrates the built-in leveraged Kamino + CLMM LP fallback so extreme volatile pool APRs
 * (e.g. 450% raw baseApr) are capped to a realistic <= 120% reference baseline before V3
 * concentration scaling (preventing 164.8% fantasy carry), and grounds user equity/leverage/APR/horizon.
 */
export function buildCalibratedLeverageFallbackSpec(
  pool: SolanaPool | null,
  isVi = false,
  intentCtx?: PromptIntentContext,
): GenUiAppSpec {
  const baseSpec = buildLeverageLpCashflowFallbackSpec(pool, isVi);
  const resolvedCapUsd =
    intentCtx?.params.capital.resolvedUsd ?? intentCtx?.overrides.capitalUsd;
  const levX = intentCtx?.params.lending?.leverageX;
  const borrowApr = intentCtx?.params.lending?.borrowAprPct;
  const lpRange =
    intentCtx?.params.lpRange?.upperPct ?? intentCtx?.params.lpRange?.lowerPct;
  const holdDays = intentCtx?.params.horizonDays ?? intentCtx?.overrides.horizonDays;

  const calibratedComputed = (baseSpec.computed ?? []).map((c) =>
    c.key === "refBaseApr"
      ? {
          ...c,
          formula: "min(max(baseApr, 12), 100)",
        }
      : c,
  );

  const calibratedInputs = baseSpec.inputs.map((inp) => {
    if (
      inp.key === "equityUsd" &&
      resolvedCapUsd !== undefined &&
      Number.isFinite(resolvedCapUsd) &&
      resolvedCapUsd > 0
    ) {
      const nextMax = Math.max(inp.max, Math.ceil((resolvedCapUsd * 2) / 500) * 500);
      return {
        ...inp,
        max: nextMax,
        defaultValue: clamp(Math.round(resolvedCapUsd), inp.min, nextMax),
      };
    }
    if (inp.key === "leverage" && levX !== undefined && Number.isFinite(levX)) {
      const snapped = Math.round(clamp(levX, inp.min, inp.max) * 4) / 4;
      return { ...inp, defaultValue: snapped };
    }
    if (
      inp.key === "borrowAprPct" &&
      borrowApr !== undefined &&
      Number.isFinite(borrowApr)
    ) {
      const nextMax = Math.max(inp.max, Math.ceil((borrowApr * 1.5) / 5) * 5);
      const snapped = Math.round(clamp(borrowApr, inp.min, nextMax) * 2) / 2;
      return { ...inp, max: nextMax, defaultValue: snapped };
    }
    if (
      inp.key === "rangePct" &&
      lpRange !== undefined &&
      Number.isFinite(lpRange)
    ) {
      return {
        ...inp,
        defaultValue: Math.round(clamp(Math.abs(lpRange), inp.min, inp.max)),
      };
    }
    if (
      inp.key === "holdDays" &&
      holdDays !== undefined &&
      Number.isFinite(holdDays)
    ) {
      const nextMax = Math.max(inp.max, Math.min(365, Math.round(holdDays)));
      return {
        ...inp,
        max: nextMax,
        defaultValue: Math.round(clamp(holdDays, inp.min, nextMax)),
      };
    }
    return inp;
  });

  return {
    ...baseSpec,
    inputs: calibratedInputs,
    computed: calibratedComputed,
  };
}

function buildDynamicShockRows(
  baseRows: number[],
  shockRange?: { minPct: number; maxPct: number } | null,
  extraPoints: number[] = [],
): number[] {
  const minBound = shockRange ? Math.round(shockRange.minPct) : null;
  const maxBound = shockRange ? Math.round(shockRange.maxPct) : null;
  const scopedBaseRows =
    minBound !== null && maxBound !== null
      ? baseRows.filter((v) => v >= minBound && v <= maxBound)
      : baseRows;
  const set = new Set<number>([...scopedBaseRows, 0]);
  if (minBound !== null && maxBound !== null) {
    set.add(minBound);
    set.add(maxBound);
    if (set.size < 5) {
      const midNeg = -Math.round((Math.abs(minBound) * 0.5) / 5) * 5;
      const midPos = Math.round((Math.abs(maxBound) * 0.5) / 5) * 5;
      if (midNeg < 0 && midNeg > minBound) set.add(midNeg);
      if (midPos > 0 && midPos < maxBound) set.add(midPos);
    }
  }
  for (const pt of extraPoints) {
    if (Number.isFinite(pt)) set.add(Math.round(pt));
  }
  const sorted = Array.from(set).sort((a, b) => a - b);
  if (sorted.length <= 8) return sorted;
  // Preserve extremes, 0, and requested endpoints while trimming interior duplicates
  const mustKeep = new Set<number>([
    sorted[0],
    0,
    sorted[sorted.length - 1],
    ...(minBound !== null && maxBound !== null ? [minBound, maxBound] : []),
  ]);
  const kept = sorted.filter((v) => mustKeep.has(v));
  const others = sorted.filter((v) => !mustKeep.has(v));
  const step = Math.max(1, Math.ceil(others.length / Math.max(1, 8 - kept.length)));
  for (let i = 0; i < others.length && kept.length < 8; i += step) {
    kept.push(others[i]);
  }
  return Array.from(new Set(kept)).sort((a, b) => a - b);
}

export interface BuildUnleveragedMultiBranchOptions {
  prompt: string;
  pool: SolanaPool | null;
  intentCtx?: PromptIntentContext;
  evidence?: GatheredEvidence;
  isVi?: boolean;
  repaired?: boolean;
}

/**
 * Deterministic, AST-verified Single-Source-of-Truth builder for arbitrary UNLEVERAGED
 * multi-branch portfolios (2+ allocation legs, e.g. 50% LP SOL/USDC -10%/+20% 45d +
 * 30% Spot JUP SL 15%/TP 35% + 20% USDC Kamino Supply 7%/yr — or Spot + PAXG + Kamino Supply).
 * Strictly enforces ZERO borrow/debt/liquidation contamination, exact V3 piecewise CLMM IL,
 * exact clamped SL/TP payoff on the spot leg, positive Kamino lending supply yield,
 * 100% Spot benchmark comparison, and complete capital-conserving executionSteps[].
 */
export function buildUnleveragedMultiBranchFallbackSpec(
  options: BuildUnleveragedMultiBranchOptions,
): BespokeGenUiFallbackMatch {
  const { prompt, pool, evidence, repaired = false } = options;
  const intentCtx = resolveFallbackIntentCtx(prompt, pool, evidence, options.intentCtx);
  const isVi = options.isVi ?? intentCtx.locale === "vi";
  const params = intentCtx.params;
  const overrides = intentCtx.overrides;

  const capDefault = clamp(
    Math.round(params.capital.resolvedUsd ?? overrides.capitalUsd ?? 5_000),
    500,
    1_000_000,
  );
  const maxCap = Math.max(50_000, Math.ceil((capDefault * 4) / 5_000) * 5_000);
  const capStep =
    capDefault % 500 === 0 ? 500 : capDefault % 250 === 0 ? 250 : capDefault % 100 === 0 ? 100 : 50;
  const daysDefault = clamp(
    Math.round(params.horizonDays ?? overrides.horizonDays ?? 30),
    7,
    365,
  );
  const maxDays = Math.max(180, daysDefault);

  const lpLegSpec = params.allocationLegs.find((l) => l.kind === "lp");
  const stakeLegSpec = params.allocationLegs.find((l) => l.kind === "stake");
  const spotLegSpec = params.allocationLegs.find((l) => l.kind === "spot");
  const hedgeLegSpec = params.allocationLegs.find((l) => l.kind === "hedge");
  const reserveLegSpec = params.allocationLegs.find((l) => l.kind === "reserve");

  const hasLpLeg =
    Boolean(lpLegSpec) ||
    params.lp !== null ||
    params.protocolSteps.some((s) => s.action === "lp_deposit");

  const stakeStepSpec = params.protocolSteps.find((s) => s.action === "stake");
  const hasStakeLeg =
    Boolean(stakeLegSpec) ||
    params.staking !== null ||
    Boolean(stakeStepSpec) ||
    /\b(?:jitosol|msol|bsol)\b|liquid\s*stak|\bstak(?:e|ing)\b[^?.!]{0,30}(?:jito|marinade|sol)/i.test(
      prompt,
    );
  const stakeProtocol: "jito" | "marinade" =
    params.staking?.protocol === "marinade" || /\bmarinade\b|\bmsol\b/i.test(prompt)
      ? "marinade"
      : "jito";
  const stakeProtocolName = stakeProtocol === "marinade" ? "Marinade" : "Jito";
  const stakeBaseSym = params.staking?.inputSymbol ?? "SOL";
  const stakeLstSym =
    params.staking?.outputSymbol ??
    (stakeProtocol === "marinade"
      ? "mSOL"
      : /\bbsol\b/i.test(prompt)
        ? "bSOL"
        : "jitoSOL");
  const stakeLstMint =
    stakeLstSym === "mSOL"
      ? "mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So"
      : stakeLstSym === "bSOL"
        ? "bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1"
        : "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn";
  const stakeApyDefault = clamp(
    Math.round((params.staking?.aprPct ?? stakeStepSpec?.aprPct ?? 7) * 2) / 2,
    0.5,
    25,
  );
  const stakeApyMax = Math.max(25, Math.ceil(stakeApyDefault * 2));

  const kaminoSupplyStep = params.protocolSteps.find(
    (s) => s.protocol === "kamino" && s.action === "supply",
  );
  const hasKaminoSupply =
    Boolean(kaminoSupplyStep) ||
    (!intentCtx.flags.hasLeverageOrBorrow && /\bkamino\b/i.test(prompt));
  const kaminoSupplyAprDefault = clamp(
    Number((kaminoSupplyStep?.aprPct ?? 7).toFixed(1)),
    0.5,
    25,
  );

  const hasPaxgLeg =
    Boolean(hedgeLegSpec) ||
    (!hasKaminoSupply && /\b(?:paxg|gold|vàng)\b/i.test(prompt));

  const lpBaseSym =
    params.lp?.pairSymbols?.[0] ??
    lpLegSpec?.symbol ??
    pool?.baseSymbol ??
    intentCtx.primarySymbol ??
    "SOL";
  const lpQuoteSym = params.lp?.pairSymbols?.[1] ?? pool?.quoteSymbol ?? "USDC";

  const { primarySymbol, secondarySymbols } = extractPromptSymbols(prompt);
  const nonQuoteMentioned = Array.from(
    new Set(
      [...(primarySymbol ? [primarySymbol] : []), ...secondarySymbols].filter(
        (s) => !PRESET_STABLE_SYMBOLS.has(s.toUpperCase()),
      ),
    ),
  );
  const externalSpotSym = nonQuoteMentioned.find(
    (s) =>
      s.toUpperCase() !== lpBaseSym.toUpperCase() &&
      s.toUpperCase() !== "PAXG" &&
      s.toUpperCase() !== "XAUT" &&
      (!hasStakeLeg || !/^(?:JITOSOL|MSOL|BSOL)$/i.test(s)),
  );
  const spotSym = hasStakeLeg
    ? stakeBaseSym
    : (spotLegSpec?.symbol ??
      (hasLpLeg ? (externalSpotSym ?? lpBaseSym) : (primarySymbol ?? pool?.baseSymbol ?? "SOL")));

  const benchmarkSym =
    /100\s*%\s*spot\s+([A-Za-z0-9x]+)/i.exec(prompt)?.[1]?.toUpperCase() ??
    (hasLpLeg ? lpBaseSym : spotSym);

  const lpPool =
    evidence?.pools.find(
      (p) => p.baseSymbol.toUpperCase() === lpBaseSym.toUpperCase(),
    ) ??
    (pool && pool.baseSymbol.toUpperCase() === lpBaseSym.toUpperCase() ? pool : pool);
  const spotPool =
    evidence?.pools.find(
      (p) => p.baseSymbol.toUpperCase() === spotSym.toUpperCase(),
    ) ?? null;

  const lpProtocol: "orca" | "raydium" | "meteora" =
    params.lp?.protocol ??
    (/raydium/i.test(prompt)
      ? "raydium"
      : /meteora/i.test(prompt)
        ? "meteora"
        : lpPool?.dexId?.toLowerCase().includes("raydium")
          ? "raydium"
          : lpPool?.dexId?.toLowerCase().includes("meteora")
            ? "meteora"
            : "orca");
  const lpDexName =
    lpProtocol === "raydium"
      ? "Raydium"
      : lpProtocol === "meteora"
        ? "Meteora"
        : "Orca";

  // Resolve branch weights conserving <= 100%
  let lpWeightDefault = hasLpLeg ? (lpLegSpec?.weightPct ?? 50) : 0;
  let spotWeightDefault =
    (hasStakeLeg ? (stakeLegSpec?.weightPct ?? spotLegSpec?.weightPct) : spotLegSpec?.weightPct) ??
    (hasLpLeg ? 30 : 50);
  let paxgWeightDefault = hasPaxgLeg ? (hedgeLegSpec?.weightPct ?? 30) : 0;
  let thirdWeightDefault = hasLpLeg
    ? reserveLegSpec?.weightPct ??
      hedgeLegSpec?.weightPct ??
      Math.max(0, 100 - lpWeightDefault - spotWeightDefault)
    : reserveLegSpec?.weightPct ??
      Math.max(0, 100 - spotWeightDefault - paxgWeightDefault);

  if (hasLpLeg) {
    const total = lpWeightDefault + spotWeightDefault + thirdWeightDefault;
    if (total > 100) {
      lpWeightDefault = Math.round((lpWeightDefault / total) * 100);
      spotWeightDefault = Math.round((spotWeightDefault / total) * 100);
      thirdWeightDefault = Math.max(0, 100 - lpWeightDefault - spotWeightDefault);
    }
  } else {
    const total = spotWeightDefault + paxgWeightDefault + thirdWeightDefault;
    if (total > 100) {
      spotWeightDefault = Math.round((spotWeightDefault / total) * 100);
      paxgWeightDefault = Math.round((paxgWeightDefault / total) * 100);
      thirdWeightDefault = Math.max(0, 100 - spotWeightDefault - paxgWeightDefault);
    }
  }

  const lowerRangeDefault = clamp(
    Math.round(
      Math.abs(
        params.lpRangeLowerPct ??
          params.lpRange?.lowerPct ??
          overrides.rangeMinPct ??
          15,
      ),
    ),
    5,
    60,
  );
  const upperRangeDefault = clamp(
    Math.round(
      Math.abs(
        params.lpRangeUpperPct ??
          params.lpRange?.upperPct ??
          overrides.rangeMaxPct ??
          15,
      ),
    ),
    5,
    120,
  );
  const hasAsymmetricRange = Math.abs(lowerRangeDefault - upperRangeDefault) >= 1;
  const rangeFormulaLow = hasAsymmetricRange ? "lowerRangePct" : "rangePct";
  const rangeFormulaHigh = hasAsymmetricRange ? "upperRangePct" : "rangePct";

  const liveBaseAprRaw =
    lpPool && Number.isFinite(lpPool.estimatedBaseApr) && lpPool.estimatedBaseApr > 0
      ? lpPool.estimatedBaseApr
      : 45;
  const baseAprDefault = Math.max(
    10,
    Math.round(clamp(liveBaseAprRaw, 10, 120) / 5) * 5,
  );
  const baseAprMax = Math.max(200, Math.ceil((baseAprDefault * 1.65) / 25) * 25);

  const hasSlTp = params.stopLossPct !== null || params.takeProfitPct !== null;
  const stopLossDefault = clamp(Math.round(params.stopLossPct ?? 15), 2, 50);
  const takeProfitDefault = clamp(Math.round(params.takeProfitPct ?? 35), 5, 200);
  const tpMax = Math.max(150, Math.ceil((takeProfitDefault * 1.5) / 10) * 10);

  const shockRows = buildDynamicShockRows(
    hasLpLeg
      ? [-35, -20, -lowerRangeDefault, 0, upperRangeDefault, 35, 50]
      : [-40, -25, -10, 0, 20, 40, 60],
    params.shockRange,
    hasSlTp ? [-stopLossDefault, takeProfitDefault] : [],
  );
  const chartMin = Math.min(-40, shockRows[0] - 5);
  const chartMax = Math.max(55, shockRows[shockRows.length - 1] + 5);

  const thirdLegLabel = hasKaminoSupply
    ? isVi
      ? "USDC gửi Kamino"
      : "Kamino USDC Supply"
    : hasPaxgLeg
      ? isVi
        ? "Vàng RWA (PAXG)"
        : "RWA Gold (PAXG)"
      : isVi
        ? "USDC dự phòng"
        : "USDC Reserve";

  const rangeText = hasAsymmetricRange
    ? `-${lowerRangeDefault}%/+${upperRangeDefault}%`
    : `±${lowerRangeDefault}%`;
  const badgeParts = [
    ...(hasStakeLeg ? [`${spotWeightDefault}% Stake ${stakeProtocolName}`] : []),
    ...(hasLpLeg ? [`${lpWeightDefault}% LP ${lpBaseSym}/${lpQuoteSym}`] : []),
    ...(!hasStakeLeg ? [`${spotWeightDefault}% Spot ${spotSym}`] : []),
    ...(hasLpLeg
      ? thirdWeightDefault > 0
        ? [
            hasKaminoSupply
              ? `${thirdWeightDefault}% Kamino USDC`
              : hasPaxgLeg
                ? `${thirdWeightDefault}% PAXG`
                : `${thirdWeightDefault}% USDC`,
          ]
        : []
      : [
          ...(hasPaxgLeg && paxgWeightDefault > 0 ? [`${paxgWeightDefault}% PAXG`] : []),
          ...(thirdWeightDefault > 0
            ? [hasKaminoSupply ? `${thirdWeightDefault}% Kamino USDC` : `${thirdWeightDefault}% USDC`]
            : []),
        ]),
  ];
  const badge = badgeParts.join(" · ").slice(0, 60);
  const subtitle = isVi
    ? `Danh mục không đòn bẩy ${formatUsdCompact(capDefault)}${hasStakeLeg ? ` · Stake ${stakeProtocolName} ${stakeApyDefault}%/năm` : ""}${hasLpLeg ? ` · LP ${rangeText}` : ""}${hasSlTp ? ` · SL -${stopLossDefault}% / TP +${takeProfitDefault}%` : ""}${hasKaminoSupply ? ` · Kamino ${kaminoSupplyAprDefault}%/năm` : ""}`
    : `Unleveraged ${formatUsdCompact(capDefault)} portfolio${hasStakeLeg ? ` · ${stakeProtocolName} Stake ${stakeApyDefault}% APY` : ""}${hasLpLeg ? ` · LP ${rangeText}` : ""}${hasSlTp ? ` · SL -${stopLossDefault}% / TP +${takeProfitDefault}%` : ""}${hasKaminoSupply ? ` · Kamino ${kaminoSupplyAprDefault}% APR` : ""}`;

  const inputs: GenUiAppSpec["inputs"] = [
    {
      key: "capitalUsd",
      label: isVi ? "Tổng vốn ($)" : "Total Capital ($)",
      kind: "slider",
      min: 500,
      max: maxCap,
      step: capStep,
      defaultValue: capDefault,
      unit: "$",
    },
    ...(hasStakeLeg
      ? [
          {
            key: "stakeWeightPct",
            label: isVi
              ? `Tỷ trọng Stake ${stakeProtocolName} (${stakeLstSym}) (%)`
              : `${stakeProtocolName} Stake (${stakeLstSym}) Share (%)`,
            kind: "slider" as const,
            min: 0,
            max: 100,
            step: 1,
            defaultValue: spotWeightDefault,
            unit: "%",
          },
          {
            key: "stakeApyPct",
            label: isVi
              ? `Lãi suất Stake ${stakeProtocolName} (%/năm)`
              : `${stakeProtocolName} Staking APY (%)`,
            kind: "slider" as const,
            min: 0,
            max: stakeApyMax,
            step: 0.5,
            defaultValue: stakeApyDefault,
            unit: "%",
          },
        ]
      : []),
    ...(hasLpLeg
      ? [
          {
            key: "lpWeightPct",
            label: isVi
              ? `Tỷ trọng LP ${lpBaseSym}/${lpQuoteSym} (%)`
              : `${lpBaseSym}/${lpQuoteSym} LP Share (%)`,
            kind: "slider" as const,
            min: 0,
            max: 100,
            step: 1,
            defaultValue: lpWeightDefault,
            unit: "%",
          },
        ]
      : []),
    ...(!hasStakeLeg
      ? [
          {
            key: "spotLegWeightPct",
            label: isVi ? `Tỷ trọng Spot ${spotSym} (%)` : `${spotSym} Spot Share (%)`,
            kind: "slider" as const,
            min: 0,
            max: 100,
            step: 1,
            defaultValue: spotWeightDefault,
            unit: "%",
          },
        ]
      : []),
    ...(!hasLpLeg && hasPaxgLeg
      ? [
          {
            key: "paxgWeightPct",
            label: isVi ? "Tỷ trọng PAXG (%)" : "PAXG Share (%)",
            kind: "slider" as const,
            min: 0,
            max: 100,
            step: 1,
            defaultValue: paxgWeightDefault,
            unit: "%",
          },
        ]
      : []),
    ...(hasLpLeg
      ? hasAsymmetricRange
        ? [
            {
              key: "lowerRangePct",
              label: isVi ? "Biên dưới LP (%)" : "LP Lower Bound (%)",
              kind: "slider" as const,
              min: 5,
              max: 60,
              step: 1,
              defaultValue: lowerRangeDefault,
              unit: "%",
            },
            {
              key: "upperRangePct",
              label: isVi ? "Biên trên LP (%)" : "LP Upper Bound (%)",
              kind: "slider" as const,
              min: 5,
              max: 120,
              step: 1,
              defaultValue: upperRangeDefault,
              unit: "%",
            },
          ]
        : [
            {
              key: "rangePct",
              label: isVi ? "Biên khung LP (±%)" : "LP Range Width (±%)",
              kind: "slider" as const,
              min: 5,
              max: 60,
              step: 1,
              defaultValue: lowerRangeDefault,
              unit: "%",
            },
          ]
      : []),
    ...(hasSlTp
      ? [
          {
            key: "stopLossPct",
            label: isVi ? `Cắt lỗ ${spotSym} (%)` : `${spotSym} Stop Loss (%)`,
            kind: "slider" as const,
            min: 2,
            max: 50,
            step: 1,
            defaultValue: stopLossDefault,
            unit: "%",
          },
          {
            key: "takeProfitPct",
            label: isVi ? `Chốt lời ${spotSym} (%)` : `${spotSym} Take Profit (%)`,
            kind: "slider" as const,
            min: 5,
            max: tpMax,
            step: 1,
            defaultValue: takeProfitDefault,
            unit: "%",
          },
        ]
      : []),
    ...(hasKaminoSupply
      ? [
          {
            key: "kaminoSupplyAprPct",
            label: isVi ? "Lãi suất gửi Kamino (%)" : "Kamino Supply APR (%)",
            kind: "slider" as const,
            min: 0,
            max: 25,
            step: 0.5,
            defaultValue: kaminoSupplyAprDefault,
            unit: "%",
          },
        ]
      : []),
    {
      key: "horizonDays",
      label: isVi ? "Kỳ hạn (ngày)" : "Horizon (days)",
      kind: "slider",
      min: 7,
      max: maxDays,
      step: 1,
      defaultValue: daysDefault,
      unit: isVi ? "ngày" : "d",
    },
    ...(hasLpLeg
      ? [
          {
            key: "baseAprPct",
            label: isVi ? "APR tham chiếu pool" : "Pool Reference APR",
            kind: "slider" as const,
            min: 5,
            max: baseAprMax,
            step: 1,
            defaultValue: baseAprDefault,
            unit: "%",
          },
        ]
      : []),
    {
      key: "shockPct",
      label: isVi ? "Kịch bản giá (%)" : "Price Shock (%)",
      kind: "slider",
      min: Math.min(-60, chartMin),
      max: Math.max(100, chartMax),
      step: 1,
      defaultValue: 0,
      unit: "%",
    },
  ];

  const computed: GenUiAppSpec["computed"] = [
    ...(hasLpLeg
      ? [
          { key: "effLpPct", formula: "min(lpWeightPct, 100)" },
          ...(hasStakeLeg
            ? [
                { key: "effStakePct", formula: "min(stakeWeightPct, max(100 - effLpPct, 0))" },
                { key: "usdcWeightPct", formula: "max(100 - effLpPct - effStakePct, 0)" },
                { key: "lpCapUsd", formula: "capitalUsd * (effLpPct / 100)" },
                { key: "stakeCapUsd", formula: "capitalUsd * (effStakePct / 100)" },
                { key: "usdcCapUsd", formula: "capitalUsd * (usdcWeightPct / 100)" },
              ]
            : [
                { key: "effSpotPct", formula: "min(spotLegWeightPct, max(100 - effLpPct, 0))" },
                { key: "usdcWeightPct", formula: "max(100 - effLpPct - effSpotPct, 0)" },
                { key: "lpCapUsd", formula: "capitalUsd * (effLpPct / 100)" },
                { key: "spotLegCapUsd", formula: "capitalUsd * (effSpotPct / 100)" },
                { key: "usdcCapUsd", formula: "capitalUsd * (usdcWeightPct / 100)" },
              ]),
          { key: "pa", formula: `spotPrice * max(1 - ${rangeFormulaLow} / 100, 0.05)` },
          { key: "pb", formula: `spotPrice * (1 + ${rangeFormulaHigh} / 100)` },
          { key: "sqrtP0", formula: "sqrt(max(spotPrice, 0.000001))" },
          { key: "sqrtPa", formula: "sqrt(max(pa, 0.000001))" },
          { key: "sqrtPb", formula: "sqrt(max(pb, 0.000001))" },
          {
            key: "unitVal0",
            formula:
              "(sqrtP0 - sqrtPa) + spotPrice * (safeDiv(1, sqrtP0) - safeDiv(1, sqrtPb))",
          },
          { key: "L", formula: "safeDiv(lpCapUsd, max(unitVal0, 0.000001))" },
          { key: "x0", formula: "L * (safeDiv(1, sqrtP0) - safeDiv(1, sqrtPb))" },
          { key: "y0", formula: "L * (sqrtP0 - sqrtPa)" },
          { key: "lpBaseEntryUsd", formula: "x0 * spotPrice" },
          { key: "lpQuoteEntryUsd", formula: "y0" },
          { key: "simPrice", formula: "spotPrice * max(1 + shockPct / 100, 0.05)" },
          {
            key: "lpBaseValUsd",
            formula:
              "if(simPrice <= pa, L * (safeDiv(1, sqrtPa) - safeDiv(1, sqrtPb)) * simPrice, if(simPrice >= pb, 0, L * (safeDiv(1, sqrt(max(simPrice, 0.000001))) - safeDiv(1, sqrtPb)) * simPrice))",
          },
          {
            key: "lpQuoteValUsd",
            formula:
              "if(simPrice <= pa, 0, if(simPrice >= pb, L * (sqrtPb - sqrtPa), L * (sqrt(max(simPrice, 0.000001)) - sqrtPa)))",
          },
          { key: "lpPosUsd", formula: "lpBaseValUsd + lpQuoteValUsd" },
          { key: "lpHodlUsd", formula: "x0 * simPrice + y0" },
          {
            key: "ilUsd",
            formula: "if(abs(shockPct) < 0.0001, 0, min(lpPosUsd - lpHodlUsd, 0))",
          },
          { key: "ilPct", formula: "pct(ilUsd, max(lpHodlUsd, 1))" },
          {
            key: "rawConc",
            formula:
              "safeDiv(2, max(2 - sqrt(safeDiv(pa, max(spotPrice, 0.000001))) - sqrt(safeDiv(max(spotPrice, 0.000001), max(pb, 0.000001))), 0.04))",
          },
          { key: "relMult", formula: "safeDiv(rawConc, 10.3787)" },
          {
            key: "anchoredBaseApr",
            formula:
              "if(baseAprPct <= 200, baseAprPct, 200 + safeDiv(40 * (baseAprPct - 200), 40 + (baseAprPct - 200)))",
          },
          {
            key: "effAprPct",
            formula:
              "if(lpCapUsd <= 0, 0, safeDiv(260 * anchoredBaseApr * relMult, max((260 - anchoredBaseApr) + anchoredBaseApr * relMult, 0.01)))",
          },
          { key: "inRange", formula: "if(simPrice > pa && simPrice < pb, 1, 0)" },
          {
            key: "lpFeesUsd",
            formula: "lpCapUsd * (effAprPct / 100) * (horizonDays / 365) * inRange",
          },
        ]
      : [
          ...(hasStakeLeg
            ? [
                { key: "effStakePct", formula: "min(stakeWeightPct, 100)" },
                {
                  key: "effPaxgPct",
                  formula: hasPaxgLeg ? "min(paxgWeightPct, max(100 - effStakePct, 0))" : "0",
                },
                { key: "usdcWeightPct", formula: "max(100 - effStakePct - effPaxgPct, 0)" },
                { key: "stakeCapUsd", formula: "capitalUsd * (effStakePct / 100)" },
              ]
            : [
                { key: "effSpotPct", formula: "min(spotLegWeightPct, 100)" },
                {
                  key: "effPaxgPct",
                  formula: hasPaxgLeg ? "min(paxgWeightPct, max(100 - effSpotPct, 0))" : "0",
                },
                { key: "usdcWeightPct", formula: "max(100 - effSpotPct - effPaxgPct, 0)" },
                { key: "spotLegCapUsd", formula: "capitalUsd * (effSpotPct / 100)" },
              ]),
          { key: "paxgCapUsd", formula: "capitalUsd * (effPaxgPct / 100)" },
          { key: "usdcCapUsd", formula: "capitalUsd * (usdcWeightPct / 100)" },
          { key: "simPrice", formula: "spotPrice * max(1 + shockPct / 100, 0.05)" },
          {
            key: "paxgValUsd",
            formula: "paxgCapUsd * (1 + (shockPct / 100) * if(shockPct < 0, 0.10, 0.25))",
          },
        ]),
    ...(hasStakeLeg
      ? [
          { key: "shockRatio", formula: "max(1 + shockPct / 100, 0.05)" },
          {
            key: "stakeYieldUsd",
            formula: "stakeCapUsd * (stakeApyPct / 100) * (horizonDays / 365)",
          },
          {
            key: "stakeValUsd",
            formula:
              "stakeCapUsd * (1 + (stakeApyPct / 100) * (horizonDays / 365)) * shockRatio",
          },
          { key: "stakePnlUsd", formula: "stakeValUsd - stakeCapUsd" },
        ]
      : [
          {
            key: "spotLegRetRatio",
            formula: hasSlTp
              ? "max(-stopLossPct / 100, min(takeProfitPct / 100, shockPct / 100))"
              : "max(shockPct / 100, -0.95)",
          },
          { key: "spotLegValUsd", formula: "spotLegCapUsd * (1 + spotLegRetRatio)" },
          { key: "spotLegPnlUsd", formula: "spotLegValUsd - spotLegCapUsd" },
        ]),
    {
      key: "kaminoInterestUsd",
      formula: hasKaminoSupply
        ? "usdcCapUsd * (kaminoSupplyAprPct / 100) * (horizonDays / 365)"
        : "0",
    },
    {
      key: "thirdLegValUsd",
      formula: hasKaminoSupply
        ? "usdcCapUsd + kaminoInterestUsd"
        : hasLpLeg && hasPaxgLeg
          ? "usdcCapUsd * (1 + (shockPct / 100) * if(shockPct < 0, 0.10, 0.25))"
          : "usdcCapUsd",
    },
    {
      key: "totalPortValUsd",
      formula: hasLpLeg
        ? hasStakeLeg
          ? "lpPosUsd + lpFeesUsd + stakeValUsd + thirdLegValUsd"
          : "lpPosUsd + lpFeesUsd + spotLegValUsd + thirdLegValUsd"
        : hasStakeLeg
          ? "stakeValUsd + paxgValUsd + thirdLegValUsd"
          : "spotLegValUsd + paxgValUsd + thirdLegValUsd",
    },
    { key: "netPnlUsd", formula: "totalPortValUsd - capitalUsd" },
    {
      key: "spot100PnlUsd",
      formula: "capitalUsd * (max(1 + shockPct / 100, 0.05) - 1)",
    },
    { key: "vsSpot100Usd", formula: "netPnlUsd - spot100PnlUsd" },
  ];

  const secondWeightVar = hasStakeLeg ? "stakeWeightPct" : "spotLegWeightPct";
  const weightSumFormula = hasLpLeg
    ? `lpWeightPct + ${secondWeightVar}`
    : hasPaxgLeg
      ? `${secondWeightVar} + paxgWeightPct`
      : secondWeightVar;

  const widgets: GenUiAppSpec["widgets"] = [
    {
      type: "alert",
      conditionFormula: `${weightSumFormula} > 100`,
      severity: "warning",
      title: isVi
        ? "Tổng tỷ trọng vượt 100% — tự động chuẩn hóa"
        : "Total Weights Exceed 100% — Auto-Normalized",
      message: isVi
        ? "Tổng tỷ trọng các nhánh đang vượt 100%; hệ thống tự giới hạn theo phần vốn còn lại để bảo toàn 100% tổng vốn."
        : "Combined branch weights exceed 100%; allocations are automatically capped to remaining capital so total principal stays conserved at 100%.",
      metricFormula: weightSumFormula,
      metricFormat: "pct",
    },
    {
      type: "kpi-grid",
      title: isVi ? "Tóm tắt chiến lược đa nhánh" : "Multi-Branch Strategy Summary",
      items: [
        {
          label: isVi ? "Lãi/Lỗ ròng" : "Net PnL",
          formula: "netPnlUsd",
          format: "usd_signed",
          positiveWhen: "gt0",
        },
        ...(hasLpLeg
          ? [
              {
                label: isVi ? "Phí LP dự kiến" : "Est. LP Fees",
                formula: "lpFeesUsd",
                format: "usd" as const,
                positiveWhen: "gt0" as const,
              },
            ]
          : []),
        ...(hasStakeLeg
          ? [
              {
                label: isVi ? `Lãi Stake ${stakeProtocolName}` : `${stakeProtocolName} Staking Yield`,
                formula: "stakeYieldUsd",
                format: "usd" as const,
                positiveWhen: "gt0" as const,
              },
            ]
          : hasKaminoSupply
            ? [
                {
                  label: isVi ? "Lãi Kamino" : "Kamino Yield",
                  formula: "kaminoInterestUsd",
                  format: "usd" as const,
                  positiveWhen: "gt0" as const,
                },
              ]
            : hasLpLeg
              ? [
                  {
                    label: isVi ? "APR hiệu dụng LP" : "Effective LP APR",
                    formula: "effAprPct",
                    format: "pct" as const,
                    positiveWhen: "gt0" as const,
                  },
                ]
              : [
                  {
                    label: isVi ? `Vốn Spot ${spotSym}` : `${spotSym} Spot Capital`,
                    formula: "spotLegCapUsd",
                    format: "usd" as const,
                    positiveWhen: "neutral" as const,
                  },
                ]),
        {
          label: isVi
            ? `So với 100% Spot ${benchmarkSym}`
            : `vs 100% Spot ${benchmarkSym}`,
          formula: "vsSpot100Usd",
          format: "usd_signed",
          positiveWhen: "gt0",
        },
      ],
    },
    {
      type: "chart",
      title: isVi
        ? `PnL so với 100% Spot ${benchmarkSym}`
        : `PnL vs 100% Spot ${benchmarkSym}`,
      chartType: "area",
      xVar: "shockPct",
      xMin: chartMin,
      xMax: chartMax,
      steps: 31,
      xLabel: isVi ? "Kịch bản giá" : "Price Shock",
      xFormat: "pct_signed",
      yFormat: "usd_signed",
      referenceXFormula: "shockPct",
      referenceXLabel: isVi ? "Kịch bản" : "Shock",
      zeroLine: true,
      series: [
        {
          key: "comboNet",
          label: isVi ? "Danh mục kết hợp" : "Combined Portfolio",
          formula: "netPnlUsd",
          color: "emerald",
        },
        {
          key: "spot100Net",
          label: `100% Spot ${benchmarkSym}`,
          formula: "spot100PnlUsd",
          color: "sky",
        },
      ],
    },
    {
      type: "scenario-table",
      title: isVi
        ? `Sốc giá thị trường (${shockRows[0]}% đến +${shockRows[shockRows.length - 1]}%)`
        : `Market Shock Matrix (${shockRows[0]}% to +${shockRows[shockRows.length - 1]}%)`,
      rowVar: "shockPct",
      rowValues: shockRows,
      rowLabel: isVi ? "Sốc giá" : "Shock",
      rowLabelFormat: "pct_signed",
      columns: [
        {
          label: isVi ? "PnL Danh mục" : "Portfolio PnL",
          formula: "netPnlUsd",
          format: "usd_signed",
          highlightNegative: true,
        },
        {
          label: `100% Spot ${benchmarkSym}`,
          formula: "spot100PnlUsd",
          format: "usd_signed",
          highlightNegative: true,
        },
        {
          label: isVi ? "So với 100% Spot" : "vs 100% Spot",
          formula: "vsSpot100Usd",
          format: "usd_signed",
          highlightNegative: true,
        },
        ...(hasLpLeg
          ? [
              {
                label: "IL (%)",
                formula: "ilPct",
                format: "pct_signed" as const,
                highlightNegative: true,
              },
              {
                label: isVi ? "Phí LP" : "LP Fees",
                formula: "lpFeesUsd",
                format: "usd" as const,
              },
            ]
          : [
              {
                label: hasStakeLeg
                  ? isVi
                    ? `PnL Stake ${stakeLstSym}`
                    : `${stakeLstSym} Stake PnL`
                  : isVi
                    ? `PnL ${spotSym}`
                    : `${spotSym} PnL`,
                formula: hasStakeLeg ? "stakePnlUsd" : "spotLegPnlUsd",
                format: "usd_signed" as const,
                highlightNegative: true,
              },
              {
                label: isVi ? "Tổng giá trị" : "Total Value",
                formula: "totalPortValUsd",
                format: "usd" as const,
              },
            ]),
      ],
    },
    {
      type: "breakdown",
      title: isVi ? "Phân bổ vốn" : "Capital Split",
      items: [
        ...(hasStakeLeg
          ? [
              {
                label: isVi
                  ? `Stake ${stakeProtocolName} (${stakeLstSym})`
                  : `${stakeProtocolName} Stake (${stakeLstSym})`,
                formula: "stakeCapUsd",
                format: "usd" as const,
                color: "sky" as const,
              },
            ]
          : []),
        ...(hasLpLeg
          ? [
              {
                label: isVi
                  ? `LP ${lpDexName} (${lpBaseSym}/${lpQuoteSym})`
                  : `${lpDexName} LP (${lpBaseSym}/${lpQuoteSym})`,
                formula: "lpCapUsd",
                format: "usd" as const,
                color: "emerald" as const,
              },
            ]
          : []),
        ...(!hasStakeLeg
          ? [
              {
                label: isVi ? `Spot ${spotSym}` : `${spotSym} Spot`,
                formula: "spotLegCapUsd",
                format: "usd" as const,
                color: "sky" as const,
              },
            ]
          : []),
        ...(!hasLpLeg && hasPaxgLeg
          ? [
              {
                label: isVi ? "Vàng RWA (PAXG)" : "RWA Gold (PAXG)",
                formula: "paxgCapUsd",
                format: "usd" as const,
                color: "amber" as const,
              },
            ]
          : []),
        {
          label: thirdLegLabel,
          formula: "usdcCapUsd",
          format: "usd",
          color: hasKaminoSupply ? "violet" : "amber",
        },
      ],
    },
  ];

  const executionSteps: NonNullable<GenUiAppSpec["executionSteps"]> = [
    ...(hasStakeLeg
      ? [
          {
            id: "step_buy_stake_sol",
            protocol: "jupiter" as const,
            action: "swap" as const,
            title: isVi
              ? `Mua ${stakeBaseSym} (cho ${stakeProtocolName})`
              : `Buy ${stakeBaseSym} (for ${stakeProtocolName})`,
            subtitle: isVi
              ? `Đổi USDC → ${stakeBaseSym} qua Jupiter để stake ${stakeProtocolName}`
              : `Swap USDC → ${stakeBaseSym} via Jupiter for ${stakeProtocolName} staking`,
            inputSymbol: "USDC",
            outputSymbol: stakeBaseSym,
            amountFormula: "stakeCapUsd",
            fundingSource: "wallet" as const,
            conditionFormula: "stakeCapUsd >= 1",
            inputMint: USDC_MINT,
            outputMint: SOL_MINT,
            ...(lpPool?.address && lpBaseSym.toUpperCase() === stakeBaseSym.toUpperCase()
              ? { poolAddress: lpPool.address }
              : {}),
          },
          {
            id: "step_stake_lst",
            protocol: "jito" as const,
            action: "stake" as const,
            title: isVi
              ? `Stake ${stakeBaseSym} → ${stakeLstSym} trên ${stakeProtocolName}`
              : `Stake ${stakeBaseSym} → ${stakeLstSym} on ${stakeProtocolName}`,
            subtitle: isVi
              ? `Tích lũy lợi suất staking thanh khoản trên ${stakeProtocolName} cho phần vốn ${stakeBaseSym}`
              : `Earn liquid staking yield on ${stakeProtocolName} across your ${stakeBaseSym} leg`,
            inputSymbol: stakeBaseSym,
            outputSymbol: stakeLstSym,
            amountFormula: "stakeCapUsd",
            tokenAmountFormula: "safeDiv(stakeCapUsd, max(spotPrice, 0.0001))",
            tokenAmountUnit: stakeBaseSym,
            dependsOnStepId: "step_buy_stake_sol",
            fundingSource: "prior-step" as const,
            conditionFormula: "stakeCapUsd >= 1",
            inputMint: SOL_MINT,
            outputMint: stakeLstMint,
          },
        ]
      : []),
    ...(hasLpLeg
      ? [
          {
            id: "step_swap_lp_prep",
            protocol: "jupiter" as const,
            action: "swap" as const,
            title: isVi
              ? `Đổi ${lpQuoteSym} → ${lpBaseSym} (LP)`
              : `Swap ${lpQuoteSym} → ${lpBaseSym} (LP)`,
            subtitle: isVi
              ? `Đổi ${lpQuoteSym} → ${lpBaseSym} qua Jupiter`
              : `Swap ${lpQuoteSym} → ${lpBaseSym} via Jupiter`,
            inputSymbol: lpQuoteSym,
            outputSymbol: lpBaseSym,
            amountFormula: "lpBaseEntryUsd",
            fundingSource: "lp-prep" as const,
            feedsLpStepId: "step_open_lp",
            conditionFormula: "lpBaseEntryUsd >= 1",
            ...(lpPool?.quoteMint ? { inputMint: lpPool.quoteMint } : {}),
            ...(lpPool?.baseMint ? { outputMint: lpPool.baseMint } : {}),
            ...(lpPool?.address ? { poolAddress: lpPool.address } : {}),
          },
          {
            id: "step_open_lp",
            protocol: lpProtocol,
            action: "lp" as const,
            title: isVi
              ? `Nạp LP ${lpBaseSym}/${lpQuoteSym}`
              : `Deposit ${lpBaseSym}/${lpQuoteSym} LP`,
            subtitle: isVi
              ? `Nạp cặp ${lpBaseSym}/${lpQuoteSym} trên ${lpDexName}`
              : `Add ${lpBaseSym}/${lpQuoteSym} LP on ${lpDexName}`,
            inputSymbol: lpBaseSym,
            secondaryInputSymbol: lpQuoteSym,
            outputSymbol: `${lpBaseSym}/${lpQuoteSym}`,
            amountFormula: "lpCapUsd",
            rangeLowFormula: rangeFormulaLow,
            rangeHighFormula: rangeFormulaHigh,
            dependsOnStepId: "step_swap_lp_prep",
            fundingSource: "wallet" as const,
            conditionFormula: "lpCapUsd >= 1",
            ...(lpPool?.baseMint
              ? { inputMint: lpPool.baseMint, outputMint: lpPool.baseMint }
              : {}),
            ...(lpPool?.quoteMint ? { secondaryInputMint: lpPool.quoteMint } : {}),
            ...(lpPool?.address ? { poolAddress: lpPool.address } : {}),
          },
        ]
      : []),
    ...(!hasStakeLeg
      ? [
          {
            id: "step_swap_spot",
            protocol: "jupiter" as const,
            action: "swap" as const,
            title: isVi ? `Mua Spot ${spotSym}` : `Buy Spot ${spotSym}`,
            subtitle: isVi
              ? hasSlTp
                ? `Đổi USDC → ${spotSym} qua Jupiter (SL -${stopLossDefault}% / TP +${takeProfitDefault}%)`
                : `Đổi USDC → ${spotSym} qua Jupiter`
              : hasSlTp
                ? `Swap USDC → ${spotSym} via Jupiter (SL -${stopLossDefault}% / TP +${takeProfitDefault}%)`
                : `Swap USDC → ${spotSym} via Jupiter`,
            inputSymbol: "USDC",
            outputSymbol: spotSym,
            amountFormula: "spotLegCapUsd",
            fundingSource: "wallet" as const,
            conditionFormula: "spotLegCapUsd >= 1",
            ...(spotPool?.baseMint ? { outputMint: spotPool.baseMint } : {}),
            ...(spotPool?.address ? { poolAddress: spotPool.address } : {}),
          },
        ]
      : []),
    ...(!hasLpLeg && hasPaxgLeg
      ? [
          {
            id: "step_swap_paxg",
            protocol: "jupiter" as const,
            action: "swap" as const,
            title: isVi ? "Mua PAXG" : "Buy PAXG",
            subtitle: isVi
              ? "Đổi USDC → PAXG qua Jupiter"
              : "Swap USDC → PAXG via Jupiter",
            inputSymbol: "USDC",
            outputSymbol: "PAXG",
            amountFormula: "paxgCapUsd",
            fundingSource: "wallet" as const,
            conditionFormula: "paxgCapUsd >= 1",
          },
        ]
      : []),
    ...(hasKaminoSupply
      ? [
          {
            id: "step_kamino_supply",
            protocol: "kamino" as const,
            action: "supply" as const,
            title: isVi ? "Gửi USDC vào Kamino" : "Supply USDC on Kamino",
            subtitle: isVi
              ? "Gửi USDC kiếm lãi trên Kamino Lend (không vay, không thanh lý)"
              : "Supply USDC to earn yield on Kamino Lend (no debt, no liquidation)",
            inputSymbol: "USDC",
            outputSymbol: "kUSDC",
            amountFormula: "usdcCapUsd",
            fundingSource: "wallet" as const,
            conditionFormula: "usdcCapUsd >= 1",
          },
        ]
      : hasLpLeg && hasPaxgLeg
        ? [
            {
              id: "step_swap_paxg",
              protocol: "jupiter" as const,
              action: "swap" as const,
              title: isVi ? "Mua PAXG" : "Buy PAXG",
              subtitle: isVi
                ? "Đổi USDC → PAXG qua Jupiter"
                : "Swap USDC → PAXG via Jupiter",
              inputSymbol: "USDC",
              outputSymbol: "PAXG",
              amountFormula: "usdcCapUsd",
              fundingSource: "wallet" as const,
              conditionFormula: "usdcCapUsd >= 1",
            },
          ]
        : [
            {
              id: "step_hold_reserve",
              protocol: "reserve" as const,
              action: "hold" as const,
              title: isVi ? "Giữ USDC dự phòng" : "Hold USDC Reserve",
              subtitle: isVi
                ? "Giữ phần vốn dự phòng bằng USDC"
                : "Keep reserve capital in USDC",
              inputSymbol: "USDC",
              outputSymbol: "USDC",
              amountFormula: "usdcCapUsd",
              fundingSource: "wallet" as const,
              conditionFormula: "usdcCapUsd >= 1",
            },
          ]),
  ];

  const spec: GenUiAppSpec = {
    version: "1.0",
    badge,
    subtitle,
    swapTargetSymbol: spotSym,
    ...(lpPool?.address ? { swapTargetPoolAddress: lpPool.address } : {}),
    inputs,
    computed,
    widgets,
    executionSteps,
  };

  const audited = verifyAndAttachMathAudit(spec, lpPool ?? pool, repaired);
  const semanticFidelity = verifySpecSemanticFidelity(intentCtx, audited, lpPool ?? pool);
  return {
    spec: {
      ...audited,
      ...(audited.mathAudit
        ? { mathAudit: { ...audited.mathAudit, semanticFidelity } }
        : {}),
    },
    title: badge,
    edgeLabel: isVi ? "Đa nhánh" : "Multi-Branch",
  };
}

export interface BuildCrossAssetSpotVsLpOptions {
  prompt: string;
  pool: SolanaPool | null;
  intentCtx?: PromptIntentContext;
  evidence?: GatheredEvidence;
  isVi?: boolean;
  repaired?: boolean;
}

/**
 * Deterministic, math-verified head-to-head comparison builder for cross-asset Spot vs CLMM LP
 * prompts (e.g. "$2,500 memecoin WIF vs LP SOL/USDC ±8% for 14 days").
 * Preserves BOTH assets in KPIs, chart, shock table, and executionSteps[] using exact scale-invariant
 * Uniswap V3 CLMM math and calibrated reference APR (<= 120%).
 */
export function buildCrossAssetSpotVsLpSpec(
  options: BuildCrossAssetSpotVsLpOptions,
): BespokeGenUiFallbackMatch {
  const { prompt, pool, evidence, repaired = false } = options;
  const intentCtx = resolveFallbackIntentCtx(prompt, pool, evidence, options.intentCtx);
  const isVi = options.isVi ?? intentCtx.locale === "vi";
  const params = intentCtx.params;
  const overrides = intentCtx.overrides;

  const lpBaseSym = params.lp?.pairSymbols?.[0] ?? "SOL";
  const lpQuoteSym = params.lp?.pairSymbols?.[1] ?? "USDC";
  const { primarySymbol, secondarySymbols } = extractPromptSymbols(prompt);
  const distinctNonQuote = Array.from(
    new Set(
      [...(primarySymbol ? [primarySymbol] : []), ...secondarySymbols].filter(
        (s) => !PRESET_STABLE_SYMBOLS.has(s.toUpperCase()),
      ),
    ),
  );
  const spotAltSym =
    distinctNonQuote.find((s) => s.toUpperCase() !== lpBaseSym.toUpperCase()) ??
    primarySymbol ??
    "WIF";

  const lpPool =
    evidence?.pools.find(
      (p) => p.baseSymbol.toUpperCase() === lpBaseSym.toUpperCase(),
    ) ??
    (pool && pool.baseSymbol.toUpperCase() === lpBaseSym.toUpperCase() ? pool : null);
  const altPool =
    evidence?.pools.find(
      (p) => p.baseSymbol.toUpperCase() === spotAltSym.toUpperCase(),
    ) ??
    (pool && pool.baseSymbol.toUpperCase() === spotAltSym.toUpperCase() ? pool : null);

  const capDefault = clamp(
    Math.round(params.capital.resolvedUsd ?? overrides.capitalUsd ?? 2_500),
    250,
    1_000_000,
  );
  const maxCap = Math.max(50_000, Math.ceil((capDefault * 4) / 500) * 500);
  const capStep =
    capDefault % 500 === 0 ? 500 : capDefault % 250 === 0 ? 250 : capDefault % 100 === 0 ? 100 : 50;

  const lowerDefault = clamp(
    Math.round(
      Math.abs(
        params.lpRangeLowerPct ??
          params.lpRange?.lowerPct ??
          overrides.rangeMinPct ??
          8,
      ),
    ),
    3,
    60,
  );
  const upperDefault = clamp(
    Math.round(
      Math.abs(
        params.lpRangeUpperPct ??
          params.lpRange?.upperPct ??
          overrides.rangeMaxPct ??
          8,
      ),
    ),
    3,
    120,
  );
  const hasAsymmetricRange = Math.abs(lowerDefault - upperDefault) >= 1;
  const rangeFormulaLow = hasAsymmetricRange ? "lowerRangePct" : "rangePct";
  const rangeFormulaHigh = hasAsymmetricRange ? "upperRangePct" : "rangePct";

  const daysDefault = clamp(
    Math.round(params.horizonDays ?? overrides.horizonDays ?? 14),
    1,
    180,
  );

  const liveBaseAprRaw =
    lpPool && Number.isFinite(lpPool.estimatedBaseApr) && lpPool.estimatedBaseApr > 0
      ? lpPool.estimatedBaseApr
      : 45;
  const baseAprDefault = Math.max(
    10,
    Math.round(clamp(liveBaseAprRaw, 10, 120) / 5) * 5,
  );
  const baseAprMax = Math.max(200, Math.ceil((baseAprDefault * 1.65) / 25) * 25);

  const lpProtocol: "orca" | "raydium" | "meteora" =
    params.lp?.protocol ??
    (/raydium/i.test(prompt)
      ? "raydium"
      : /meteora/i.test(prompt)
        ? "meteora"
        : lpPool?.dexId?.toLowerCase().includes("raydium")
          ? "raydium"
          : lpPool?.dexId?.toLowerCase().includes("meteora")
            ? "meteora"
            : "orca");
  const lpDexName =
    lpProtocol === "raydium"
      ? "Raydium CLMM"
      : lpProtocol === "meteora"
        ? "Meteora DLMM"
        : "Orca Whirlpool";

  const shockRows = buildDynamicShockRows(
    [-30, -15, -lowerDefault, 0, upperDefault, 15, 30],
    params.shockRange,
  );
  const chartMin = Math.min(-40, shockRows[0] - 5);
  const chartMax = Math.max(40, shockRows[shockRows.length - 1] + 5);
  const rangeBadge = hasAsymmetricRange
    ? `-${lowerDefault}%/+${upperDefault}%`
    : `±${lowerDefault}%`;

  const badge = isVi
    ? `Spot ${spotAltSym} vs LP ${lpBaseSym}/${lpQuoteSym}`
    : `Spot ${spotAltSym} vs ${lpBaseSym}/${lpQuoteSym} LP`;
  const subtitle = isVi
    ? `So sánh ${formatUsdCompact(capDefault)} vào Spot ${spotAltSym} hay LP ${lpBaseSym}/${lpQuoteSym} (${rangeBadge}, ${daysDefault} ngày)`
    : `Head-to-head ${formatUsdCompact(capDefault)}: 100% Spot ${spotAltSym} vs ${lpBaseSym}/${lpQuoteSym} CLMM LP (${rangeBadge}, ${daysDefault}d)`;

  const spec: GenUiAppSpec = {
    version: "1.0",
    badge,
    subtitle,
    swapTargetSymbol: spotAltSym,
    ...(altPool?.address
      ? { swapTargetPoolAddress: altPool.address }
      : lpPool?.address
        ? { swapTargetPoolAddress: lpPool.address }
        : {}),
    inputs: [
      {
        key: "capitalUsd",
        label: isVi ? "Tổng vốn ($)" : "Total Capital ($)",
        kind: "slider",
        min: 250,
        max: maxCap,
        step: capStep,
        defaultValue: capDefault,
        unit: "$",
      },
      ...(hasAsymmetricRange
        ? [
            {
              key: "lowerRangePct",
              label: isVi ? "Biên dưới LP (%)" : "LP Lower Bound (%)",
              kind: "slider" as const,
              min: 3,
              max: 60,
              step: 1,
              defaultValue: lowerDefault,
              unit: "%",
            },
            {
              key: "upperRangePct",
              label: isVi ? "Biên trên LP (%)" : "LP Upper Bound (%)",
              kind: "slider" as const,
              min: 3,
              max: 120,
              step: 1,
              defaultValue: upperDefault,
              unit: "%",
            },
          ]
        : [
            {
              key: "rangePct",
              label: isVi ? "Biên khung LP (±%)" : "LP Range Width (±%)",
              kind: "slider" as const,
              min: 3,
              max: 60,
              step: 1,
              defaultValue: lowerDefault,
              unit: "%",
            },
          ]),
      {
        key: "horizonDays",
        label: isVi ? "Kỳ hạn (ngày)" : "Horizon (days)",
        kind: "slider",
        min: 1,
        max: 180,
        step: 1,
        defaultValue: daysDefault,
        unit: isVi ? "ngày" : "d",
      },
      {
        key: "baseAprPct",
        label: isVi ? "APR tham chiếu pool" : "Pool Reference APR",
        kind: "slider",
        min: 5,
        max: baseAprMax,
        step: 1,
        defaultValue: baseAprDefault,
        unit: "%",
      },
      {
        key: "shockPct",
        label: isVi ? "Kịch bản giá (%)" : "Price Shock (%)",
        kind: "slider",
        min: Math.min(-60, chartMin),
        max: Math.max(100, chartMax),
        step: 1,
        defaultValue: 0,
        unit: "%",
      },
      {
        key: "chooseOptionLp",
        label: isVi
          ? `Phương án thực thi (0=Spot ${spotAltSym}, 1=LP ${lpBaseSym})`
          : `Execution Mode (0=Spot ${spotAltSym}, 1=${lpBaseSym} LP)`,
        kind: "toggle",
        min: 0,
        max: 1,
        step: 1,
        defaultValue: 1,
      },
    ],
    computed: [
      { key: "shockRatio", formula: "max(1 + shockPct / 100, 0.05)" },
      // Option A: 100% Spot Altcoin (e.g. WIF)
      { key: "altValueUsd", formula: "capitalUsd * shockRatio" },
      { key: "altNetPnlUsd", formula: "altValueUsd - capitalUsd" },
      { key: "altMaxLoss30Usd", formula: "-capitalUsd * 0.30" },
      // Option B: 100% Scale-Invariant Exact Uniswap V3 CLMM LP (e.g. SOL/USDC)
      { key: "paRatio", formula: `max(1 - ${rangeFormulaLow} / 100, 0.05)` },
      { key: "pbRatio", formula: `1 + ${rangeFormulaHigh} / 100` },
      { key: "sqrtRa", formula: "sqrt(max(paRatio, 0.000001))" },
      { key: "sqrtRb", formula: "sqrt(max(pbRatio, 0.000001))" },
      {
        key: "unitVal0",
        formula: "(1 - sqrtRa) + (1 - safeDiv(1, sqrtRb))",
      },
      { key: "L0", formula: "safeDiv(capitalUsd, max(unitVal0, 0.000001))" },
      { key: "baseEntryUsd", formula: "L0 * (1 - safeDiv(1, sqrtRb))" },
      { key: "quoteEntryUsd", formula: "L0 * (1 - sqrtRa)" },
      { key: "lpHodlUsd", formula: "baseEntryUsd * shockRatio + quoteEntryUsd" },
      {
        key: "lpPosUsd",
        formula:
          "if(shockRatio <= paRatio, L0 * (safeDiv(1, sqrtRa) - safeDiv(1, sqrtRb)) * shockRatio, if(shockRatio >= pbRatio, L0 * (sqrtRb - sqrtRa), L0 * (2 * sqrt(max(shockRatio, 0.000001)) - sqrtRa - safeDiv(shockRatio, sqrtRb))))",
      },
      {
        key: "ilUsd",
        formula: "if(abs(shockPct) < 0.0001, 0, min(lpPosUsd - lpHodlUsd, 0))",
      },
      { key: "ilPct", formula: "pct(ilUsd, max(lpHodlUsd, 1))" },
      {
        key: "rawConc",
        formula: "safeDiv(2, max(2 - sqrtRa - safeDiv(1, sqrtRb), 0.04))",
      },
      { key: "relMult", formula: "safeDiv(rawConc, 10.3787)" },
      {
        key: "anchoredBaseApr",
        formula:
          "if(baseAprPct <= 200, baseAprPct, 200 + safeDiv(40 * (baseAprPct - 200), 40 + (baseAprPct - 200)))",
      },
      {
        key: "effAprPct",
        formula:
          "safeDiv(260 * anchoredBaseApr * relMult, max((260 - anchoredBaseApr) + anchoredBaseApr * relMult, 0.01))",
      },
      { key: "inRange", formula: "if(shockRatio > paRatio && shockRatio < pbRatio, 1, 0)" },
      {
        key: "lpFeesUsd",
        formula: "capitalUsd * (effAprPct / 100) * (horizonDays / 365) * inRange",
      },
      {
        key: "lpExpectedFlatUsd",
        formula: "capitalUsd * (effAprPct / 100) * (horizonDays / 365)",
      },
      { key: "lpTotalUsd", formula: "lpPosUsd + lpFeesUsd" },
      { key: "lpNetPnlUsd", formula: "lpTotalUsd - capitalUsd" },
      {
        key: "lpPos30Usd",
        formula:
          "if(0.70 <= paRatio, L0 * (safeDiv(1, sqrtRa) - safeDiv(1, sqrtRb)) * 0.70, L0 * (2 * sqrt(0.70) - sqrtRa - safeDiv(0.70, sqrtRb)))",
      },
      {
        key: "lpMaxLoss30Usd",
        formula:
          "lpPos30Usd + lpExpectedFlatUsd * if(0.70 > paRatio, 1, 0) - capitalUsd",
      },
      { key: "lpVsAltUsd", formula: "lpNetPnlUsd - altNetPnlUsd" },
    ],
    widgets: [
      {
        type: "alert",
        conditionFormula: "inRange == 0",
        severity: "warning",
        title: isVi
          ? "Ngoài khung giá — tạm dừng phí LP"
          : "Out of range — LP fees paused",
        message: isVi
          ? `Giá ${lpBaseSym} ra ngoài khung ${rangeBadge}: vị thế LP chuyển 100% sang một tài sản và tạm dừng tích phí (0%).`
          : `${lpBaseSym} price exited ${rangeBadge}: LP shifted 100% into one asset and fee accrual paused (0%).`,
        metricFormula: "ilPct",
        metricFormat: "pct_signed",
      },
      {
        type: "kpi-grid",
        title: isVi
          ? `So sánh Spot ${spotAltSym} vs LP ${lpBaseSym}/${lpQuoteSym}`
          : `Spot ${spotAltSym} vs ${lpBaseSym}/${lpQuoteSym} LP`,
        items: [
          {
            label: isVi ? "Lãi kỳ vọng 0% (LP)" : "Expected 0% Yield (LP)",
            formula: "lpExpectedFlatUsd",
            format: "usd_signed",
            positiveWhen: "gt0",
          },
          {
            label: isVi
              ? `Lỗ tối đa -30% (${spotAltSym})`
              : `Max Loss -30% (${spotAltSym})`,
            formula: "altMaxLoss30Usd",
            format: "usd_signed",
            positiveWhen: "gt0",
          },
          {
            label: isVi
              ? `Lỗ tối đa -30% (LP ${lpBaseSym})`
              : `Max Loss -30% (${lpBaseSym} LP)`,
            formula: "lpMaxLoss30Usd",
            format: "usd_signed",
            positiveWhen: "gt0",
          },
          {
            label: isVi
              ? `Chênh lệch LP vs ${spotAltSym}`
              : `LP vs ${spotAltSym} Delta`,
            formula: "lpVsAltUsd",
            format: "usd_signed",
            positiveWhen: "gt0",
          },
          {
            label: isVi ? "APR hiệu dụng LP" : "Effective LP APR",
            formula: "effAprPct",
            format: "pct",
            positiveWhen: "gt0",
          },
          {
            label: "Impermanent Loss (%)",
            formula: "ilPct",
            format: "pct_signed",
            positiveWhen: "gt0",
          },
        ],
      },
      {
        type: "scenario-table",
        title: isVi
          ? `So sánh Spot ${spotAltSym} vs LP ${lpBaseSym}/${lpQuoteSym}`
          : `Spot ${spotAltSym} vs ${lpBaseSym}/${lpQuoteSym} LP Shocks`,
        rowVar: "shockPct",
        rowValues: shockRows,
        rowLabel: isVi ? "Sốc giá" : "Shock",
        rowLabelFormat: "pct_signed",
        columns: [
          {
            label: `Spot ${spotAltSym}`,
            formula: "altNetPnlUsd",
            format: "usd_signed",
            highlightNegative: true,
          },
          {
            label: `LP ${lpBaseSym}/${lpQuoteSym}`,
            formula: "lpNetPnlUsd",
            format: "usd_signed",
            highlightNegative: true,
          },
          {
            label: isVi ? "Phí LP" : "LP Fees",
            formula: "lpFeesUsd",
            format: "usd",
          },
          {
            label: "IL (%)",
            formula: "ilPct",
            format: "pct_signed",
            highlightNegative: true,
          },
          {
            label: isVi ? `LP vs ${spotAltSym}` : `LP vs ${spotAltSym}`,
            formula: "lpVsAltUsd",
            format: "usd_signed",
            highlightNegative: true,
          },
        ],
      },
      {
        type: "chart",
        title: isVi
          ? `Đường cong PnL: Spot ${spotAltSym} vs LP ${lpBaseSym}/${lpQuoteSym}`
          : `PnL Curve: Spot ${spotAltSym} vs ${lpBaseSym}/${lpQuoteSym} LP`,
        chartType: "area",
        xVar: "shockPct",
        xMin: chartMin,
        xMax: chartMax,
        steps: 33,
        xLabel: isVi ? "Kịch bản giá" : "Price Shock",
        xFormat: "pct_signed",
        yFormat: "usd_signed",
        referenceXFormula: "shockPct",
        referenceXLabel: isVi ? "Kịch bản" : "Shock",
        zeroLine: true,
        series: [
          {
            key: "lpNet",
            label: `CLMM LP ${lpBaseSym}/${lpQuoteSym}`,
            formula: "lpNetPnlUsd",
            color: "emerald",
          },
          {
            key: "altNet",
            label: `Spot ${spotAltSym}`,
            formula: "altNetPnlUsd",
            color: "rose",
          },
        ],
      },
      {
        type: "breakdown",
        title: isVi
          ? `Tỷ lệ nạp LP (${lpBaseSym} + ${lpQuoteSym})`
          : `LP Deposit Split (${lpBaseSym} + ${lpQuoteSym})`,
        items: [
          {
            label: lpBaseSym,
            formula: "baseEntryUsd",
            format: "usd",
            color: "sky",
          },
          {
            label: lpQuoteSym,
            formula: "quoteEntryUsd",
            format: "usd",
            color: "amber",
          },
        ],
      },
    ],
    executionSteps: [
      {
        id: "step_swap_alt",
        protocol: "jupiter",
        action: "swap",
        title: isVi ? `Mua Spot ${spotAltSym}` : `Buy Spot ${spotAltSym}`,
        subtitle: isVi
          ? `Phương án A: Đổi USDC → ${spotAltSym} qua Jupiter`
          : `Option A: Swap USDC → ${spotAltSym} via Jupiter`,
        inputSymbol: "USDC",
        outputSymbol: spotAltSym,
        amountFormula: "capitalUsd",
        fundingSource: "wallet",
        conditionFormula: "chooseOptionLp == 0",
        ...(altPool?.baseMint ? { outputMint: altPool.baseMint } : {}),
        ...(altPool?.address ? { poolAddress: altPool.address } : {}),
      },
      {
        id: "step_prep_lp_base",
        protocol: "jupiter",
        action: "swap",
        title: isVi
          ? `Đổi ${lpQuoteSym} → ${lpBaseSym} (LP)`
          : `Swap ${lpQuoteSym} → ${lpBaseSym} (LP)`,
        subtitle: isVi
          ? `Phương án B: Đổi phần ${lpBaseSym} nạp LP qua Jupiter`
          : `Option B: Swap ${lpBaseSym} leg for LP via Jupiter`,
        inputSymbol: lpQuoteSym,
        outputSymbol: lpBaseSym,
        amountFormula: "baseEntryUsd",
        fundingSource: "lp-prep",
        feedsLpStepId: "step_open_lp",
        conditionFormula: "chooseOptionLp == 1",
        ...(lpPool?.quoteMint ? { inputMint: lpPool.quoteMint } : {}),
        ...(lpPool?.baseMint ? { outputMint: lpPool.baseMint } : {}),
        ...(lpPool?.address ? { poolAddress: lpPool.address } : {}),
      },
      {
        id: "step_open_lp",
        protocol: lpProtocol,
        action: "lp",
        title: isVi
          ? `Nạp LP ${lpBaseSym}/${lpQuoteSym}`
          : `Deposit ${lpBaseSym}/${lpQuoteSym} LP`,
        subtitle: isVi
          ? `Phương án B: Nạp cặp ${lpBaseSym}/${lpQuoteSym} trên ${lpDexName}`
          : `Option B: Add ${lpBaseSym}/${lpQuoteSym} LP on ${lpDexName}`,
        inputSymbol: lpBaseSym,
        secondaryInputSymbol: lpQuoteSym,
        outputSymbol: `${lpBaseSym}/${lpQuoteSym}`,
        amountFormula: "capitalUsd",
        rangeLowFormula: rangeFormulaLow,
        rangeHighFormula: rangeFormulaHigh,
        dependsOnStepId: "step_prep_lp_base",
        fundingSource: "wallet",
        conditionFormula: "chooseOptionLp == 1",
        ...(lpPool?.baseMint
          ? { inputMint: lpPool.baseMint, outputMint: lpPool.baseMint }
          : {}),
        ...(lpPool?.quoteMint ? { secondaryInputMint: lpPool.quoteMint } : {}),
        ...(lpPool?.address ? { poolAddress: lpPool.address } : {}),
      },
    ],
  };

  const evalPool = lpPool ?? pool;
  const audited = verifyAndAttachMathAudit(spec, evalPool, repaired);
  const semanticFidelity = verifySpecSemanticFidelity(intentCtx, audited, evalPool);
  return {
    spec: {
      ...audited,
      ...(audited.mathAudit
        ? { mathAudit: { ...audited.mathAudit, semanticFidelity } }
        : {}),
    },
    title: badge,
    edgeLabel: isVi ? `${spotAltSym} vs LP` : `${spotAltSym} vs LP`,
  };
}

function resolveFallbackIntentCtx(
  prompt: string,
  pool: SolanaPool | null,
  evidence?: GatheredEvidence,
  intentCtx?: PromptIntentContext,
): PromptIntentContext {
  const priceMap: Record<string, number> = {};
  for (const p of evidence?.pools ?? []) {
    if (p.baseSymbol && Number.isFinite(p.priceUsd) && p.priceUsd > 0) {
      priceMap[p.baseSymbol.toUpperCase()] = p.priceUsd;
    }
  }
  if (pool?.baseSymbol && Number.isFinite(pool.priceUsd) && pool.priceUsd > 0) {
    priceMap[pool.baseSymbol.toUpperCase()] = pool.priceUsd;
  }
  const base = intentCtx ?? classifyPromptIntent(prompt, { nodes: [], edges: [] });
  return Object.keys(priceMap).length > 0
    ? resolveIntentWithMarketPrices(base, priceMap)
    : base;
}

export function detectBespokeGenUiFallback(
  prompt: string,
  pool: SolanaPool | null,
  evidence?: GatheredEvidence,
  intentCtx?: PromptIntentContext,
): BespokeGenUiFallbackMatch | null {
  const lower = prompt.toLowerCase();
  const sym = pool?.baseSymbol ?? "SOL";
  const resolvedIntent = resolveFallbackIntentCtx(prompt, pool, evidence, intentCtx);
  const isVi = resolvedIntent.locale === "vi";
  const overrides = resolvedIntent.overrides;

  // -2. Multi-Pool Loss-Budget 3-Option Comparison Desk (when multiPoolScan evidence is available)
  if (isMultiPoolStrategyPrompt(prompt) && evidence?.multiPoolScan) {
    const customCrashShockPct =
      resolvedIntent.params.pointShockPct !== null && resolvedIntent.params.pointShockPct < 0
        ? resolvedIntent.params.pointShockPct
        : overrides.shockPct !== undefined && overrides.shockPct < 0
          ? overrides.shockPct
          : undefined;
    return {
      spec: buildMultiPoolLossBudgetSpec({
        scan: evidence.multiPoolScan,
        capitalUsd: resolvedIntent.params.capital.resolvedUsd ?? overrides.capitalUsd,
        maxLossUsd: resolvedIntent.params.capital.maxLossUsd ?? overrides.maxLossUsd,
        horizonDays: resolvedIntent.params.horizonDays ?? overrides.horizonDays,
        ...(customCrashShockPct !== undefined ? { crashShockPct: customCrashShockPct } : {}),
        isVi,
      }),
      title: isVi
        ? "Bàn So Sánh 3 Chiến Lược (Crypto + RWA)"
        : "3-Strategy Loss-Budget Comparison Desk",
      edgeLabel: isVi ? "3 Phương án" : "3 Options",
    };
  }

  // -1. Real Wallet Surgery & Before -> After Rebalance (when walletSurgery evidence is available)
  if (isWalletSurgeryPrompt(prompt) && evidence?.walletSurgery) {
    return {
      spec: buildWalletSurgerySpec({
        report: evidence.walletSurgery,
        pool,
        isVi,
      }),
      title: isVi
        ? `Tái cân bằng ${evidence.walletSurgery.label}`
        : `Rebalance · ${evidence.walletSurgery.label}`,
      edgeLabel: isVi ? "Tái cân bằng Ví" : "Wallet Rebalance",
    };
  }

  // 0. Connected / Watch Solana Wallet Portfolio Stress-Test & Yield Allocation
  if (
    /danh mục ví|ví solana|wallet.*portfolio|wallet.*holdings|connected wallet|stress[\s-]?test.*ví|mô phỏng.*ví/i.test(
      lower
    )
  ) {
    const totalMatch = prompt.match(/tổng giá trị\s*\$?\s*([\d,]+(?:\.\d+)?)/i);
    const parsedTotal = totalMatch
      ? Number(totalMatch[1].replace(/,/g, ""))
      : overrides.capitalUsd;
    const initialUsd =
      parsedTotal && Number.isFinite(parsedTotal) && parsedTotal >= 100
        ? parsedTotal
        : 25_000;
    return {
      spec: verifyAndAttachMathAudit(
        buildWalletPortfolioStressSpec(pool, initialUsd, isVi),
        pool,
      ),
      title: isVi ? "Stress-Test Danh mục Ví Solana" : "Solana Wallet Stress & Yield",
      edgeLabel: isVi ? "Danh mục Ví" : "Wallet Stress",
    };
  }

  // Tier 1: General Composable Multi-Protocol Chain (e.g. Jito -> Kamino -> Jupiter -> Orca)
  if (
    resolvedIntent.primaryIntent === "multi-protocol-chain" ||
    isMultiProtocolChainPrompt(prompt, resolvedIntent.params)
  ) {
    return buildComposableDeFiChainSpec({
      intentCtx: resolvedIntent,
      pool,
      isVi,
    });
  }

  // Tier 2.0: Unleveraged Multi-Branch Portfolio Allocation (BEFORE leverage/DCA regexes!)
  // Handles LP + Secondary Spot (with optional SL/TP) + Kamino Supply USDC / PAXG / Reserve
  if (
    resolvedIntent.primaryIntent === "multi-branch-allocation" ||
    isMultiBranchAllocationPrompt(prompt, resolvedIntent.params)
  ) {
    return buildUnleveragedMultiBranchFallbackSpec({
      prompt,
      pool,
      intentCtx: resolvedIntent,
      evidence,
      isVi,
    });
  }

  // Tier 2.05: Cross-Asset Spot vs CLMM LP Head-to-Head Comparison (e.g. WIF vs LP SOL/USDC ±8%)
  if (
    resolvedIntent.primaryIntent === "cross-asset-spot-vs-lp" ||
    isCrossAssetSpotVsLpPrompt(prompt, resolvedIntent.params)
  ) {
    return buildCrossAssetSpotVsLpSpec({
      prompt,
      pool,
      intentCtx: resolvedIntent,
      evidence,
      isVi,
    });
  }

  // Tier 2.1: Legitimate Borrowing / Leverage / Liquidation / Living Expenses / Cashflow / VND
  // HARD GUARD: NEVER hijack unleveraged Kamino supply or multi-branch portfolios into 2x Kamino debt!
  const hasExplicitCashflowVndCue =
    /chi\s*tiêu|sinh\s*hoạt|living\s*expense|rút.*tháng|monthly\s*withdraw|cashflow|dòng\s*tiền|\bvnd\b|triệu\s*(?:đồng|vnd)/i.test(
      lower,
    );
  if (resolvedIntent.flags.hasLeverageOrBorrow || hasExplicitCashflowVndCue) {
    const spec = buildCalibratedLeverageFallbackSpec(pool, isVi, resolvedIntent);
    return {
      spec: verifyAndAttachMathAudit(spec, pool),
      title: isVi ? `LP Đòn Bẩy & Vay ${sym}` : `${sym} Borrow + LP Cashflow Lab`,
      edgeLabel: isVi ? "Đòn bẩy & Vay" : "Leverage",
    };
  }

  // Tier 2.2: Multi-tranche DCA dip ladder / Take-Profit ladder (never hijack Quick Verdict)
  if (
    !isQuickVerdictPrompt(prompt, resolvedIntent.params) &&
    /\bdca\b|rải lệnh|chia lệnh|bắt đáy|dip\s*ladder|ladder|tranche|nhiều mức giá|take[\s-]?profit|chốt lời|\btp1\b|moonbag|bình quân giá/i.test(
      lower,
    )
  ) {
    const baseSpec = buildDcaLadderFallbackSpec(pool, isVi);
    const resolvedCapUsd =
      resolvedIntent.params.capital.resolvedUsd ?? overrides.capitalUsd;
    const spec: GenUiAppSpec =
      resolvedCapUsd && Number.isFinite(resolvedCapUsd) && resolvedCapUsd > 0
        ? {
            ...baseSpec,
            inputs: baseSpec.inputs.map((inp) =>
              inp.key === "totalBudgetUsd"
                ? {
                    ...inp,
                    max: Math.max(inp.max, Math.ceil((resolvedCapUsd * 2) / 200) * 200),
                    defaultValue: clamp(
                      Math.round(resolvedCapUsd),
                      inp.min,
                      Math.max(inp.max, Math.ceil((resolvedCapUsd * 2) / 200) * 200),
                    ),
                  }
                : inp,
            ),
          }
        : baseSpec;
    return {
      spec: verifyAndAttachMathAudit(spec, pool),
      title: `${sym} DCA & Exit Ladder`,
      edgeLabel: "DCA Ladder",
    };
  }

  // Tier 2.4: Unleveraged Concentrated CLMM LP vs HODL / Impermanent Loss / 90d Backtest Simulation
  if (
    isUnleveragedLpVsHodlPrompt(prompt, resolvedIntent.params) ||
    isHistoricalBacktestPrompt(prompt, resolvedIntent.params)
  ) {
    const rangePct =
      overrides.rangeMaxPct ??
      (overrides.rangeMinPct !== undefined ? Math.abs(overrides.rangeMinPct) : undefined) ??
      15;
    const spec = buildClmmLpVsHodlSpec({
      pool,
      capitalUsd: resolvedIntent.params.capital.resolvedUsd ?? overrides.capitalUsd,
      rangePct,
      rangeMinPct: overrides.rangeMinPct,
      rangeMaxPct: overrides.rangeMaxPct,
      horizonDays: overrides.horizonDays,
      isVi,
      candles90d: evidence?.ohlcvCandles,
      ohlcvSource: evidence?.ohlcvSource,
    });
    return {
      spec,
      title: isHistoricalBacktestPrompt(prompt, resolvedIntent.params)
        ? isVi
          ? `Backtest 90 ngày · LP ${sym}/${pool?.quoteSymbol ?? "USDC"} vs HODL`
          : `90d Backtest · ${sym}/${pool?.quoteSymbol ?? "USDC"} LP vs HODL`
        : isVi
          ? `LP ${sym}/${pool?.quoteSymbol ?? "USDC"} vs Spot — IL Lab`
          : `${sym}/${pool?.quoteSymbol ?? "USDC"} CLMM LP vs Spot Lab`,
      edgeLabel: isHistoricalBacktestPrompt(prompt, resolvedIntent.params)
        ? isVi
          ? "Backtest 90 ngày"
          : "90d Backtest"
        : "CLMM LP",
    };
  }

  // Tier 2.5: Short Pre-Trade Verdict / Entry-Safety Prompt ("Vào $2k con này an toàn không?", "Is $2k safe?")
  if (isQuickVerdictPrompt(prompt, resolvedIntent.params)) {
    const slTp = extractQuickVerdictSlTp(prompt, overrides);
    const spec = buildQuickVerdictGenUiSpec({
      pool,
      evidence,
      capitalUsd: resolvedIntent.params.capital.resolvedUsd ?? overrides.capitalUsd,
      ...(slTp.stopLossPct !== undefined ? { stopLossPct: slTp.stopLossPct } : {}),
      ...(slTp.takeProfitPct !== undefined ? { takeProfitPct: slTp.takeProfitPct } : {}),
      isVi,
    });
    return {
      spec,
      title: isVi ? `Đánh giá ${sym}` : `${sym} Check`,
      edgeLabel: isVi ? "Đánh giá" : "Check",
    };
  }

  return null;
}

export function resolveNodeGenUiApp(
  spec: DeclarativeNodeSpec,
  prompt: string,
  pool: SolanaPool | null,
  repaired = false,
  evidence?: GatheredEvidence,
  intentCtx?: PromptIntentContext,
): GenUiAppSpec | undefined {
  if (spec.kind !== "genui-app") return undefined;
  const resolvedIntent = resolveFallbackIntentCtx(prompt, pool, evidence, intentCtx);
  const isVi = resolvedIntent.locale === "vi";
  const backtestExplicitlyRequested =
    Boolean(resolvedIntent.flags.hasHistoricalBacktest) ||
    isHistoricalBacktestPrompt(prompt, resolvedIntent.params);
  const normalized = parseAndNormalizeGenUiAppSpec(spec.genUiApp);
  if (normalized) {
    // Honor custom crash depth (e.g. -45%) on multi-pool loss-budget specs when a caller passed default -30%
    if (
      isMultiPoolStrategyPrompt(prompt) &&
      evidence?.multiPoolScan &&
      normalized.widgets.some((w) => w.type === "strategy-cards")
    ) {
      const requestedCrashShock =
        resolvedIntent.params.pointShockPct !== null && resolvedIntent.params.pointShockPct < 0
          ? resolvedIntent.params.pointShockPct
          : resolvedIntent.overrides.shockPct !== undefined && resolvedIntent.overrides.shockPct < 0
            ? resolvedIntent.overrides.shockPct
            : null;
      const specShockFormula = (normalized.computed ?? [])
        .find((c) => c.key === "shockPct")
        ?.formula?.trim();
      if (
        requestedCrashShock !== null &&
        Math.round(Math.abs(requestedCrashShock)) !== 30 &&
        specShockFormula === "-30"
      ) {
        return buildMultiPoolLossBudgetSpec({
          scan: evidence.multiPoolScan,
          capitalUsd:
            resolvedIntent.params.capital.resolvedUsd ?? resolvedIntent.overrides.capitalUsd,
          maxLossUsd:
            resolvedIntent.params.capital.maxLossUsd ?? resolvedIntent.overrides.maxLossUsd,
          horizonDays:
            resolvedIntent.params.horizonDays ?? resolvedIntent.overrides.horizonDays,
          crashShockPct: requestedCrashShock,
          isVi,
        });
      }
    }

    // Hard truth guard: for Quick Verdict prompts, NEVER ship an LLM spec whose alert contradicts
    // the exact 6-check deterministic preTradeVerdict (level, count, or legacy /100 score)!
    if (
      isQuickVerdictPrompt(prompt, resolvedIntent.params) &&
      evidence &&
      (evidence.risk || evidence.jupiter)
    ) {
      const verdictOverrides = intentCtx?.overrides ?? extractParamOverrides(prompt);
      const slTp = extractQuickVerdictSlTp(prompt, verdictOverrides);
      const truthVerdict = buildVerdictChecklistFromEvidence(
        evidence,
        pool,
        verdictOverrides.capitalUsd,
        slTp.stopLossPct ?? 20,
      );
      const expectedSeverity: "danger" | "warning" | "ok" =
        truthVerdict.level === "danger"
          ? "danger"
          : truthVerdict.level === "caution"
            ? "warning"
            : "ok";
      const canonicalHeadline = formatConciseVerdictTitle(truthVerdict, isVi);
      const alertWidgets = normalized.widgets.filter((w) => w.type === "alert");
      const hasLegacyOutOf100 = alertWidgets.some(
        (w) =>
          w.type === "alert" &&
          (/\b\d{1,3}\s*\/\s*100\b/.test(w.title) || /\b\d{1,3}\s*\/\s*100\b/.test(w.message)),
      );
      const hasConflictingAlerts =
        alertWidgets.length !== 1 ||
        !alertWidgets.some((w) => w.type === "alert" && w.severity === expectedSeverity);
      const hasGauge = normalized.widgets.some((w) => w.type === "gauge");
      const realSlip = truthVerdict.effectiveSlippagePct;
      const specFormulaStr = JSON.stringify(normalized.computed ?? []) + JSON.stringify(normalized.widgets);
      const missesSevereSlippage =
        realSlip >= 10 && !specFormulaStr.includes(String(Math.floor(realSlip)));
      const hasLiveJup =
        evidence.jupiter?.quote.source === "jupiter-live" ||
        Boolean(
          pool?.baseMint &&
            evidence.jupiterByMint?.[pool.baseMint]?.quote.source === "jupiter-live",
        );
      const evalVerdictSpec = evaluateGenUiApp(
        normalized,
        undefined,
        buildGenUiMarketContext(pool),
      );
      const entryUsdEval =
        evalVerdictSpec.scope.entryUsd ??
        evalVerdictSpec.scope.capitalUsd ??
        verdictOverrides.capitalUsd ??
        0;
      const specSlipUsd =
        evalVerdictSpec.computed.slippageCostUsd ??
        evalVerdictSpec.computed.slippageUsd ??
        null;
      const impliedSpecSlipPct =
        entryUsdEval > 0 && specSlipUsd !== null && Number.isFinite(specSlipUsd)
          ? (Math.abs(specSlipUsd) / entryUsdEval) * 100
          : null;
      const contradictsLiveJupiterSlippage =
        hasLiveJup &&
        impliedSpecSlipPct !== null &&
        Math.abs(impliedSpecSlipPct - realSlip) > 0.5;

      if (
        hasConflictingAlerts ||
        hasGauge ||
        missesSevereSlippage ||
        hasLegacyOutOf100 ||
        contradictsLiveJupiterSlippage
      ) {
        return buildQuickVerdictGenUiSpec({
          pool,
          evidence,
          capitalUsd: verdictOverrides.capitalUsd,
          ...(slTp.stopLossPct !== undefined ? { stopLossPct: slTp.stopLossPct } : {}),
          ...(slTp.takeProfitPct !== undefined ? { takeProfitPct: slTp.takeProfitPct } : {}),
          isVi,
        });
      }

      // Sync the single alert widget's title verbatim to the exact 6-check checklist count
      // and localize any stray English "price impact" / "Stop:" in VI mode.
      normalized.widgets = normalized.widgets.map((w) => {
        if (w.type === "alert") {
          return {
            ...w,
            metricFormula: undefined,
            severity: expectedSeverity,
            title: canonicalHeadline,
            message: isVi
              ? w.message
                  .replace(/\bprice impact\b/gi, "trượt giá")
                  .replace(/\bStop:\s*/gi, "Cắt lỗ: ")
              : w.message,
          };
        }
        if (w.type === "chart" && (w.referenceXLabel || w.secondaryReferenceXLabel)) {
          const baseRef = w.referenceXLabel
            ? (isVi
                ? w.referenceXLabel.replace(/^Stop:?$/i, "Cắt lỗ")
                : w.referenceXLabel
              ).replace(/:+\s*$/, "")
            : undefined;
          const secondaryRef = w.secondaryReferenceXLabel
            ? (isVi
                ? w.secondaryReferenceXLabel.replace(/^Target:?$/i, "Chốt lời")
                : w.secondaryReferenceXLabel
              ).replace(/:+\s*$/, "")
            : undefined;
          return {
            ...w,
            ...(baseRef !== undefined ? { referenceXLabel: baseRef } : {}),
            ...(secondaryRef !== undefined ? { secondaryReferenceXLabel: secondaryRef } : {}),
          };
        }
        return w;
      });
    }

    if (isUnleveragedLpVsHodlPrompt(prompt, resolvedIntent.params)) {
      const overrides = resolvedIntent.overrides;
      const wantsAsymmetricRange =
        overrides.rangeMinPct !== undefined &&
        overrides.rangeMaxPct !== undefined &&
        Math.abs(Math.abs(overrides.rangeMinPct) - Math.abs(overrides.rangeMaxPct)) >= 1;
      const hasAsymmetricSliders =
        normalized.inputs.some((inp) => /lower|min.*range|down/i.test(inp.key)) &&
        normalized.inputs.some((inp) => /upper|max.*range|up/i.test(inp.key));
      const hasLeverageInputs = normalized.inputs.some((inp) =>
        /leverage|borrow|ltv/i.test(inp.key),
      );
      const hasIlVar = (normalized.computed ?? []).some((c) =>
        /^(?:il|impermanent[_-]?loss)/i.test(c.key),
      );
      const hasHodlVar = (normalized.computed ?? []).some((c) => /hodl/i.test(c.key));
      const lpAudited = verifyAndAttachMathAudit(
        normalized,
        pool,
        repaired || Boolean(normalized.mathAudit?.repaired),
      );
      const lpEval = evaluateGenUiApp(
        lpAudited,
        undefined,
        buildGenUiMarketContext(pool),
      );
      const hasAbsurdApr = Object.entries(lpEval.computed).some(
        ([k, v]) =>
          /(?:eff.*apr|effective.*apr|eff.*apy)/i.test(k) &&
          Number.isFinite(v) &&
          v > 265,
      );

      if (
        hasLeverageInputs ||
        !hasIlVar ||
        !hasHodlVar ||
        (wantsAsymmetricRange && !hasAsymmetricSliders) ||
        !lpAudited.mathAudit?.verified ||
        hasAbsurdApr
      ) {
        const rangePct =
          overrides.rangeMaxPct ??
          (overrides.rangeMinPct !== undefined ? Math.abs(overrides.rangeMinPct) : undefined) ??
          15;
        return buildClmmLpVsHodlSpec({
          pool,
          capitalUsd: overrides.capitalUsd,
          rangePct,
          rangeMinPct: overrides.rangeMinPct,
          rangeMaxPct: overrides.rangeMaxPct,
          horizonDays: overrides.horizonDays,
          isVi,
          repaired: true,
          candles90d: evidence?.ohlcvCandles,
          ohlcvSource: evidence?.ohlcvSource,
        });
      }
      return attachHistoricalBacktestIfAvailable(
        lpAudited,
        evidence,
        pool,
        isVi,
        { explicitlyRequested: backtestExplicitlyRequested },
      );
    }

    const rawAudited = verifyAndAttachMathAudit(
      normalized,
      pool,
      repaired || Boolean(normalized.mathAudit?.repaired),
    );
    const liveSemantic = verifySpecSemanticFidelity(resolvedIntent, rawAudited, pool);
    const audited: GenUiAppSpec = rawAudited.mathAudit
      ? {
          ...rawAudited,
          mathAudit: {
            ...rawAudited.mathAudit,
            semanticFidelity: liveSemantic,
          },
        }
      : rawAudited;
    // Hard semantic guard: NEVER ship an LLM spec with severe semantic mismatch (unrequested leverage
    // inversion or dropped target asset like WIF/JUP) when a clean deterministic builder exists!
    // Skip for in-place follow-up edits ("Thêm thanh trượt...") whose short prompt doesn't repeat
    // the original node's leverage/assets.
    const isInPlaceModification =
      resolvedIntent.primaryIntent === "genui-modification" ||
      isGenUiModificationPrompt(prompt);
    const hasSevereSemanticMismatch =
      !isInPlaceModification &&
      liveSemantic.status === "mismatch" &&
      (liveSemantic.issues.some((iss) =>
        /unrequested leverage|missing requested target asset|allocation|reserve buffer/i.test(
          iss,
        ),
      ) ||
        !audited.mathAudit?.verified);
    if (!hasSevereSemanticMismatch && audited.mathAudit?.verified) {
      return attachHistoricalBacktestIfAvailable(
        audited,
        evidence,
        pool,
        isVi,
        { explicitlyRequested: backtestExplicitlyRequested },
      );
    }
    // Never discard a syntactically valid, semantically aligned LLM spec for an unrelated fallback
    const evalCheck = evaluateGenUiApp(
      audited,
      undefined,
      buildGenUiMarketContext(pool),
    );
    const hasSevereExecBug = (audited.mathAudit?.issues ?? []).some((iss) =>
      /2-asset CLMM LP violation|capital conservation|identical token/i.test(iss),
    );
    if (
      !hasSevereSemanticMismatch &&
      evalCheck.formulaErrors.length === 0 &&
      (audited.executionSteps?.length ?? 0) > 0 &&
      !hasSevereExecBug
    ) {
      return attachHistoricalBacktestIfAvailable(
        audited,
        evidence,
        pool,
        isVi,
        { explicitlyRequested: backtestExplicitlyRequested },
      );
    }
  }
  const fallback = detectBespokeGenUiFallback(prompt, pool, evidence, resolvedIntent);
  if (fallback) {
    return attachHistoricalBacktestIfAvailable(
      fallback.spec,
      evidence,
      pool,
      isVi,
      { explicitlyRequested: backtestExplicitlyRequested },
    );
  }
  if (
    isUnleveragedLpVsHodlPrompt(prompt, resolvedIntent.params) ||
    isHistoricalBacktestPrompt(prompt, resolvedIntent.params)
  ) {
    const overrides = resolvedIntent.overrides;
    const rangePct =
      overrides.rangeMaxPct ??
      (overrides.rangeMinPct !== undefined ? Math.abs(overrides.rangeMinPct) : undefined) ??
      15;
    return buildClmmLpVsHodlSpec({
      pool,
      capitalUsd: resolvedIntent.params.capital.resolvedUsd ?? overrides.capitalUsd,
      rangePct,
      rangeMinPct: overrides.rangeMinPct,
      rangeMaxPct: overrides.rangeMaxPct,
      horizonDays: overrides.horizonDays,
      isVi,
      candles90d: evidence?.ohlcvCandles,
      ohlcvSource: evidence?.ohlcvSource,
    });
  }
  // HARD ARCHITECTURAL GUARD: NEVER fall back to 2x leveraged Kamino debt unless the prompt
  // actually has leverage/borrow intent!
  if (resolvedIntent.flags.hasLeverageOrBorrow) {
    return verifyAndAttachMathAudit(
      buildCalibratedLeverageFallbackSpec(pool, isVi, resolvedIntent),
      pool,
      repaired,
    );
  }
  if (
    resolvedIntent.params.allocationLegs.length >= 2 ||
    isMultiBranchAllocationPrompt(prompt, resolvedIntent.params)
  ) {
    return buildUnleveragedMultiBranchFallbackSpec({
      prompt,
      pool,
      intentCtx: resolvedIntent,
      evidence,
      isVi,
      repaired,
    }).spec;
  }
  if (isCrossAssetSpotVsLpPrompt(prompt, resolvedIntent.params)) {
    return buildCrossAssetSpotVsLpSpec({
      prompt,
      pool,
      intentCtx: resolvedIntent,
      evidence,
      isVi,
      repaired,
    }).spec;
  }
  if (resolvedIntent.flags.hasClmmLp) {
    const overrides = resolvedIntent.overrides;
    const rangePct =
      overrides.rangeMaxPct ??
      (overrides.rangeMinPct !== undefined ? Math.abs(overrides.rangeMinPct) : undefined) ??
      15;
    return buildClmmLpVsHodlSpec({
      pool,
      capitalUsd: resolvedIntent.params.capital.resolvedUsd ?? overrides.capitalUsd,
      rangePct,
      rangeMinPct: overrides.rangeMinPct,
      rangeMaxPct: overrides.rangeMaxPct,
      horizonDays: overrides.horizonDays,
      isVi,
      repaired,
    });
  }
  return buildQuickVerdictGenUiSpec({
    pool,
    evidence,
    capitalUsd:
      resolvedIntent.params.capital.resolvedUsd ?? resolvedIntent.overrides.capitalUsd,
    ...(resolvedIntent.params.stopLossPct !== null
      ? { stopLossPct: resolvedIntent.params.stopLossPct }
      : {}),
    ...(resolvedIntent.params.takeProfitPct !== null
      ? { takeProfitPct: resolvedIntent.params.takeProfitPct }
      : {}),
    isVi,
  });
}

export function validatePlanGenUiApps(
  plan: LlmActionPlan,
  evidence: GatheredEvidence,
  fallbackPool: SolanaPool | null,
  repaired = false,
): { errors: string[]; hasGenUiNodes: boolean; audits: GenUiMathAudit[] } {
  const errors: string[] = [];
  const audits: GenUiMathAudit[] = [];
  let hasGenUiNodes = false;
  const pool = evidence.primaryPool ?? fallbackPool ?? null;

  for (let i = 0; i < plan.newNodes.length; i += 1) {
    const spec = plan.newNodes[i];
    if (spec.kind !== "genui-app") continue;
    hasGenUiNodes = true;
    const normalized = parseAndNormalizeGenUiAppSpec(spec.genUiApp);
    if (!normalized) {
      errors.push(
        `newNodes[${i}].genUiApp is missing or malformed (must be an object with version:"1.0", badge, subtitle, inputs[], optional computed[], and >=1 valid widget in widgets[])`
      );
      continue;
    }
    const expectedSlippagePct =
      evidence.jupiter?.quote !== undefined
        ? Number.isFinite(evidence.jupiter.quote.jupiterPriceImpactPct)
          ? evidence.jupiter.quote.jupiterPriceImpactPct
          : evidence.jupiter.quote.priceImpactPct
        : null;
    const audit = verifyGenUiSpecMath(normalized, pool, repaired, {
      expectedSlippagePct,
    });
    audits.push(audit);
    for (const issue of audit.issues.slice(0, 10)) {
      errors.push(`newNodes[${i}] (${normalized.badge}): ${issue}`);
    }
  }

  return { errors, hasGenUiNodes, audits };
}
