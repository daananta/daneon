import type {
  GenUiComputedVar,
  GenUiExecutionEdgeSpec,
  GenUiExecutionStepSpec,
  GenUiInputSpec,
} from "@/lib/genui-engine";
import { WALLET_ROOT_NODE_ID } from "@/lib/execution-graph";
import { resolveWalletAsset, sameOnChainAsset } from "../assets";
import {
  assetShockMultiplierFormula,
  clampNum,
  collectRepayTermsForSource,
  findLoopingBorrowForCollateral,
  mapLendingProtocol,
  resolveKnownMint,
} from "../formula-helpers";
import type { SupplyLeg } from "../schema";
import type { CompiledLegFragment, LegCompileContext } from "../types";

/**
 * Unleveraged lending deposit (`kind: "supply"`).
 * Strictly separated from `borrow`: 0x leverage, 0 debt, 0 liquidation risk.
 */
export function compileSupplyLeg(
  leg: SupplyLeg,
  ctx: LegCompileContext,
): CompiledLegFragment {
  const { ir, isVi, primary, legBudgetVarById, hasWalletFanOut, horizonVar } = ctx;
  const p = leg.id;
  const budgetVar = legBudgetVarById.get(leg.id) ?? ctx.totalEquityExpr;
  const valBudgetVar = ctx.legRetainedBudgetVarById.get(leg.id) ?? budgetVar;
  const proto = mapLendingProtocol(leg.protocol);
  const aprDefault = Number(clampNum(leg.aprPct ?? 6.5, 0, 50).toFixed(1));
  const aprKey =
    ir.legs.filter((l) => l.kind === "supply").length === 1
      ? "supplyAprPct"
      : `${p}_aprPct`;
  const loopingBorrow = findLoopingBorrowForCollateral(ir, leg.id);
  const isLoopedCollateral = Boolean(loopingBorrow);
  const loopIterations = loopingBorrow?.loopIterations ?? 1;

  const inputs: GenUiInputSpec[] = [
    {
      key: aprKey,
      label: isVi
        ? `Lãi gửi ${leg.asset} ${proto.label} (%)`
        : `${proto.label} ${leg.asset} Supply APR (%)`,
      kind: "slider",
      min: 0,
      max: Math.max(30, Math.ceil(aprDefault / 5) * 5),
      step: 0.1,
      defaultValue: aprDefault,
      unit: "%",
      tier: "advanced",
    },
  ];

  const multExpr = assetShockMultiplierFormula(leg.asset, primary.symbol);
  const repayTerms = collectRepayTermsForSource(leg.id, ctx.repayTriggerByBorrowId);
  const grossVal = `${valBudgetVar} * ${multExpr} + ${p}_yield`;
  const computed: GenUiComputedVar[] = [
    {
      key: `${p}_yield`,
      formula: `${valBudgetVar} * ${multExpr} * (${aprKey} / 100) * (${horizonVar} / 365)`,
    },
    {
      key: `${p}_val`,
      formula: repayTerms.length > 0 ? `max(${grossVal} - (${repayTerms.join(" + ")}), 0)` : grossVal,
    },
  ];

  const entryStepId = `step_${p}`;
  const parentFrag =
    leg.funding.source === "leg" ? ctx.compiledById.get(leg.funding.legId) : undefined;
  const parentStepId = parentFrag?.outputStepId;
  const inputMint = (ctx.resolveMint ?? resolveKnownMint)(leg.asset);
  const receiptSymbol = leg.protocol === "kamino" ? `k${leg.asset.toUpperCase()}` : leg.asset;

  const walletTokenQtyExpr =
    leg.funding.source === "wallet" && sameOnChainAsset(leg.asset, ir.capital.symbol)
      ? ctx.walletTokenQtyExprById?.get(leg.id)
      : undefined;

  const executionSteps: GenUiExecutionStepSpec[] = [
    {
      id: entryStepId,
      protocol: proto.execProtocol,
      action: "supply",
      title: isVi
        ? `Gửi ${leg.asset} trên ${proto.label} (0x)`
        : `Supply ${leg.asset} on ${proto.label} (0x)`,
      subtitle: isVi
        ? isLoopedCollateral
          ? `Gửi thế chấp ~{{${aprKey}}}%/năm cho vòng lặp đòn bẩy`
          : `Gửi kiếm lãi thuần ~{{${aprKey}}}%/năm, không vay đòn bẩy`
        : isLoopedCollateral
          ? `Collateral supply (~{{${aprKey}}}% APR) backing recursive loop`
          : `Unleveraged yield deposit (~{{${aprKey}}}% APR), zero borrow`,
      inputSymbol: leg.asset,
      outputSymbol: receiptSymbol,
      amountFormula: budgetVar,
      ...(walletTokenQtyExpr
        ? { tokenAmountFormula: walletTokenQtyExpr, tokenAmountUnit: leg.asset }
        : {}),
      fundingSource:
        leg.funding.source === "wallet"
          ? "wallet"
          : parentFrag?.kind === "borrow"
            ? "borrowed"
            : "prior-step",
      ...(parentStepId ? { dependsOnStepId: parentStepId, dependsOnStepIds: [parentStepId] } : {}),
      ...(isLoopedCollateral ? { loopIterations } : {}),
      ...(inputMint ? { inputMint } : {}),
      deepLinkUrl: proto.deepLinkUrl,
    },
  ];

  const executionEdges: GenUiExecutionEdgeSpec[] = [];
  if (leg.funding.source === "wallet" && hasWalletFanOut) {
    executionEdges.push({
      id: `edge_wallet_${entryStepId}`,
      from: WALLET_ROOT_NODE_ID,
      to: entryStepId,
      kind: "split",
      label: resolveWalletAsset(ir),
      amountFormula: budgetVar,
      sharePctFormula: `pct(${budgetVar}, max(${ctx.totalEquityExpr}, 0.0001))`,
    });
  } else if (parentStepId) {
    executionEdges.push({
      id: `edge_${parentStepId}_${entryStepId}`,
      from: parentStepId,
      to: entryStepId,
      kind: "handoff",
      label: parentFrag?.producedAsset ?? parentFrag?.outputSymbol ?? leg.asset,
      amountFormula: budgetVar,
    });
  }

  return {
    legId: leg.id,
    kind: "supply",
    initialCapitalVar: budgetVar,
    assetValueVar: isLoopedCollateral ? undefined : `${p}_val`,
    yieldIncomeVar: isLoopedCollateral ? undefined : `${p}_yield`,
    entryStepId,
    outputStepId: entryStepId,
    outputSymbol: receiptSymbol,
    producedAsset: leg.asset,
    producedCustody: "protocol-supply",
    custodyProtocol: leg.protocol,
    stepContracts: {
      [entryStepId]: {
        requiredAsset: leg.asset,
        requiredCustody: "wallet",
        producedAsset: leg.asset,
        producedCustody: "protocol-supply",
        custodyProtocol: leg.protocol,
        legId: leg.id,
        budgetFormula: budgetVar,
      },
    },
    inputs,
    computed,
    executionSteps,
    executionEdges,
    breakdownItems: isLoopedCollateral
      ? []
      : [
          {
            label: isVi ? `Gửi ${leg.asset} (${proto.label})` : `${proto.label} ${leg.asset} Supply`,
            formula: `${p}_val`,
            format: "usd",
            color: "emerald",
          },
        ],
    kpiHighlights: isLoopedCollateral
      ? []
      : [
          {
            label: isVi ? `Lãi gửi ${proto.label}` : `${proto.label} Supply Yield`,
            formula: `${p}_yield`,
            format: "usd_signed",
            positiveWhen: "gt0",
          },
        ],
    extraAlerts: [],
    extraGauges: [],
    extraScenarioCols: [],
  };
}
