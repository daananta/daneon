import { SOL_MINT as solMint, USDC_MINT as usdcMint, CANONICAL_SOLANA_MINTS, detectTokenImpersonation, isWithinStablePeg } from "@/lib/solana-assets";
import { fresh } from "@/lib/market-risk/policy";
import { executionBinding } from "@/lib/strategy-ir/execution-availability";
import { STABLE_MINTS } from "@/lib/wallet-ledger";
import { formatUsdCompact } from "@/lib/format";
import type { GenUiAppSpec } from "@/lib/genui-engine";
import { verifyAndAttachMathAudit } from "@/lib/harness/math-verifier";
import type { WalletSurgeryReport } from "@/lib/solana-wallet-surgery";
import type { SolanaPool } from "@/lib/types";
import { clampNum as clamp } from "@/lib/strategy-ir/formula-helpers";

export function buildWalletPortfolioStressSpec(
  pool: SolanaPool | null,
  initialPortfolioUsd: number,
  isVi = false,
): GenUiAppSpec {
  const sym = pool?.baseSymbol ?? "SOL";
  const maxUsd = Math.max(250_000, Math.round(initialPortfolioUsd * 2.5));
  const stepUsd = initialPortfolioUsd >= 100_000 ? 5_000 : 500;
  return {
    version: "1.0",
    badge: isVi ? "Stress-test danh mục" : "Portfolio Stress Test",
    subtitle: isVi
      ? `Kịch bản giảm giá ${sym}, phí CLMM LP & phòng vệ USDC/PAXG`
      : `${sym} drawdown stress-test, LP fees & USDC/PAXG hedge`,
    inputs: [
      { key: "scenarioAprPct", label: isVi ? "APR phí giả định" : "Assumed fee APR", kind: "slider",
        min: 0, max: 450, step: 0.1, defaultValue: clamp(pool?.estimatedBaseApr ?? 0, 0, 450), unit: "%" },
      {
        key: "portfolioUsd",
        label: isVi ? "Tổng giá trị ví ($)" : "Wallet Value",
        kind: "slider",
        min: 500,
        max: maxUsd,
        step: stepUsd,
        defaultValue: clamp(Math.round(initialPortfolioUsd), 500, maxUsd),
        unit: "$",
      },
      {
        key: "lpAllocPct",
        label: isVi ? "Tỷ trọng CLMM LP (%)" : "CLMM LP Allocation",
        kind: "slider",
        min: 0,
        max: 80,
        step: 1,
        defaultValue: 35,
        unit: "%",
      },
      {
        key: "hedgeAllocPct",
        label: isVi ? "Khiên USDC + PAXG (%)" : "USDC + PAXG Shield",
        kind: "slider",
        min: 0,
        max: 70,
        step: 1,
        defaultValue: 25,
        unit: "%",
      },
      {
        key: "solShockPct",
        label: isVi ? "Kịch bản biến động SOL" : "SOL Shock Scenario",
        kind: "slider",
        min: -50,
        max: 80,
        step: 1,
        defaultValue: -25,
        unit: "%",
      },
      {
        key: "horizonDays",
        label: isVi ? "Kỳ hạn mô phỏng" : "Horizon",
        kind: "slider",
        min: 14,
        max: 180,
        step: 1,
        defaultValue: 90,
        unit: isVi ? "ngày" : "d",
      },
    ],
    computed: [
      { key: "shockRatio", formula: "max(1 + solShockPct / 100, 0.05)" },
      { key: "simPrice", formula: "spotPrice * shockRatio" },
      // Strict capital conservation: effLpAllocPct + effHedgeAllocPct + spotWeightPct === 100%
      { key: "effLpAllocPct", formula: "clamp(lpAllocPct, 0, 100)" },
      { key: "effHedgeAllocPct", formula: "min(hedgeAllocPct, max(100 - effLpAllocPct, 0))" },
      { key: "spotWeightPct", formula: "max(100 - effLpAllocPct - effHedgeAllocPct, 0)" },
      { key: "unhedgedValueUsd", formula: "portfolioUsd * shockRatio" },
      {
        key: "lpFeesUsd",
        formula:
          "portfolioUsd * (effLpAllocPct / 100) * (safeDiv(160 * scenarioAprPct, 160 + scenarioAprPct) / 100) * (horizonDays / 365) * if(abs(solShockPct) > 35, 0.45, 1)",
      },
      {
        key: "lpValueUsd",
        formula: "portfolioUsd * (effLpAllocPct / 100) * sqrt(shockRatio) + lpFeesUsd",
      },
      // Defensive shield: 50% USDC (0% shock) + 50% PAXG (unified +0.10 crash beta, +0.25 rally beta, 0% at 0% shock)
      {
        key: "hedgeValueUsd",
        formula:
          "portfolioUsd * (effHedgeAllocPct / 100) * (0.5 + 0.5 * (1 + (solShockPct / 100) * if(solShockPct < 0, 0.10, 0.25)))",
      },
      { key: "spotValueUsd", formula: "portfolioUsd * (spotWeightPct / 100) * shockRatio" },
      { key: "hedgedValueUsd", formula: "spotValueUsd + lpValueUsd + hedgeValueUsd" },
      { key: "netPnlUsd", formula: "hedgedValueUsd - portfolioUsd" },
      { key: "netPnlVnd", formula: "netPnlUsd * usdToVnd" },
      { key: "drawdownPct", formula: "pct(hedgedValueUsd - portfolioUsd, max(portfolioUsd, 1))" },
      { key: "drawdownSavedUsd", formula: "hedgedValueUsd - unhedgedValueUsd" },
    ],
    widgets: [
      {
        type: "kpi-grid",
        title: isVi ? "Dự phóng Lãi/Lỗ & Phòng vệ Ví" : "Wallet Stress & Yield Projection",
        items: [
          { label: isVi ? "Lãi/Lỗ ròng có phòng vệ" : "Hedged Net PnL", formula: "netPnlUsd", format: "usd_signed", positiveWhen: "gt0" },
          isVi
            ? { label: "Lãi/Lỗ ròng (VND)", formula: "netPnlVnd", format: "vnd", positiveWhen: "gt0" }
            : { label: "Hedged Return (%)", formula: "drawdownPct", format: "pct_signed", positiveWhen: "gt0" },
          { label: isVi ? "Giảm lỗ so với giữ Spot" : "Drawdown Saved vs Spot", formula: "drawdownSavedUsd", format: "usd_signed", positiveWhen: "gt0" },
          { label: isVi ? "Phí LP dự kiến" : "LP Fee Yield", formula: "lpFeesUsd", format: "usd", positiveWhen: "gt0" },
        ],
      },
      {
        type: "alert",
        conditionFormula: "drawdownPct <= -20",
        severity: "danger",
        title: isVi ? "Cảnh báo sụt giảm sâu" : "Deep Portfolio Drawdown",
        message: isVi
          ? "Mức sụt giảm danh mục vượt -20% ở kịch bản này — nên tăng tỷ trọng khiên USDC/PAXG."
          : "Wallet drawdown exceeds -20% under this SOL shock — increase USDC/PAXG shield allocation.",
        metricFormula: "drawdownPct",
        metricFormat: "pct_signed",
      },
      {
        type: "gauge",
        label: isVi ? "Mức độ sụt giảm danh mục" : "Hedged Drawdown Severity",
        valueFormula: "max(-drawdownPct, 0)",
        min: 0,
        max: 60,
        warnAt: 12,
        dangerAt: 25,
        format: "pct",
      },
      {
        type: "chart",
        title: isVi ? "LP + Phòng vệ vs Giữ Spot" : "Hedged + LP vs Spot",
        chartType: "area",
        xVar: "solShockPct",
        xMin: -50,
        xMax: 80,
        steps: 27,
        xLabel: isVi ? "Biến động SOL" : "SOL Shock",
        xFormat: "pct_signed",
        yFormat: "usd_signed",
        referenceXFormula: "solShockPct",
        referenceXLabel: isVi ? "Kịch bản" : "Shock",
        zeroLine: true,
        series: [
          { key: "hedgedPnl", label: isVi ? "LP + Phòng vệ" : "Hedged + LP PnL", formula: "netPnlUsd", color: "emerald" },
          { key: "spotPnl", label: isVi ? "Chỉ giữ Spot" : "Unhedged Spot PnL", formula: "unhedgedValueUsd - portfolioUsd", color: "rose" },
        ],
      },
      {
        type: "scenario-table",
        title: isVi ? "Sốc giá SOL" : "SOL Price Shocks",
        rowVar: "solShockPct",
        rowValues: [-50, -30, -15, 0, 30, 80],
        rowLabel: isVi ? "Biến động SOL" : "SOL Shock",
        rowLabelFormat: "pct_signed",
        columns: [
          { label: isVi ? "Giá SOL" : "SOL Price", formula: "simPrice", format: "price" },
          { label: isVi ? "Lãi/Lỗ có phòng vệ" : "Hedged PnL", formula: "netPnlUsd", format: "usd_signed", highlightNegative: true },
          isVi
            ? { label: "Lãi/Lỗ (VND)", formula: "netPnlVnd", format: "vnd", highlightNegative: true }
            : { label: "PnL (%)", formula: "drawdownPct", format: "pct_signed", highlightNegative: true },
          { label: isVi ? "Tiết kiệm so với Spot" : "Saved vs Spot", formula: "drawdownSavedUsd", format: "usd_signed" },
        ],
      },
      {
        type: "breakdown",
        title: isVi ? "Phân bổ danh mục" : "Portfolio Split",
        items: [
          { label: isVi ? "Spot" : "Spot", formula: "spotValueUsd", format: "usd", color: "sky" },
          { label: isVi ? "CLMM LP + Phí" : "CLMM LP + Fees", formula: "lpValueUsd", format: "usd", color: "emerald" },
          { label: isVi ? "USDC + PAXG" : "USDC + PAXG", formula: "hedgeValueUsd", format: "usd", color: "amber" },
        ],
      },
    ],
  };
}

export interface BuildWalletSurgeryOptions {
  report: WalletSurgeryReport;
  pool?: SolanaPool | null;
  rebalanceTargetPool?: SolanaPool | null;
  solPool?: SolanaPool | null;
  paxgPool?: SolanaPool | null;
  isVi?: boolean;
}

export function buildWalletSurgerySpec(
  options: BuildWalletSurgeryOptions,
): GenUiAppSpec {
  const { report, pool = null, rebalanceTargetPool = null, isVi = true } = options;
  if (report.ledger?.readOnly || report.riskySharePct == null || report.topRiskSharePct == null) throw new Error("Cannot rebalance an incomplete or encumbered wallet");
  const r0 = Math.max(0, Number(report.riskyBeforeUsd.toFixed(2)));
  const g0 = Math.max(0, Number(report.goldBeforeUsd.toFixed(2)));
  const rawS0 = Math.max(0, Number(report.stableBeforeUsd.toFixed(2)));
  // Strict capital conservation: total0 === r0 + g0 + s0 (zero dust phantom loss or penny drift!)
  const total0 = Number((r0 + g0 + rawS0).toFixed(2));
  const s0 = rawS0;

  // Distinguish 3 wallet treasury states accurately (never treat 100% PAXG as 100% USDC!)
  const isStableTreasury = total0 > 0 && r0 < total0 * 0.02 && s0 >= total0 * 0.5;
  const isGoldTreasury =
    !isStableTreasury && total0 > 0 && r0 < total0 * 0.02 && g0 >= total0 * 0.5;
  const rebalanceDirection: "deploy-from-stable" | "deploy-from-gold" | "derisk-to-defense" =
    isStableTreasury
      ? "deploy-from-stable"
      : isGoldTreasury
        ? "deploy-from-gold"
        : "derisk-to-defense";

  const defaultShiftPct =
    isStableTreasury || isGoldTreasury
      ? 35
      : report.riskySharePct >= 75
        ? 35
        : report.riskySharePct >= 45
          ? 25
          : 20;

  const auditItems = report.auditedHoldings
    .slice(0, 8)
    .map((h) => ({
      symbol: h.symbol,
      mint: h.mint,
      valueUsd: h.valueUsd,
      weightPct: h.weightPct,
      bucket: h.bucket,
      tokenProgram: h.tokenProgram,
      exitSlippagePct: h.exitSlippagePct,
      riskLevel: h.riskLevel,
      flags: (isVi ? h.flagsVi : h.flagsEn).slice(0, 4),
    }));

  const showRiskAlert =
    !isStableTreasury &&
    !isGoldTreasury &&
    (report.redFlagCount > 0 || report.riskySharePct >= 65);

  const alertSeverity: "danger" | "warning" =
    report.auditedHoldings.some((h) => h.riskLevel === "danger") ||
    report.riskySharePct >= 85
      ? "danger"
      : "warning";

  const alertTitle = isVi
    ? report.redFlagCount > 0
      ? `Phát hiện ${report.redFlagCount} cảnh báo on-chain · Rủi ro ${report.riskySharePct.toFixed(0)}%`
      : `Tập trung rủi ro cao (${report.riskySharePct.toFixed(0)}% tài sản biến động)`
    : report.redFlagCount > 0
      ? `${report.redFlagCount} On-Chain Alert(s) · ${report.riskySharePct.toFixed(0)}% Volatile Exposure`
      : `High Risk Concentration (${report.riskySharePct.toFixed(0)}% Volatile Exposure)`;

  const impact = report.maxExitSlippagePct == null
    ? (isVi ? "Chưa đủ báo giá bán" : "Exit quotes incomplete")
    : (isVi ? "Tác động giá bán lớn nhất đã đo " : "Highest quoted exit impact ") +
      report.maxExitSlippagePct.toFixed(2) + "%";
  const alertMsg = isVi
    ? `Tỷ trọng ${report.topRiskSymbol} ${report.topRiskSharePct.toFixed(0)}% · ${report.token2022Count} Token-2022 · ${impact}.`
    : `${report.topRiskSymbol} exposure ${report.topRiskSharePct.toFixed(0)}% · ${report.token2022Count} Token-2022 · ${impact}.`;

  // The sell instruction spends one mint. A basket weight is not spendable by that mint.
  const riskyHolding = report.auditedHoldings.find((h) => h.bucket === "risky");
  const sellableUsd = Math.min(r0, riskyHolding?.valueUsd ?? 0);
  const computedVars: GenUiAppSpec["computed"] = isStableTreasury
    ? [
        { key: "shiftUsd", formula: `${s0} * (rebalanceShiftPct / 100)` },
        { key: "shiftLegAUsd", formula: "shiftUsd * (goldSharePct / 100)" },
        { key: "shiftLegBUsd", formula: "shiftUsd * (1 - goldSharePct / 100)" },
        { key: "goldAfterUsd", formula: `${g0} + shiftLegAUsd` },
        { key: "riskyAfterUsd", formula: `${r0} + shiftLegBUsd` },
        { key: "stableAfterUsd", formula: `max(${s0} - shiftUsd, 0)` },
        { key: "shockMult", formula: "max(1 + shockPct / 100, 0.05)" },
        { key: "goldShockMult", formula: "1 + (shockPct / 100) * if(shockPct < 0, 0.10, 0.25)" },
        { key: "beforeValueUsd", formula: `${r0} * shockMult + ${g0} * goldShockMult + ${s0}` },
        { key: "afterValueUsd", formula: "riskyAfterUsd * shockMult + goldAfterUsd * goldShockMult + stableAfterUsd" },
        { key: "beforePnlUsd", formula: `beforeValueUsd - ${total0}` },
        { key: "afterPnlUsd", formula: `afterValueUsd - ${total0}` },
        { key: "drawdownSavedUsd", formula: "afterValueUsd - beforeValueUsd" },
        { key: "beforeCrash30LossUsd", formula: `-(${r0} * 0.30 + ${g0} * 0.03)` },
        { key: "afterCrash30LossUsd", formula: "-(riskyAfterUsd * 0.30 + goldAfterUsd * 0.03)" },
        { key: "crash30SavedUsd", formula: "afterCrash30LossUsd - beforeCrash30LossUsd" },
      ]
    : isGoldTreasury
      ? [
          { key: "shiftUsd", formula: `${g0} * (rebalanceShiftPct / 100)` },
          { key: "shiftLegAUsd", formula: "shiftUsd * (goldSharePct / 100)" },
          { key: "shiftLegBUsd", formula: "shiftUsd * (1 - goldSharePct / 100)" },
          { key: "goldAfterUsd", formula: `max(${g0} - shiftUsd, 0)` },
          { key: "stableAfterUsd", formula: `${s0} + shiftLegAUsd` },
          { key: "riskyAfterUsd", formula: `${r0} + shiftLegBUsd` },
          { key: "shockMult", formula: "max(1 + shockPct / 100, 0.05)" },
          { key: "goldShockMult", formula: "1 + (shockPct / 100) * if(shockPct < 0, 0.10, 0.25)" },
          { key: "beforeValueUsd", formula: `${r0} * shockMult + ${g0} * goldShockMult + ${s0}` },
          { key: "afterValueUsd", formula: "riskyAfterUsd * shockMult + goldAfterUsd * goldShockMult + stableAfterUsd" },
          { key: "beforePnlUsd", formula: `beforeValueUsd - ${total0}` },
          { key: "afterPnlUsd", formula: `afterValueUsd - ${total0}` },
          { key: "drawdownSavedUsd", formula: "afterValueUsd - beforeValueUsd" },
          { key: "beforeCrash30LossUsd", formula: `-(${r0} * 0.30 + ${g0} * 0.03)` },
          { key: "afterCrash30LossUsd", formula: "-(riskyAfterUsd * 0.30 + goldAfterUsd * 0.03)" },
          { key: "crash30SavedUsd", formula: "afterCrash30LossUsd - beforeCrash30LossUsd" },
        ]
      : [
          { key: "shiftUsd", formula: `${sellableUsd} * (rebalanceShiftPct / 100)` },
          { key: "shiftLegAUsd", formula: "shiftUsd * (goldSharePct / 100)" },
          { key: "shiftLegBUsd", formula: "shiftUsd * (1 - goldSharePct / 100)" },
          { key: "riskyAfterUsd", formula: `max(${r0} - shiftUsd, 0)` },
          { key: "goldAfterUsd", formula: `${g0} + shiftLegAUsd` },
          { key: "stableAfterUsd", formula: `${s0} + shiftLegBUsd` },
          { key: "shockMult", formula: "max(1 + shockPct / 100, 0.05)" },
          { key: "goldShockMult", formula: "1 + (shockPct / 100) * if(shockPct < 0, 0.10, 0.25)" },
          { key: "beforeValueUsd", formula: `${r0} * shockMult + ${g0} * goldShockMult + ${s0}` },
          { key: "afterValueUsd", formula: "riskyAfterUsd * shockMult + goldAfterUsd * goldShockMult + stableAfterUsd" },
          { key: "beforePnlUsd", formula: `beforeValueUsd - ${total0}` },
          { key: "afterPnlUsd", formula: `afterValueUsd - ${total0}` },
          { key: "drawdownSavedUsd", formula: "afterValueUsd - beforeValueUsd" },
          { key: "beforeCrash30LossUsd", formula: `-(${r0} * 0.30 + ${g0} * 0.03)` },
          { key: "afterCrash30LossUsd", formula: "-(riskyAfterUsd * 0.30 + goldAfterUsd * 0.03)" },
          { key: "crash30SavedUsd", formula: "afterCrash30LossUsd - beforeCrash30LossUsd" },
        ];

  const swapTargetSym =
    rebalanceTargetPool?.baseSymbol || (isStableTreasury ? "SOL" : "PAXG");
  const swapTargetAddr = rebalanceTargetPool?.address || undefined;

  const riskyMint = riskyHolding?.mint;
  const rawSym = (riskyHolding?.symbol || report.topRiskSymbol || "").trim();
  const identity = detectTokenImpersonation(rawSym, riskyMint);
  const ambiguous = !rawSym || rawSym === "—" || identity.isFakeCanonical || identity.isHomograph;
  const riskySym = ambiguous && riskyMint ? riskyMint.slice(0, 4) + "…" + riskyMint.slice(-4) : rawSym;
  const solPool = options.solPool ?? (pool?.baseMint === solMint ? pool : null);
  const paxgPool = options.paxgPool ?? (rebalanceTargetPool?.baseSymbol.toUpperCase() === "PAXG" ? rebalanceTargetPool : null);
  const paxgMint = paxgPool?.baseMint && CANONICAL_SOLANA_MINTS.PAXG.has(paxgPool.baseMint) ? paxgPool.baseMint : undefined;

  // Treasury totals are useful for a scenario. A debit needs one specific, spendable mint.
  const rows = report.ledger?.spotRows ?? [];
  const debitMint = isStableTreasury ? usdcMint : isGoldTreasury ? paxgMint : riskyMint;
  const debitUsd = isStableTreasury ? s0 : isGoldTreasury ? g0 : sellableUsd;
  const holding = rows.find(h => h.mint === debitMint);
  const fundingMismatch = !holding || !(debitUsd > 0) || Math.abs(holding.valueUsd - debitUsd) > 0.005001 ||
    (isStableTreasury && rows.some(h => STABLE_MINTS.has(h.mint) && (h.mint !== usdcMint || !isWithinStablePeg(h.priceUsd)))) ||
    (isGoldTreasury && rows.some(h => CANONICAL_SOLANA_MINTS.PAXG.has(h.mint) && h.mint !== paxgMint));
  const needsSol = isStableTreasury || isGoldTreasury;
  const identityMismatch = !paxgMint || paxgPool?.baseSymbol.toUpperCase() !== "PAXG" ||
    (needsSol && (solPool?.baseMint !== solMint || !["SOL", "WSOL"].includes(solPool.baseSymbol.toUpperCase()))) ||
    (!needsSol && (ambiguous || !riskyMint || riskyMint === usdcMint)) ||
    !rebalanceTargetPool || rebalanceTargetPool.address !== (isStableTreasury ? solPool : paxgPool)?.address ||
    rebalanceTargetPool.baseMint !== (isStableTreasury ? solMint : paxgMint) ||
    [rebalanceTargetPool, paxgPool, ...(needsSol ? [solPool] : [])].some(p => !p?.address || p.suspiciousFlags?.length);
  const times = [Date.parse(report.fetchedAt), paxgPool?.observation?.observedAt ?? 0,
    rebalanceTargetPool?.observation?.observedAt ?? 0, ...(needsSol ? [solPool?.observation?.observedAt ?? 0] : [])];
  const now = Date.now();
  const projectionOnly = identityMismatch ? "identity" : fundingMismatch ? "funding" :
    times.every(t => fresh(t, now)) ? undefined : "stale";

  const rebalanceExecutionSteps: NonNullable<GenUiAppSpec["executionSteps"]> =
    isStableTreasury
      ? [
          {
            id: "step_rebal_buy_sol",
            protocol: "jupiter",
            action: "swap",
            title: isVi ? "Mua SOL qua Jupiter" : "Swap USDC → SOL via Jupiter",
            subtitle: isVi
              ? "Phân bổ một phần USDC sang SOL theo tỷ trọng tái cân bằng"
              : "Deploy USDC tranche into SOL via Jupiter",
            inputSymbol: "USDC",
            outputSymbol: "SOL",
            amountFormula: "shiftLegBUsd",
            fundingSource: "wallet",
            conditionFormula: "shiftLegBUsd >= 1",
            inputMint: usdcMint,
            outputMint: solMint,
            ...(solPool?.baseMint === solMint ? { poolAddress: solPool.address } : {}),
          },
          {
            id: "step_rebal_buy_paxg",
            protocol: "jupiter",
            action: "swap",
            title: isVi ? "Mua PAXG qua Jupiter" : "Swap USDC → PAXG via Jupiter",
            subtitle: isVi
              ? "Đổi USDC sang Vàng PAXG để phòng vệ rủi ro qua Jupiter"
              : "Route USDC into PAXG Gold defensive reserve via Jupiter",
            inputSymbol: "USDC",
            outputSymbol: "PAXG",
            amountFormula: "shiftLegAUsd",
            fundingSource: "wallet",
            conditionFormula: "shiftLegAUsd >= 1",
            inputMint: usdcMint,
            ...(paxgMint ? { outputMint: paxgMint } : {}),
            ...(paxgPool && paxgMint ? { poolAddress: paxgPool.address } : {}),
          },
        ]
      : isGoldTreasury
        ? [
            {
              id: "step_rebal_sell_paxg",
              protocol: "jupiter",
              action: "swap",
              title: isVi
                ? "Bán PAXG → USDC qua Jupiter"
                : "Sell PAXG → USDC via Jupiter",
              subtitle: isVi
                ? "Chuyển phần PAXG tái cân bằng về USDC thanh khoản cao qua Jupiter"
                : "Sell rebalanced PAXG slice into liquid USDC via Jupiter",
              inputSymbol: "PAXG",
              outputSymbol: "USDC",
              amountFormula: "shiftUsd",
              fundingSource: "wallet",
              conditionFormula: "shiftUsd >= 1",
              ...(paxgMint ? { inputMint: paxgMint, poolAddress: paxgPool?.address } : {}),
              outputMint: usdcMint,
            },
            {
              id: "step_rebal_buy_sol",
              protocol: "jupiter",
              action: "swap",
              title: isVi
                ? "Mua SOL từ tiền bán PAXG qua Jupiter"
                : "Buy SOL from PAXG Proceeds via Jupiter",
              subtitle: isVi
                ? "Đa dạng hóa phần tăng trưởng sang SOL (phần USDC còn lại làm đệm)"
                : "Deploy growth tranche into SOL (remaining USDC stays as reserve)",
              inputSymbol: "USDC",
              outputSymbol: "SOL",
              amountFormula: "shiftLegBUsd",
              fundedByPriorSell: true,
              fundingSource: "prior-step",
              dependsOnStepId: "step_rebal_sell_paxg",
              conditionFormula: "shiftLegBUsd >= 1",
              inputMint: usdcMint,
              outputMint: solMint,
              ...(solPool?.baseMint === solMint ? { poolAddress: solPool.address } : {}),
            },
          ]
        : [
            {
              id: "step_rebal_sell_risky",
              protocol: "jupiter",
              action: "swap",
              title: isVi
                ? `Bán ${riskySym} → USDC qua Jupiter`
                : `Sell ${riskySym} → USDC via Jupiter`,
              subtitle: isVi
                ? `Chốt phần ${riskySym} tái cân bằng sang USDC để giảm rủi ro sụt giảm`
                : `Sell rebalanced ${riskySym} slice into USDC via Jupiter`,
              inputSymbol: riskySym,
              outputSymbol: "USDC",
              amountFormula: "shiftUsd",
              fundingSource: "wallet",
              conditionFormula: "shiftUsd >= 1",
              ...(riskyMint ? { inputMint: riskyMint } : {}),
              outputMint: usdcMint,
              ...(pool?.address && pool.baseMint === riskyMint
                ? { poolAddress: pool.address }
                : {}),
            },
            {
              id: "step_rebal_buy_paxg",
              protocol: "jupiter",
              action: "swap",
              title: isVi
                ? "Mua Vàng PAXG từ tiền bán qua Jupiter"
                : "Buy PAXG Gold from Proceeds via Jupiter",
              subtitle: isVi
                ? "Chuyển tỷ trọng phòng thủ sang Vàng PAXG (phần USDC còn lại giữ làm đệm)"
                : "Allocate defensive tranche into PAXG Gold (remaining USDC stays as cash buffer)",
              inputSymbol: "USDC",
              outputSymbol: "PAXG",
              amountFormula: "shiftLegAUsd",
              fundedByPriorSell: true,
              fundingSource: "prior-step",
              dependsOnStepId: "step_rebal_sell_risky",
              conditionFormula: "shiftLegAUsd >= 1",
              inputMint: usdcMint,
              ...(paxgMint ? { outputMint: paxgMint } : {}),
              ...(paxgPool && paxgMint ? { poolAddress: paxgPool.address } : {}),
            },
          ];

  const spec: GenUiAppSpec = {
    version: "1.0",
    badge: isVi ? `Tái cân bằng Ví · ${report.label}` : `Wallet Rebalance · ${report.label}`,
    subtitle: isVi
      ? `Kiểm tra ${auditItems.length}/${report.tokenCount} token theo giá trị (${formatUsdCompact(total0)}) · Mô phỏng tái cân bằng`
      : `Checked ${auditItems.length} of ${report.tokenCount} holdings by value (${formatUsdCompact(total0)}) · Rebalance scenario`,
    swapTargetSymbol: swapTargetSym,
    projectionOnly,
    ...(rebalanceTargetPool ? {
      evaluatedSpotSymbol: rebalanceTargetPool.baseSymbol,
      evaluatedSpotMint: rebalanceTargetPool.baseMint,
      evaluatedSpotPriceUsd: rebalanceTargetPool.priceUsd,
    } : {}),
    ...(swapTargetAddr ? { swapTargetPoolAddress: swapTargetAddr } : {}),
    inputs: [
      {
        key: "rebalanceShiftPct",
        label: isStableTreasury
          ? isVi
            ? "Phân bổ sang SOL+PAXG"
            : "Deploy to SOL+PAXG"
          : isGoldTreasury
            ? isVi
              ? "Đa dạng hóa sang SOL+USDC"
              : "Diversify to SOL+USDC"
            : isVi
              ? `Bán ${riskySym} (%)`
              : `Sell ${riskySym} (%)`,
        kind: "slider",
        min: 0,
        max: 80,
        step: 1,
        defaultValue: defaultShiftPct,
        unit: "%",
      },
      {
        key: "goldSharePct",
        label: isGoldTreasury
          ? isVi
            ? "Tỷ trọng USDC (%)"
            : "USDC Share (%)"
          : isVi
            ? "Tỷ trọng PAXG (%)"
            : "PAXG Share (%)",
        kind: "slider",
        min: 0,
        max: 80,
        step: 1,
        defaultValue: 40,
        unit: "%",
      },
      {
        key: "shockPct",
        label: isVi ? "Kịch bản sốc giá" : "Market Shock",
        kind: "slider",
        min: -50,
        max: 40,
        step: 1,
        defaultValue: -30,
        unit: "%",
      },
    ],
    computed: computedVars,
    widgets: [
      ...(showRiskAlert
        ? [
            {
              type: "alert" as const,
              conditionFormula: "rebalanceShiftPct <= 80",
              severity: alertSeverity,
              title: alertTitle,
              message: alertMsg,
              metricFormula: "beforeCrash30LossUsd",
              metricFormat: "usd_signed" as const,
            },
          ]
        : []),
      {
        type: "kpi-grid",
        title: isVi ? "Hiệu quả Tái cân bằng (Trước → Sau)" : "Rebalance Impact (Before → After)",
        items: [
          {
            label: isVi ? "PnL kịch bản Trước" : "Scenario PnL Before",
            formula: "beforePnlUsd",
            format: "usd_signed",
            positiveWhen: "gt0",
          },
          {
            label: isVi ? "PnL kịch bản Sau" : "Scenario PnL After",
            formula: "afterPnlUsd",
            format: "usd_signed",
            positiveWhen: "gt0",
          },
          {
            label: isStableTreasury
              ? isVi
                ? "Chênh lệch kịch bản"
                : "Scenario Delta"
              : isVi
                ? "Tiền cứu được (vs ví cũ)"
                : "Saved vs Original",
            formula: "drawdownSavedUsd",
            format: "usd_signed",
            positiveWhen: "gt0",
          },
          {
            label: isVi ? "Vốn dự kiến tái cân bằng" : "Modeled rebalance amount",
            formula: "shiftUsd",
            format: "usd",
            positiveWhen: "neutral",
          },
        ],
      },
      ...(auditItems.length ? [{
        type: "holdings-audit" as const,
        title: isVi
          ? `Chẩn đoán On-Chain & Trượt giá Jupiter (${report.label})`
          : `On-Chain & Jupiter Exit Audit (${report.label})`,
        walletLabel: report.label,
        ...(Date.parse(report.fetchedAt) > 0 ? { balance: {
          source: report.source, observedAt: Date.parse(report.fetchedAt),
          ...(report.source === "mainnet-rpc" && report.balanceSlot ? { slot: report.balanceSlot } : {}),
        } } : {}),
        items: auditItems,
      }] : []),
      ...(report.solCandles90d.length >= 3
        ? [
            {
              type: "historical-backtest" as const,
              title: isVi
                ? "Mô phỏng tái cân bằng theo giá SOL"
                : "Rebalance scenario · SOL proxy for volatile holdings",
              strategy: "wallet-rebalance" as const,
              symbol: "SOL",
              source:
                report.ohlcvSource === "fallback"
                  ? isVi
                    ? "⚠ Chuỗi mô phỏng dự phòng (OHLCV không khả dụng)"
                    : "⚠ Synthetic Fallback Series (OHLCV unavailable)"
                  : report.ohlcvSource === "geckoterminal-public"
                    ? "GeckoTerminal OHLCV"
                    : "CoinGecko OHLCV",
              ...(report.ohlcvSource === "fallback" ? { isSyntheticFallback: true } : {}),
              hedgeWeightVar: "rebalanceShiftPct",
              goldShareVar: "goldSharePct",
              rebalanceDirection,
              riskyBeforeUsd: r0,
              sellableUsd,
              goldBeforeUsd: g0,
              stableBeforeUsd: s0,
              strategyLabel: isVi ? "Sau tái cân bằng (mô hình)" : "After rebalance (model)",
              benchmarkLabel: isVi ? "Ban đầu (theo SOL)" : "Before (SOL proxy)",
              candles: report.solCandles90d,
              ...(report.goldCandles90d.length >= 2
                ? { goldCandles: report.goldCandles90d }
                : {}),
            },
          ]
        : []),
      {
        type: "scenario-table",
        title: isVi
          ? "So sánh Trước vs Sau Tái cân bằng theo kịch bản thị trường"
          : "Before vs After Rebalance Across Market Shocks",
        rowVar: "shockPct",
        rowValues: [-40, -30, -15, 0, 20, 40],
        rowLabel: isVi ? "Sốc giá" : "Shock",
        rowLabelFormat: "pct_signed",
        columns: [
          {
            label: isVi ? "PnL Trước ($)" : "Before PnL ($)",
            formula: "beforePnlUsd",
            format: "usd_signed",
            highlightNegative: true,
          },
          {
            label: isVi ? "PnL Sau ($)" : "After PnL ($)",
            formula: "afterPnlUsd",
            format: "usd_signed",
            highlightNegative: true,
          },
          {
            label: isVi ? "Chênh lệch ($)" : "Saved / Diff ($)",
            formula: "drawdownSavedUsd",
            format: "usd_signed",
            highlightNegative: true,
          },
        ],
      },
      {
        type: "chart",
        title: isVi ? "Đường cong Lời/Lỗ: Sau vs Trước Tái cân bằng" : "Payoff Curve: After vs Before Rebalance",
        chartType: "area",
        xVar: "shockPct",
        xMin: -50,
        xMax: 40,
        steps: 19,
        xLabel: isVi ? "Sốc thị trường" : "Market Shock",
        xFormat: "pct_signed",
        yFormat: "usd_signed",
        referenceXFormula: "shockPct",
        referenceXLabel: isVi ? "Kịch bản" : "Shock",
        zeroLine: true,
        series: [
          {
            key: "afterPnl",
            label: isVi ? "Sau tái cân bằng" : "After Rebalance",
            formula: "afterPnlUsd",
            color: "emerald",
          },
          {
            key: "beforePnl",
            label: isVi ? "Trước tái cân bằng" : "Before Rebalance",
            formula: "beforePnlUsd",
            color: "rose",
          },
        ],
      },
      {
        type: "breakdown",
        title: isVi
          ? "Cơ cấu ví Sau tái cân bằng (Crypto + Vàng PAXG + USDC)"
          : "Post-Rebalance Wallet Split (Crypto + PAXG Gold + USDC)",
        items: [
          {
            label: isVi ? "Nhóm tài sản biến động" : "Volatile Crypto",
            formula: "riskyAfterUsd",
            format: "usd",
            color: "sky",
          },
          {
            label: isVi ? "Vàng RWA (PAXG)" : "RWA Gold (PAXG)",
            formula: "goldAfterUsd",
            format: "usd",
            color: "amber",
          },
          {
            label: isVi ? "USDC / Stablecoin" : "USDC / Stablecoins",
            formula: "stableAfterUsd",
            format: "usd",
            color: "emerald",
          },
        ],
      },
    ],
    executionSteps: rebalanceExecutionSteps,
  };

  const verified = verifyAndAttachMathAudit(spec, pool);
  if (projectionOnly) return verified;
  const ready = { ...verified, walletExecution: { observedAt: Math.min(...times), binding: "" } };
  ready.walletExecution.binding = executionBinding(ready);
  return ready;
}
