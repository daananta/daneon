import type {
  GenUiComputedVar,
  GenUiExecutionEdgeSpec,
  GenUiExecutionStepSpec,
  GenUiInputSpec,
} from "@/lib/genui-engine";
import { WALLET_ROOT_NODE_ID } from "@/lib/execution-graph";
import { isStableAsset, resolveWalletAsset, sameOnChainAsset } from "../assets";
import {
  assetShockMultiplierFormula,
  clampNum,
  resolveAssetPriceExpr,
  resolveKnownMint,
} from "../formula-helpers";
import type { DcaLeg } from "../schema";
import type { CompiledLegFragment, LegCompileContext, StepIOContract } from "../types";

export function compileDcaLeg(
  leg: DcaLeg,
  ctx: LegCompileContext,
): CompiledLegFragment {
  const { ir, isVi, primary, poolBySymbol, legBudgetVarById } = ctx;
  const p = leg.id;
  const budgetVar = legBudgetVarById.get(leg.id) ?? ctx.totalEquityExpr;
  const valBudgetVar = ctx.legRetainedBudgetVarById.get(leg.id) ?? budgetVar;
  const assetPool =
    poolBySymbol.get(leg.asset.toUpperCase()) ??
    (leg.asset.toUpperCase() === primary.symbol.toUpperCase() ? primary.pool : null);
  const assetMint = assetPool?.baseMint ?? resolveKnownMint(leg.asset);
  const isSingleDca = ir.legs.filter((l) => l.kind === "dca").length === 1;

  const inputs: GenUiInputSpec[] = [];
  const computed: GenUiComputedVar[] = [];
  const executionSteps: GenUiExecutionStepSpec[] = [];
  const executionEdges: GenUiExecutionEdgeSpec[] = [];

  const tpKey = isSingleDca ? "takeProfitPct" : `${p}_tpPct`;
  const slKey = isSingleDca ? "stopLossPct" : `${p}_slPct`;
  const tpDef = Math.round(clampNum(leg.takeProfitPct ?? 35, 5, 300));
  const slDef = Math.round(clampNum(leg.stopLossPct ?? 25, 2, 80));

  if (leg.takeProfitPct !== undefined || isSingleDca) {
    inputs.push({
      key: tpKey,
      label: isVi ? `Chốt lời TP ${leg.asset} (%)` : `${leg.asset} Take-Profit (%)`,
      kind: "slider",
      min: 5,
      max: Math.max(150, Math.ceil(tpDef / 10) * 10 * 2),
      step: 1,
      defaultValue: tpDef,
      unit: "%", tier: "core",
    });
  }
  if (leg.stopLossPct !== undefined || isSingleDca) {
    inputs.push({
      key: slKey,
      label: isVi ? `Cắt lỗ SL ${leg.asset} (%)` : `${leg.asset} Stop-Loss (%)`,
      kind: "slider",
      min: 2,
      max: 80,
      step: 1,
      defaultValue: slDef,
      unit: "%", tier: "core",
    });
  }

  // Dynamic shock-triggered tranche fill:
  // Each tranche i fills when shockPct <= triggerDropPct_i (e.g. 0% fills immediately, -10% fills on -10% drop).
  // Unfilled tranches remain in USDC reserve!
  const multExpr = assetShockMultiplierFormula(leg.asset, primary.symbol);
  const assetPriceExpr = resolveAssetPriceExpr(leg.asset, primary, poolBySymbol, ctx.now);
  const filledUsdTerms: string[] = [];
  const filledTokTerms: string[] = [];
  const fullTokTerms: string[] = [];

  for (let i = 0; i < leg.tranches.length; i += 1) {
    const tr = leg.tranches[i];
    const wFrac = Number((tr.weightPct / 100).toFixed(4));
    const entryRatio = Number(Math.max(1 + tr.triggerDropPct / 100, 0.05).toFixed(4));
    const isFilledExpr =
      tr.triggerDropPct >= 0 ? "1" : `if(shockPct <= ${tr.triggerDropPct}, 1, 0)`;

    filledUsdTerms.push(`(${valBudgetVar} * ${wFrac} * ${isFilledExpr})`);
    filledTokTerms.push(
      `safeDiv(${valBudgetVar} * ${wFrac} * ${isFilledExpr}, max(${assetPriceExpr} * ${entryRatio}, 0.000001))`,
    );
    fullTokTerms.push(
      `safeDiv(${budgetVar} * ${wFrac}, max(${assetPriceExpr} * ${entryRatio}, 0.000001))`,
    );
  }

  const hasTpSlider = leg.takeProfitPct !== undefined || isSingleDca;
  const hasSlSlider = leg.stopLossPct !== undefined || isSingleDca;
  const tpExpr = hasTpSlider ? tpKey : String(tpDef);
  const slExpr = hasSlSlider ? slKey : String(slDef);
  const tpDisp = hasTpSlider ? `{{${tpKey}}}` : String(tpDef);
  const slDisp = hasSlSlider ? `{{${slKey}}}` : String(slDef);

  computed.push(
    { key: `${p}_filledUsd`, formula: filledUsdTerms.join(" + ") },
    { key: `${p}_cashUsd`, formula: `max(${valBudgetVar} - ${p}_filledUsd, 0)` },
    { key: `${p}_tokens`, formula: filledTokTerms.join(" + ") },
    {
      key: `${p}_avgEntry`,
      formula: `if(${p}_tokens > 0.0000001, safeDiv(${p}_filledUsd, ${p}_tokens), ${assetPriceExpr})`,
    },
    {
      key: `${p}_fullAvgEntry`,
      formula: `safeDiv(${budgetVar}, max(${fullTokTerms.join(" + ")}, 0.0000001))`,
    },
    {
      key: `${p}_tpPrice`,
      formula: `${p}_avgEntry * (1 + ${tpExpr} / 100)`,
    },
    {
      key: `${p}_slPrice`,
      formula: `${p}_avgEntry * (1 - ${slExpr} / 100)`,
    },
    {
      key: `${p}_tpProfitUsd`,
      formula: `${p}_filledUsd * (${tpExpr} / 100)`,
    },
    {
      key: `${p}_slLossUsd`,
      formula: `-(${p}_filledUsd * (${slExpr} / 100))`,
    },
    {
      key: `${p}_val`,
      formula: `${p}_tokens * (${assetPriceExpr} * ${multExpr}) + ${p}_cashUsd`,
    },
  );

  // Stage 2 Execution Steps: emit every DCA tranche clearly (immediate + pending conditional drops) + TP/SL
  const parentFrag =
    leg.funding.source === "leg" ? ctx.compiledById.get(leg.funding.legId) : undefined;
  const parentStepId = parentFrag?.outputStepId;
  const upstreamId = parentStepId ?? WALLET_ROOT_NODE_ID;
  const upstreamAsset =
    leg.funding.source === "wallet"
      ? resolveWalletAsset(ir)
      : (parentFrag?.producedAsset ?? parentFrag?.outputSymbol ?? "USDC");
  const trancheInputSym = isStableAsset(upstreamAsset) ? upstreamAsset : "USDC";
  const trancheStepIds: string[] = [];
  const stepContracts: Record<string, StepIOContract> = {};

  for (let i = 0; i < leg.tranches.length; i += 1) {
    const tr = leg.tranches[i];
    const wFrac = Number((tr.weightPct / 100).toFixed(4));
    const stepId = `step_${p}_t${i + 1}`;
    trancheStepIds.push(stepId);
    const isImmediate = tr.triggerDropPct >= 0;
    stepContracts[stepId] = {
      requiredAsset: trancheInputSym,
      requiredCustody: "wallet",
      producedAsset: leg.asset,
      producedCustody: "wallet",
      legId: leg.id,
      budgetFormula: budgetVar,
    };

    const isSameAsset = sameOnChainAsset(trancheInputSym, leg.asset);
    const trancheInputMint = (ctx.resolveMint ?? resolveKnownMint)(trancheInputSym);
    const walletTokenQtyExpr =
      leg.funding.source === "wallet" && sameOnChainAsset(trancheInputSym, ir.capital.symbol)
        ? ctx.walletTokenQtyExprById?.get(leg.id)
        : undefined;
    executionSteps.push({
      id: stepId,
      protocol: isSameAsset ? "reserve" : "jupiter",
      action: isSameAsset ? "hold" : "swap",
      title: isImmediate
        ? isVi
          ? `DCA Bậc ${i + 1}: Mua ${leg.asset} ngay (${tr.weightPct}%)`
          : `DCA Tranche ${i + 1}: Buy ${leg.asset} now (${tr.weightPct}%)`
        : isVi
          ? `DCA Bậc ${i + 1}: Mua ${leg.asset} tại ${tr.triggerDropPct}% (${tr.weightPct}%)`
          : `DCA Tranche ${i + 1}: Buy ${leg.asset} at ${tr.triggerDropPct}% (${tr.weightPct}%)`,
      subtitle: isImmediate
        ? isVi
          ? `Khớp ngay ${tr.weightPct}% vốn tại giá thị trường`
          : `Deploy ${tr.weightPct}% immediately at live spot`
        : isVi
          ? `Lệnh chờ khớp khi ${leg.asset} giảm về ${tr.triggerDropPct}%`
          : `Limit tranche triggers when ${leg.asset} drops ${tr.triggerDropPct}%`,
      inputSymbol: trancheInputSym,
      outputSymbol: leg.asset,
      amountFormula: `${budgetVar} * ${wFrac}`,
      ...(walletTokenQtyExpr
        ? {
            tokenAmountFormula: wFrac === 1 ? walletTokenQtyExpr : `(${walletTokenQtyExpr}) * ${wFrac}`,
            tokenAmountUnit: trancheInputSym,
          }
        : {}),
      ...(!isImmediate ? { conditionFormula: `shockPct <= ${tr.triggerDropPct}` } : {}),
      fundingSource:
        leg.funding.source === "wallet"
          ? "wallet"
          : parentFrag?.kind === "borrow"
            ? "borrowed"
            : "prior-step",
      ...(parentStepId ? { dependsOnStepId: parentStepId, dependsOnStepIds: [parentStepId] } : {}),
      ...(trancheInputMint ? { inputMint: trancheInputMint } : {}),
      ...(assetMint ? { outputMint: assetMint } : {}),
      ...(assetPool?.address ? { poolAddress: assetPool.address } : {}),
      deepLinkUrl: "https://jup.ag/limit",
    });

    executionEdges.push({
      id: `edge_${upstreamId}_${stepId}`,
      from: upstreamId,
      to: stepId,
      kind: isImmediate ? "split" : "conditional",
      label: isImmediate ? trancheInputSym : isVi ? `Mua ${leg.asset}` : `Buy ${leg.asset}`,
      ...(!isImmediate ? { conditionLabel: `${leg.asset} ${tr.triggerDropPct}%` } : {}),
      amountFormula: `${budgetVar} * ${wFrac}`,
      sharePctFormula: `pct(${budgetVar} * ${wFrac}, max(${ctx.totalEquityExpr}, 0.0001))`,
    });
  }

  const firstTrancheId = trancheStepIds[0];

  // Conditional Take-Profit & Stop-Loss exit steps (if budget within max 10 steps & non-USDC asset)
  if (leg.takeProfitPct !== undefined && !sameOnChainAsset(leg.asset, "USDC") && executionSteps.length < 9) {
    const tpStepId = `step_${p}_tp`;
    executionSteps.push({
      id: tpStepId,
      protocol: "jupiter",
      action: "swap",
      title: isVi
        ? `Chốt lời DCA ${leg.asset} → USDC (+${tpDisp}%)`
        : `Take-Profit DCA ${leg.asset} → USDC (+${tpDisp}%)`,
      subtitle: isVi
        ? `Chốt lời toàn bộ vị thế đã khớp trên giá trung bình`
        : `Close filled DCA position at +${tpDisp}% above avg entry`,
      inputSymbol: leg.asset,
      outputSymbol: "USDC",
      amountFormula: `${budgetVar} * (1 + ${tpExpr} / 100)`,
      conditionFormula: `shockPct >= ${tpExpr}`,
      fundingSource: "prior-step",
      dependsOnStepId: firstTrancheId,
      dependsOnStepIds: [firstTrancheId],
      ...(assetMint ? { inputMint: assetMint } : {}),
      outputMint: resolveKnownMint("USDC"),
      deepLinkUrl: "https://jup.ag/limit",
    });
    executionEdges.push({
      id: `edge_${firstTrancheId}_${tpStepId}`,
      from: firstTrancheId,
      to: tpStepId,
      kind: "conditional",
      label: "TP",
      conditionLabel: `TP +${tpDisp}%`,
      amountFormula: `${budgetVar} * (1 + ${tpExpr} / 100)`,
    });
  }

  if (leg.stopLossPct !== undefined && !sameOnChainAsset(leg.asset, "USDC") && executionSteps.length < 10) {
    const slStepId = `step_${p}_sl`;
    executionSteps.push({
      id: slStepId,
      protocol: "jupiter",
      action: "swap",
      title: isVi
        ? `Cắt lỗ DCA ${leg.asset} → USDC (-${slDisp}%)`
        : `Stop-Loss DCA ${leg.asset} → USDC (-${slDisp}%)`,
      subtitle: isVi
        ? `Thoát toàn bộ sang USDC bảo vệ vốn tại mốc cắt lỗ`
        : `Exit to USDC at -${slDisp}% below avg entry`,
      inputSymbol: leg.asset,
      outputSymbol: "USDC",
      amountFormula: `${budgetVar} * (1 - ${slExpr} / 100)`,
      conditionFormula: `shockPct <= -${slExpr}`,
      fundingSource: "prior-step",
      dependsOnStepId: firstTrancheId,
      dependsOnStepIds: [firstTrancheId],
      ...(assetMint ? { inputMint: assetMint } : {}),
      outputMint: resolveKnownMint("USDC"),
      deepLinkUrl: "https://jup.ag/limit",
    });
    executionEdges.push({
      id: `edge_${firstTrancheId}_${slStepId}`,
      from: firstTrancheId,
      to: slStepId,
      kind: "conditional",
      label: "SL",
      conditionLabel: `SL -${slDisp}%`,
      amountFormula: `${budgetVar} * (1 - ${slExpr} / 100)`,
    });
  }

  return {
    legId: leg.id,
    kind: "dca",
    initialCapitalVar: budgetVar,
    assetValueVar: `${p}_val`,
    entryStepId: firstTrancheId,
    outputStepId: firstTrancheId,
    outputSymbol: leg.asset,
    producedAsset: leg.asset,
    producedCustody: "wallet",
    stepContracts,
    inputs,
    computed,
    executionSteps,
    executionEdges,
    breakdownItems: [
      {
        label: isVi ? `Vốn ${leg.asset} đã khớp` : `Filled ${leg.asset} DCA`,
        formula: `${p}_tokens * (${assetPriceExpr} * ${multExpr})`,
        format: "usd",
        color: "sky",
      },
      {
        label: isVi ? `${trancheInputSym} chờ khớp bậc dưới` : `Pending ${trancheInputSym} Tranches`,
        formula: `${p}_cashUsd`,
        format: "usd",
        color: "emerald",
      },
    ],
    kpiHighlights: [
      {
        label: isVi ? "Giá trung bình (Full DCA)" : "Full DCA Avg Entry",
        formula: `${p}_fullAvgEntry`,
        format: "price",
        positiveWhen: "neutral",
      },
      {
        label: isVi ? `Giá chốt lời TP (+${tpDisp}%)` : `TP Target Price (+${tpDisp}%)`,
        formula: `${p}_tpPrice`,
        format: "price",
        positiveWhen: "neutral",
      },
      {
        label: isVi ? "Lãi chốt lời TP ($)" : "Take-Profit Gain ($)",
        formula: `${p}_tpProfitUsd`,
        format: "usd_signed",
        positiveWhen: "gt0",
      },
      {
        label: isVi ? "Lỗ tối đa SL ($)" : "Stop-Loss Cap ($)",
        formula: `${p}_slLossUsd`,
        format: "usd_signed",
        positiveWhen: "gt0",
      },
    ],
    extraAlerts: [],
    extraGauges: [],
    extraScenarioCols: [
      {
        label: isVi ? "Giá TB khớp" : "Avg Entry",
        formula: `${p}_avgEntry`,
        format: "price",
      },
      {
        label: isVi ? "Lãi TP ($)" : "TP Profit ($)",
        formula: `${p}_tpProfitUsd`,
        format: "usd_signed",
      },
    ],
  };
}
