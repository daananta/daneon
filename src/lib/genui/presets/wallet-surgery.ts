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
          "portfolioUsd * (effLpAllocPct / 100) * (safeDiv(160 * max(baseApr, 12), 160 + max(baseApr, 12)) / 100) * (horizonDays / 365) * if(abs(solShockPct) > 35, 0.45, 1)",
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
  isVi?: boolean;
}

export function buildWalletSurgerySpec(
  options: BuildWalletSurgeryOptions,
): GenUiAppSpec {
  const { report, pool = null, rebalanceTargetPool = null, isVi = true } = options;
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

  const auditItems = (
    report.auditedHoldings.length > 0
      ? report.auditedHoldings
      : [
          {
            symbol: "USDC",
            mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
            valueUsd: total0,
            weightPct: 100,
            bucket: "stable" as const,
            tokenProgram: "spl-token" as const,
            exitSlippagePct: 0,
            riskLevel: "ok" as const,
            flagsVi: [],
            flagsEn: [],
          },
        ]
  )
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

  const alertMsg = isVi
    ? `Tài sản lớn nhất ${report.topRiskSymbol} (${report.topRiskSharePct.toFixed(0)}%) · ${report.token2022Count} Token-2022 · Trượt giá thoát lệnh tối đa ${report.maxExitSlippagePct.toFixed(2)}%. Kéo thanh tái cân bằng để giảm lỗ khi thị trường sập.`
    : `Top exposure ${report.topRiskSymbol} (${report.topRiskSharePct.toFixed(0)}%) · ${report.token2022Count} Token-2022 · Max exit slippage ${report.maxExitSlippagePct.toFixed(2)}%. Drag the rebalance slider to protect downside.`;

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
          { key: "shiftUsd", formula: `${r0} * (rebalanceShiftPct / 100)` },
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

  const riskyHolding = report.auditedHoldings.find((h) => h.bucket === "risky");
  const rawRiskySym = (
    riskyHolding?.symbol ||
    report.topRiskSymbol ||
    pool?.baseSymbol ||
    "SOL"
  ).trim();
  const riskySym =
    rawRiskySym.toUpperCase() === "USDC" ||
    rawRiskySym.toUpperCase() === "USDT" ||
    rawRiskySym.toUpperCase() === "PAXG"
      ? "SOL"
      : rawRiskySym;
  const solMint = "So11111111111111111111111111111111111111112";
  const usdcMint = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
  const riskyMint =
    riskyHolding?.mint ||
    (pool && pool.baseSymbol.toUpperCase() === riskySym.toUpperCase()
      ? pool.baseMint
      : undefined) ||
    (riskySym.toUpperCase() === "SOL" ? solMint : undefined);
  const paxgMint =
    rebalanceTargetPool &&
    rebalanceTargetPool.baseSymbol.toUpperCase() === "PAXG"
      ? rebalanceTargetPool.baseMint
      : undefined;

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
            ...(pool?.baseSymbol.toUpperCase() === "SOL" && pool.address
              ? { poolAddress: pool.address }
              : {}),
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
            ...(swapTargetAddr && swapTargetSym.toUpperCase() === "PAXG"
              ? { poolAddress: swapTargetAddr }
              : {}),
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
              ...(paxgMint ? { inputMint: paxgMint } : {}),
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
              ...(pool?.baseSymbol.toUpperCase() === "SOL" && pool.address
                ? { poolAddress: pool.address }
                : {}),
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
              ...(pool?.address && pool.baseSymbol.toUpperCase() === riskySym.toUpperCase()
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
              ...(swapTargetAddr && swapTargetSym.toUpperCase() === "PAXG"
                ? { poolAddress: swapTargetAddr }
                : {}),
            },
          ];

  const spec: GenUiAppSpec = {
    version: "1.0",
    badge: isVi ? `Tái cân bằng Ví · ${report.label}` : `Wallet Rebalance · ${report.label}`,
    subtitle: isVi
      ? `Chẩn đoán ${report.tokenCount} token (${formatUsdCompact(total0)}) qua Solana RPC Token-2022 & Jupiter · Mô phỏng tái cân bằng Trước → Sau`
      : `Audited ${report.tokenCount} holdings (${formatUsdCompact(total0)}) via Solana RPC Token-2022 & Jupiter · Before → After Rebalance`,
    swapTargetSymbol: swapTargetSym,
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
              ? "Chuyển sang phòng thủ"
              : "Shift to Defense",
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
            label: isVi ? "Lệnh Swap Jupiter" : "Jupiter Swap Size",
            formula: "shiftUsd",
            format: "usd",
            positiveWhen: "neutral",
          },
        ],
      },
      {
        type: "holdings-audit",
        title: isVi
          ? `Chẩn đoán On-Chain & Trượt giá Jupiter (${report.label})`
          : `On-Chain & Jupiter Exit Audit (${report.label})`,
        walletLabel: report.label,
        items: auditItems,
      },
      ...(report.solCandles90d.length >= 3
        ? [
            {
              type: "historical-backtest" as const,
              title: isVi
                ? "Backtest 90 ngày: Sau vs Trước tái cân bằng"
                : "90d Backtest: Rebalanced vs Original Wallet",
              strategy: "wallet-rebalance" as const,
              symbol: report.topRiskSymbol === "USDC" || report.topRiskSymbol === "PAXG" ? "SOL" : report.topRiskSymbol || "SOL",
              source:
                report.ohlcvSource === "fallback"
                  ? isVi
                    ? "⚠ Chuỗi mô phỏng dự phòng (OHLCV không khả dụng)"
                    : "⚠ Synthetic Fallback Series (OHLCV unavailable)"
                  : report.ohlcvSource === "geckoterminal-public"
                    ? "CoinGecko 90d OHLCV"
                    : "CoinGecko Pro 90d OHLCV",
              ...(report.ohlcvSource === "fallback" ? { isSyntheticFallback: true } : {}),
              hedgeWeightVar: "rebalanceShiftPct",
              goldShareVar: "goldSharePct",
              rebalanceDirection,
              riskyBeforeUsd: r0,
              goldBeforeUsd: g0,
              stableBeforeUsd: s0,
              strategyLabel: isVi ? "Sau tái cân bằng (PAXG + USDC)" : "After Rebalance (PAXG + USDC)",
              benchmarkLabel: isVi ? "Giữ nguyên ví ban đầu" : "Original Wallet",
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

  return verifyAndAttachMathAudit(spec, pool);
}
