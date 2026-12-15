import { clmmVenue, verifiedClmm } from "@/lib/market-risk/pool-fees";
import type { GenUiAppSpec, GenUiExecutionEdgeSpec, GenUiExecutionStepSpec } from "@/lib/genui-engine";
import { WALLET_ROOT_NODE_ID } from "@/lib/execution-graph";
import { computeClmmBaseWeight } from "@/lib/harness/quant-calculator";
import type { GatheredEvidence, MultiPoolScanEvidence } from "@/lib/genui/types";
import { resolveWalletAsset, sameOnChainAsset } from "../assets";
import { attachAstPhysicsAudit } from "../ast-guard";
import { finalizeExecutionStepsAndEdges } from "../computed-compactor";
import { clampNum, resolveAssetPriceUsd, resolveKnownMint, stableMark, stableMarkText } from "../formula-helpers";
import { isWithinStablePeg, USD_PEGGED_MINTS } from "@/lib/solana-assets";
import { executionBinding, hasStablePegIssue, type ProjectionReason } from "../execution-availability";
import { lowerExecutionPlan } from "../lowering";
import { buildPoolBySymbolMap, buildStrategySourceSnapshot } from "../plan-helpers";
import { buildAstGroundedReplySummary } from "../summary-builder";
import { isStableAsset } from "../validator";
import type { StrategyIR } from "../schema";
import type { CompileStrategyResult, PrimaryAssetBinding, StepIOContract } from "../types";

export interface LossBudgetCompileInput {
  ir: StrategyIR;
  scan: MultiPoolScanEvidence;
  primary: PrimaryAssetBinding;
  evidence: GatheredEvidence;
  targetLocale?: "vi" | "en";
  now?: number;
}

function v3CrashLossRate(r: number, crashRatio: number): number {
  const sqA = Math.sqrt(1 - r);
  const sqB = Math.sqrt(1 + r);
  const u0 = 1 - sqA + (1 - 1 / sqB);
  const valRatio =
    crashRatio <= 1 - r
      ? ((1 / sqA - 1 / sqB) / u0) * crashRatio
      : (2 * Math.sqrt(crashRatio) - sqA - crashRatio / sqB) / u0;
  return Math.max(0.01, 1 - valRatio);
}

function v3ReturnExpr(r: number): string {
  const sqA = Math.sqrt(1 - r);
  const sqB = Math.sqrt(1 + r);
  const u0 = 1 - sqA + (1 - 1 / sqB);
  const lowSlope = (1 / sqA - 1 / sqB) / u0;
  const highCap = (sqB - sqA) / u0;
  return `if(shockRatio <= ${(1 - r).toFixed(2)}, ${lowSlope} * shockRatio, if(shockRatio >= ${(1 + r).toFixed(2)}, ${highCap}, safeDiv(2 * sqrt(shockRatio) - ${sqA} - safeDiv(shockRatio, ${sqB}), ${u0})))`;
}

/**
 * Quantitative 3-option loss-budget optimizer (`Safe ±35%`, `Balanced ±22%`, `Max-Fee ±12%`).
 * Guarantees: exact 100% capital conservation (`sum === capitalUsd`) & `|crashLossUsd| <= maxLossBudgetUsd`.
 */
export function compileLossBudgetStrategy(input: LossBudgetCompileInput): CompileStrategyResult {
  const { ir, scan, primary, evidence, targetLocale } = input;
  const now = input.now ?? Date.now();
  const effectiveLocale = targetLocale ?? ir.locale;
  const isVi = effectiveLocale === "vi";
  const primaryCrypto = scan.primaryCrypto;
  const gold = scan.goldRwa;

  const crashDepthPct = Math.round(clampNum(Math.abs(ir.crashShockPct ?? ir.shockRange.minPct ?? -30), 5, 95));
  const crashShock = -crashDepthPct;
  const crashRatio = Number((1 - crashDepthPct / 100).toFixed(4));
  const goldLoss = Number(((crashDepthPct / 100) * 0.1).toFixed(4));
  const budgetCap = Math.max(0.45, Number((crashDepthPct / 100).toFixed(2)));

  const primarySym = primaryCrypto.pool.baseSymbol;
  const quoteSym = primaryCrypto.pool.quoteSymbol || "USDC";
  const goldSym = gold?.pool.baseSymbol ?? "PAXG";
  const lpProtocol = clmmVenue(primaryCrypto.pool.dexId);
  const verified = quoteSym === "USDC" && verifiedClmm(primaryCrypto.pool, primary.mint, resolveKnownMint(quoteSym));

  const poolMap = buildPoolBySymbolMap(evidence);
  if (!poolMap.has(primaryCrypto.pool.baseSymbol.toUpperCase())) {
    poolMap.set(primaryCrypto.pool.baseSymbol.toUpperCase(), primaryCrypto.pool);
  }
  if (gold?.pool && !poolMap.has(gold.pool.baseSymbol.toUpperCase())) {
    poolMap.set(gold.pool.baseSymbol.toUpperCase(), gold.pool);
  }
  const allLossBudgetPools = [
    primary.pool,
    primaryCrypto.pool,
    ...(gold?.pool ? [gold.pool] : []),
    ...evidence.pools,
    ...Object.values(evidence.poolsByMint ?? {}),
  ].filter((p): p is NonNullable<typeof p> => Boolean(p));
  const mark = isStableAsset(ir.capital.symbol)
    ? stableMark(ir.capital.symbol, allLossBudgetPools, now) : undefined;
  const effectiveCapitalUsd =
    ir.capital.denomination === "token"
      ? ir.capital.amount * resolveAssetPriceUsd(ir.capital.symbol, primary, poolMap, now)
      : ir.capital.amount;
  const rawCap = effectiveCapitalUsd;
  const maxCap = Math.max(50_000, Math.ceil((rawCap * 4) / 500) * 500);
  const capDefault = rawCap;
  const capStep = capDefault % 500 === 0 ? 500 : capDefault % 100 === 0 ? 100 : Math.min(1, capDefault);

  const rawLoss = ir.maxLossUsd !== undefined && ir.maxLossUsd >= 1 ? Math.round(ir.maxLossUsd) : Math.round(capDefault * 0.1);
  const minBudget = rawLoss >= 50 ? 50 : Math.max(1, Math.min(rawLoss, 10));
  const budgetStep = rawLoss >= 50 ? 50 : rawLoss >= 10 ? 5 : 1;
  const maxBudget = Math.max(5_000, Math.ceil(Math.max(rawLoss * 3, capDefault * 0.5) / budgetStep) * budgetStep);
  const lossDefault = clampNum(rawLoss, minBudget, maxBudget);
  const daysDefault = Math.round(clampNum(ir.horizonDays, 7, 180));

  const tiers = [
    { prefix: "safe", r: 0.35, capFrac: 0.6, maxLp: 50, apr: Number(clampNum(primaryCrypto.smoothAprWidePct, 0, 220).toFixed(1)), loss: v3CrashLossRate(0.35, crashRatio) },
    { prefix: "bal", r: 0.22, capFrac: 0.88, maxLp: 75, apr: Number(clampNum(primaryCrypto.smoothAprMidPct, 0, 235).toFixed(1)), loss: v3CrashLossRate(0.22, crashRatio) },
    { prefix: "agg", r: 0.12, capFrac: 0.99, maxLp: 90, apr: Number(clampNum(primaryCrypto.smoothAprTightPct, 0, 250).toFixed(1)), loss: v3CrashLossRate(0.12, crashRatio) },
  ] as const;

  const tierComputed = tiers.flatMap((t) => [
    { key: `${t.prefix}LpWeightPct`, formula: `clamp(floor(safeDiv(max(budgetRatio * ${t.capFrac} - hedgeLossRate, 0), max(${t.loss} - hedgeLossRate, 0.05)) * 100), 0, ${t.maxLp})` },
    { key: `${t.prefix}GoldWeightPct`, formula: `min(round((100 - ${t.prefix}LpWeightPct) * (goldShareOfHedgePct / 100)), floor(clamp(safeDiv(max(budgetRatio * ${t.capFrac} - (${t.prefix}LpWeightPct / 100) * ${t.loss}, 0), ${goldLoss}) * 100, 0, 100 - ${t.prefix}LpWeightPct)))` },
    { key: `${t.prefix}UsdcWeightPct`, formula: `max(0, 100 - ${t.prefix}LpWeightPct - ${t.prefix}GoldWeightPct)` },
    { key: `${t.prefix}CrashLossUsd`, formula: `-(capitalUsd * (${t.prefix}LpWeightPct / 100) * ${t.loss} + capitalUsd * (${t.prefix}GoldWeightPct / 100) * ${goldLoss})` },
    { key: `${t.prefix}ExpectedYieldUsd`, formula: `capitalUsd * (${t.prefix}LpWeightPct / 100) * (${t.apr} / 100) * (horizonDays / 365)` },
  ]);

  const shockComputed = tiers.map((t) => ({
    key: `${t.prefix}ShockPnl`,
    formula: `capitalUsd * (${t.prefix}LpWeightPct / 100) * (${v3ReturnExpr(t.r)} - 1 + if(shockPct > ${-Math.round(t.r * 100)} && shockPct < ${Math.round(t.r * 100)}, (${t.apr} / 100) * (horizonDays / 365), 0)) + capitalUsd * (${t.prefix}GoldWeightPct / 100) * (goldShockMult - 1)`,
  }));

  const balBaseWeight = computeClmmBaseWeight(22, 22);
  const shockRows = Array.from(new Set([crashShock, -30, -15, 0, 25])).sort((a, b) => a - b);
  function balancedPlan() {
    if (!verified || !lpProtocol || primaryCrypto.pool.baseMint !== primary.mint ||
        primaryCrypto.pool.quoteMint !== resolveKnownMint(quoteSym)) return { executionSteps: [], executionEdges: [] };
    const lpDexLabel = lpProtocol === "raydium" ? "Raydium CLMM" : lpProtocol === "meteora" ? "Meteora DLMM" : "Orca Whirlpool";
    const goldMint = gold?.pool.baseMint ?? resolveKnownMint(goldSym);
    const usdcMint = resolveKnownMint("USDC");
    const quoteMint = resolveKnownMint(quoteSym);
    const walletAsset = resolveWalletAsset(ir);
    const fundedInPrimary = sameOnChainAsset(walletAsset, primarySym);
    const prepInSym = fundedInPrimary ? primarySym : quoteSym;
    const prepOutSym = fundedInPrimary ? quoteSym : primarySym;
    const prepInMint = fundedInPrimary ? primary.mint : quoteMint;
    const prepOutMint = fundedInPrimary ? quoteMint : primary.mint;
    const prepAmtFormula = fundedInPrimary ? "balLpQuoteEntryUsd" : "balLpBaseEntryUsd";
    const directSym = fundedInPrimary ? primarySym : quoteSym;
    const directAmtFormula = fundedInPrimary ? "balLpBaseEntryUsd" : "balLpQuoteEntryUsd";
    const goldInMint = resolveKnownMint(walletAsset);
    const fundedInGold = sameOnChainAsset(walletAsset, goldSym);
    const rawSteps: GenUiExecutionStepSpec[] = [
      {
        id: "step_prep_lp", protocol: "jupiter", action: "swap",
        title: isVi ? `Đổi ${prepInSym} → ${prepOutSym} chuẩn bị LP` : `Swap ${prepInSym} → ${prepOutSym} for LP`,
        subtitle: isVi ? "Tỷ trọng chuẩn V3 khung ±22%" : "Exact V3 pair weight for ±22% range",
        inputSymbol: prepInSym, outputSymbol: prepOutSym, amountFormula: prepAmtFormula,
        feedsLpStepId: "step_lp_bal", fundingSource: "lp-prep",
        ...(prepInMint ? { inputMint: prepInMint } : {}), ...(prepOutMint ? { outputMint: prepOutMint } : {}),
        deepLinkUrl: "https://jup.ag/",
      },
      {
        id: "step_lp_bal", protocol: lpProtocol, action: "lp",
        title: isVi ? `Nạp LP ${primarySym}/${quoteSym} ±22% (${lpDexLabel})` : `Provide ${primarySym}/${quoteSym} ±22% LP (${lpDexLabel})`,
        subtitle: isVi ? "Nhánh sinh phí chính của phương án Cân bằng" : "Core fee leg of Balanced option",
        inputSymbol: primarySym, outputSymbol: `${primarySym}/${quoteSym}`, secondaryInputSymbol: quoteSym,
        ...(quoteMint ? { secondaryInputMint: quoteMint } : {}),
        amountFormula: "balLpCapitalUsd", rangeLowFormula: "22", rangeHighFormula: "22",
        fundingSource: "wallet", dependsOnStepId: "step_prep_lp", dependsOnStepIds: ["step_prep_lp"],
        ...(primary.mint ? { inputMint: primary.mint, outputMint: primary.mint } : {}),
        ...(primaryCrypto.pool.address ? { poolAddress: primaryCrypto.pool.address } : {}),
        deepLinkUrl: lpProtocol === "orca" ? "https://www.orca.so/pools"
          : lpProtocol === "meteora" ? "https://app.meteora.ag/dlmm" : "https://raydium.io/clmm/",
      },
      {
        id: "step_gold_shield", protocol: fundedInGold ? "reserve" : "jupiter", action: fundedInGold ? "hold" : "swap",
        title: fundedInGold
          ? isVi ? `Giữ vàng ${goldSym} phòng vệ` : `Hold ${goldSym} Gold Shield`
          : isVi ? `Mua vàng ${goldSym} phòng vệ` : `Buy ${goldSym} Gold Shield`,
        subtitle: isVi ? "Giảm biến động danh mục khi thị trường sập" : "Low-beta gold hedge during drawdowns",
        inputSymbol: fundedInGold ? goldSym : walletAsset, outputSymbol: goldSym, amountFormula: "balGoldCapitalUsd", fundingSource: "wallet",
        ...(goldInMint ? { inputMint: goldInMint } : {}), ...(goldMint ? { outputMint: goldMint } : {}),
        ...(gold?.pool.address ? { poolAddress: gold.pool.address } : {}),
        deepLinkUrl: fundedInGold ? "https://solscan.io/" : "https://jup.ag/",
      },
      {
        id: "step_usdc_reserve", protocol: "reserve", action: "hold",
        title: isVi ? "Giữ dự phòng USDC" : "Hold USDC Reserve",
        subtitle: isVi ? "Bộ đệm thanh khoản giữ lỗ dưới ngân sách" : "Liquidity buffer keeping loss within cap",
        inputSymbol: "USDC", outputSymbol: "USDC", amountFormula: "balUsdcCapitalUsd", fundingSource: "wallet",
        ...(usdcMint ? { inputMint: usdcMint, outputMint: usdcMint } : {}), deepLinkUrl: "https://solscan.io/",
      },
    ];
    const rawEdges: GenUiExecutionEdgeSpec[] = [
      { id: "e_w_prep", from: WALLET_ROOT_NODE_ID, to: "step_prep_lp", kind: "split", label: prepInSym, amountFormula: prepAmtFormula, sharePctFormula: `pct(${prepAmtFormula}, max(capitalUsd, 1))` },
      { id: "e_prep_lp", from: "step_prep_lp", to: "step_lp_bal", kind: "merge", label: prepOutSym, amountFormula: prepAmtFormula },
      { id: "e_w_lp_q", from: WALLET_ROOT_NODE_ID, to: "step_lp_bal", kind: "merge", label: directSym, amountFormula: directAmtFormula, sharePctFormula: `pct(${directAmtFormula}, max(capitalUsd, 1))` },
      { id: "e_w_gold", from: WALLET_ROOT_NODE_ID, to: "step_gold_shield", kind: "split", label: walletAsset, amountFormula: "balGoldCapitalUsd", sharePctFormula: "balGoldWeightPct" },
      { id: "e_w_usdc", from: WALLET_ROOT_NODE_ID, to: "step_usdc_reserve", kind: "split", label: walletAsset, amountFormula: "balUsdcCapitalUsd", sharePctFormula: "balUsdcWeightPct" },
    ];
    const rawContracts: Record<string, StepIOContract> = {
      step_prep_lp: { requiredAsset: prepInSym, requiredCustody: "wallet", producedAsset: prepOutSym, producedCustody: "wallet", legId: "bal_lp", budgetFormula: "balLpCapitalUsd" },
      step_lp_bal: { requiredAsset: directSym, secondaryRequiredAsset: prepOutSym, requiredCustody: "wallet", producedAsset: `${primarySym}/${quoteSym}`, producedCustody: "lp", custodyDex: lpProtocol, legId: "bal_lp", budgetFormula: "balLpCapitalUsd" },
      step_gold_shield: { requiredAsset: walletAsset, requiredCustody: "wallet", producedAsset: goldSym, producedCustody: "wallet", legId: "bal_gold", budgetFormula: "balGoldCapitalUsd" },
      step_usdc_reserve: { requiredAsset: "USDC", requiredCustody: "wallet", producedAsset: "USDC", producedCustody: "wallet", legId: "bal_usdc", budgetFormula: "balUsdcCapitalUsd" },
    };
    const lowered = lowerExecutionPlan({
      ir, isVi, steps: rawSteps, edges: rawEdges, contracts: rawContracts,
      totalEquityExpr: "capitalUsd", hasWalletFanOut: true,
    });
    return finalizeExecutionStepsAndEdges(lowered.steps, lowered.edges, 16, 32);
  }
  const { executionSteps, executionEdges } = balancedPlan();

  const makeCard = (
    id: string,
    tier: "safe" | "balanced" | "yield",
    prefix: "safe" | "bal" | "agg",
    band: number,
    name: string,
    tagline: string,
  ) => ({
    id,
    tier,
    name,
    tagline,
    poolsSummary: `${primarySym}/${quoteSym} (±${band}%) + ${goldSym} + USDC`,
    lpWeightFormula: `${prefix}LpWeightPct`,
    goldWeightFormula: `${prefix}GoldWeightPct`,
    usdcWeightFormula: `${prefix}UsdcWeightPct`,
    expectedYieldUsdFormula: `${prefix}ExpectedYieldUsd`,
    effectiveAprFormula: `pct(${prefix}ExpectedYieldUsd, max(capitalUsd, 1)) * safeDiv(365, max(horizonDays, 1))`,
    crashLossUsdFormula: `${prefix}CrashLossUsd`,
    withinBudgetFormula: `if(abs(${prefix}CrashLossUsd) <= maxLossBudgetUsd + 0.01, 1, 0)`,
    // Only the base portion needs buying from a USDC-funded wallet.
    swapAmountUsdFormula: `capitalUsd * (${prefix}LpWeightPct / 100) * ${computeClmmBaseWeight(band, band)}`,
    ...(verified && resolveWalletAsset(ir) === "USDC" && primaryCrypto.pool.address ? { targetPoolAddress: primaryCrypto.pool.address } : {}),
  });

  const assumptions = [
    mark && stableMarkText(mark, isVi),
    primaryCrypto.pool.estimatedBaseApr == null && (isVi ? "Chưa có APR. Giả định thu phí bằng 0." : "APR unavailable. Assumes zero fee income."),
    isVi ? "Giả định vàng biến động bằng 10% mức giảm hoặc 25% mức tăng." : "Gold assumes 10% of a decline or 25% of a rise.",
  ].filter(Boolean).join(" · ");
  const lossBudgetStableMints = new Set<string>();
  if (mark?.mint && USD_PEGGED_MINTS.has(mark.mint)) lossBudgetStableMints.add(mark.mint);
  for (const s of executionSteps) {
    if (s.inputMint && USD_PEGGED_MINTS.has(s.inputMint)) lossBudgetStableMints.add(s.inputMint);
    if (s.outputMint && USD_PEGGED_MINTS.has(s.outputMint)) lossBudgetStableMints.add(s.outputMint);
    if (s.secondaryInputMint && USD_PEGGED_MINTS.has(s.secondaryInputMint)) lossBudgetStableMints.add(s.secondaryInputMint);
  }
  const projectionOnly: ProjectionReason | undefined =
    (mark && (!isWithinStablePeg(mark.usd) || mark.conflict)) || hasStablePegIssue(lossBudgetStableMints, allLossBudgetPools)
      ? "funding"
      : !verified ? "venue" : !executionSteps.length ? "coverage" : undefined;
  const rawSpec: GenUiAppSpec = {
    version: "1.0",
    projectionOnly,
    badge: isVi ? "Bàn 3 Chiến Lược · Trần Lỗ" : "3-Strategy Loss-Budget Desk",
    subtitle: (isVi
      ? `Quét ${scan.scannedCount} pool Solana & RWA · Khớp 100% vốn $${capDefault.toLocaleString("en-US")}, lỗ ≤ $${lossDefault.toLocaleString("en-US")} tại ${crashShock}%`
      : `Scanned ${scan.scannedCount} Solana & RWA pools · Exact $${capDefault.toLocaleString("en-US")} split capped at ≤ $${lossDefault.toLocaleString("en-US")} at ${crashShock}%`),
    notes: assumptions,
    swapTargetSymbol: primarySym,
    ...(verified && primaryCrypto.pool.address ? { swapTargetPoolAddress: primaryCrypto.pool.address } : {}),
    evaluatedSpotPriceUsd: primary.priceUsd,
    evaluatedSpotSymbol: primary.symbol,
    ...(primary.mint ? { evaluatedSpotMint: primary.mint } : {}),
    inputs: [
      { key: "capitalUsd", label: isVi ? "Tổng vốn ($)" : "Total Capital ($)", kind: "slider", min: capStep, max: maxCap, step: capStep, defaultValue: capDefault, unit: "$", tier: "core" },
      { key: "maxLossBudgetUsd", label: isVi ? `Trần lỗ tối đa (${crashShock}%)` : `Max Loss Budget (${crashShock}%)`, kind: "slider", min: minBudget, max: maxBudget, step: budgetStep, defaultValue: lossDefault, unit: "$", tier: "core" },
      { key: "horizonDays", label: isVi ? "Kỳ hạn dòng tiền" : "Cashflow Horizon", kind: "slider", min: 7, max: 180, step: 1, defaultValue: daysDefault, unit: isVi ? "ngày" : "d", tier: "core" },
      { key: "goldShareOfHedgePct", label: isVi ? `Tỷ lệ ${goldSym} trong khiên (%)` : `${goldSym} % of Shield`, kind: "slider", min: 0, max: 80, step: 1, defaultValue: 40, unit: "%", tier: "core" },
    ],
    computed: [
      { key: "hedgeLossRate", formula: `(goldShareOfHedgePct / 100) * ${goldLoss}` },
      { key: "budgetRatio", formula: `clamp(safeDiv(maxLossBudgetUsd, max(capitalUsd, 1)), 0, ${budgetCap})` },
      ...tierComputed,
      { key: "balLpCapitalUsd", formula: "capitalUsd * (balLpWeightPct / 100)" },
      { key: "balLpBaseEntryUsd", formula: `balLpCapitalUsd * ${balBaseWeight}` },
      { key: "balLpQuoteEntryUsd", formula: "max(balLpCapitalUsd - balLpBaseEntryUsd, 0)" },
      { key: "balGoldCapitalUsd", formula: "capitalUsd * (balGoldWeightPct / 100)" },
      { key: "balUsdcCapitalUsd", formula: "capitalUsd * (balUsdcWeightPct / 100)" },
      { key: "shockPct", formula: String(crashShock) },
      { key: "shockRatio", formula: "max(1 + shockPct / 100, 0.05)" },
      { key: "goldShockMult", formula: "max(1 + (shockPct / 100) * if(shockPct < 0, 0.10, 0.25), 0.2)" },
      ...shockComputed,
    ],
    widgets: [
      {
        type: "strategy-cards",
        title: isVi ? `3 Phương án Tối ưu (Lỗ ${crashShock}% ≤ Ngân sách)` : `3 Optimized Options (${crashShock}% Loss ≤ Budget)`,
        crashShockPct: crashShock,
        options: [
          makeCard("safe", "safe", "safe", 35, isVi ? "Thận trọng" : "Conservative", isVi ? "Khung rộng ±35%, ưu tiên khiên USDC/Vàng" : "Wide ±35% band, heavy USDC/Gold shield"),
          makeCard("balanced", "balanced", "bal", 22, isVi ? "Cân bằng" : "Balanced", isVi ? "Khung ±22%, tối ưu phí trong trần lỗ" : "Mid ±22% band, optimal fee/risk frontier"),
          makeCard("yield", "yield", "agg", 12, isVi ? "Tối ưu phí (Năng động)" : "Max Fee (Active)", isVi ? "Khung hẹp ±12%, tối đa phí sát trần lỗ" : "Tight ±12% band, max yield under cap"),
        ],
      },
      {
        type: "kpi-grid",
        title: isVi ? "Tóm tắt Phương án Cân bằng" : "Balanced Option Summary",
        items: [
          { label: isVi ? "Lãi dự kiến" : "Projected Yield", formula: "balExpectedYieldUsd", format: "usd_signed", positiveWhen: "gt0" },
          { label: isVi ? `Lỗ tại ${crashShock}%` : `Loss at ${crashShock}%`, formula: "balCrashLossUsd", format: "usd_signed", positiveWhen: "gt0" },
          { label: isVi ? `Vốn LP ${primarySym}` : `${primarySym} LP Capital`, formula: "balLpCapitalUsd", format: "usd", positiveWhen: "neutral" },
          { label: isVi ? `Khiên ${goldSym} + USDC` : `${goldSym} + USDC Shield`, formula: "balGoldCapitalUsd + balUsdcCapitalUsd", format: "usd", positiveWhen: "neutral" },
        ],
      },
      {
        type: "scenario-table",
        title: isVi ? "So sánh 3 Phương án theo Sốc giá" : "3-Option Shock Stress Table",
        rowVar: "shockPct",
        rowValues: shockRows,
        rowLabel: isVi ? `Biến động ${primarySym}` : `${primarySym} Shock`,
        rowLabelFormat: "pct_signed",
        columns: [
          { label: isVi ? "Thận trọng (±35%)" : "Conservative (±35%)", formula: "safeShockPnl", format: "usd_signed", highlightNegative: true },
          { label: isVi ? "Cân bằng (±22%)" : "Balanced (±22%)", formula: "balShockPnl", format: "usd_signed", highlightNegative: true },
          { label: isVi ? "Tối ưu phí (±12%)" : "Max Fee (±12%)", formula: "aggShockPnl", format: "usd_signed", highlightNegative: true },
        ],
      },
      {
        type: "breakdown",
        title: isVi ? "Phân bổ Vốn Cân bằng (Tổng 100%)" : "Balanced Capital Split (100% Exact)",
        items: [
          { label: `${primarySym}/${quoteSym} LP (±22%)`, formula: "balLpCapitalUsd", format: "usd", color: "sky" },
          { label: isVi ? `Vàng ${goldSym}` : `${goldSym} Gold`, formula: "balGoldCapitalUsd", format: "usd", color: "amber" },
          { label: isVi ? "Dự phòng USDC" : "USDC Reserve", formula: "balUsdcCapitalUsd", format: "usd", color: "emerald" },
        ],
      },
    ],
    executionSteps,
    executionEdges,
    strategySource: buildStrategySourceSnapshot({
      ir,
      compiledLocale: effectiveLocale,
      evidence: { ...evidence, multiPoolScan: scan },
      primary,
    }),
  };

  rawSpec.strategySource!.executionBinding = executionBinding(rawSpec);
  const spec = attachAstPhysicsAudit(rawSpec, primary.pool);
  return {
    spec,
    primary,
    title: isVi ? "Bàn 3 Chiến Lược" : "3-Strategy Desk",
    edgeLabel: isVi ? "3 Phương án" : "3 Options",
    replySummary: buildAstGroundedReplySummary(ir, spec, primary, [], effectiveLocale),
  };
}
