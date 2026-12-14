import { retainedFraction } from "../allocation";
import type {
  GenUiComputedVar,
  GenUiExecutionEdgeSpec,
  GenUiExecutionStepSpec,
  GenUiInputSpec,
} from "@/lib/genui-engine";
import {
  assetShockMultiplierFormula,
  clampNum,
  mapLendingProtocol,
  resolveAssetPriceExpr,
  resolveBorrowDescendantBudgetExpr,
  resolveKnownMint,
  underlyingOf,
  modeledThreshold,
} from "../formula-helpers";
import { stakingReturnExpr } from "./stake";
import type { BorrowLeg } from "../schema";
import type { CompiledLegFragment, LegCompileContext } from "../types";
import { getLegPrimaryAsset, isStableAsset } from "../validator";

/**
 * Isolated collateralized borrow (`kind: "borrow"`).
 * Supports single-step borrow (`loopIterations === 1`) and recursive yield looping
 * (`loopIterations >= 2`) via exact geometric series `M_col = (1 - r^(N+1)) / (1 - r)`,
 * `M_debt = M_col - 1` (preserving exact `NetEquity(t=0) === E0`).
 */
export function compileBorrowLeg(
  leg: BorrowLeg,
  ctx: LegCompileContext,
): CompiledLegFragment {
  const { ir, isVi, primary, poolBySymbol, compiledById, horizonVar, repayTriggerByBorrowId, downstreamShareByLegId } = ctx;
  const p = leg.id;
  const colLeg = ir.legs.find((l) => l.id === leg.collateralLegId);
  const colFrag = compiledById.get(leg.collateralLegId);
  const colAsset = colLeg ? getLegPrimaryAsset(colLeg) : "SOL";
  const colCapExpr = ctx.legRetainedBudgetVarById.get(leg.collateralLegId) ?? colFrag?.initialCapitalVar ?? ctx.totalEquityExpr;
  const colValExpr = colFrag?.assetValueVar ?? `${colCapExpr} * shockRatio`;
  const proto = mapLendingProtocol(leg.protocol);

  const isSingleBorrow = ir.legs.filter((l) => l.kind === "borrow").length === 1;
  const ltvKey = isSingleBorrow ? "ltvPct" : `${p}_ltvPct`;
  const aprKey = isSingleBorrow ? "borrowAprPct" : `${p}_borrowAprPct`;
  const liqThresh = modeledThreshold(leg, colAsset);
  const safeCeiling = liqThresh > 10 ? Math.floor(liqThresh - 5) : Math.max(1, Math.floor(liqThresh - 1));
  const ltvMax = Math.max(1, Math.min(85, safeCeiling));
  const ltvDefault = Math.min(ltvMax, Math.max(1, Math.round(leg.ltvPct)));
  const borrowAprDefault = Number(clampNum(leg.borrowAprPct ?? 8, 0, 40).toFixed(1));
  const borrowAprMax = Math.max(35, Math.ceil(borrowAprDefault / 5) * 5);
  const loopIter = leg.loopIterations ?? 1;
  const isLoop = loopIter >= 2;
  const samePriceAxis = !isStableAsset(leg.borrowAsset) && underlyingOf(leg.borrowAsset) === underlyingOf(colAsset);

  const inputs: GenUiInputSpec[] = [
    {
      key: ltvKey,
      label: isVi ? `Tỷ lệ vay LTV (${proto.label})` : `${proto.label} Borrow LTV (%)`,
      kind: "slider",
      min: 0,
      max: ltvMax,
      step: 1,
      defaultValue: ltvDefault,
      unit: "%", tier: "core",
    },
    {
      key: aprKey,
      label: isVi ? `Lãi vay ${leg.borrowAsset} (%)` : `${leg.borrowAsset} Borrow APR (%)`,
      kind: "slider",
      min: 0,
      max: borrowAprMax,
      step: 0.5,
      defaultValue: borrowAprDefault,
      unit: "%", tier: "advanced",
    },
  ];

  const computed: GenUiComputedVar[] = [];
  const kpiHighlights: CompiledLegFragment["kpiHighlights"] = [];
  const breakdownItems: CompiledLegFragment["breakdownItems"] = [];
  let assetValueVar: string | undefined;
  let yieldIncomeVar: string | undefined;
  let leverageMultiplierVar: string | undefined;

  const repayInfo = repayTriggerByBorrowId.get(leg.id);
  const borrowMultExpr = assetShockMultiplierFormula(leg.borrowAsset, primary.symbol);
  const colMultExpr = assetShockMultiplierFormula(colAsset, primary.symbol);
  // A stake projection starts with SOL quantity. A held LST has its own market price.
  const priceAxis = colLeg?.kind === "stake" ? colLeg.inputAsset : colAsset;
  const colPriceExpr = resolveAssetPriceExpr(priceAxis, primary, poolBySymbol, ctx.now);
  // Hold the debt asset price fixed at the current scenario. Project collateral
  // units and debt to the same horizon as HF, including any modeled repayment.
  const liquidationAtHorizon = (collateralValue: string) => samePriceAxis ? "0"
    : `safeDiv(${colPriceExpr} * ${colMultExpr} * ${p}_debt, (${collateralValue}) * (${liqThresh} / 100))`;
  const loopKey = isSingleBorrow ? "loopCount" : `${p}_loops`;

  const pushRepayAndDebt = () => {
    if (repayInfo) {
      const borDesc = resolveBorrowDescendantBudgetExpr(ir, repayInfo.reserveLegId, downstreamShareByLegId);
      const rawBudget = ctx.legRetainedBudgetVarById.get(repayInfo.reserveLegId) ?? ctx.legBudgetVarById.get(repayInfo.reserveLegId) ?? borDesc?.expr ?? "0";
      const srcLeg = ir.legs.find((l) => l.id === repayInfo.reserveLegId);
      const isAuditSpotSrc = srcLeg?.kind === "spot" && ir.mode === "token-audit" && ir.legs.filter((l) => l.kind === "spot").length === 1;
      const resBudget = isAuditSpotSrc ? `max(${rawBudget} - ${rawBudget} * (slippagePct / 100), 0)` : rawBudget;
      const srcMult = srcLeg ? assetShockMultiplierFormula(getLegPrimaryAsset(srcLeg), primary.symbol) : "1";
      const grossAvail = srcMult === "1" ? resBudget : `(${resBudget} * ${srcMult})`;
      const availExpr =
        repayInfo.priorRepayVars.length > 0
          ? `max(${grossAvail} - (${repayInfo.priorRepayVars.join(" + ")}), 0)`
          : grossAvail;
      const cmpOp = repayInfo.direction === "rise" ? ">=" : "<=";
      computed.push(
        { key: `${p}_repayUsed`, formula: `if(shockPct ${cmpOp} ${repayInfo.triggerVar}, min(${availExpr}, ${p}_debtGross), 0)` },
        { key: `${p}_debt`, formula: `max(${p}_debtGross - ${p}_repayUsed, 0)` },
      );
    } else {
      computed.push({ key: `${p}_debt`, formula: `${p}_debtGross` });
    }
  };

  if (isLoop) {
    inputs.push({
      key: loopKey,
      label: isVi ? "Số vòng lặp (Loop)" : "Loop Iterations",
      kind: "slider",
      min: 1,
      max: Math.max(6, loopIter),
      step: 1,
      defaultValue: loopIter,
      unit: "x", tier: "core",
    });
    const colYieldRateKey =
      colLeg?.kind === "stake"
        ? ir.legs.filter((l) => l.kind === "stake").length === 1
          ? "stakeApyPct"
          : `${colLeg.id}_apyPct`
        : colLeg?.kind === "supply"
          ? ir.legs.filter((l) => l.kind === "supply").length === 1
            ? "supplyAprPct"
            : `${colLeg.id}_aprPct`
          : "0";

    const periodicReturn = colLeg?.kind === "stake"
      ? stakingReturnExpr(colYieldRateKey, horizonVar)
      : `(${colYieldRateKey} / 100) * (${horizonVar} / 365)`;
    computed.push(
      { key: `${p}_r`, formula: `clamp(${ltvKey} / 100, 0, 0.92)` },
      { key: `${p}_levMult`, formula: `if(${p}_r <= 0.0001, 1, safeDiv(1 - pow(${p}_r, ${loopKey} + 1), max(1 - ${p}_r, 0.05)))` },
      { key: `${p}_debtMult`, formula: `max(${p}_levMult - 1, 0)` },
      { key: `${p}_colGross0`, formula: `${colCapExpr} * ${p}_levMult` },
      { key: `${p}_debt0`, formula: `${colCapExpr} * ${p}_debtMult` },
      { key: `${p}_colYield`, formula: `${p}_colGross0 * ${colMultExpr} * ${periodicReturn}` },
      { key: `${p}_colVal`, formula: `${p}_colGross0 * ${colMultExpr} + ${p}_colYield` },
      { key: `${p}_interest`, formula: `${p}_debt0 * ${borrowMultExpr} * (${aprKey} / 100) * (${horizonVar} / 365)` },
      { key: `${p}_debtGross`, formula: `${p}_debt0 * ${borrowMultExpr} + ${p}_interest` },
    );
    pushRepayAndDebt();
    computed.push(
      { key: `${p}_effLtvPct`, formula: `pct(${p}_debtMult, max(${p}_levMult, 1))` },
      { key: `${p}_liq`, formula: liquidationAtHorizon(`${p}_colVal`) },
      { key: `${p}_hf`, formula: `if(${p}_debt <= 0.01, 9.99, clamp(safeDiv(${p}_colVal * (${liqThresh} / 100), max(${p}_debt, 0.01)), 0, 9.99))` },
    );

    assetValueVar = `${p}_colVal`;
    yieldIncomeVar = `${p}_colYield`;
    leverageMultiplierVar = `${p}_levMult`;

    kpiHighlights.push(
      { label: isVi ? "Đòn bẩy cộng dồn" : "Effective Leverage", formula: `${p}_levMult`, format: "number", positiveWhen: "neutral" },
      { label: isVi ? "LTV hiệu dụng (%)" : "Effective LTV (%)", formula: `${p}_effLtvPct`, format: "pct", positiveWhen: "neutral" },
      { label: isVi ? "Hệ số sức khỏe (HF)" : "Health Factor", formula: `${p}_hf`, format: "number", positiveWhen: "gt0" },
    );
    if (!samePriceAxis) {
      kpiHighlights.push({
        label: isVi ? `Giá thanh lý (${priceAxis})` : `Liquidation Price (${priceAxis})`,
        formula: `${p}_liq`,
        format: "price",
        positiveWhen: "neutral",
      });
    }
    breakdownItems.push(
      { label: isVi ? `Thế chấp cộng dồn (×N)` : `Looped Collateral (${colAsset})`, formula: `${p}_colVal`, format: "usd", color: "violet" },
      { label: isVi ? `Nợ vay cộng dồn (${leg.borrowAsset})` : `Looped Debt (${leg.borrowAsset})`, formula: `-${p}_debt`, format: "usd_signed", color: "rose" },
    );
  } else {
    const allocatedSharePct = downstreamShareByLegId.get(leg.id) ?? 0;
    const unspentFrac = retainedFraction(allocatedSharePct);
    computed.push(
      { key: `${p}_debt0`, formula: `${colCapExpr} * (${ltvKey} / 100)` },
      { key: `${p}_interest`, formula: `${p}_debt0 * ${borrowMultExpr} * (${aprKey} / 100) * (${horizonVar} / 365)` },
      { key: `${p}_debtGross`, formula: `${p}_debt0 * ${borrowMultExpr} + ${p}_interest` },
    );
    pushRepayAndDebt();
    computed.push(
      { key: `${p}_liq`, formula: liquidationAtHorizon(colValExpr) },
      { key: `${p}_hf`, formula: `if(${p}_debt <= 0.01, 9.99, clamp(safeDiv(${colValExpr} * (${liqThresh} / 100), max(${p}_debt, 0.01)), 0, 9.99))` },
    );
    if (unspentFrac !== "0") {
      const cashFormula =
        unspentFrac === "1"
          ? `${p}_debt0 * ${borrowMultExpr}`
          : `${p}_debt0 * ${unspentFrac} * ${borrowMultExpr}`;
      computed.push({ key: `${p}_cashHeld`, formula: cashFormula });
      assetValueVar = `${p}_cashHeld`;
    }
    kpiHighlights.push(
      { label: isVi ? `Thanh lý cuối kỳ ${proto.label} (${priceAxis})` : `${proto.label} Est. Liq. at Horizon (${priceAxis})`, formula: `${p}_liq`, format: "price", positiveWhen: "neutral" },
      { label: isVi ? "Chi phí lãi vay" : "Borrow Interest", formula: `-${p}_interest`, format: "usd_signed", positiveWhen: "gt0" },
      { label: isVi ? "Hệ số sức khỏe (HF)" : "Health Factor", formula: `${p}_hf`, format: "number", positiveWhen: "gt0" },
    );
    breakdownItems.push({
      label: isVi ? `Nợ vay ${proto.label} (${leg.borrowAsset})` : `${proto.label} Debt (${leg.borrowAsset})`,
      formula: `-${p}_debt`,
      format: "usd_signed",
      color: "rose",
    });
  }

  const entryStepId = `step_${p}`;
  const colStepId = colFrag?.outputStepId;
  const resolveMint = ctx.resolveMint ?? resolveKnownMint;
  const colMint = resolveMint(colAsset);
  const borrowMint = resolveMint(leg.borrowAsset);

  const executionSteps: GenUiExecutionStepSpec[] = [
    {
      id: entryStepId,
      protocol: proto.execProtocol,
      action: "borrow",
      title: isLoop
        ? isVi
          ? `Vay ${leg.borrowAsset} ${proto.label} (Lặp ×{{${loopKey}}})`
          : `Borrow ${leg.borrowAsset} on ${proto.label} (Loop ×{{${loopKey}}})`
        : isVi
          ? `Thế chấp ${colAsset} vay ${leg.borrowAsset}`
          : `Collateralize ${colAsset} → Borrow ${leg.borrowAsset}`,
      subtitle: isLoop
        ? isVi
          ? `Lặp đòn bẩy {{${loopKey}}} vòng tại LTV {{${ltvKey}}}% · Lãi {{${aprKey}}}%/năm`
          : `Recursive ×{{${loopKey}}} loop at {{${ltvKey}}}% LTV · {{${aprKey}}}% APR`
        : isVi
          ? `Thế chấp ${proto.label}, vay LTV {{${ltvKey}}}% · Ngưỡng thanh lý ${liqThresh}%`
          : `Isolated borrow on ${proto.label} at {{${ltvKey}}}% LTV · Liq. threshold ${liqThresh}%`,
      inputSymbol: colAsset,
      outputSymbol: leg.borrowAsset,
      amountFormula: `${p}_debt0`,
      collateralAmountFormula: isLoop ? `${p}_colGross0` : colCapExpr,
      collateralSymbol: colAsset,
      fundingSource: colStepId ? "prior-step" : "wallet",
      ...(colStepId ? { dependsOnStepId: colStepId, dependsOnStepIds: [colStepId] } : {}),
      ...(isLoop ? { loopIterations: loopIter } : {}),
      ...(colMint ? { inputMint: colMint } : {}),
      ...(borrowMint ? { outputMint: borrowMint } : {}),
      deepLinkUrl: proto.deepLinkUrl,
    },
  ];

  const executionEdges: GenUiExecutionEdgeSpec[] = [];
  if (colStepId) {
    executionEdges.push({
      id: `edge_${colStepId}_${entryStepId}`,
      from: colStepId,
      to: entryStepId,
      kind: "handoff",
      label: colAsset,
      amountFormula: colCapExpr,
    });
    if (isLoop) {
      executionEdges.push({
        id: `edge_loop_${entryStepId}_${colStepId}`,
        from: entryStepId,
        to: colStepId,
        kind: "loop-back",
        label: isVi ? `Lặp ×{{${loopKey}}}` : `Loop ×{{${loopKey}}}`,
        amountFormula: `${p}_debt0`,
      });
    }
  }

  return {
    legId: leg.id,
    kind: "borrow",
    initialCapitalVar: `${p}_debt0`,
    assetValueVar,
    debtValueVar: `${p}_debt`,
    yieldIncomeVar,
    interestCostVar: `${p}_interest`,
    liqPriceVar: samePriceAxis ? undefined : `${p}_liq`,
    healthFactorVar: `${p}_hf`,
    leverageMultiplierVar,
    entryStepId,
    outputStepId: entryStepId,
    outputSymbol: leg.borrowAsset,
    producedAsset: leg.borrowAsset,
    producedCustody: "wallet",
    stepContracts: {
      [entryStepId]: {
        requiredAsset: colAsset,
        requiredCustody: "wallet",
        acceptedSupplyProtocol: leg.protocol,
        producedAsset: leg.borrowAsset,
        producedCustody: "wallet",
        legId: leg.id,
        budgetFormula: colCapExpr,
      },
    },
    inputs,
    computed,
    executionSteps,
    executionEdges,
    breakdownItems,
    kpiHighlights,
    extraAlerts: [
      {
        type: "alert",
        conditionFormula: `${p}_hf < 1.15 && ${p}_debt > 1`,
        severity: "danger",
        title: isVi ? "Cảnh báo rủi ro thanh lý" : "Liquidation Risk Alert",
        message: isVi
          ? `Hệ số sức khỏe (HF) < 1.15 trên ${proto.label} — cân nhắc hạ LTV hoặc tăng dự phòng ${leg.borrowAsset} trả nợ.`
          : `Health Factor < 1.15 on ${proto.label} — reduce LTV or keep ${leg.borrowAsset} repay buffer.`,
        metricFormula: `${p}_hf`,
        metricFormat: "number",
      },
    ],
    extraGauges: [
      {
        type: "gauge",
        label: isVi ? `Hệ số sức khỏe (${proto.label})` : `${proto.label} Health Factor`,
        valueFormula: `${p}_hf`,
        min: 0.8,
        max: 3,
        warnAt: 1.5,
        dangerAt: 1.15,
        invertDanger: true,
        format: "number",
        caption: isVi
          ? `Ngưỡng thanh lý ${liqThresh}% · Thanh lý khi HF ≤ 1.0`
          : `Liquidation threshold ${liqThresh}% · Liquidated at HF ≤ 1.0`,
      },
    ],
    extraScenarioCols: [{ label: isVi ? "Hệ số HF" : "Health Factor", formula: `${p}_hf`, format: "number" }],
    ...(!samePriceAxis
      ? {
          chartRefX: {
            formula: `pct(${p}_liq - spotPrice, max(spotPrice, 0.0001))`,
            label: isVi ? "Thanh lý" : "Liq.",
            color: "#ef4444",
          },
        }
      : {}),
  };
}
