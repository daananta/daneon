import type {
  GenUiComputedVar,
  GenUiExecutionEdgeSpec,
  GenUiExecutionStepSpec,
  GenUiInputSpec,
} from "@/lib/genui-engine";
import { WALLET_ROOT_NODE_ID } from "@/lib/execution-graph";
import { resolveWalletAsset, sameOnChainAsset } from "../assets";
import { splitLpPairAssets } from "../lowering-steps";
import {
  assetShockMultiplierFormula,
  clampNum,
  collectRepayTermsForSource,
  findLoopingBorrowForCollateral,
  resolveAssetPriceExpr,
  resolveKnownMint,
} from "../formula-helpers";
import type { SpotLeg } from "../schema";
import type { CompiledLegFragment, LegCompileContext, StepIOContract } from "../types";
import { isGoldRwaAsset } from "../validator";

export function compileSpotLeg(
  leg: SpotLeg,
  ctx: LegCompileContext,
): CompiledLegFragment {
  const { ir, isVi, primary, evidence, poolBySymbol, legBudgetVarById, hasWalletFanOut } = ctx;
  const p = leg.id;
  const budgetVar = legBudgetVarById.get(leg.id) ?? ctx.totalEquityExpr;
  const valBudgetVar = ctx.legRetainedBudgetVarById.get(leg.id) ?? budgetVar;
  const isAuditMode = ir.mode === "token-audit" && ir.legs.filter((l) => l.kind === "spot").length === 1;
  const assetUpper = leg.asset.toUpperCase();
  const assetPool =
    poolBySymbol.get(assetUpper) ??
    (assetUpper === primary.symbol.toUpperCase() ? primary.pool : null);
  const assetMint = assetPool?.baseMint ?? resolveKnownMint(leg.asset);
  const parentFrag =
    leg.funding.source === "leg" ? ctx.compiledById.get(leg.funding.legId) : undefined;
  const rawUpstreamAsset =
    leg.funding.source === "wallet"
      ? resolveWalletAsset(ir)
      : (parentFrag?.producedAsset ?? parentFrag?.outputSymbol ?? "USDC");
  const upstreamAsset =
    parentFrag?.producedCustody === "lp"
      ? (() => {
          const pair = splitLpPairAssets(rawUpstreamAsset);
          return sameOnChainAsset(leg.asset, pair.quote) ? pair.quote : pair.base;
        })()
      : rawUpstreamAsset;
  const upstreamMint = resolveKnownMint(upstreamAsset);

  const inputs: GenUiInputSpec[] = [];
  const computed: GenUiComputedVar[] = [];
  const executionSteps: GenUiExecutionStepSpec[] = [];
  const executionEdges: GenUiExecutionEdgeSpec[] = [];
  const kpiHighlights: CompiledLegFragment["kpiHighlights"] = [];
  const breakdownItems: CompiledLegFragment["breakdownItems"] = [];
  const extraAlerts: CompiledLegFragment["extraAlerts"] = [];

  const hasExplicitTp = ir.legs.some(
    (l) => l.kind === "conditional-trigger" && l.sourceLegId === leg.id && l.action === "take-profit",
  );
  const hasExplicitSl = ir.legs.some(
    (l) => l.kind === "conditional-trigger" && l.sourceLegId === leg.id && l.action === "stop-loss",
  );

  const multExpr = assetShockMultiplierFormula(leg.asset, primary.symbol);
  const priceExpr = resolveAssetPriceExpr(leg.asset, primary, poolBySymbol);
  const loopingBorrow = findLoopingBorrowForCollateral(ir, leg.id);
  const isLoopedCollateral = Boolean(loopingBorrow);
  let slippageVarExpr = "0";

  if (isAuditMode) {
    const jupQuote =
      (assetMint ? evidence.jupiterByMint?.[assetMint]?.quote : undefined) ??
      evidence.jupiter?.quote ??
      null;
    const rawSlip =
      jupQuote && Number.isFinite(jupQuote.jupiterPriceImpactPct)
        ? jupQuote.jupiterPriceImpactPct
        : 0.25;
    const defaultSlip = Number(clampNum(rawSlip, 0, 25).toFixed(2));
    inputs.push({
      key: "slippagePct",
      label: isVi ? "Trượt giá Jupiter (%)" : "Jupiter Slippage (%)",
      kind: "slider",
      min: 0,
      max: Math.max(5, Math.ceil(defaultSlip * 3)),
      step: 0.01,
      defaultValue: defaultSlip,
      unit: "%", tier: "advanced",
    });
    slippageVarExpr = "slippagePct";
    computed.push({
      key: `${p}_slipUsd`,
      formula: `${valBudgetVar} * (${slippageVarExpr} / 100)`,
    });
  }

  // Value at shock (minus entry slippage if audit mode, minus conditional debt repayment if repay source)
  const repayTerms = collectRepayTermsForSource(leg.id, ctx.repayTriggerByBorrowId);
  const grossSpotVal = isAuditMode
    ? `max(${valBudgetVar} - ${p}_slipUsd, 0) * ${multExpr}`
    : `${valBudgetVar} * ${multExpr}`;
  computed.push({
    key: `${p}_val`,
    formula: repayTerms.length > 0 ? `max(${grossSpotVal} - (${repayTerms.join(" + ")}), 0)` : grossSpotVal,
  });

  // Optional SL / TP sliders & computed targets
  let slKey: string | undefined;
  let tpKey: string | undefined;
  if (leg.stopLossPct !== undefined || isAuditMode) {
    slKey = isAuditMode ? "stopLossPct" : `${p}_slPct`;
    const slDef = Math.round(clampNum(leg.stopLossPct ?? 15, 2, 50));
    inputs.push({
      key: slKey,
      label: isVi ? `Cắt lỗ ${leg.asset} (%)` : `${leg.asset} Stop-Loss (%)`,
      kind: "slider",
      min: 2,
      max: 50,
      step: 1,
      defaultValue: slDef,
      unit: "%", tier: "core",
    });
    computed.push(
      { key: `${p}_slPrice`, formula: `${priceExpr} * (1 - ${slKey} / 100)` },
      {
        key: `${p}_slLossUsd`,
        formula: isAuditMode
          ? `-(${budgetVar} * (${slKey} / 100) + ${p}_slipUsd)`
          : `-(${budgetVar} * (${slKey} / 100))`,
      },
    );
  }

  if (leg.takeProfitPct !== undefined || isAuditMode) {
    tpKey = isAuditMode ? "takeProfitPct" : `${p}_tpPct`;
    const tpDef = Math.round(clampNum(leg.takeProfitPct ?? 35, 5, 300));
    const tpMax = Math.max(150, Math.ceil(tpDef / 10) * 10 * 2);
    inputs.push({
      key: tpKey,
      label: isVi ? `Chốt lời ${leg.asset} (%)` : `${leg.asset} Take-Profit (%)`,
      kind: "slider",
      min: 5,
      max: tpMax,
      step: 1,
      defaultValue: tpDef,
      unit: "%", tier: "core",
    });
    computed.push(
      { key: `${p}_tpPrice`, formula: `${priceExpr} * (1 + ${tpKey} / 100)` },
      {
        key: `${p}_tpProfitUsd`,
        formula: isAuditMode
          ? `${budgetVar} * (${tpKey} / 100) - ${p}_slipUsd`
          : `${budgetVar} * (${tpKey} / 100)`,
      },
    );
  }

  if (isAuditMode && slKey && tpKey) {
    computed.push({ key: `${p}_rrRatio`, formula: `safeDiv(${tpKey}, max(${slKey}, 1))` });
    kpiHighlights.push(
      { label: isVi ? `Giá cắt lỗ (${leg.asset})` : `Stop-Loss Price (${leg.asset})`, formula: `${p}_slPrice`, format: "price", positiveWhen: "neutral" },
      { label: isVi ? "Lỗ tối đa tại SL" : "Max Loss at SL", formula: `${p}_slLossUsd`, format: "usd_signed", positiveWhen: "gt0" },
      { label: isVi ? `Giá chốt lời (${leg.asset})` : `Take-Profit Price (${leg.asset})`, formula: `${p}_tpPrice`, format: "price", positiveWhen: "neutral" },
      { label: isVi ? "Lãi mục tiêu tại TP" : "Target Profit at TP", formula: `${p}_tpProfitUsd`, format: "usd_signed", positiveWhen: "gt0" },
      { label: isVi ? "Phí trượt giá Jupiter" : "Jupiter Slippage Cost", formula: `${p}_slipUsd`, format: "usd", positiveWhen: "neutral" },
      { label: isVi ? "Tỷ lệ R:R" : "Reward : Risk", formula: `${p}_rrRatio`, format: "number", positiveWhen: "gt0" },
    );
  }

  if (!isLoopedCollateral) {
    breakdownItems.push({
      label: isVi ? (isGoldRwaAsset(leg.asset) ? `Vàng ${leg.asset}` : `Spot ${leg.asset}`) : isGoldRwaAsset(leg.asset) ? `${leg.asset} Gold` : `${leg.asset} Spot`,
      formula: `${p}_val`,
      format: "usd",
      color: isGoldRwaAsset(leg.asset) ? "amber" : "sky",
    });
  }

  // Execution Step
  const entryStepId = `step_${p}`;
  const needsSwap = !sameOnChainAsset(upstreamAsset, leg.asset);
  const parentStepId = parentFrag?.outputStepId;
  const fundingSource =
    leg.funding.source === "wallet"
      ? "wallet"
      : parentFrag?.kind === "borrow"
        ? "borrowed"
        : "prior-step";

  const stepContracts: Record<string, StepIOContract> = {
    [entryStepId]: {
      requiredAsset: needsSwap ? upstreamAsset : leg.asset,
      requiredCustody: "wallet",
      producedAsset: leg.asset,
      producedCustody: "wallet",
      legId: leg.id,
      budgetFormula: budgetVar,
    },
  };

  executionSteps.push({
    id: entryStepId,
    protocol: needsSwap ? "jupiter" : "reserve",
    action: needsSwap ? "swap" : "hold",
    title: needsSwap
      ? isVi
        ? `Mua ${leg.asset} qua Jupiter`
        : `Buy ${leg.asset} via Jupiter`
      : isVi
        ? `Giữ ${leg.asset}`
        : `Hold ${leg.asset}`,
    subtitle: needsSwap
      ? isVi
        ? `Hoán đổi ${upstreamAsset} → ${leg.asset} tại giá thị trường`
        : `Swap ${upstreamAsset} → ${leg.asset} at live market route`
      : isVi
        ? `Nắm giữ trực tiếp ${leg.asset}`
        : `Hold ${leg.asset} directly in wallet`,
    inputSymbol: needsSwap ? upstreamAsset : leg.asset,
    outputSymbol: leg.asset,
    amountFormula: budgetVar,
    fundingSource,
    ...(parentStepId ? { dependsOnStepId: parentStepId, dependsOnStepIds: [parentStepId] } : {}),
    ...(needsSwap && upstreamMint ? { inputMint: upstreamMint } : assetMint ? { inputMint: assetMint } : {}),
    ...(assetMint ? { outputMint: assetMint } : {}),
    ...(assetPool?.address ? { poolAddress: assetPool.address } : {}),
    deepLinkUrl: needsSwap ? "https://jup.ag/" : "https://solscan.io/",
  });

  if (leg.funding.source === "wallet" && hasWalletFanOut) {
    executionEdges.push({
      id: `edge_wallet_${entryStepId}`,
      from: WALLET_ROOT_NODE_ID,
      to: entryStepId,
      kind: "split",
      label: upstreamAsset,
      amountFormula: budgetVar,
      sharePctFormula: `pct(${budgetVar}, max(${ctx.totalEquityExpr}, 0.0001))`,
    });
  } else if (parentStepId) {
    executionEdges.push({
      id: `edge_${parentStepId}_${entryStepId}`,
      from: parentStepId,
      to: entryStepId,
      kind: "handoff",
      label: upstreamAsset,
      amountFormula: budgetVar,
    });
  }

  // Synthesize conditional TP / SL execution branches when specified on non-USDC spot leg (and not duplicated by explicit trigger legs)
  if (tpKey && !hasExplicitTp && !sameOnChainAsset(leg.asset, "USDC") && (leg.takeProfitPct !== undefined || isAuditMode)) {
    const tpStepId = `step_${p}_tp`;
    stepContracts[tpStepId] = { requiredAsset: leg.asset, requiredCustody: "wallet", producedAsset: "USDC", producedCustody: "wallet", legId: leg.id, budgetFormula: `${budgetVar} * (1 + ${tpKey} / 100)` };
    executionSteps.push({
      id: tpStepId,
      protocol: "jupiter",
      action: "swap",
      title: isVi
        ? `Chốt lời ${leg.asset} → USDC`
        : `Take-Profit ${leg.asset} → USDC`,
      subtitle: isVi
        ? `Bán tự động khi ${leg.asset} đạt mục tiêu lãi`
        : `Auto-sell when ${leg.asset} hits take-profit target`,
      inputSymbol: leg.asset,
      outputSymbol: "USDC",
      amountFormula: `${budgetVar} * (1 + ${tpKey} / 100)`,
      conditionFormula: `shockPct >= ${tpKey}`,
      fundingSource: "prior-step",
      dependsOnStepId: entryStepId,
      dependsOnStepIds: [entryStepId],
      ...(assetMint ? { inputMint: assetMint } : {}),
      deepLinkUrl: "https://jup.ag/",
    });
    executionEdges.push({
      id: `edge_${entryStepId}_${tpStepId}`,
      from: entryStepId,
      to: tpStepId,
      kind: "conditional",
      label: "TP",
      conditionLabel: `${leg.asset} +{{${tpKey}}}%`,
      amountFormula: `${budgetVar} * (1 + ${tpKey} / 100)`,
    });
  }

  if (slKey && !hasExplicitSl && !sameOnChainAsset(leg.asset, "USDC") && (leg.stopLossPct !== undefined || isAuditMode)) {
    const slStepId = `step_${p}_sl`;
    stepContracts[slStepId] = { requiredAsset: leg.asset, requiredCustody: "wallet", producedAsset: "USDC", producedCustody: "wallet", legId: leg.id, budgetFormula: `${budgetVar} * (1 - ${slKey} / 100)` };
    executionSteps.push({
      id: slStepId,
      protocol: "jupiter",
      action: "swap",
      title: isVi
        ? `Cắt lỗ ${leg.asset} → USDC`
        : `Stop-Loss ${leg.asset} → USDC`,
      subtitle: isVi
        ? `Thoát vị thế về USDC bảo vệ vốn`
        : `Exit to USDC to cap downside`,
      inputSymbol: leg.asset,
      outputSymbol: "USDC",
      amountFormula: `${budgetVar} * (1 - ${slKey} / 100)`,
      conditionFormula: `shockPct <= -${slKey}`,
      fundingSource: "prior-step",
      dependsOnStepId: entryStepId,
      dependsOnStepIds: [entryStepId],
      ...(assetMint ? { inputMint: assetMint } : {}),
      deepLinkUrl: "https://jup.ag/",
    });
    executionEdges.push({
      id: `edge_${entryStepId}_${slStepId}`,
      from: entryStepId,
      to: slStepId,
      kind: "conditional",
      label: "SL",
      conditionLabel: `${leg.asset} -{{${slKey}}}%`,
      amountFormula: `${budgetVar} * (1 - ${slKey} / 100)`,
    });
  }

  return {
    legId: leg.id,
    kind: "spot",
    initialCapitalVar: budgetVar,
    assetValueVar: isLoopedCollateral ? undefined : `${p}_val`,
    entryStepId,
    outputStepId: entryStepId,
    outputSymbol: leg.asset,
    producedAsset: leg.asset,
    producedCustody: "wallet",
    stepContracts,
    inputs,
    computed,
    executionSteps,
    executionEdges,
    breakdownItems,
    kpiHighlights,
    extraAlerts,
    extraGauges: [],
    extraScenarioCols: [],
  };
}
