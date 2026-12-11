import type { GenUiInputSpec, GenUiWidgetSpec } from "@/lib/genui-engine";
import { buildVerdictChecklistFromEvidence, formatConciseVerdictTitle } from "@/lib/genui/presets/quick-verdict";
import type { GatheredEvidence } from "@/lib/genui/types";
import { downsampleCandlesToMax } from "./computed-compactor";
import { buildShockRowValues } from "./formula-helpers";
import type { StrategyIR, StrategyLeg } from "./schema";
import type { CompiledLegFragment, PrimaryAssetBinding } from "./types";

export function buildDefaultTitle(
  ir: StrategyIR,
  primarySym: string,
  targetLocale?: "vi" | "en",
): { title: string; badge: string; edgeLabel: string } {
  const effectiveLocale = targetLocale ?? ir.locale;
  const isVi = effectiveLocale === "vi";
  // Always compile title deterministically from typed IR in `effectiveLocale`
  // (never echo raw LLM `ir.title` which may embed stale capital like "$20k" or mix languages).
  if (ir.mode === "token-audit") {
    return {
      title: isVi ? `Đánh giá ${primarySym}` : `${primarySym} Check`,
      badge: isVi ? `Kiểm tra nhanh · ${primarySym}` : `Quick Check · ${primarySym}`,
      edgeLabel: isVi ? `Soi ${primarySym}` : `${primarySym} Audit`,
    };
  }
  if (ir.wantsBacktest90d) {
    return {
      title: isVi ? `Backtest 90 ngày · ${primarySym}` : `90d Backtest · ${primarySym}`,
      badge: isVi ? `Backtest 90 ngày · ${primarySym}` : `90d Backtest · ${primarySym}`,
      edgeLabel: isVi ? "Backtest 90 ngày" : "90d Backtest",
    };
  }
  const loopLeg = ir.legs.find((l) => l.kind === "borrow" && (l.loopIterations ?? 1) >= 2);
  if (loopLeg && loopLeg.kind === "borrow") {
    const n = loopLeg.loopIterations ?? 3;
    return {
      title: isVi ? `Lặp ×${n} ${primarySym} (${ir.horizonDays} ngày)` : `${primarySym} Loop ×${n} (${ir.horizonDays}d)`,
      badge: isVi ? `Chiến lược Lặp ×${n} · ${primarySym}` : `Recursive Loop ×${n} · ${primarySym}`,
      edgeLabel: isVi ? `Lặp ×${n}` : `Loop ×${n}`,
    };
  }
  if (ir.legs.length === 1 && ir.legs[0].kind === "dca") {
    return {
      title: isVi ? `DCA ${primarySym}` : `${primarySym} DCA Ladder`,
      badge: isVi ? `Thang DCA · ${primarySym}` : `DCA Ladder · ${primarySym}`,
      edgeLabel: `DCA ${primarySym}`,
    };
  }
  const hasBorrow = ir.legs.some((l) => l.kind === "borrow");
  const hasLp = ir.legs.some((l) => l.kind === "clmm-lp");
  const hasSupply = ir.legs.some((l) => l.kind === "supply");
  if (hasSupply && !hasBorrow && !hasLp) {
    return {
      title: isVi ? `Phân bổ Sinh lời 0x · ${primarySym}` : `Unleveraged Yield · ${primarySym}`,
      badge: isVi ? "Gửi lãi 0x · Không đòn bẩy" : "0x Yield · Zero Leverage",
      edgeLabel: isVi ? "Sinh lời 0x" : "0x Yield",
    };
  }
  if (hasBorrow && hasLp) {
    return {
      title: isVi ? `Chuỗi ${primarySym} DeFi` : `${primarySym} DeFi Chain`,
      badge: isVi ? `Đòn bẩy & CLMM LP · ${primarySym}` : `Leveraged CLMM Chain · ${primarySym}`,
      edgeLabel: isVi ? "Chuỗi DeFi" : "DeFi Chain",
    };
  }
  if (hasLp) {
    return {
      title: isVi ? `CLMM LP ${primarySym}` : `${primarySym} CLMM LP`,
      badge: isVi ? `CLMM LP · ${primarySym}` : `CLMM LP · ${primarySym}`,
      edgeLabel: "CLMM LP",
    };
  }
  return {
    title: isVi ? `Danh mục ${primarySym}` : `${primarySym} Strategy`,
    badge: isVi ? `Mô hình Chiến lược · ${primarySym}` : `Strategy Model · ${primarySym}`,
    edgeLabel: isVi ? "Chiến lược" : "Strategy",
  };
}

export function buildStrategyWidgets(params: {
  ir: StrategyIR;
  targetLocale?: "vi" | "en";
  primary: PrimaryAssetBinding;
  evidence: GatheredEvidence;
  sortedLegs: StrategyLeg[];
  fragments: CompiledLegFragment[];
  mergedInputs: GenUiInputSpec[];
  economicAlerts?: Extract<GenUiWidgetSpec, { type: "alert" }>[];
  shockMin: number;
  shockMax: number;
}): GenUiWidgetSpec[] {
  const { ir, targetLocale, primary, evidence, sortedLegs, fragments, mergedInputs, economicAlerts = [], shockMin, shockMax } = params;
  const isVi = (targetLocale ?? ir.locale) === "vi";
  const widgets: GenUiWidgetSpec[] = [];

  if (ir.mode === "token-audit" && (evidence.risk || evidence.jupiter)) {
    const slPct = ir.legs.find((l) => l.kind === "spot")?.stopLossPct ?? 15;
    const verdict = buildVerdictChecklistFromEvidence(evidence, primary.pool, ir.capital.amount || 2_000, slPct);
    const sev = verdict.level === "danger" ? "danger" : verdict.level === "caution" ? "warning" : "ok";
    const summaryDetails = verdict.checks
      .filter((c) => c.status !== "pass")
      .slice(0, 2)
      .map((c) => (isVi ? c.detailVi : c.detailEn))
      .join(" · ");
    widgets.push({
      type: "alert",
      conditionFormula: "1",
      severity: sev,
      title: formatConciseVerdictTitle(verdict, isVi),
      message:
        summaryDetails ||
        (isVi
          ? `Mint/Freeze đã hủy · Trượt giá Jupiter ${verdict.effectiveSlippagePct.toFixed(2)}%`
          : `Mint/Freeze revoked · Live Jupiter slippage ${verdict.effectiveSlippagePct.toFixed(2)}%`),
      metricFormula: "slippagePct",
      metricFormat: "pct",
    });
  }

  if (ir.wantsBacktest90d) {
    const firstLp = ir.legs.find((l) => l.kind === "clmm-lp");
    const isSymLp = firstLp && Math.abs(firstLp.lowerPct - firstLp.upperPct) < 0.5;
    const hasBaseAprSlider = mergedInputs.some((i) => i.key === "baseAprPct");
    const pairLabel = firstLp ? `${firstLp.baseAsset}/${firstLp.quoteAsset}` : `${primary.symbol}/USDC`;
    widgets.push({
      type: "historical-backtest",
      title: isVi
        ? `Backtest 90 ngày thật CoinGecko · ${pairLabel}`
        : `Real 90d CoinGecko Backtest · ${pairLabel}`,
      strategy: firstLp ? "clmm-lp" : ir.legs.some((l) => l.kind === "dca") ? "dca" : "spot-lp-hedge",
      symbol: primary.symbol,
      source: evidence.ohlcvSource ?? "CoinGecko Pro 90d OHLCV",
      isSyntheticFallback: evidence.ohlcvSource === "fallback",
      capitalVar: "capitalUsd",
      ...(firstLp
        ? isSymLp
          ? { rangeVar: "rangePct", defaultRangePct: firstLp.lowerPct }
          : { lowerRangeVar: "lowerRangePct", upperRangeVar: "upperRangePct" }
        : {}),
      ...(hasBaseAprSlider ? { baseAprVar: "baseAprPct" } : {}),
      strategyLabel: firstLp ? `${pairLabel} CLMM LP` : isVi ? "Chiến lược" : "Strategy",
      benchmarkLabel: isVi ? `Giữ Spot ${primary.symbol}` : `Hold ${primary.symbol} Spot`,
      candles: downsampleCandlesToMax(evidence.ohlcvCandles ?? [], 120),
    });
  }

  const kpiItems: Extract<GenUiWidgetSpec, { type: "kpi-grid" }>["items"] = [
    { label: isVi ? "Vốn ròng cuối kỳ" : "Net Equity", formula: "netEquityUsd", format: "usd", positiveWhen: "neutral" },
    { label: isVi ? "Lãi/Lỗ ròng" : "Net PnL", formula: "netPnlUsd", format: "usd_signed", positiveWhen: "gt0" },
    { label: isVi ? "Tỷ suất ROI (%)" : "Net ROI (%)", formula: "netRoiPct", format: "pct_signed", positiveWhen: "gt0" },
  ];
  for (const frag of fragments) {
    for (const k of frag.kpiHighlights) {
      if (kpiItems.length < 6) kpiItems.push(k);
    }
  }
  widgets.push({
    type: "kpi-grid",
    title: isVi ? "Chỉ số Định lượng Chính" : "Key Quantitative Metrics",
    items: kpiItems,
  });

  if (ir.maxLossUsd !== undefined && ir.maxLossUsd > 0 && widgets.length < 10) {
    const capLoss = Math.round(ir.maxLossUsd);
    widgets.push({
      type: "alert",
      conditionFormula: `netPnlUsd < -${capLoss}`,
      severity: "danger",
      title: isVi ? `Vượt ngưỡng cắt lỗ -$${capLoss.toLocaleString("en-US")}` : `Loss Cap Breached (-$${capLoss.toLocaleString("en-US")})`,
      message: isVi
        ? `Lỗ ròng vượt giới hạn $${capLoss.toLocaleString("en-US")} tại kịch bản sốc hiện tại — cân nhắc hạ LTV hoặc giảm quy mô vị thế.`
        : `Net PnL breaches the -$${capLoss.toLocaleString("en-US")} loss limit at current shock — consider lowering LTV or sizing down.`,
      metricFormula: "netPnlUsd",
      metricFormat: "usd_signed",
    });
  }

  for (const al of economicAlerts) {
    if (widgets.length < 9) widgets.push(al);
  }

  for (const frag of fragments) {
    for (const al of frag.extraAlerts) {
      if (widgets.length < 9) widgets.push(al);
    }
    for (const gg of frag.extraGauges) {
      if (widgets.length < 9) widgets.push(gg);
    }
  }

  const secondaryRef = fragments.find((f) => f.chartRefX)?.chartRefX;
  widgets.push({
    type: "chart",
    title: isVi ? `Đường cong Lãi/Lỗ vs Giữ Spot ${primary.symbol}` : `Strategy Payoff vs ${primary.symbol} Spot HODL`,
    chartType: "area",
    xVar: "shockPct",
    xMin: shockMin,
    xMax: shockMax,
    steps: 25,
    xLabel: isVi ? `Biến động ${primary.symbol} (%)` : `${primary.symbol} Shock (%)`,
    xFormat: "pct_signed",
    yFormat: "usd_signed",
    referenceXFormula: "shockPct",
    referenceXLabel: isVi ? "Kịch bản" : "Shock",
    ...(secondaryRef
      ? {
          secondaryReferenceXFormula: secondaryRef.formula,
          secondaryReferenceXLabel: secondaryRef.label,
          ...(secondaryRef.color ? { secondaryReferenceColor: secondaryRef.color } : {}),
        }
      : {}),
    zeroLine: true,
    series: [
      { key: "stratPnl", label: isVi ? "Chiến lược (Net PnL)" : "Strategy Net PnL", formula: "netPnlUsd", color: "emerald" },
      { key: "hodlPnl", label: isVi ? `Giữ Spot ${primary.symbol}` : `Hold ${primary.symbol}`, formula: "hodlPnlUsd", color: "sky" },
    ],
  });

  const triggerPoints: number[] = [];
  for (const leg of sortedLegs) {
    if (leg.kind === "conditional-trigger") triggerPoints.push(leg.triggerPct);
    if (leg.kind === "dca") {
      for (const tr of leg.tranches) {
        if (tr.triggerDropPct < 0) triggerPoints.push(tr.triggerDropPct);
      }
    }
  }
  const tableCols: Extract<GenUiWidgetSpec, { type: "scenario-table" }>["columns"] = [
    { label: isVi ? "Vốn ròng" : "Net Equity", formula: "netEquityUsd", format: "usd" },
    { label: isVi ? "Lãi/Lỗ ròng" : "Net PnL", formula: "netPnlUsd", format: "usd_signed", highlightNegative: true },
    { label: "ROI (%)", formula: "netRoiPct", format: "pct_signed", highlightNegative: true },
  ];
  for (const frag of fragments) {
    for (const col of frag.extraScenarioCols) {
      if (tableCols.length < 6) tableCols.push(col);
    }
  }
  widgets.push({
    type: "scenario-table",
    title: isVi ? `Bảng Sốc giá ${primary.symbol}` : `${primary.symbol} Price Shock Matrix`,
    rowVar: "shockPct",
    rowValues: buildShockRowValues(shockMin, shockMax, triggerPoints),
    rowLabel: isVi ? `Biến động ${primary.symbol}` : `${primary.symbol} Shock`,
    rowLabelFormat: "pct_signed",
    columns: tableCols,
  });

  const allBreakdowns = fragments.flatMap((f) => f.breakdownItems).slice(0, 8);
  if (allBreakdowns.length >= 2 && widgets.length < 12) {
    widgets.push({
      type: "breakdown",
      title: isVi ? "Cấu trúc Tài sản & Nợ" : "Asset & Liability Breakdown",
      items: allBreakdowns,
    });
  }

  return widgets.slice(0, 12);
}
