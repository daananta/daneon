import type {
  GenUiComputedVar,
  GenUiExecutionEdgeSpec,
  GenUiExecutionStepSpec,
  GenUiInputSpec,
} from "@/lib/genui-engine";
import { WALLET_ROOT_NODE_ID } from "@/lib/execution-graph";
import {
  clampNum,
  collectRepayTermsForSource,
  findLoopingBorrowForCollateral,
  mapLendingProtocol,
  resolveKnownMint,
} from "../formula-helpers";
import type { ConditionalTriggerLeg, ReserveLeg } from "../schema";
import type { CompiledLegFragment, LegCompileContext } from "../types";

export function compileReserveLeg(
  leg: ReserveLeg,
  ctx: LegCompileContext,
): CompiledLegFragment {
  const { ir, isVi, legBudgetVarById, hasWalletFanOut, repayTriggerByBorrowId } = ctx;
  const p = leg.id;
  const budgetVar = legBudgetVarById.get(leg.id) ?? ctx.totalEquityExpr;
  const isLoopedCollateral = Boolean(findLoopingBorrowForCollateral(ir, leg.id));

  // Double-entry accounting: if a conditional repay trigger spends this reserve to pay down a borrow leg,
  // subtract `${borrowId}_repayUsed` from reserve asset value so total equity stays strictly conserved!
  const repayTerms = collectRepayTermsForSource(leg.id, repayTriggerByBorrowId);

  const computed: GenUiComputedVar[] = [
    {
      key: `${p}_val`,
      formula:
        repayTerms.length > 0
          ? `max(${budgetVar} - (${repayTerms.join(" + ")}), 0)`
          : budgetVar,
    },
  ];

  const entryStepId = `step_${p}`;
  const parentFrag =
    leg.funding.source === "leg" ? ctx.compiledById.get(leg.funding.legId) : undefined;
  const parentStepId = parentFrag?.outputStepId;
  const mint = resolveKnownMint(leg.asset);

  const executionSteps: GenUiExecutionStepSpec[] = [
    {
      id: entryStepId,
      protocol: "reserve",
      action: "hold",
      title: isVi
        ? `Giữ dự phòng ${leg.asset}`
        : `Hold ${leg.asset} Reserve`,
      subtitle:
        repayTerms.length > 0
          ? isVi
            ? `Quỹ ${leg.asset} dự phòng trả nợ khẩn cấp khi thị trường giảm sâu`
            : `Standby ${leg.asset} buffer for conditional debt repayment`
          : isVi
            ? `Dự phòng tiền mặt ${leg.asset} ổn định 0% biến động`
            : `Cash buffer in ${leg.asset} with zero price volatility`,
      inputSymbol: leg.asset,
      outputSymbol: leg.asset,
      amountFormula: budgetVar,
      fundingSource: leg.funding.source === "wallet" ? "wallet" : "prior-step",
      ...(parentStepId ? { dependsOnStepId: parentStepId, dependsOnStepIds: [parentStepId] } : {}),
      ...(mint ? { inputMint: mint, outputMint: mint } : {}),
      deepLinkUrl: "https://solscan.io/",
    },
  ];

  const executionEdges: GenUiExecutionEdgeSpec[] = [];
  if (leg.funding.source === "wallet" && hasWalletFanOut) {
    executionEdges.push({
      id: `edge_wallet_${entryStepId}`,
      from: WALLET_ROOT_NODE_ID,
      to: entryStepId,
      kind: "split",
      label: leg.asset,
      amountFormula: budgetVar,
      sharePctFormula: `pct(${budgetVar}, max(${ctx.totalEquityExpr}, 1))`,
    });
  } else if (parentStepId) {
    executionEdges.push({
      id: `edge_${parentStepId}_${entryStepId}`,
      from: parentStepId,
      to: entryStepId,
      kind: "handoff",
      label: parentFrag?.outputSymbol ?? leg.asset,
      amountFormula: budgetVar,
    });
  }

  return {
    legId: leg.id,
    kind: "reserve",
    initialCapitalVar: budgetVar,
    assetValueVar: isLoopedCollateral ? undefined : `${p}_val`,
    entryStepId,
    outputStepId: entryStepId,
    outputSymbol: leg.asset,
    inputs: [],
    computed,
    executionSteps,
    executionEdges,
    breakdownItems: isLoopedCollateral
      ? []
      : [
          {
            label: isVi ? `Dự phòng ${leg.asset}` : `${leg.asset} Reserve`,
            formula: `${p}_val`,
            format: "usd",
            color: "emerald",
          },
        ],
    kpiHighlights: [],
    extraAlerts: [],
    extraGauges: [],
    extraScenarioCols: [],
  };
}

export function compileConditionalTriggerLeg(
  leg: ConditionalTriggerLeg,
  ctx: LegCompileContext,
): CompiledLegFragment {
  const { ir, isVi, compiledById, legBudgetVarById } = ctx;
  const p = leg.id;
  const srcFrag = compiledById.get(leg.sourceLegId);
  const tgtFrag = leg.targetLegId ? compiledById.get(leg.targetLegId) : undefined;
  const srcStepId = srcFrag?.outputStepId;
  const tgtStepId = tgtFrag?.outputStepId;
  const srcBudget = legBudgetVarById.get(leg.sourceLegId) ?? ctx.totalEquityExpr;

  const isSingleTrigger =
    ir.legs.filter((l) => l.kind === "conditional-trigger").length === 1;
  const trigKey = isSingleTrigger ? "triggerPct" : `${p}_trigPct`;
  const trigDefault =
    leg.direction === "drop"
      ? -Math.round(clampNum(Math.abs(leg.triggerPct), 5, 85))
      : Math.round(clampNum(Math.abs(leg.triggerPct), 5, 300));

  const inputs: GenUiInputSpec[] = [];
  const canAddSlider =
    leg.action === "repay" || leg.action === "buy-dip" || ir.mode !== "token-audit";
  const trigExpr = canAddSlider ? trigKey : String(trigDefault);
  if (canAddSlider) {
    inputs.push({
      key: trigKey,
      label:
        leg.direction === "drop"
          ? isVi
            ? `Mốc kích hoạt ${leg.watchAsset} (-%)`
            : `${leg.watchAsset} Trigger Drop (%)`
          : isVi
            ? `Mốc kích hoạt ${leg.watchAsset} (+%)`
            : `${leg.watchAsset} Trigger Rise (%)`,
      kind: "slider",
      min: leg.direction === "drop" ? -80 : 5,
      max: leg.direction === "drop" ? -5 : Math.max(150, trigDefault * 2),
      step: 1,
      defaultValue: trigDefault,
      unit: "%",
    });
  }

  const cmpOp = leg.direction === "drop" ? "<=" : ">=";
  const condFormula = `shockPct ${cmpOp} ${trigExpr}`;
  const signedLabel = canAddSlider
    ? leg.direction === "drop"
      ? `${leg.watchAsset} {{${trigKey}}}%`
      : `${leg.watchAsset} +{{${trigKey}}}%`
    : leg.direction === "drop"
      ? `${leg.watchAsset} ${trigDefault}%`
      : `${leg.watchAsset} +${Math.abs(trigDefault)}%`;

  const stepId = `step_${p}`;
  const executionSteps: GenUiExecutionStepSpec[] = [];
  const executionEdges: GenUiExecutionEdgeSpec[] = [];
  const extraAlerts: CompiledLegFragment["extraAlerts"] = [];

  const deps: string[] = [];
  if (srcStepId) deps.push(srcStepId);
  if (tgtStepId && tgtStepId !== srcStepId) deps.push(tgtStepId);

  if (leg.action === "repay") {
    const targetBorrow = ir.legs.find((l) => l.id === leg.targetLegId && l.kind === "borrow");
    const proto = mapLendingProtocol(targetBorrow?.kind === "borrow" ? targetBorrow.protocol : "kamino");
    const repayAmtFormula = leg.targetLegId
      ? `min(${srcBudget}, ${leg.targetLegId}_debtGross)`
      : srcBudget;
    executionSteps.push({
      id: stepId,
      protocol: proto.execProtocol,
      action: "repay",
      title: isVi
        ? `Trả nợ ${proto.label} khi ${signedLabel}`
        : `Repay ${proto.label} Debt at ${signedLabel}`,
      subtitle: isVi
        ? `Kích hoạt khi ${signedLabel} — dùng ${srcFrag?.outputSymbol ?? "USDC"} hạ LTV`
        : `Triggers at ${signedLabel} — deploy ${srcFrag?.outputSymbol ?? "USDC"} to lower LTV`,
      inputSymbol: srcFrag?.outputSymbol ?? "USDC",
      outputSymbol: srcFrag?.outputSymbol ?? "USDC",
      amountFormula: repayAmtFormula,
      conditionFormula: condFormula,
      fundingSource: "prior-step",
      ...(deps.length > 0 ? { dependsOnStepId: deps[0], dependsOnStepIds: deps } : {}),
      deepLinkUrl: proto.deepLinkUrl,
    });
    if (srcStepId) {
      executionEdges.push({
        id: `edge_cond_${srcStepId}_${stepId}`,
        from: srcStepId,
        to: stepId,
        kind: "conditional",
        label: isVi ? "Trả nợ" : "Repay",
        conditionLabel: signedLabel,
        amountFormula: repayAmtFormula,
      });
    }
    if (tgtStepId && tgtStepId !== srcStepId) {
      executionEdges.push({
        id: `edge_cond_${tgtStepId}_${stepId}`,
        from: tgtStepId,
        to: stepId,
        kind: "conditional",
        label: isVi ? "Bảo vệ LTV" : "Guard LTV",
        conditionLabel: signedLabel,
      });
    }
    extraAlerts.push({
      type: "alert",
      conditionFormula: condFormula,
      severity: "info",
      title: isVi ? "Kích hoạt trả nợ tự động" : "Conditional Repay Armed",
      message: isVi
        ? `${leg.watchAsset} chạm mốc ${signedLabel} — quỹ dự phòng tự động trả nợ hạ rủi ro thanh lý.`
        : `${leg.watchAsset} hit ${signedLabel} — reserve buffer automatically repays debt to protect Health Factor.`,
    });
  } else if (leg.action === "take-profit" || leg.action === "stop-loss") {
    const isTp = leg.action === "take-profit";
    const sellAsset = srcFrag?.outputSymbol ?? leg.watchAsset;
    const sellMint = resolveKnownMint(sellAsset);
    const amtExpr = `${srcBudget} * max(1 + (${trigExpr} / 100), 0.05)`;
    executionSteps.push({
      id: stepId,
      protocol: "jupiter",
      action: "swap",
      title: isTp
        ? isVi
          ? `Chốt lời ${sellAsset} → USDC (${signedLabel})`
          : `Take-Profit ${sellAsset} → USDC (${signedLabel})`
        : isVi
          ? `Cắt lỗ ${sellAsset} → USDC (${signedLabel})`
          : `Stop-Loss ${sellAsset} → USDC (${signedLabel})`,
      subtitle: isTp
        ? isVi
          ? `Tự động khóa lợi nhuận về USDC`
          : `Automatically lock in profits to USDC`
        : isVi
          ? `Tự động thoát về USDC giới hạn rủi ro`
          : `Automatically exit to USDC to cap loss`,
      inputSymbol: sellAsset,
      outputSymbol: "USDC",
      amountFormula: amtExpr,
      conditionFormula: condFormula,
      fundingSource: "prior-step",
      ...(srcStepId ? { dependsOnStepId: srcStepId, dependsOnStepIds: [srcStepId] } : {}),
      ...(sellMint ? { inputMint: sellMint } : {}),
      deepLinkUrl: "https://jup.ag/limit",
    });
    if (srcStepId) {
      executionEdges.push({
        id: `edge_cond_${srcStepId}_${stepId}`,
        from: srcStepId,
        to: stepId,
        kind: "conditional",
        label: isTp ? "TP" : "SL",
        conditionLabel: signedLabel,
        amountFormula: amtExpr,
      });
    }
  } else {
    // buy-dip
    const buyMint = resolveKnownMint(leg.watchAsset);
    executionSteps.push({
      id: stepId,
      protocol: "jupiter",
      action: "swap",
      title: isVi
        ? `Bắt đáy ${leg.watchAsset} khi ${signedLabel}`
        : `Buy Dip ${leg.watchAsset} at ${signedLabel}`,
      subtitle: isVi
        ? `Giải ngân dự phòng mua ${leg.watchAsset} tại vùng chiết khấu`
        : `Deploy reserve into ${leg.watchAsset} on dip trigger`,
      inputSymbol: srcFrag?.outputSymbol ?? "USDC",
      outputSymbol: leg.watchAsset,
      amountFormula: srcBudget,
      conditionFormula: condFormula,
      fundingSource: "prior-step",
      ...(srcStepId ? { dependsOnStepId: srcStepId, dependsOnStepIds: [srcStepId] } : {}),
      ...(buyMint ? { outputMint: buyMint } : {}),
      deepLinkUrl: "https://jup.ag/limit",
    });
    if (srcStepId) {
      executionEdges.push({
        id: `edge_cond_${srcStepId}_${stepId}`,
        from: srcStepId,
        to: stepId,
        kind: "conditional",
        label: isVi ? "Bắt đáy" : "Buy Dip",
        conditionLabel: signedLabel,
        amountFormula: srcBudget,
      });
    }
  }

  return {
    legId: leg.id,
    kind: "conditional-trigger",
    entryStepId: stepId,
    outputStepId: stepId,
    inputs,
    computed: [],
    executionSteps,
    executionEdges,
    breakdownItems: [],
    kpiHighlights: [],
    extraAlerts,
    extraGauges: [],
    extraScenarioCols: [],
  };
}
