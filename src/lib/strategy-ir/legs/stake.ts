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
  findLoopingBorrowForCollateral,
  mapStakeProtocol,
  resolveAssetPriceExpr,
  resolveKnownMint,
} from "../formula-helpers";
import type { StakeLeg } from "../schema";
import type { CompiledLegFragment, LegCompileContext } from "../types";

// APY is effective annual growth. Lending APR remains linear in time.
export function stakingReturnExpr(apy: string, days: string): string {
  return `(pow(1 + ${apy} / 100, ${days} / 365) - 1)`;
}

export function compileStakeLeg(
  leg: StakeLeg,
  ctx: LegCompileContext,
): CompiledLegFragment {
  const { ir, isVi, primary, legBudgetVarById, hasWalletFanOut, horizonVar } = ctx;
  const p = leg.id;
  const budgetVar = legBudgetVarById.get(leg.id) ?? ctx.totalEquityExpr;
  const valBudgetVar = ctx.legRetainedBudgetVarById.get(leg.id) ?? budgetVar;
  const protoMeta = mapStakeProtocol(leg.protocol);
  const apyDefault = Number(clampNum(leg.apyPct ?? protoMeta.defaultApy, 0, 25).toFixed(1));

  const loopingBorrow = findLoopingBorrowForCollateral(ir, leg.id);
  const isLoopedCollateral = Boolean(loopingBorrow);
  const loopIterations = loopingBorrow?.loopIterations ?? 1;

  const apyKey = ir.legs.filter((l) => l.kind === "stake").length === 1
    ? "stakeApyPct"
    : `${p}_apyPct`;

  const inputs: GenUiInputSpec[] = [
    {
      key: apyKey,
      label: isVi ? `Lãi Stake ${protoMeta.label} (%)` : `${protoMeta.label} Staking APY (%)`,
      kind: "slider",
      min: 0,
      max: Math.max(20, Math.ceil(apyDefault / 5) * 5),
      step: 0.1,
      defaultValue: apyDefault,
      unit: "%",
      tier: "advanced",
    },
  ];

  const multExpr = assetShockMultiplierFormula(leg.inputAsset, primary.symbol);
  const solPriceExpr = resolveAssetPriceExpr("SOL", primary, ctx.poolBySymbol, ctx.now);
  const computed: GenUiComputedVar[] = [
    {
      key: `${p}_yield`,
      formula: `${valBudgetVar} * ${multExpr} * ${stakingReturnExpr(apyKey, horizonVar)}`,
    },
    {
      key: `${p}_val`,
      formula: `${valBudgetVar} * ${multExpr} + ${p}_yield`,
    },
  ];

  const entryStepId = `step_${p}`;
  const parentFrag =
    leg.funding.source === "leg" ? ctx.compiledById.get(leg.funding.legId) : undefined;
  const parentStepId = parentFrag?.outputStepId;
  const inputMint = resolveKnownMint(leg.inputAsset);
  const outputMint = resolveKnownMint(leg.outputAsset);
  const walletTokenQtyExpr =
    leg.funding.source === "wallet" && sameOnChainAsset(leg.inputAsset, ir.capital.symbol)
      ? ctx.walletTokenQtyExprById?.get(leg.id)
      : undefined;
  const isTokenCapitalSol =
    ir.capital.denomination === "token" &&
    sameOnChainAsset(ir.capital.symbol, leg.inputAsset) &&
    leg.funding.source === "wallet";

  const executionSteps: GenUiExecutionStepSpec[] = [
    {
      id: entryStepId,
      protocol: protoMeta.execProtocol,
      action: protoMeta.execProtocol === "jito" ? "stake" : "swap",
      title: isVi
        ? `Stake SOL → ${leg.outputAsset} (${protoMeta.label})`
        : `Stake SOL → ${leg.outputAsset} (${protoMeta.label})`,
      subtitle: isVi
        ? `Nhận ${leg.outputAsset} sinh lãi staking ~{{${apyKey}}}%/năm`
        : `Receive ${leg.outputAsset} earning ~{{${apyKey}}}% staking APY`,
      inputSymbol: leg.inputAsset,
      outputSymbol: leg.outputAsset,
      amountFormula: budgetVar,
      ...(isTokenCapitalSol
        ? {
            tokenAmountFormula: walletTokenQtyExpr ?? `safeDiv(${budgetVar}, max(${solPriceExpr}, 0.0001))`,
            tokenAmountUnit: leg.inputAsset,
          }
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
      ...(outputMint ? { outputMint } : {}),
      deepLinkUrl: protoMeta.deepLinkUrl,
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
      label: parentFrag?.producedAsset ?? parentFrag?.outputSymbol ?? leg.inputAsset,
      amountFormula: budgetVar,
    });
  }

  return {
    legId: leg.id,
    kind: "stake",
    initialCapitalVar: budgetVar,
    // When this stake leg is looped inside a recursive Borrow leg, the Borrow leg owns the multiplied collateral asset value
    // so there is ZERO double-counting!
    assetValueVar: isLoopedCollateral ? undefined : `${p}_val`,
    yieldIncomeVar: isLoopedCollateral ? undefined : `${p}_yield`,
    entryStepId,
    outputStepId: entryStepId,
    outputSymbol: leg.outputAsset,
    producedAsset: leg.outputAsset,
    producedCustody: "wallet",
    stepContracts: {
      [entryStepId]: {
        requiredAsset: leg.inputAsset,
        requiredCustody: "wallet",
        producedAsset: leg.outputAsset,
        producedCustody: "wallet",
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
            label: isVi ? `Tài sản ${leg.outputAsset}` : `${leg.outputAsset} Staked`,
            formula: `${p}_val`,
            format: "usd",
            color: "violet",
          },
        ],
    kpiHighlights: isLoopedCollateral
      ? []
      : [
          {
            label: isVi ? `Lãi Stake ${leg.outputAsset}` : `${leg.outputAsset} Staking Yield`,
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
