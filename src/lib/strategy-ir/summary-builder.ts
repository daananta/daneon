import { buildGenUiMarketContext, evaluateGenUiApp, formatGenUiValue, type GenUiAppSpec } from "@/lib/genui-engine";
import { isGoldRwaAsset, isStableAsset } from "./assets";
import { clampNum, mapLendingProtocol } from "./formula-helpers";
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
  if (trig.action === "repay") return isVi ? `tự động trả nợ tại ${pct}` : `auto-repay at ${pct}`;
  if (trig.action === "buy-dip") return isVi ? `tự động mua bắt đáy tại ${pct}` : `auto buy-dip at ${pct}`;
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

function isDefensiveLeg(leg: StrategyLeg): boolean {
  return leg.kind === "reserve" || (leg.kind === "supply" && isStableAsset(leg.asset)) || (leg.kind === "spot" && (isGoldRwaAsset(leg.asset) || isStableAsset(leg.asset)));
}

/** Pure AST-grounded advisory summary (< 150 LOC, 0 Regex, 0 LLM calls) evaluated at 0% and shockMin. */
export function buildAstGroundedReplySummary(
  ir: StrategyIR, compiledSpec: GenUiAppSpec, primary: PrimaryAssetBinding,
  economicFindings: EconomicInvariantFinding[] = [], locale?: "vi" | "en",
): string {
  const isVi = (locale ?? ir.locale) === "vi";
  const baseCtx = buildGenUiMarketContext(primary.pool);
  const marketCtx = !primary.pool && Number.isFinite(primary.priceUsd) && primary.priceUsd > 0
    ? { ...baseCtx, spotPrice: primary.priceUsd, price: primary.priceUsd }
    : baseCtx;
  const shockInput = compiledSpec.inputs.find((i) => i.key === "shockPct");
  const shockMin = shockInput ? shockInput.min : Math.round(clampNum(ir.shockRange.minPct, -90, -10));
  const baseEval = evaluateGenUiApp(compiledSpec, shockInput ? { shockPct: 0 } : undefined, marketCtx);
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
    return isVi
      ? `Đã dựng bàn 3 phương án 0x cho ${formatGenUiValue(capUsd, "usd")} (${days} ngày), gói Cân bằng chia ${lpW}% LP ${primary.symbol} + ${goldW}% ${goldLabel} + ${usdcW}% USDC. Kỳ vọng đi ngang ${yldStr}; kịch bản sập ${crashPct}% ${lossVi}, giảm lỗ ${savedStr} so với giữ 100% Spot ${primary.symbol} (${formatGenUiValue(hodlLoss, "usd_signed")}). Kéo thanh trượt vốn, trần lỗ và tỷ lệ vàng bên trái để tối ưu lại tức thì.`
      : `Built a 3-option unleveraged (0x) desk for ${formatGenUiValue(capUsd, "usd")} (${days}d), with Balanced split at ${lpW}% ${primary.symbol} LP + ${goldW}% ${goldLabel} + ${usdcW}% USDC. Flat-market yield is ${yldStr}; at ${crashPct}% crash loss is ${formatGenUiValue(lossVal, "usd_signed")}, saving ${savedStr} vs holding 100% ${primary.symbol} Spot (${formatGenUiValue(hodlLoss, "usd_signed")}). Drag the capital, max-loss cap, and gold-shield sliders on the left to re-optimize live.`;
  }

  const crashEval = evaluateGenUiApp(compiledSpec, shockInput ? { shockPct: shockMin } : undefined, marketCtx);
  const capUsd = Math.max(0, baseEval.computed.capitalUsd ?? baseEval.values.capitalUsd ?? ir.capital.amount ?? 0);
  const qtyVal = baseEval.values.capitalQty ?? ir.capital.amount;
  const capDisplay = ir.capital.denomination === "token" && !isStableAsset(ir.capital.symbol)
    ? `${qtyVal.toLocaleString("en-US")} ${ir.capital.symbol} (~${formatGenUiValue(capUsd, "usd")})`
    : formatGenUiValue(capUsd, "usd");
  const walletLegs = ir.legs.filter((l): l is Exclude<StrategyLeg, BorrowLeg | ConditionalTriggerLeg> => l.kind !== "borrow" && l.kind !== "conditional-trigger" && l.funding.source === "wallet");
  const borrows = ir.legs.filter((l): l is BorrowLeg => l.kind === "borrow");
  const singleBor = borrows.length === 1;
  let defensivePct = 0;
  const legParts = walletLegs.map((leg) => {
    const effW = baseEval.computed[`effW_${leg.id}`];
    const w = Math.round(Number.isFinite(effW) ? effW : leg.funding.source === "wallet" ? leg.funding.weightPct : 100);
    if (isDefensiveLeg(leg)) defensivePct += w;
    const desc = describeLeg(leg, ir.legs, baseEval.values, singleBor, isVi);
    return walletLegs.length >= 2 ? `${w}% ${desc}` : desc;
  });
  const evalBorrows = borrows.map((b) => evalBorrowParams(b, singleBor, baseEval.values));
  const [maxLoop, maxLtv] = [evalBorrows.reduce((m, b) => Math.max(m, b.loops), 1), evalBorrows.reduce((m, b) => Math.max(m, b.ltv), 0)];
  const levLabel = borrows.length === 0 ? (isVi ? "không đòn bẩy 0x" : "unleveraged 0x")
    : maxLoop >= 2 ? (isVi ? `đòn bẩy Lặp ×${maxLoop} (LTV ${maxLtv}%)` : `Loop ×${maxLoop} (${maxLtv}% LTV)`)
      : (isVi ? `đòn bẩy LTV ${maxLtv}%` : `${maxLtv}% LTV leverage`);
  const trigs = ir.legs.filter((l): l is ConditionalTriggerLeg => l.kind === "conditional-trigger");
  const trigNote = trigs.length > 0 ? ` (${trigs.slice(0, 2).map((tr) => formatTriggerBrief(tr, trigs.length === 1, baseEval.values, isVi)).join("; ")})` : "";
  const s1 = isVi
    ? `Đã dựng cơ cấu ${capDisplay} kỳ hạn ${days} ngày (${levLabel}): ${legParts.join(" + ") || primary.symbol}${trigNote}.`
    : `Built a ${capDisplay} ${days}d strategy (${levLabel}): ${legParts.join(" + ") || primary.symbol}${trigNote}.`;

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

  const s3 = economicFindings.length > 0
    ? (isVi ? "Điều chỉnh thanh trượt tỷ trọng/LTV bên trái để giảm xung đột, hoặc tách giao thức gửi / dùng trực tiếp vốn nhàn rỗi." : "Adjust the weight or LTV sliders on the left to reduce carry drag, or split protocols / deploy idle capital directly.")
    : borrows.length > 0
      ? (isVi ? "Kéo thanh trượt LTV và sốc giá bên trái để kiểm tra vùng thanh lý, hoặc bổ sung dự phòng USDC / mốc tự động trả nợ." : "Drag the LTV and shock sliders on the left to stress-test liquidation risk, or add a USDC reserve / auto-repay trigger.")
      : defensivePct < 30
        ? (isVi ? "Kéo các thanh trượt bên trái để tinh chỉnh biên độ/sốc giá, hoặc yêu cầu thêm khiên phòng thủ USDC/PAXG hay đặt trần lỗ tối đa ($)." : "Drag the sliders on the left to tune range and shocks, or ask to add a USDC/PAXG defensive shield or a strict max-loss cap ($).")
        : (isVi ? "Kéo thanh trượt tỷ trọng, biên độ và sốc giá bên trái để tinh chỉnh tức thì, hoặc yêu cầu đặt trần lỗ tối đa ($) nếu muốn khóa rủi ro chặt hơn." : "Drag the weight, range, and shock sliders on the left to compare scenarios live, or ask for a hard max-loss cap ($) for tighter downside control.");

  return `${s1} ${s2} ${s3}`;
}
