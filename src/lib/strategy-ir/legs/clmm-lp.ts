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
  buildClmmComputedVars,
  clampNum,
  mapDexProtocol,
  resolveAssetPriceExpr,
  resolveKnownMint,
} from "../formula-helpers";
import type { ClmmLpLeg } from "../schema";
import type { CompiledLegFragment, LegCompileContext } from "../types";

export function compileClmmLpLeg(
  leg: ClmmLpLeg,
  ctx: LegCompileContext,
): CompiledLegFragment {
  const { ir, isVi, primary, poolBySymbol, legBudgetVarById, horizonVar } = ctx;
  const p = leg.id;
  const budgetVar = legBudgetVarById.get(leg.id) ?? ctx.totalEquityExpr;
  const valBudgetVar = ctx.legRetainedBudgetVarById.get(leg.id) ?? budgetVar;
  const dexMeta = mapDexProtocol(leg.dex);
  const lpPool =
    poolBySymbol.get(leg.baseAsset.toUpperCase()) ??
    (leg.baseAsset.toUpperCase() === primary.symbol.toUpperCase() ? primary.pool : null);
  const matchesDex = (pool: typeof lpPool): boolean => {
    if (!pool) return false;
    const d = `${pool.dexId} ${pool.dexName}`.toLowerCase();
    return d.includes(leg.dex);
  };
  const exactDexPool =
    ctx.evidence.pools.find(
      (pool) =>
        pool.baseSymbol.toUpperCase() === leg.baseAsset.toUpperCase() && matchesDex(pool),
    ) ?? (matchesDex(lpPool) ? lpPool : null);

  const isSingleLp = ir.legs.filter((l) => l.kind === "clmm-lp").length === 1;
  const isSymmetric = Math.abs(leg.lowerPct - leg.upperPct) < 0.5;
  const defaultLower = Math.round(clampNum(leg.lowerPct, 2, 85));
  const defaultUpper = Math.round(clampNum(leg.upperPct, 2, 200));

  const rawPoolApr =
    leg.poolAprPct !== undefined
      ? clampNum(leg.poolAprPct, 0, 250)
      : lpPool && Number.isFinite(lpPool.estimatedBaseApr) && lpPool.estimatedBaseApr > 0
        ? Math.round(clampNum(lpPool.estimatedBaseApr, 10, 120) / 5) * 5
        : 45;
  const defaultApr = Number(rawPoolApr.toFixed(1));
  const aprMax = Math.max(200, Math.ceil((defaultApr * 1.65) / 25) * 25);

  const inputs: GenUiInputSpec[] = [];
  let lowerExpr: string;
  let upperExpr: string;

  if (isSymmetric) {
    const rKey = isSingleLp ? "rangePct" : `${p}_rangePct`;
    inputs.push({
      key: rKey,
      label: isVi ? `Biên độ LP ${leg.baseAsset}/${leg.quoteAsset} (±%)` : `${leg.baseAsset}/${leg.quoteAsset} Range (±%)`,
      kind: "slider",
      min: 2,
      max: 85,
      step: 1,
      defaultValue: defaultLower,
      unit: "%",
    });
    lowerExpr = rKey;
    upperExpr = rKey;
  } else {
    const loKey = isSingleLp ? "lowerRangePct" : `${p}_loPct`;
    const hiKey = isSingleLp ? "upperRangePct" : `${p}_hiPct`;
    inputs.push(
      {
        key: loKey,
        label: isVi ? `Biên dưới LP (-%)` : `Lower Range (-%)`,
        kind: "slider",
        min: 2,
        max: 85,
        step: 1,
        defaultValue: defaultLower,
        unit: "%",
      },
      {
        key: hiKey,
        label: isVi ? `Biên trên LP (+%)` : `Upper Range (+%)`,
        kind: "slider",
        min: 2,
        max: Math.max(120, Math.ceil(defaultUpper / 10) * 10 * 2),
        step: 1,
        defaultValue: defaultUpper,
        unit: "%",
      },
    );
    lowerExpr = loKey;
    upperExpr = hiKey;
  }

  // Expose Base APR slider when total leg count is compact (keeps <= 12 sliders globally)
  let baseAprExpr: string;
  if (ir.legs.length <= 3) {
    const aprKey = isSingleLp ? "baseAprPct" : `${p}_aprPct`;
    inputs.push({
      key: aprKey,
      label: isVi ? `APR nền pool ${dexMeta.label} (%)` : `${dexMeta.label} Base APR (%)`,
      kind: "slider",
      min: 0,
      max: aprMax,
      step: 1,
      defaultValue: defaultApr,
      unit: "%",
    });
    baseAprExpr = aprKey;
  } else {
    baseAprExpr = String(defaultApr);
  }

  const shockMult = assetShockMultiplierFormula(leg.baseAsset, primary.symbol);
  const quoteShockMult = assetShockMultiplierFormula(leg.quoteAsset, primary.symbol);
  const alertSrVar = shockMult === "shockRatio" && quoteShockMult === "1" ? "shockRatio" : `${p}_sr`;
  const basePriceExpr = resolveAssetPriceExpr(leg.baseAsset, primary, poolBySymbol);
  const computed: GenUiComputedVar[] = buildClmmComputedVars({
    prefix: p,
    capitalExpr: valBudgetVar,
    lowerPctExpr: lowerExpr,
    upperPctExpr: upperExpr,
    baseAprExpr,
    shockRatioExpr: shockMult,
    quoteShockRatioExpr: quoteShockMult,
    horizonDaysExpr: horizonVar,
    assetPriceExpr: basePriceExpr,
  });

  // Prep swap ratio: explicit user swapRatioToBasePct (e.g. 50% in Diamond chain) or exact V3 wBase
  let swapRatioExpr: string;
  if (leg.swapRatioToBasePct !== undefined) {
    const swDef = Math.round(clampNum(leg.swapRatioToBasePct, 0, 100));
    if (ir.legs.length <= 4) {
      const swKey = isSingleLp ? "swapToBasePct" : `${p}_swapPct`;
      inputs.push({
        key: swKey,
        label: isVi ? `Tỷ lệ đổi sang ${leg.baseAsset} (%)` : `Swap to ${leg.baseAsset} (%)`,
        kind: "slider",
        min: 0,
        max: 100,
        step: 1,
        defaultValue: swDef,
        unit: "%",
      });
      swapRatioExpr = `(${swKey} / 100)`;
    } else {
      swapRatioExpr = String(Number((swDef / 100).toFixed(4)));
    }
  } else {
    swapRatioExpr = `${p}_wBase`;
  }

  computed.push(
    { key: `${p}_prepUsd`, formula: `${budgetVar} * ${swapRatioExpr}` },
    { key: `${p}_quoteUsd`, formula: `max(${budgetVar} - ${p}_prepUsd, 0)` },
  );

  // Execution Steps & 2D Diamond/Merge DAG Edges
  const prepStepId = `step_prep_${p}`;
  const lpStepId = `step_${p}`;
  const parentFrag =
    leg.funding.source === "leg" ? ctx.compiledById.get(leg.funding.legId) : undefined;
  const parentStepId = parentFrag?.outputStepId;
  const fundingSource =
    leg.funding.source === "wallet"
      ? "wallet"
      : parentFrag?.kind === "borrow"
        ? "borrowed"
        : "prior-step";

  const baseMint = lpPool?.baseMint ?? resolveKnownMint(leg.baseAsset);
  const quoteMint = resolveKnownMint(leg.quoteAsset);
  const upstreamAsset =
    leg.funding.source === "wallet"
      ? resolveWalletAsset(ir)
      : (parentFrag?.producedAsset ?? parentFrag?.outputSymbol ?? leg.quoteAsset);
  const fundedInBase = sameOnChainAsset(upstreamAsset, leg.baseAsset);
  const prepInSym = fundedInBase ? leg.baseAsset : leg.quoteAsset;
  const prepOutSym = fundedInBase ? leg.quoteAsset : leg.baseAsset;
  const prepInMint = fundedInBase ? baseMint : quoteMint;
  const prepOutMint = fundedInBase ? quoteMint : baseMint;
  const prepAmtVar = fundedInBase ? `${p}_quoteUsd` : `${p}_prepUsd`;
  const directAmtVar = fundedInBase ? `${p}_prepUsd` : `${p}_quoteUsd`;
  const directSym = fundedInBase ? leg.baseAsset : leg.quoteAsset;

  const executionSteps: GenUiExecutionStepSpec[] = [
    {
      id: prepStepId,
      protocol: "jupiter",
      action: "swap",
      title: isVi
        ? `Đổi ${prepInSym} → ${prepOutSym} qua Jupiter`
        : `Swap ${prepInSym} → ${prepOutSym} via Jupiter`,
      subtitle: isVi
        ? `Chuẩn bị nhánh ${prepOutSym} ghép cặp LP ${dexMeta.label}`
        : `Prepare ${prepOutSym} leg for ${dexMeta.label} LP deposit`,
      inputSymbol: prepInSym,
      outputSymbol: prepOutSym,
      amountFormula: prepAmtVar,
      feedsLpStepId: lpStepId,
      fundingSource: fundingSource === "borrowed" ? "borrowed" : "lp-prep",
      ...(parentStepId ? { dependsOnStepId: parentStepId, dependsOnStepIds: [parentStepId] } : {}),
      ...(prepInMint ? { inputMint: prepInMint } : {}),
      ...(prepOutMint ? { outputMint: prepOutMint } : {}),
      deepLinkUrl: "https://jup.ag/",
    },
    {
      id: lpStepId,
      protocol: dexMeta.execProtocol,
      action: "lp",
      title: isVi
        ? `Nạp LP ${leg.baseAsset}/${leg.quoteAsset} (${dexMeta.label})`
        : `Provide ${leg.baseAsset}/${leg.quoteAsset} LP (${dexMeta.label})`,
      subtitle: isSymmetric
        ? isVi
          ? `Ghép ${leg.baseAsset} + ${leg.quoteAsset} khung ±{{${lowerExpr}}}%`
          : `Pair ${leg.baseAsset} + ${leg.quoteAsset} within ±{{${lowerExpr}}}% range`
        : isVi
          ? `Ghép ${leg.baseAsset} + ${leg.quoteAsset} khung -{{${lowerExpr}}}%/+{{${upperExpr}}}%`
          : `Pair ${leg.baseAsset} + ${leg.quoteAsset} within -{{${lowerExpr}}}%/+{{${upperExpr}}}%`,
      inputSymbol: leg.baseAsset,
      outputSymbol: `${leg.baseAsset}/${leg.quoteAsset}`,
      secondaryInputSymbol: leg.quoteAsset,
      ...(quoteMint ? { secondaryInputMint: quoteMint } : {}),
      amountFormula: budgetVar,
      rangeLowFormula: lowerExpr,
      rangeHighFormula: upperExpr,
      fundingSource,
      dependsOnStepId: prepStepId,
      dependsOnStepIds: parentStepId ? [parentStepId, prepStepId] : [prepStepId],
      ...(baseMint ? { inputMint: baseMint, outputMint: baseMint } : {}),
      ...(exactDexPool?.address ? { poolAddress: exactDexPool.address } : {}),
      deepLinkUrl: dexMeta.deepLinkUrl,
    },
  ];

  // Explicit 2D Diamond/Merge Edges:
  // Upstream (borrow or wallet_root) splits into prep swap & direct leg -> both merge into LP step!
  const upstreamNodeId = parentStepId ?? WALLET_ROOT_NODE_ID;
  const shareDenom = upstreamNodeId === WALLET_ROOT_NODE_ID ? ctx.totalEquityExpr : budgetVar;
  const executionEdges: GenUiExecutionEdgeSpec[] = [
    {
      id: `edge_${upstreamNodeId}_${prepStepId}`,
      from: upstreamNodeId,
      to: prepStepId,
      kind: "split",
      label: prepInSym,
      amountFormula: prepAmtVar,
      sharePctFormula: `pct(${prepAmtVar}, max(${shareDenom}, 0.0001))`,
    },
    {
      id: `edge_${prepStepId}_${lpStepId}`,
      from: prepStepId,
      to: lpStepId,
      kind: "merge",
      label: prepOutSym,
      amountFormula: prepAmtVar,
    },
    {
      id: `edge_${upstreamNodeId}_${lpStepId}`,
      from: upstreamNodeId,
      to: lpStepId,
      kind: "merge",
      label: directSym,
      amountFormula: directAmtVar,
      sharePctFormula: `pct(${directAmtVar}, max(${shareDenom}, 0.0001))`,
    },
  ];

  return {
    legId: leg.id,
    kind: "clmm-lp",
    initialCapitalVar: budgetVar,
    assetValueVar: `${p}_totalVal`,
    yieldIncomeVar: `${p}_feesUsd`,
    ilUsdVar: `${p}_ilUsd`,
    entryStepId: prepStepId,
    outputStepId: lpStepId,
    outputSymbol: `${leg.baseAsset}/${leg.quoteAsset}`,
    producedAsset: `${leg.baseAsset}/${leg.quoteAsset}`,
    producedCustody: "lp",
    custodyDex: leg.dex,
    stepContracts: {
      [prepStepId]: {
        requiredAsset: prepInSym,
        requiredCustody: "wallet",
        producedAsset: prepOutSym,
        producedCustody: "wallet",
        legId: leg.id,
        budgetFormula: budgetVar,
      },
      [lpStepId]: {
        requiredAsset: directSym,
        secondaryRequiredAsset: prepOutSym,
        requiredCustody: "wallet",
        producedAsset: `${leg.baseAsset}/${leg.quoteAsset}`,
        producedCustody: "lp",
        custodyDex: leg.dex,
        legId: leg.id,
        budgetFormula: budgetVar,
      },
    },
    inputs,
    computed,
    executionSteps,
    executionEdges,
    breakdownItems: [
      { label: isVi ? `Vị thế LP ${leg.baseAsset}/${leg.quoteAsset}` : `${leg.baseAsset}/${leg.quoteAsset} LP Value`, formula: `${p}_lpNoFee`, format: "usd", color: "sky" },
      { label: isVi ? `Phí LP ${dexMeta.label}` : `${dexMeta.label} LP Fees`, formula: `${p}_feesUsd`, format: "usd", color: "emerald" },
    ],
    kpiHighlights: [
      { label: isVi ? "Phí LP dự kiến" : "Projected LP Fees", formula: `${p}_feesUsd`, format: "usd_signed", positiveWhen: "gt0" },
      { label: isVi ? "Tổn thất tạm thời (IL)" : "Impermanent Loss (IL)", formula: `${p}_ilUsd`, format: "usd_signed", positiveWhen: "gt0" },
      { label: isVi ? "APR hiệu dụng LP" : "Effective LP APR", formula: `${p}_effApr`, format: "pct", positiveWhen: "gt0" },
    ],
    extraAlerts: [
      {
        type: "alert",
        conditionFormula: `${alertSrVar} <= (1 - ${p}_d) || ${alertSrVar} >= (1 + ${p}_u)`,
        severity: "warning",
        title: isVi ? "Vị thế LP ngoài khung giá" : "LP Position Out of Range",
        message: isVi
          ? `Giá ${leg.baseAsset} vượt ngoài khung [${isSymmetric ? `±{{${lowerExpr}}}%` : `-{{${lowerExpr}}}%/+{{${upperExpr}}}%`}] — ngừng tích phí LP.`
          : `${leg.baseAsset} price moved outside [${isSymmetric ? `±{{${lowerExpr}}}%` : `-{{${lowerExpr}}}%/+{{${upperExpr}}}%`}] — LP fees pause until price re-enters.`,
        metricFormula: `${p}_ilUsd`,
        metricFormat: "usd_signed",
      },
    ],
    extraGauges: [],
    extraScenarioCols: [
      { label: isVi ? "Phí LP" : "LP Fees", formula: `${p}_feesUsd`, format: "usd" },
      { label: "IL ($)", formula: `${p}_ilUsd`, format: "usd_signed", highlightNegative: true },
    ],
  };
}
