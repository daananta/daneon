import { projectionNotice, projectionReason } from "./execution-availability";
import { buildGenUiMarketContext, evaluateGenUiApp, formatGenUiValue, type GenUiAppSpec } from "@/lib/genui-engine";
import { describeLpReplay } from "@/lib/genui/replay-summary";
import { isGoldRwaAsset } from "./assets";
import { getLegPrimaryAsset } from "./assets";
import { clampNum, mapLendingProtocol, modeledThreshold } from "./formula-helpers";
import type { BorrowLeg, ConditionalTriggerLeg, StrategyIR, StrategyLeg } from "./schema";
import type { EconomicInvariantFinding, PrimaryAssetBinding } from "./types";

function evalBorrowParams(b: BorrowLeg, single: boolean, vals: Record<string, number>) {
  return { ltv: Math.round(vals[single ? "ltvPct" : `${b.id}_ltvPct`] ?? b.ltvPct), loops: Math.round(vals[single ? "loopCount" : `${b.id}_loops`] ?? b.loopIterations ?? 1) };
}

function describeLeg(leg: StrategyLeg, allLegs: StrategyLeg[], vals: Record<string, number>, singleBor: boolean, isVi: boolean, depth = 0): string {
  const base = leg.kind === "clmm-lp"
    ? `LP ${leg.baseAsset}/${leg.quoteAsset} (${Math.abs(leg.lowerPct - leg.upperPct) < 0.5 ? `±${Math.round(leg.lowerPct)}%` : `-${Math.round(leg.lowerPct)}%/+${Math.round(leg.upperPct)}%`})`
    : leg.kind === "supply"
      ? (isVi ? `gửi ${leg.asset} (${mapLendingProtocol(leg.protocol).label})` : `${leg.asset} Supply (${mapLendingProtocol(leg.protocol).label})`)
      : leg.kind === "reserve" ? (isVi ? `dự phòng ${leg.asset}` : `${leg.asset} Reserve`)
        : leg.kind === "stake" ? (isVi ? `stake ${leg.outputAsset}` : `${leg.outputAsset} Staking`)
          : leg.kind === "dca" ? (isVi ? `DCA ${leg.asset} (${leg.tranches.length} bậc)` : `${leg.asset} DCA (${leg.tranches.length} tranches)`)
            : leg.kind === "spot" ? (isGoldRwaAsset(leg.asset) ? (isVi ? `vàng ${leg.asset}` : `${leg.asset} Gold`) : `Spot ${leg.asset}`) : leg.id;
  if (depth >= 4) return base;
  const borrow = allLegs.find((l): l is BorrowLeg => l.kind === "borrow" && l.collateralLegId === leg.id);
  const childOf = (pid: string) => allLegs.filter((l) => l.kind !== "borrow" && l.kind !== "conditional-trigger" && l.funding.source === "leg" && l.funding.legId === pid);
  if (borrow) {
    const { ltv, loops } = evalBorrowParams(borrow, singleBor, vals);
    if (loops >= 2) return `${base} → ${isVi ? "Lặp" : "Loop"} ×${loops} (${ltv}% LTV)`;
    const ds = childOf(borrow.id).map((d) => describeLeg(d, allLegs, vals, singleBor, isVi, depth + 1)).join(" + ");
    const borPart = isVi ? `vay ${borrow.borrowAsset} (${ltv}% LTV)` : `borrow ${borrow.borrowAsset} (${ltv}% LTV)`;
    return ds ? `${base} → ${borPart} → ${ds}` : `${base} → ${borPart}`;
  }
  const direct = childOf(leg.id).map((d) => describeLeg(d, allLegs, vals, singleBor, isVi, depth + 1)).join(" + ");
  return direct ? `${base} → ${direct}` : base;
}

function formatTriggerBrief(trig: ConditionalTriggerLeg, single: boolean, vals: Record<string, number>, isVi: boolean): string {
  const n = Math.round(vals[single ? "triggerPct" : `${trig.id}_trigPct`] ?? trig.triggerPct);
  const pct = `${n > 0 ? "+" : ""}${n}%`;
  if (trig.action === "repay") return isVi ? `mô phỏng trả nợ tại ${pct}` : `modeled repayment at ${pct}`;
  if (trig.action === "buy-dip") return isVi ? `mô phỏng tự động mua bắt đáy tại ${pct}` : `modeled auto buy-dip at ${pct}`;
  if (trig.action === "stop-loss") return isVi ? `cắt lỗ tại ${pct}` : `stop-loss at ${pct}`;
  return isVi ? `chốt lời tại ${pct}` : `take-profit at ${pct}`;
}

function formatFindingBrief(f: EconomicInvariantFinding, isVi: boolean): string {
  if (f.kind === "same-protocol-same-asset") {
    const proto = mapLendingProtocol(f.protocol).label;
    return isVi ? `xung đột cùng tài sản ${f.asset} trên ${proto}` : `same-asset ${f.asset} conflict on ${proto}`;
  }
  const spread = f.carrySpreadPct !== undefined ? formatGenUiValue(f.carrySpreadPct, "pct_signed") : "";
  return isVi ? `lãi suất ròng âm ${spread}/năm trên ${f.asset}` : `negative carry ${spread}/yr on ${f.asset}`;
}

/** Pure AST-grounded advisory summary (< 150 LOC, 0 Regex, 0 LLM calls) evaluated at 0% and shockMin. */
export function buildAstGroundedReplySummary(
  ir: StrategyIR, compiledSpec: GenUiAppSpec, primary: PrimaryAssetBinding,
  economicFindings: EconomicInvariantFinding[] = [], locale?: "vi" | "en",
): string {
  const isVi = (locale ?? ir.locale) === "vi";
  const reason = projectionReason(compiledSpec);
  const notice = [reason && projectionNotice(reason, isVi), compiledSpec.notes].filter(Boolean).join("\n");
  const baseCtx = buildGenUiMarketContext(primary.pool);
  const marketCtx = !primary.pool && Number.isFinite(primary.priceUsd) && primary.priceUsd > 0
    ? { ...baseCtx, spotPrice: primary.priceUsd, price: primary.priceUsd }
    : baseCtx;
  const shockInput = compiledSpec.inputs.find((i) => i.key === "shockPct");
  const shockMin = shockInput ? shockInput.min : Math.round(clampNum(ir.shockRange.minPct, -90, -10));
  const baseEval = evaluateGenUiApp(compiledSpec, shockInput ? { shockPct: 0 } : undefined, marketCtx);
  if (ir.wantsBacktest90d && ir.legs.length === 1 && ir.legs[0].kind === "clmm-lp" && !economicFindings.length) {
    const replay = baseEval.widgets.find(widget => widget.type === "historical-backtest");
    if (replay?.type === "historical-backtest") return [describeLpReplay(replay, isVi), notice].filter(Boolean).join("\n");
  }
  const days = Math.round(baseEval.values.horizonDays ?? baseEval.computed.horizonDays ?? ir.horizonDays);

  if (baseEval.computed.balExpectedYieldUsd !== undefined && baseEval.computed.netPnlUsd === undefined) {
    const capUsd = baseEval.values.capitalUsd ?? ir.capital.amount ?? 3_000;
    const crashPct = -Math.round(clampNum(Math.abs(ir.crashShockPct ?? ir.shockRange.minPct ?? -30), 5, 95));
    const [lpW, goldW, usdcW] = [Math.round(baseEval.computed.balLpWeightPct ?? 0), Math.round(baseEval.computed.balGoldWeightPct ?? 0), Math.round(baseEval.computed.balUsdcWeightPct ?? 0)];
    const bd = compiledSpec.widgets.find((w) => w.type === "breakdown");
    const goldLabel = bd?.type === "breakdown" && bd.items[1]?.label ? bd.items[1].label : isVi ? "vàng PAXG" : "PAXG Gold";
    const [yldStr, lossVal, hodlLoss] = [formatGenUiValue(baseEval.computed.balExpectedYieldUsd ?? 0, "usd_signed"), baseEval.computed.balCrashLossUsd ?? 0, capUsd * (crashPct / 100)];
    const savedStr = formatGenUiValue(Math.max(0, lossVal - hodlLoss), "usd");
    const lossVi = lossVal < -0.005 ? `lỗ ${formatGenUiValue(lossVal, "usd_signed")}` : `kết quả ${formatGenUiValue(lossVal, "usd_signed")}`;
    const text = isVi
      ? `Mô phỏng 3 phương án không vay với ${formatGenUiValue(capUsd, "usd")} (${days} ngày), gói Cân bằng chia ${lpW}% LP ${primary.symbol} + ${goldW}% ${goldLabel} + ${usdcW}% USDC. Kỳ vọng đi ngang ${yldStr}; kịch bản sập ${crashPct}% ${lossVi}, giảm lỗ ${savedStr} so với giữ 100% Spot ${primary.symbol} (${formatGenUiValue(hodlLoss, "usd_signed")}). Kéo thanh trượt vốn, trần lỗ và tỷ lệ vàng để tối ưu lại tức thì.`
      : `Modeled 3 unleveraged options for ${formatGenUiValue(capUsd, "usd")} (${days}d), with Balanced split at ${lpW}% ${primary.symbol} LP + ${goldW}% ${goldLabel} + ${usdcW}% USDC. Flat-market yield is ${yldStr}; at ${crashPct}% crash loss is ${formatGenUiValue(lossVal, "usd_signed")}, saving ${savedStr} vs holding 100% ${primary.symbol} Spot (${formatGenUiValue(hodlLoss, "usd_signed")}). Drag the capital, max-loss cap, and gold-shield sliders to re-optimize live.`;
    return [text, notice].filter(Boolean).join("\n");
  }

  const crashEval = evaluateGenUiApp(compiledSpec, shockInput ? { shockPct: shockMin } : undefined, marketCtx);
  const capUsd = Math.max(0, baseEval.computed.capitalUsd ?? baseEval.values.capitalUsd ?? ir.capital.amount ?? 0);
  const qtyVal = baseEval.values.capitalQty ?? ir.capital.amount;
  const capDisplay = ir.capital.denomination === "token"
    ? `${qtyVal.toLocaleString("en-US", { maximumFractionDigits: 9 })} ${ir.capital.symbol} (~${formatGenUiValue(capUsd, "usd")})`
    : formatGenUiValue(capUsd, "usd");
  const walletLegs = ir.legs.filter((l): l is Exclude<StrategyLeg, BorrowLeg | ConditionalTriggerLeg> => l.kind !== "borrow" && l.kind !== "conditional-trigger" && l.funding.source === "wallet");
  const borrows = ir.legs.filter((l): l is BorrowLeg => l.kind === "borrow");
  const singleBor = borrows.length === 1;
  const legParts = walletLegs.map((leg) => {
    const effW = baseEval.computed[`effW_${leg.id}`];
    const w = Math.round(Number.isFinite(effW) ? effW : leg.funding.source === "wallet" ? leg.funding.weightPct : 100);
    const desc = describeLeg(leg, ir.legs, baseEval.values, singleBor, isVi);
    return walletLegs.length >= 2 ? `${w}% ${desc}` : desc;
  });
  const evalBorrows = borrows.map((b) => evalBorrowParams(b, singleBor, baseEval.values));
  const [maxLoop, maxLtv] = [evalBorrows.reduce((m, b) => Math.max(m, b.loops), 1), evalBorrows.reduce((m, b) => Math.max(m, b.ltv), 0)];
  const levLabel = borrows.length === 0 ? (isVi ? "không đòn bẩy" : "unleveraged")
    : maxLoop >= 2 ? (isVi ? `đòn bẩy Lặp ×${maxLoop} (LTV ${maxLtv}%)` : `Loop ×${maxLoop} (${maxLtv}% LTV)`)
      : (isVi ? `đòn bẩy LTV ${maxLtv}%` : `${maxLtv}% LTV leverage`);
  const trigs = ir.legs.filter((l): l is ConditionalTriggerLeg => l.kind === "conditional-trigger");
  const trigNote = trigs.length > 0 ? ` (${trigs.slice(0, 2).map((tr) => formatTriggerBrief(tr, trigs.length === 1, baseEval.values, isVi)).join("; ")})` : "";
  const s1 = isVi
    ? `Mô phỏng ${capDisplay} kỳ hạn ${days} ngày (${levLabel}): ${legParts.join(" + ") || primary.symbol}${trigNote}.`
    : `Modeled a ${capDisplay} ${days}d strategy (${levLabel}): ${legParts.join(" + ") || primary.symbol}${trigNote}.`;

  const [basePnl, baseRoi] = [baseEval.computed.netPnlUsd ?? 0, baseEval.computed.netRoiPct ?? 0];
  const [crashPnl, crashRoi] = [crashEval.computed.netPnlUsd ?? 0, crashEval.computed.netRoiPct ?? 0];
  const crashHodl = crashEval.computed.hodlPnlUsd ?? capUsd * (shockMin / 100);
  const diffVsHodl = crashPnl - crashHodl;
  const [hodlStr, diffStr] = [formatGenUiValue(crashHodl, "usd_signed"), formatGenUiValue(Math.abs(diffVsHodl), "usd")];
  const vsSpot = diffVsHodl > 0.5
    ? crashPnl < 0
      ? (isVi ? `giảm lỗ ${diffStr} so với giữ 100% Spot ${primary.symbol} (${hodlStr})` : `saving ${diffStr} vs holding 100% ${primary.symbol} Spot (${hodlStr})`)
      : (isVi ? `tốt hơn ${diffStr} so với giữ 100% Spot ${primary.symbol} (${hodlStr})` : `beating 100% ${primary.symbol} Spot (${hodlStr}) by ${diffStr}`)
    : diffVsHodl < -0.5
      ? (isVi ? `lỗ thêm ${diffStr} so với giữ 100% Spot ${primary.symbol} (${hodlStr})` : `losing ${diffStr} more than 100% ${primary.symbol} Spot (${hodlStr})`)
      : (isVi ? `tương đương giữ 100% Spot ${primary.symbol} (${hodlStr})` : `matching 100% ${primary.symbol} Spot (${hodlStr})`);
  const econNote = economicFindings.length > 0
    ? (isVi ? ` Lưu ý kinh tế: ${economicFindings.slice(0, 2).map((f) => formatFindingBrief(f, true)).join("; ")}.` : ` Economic notice: ${economicFindings.slice(0, 2).map((f) => formatFindingBrief(f, false)).join("; ")}.`)
    : "";
  const s2 = isVi
    ? `Đi ngang (0%): ${basePnl < -0.005 ? "kết quả ròng" : "lãi dự kiến"} ${formatGenUiValue(basePnl, "usd_signed")} (${formatGenUiValue(baseRoi, "pct_signed")}); kịch bản sập ${shockMin}%: ${formatGenUiValue(crashPnl, "usd_signed")} (${formatGenUiValue(crashRoi, "pct_signed")}), ${vsSpot}.${econNote}`
    : `Flat market (0%): projected ${formatGenUiValue(basePnl, "usd_signed")} (${formatGenUiValue(baseRoi, "pct_signed")}); at ${shockMin}% crash: ${formatGenUiValue(crashPnl, "usd_signed")} (${formatGenUiValue(crashRoi, "pct_signed")}), ${vsSpot}.${econNote}`;

  const risk = borrows.length
    ? (isVi ? "Giá giảm có thể dẫn đến thanh lý. Hãy kiểm tra ngưỡng và lãi suất giả định." : "Falling prices can trigger liquidation. Check the assumed threshold and rates.")
    : ir.mode === "token-audit"
      ? (isVi ? "Báo giá mua chưa xác nhận được đường bán lại." : "A buy quote leaves the exit route unconfirmed.")
      : "";
  const assumptions = compiledSpec.inputs.filter(i => i.key.toLowerCase().includes("apr") || i.key.toLowerCase().includes("apy")).map(i => `${i.label} ${i.defaultValue}%`);
  for (const b of borrows) {
    const col = ir.legs.find(l => l.id === b.collateralLegId);
    if (col) assumptions.push(`${isVi ? "Ngưỡng thanh lý" : "Liquidation threshold"} ${modeledThreshold(b, getLegPrimaryAsset(col))}%`);
  }
  const assumptionsNote = assumptions.length ? (isVi ? "Giả định · " : "Assumptions · ") + assumptions.join(" · ") : "";
  return [s1, assumptionsNote, s2, risk, notice].filter(Boolean).join("\n");
}
