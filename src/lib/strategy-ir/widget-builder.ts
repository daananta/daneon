import type { GenUiInputSpec, GenUiWidgetSpec } from "@/lib/genui-engine";
import { buildVerdictChecklistFromEvidence, formatConciseVerdictTitle } from "@/lib/genui/presets/quick-verdict";
import type { GatheredEvidence } from "@/lib/genui/types";
import { getLegPrimaryAsset, isGoldRwaAsset } from "./assets";
import { replayCapitalSide, replayIssue, singleLpReplay } from "./lp-replay";
import { buildShockRowValues } from "./formula-helpers";
import type { BorrowLeg, ClmmLpLeg, ConditionalTriggerLeg, StrategyIR, StrategyLeg } from "./schema";
import type { CompiledLegFragment, PrimaryAssetBinding } from "./types";

type WalletRootLeg = Exclude<StrategyLeg, BorrowLeg | ConditionalTriggerLeg>;

function clipConcise(text: string, maxLen: number): string {
  return text.length <= maxLen ? text : `${text.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

function legVenueQualifier(rootLeg: WalletRootLeg, allLegs: StrategyLeg[]): string {
  const borrow = allLegs.find((l): l is BorrowLeg => l.kind === "borrow" && l.collateralLegId === rootLeg.id);
  const proto = borrow ? borrow.protocol : rootLeg.kind === "supply" ? rootLeg.protocol : null;
  if (proto === "kamino") return "Kamino";
  if (proto === "marginfi") return "marginfi";
  if (proto === "drift") return "Drift";
  if (rootLeg.kind === "clmm-lp" && rootLeg.dex === "model") return "CLMM";
  if (rootLeg.kind === "clmm-lp") return rootLeg.dex === "orca" ? "Orca" : rootLeg.dex === "raydium" ? "Raydium" : "Meteora";
  if (rootLeg.kind === "stake") return rootLeg.protocol === "jito" ? "Jito" : rootLeg.protocol === "marinade" ? "Marinade" : "Blaze";
  return "";
}

function branchShortTag(rootLeg: WalletRootLeg, allLegs: StrategyLeg[], isVi: boolean, compact: boolean): string {
  const borrow = allLegs.find((l): l is BorrowLeg => l.kind === "borrow" && l.collateralLegId === rootLeg.id);
  if (borrow) {
    const n = borrow.loopIterations ?? 1;
    const rootSym = rootLeg.kind === "stake" ? rootLeg.outputAsset : getLegPrimaryAsset(rootLeg);
    if (n >= 2) return isVi ? `Lặp ×${n} ${rootSym}` : `${rootSym} Loop ×${n}`;
    const dsLp = allLegs.find((l): l is ClmmLpLeg => l.kind === "clmm-lp" && l.funding.source === "leg" && l.funding.legId === borrow.id);
    if (dsLp) return isVi ? `Chuỗi ${dsLp.baseAsset}-LP` : `${dsLp.baseAsset}-LP Chain`;
    return isVi ? `Vay ${borrow.borrowAsset}` : `${borrow.borrowAsset} Borrow`;
  }
  switch (rootLeg.kind) {
    case "clmm-lp":
      return compact ? (isVi ? `LP ${rootLeg.baseAsset}` : `${rootLeg.baseAsset} LP`) : (isVi ? `LP ${rootLeg.baseAsset}/${rootLeg.quoteAsset}` : `${rootLeg.baseAsset}/${rootLeg.quoteAsset} LP`);
    case "supply": return isVi ? `Gửi ${rootLeg.asset}` : `${rootLeg.asset} Supply`;
    case "reserve": return compact ? rootLeg.asset : isVi ? `Dự phòng ${rootLeg.asset}` : `${rootLeg.asset} Reserve`;
    case "stake": return compact ? rootLeg.outputAsset : `Stake ${rootLeg.outputAsset}`;
    case "spot": return isGoldRwaAsset(rootLeg.asset) ? (isVi ? `Vàng ${rootLeg.asset}` : `${rootLeg.asset} Gold`) : rootLeg.asset;
    case "dca": return `DCA ${rootLeg.asset}`;
  }
}

function composeBranchTags(legs: WalletRootLeg[], allLegs: StrategyLeg[], isVi: boolean, compact: boolean): string {
  const baseTags = legs.map((l) => branchShortTag(l, allLegs, isVi, compact));
  const counts = new Map<string, number>();
  for (const tag of baseTags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  const qualified = legs.map((leg, i) => {
    const tag = baseTags[i];
    if ((counts.get(tag) ?? 0) <= 1) return tag;
    const qual = legVenueQualifier(leg, allLegs);
    return qual ? (isVi ? `${tag} ${qual}` : `${qual} ${tag}`) : tag;
  });
  const qCounts = new Map<string, number>();
  for (const tag of qualified) qCounts.set(tag, (qCounts.get(tag) ?? 0) + 1);
  return legs.map((leg, i) => {
    const tag = qualified[i];
    if ((qCounts.get(tag) ?? 0) > 1 && leg.kind === "clmm-lp") return `${tag} ±${Math.round(leg.lowerPct)}%`;
    return tag;
  }).join(" + ");
}

export function buildDefaultTitle(
  ir: StrategyIR,
  primarySym: string,
  targetLocale?: "vi" | "en",
): { title: string; badge: string; edgeLabel: string } {
  const isVi = (targetLocale ?? ir.locale) === "vi";
  // Compositional graph-aware title strictly in `effectiveLocale` (never echo raw LLM `ir.title`).
  if (ir.mode === "token-audit") {
    return {
      title: isVi ? `Đánh giá ${primarySym}` : `${primarySym} Check`,
      badge: isVi ? `Kiểm tra nhanh · ${primarySym}` : `Quick Check · ${primarySym}`,
      edgeLabel: isVi ? `Soi ${primarySym}` : `${primarySym} Audit`,
    };
  }

  const walletLegs = ir.legs
    .filter((l): l is WalletRootLeg => l.kind !== "borrow" && l.kind !== "conditional-trigger" && l.funding.source === "wallet")
    .sort((a, b) => (b.funding.source === "wallet" ? b.funding.weightPct : 0) - (a.funding.source === "wallet" ? a.funding.weightPct : 0));

  if (ir.wantsBacktest90d) {
    const replay = singleLpReplay(ir);
    if (replay) {
      const pair = `${replay.baseAsset}/${replay.quoteAsset}`;
      return { title: `Backtest · ${pair}`, badge: `Backtest · ${pair}`, edgeLabel: "Backtest" };
    }
    if (walletLegs.length >= 2) {
      const lead = composeBranchTags(walletLegs.slice(0, 2), ir.legs, isVi, true);
      const extra = walletLegs.length > 2 ? (isVi ? ` (+${walletLegs.length - 2} nhánh)` : ` (+${walletLegs.length - 2} legs)`) : "";
      return {
        title: clipConcise(isVi ? `Kịch bản · ${lead}${extra}` : `Scenario · ${lead}${extra}`, 56),
        badge: clipConcise(isVi ? `Kịch bản · ${walletLegs.length} nhánh` : `Scenario · ${walletLegs.length} Legs`, 60),
        edgeLabel: isVi ? "Kịch bản" : "Scenario",
      };
    }
    return {
      title: isVi ? `Backtest 90 ngày · ${primarySym}` : `90d Backtest · ${primarySym}`,
      badge: isVi ? `Backtest 90 ngày · ${primarySym}` : `90d Backtest · ${primarySym}`,
      edgeLabel: isVi ? "Backtest 90 ngày" : "90d Backtest",
    };
  }

  if (walletLegs.length >= 2) {
    const hasBorrow = ir.legs.some((l) => l.kind === "borrow");
    const levTag = hasBorrow ? (isVi ? "Đòn bẩy" : "Leveraged") : "0x";
    const compact = walletLegs.length >= 3;
    const rawTitle = walletLegs.length <= 3
      ? composeBranchTags(walletLegs, ir.legs, isVi, compact)
      : `${composeBranchTags(walletLegs.slice(0, 2), ir.legs, isVi, true)} ${isVi ? `(+${walletLegs.length - 2} nhánh)` : `(+${walletLegs.length - 2} legs)`}`;
    return {
      title: clipConcise(rawTitle, 56),
      badge: clipConcise(isVi ? `Danh mục ${walletLegs.length} nhánh · ${levTag}` : `${walletLegs.length}-Leg Portfolio · ${levTag}`, 60),
      edgeLabel: isVi ? `${walletLegs.length} nhánh · ${levTag}` : `${walletLegs.length}-Leg · ${levTag}`,
    };
  }

  const root = walletLegs[0];
  if (root) {
    const borrow = ir.legs.find((l): l is BorrowLeg => l.kind === "borrow" && l.collateralLegId === root.id);
    if (borrow) {
      const n = borrow.loopIterations ?? 1;
      if (n >= 2) {
        return {
          title: isVi ? `Lặp ×${n} ${primarySym} (${Math.round(ir.horizonDays)} ngày)` : `${primarySym} Loop ×${n} (${Math.round(ir.horizonDays)}d)`,
          badge: isVi ? `Chiến lược Lặp ×${n} · ${primarySym}` : `Recursive Loop ×${n} · ${primarySym}`,
          edgeLabel: isVi ? `Lặp ×${n}` : `Loop ×${n}`,
        };
      }
      if (ir.legs.some((l) => l.kind === "clmm-lp")) {
        return { title: isVi ? `Chuỗi ${primarySym} DeFi` : `${primarySym} DeFi Chain`, badge: isVi ? `Đòn bẩy & CLMM LP · ${primarySym}` : `Leveraged CLMM Chain · ${primarySym}`, edgeLabel: isVi ? "Chuỗi DeFi" : "DeFi Chain" };
      }
      const rootSym = root.kind === "stake" ? root.outputAsset : getLegPrimaryAsset(root);
      return {
        title: clipConcise(isVi ? `Thế chấp ${rootSym} · Vay ${borrow.borrowAsset}` : `${rootSym} Collateral · ${borrow.borrowAsset} Borrow`, 56),
        badge: clipConcise(isVi ? `Đòn bẩy · ${rootSym}/${borrow.borrowAsset}` : `Leveraged Borrow · ${rootSym}/${borrow.borrowAsset}`, 60),
        edgeLabel: isVi ? `Vay ${borrow.borrowAsset}` : `${borrow.borrowAsset} Borrow`,
      };
    }
    const directLp = root.kind === "clmm-lp" ? root : ir.legs.find((l): l is ClmmLpLeg => l.kind === "clmm-lp" && l.funding.source === "leg" && l.funding.legId === root.id);
    if (directLp) {
      const pair = `${directLp.baseAsset}/${directLp.quoteAsset}`;
      return { title: clipConcise(isVi ? `CLMM LP ${pair}` : `${pair} CLMM LP`, 56), badge: clipConcise(`CLMM LP · ${pair}`, 60), edgeLabel: "CLMM LP" };
    }
    if (root.kind === "dca") return { title: clipConcise(isVi ? `DCA ${root.asset}` : `${root.asset} DCA Ladder`, 56), badge: clipConcise(isVi ? `Thang DCA · ${root.asset}` : `DCA Ladder · ${root.asset}`, 60), edgeLabel: `DCA ${root.asset}` };
    if (root.kind === "supply") return { title: clipConcise(isVi ? `Gửi lãi ${root.asset} (0x)` : `${root.asset} Supply (0x)`, 56), badge: clipConcise(isVi ? `Gửi lãi 0x · ${root.asset}` : `0x Yield · ${root.asset}`, 60), edgeLabel: isVi ? "Sinh lời 0x" : "0x Yield" };
    if (root.kind === "stake") return { title: clipConcise(isVi ? `Staking ${root.outputAsset}` : `${root.outputAsset} Staking`, 56), badge: clipConcise(`Liquid Staking · ${root.outputAsset}`, 60), edgeLabel: `Stake ${root.outputAsset}` };
    if (root.kind === "reserve") return { title: clipConcise(isVi ? `Dự phòng ${root.asset}` : `${root.asset} Reserve`, 56), badge: clipConcise(isVi ? `Dự phòng · ${root.asset}` : `Reserve · ${root.asset}`, 60), edgeLabel: isVi ? "Dự phòng" : "Reserve" };
    if (root.kind === "spot") {
      return {
        title: clipConcise(isGoldRwaAsset(root.asset) ? (isVi ? `Vàng ${root.asset}` : `${root.asset} Gold`) : (isVi ? `Spot ${root.asset}` : `${root.asset} Spot`), 56),
        badge: clipConcise(isVi ? `Mô hình Spot · ${root.asset}` : `Spot Model · ${root.asset}`, 60),
        edgeLabel: `Spot ${root.asset}`,
      };
    }
  }
  return { title: isVi ? `Danh mục ${primarySym}` : `${primarySym} Strategy`, badge: isVi ? `Mô hình Chiến lược · ${primarySym}` : `Strategy Model · ${primarySym}`, edgeLabel: isVi ? "Chiến lược" : "Strategy" };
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
    const slippage = verdict.checks.find(c => c.id === "slippage");
    let msg = summaryDetails || (isVi ? slippage?.detailVi : slippage?.detailEn) ||
      (isVi ? "Xem chi tiết kiểm tra." : "See checklist details.");
    const rawOc = evidence.risk?.mint === primary.mint ? evidence.risk.onChain : null;
    const oc =
      rawOc &&
      rawOc.ok === true &&
      rawOc.isInitialized === true &&
      rawOc.mint === primary.mint &&
      typeof rawOc.decimals === "number" &&
      Number.isInteger(rawOc.decimals) &&
      rawOc.decimals >= 0 &&
      rawOc.decimals <= 18 &&
      Object.hasOwn(rawOc, "mintAuthority") &&
      Object.hasOwn(rawOc, "freezeAuthority") &&
      (rawOc.mintAuthority === null || typeof rawOc.mintAuthority === "string") &&
      (rawOc.freezeAuthority === null || typeof rawOc.freezeAuthority === "string")
        ? rawOc
        : null;
    if (oc && oc.mintAuthority === null && oc.freezeAuthority === null && !/mint\/freeze/i.test(msg)) {
      const status = isVi ? " · Mint/Freeze: Đã hủy" : " · Mint/Freeze: Revoked";
      msg = clipConcise(msg, 240 - status.length) + status;
    }
    widgets.push({
      type: "alert",
      conditionFormula: "1",
      severity: sev,
      title: formatConciseVerdictTitle(verdict, isVi),
      message: clipConcise(msg, 240),
      metricFormula: "slippagePct",
      metricFormat: "pct",
    });
  }

  if (ir.wantsBacktest90d) {
    const firstLp = ir.legs.find((l) => l.kind === "clmm-lp");
    const issue = firstLp ? replayIssue(ir, evidence, primary.pool) : undefined;
    const capitalSide = replayCapitalSide(ir);
    const isSymLp = firstLp && Math.abs(firstLp.lowerPct - firstLp.upperPct) < 0.5;
    const hasBaseAprSlider = mergedInputs.some((i) => i.key === "baseAprPct");
    const pairLabel = firstLp ? `${firstLp.baseAsset}/${firstLp.quoteAsset}` : `${primary.symbol}/USDC`;
    widgets.push({
      type: "historical-backtest",
      title: isVi
        ? `Mô phỏng trên giá CoinGecko · ${pairLabel}`
        : `CoinGecko price replay · ${pairLabel}`,
      strategy: firstLp ? "clmm-lp" : ir.legs.some((l) => l.kind === "dca") ? "dca" : "spot-lp-hedge",
      symbol: primary.symbol,
      source: issue ?? evidence.ohlcvSource ?? "OHLCV unavailable",
      ...(evidence.ohlcvMarket && !issue ? { market: evidence.ohlcvMarket } : {}),
      isSyntheticFallback: evidence.ohlcvSource === "fallback" || evidence.ohlcvSource === "synthetic-source" || issue === "synthetic-source",
      ...(capitalSide ? { capitalVar: "capitalQty", capitalSide } : { capitalVar: "capitalUsd" }),
      ...(firstLp
        ? isSymLp
          ? { rangeVar: "rangePct", defaultRangePct: firstLp.lowerPct }
          : { lowerRangeVar: "lowerRangePct", upperRangeVar: "upperRangePct" }
        : {}),
      ...(hasBaseAprSlider ? { baseAprVar: "baseAprPct" } : {}),
      strategyLabel: firstLp ? `${pairLabel} CLMM LP` : isVi ? "Chiến lược" : "Strategy",
      benchmarkLabel: firstLp
        ? isVi ? `Giữ rổ ban đầu (${pairLabel})` : `Initial split HODL (${pairLabel})`
        : isVi ? `Giữ Spot ${primary.symbol}` : `Hold ${primary.symbol} Spot`,
      // Sampling here changes accrual and hides intervening losses.
      candles: issue ? [] : (evidence.ohlcvCandles ?? []).slice(-120),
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
