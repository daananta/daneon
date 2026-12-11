import {
  buildGenUiMarketContext,
  buildLeverageLpCashflowFallbackSpec,
  type GenUiAppSpec,
  type GenUiMarketExtras,
  type HistoricalGoldPoint,
} from "@/lib/genui-engine";
import { verifyAndAttachMathAudit } from "@/lib/harness/math-verifier";
import type { SolanaPool } from "@/lib/types";
import { createDefaultCustomCalcConfig } from "@/whiteboard/layout";
import type { CustomCalcConfig, WhiteboardGraphState } from "@/whiteboard/types";
import {
  clamp,
  classifyPromptIntent,
  resolveIntentWithMarketPrices,
  type PromptIntentContext,
} from "../intent";
import { buildSafePriceMap } from "../tools";
import type { DeclarativeNodeSpec, GatheredEvidence } from "../types";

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
  const rawCandles = evidence?.ohlcvCandles;
  const hasRealCandles = Boolean(rawCandles && rawCandles.length >= 3);
  if (!hasRealCandles && !explicitlyRequested) return spec;
  const candles = hasRealCandles ? rawCandles! : [];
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
  if (hasLeverageOrBorrow && !explicitlyRequested) return spec;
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
    : hasLeverageOrBorrow
      ? "clmm-lp"
      : isMultiLegSpotLpHedge
        ? "spot-lp-hedge"
        : "clmm-lp";
  const capitalVar = hasLeverageOrBorrow
    ? pickAnyVar([
        "lpPrincipalUsd",
        "lpBudgetUsd",
        "capitalUsd",
        "initialEquityUsd",
        "initialCollateralUsd",
      ])
    : pickAnyVar([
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

  const isSyntheticFallback =
    hasRealCandles &&
    (evidence?.ohlcvSource === "fallback" ||
      /fallback|synthetic/i.test(evidence?.ohlcvSource ?? ""));
  const backtestWidget: GenUiAppSpec["widgets"][number] = {
    type: "historical-backtest",
    title: hasLeverageOrBorrow
      ? isVi
        ? `Backtest 90 ngày · Nhánh LP (${sym}/${quoteSym})`
        : `90d Backtest · LP Leg (${sym}/${quoteSym})`
      : isVi
        ? `Backtest 90 ngày (${sym}/${quoteSym})`
        : `90d Backtest (${sym}/${quoteSym})`,
    strategy,
    symbol: sym,
    source: !hasRealCandles
      ? "CoinGecko OHLCV"
      : isSyntheticFallback
        ? "Fallback Series"
        : evidence?.ohlcvSource === "coingecko-pro"
          ? "CoinGecko Pro 90d OHLCV"
          : "CoinGecko 90d OHLCV",
    ...(isSyntheticFallback ? { isSyntheticFallback: true } : {}),
    ...(capitalVar ? { capitalVar } : {}),
    ...(lowerRangeVar && upperRangeVar
      ? { lowerRangeVar, upperRangeVar }
      : symRangeVar
        ? { rangeVar: symRangeVar }
        : {}),
    ...(baseAprVar ? { baseAprVar } : {}),
    ...(!hasLeverageOrBorrow && lpWeightVar ? { lpWeightVar } : {}),
    ...(!hasLeverageOrBorrow && hedgeWeightVar ? { hedgeWeightVar } : {}),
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

export const PRESET_STABLE_SYMBOLS = new Set(["USDC", "USDT", "PYUSD", "USDY", "USD"]);

/**
 * Calibrates the built-in leveraged Kamino + CLMM LP fallback so extreme volatile pool APRs
 * (e.g. 450% raw baseApr) smoothly saturate via a C1-continuous hyperbolic curve (no flat
 * ceiling above 100%, keeping effective carry realistic < 120% while remaining strictly
 * monotonic in baseApr), and grounds user equity/leverage/APR/horizon.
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
          formula:
            "if(max(baseApr, 1) <= 75, max(baseApr, 1), 75 + safeDiv(40 * (max(baseApr, 1) - 75), 40 + (max(baseApr, 1) - 75)))",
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

export function buildDynamicShockRows(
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

export function resolveFallbackIntentCtx(
  prompt: string,
  pool: SolanaPool | null,
  evidence?: GatheredEvidence,
  intentCtx?: PromptIntentContext,
): PromptIntentContext {
  const priceMap = buildSafePriceMap([
    ...(pool ? [pool] : []),
    ...(evidence?.pools ?? []),
  ]);
  const base = intentCtx ?? classifyPromptIntent(prompt, { nodes: [], edges: [] });
  return Object.keys(priceMap).length > 0
    ? resolveIntentWithMarketPrices(base, priceMap)
    : base;
}
