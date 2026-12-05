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
} from "@/lib/genui-engine";
import {
  verifyAndAttachMathAudit,
  verifyGenUiSpecMath,
} from "@/lib/harness/math-verifier";
import {
  evaluatePreTradeVerdict,
  type PreTradeVerdictSummary,
} from "@/lib/solana-onchain";
import type { SolanaPool } from "@/lib/types";
import { createDefaultCustomCalcConfig } from "@/whiteboard/layout";
import type { CustomCalcConfig, WhiteboardGraphState } from "@/whiteboard/types";
import {
  clamp,
  extractParamOverrides,
  isQuickVerdictPrompt,
  isUnleveragedLpVsHodlPrompt,
  isVietnamesePrompt,
} from "./intent";
import type {
  BespokeGenUiFallbackMatch,
  DeclarativeNodeSpec,
  GatheredEvidence,
  LlmActionPlan,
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
        ? `Thêm thanh trượt trừ phí trượt giá 1.2% và cột so sánh với giữ nguyên USDC vào Micro-App`
        : `Add a 1.2% slippage slider and a Hold-USDC comparison column to the Micro-App`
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
    badge: isVi ? "Stress-Test Danh mục Ví" : "Wallet Portfolio Stress",
    subtitle: isVi
      ? `Mô phỏng cú sập ${sym} trên ví Solana thực, phí CLMM LP & khiên phòng vệ USDC/PAXG`
      : `Live Solana wallet ${sym} drawdown stress-test, LP fee carry & USDC/PAXG hedge allocator`,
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
        step: 5,
        defaultValue: 35,
        unit: "%",
      },
      {
        key: "hedgeAllocPct",
        label: isVi ? "Khiên USDC + PAXG (%)" : "USDC + PAXG Shield",
        kind: "slider",
        min: 0,
        max: 70,
        step: 5,
        defaultValue: 25,
        unit: "%",
      },
      {
        key: "solShockPct",
        label: isVi ? "Kịch bản biến động SOL" : "SOL Shock Scenario",
        kind: "slider",
        min: -50,
        max: 80,
        step: 5,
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
      { key: "spotWeightPct", formula: "max(100 - lpAllocPct - hedgeAllocPct, 0)" },
      { key: "unhedgedValueUsd", formula: "portfolioUsd * shockRatio" },
      {
        key: "lpFeesUsd",
        formula:
          "portfolioUsd * (lpAllocPct / 100) * (safeDiv(160 * max(baseApr, 12), 160 + max(baseApr, 12)) / 100) * (horizonDays / 365) * if(abs(solShockPct) > 35, 0.45, 1)",
      },
      {
        key: "lpValueUsd",
        formula: "portfolioUsd * (lpAllocPct / 100) * sqrt(shockRatio) + lpFeesUsd",
      },
      {
        key: "hedgeValueUsd",
        formula:
          "portfolioUsd * (hedgeAllocPct / 100) * (1 + if(solShockPct < 0, abs(solShockPct) * 0.0005, 0.005))",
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
          { label: isVi ? "Lãi/Lỗ ròng (VND)" : "Net PnL (VND)", formula: "netPnlVnd", format: "vnd", positiveWhen: "gt0" },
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
        caption: isVi
          ? "Drawdown càng thấp chứng tỏ khiên phòng vệ càng hiệu quả khi SOL giảm mạnh"
          : "Lower drawdown indicates stronger defensive shield during SOL selloffs",
      },
      {
        type: "chart",
        title: isVi ? "Danh mục có LP + Phòng vệ vs Giữ Spot" : "Hedged + LP Portfolio vs Unhedged Spot",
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
        title: isVi ? "Ma trận sốc giá SOL (USD & VND)" : "SOL Shock Matrix (USD & VND)",
        rowVar: "solShockPct",
        rowValues: [-50, -30, -15, 0, 30, 80],
        rowLabel: isVi ? "Biến động SOL" : "SOL Shock",
        rowLabelFormat: "pct_signed",
        columns: [
          { label: isVi ? "Giá SOL" : "SOL Price", formula: "simPrice", format: "price" },
          { label: isVi ? "Lãi/Lỗ có phòng vệ" : "Hedged PnL", formula: "netPnlUsd", format: "usd_signed", highlightNegative: true },
          { label: isVi ? "Lãi/Lỗ (VND)" : "PnL (VND)", formula: "netPnlVnd", format: "vnd", highlightNegative: true },
          { label: isVi ? "Tiết kiệm vs Spot" : "Saved vs Spot", formula: "drawdownSavedUsd", format: "usd_signed" },
        ],
      },
      {
        type: "breakdown",
        title: isVi ? "Phân bổ danh mục dự phóng" : "Projected Wallet Allocation",
        items: [
          { label: isVi ? "Phần giữ Spot" : "Spot Exposure", formula: "spotValueUsd", format: "usd", color: "sky" },
          { label: isVi ? "CLMM LP + Phí" : "CLMM LP + Fees", formula: "lpValueUsd", format: "usd", color: "emerald" },
          { label: isVi ? "Khiên USDC + PAXG" : "USDC + PAXG Shield", formula: "hedgeValueUsd", format: "usd", color: "amber" },
        ],
      },
    ],
    notes: isVi
      ? "Mô phỏng phân bổ vốn ví thực giữa Spot, phí CLMM LP hiệu chỉnh theo biến động và quỹ phòng thủ USDC/PAXG."
      : "Simulates real wallet USD equity split across Spot, concentrated LP carry, and low-beta USDC/PAXG defensive reserve.",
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
  } = options;
  const sym = pool?.baseSymbol ?? "SOL";
  const quoteSym = pool?.quoteSymbol ?? "USDC";

  const rawCap =
    capitalUsd !== undefined && Number.isFinite(capitalUsd) && capitalUsd >= 500
      ? Math.round(capitalUsd)
      : 5_000;
  const maxCap = Math.max(50_000, Math.ceil((rawCap * 4) / 500) * 500);
  const capDefault = Math.round(clamp(rawCap, 500, maxCap) / 500) * 500;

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
      ? Math.round(clamp(Math.abs(rangePct), 5, 80) / 5) * 5
      : 15;
  const rangeDefault = clamp(rawRange, 5, 80);

  const daysDefault =
    horizonDays !== undefined && Number.isFinite(horizonDays)
      ? Math.round(clamp(horizonDays, 7, 180))
      : 30;

  const liveBaseAprRaw =
    pool && Number.isFinite(pool.estimatedBaseApr) && pool.estimatedBaseApr > 0
      ? pool.estimatedBaseApr
      : 45;
  const baseAprDefault = Math.max(
    10,
    Math.round(clamp(liveBaseAprRaw, 10, 450) / 5) * 5,
  );
  // Always provide >= 1.5x headroom above live pool APR so the slider never boots pinned at 100%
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
          step: 5,
          defaultValue: rangeDefault,
          unit: "%",
        },
      ];

  const spec: GenUiAppSpec = {
    version: "1.0",
    badge: isVi ? `CLMM LP vs Spot · ${sym}/${quoteSym}` : `CLMM LP vs Spot · ${sym}/${quoteSym}`,
    subtitle: isVi
      ? `Mô phỏng thanh khoản tập trung ${sym}/${quoteSym}: Impermanent Loss V3 chính xác, phí LP mượt theo biên độ & so sánh Spot/HODL`
      : `Concentrated ${sym}/${quoteSym} liquidity model: exact Uniswap V3/Orca IL, smooth monotonic fee curve & Spot/HODL comparison`,
    inputs: [
      {
        key: "capitalUsd",
        label: isVi ? "Vốn LP ($)" : "LP Capital ($)",
        kind: "slider",
        min: 500,
        max: maxCap,
        step: 500,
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
        step: 5,
        defaultValue: baseAprDefault,
        unit: "%",
      },
      {
        key: "shockPct",
        label: isVi ? "Biến động giá (%)" : "Price Shock (%)",
        kind: "slider",
        min: -50,
        max: 100,
        step: 5,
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
      { key: "rawEffApr", formula: "baseAprPct * relMult" },
      { key: "effAprPct", formula: "safeDiv(260 * rawEffApr, 260 + rawEffApr)" },
      { key: "inRange", formula: "if(simPrice > pa && simPrice < pb, 1, 0)" },
      {
        key: "lpFeesUsd",
        formula: "capitalUsd * (effAprPct / 100) * (horizonDays / 365) * if(inRange == 1, 1, 0.35)",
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
        title: isVi
          ? "Ngoài vùng thanh khoản — Ngừng tích phí LP"
          : "Out of Range — LP Fees Paused",
        message: isVi
          ? "Giá mô phỏng đã vượt khỏi biên độ tập trung: vị thế chuyển thành 100% một loại tài sản và phí tích lũy giảm mạnh."
          : "Simulated price breached your concentrated range: inventory converted 100% to one asset and fee accrual dropped sharply.",
        metricFormula: "ilPct",
        metricFormat: "pct_signed",
      },
      {
        type: "kpi-grid",
        title: isVi ? "Tóm tắt vị thế LP" : "LP Position Summary",
        items: [
          {
            label: isVi ? "Phí LP dự kiến" : "Est. LP Fees",
            formula: "lpFeesUsd",
            format: "usd",
            positiveWhen: "gt0",
          },
          {
            label: isVi ? "Lãi/Lỗ ròng LP" : "LP Net PnL",
            formula: "lpNetPnlUsd",
            format: "usd_signed",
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
            label: isVi ? "LP so với HODL" : "LP vs HODL",
            formula: "lpVsHodlUsd",
            format: "usd_signed",
            positiveWhen: "gt0",
          },
          {
            label: isVi ? "LP so với Mua Spot" : "LP vs 100% Spot",
            formula: "lpTotalUsd - spot100Usd",
            format: "usd_signed",
            positiveWhen: "gt0",
          },
        ],
      },
      {
        type: "scenario-table",
        title: isVi
          ? `Ma trận sốc giá ${sym} (-30% → +40%)`
          : `${sym} Price Shock Matrix (-30% → +40%)`,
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
            label: "IL ($)",
            formula: "ilUsd",
            format: "usd_signed",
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
            label: isVi ? "vs Spot" : "vs Spot",
            formula: "lpTotalUsd - spot100Usd",
            format: "usd_signed",
            highlightNegative: true,
          },
        ],
      },
      {
        type: "chart",
        title: isVi ? `Lãi/Lỗ ròng: LP + Phí vs Mua Spot ${sym}` : `Net PnL: LP + Fees vs Spot ${sym}`,
        chartType: "area",
        xVar: "shockPct",
        xMin: -40,
        xMax: 50,
        steps: 37,
        xLabel: isVi ? "Biến động giá" : "Price Shock",
        xFormat: "pct_signed",
        yFormat: "usd_signed",
        referenceXFormula: "shockPct",
        referenceXLabel: isVi ? "Mức sốc" : "Shock",
        zeroLine: true,
        series: [
          {
            key: "lpNet",
            label: isVi ? "LP + Phí (ròng)" : "LP + Fees (Net)",
            formula: "lpNetPnlUsd",
            color: "emerald",
          },
          {
            key: "spotNet",
            label: isVi ? `Mua Spot ${sym}` : `Buy Spot ${sym}`,
            formula: "spotNetPnlUsd",
            color: "sky",
          },
          {
            key: "hodlNet",
            label: "HODL (tỷ lệ đầu)",
            formula: "hodlNetPnlUsd",
            color: "amber",
          },
        ],
      },
      {
        type: "breakdown",
        title: isVi
          ? `Cơ cấu giá trị LP (${sym} + ${quoteSym} + Phí)`
          : `LP Value Composition (${sym} + ${quoteSym} + Fees)`,
        items: [
          {
            label: isVi ? `Tài sản ${sym} trong LP` : `${sym} LP Inventory`,
            formula: "lpBaseValUsd",
            format: "usd",
            color: "sky",
          },
          {
            label: isVi ? `Tài sản ${quoteSym} trong LP` : `${quoteSym} LP Inventory`,
            formula: "lpQuoteValUsd",
            format: "usd",
            color: "amber",
          },
          {
            label: isVi ? "Phí LP dự kiến" : "Est. LP Fees",
            formula: "lpFeesUsd",
            format: "usd",
            color: "emerald",
          },
        ],
      },
    ],
    notes: isVi
      ? "Công thức Uniswap V3 / Orca Whirlpool hai phía không đòn bẩy; APR hiệu dụng chuẩn hóa theo khung ±20% và bão hòa mượt đơn điệu (<260%) để mọi mức mở rộng khung giá đều giảm APR và IL đúng kinh tế học CLMM."
      : "Unleveraged closed-form two-sided Uniswap V3 / Orca Whirlpool model; effective APR normalized to ±20% benchmark with smooth monotonic hyperbolic saturation (<260%) so widening bounds always lowers both APR and IL.",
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
  const resolvedPool = evidence?.primaryPool ?? pool ?? null;
  const risk = evidence?.risk ?? null;
  const jup = evidence?.jupiter?.quote ?? null;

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

  const jupiterImpactPct =
    jup !== null
      ? Number.isFinite(jup.jupiterPriceImpactPct)
        ? jup.jupiterPriceImpactPct
        : jup.priceImpactPct
      : null;

  return evaluatePreTradeVerdict({
    baseMint: risk?.mint ?? resolvedPool?.baseMint ?? null,
    baseSymbol: resolvedPool?.baseSymbol ?? risk?.symbol ?? null,
    mintAuthorityActive,
    freezeAuthorityActive,
    isToken2022: risk?.onChain.tokenProgram === "token-2022",
    hasPermanentDelegate: Boolean(risk?.onChain.permanentDelegate),
    transferFeeBps: risk?.onChain.transferFeeBps ?? 0,
    top10Pct: risk?.effectiveTop10Pct ?? null,
    tvlUsd: resolvedPool?.reserveUsd ?? null,
    jupiterImpactPct,
    tradeAmountUsd: tradeAmountUsd ?? jup?.amountUsd ?? 2_000,
    stopLossPct,
  });
}

export interface BuildQuickVerdictGenUiOptions {
  pool: SolanaPool | null;
  evidence?: GatheredEvidence;
  capitalUsd?: number;
  isVi?: boolean;
}

export function buildQuickVerdictGenUiSpec(
  options: BuildQuickVerdictGenUiOptions,
): GenUiAppSpec {
  const { pool, evidence, capitalUsd, isVi = true } = options;
  const resolvedPool = evidence?.primaryPool ?? pool ?? null;
  const sym = resolvedPool?.baseSymbol ?? evidence?.risk?.symbol ?? "SOL";

  const rawEntry =
    capitalUsd !== undefined && Number.isFinite(capitalUsd) && capitalUsd >= 100
      ? Math.round(capitalUsd)
      : 2_000;
  const maxEntry = Math.max(25_000, Math.ceil((rawEntry * 4) / 1_000) * 1_000);
  const entryDefault = clamp(rawEntry, 100, maxEntry);
  const entryStep = entryDefault % 100 === 0 ? 100 : entryDefault % 50 === 0 ? 50 : 10;

  const verdict = buildVerdictChecklistFromEvidence(evidence, resolvedPool, entryDefault, 20);
  const tvlUsd = resolvedPool?.reserveUsd ?? 0;

  // ALWAYS honor real Jupiter slippage when present (e.g. 99.99% rug slippage -> $1,999.80 on $2k!)
  const hasLiveJupiterImpact =
    evidence?.jupiter?.quote !== undefined &&
    Number.isFinite(
      evidence.jupiter.quote.jupiterPriceImpactPct ?? evidence.jupiter.quote.priceImpactPct,
    );
  const poolFeePct = (resolvedPool?.feeTierBps ?? 25) / 100;
  const rawSlippagePct = hasLiveJupiterImpact
    ? verdict.effectiveSlippagePct
    : Math.max(0.05, poolFeePct);
  const effectiveSlippagePct = Number(clamp(rawSlippagePct, 0, 99.99).toFixed(4));

  const severity: "danger" | "warning" | "ok" =
    verdict.level === "danger"
      ? "danger"
      : verdict.level === "caution"
        ? "warning"
        : "ok";

  const verdictTitle =
    verdict.level === "danger"
      ? isVi
        ? `🔴 NGUY HIỂM · ${verdict.score}/100`
        : `🔴 HIGH RISK · ${verdict.score}/100`
      : verdict.level === "caution"
        ? isVi
          ? `🟡 CẨN TRỌNG · ${verdict.score}/100`
          : `🟡 CAUTION · ${verdict.score}/100`
        : isVi
          ? `🟢 AN TOÀN · ${verdict.score}/100`
          : `🟢 SAFE · ${verdict.score}/100`;

  const topFails = verdict.checks
    .filter((c) => c.status === "fail" || c.status === "warn")
    .slice(0, 2)
    .map((c) => (isVi ? c.detailVi : c.detailEn));

  const summaryBits = [
    isVi
      ? `Đạt ${verdict.passedCount}/${verdict.totalCount} tiêu chí`
      : `Passed ${verdict.passedCount}/${verdict.totalCount} checks`,
    tvlUsd > 0 ? `TVL ${formatUsdCompact(tvlUsd)}` : null,
    isVi
      ? `Trượt giá ${effectiveSlippagePct.toFixed(2)}%`
      : `Slippage ${effectiveSlippagePct.toFixed(2)}%`,
    ...topFails,
  ].filter(Boolean);

  const verdictMessage = `${sym}: ${summaryBits.join(" · ")}.`;

  const spec: GenUiAppSpec = {
    version: "1.0",
    badge: isVi ? `Phán quyết ${sym}` : `${sym} Pre-Trade Verdict`,
    subtitle: isVi
      ? `Phán quyết on-chain, chi phí trượt giá thật & lỗ tối đa ${sym}`
      : `On-chain verdict, live Jupiter slippage cost & max stop-loss drawdown for ${sym}`,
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
        defaultValue: 20,
        unit: "%",
      },
      {
        key: "takeProfitPct",
        label: isVi ? "Mức chốt lời (%)" : "Take Profit (%)",
        kind: "slider",
        min: 5,
        max: 150,
        step: 5,
        defaultValue: 25,
        unit: "%",
      },
    ],
    computed: [
      { key: "shockPct", formula: "0" },
      { key: "simPrice", formula: "spotPrice * max(1 + shockPct / 100, 0.05)" },
      {
        key: "slippageCostUsd",
        formula: `min(entryUsd, entryUsd * (${effectiveSlippagePct} / 100))`,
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
    ],
    widgets: [
      {
        type: "alert",
        conditionFormula: "entryUsd > 0",
        severity,
        title: verdictTitle,
        message: verdictMessage,
        metricFormula: "maxLossUsd",
        metricFormat: "usd_signed",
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
      {
        type: "chart",
        title: isVi ? `Đường cong Lời / Lỗ ${sym}` : `${sym} Net PnL Payoff Curve`,
        chartType: "area",
        xVar: "shockPct",
        xMin: -40,
        xMax: 40,
        steps: 17,
        xLabel: isVi ? "Biến động giá" : "Price Shock",
        xFormat: "pct_signed",
        yFormat: "usd_signed",
        referenceXFormula: "-stopLossPct",
        referenceXLabel: "SL",
        zeroLine: true,
        series: [
          {
            key: "pnlUsd",
            label: isVi ? "Lời / Lỗ ròng (USD)" : "Net PnL (USD)",
            formula: "shockPnlUsd",
            color: verdict.level === "danger" ? "rose" : "sky",
          },
        ],
      },
      {
        type: "scenario-table",
        title: isVi ? `Bảng sốc giá ${sym} (USD & VND)` : `${sym} Price Shock Matrix (USD & VND)`,
        rowVar: "shockPct",
        rowValues: [-30, -15, -5, 0, 15, 30],
        rowLabel: isVi ? "Biến động giá" : "Price Shock",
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
          {
            label: isVi ? "Lời / Lỗ (VND)" : "Net PnL (VND)",
            formula: "shockPnlVnd",
            format: "vnd",
            highlightNegative: true,
          },
        ],
      },
    ],
    notes: isVi
      ? "Phán quyết 5 tiêu chí từ CoinGecko Pro, Solana RPC và trượt giá thực Jupiter v1."
      : "5-criteria verdict from CoinGecko Pro, Solana RPC, and live Jupiter v1 slippage.",
  };

  return verifyAndAttachMathAudit(spec, resolvedPool, false, {
    expectedSlippagePct: hasLiveJupiterImpact ? effectiveSlippagePct : null,
  });
}

export function detectBespokeGenUiFallback(
  prompt: string,
  pool: SolanaPool | null,
  evidence?: GatheredEvidence,
): BespokeGenUiFallbackMatch | null {
  const lower = prompt.toLowerCase();
  const sym = pool?.baseSymbol ?? "SOL";

  // 0. Connected / Watch Solana Wallet Portfolio Stress-Test & Yield Allocation
  if (
    /danh mục ví|ví solana|wallet.*portfolio|wallet.*holdings|connected wallet|stress[\s-]?test.*ví|mô phỏng.*ví/i.test(
      lower
    )
  ) {
    const overrides = extractParamOverrides(prompt);
    const isVi = isVietnamesePrompt(prompt);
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
      title: isVi ? "Stress-Test Danh mục Ví Solana" : "Solana Wallet Stress & Yield App",
      edgeLabel: isVi ? "Danh mục Ví" : "Wallet Stress",
    };
  }

  // 1. Borrowing / Leverage / Kamino / Marginfi / Liquidation / Living Expenses / Cashflow / VND
  if (
    /kamino|marginfi|\bdrift\b|vay\s|borrow|đòn bẩy|leverage|thanh lý|liquidation|chi tiêu|sinh hoạt|living\s*expense|rút.*tháng|monthly\s*withdraw|cashflow|dòng tiền|health\s*factor|\bltv\b|\bvnd\b|triệu\s*(?:đồng|vnd)/i.test(
      lower
    )
  ) {
    const baseSpec = buildLeverageLpCashflowFallbackSpec(pool);
    const overrides = extractParamOverrides(prompt);
    const spec: GenUiAppSpec = overrides.capitalUsd
      ? {
          ...baseSpec,
          inputs: baseSpec.inputs.map((inp) =>
            inp.key === "equityUsd"
              ? {
                  ...inp,
                  max: Math.max(inp.max, overrides.capitalUsd! * 2),
                  defaultValue: clamp(
                    overrides.capitalUsd!,
                    inp.min,
                    Math.max(inp.max, overrides.capitalUsd! * 2)
                  ),
                }
              : inp
          ),
        }
      : baseSpec;
    return {
      spec: verifyAndAttachMathAudit(spec, pool),
      title: `${sym} Borrow + LP Cashflow Lab`,
      edgeLabel: "Leverage App",
    };
  }

  // 2. Multi-tranche DCA dip ladder / Take-Profit ladder
  if (
    /\bdca\b|rải lệnh|chia lệnh|bắt đáy|dip\s*ladder|ladder|tranche|nhiều mức giá|take[\s-]?profit|chốt lời|\btp1\b|moonbag|bình quân giá/i.test(
      lower
    )
  ) {
    const baseSpec = buildDcaLadderFallbackSpec(pool);
    const overrides = extractParamOverrides(prompt);
    const spec: GenUiAppSpec = overrides.capitalUsd
      ? {
          ...baseSpec,
          inputs: baseSpec.inputs.map((inp) =>
            inp.key === "totalBudgetUsd"
              ? {
                  ...inp,
                  max: Math.max(inp.max, overrides.capitalUsd! * 2),
                  defaultValue: clamp(
                    overrides.capitalUsd!,
                    inp.min,
                    Math.max(inp.max, overrides.capitalUsd! * 2)
                  ),
                }
              : inp
          ),
        }
      : baseSpec;
    return {
      spec: verifyAndAttachMathAudit(spec, pool),
      title: `${sym} DCA & Exit Ladder App`,
      edgeLabel: "DCA Ladder",
    };
  }

  // 3. Unleveraged Concentrated CLMM LP vs HODL / Impermanent Loss Simulation
  if (isUnleveragedLpVsHodlPrompt(prompt)) {
    const overrides = extractParamOverrides(prompt);
    const isVi = isVietnamesePrompt(prompt);
    const rangePct =
      overrides.rangeMaxPct ??
      (overrides.rangeMinPct !== undefined ? Math.abs(overrides.rangeMinPct) : undefined) ??
      15;
    const spec = buildClmmLpVsHodlSpec({
      pool,
      capitalUsd: overrides.capitalUsd,
      rangePct,
      rangeMinPct: overrides.rangeMinPct,
      rangeMaxPct: overrides.rangeMaxPct,
      horizonDays: overrides.horizonDays,
      isVi,
    });
    return {
      spec,
      title: isVi ? `LP ${sym}/${pool?.quoteSymbol ?? "USDC"} vs Spot — IL Lab` : `${sym}/${pool?.quoteSymbol ?? "USDC"} CLMM LP vs Spot Lab`,
      edgeLabel: "CLMM LP",
    };
  }

  // 4. Short Pre-Trade Verdict / Entry-Safety Prompt ("Vào $2k con này an toàn không?", "Is $2k safe?")
  if (isQuickVerdictPrompt(prompt)) {
    const overrides = extractParamOverrides(prompt);
    const isVi = isVietnamesePrompt(prompt);
    const spec = buildQuickVerdictGenUiSpec({
      pool,
      evidence,
      capitalUsd: overrides.capitalUsd,
      isVi,
    });
    return {
      spec,
      title: isVi ? `Phán quyết nhanh ${sym}` : `${sym} Pre-Trade Verdict`,
      edgeLabel: isVi ? "Phán quyết" : "Verdict",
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
): GenUiAppSpec | undefined {
  if (spec.kind !== "genui-app") return undefined;
  const normalized = parseAndNormalizeGenUiAppSpec(spec.genUiApp);
  if (normalized) {
    // Hard truth guard: for Quick Verdict prompts on danger/high-slippage tokens (e.g. 99.99% rug),
    // never ship an LLM spec that contradicts preTradeVerdict (wrong alert severity or missing real slippage!)
    if (isQuickVerdictPrompt(prompt) && evidence && (evidence.risk || evidence.jupiter)) {
      const truthVerdict = buildVerdictChecklistFromEvidence(evidence, pool);
      const alertWidgets = normalized.widgets.filter((w) => w.type === "alert");
      const hasConflictingAlerts =
        alertWidgets.length > 1 ||
        (truthVerdict.level === "danger" &&
          !alertWidgets.some((w) => w.type === "alert" && w.severity === "danger"));
      const hasGauge = normalized.widgets.some((w) => w.type === "gauge");
      const realSlip = truthVerdict.effectiveSlippagePct;
      const specFormulaStr = JSON.stringify(normalized.computed ?? []) + JSON.stringify(normalized.widgets);
      const missesSevereSlippage =
        realSlip >= 10 && !specFormulaStr.includes(String(Math.floor(realSlip)));

      if (hasConflictingAlerts || hasGauge || missesSevereSlippage) {
        const overrides = extractParamOverrides(prompt);
        return buildQuickVerdictGenUiSpec({
          pool,
          evidence,
          capitalUsd: overrides.capitalUsd,
          isVi: isVietnamesePrompt(prompt),
        });
      }
    }

    if (isUnleveragedLpVsHodlPrompt(prompt)) {
      const overrides = extractParamOverrides(prompt);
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
          isVi: isVietnamesePrompt(prompt),
          repaired: true,
        });
      }
      return lpAudited;
    }

    const audited = verifyAndAttachMathAudit(
      normalized,
      pool,
      repaired || Boolean(normalized.mathAudit?.repaired),
    );
    if (audited.mathAudit?.verified) {
      return audited;
    }
  }
  const fallback = detectBespokeGenUiFallback(prompt, pool, evidence);
  if (fallback) {
    return fallback.spec;
  }
  if (isUnleveragedLpVsHodlPrompt(prompt)) {
    const overrides = extractParamOverrides(prompt);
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
      isVi: isVietnamesePrompt(prompt),
    });
  }
  return verifyAndAttachMathAudit(buildLeverageLpCashflowFallbackSpec(pool), pool, repaired);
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
