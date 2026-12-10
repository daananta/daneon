import type { GenUiAppSpec } from "@/lib/genui-engine";
import { verifyAndAttachMathAudit } from "@/lib/harness/math-verifier";
import { computeClmmBaseWeight } from "@/lib/harness/quant-calculator";
import { clamp } from "../intent";
import type { MultiPoolScanEvidence } from "../types";

export interface BuildMultiPoolLossBudgetOptions {
  scan: MultiPoolScanEvidence;
  capitalUsd?: number;
  maxLossUsd?: number;
  horizonDays?: number;
  crashShockPct?: number;
  isVi?: boolean;
}

export function buildMultiPoolLossBudgetSpec(
  options: BuildMultiPoolLossBudgetOptions,
): GenUiAppSpec {
  const { scan, capitalUsd, maxLossUsd, horizonDays, crashShockPct, isVi = true } = options;
  const primary = scan.primaryCrypto;
  const gold = scan.goldRwa;

  const crashDepthPct =
    crashShockPct !== undefined && Number.isFinite(crashShockPct) && crashShockPct !== 0
      ? Math.round(clamp(Math.abs(crashShockPct), 10, 75))
      : 30;
  const crashShock = -crashDepthPct;
  const crashRatio = Number((1 - crashDepthPct / 100).toFixed(4));
  // Unified PAXG crash beta = 0.10 of crypto crash depth (e.g. 0.03 at -30%, 0.045 at -45%)
  const goldCrashLossRate = Number(((crashDepthPct / 100) * 0.10).toFixed(4));
  const budgetRatioCap = Math.max(0.45, Number((crashDepthPct / 100).toFixed(2)));

  const primarySym = primary.pool.baseSymbol;
  const quoteSym = primary.pool.quoteSymbol || "USDC";
  const goldSym = gold?.pool.baseSymbol ?? "PAXG";

  const dexText = `${primary.pool.dexId ?? ""} ${primary.pool.dexName ?? ""}`.toLowerCase();
  const lpProtocol: "orca" | "raydium" | "meteora" = dexText.includes("raydium")
    ? "raydium"
    : dexText.includes("meteora")
      ? "meteora"
      : "orca";
  const lpDexLabel =
    lpProtocol === "raydium"
      ? "Raydium CLMM"
      : lpProtocol === "meteora"
        ? "Meteora DLMM"
        : "Orca Whirlpool";

  const rawCap =
    capitalUsd !== undefined && Number.isFinite(capitalUsd) && capitalUsd >= 500
      ? Math.round(capitalUsd)
      : 3_000;
  const maxCap = Math.max(50_000, Math.ceil((rawCap * 4) / 500) * 500);
  const capDefault = Math.round(clamp(rawCap, 500, maxCap) / 500) * 500;

  const rawLossBudget =
    maxLossUsd !== undefined && Number.isFinite(maxLossUsd) && maxLossUsd >= 50
      ? Math.round(maxLossUsd)
      : Math.round(capDefault * 0.1);
  const maxBudget = Math.max(
    5_000,
    Math.ceil((Math.max(rawLossBudget * 3, capDefault * 0.5)) / 50) * 50,
  );
  const lossBudgetDefault = Math.round(clamp(rawLossBudget, 50, maxBudget) / 50) * 50;

  const daysDefault =
    horizonDays !== undefined && Number.isFinite(horizonDays)
      ? Math.round(clamp(horizonDays, 7, 180))
      : 30;

  // Honest single-pool APRs directly from primary SOL/USDC live telemetry (zero ghost secondary asset blend!)
  const safeApr = Number(clamp(primary.smoothAprWidePct, 8, 220).toFixed(1));
  const balApr = Number(clamp(primary.smoothAprMidPct, 10, 235).toFixed(1));
  const aggApr = Number(clamp(primary.smoothAprTightPct, 12, 250).toFixed(1));

  const safePoolsLabel = `${primarySym}/${quoteSym} (±35%) + ${goldSym} + USDC`;
  const balPoolsLabel = `${primarySym}/${quoteSym} (±22%) + ${goldSym} + USDC`;
  const aggPoolsLabel = `${primarySym}/${quoteSym} (±12%) + ${goldSym} + USDC`;

  // Exact piecewise Uniswap V3 CLMM crash loss rates at crashRatio matching safeV3Ret / balV3Ret / aggV3Ret
  const computeV3CrashLossRate = (r: number): number => {
    const sqA = Math.sqrt(1 - r);
    const sqB = Math.sqrt(1 + r);
    const u0 = (1 - sqA) + (1 - 1 / sqB);
    const valRatio =
      crashRatio <= 1 - r
        ? ((1 / sqA - 1 / sqB) / u0) * crashRatio
        : (2 * Math.sqrt(crashRatio) - sqA - crashRatio / sqB) / u0;
    return Number(Math.max(0.01, 1 - valRatio).toFixed(6));
  };
  const safeLossRate = computeV3CrashLossRate(0.35);
  const balLossRate = computeV3CrashLossRate(0.22);
  const aggLossRate = computeV3CrashLossRate(0.12);
  const balBaseWeight = computeClmmBaseWeight(22, 22);
  const shockTableRows =
    crashDepthPct === 30
      ? [-40, -30, -15, 0, 25]
      : Array.from(new Set([crashShock, -30, -15, 0, 25])).sort((a, b) => a - b);

  const spec: GenUiAppSpec = {
    version: "1.0",
    badge: isVi ? "Bàn 3 Chiến Lược · Ngân Sách Lỗ" : "3-Strategy Loss-Budget Desk",
    subtitle: isVi
      ? `Quét ${scan.scannedCount} pool Solana & RWA (lọc ${scan.filteredOutCount} pool rủi ro) · Tự cân tỷ trọng LP + Vàng ${goldSym} + USDC theo trần chịu lỗ`
      : `Scanned ${scan.scannedCount} Solana & RWA pools (filtered ${scan.filteredOutCount} risky) · Auto-sizes LP + ${goldSym} Gold + USDC to fit max loss budget`,
    swapTargetSymbol: primarySym,
    ...(primary.pool.address ? { swapTargetPoolAddress: primary.pool.address } : {}),
    inputs: [
      {
        key: "capitalUsd",
        label: isVi ? "Tổng vốn ($)" : "Total Capital ($)",
        kind: "slider",
        min: 500,
        max: maxCap,
        step: 500,
        defaultValue: capDefault,
        unit: "$",
      },
      {
        key: "maxLossBudgetUsd",
        label: isVi ? `Ngưỡng lỗ tối đa (-${crashDepthPct}%)` : `Max Loss Budget (-${crashDepthPct}%)`,
        kind: "slider",
        min: 50,
        max: maxBudget,
        step: 50,
        defaultValue: lossBudgetDefault,
        unit: "$",
      },
      {
        key: "horizonDays",
        label: isVi ? "Kỳ hạn dòng tiền" : "Cashflow Horizon",
        kind: "slider",
        min: 7,
        max: 180,
        step: 1,
        defaultValue: daysDefault,
        unit: isVi ? "ngày" : "d",
      },
      {
        key: "goldShareOfHedgePct",
        label: isVi ? `Tỷ lệ ${goldSym} trong khiên (%)` : `${goldSym} % of Shield`,
        kind: "slider",
        min: 0,
        max: 80,
        step: 1,
        defaultValue: 40,
        unit: "%",
      },
    ],
    computed: [
      { key: "hedgeLossRate", formula: `(goldShareOfHedgePct / 100) * ${goldCrashLossRate}` },
      { key: "budgetRatio", formula: `clamp(safeDiv(maxLossBudgetUsd, max(capitalUsd, 1)), 0, ${budgetRatioCap})` },
      // Tier 1: An toàn (Safe, ±35%) — budget-constrained frontier at ~60% of max loss cap
      {
        key: "safeLpWeightPct",
        formula: `clamp(floor(safeDiv(max(budgetRatio * 0.60 - hedgeLossRate, 0), max(${safeLossRate} - hedgeLossRate, 0.05)) * 100), 0, 50)`,
      },
      {
        key: "safeGoldWeightPct",
        formula: `min(round((100 - safeLpWeightPct) * (goldShareOfHedgePct / 100)), floor(clamp(safeDiv(max(budgetRatio * 0.605 - (safeLpWeightPct / 100) * ${safeLossRate}, 0), ${goldCrashLossRate}) * 100, 0, 100 - safeLpWeightPct)))`,
      },
      {
        key: "safeUsdcWeightPct",
        formula: "max(0, 100 - safeLpWeightPct - safeGoldWeightPct)",
      },
      {
        key: "safeCrashLossUsd",
        formula: `-(capitalUsd * (safeLpWeightPct / 100) * ${safeLossRate} + capitalUsd * (safeGoldWeightPct / 100) * ${goldCrashLossRate})`,
      },
      {
        key: "safeLpFeeUsd",
        formula: `capitalUsd * (safeLpWeightPct / 100) * (${safeApr} / 100) * (horizonDays / 365)`,
      },
      {
        key: "safeUsdcYieldUsd",
        formula: "capitalUsd * (safeUsdcWeightPct / 100) * 0.045 * (horizonDays / 365)",
      },
      {
        key: "safeExpectedYieldUsd",
        formula: "safeLpFeeUsd + safeUsdcYieldUsd",
      },
      // Tier 2: Cân bằng (Balanced, ±22%, Recommended) — budget-constrained frontier at ~88% of max loss cap
      {
        key: "balLpWeightPct",
        formula: `clamp(floor(safeDiv(max(budgetRatio * 0.88 - hedgeLossRate, 0), max(${balLossRate} - hedgeLossRate, 0.05)) * 100), 0, 75)`,
      },
      { key: "balHedgeWeightPct", formula: "100 - balLpWeightPct" },
      {
        key: "balGoldWeightPct",
        formula: `min(round(balHedgeWeightPct * (goldShareOfHedgePct / 100)), floor(clamp(safeDiv(max(budgetRatio * 0.885 - (balLpWeightPct / 100) * ${balLossRate}, 0), ${goldCrashLossRate}) * 100, 0, balHedgeWeightPct)))`,
      },
      {
        key: "balUsdcWeightPct",
        formula: "max(0, 100 - balLpWeightPct - balGoldWeightPct)",
      },
      {
        key: "balCrashLossUsd",
        formula: `-(capitalUsd * (balLpWeightPct / 100) * ${balLossRate} + capitalUsd * (balGoldWeightPct / 100) * ${goldCrashLossRate})`,
      },
      {
        key: "balLpFeeUsd",
        formula: `capitalUsd * (balLpWeightPct / 100) * (${balApr} / 100) * (horizonDays / 365)`,
      },
      {
        key: "balUsdcYieldUsd",
        formula: "capitalUsd * (balUsdcWeightPct / 100) * 0.045 * (horizonDays / 365)",
      },
      {
        key: "balExpectedYieldUsd",
        formula: "balLpFeeUsd + balUsdcYieldUsd",
      },
      // Tier 3: Tối ưu phí (Max Fee, ±12%) — budget-constrained frontier right at ~98–99% of max loss cap (strictly <= budget!)
      {
        key: "aggLpWeightPct",
        formula: `clamp(floor(safeDiv(max(budgetRatio * 0.99 - hedgeLossRate, 0), max(${aggLossRate} - hedgeLossRate, 0.05)) * 100), 0, 90)`,
      },
      {
        key: "aggGoldWeightPct",
        formula: `min(round((100 - aggLpWeightPct) * (goldShareOfHedgePct / 100)), floor(clamp(safeDiv(max(budgetRatio * 0.995 - (aggLpWeightPct / 100) * ${aggLossRate}, 0), ${goldCrashLossRate}) * 100, 0, 100 - aggLpWeightPct)))`,
      },
      {
        key: "aggUsdcWeightPct",
        formula: "max(0, 100 - aggLpWeightPct - aggGoldWeightPct)",
      },
      {
        key: "aggCrashLossUsd",
        formula: `-(capitalUsd * (aggLpWeightPct / 100) * ${aggLossRate} + capitalUsd * (aggGoldWeightPct / 100) * ${goldCrashLossRate})`,
      },
      {
        key: "aggLpFeeUsd",
        formula: `capitalUsd * (aggLpWeightPct / 100) * (${aggApr} / 100) * (horizonDays / 365)`,
      },
      {
        key: "aggUsdcYieldUsd",
        formula: "capitalUsd * (aggUsdcWeightPct / 100) * 0.045 * (horizonDays / 365)",
      },
      {
        key: "aggExpectedYieldUsd",
        formula: "aggLpFeeUsd + aggUsdcYieldUsd",
      },
      // Balanced USD breakdown & SSOT execution amounts (3 mutually exclusive buckets, sum = capitalUsd)
      { key: "balLpCapitalUsd", formula: "capitalUsd * (balLpWeightPct / 100)" },
      { key: "balLpBaseEntryUsd", formula: `balLpCapitalUsd * ${balBaseWeight.toFixed(6)}` },
      { key: "balGoldCapitalUsd", formula: "capitalUsd * (balGoldWeightPct / 100)" },
      { key: "balUsdcCapitalUsd", formula: "capitalUsd * (balUsdcWeightPct / 100)" },
      { key: "balWithinBudget", formula: "if(abs(balCrashLossUsd) <= maxLossBudgetUsd + 0.5, 1, 0)" },
      // Multi-shock stress evaluation across all 3 tiers using EXACT piecewise Uniswap V3 CLMM payoff
      // (strictly capped above upper bound Pb, 100% base-asset slope below Pa, 0% LP fees out of range)
      { key: "shockPct", formula: String(crashShock) },
      { key: "shockRatio", formula: "max(1 + shockPct / 100, 0.05)" },
      { key: "holdBaseShockPnlUsd", formula: "capitalUsd * (shockPct / 100)" },
      ...([
        { key: "safeV3Ret", r: 0.35 },
        { key: "balV3Ret", r: 0.22 },
        { key: "aggV3Ret", r: 0.12 },
      ].map(({ key, r }) => {
        const sqA = Math.sqrt(1 - r);
        const sqB = Math.sqrt(1 + r);
        const u0 = (1 - sqA) + (1 - 1 / sqB);
        const belowSlope = (1 / sqA - 1 / sqB) / u0;
        const aboveVal = (sqB - sqA) / u0;
        const invU0 = 1 / u0;
        return {
          key,
          formula: `if(shockRatio <= ${(1 - r).toFixed(2)}, ${belowSlope.toFixed(6)} * shockRatio - 1, if(shockRatio >= ${(1 + r).toFixed(2)}, ${(aboveVal - 1).toFixed(6)}, ${invU0.toFixed(6)} * (2 * sqrt(shockRatio) - ${sqA.toFixed(6)} - shockRatio / ${sqB.toFixed(6)}) - 1))`,
        };
      })),
      {
        key: "safeShockPnlUsd",
        formula: "capitalUsd * (safeLpWeightPct / 100) * safeV3Ret + capitalUsd * (safeGoldWeightPct / 100) * (shockPct / 100) * if(shockPct < 0, 0.10, 0.25) + safeLpFeeUsd * if(abs(shockPct) < 35, 1, 0) + safeUsdcYieldUsd",
      },
      {
        key: "balShockPnlUsd",
        formula: "capitalUsd * (balLpWeightPct / 100) * balV3Ret + capitalUsd * (balGoldWeightPct / 100) * (shockPct / 100) * if(shockPct < 0, 0.10, 0.25) + balLpFeeUsd * if(abs(shockPct) < 22, 1, 0) + balUsdcYieldUsd",
      },
      {
        key: "aggShockPnlUsd",
        formula: "capitalUsd * (aggLpWeightPct / 100) * aggV3Ret + capitalUsd * (aggGoldWeightPct / 100) * (shockPct / 100) * if(shockPct < 0, 0.10, 0.25) + aggLpFeeUsd * if(abs(shockPct) < 12, 1, 0) + aggUsdcYieldUsd",
      },
    ],
    widgets: [
      {
        type: "alert",
        conditionFormula: "balWithinBudget == 0",
        severity: "warning",
        title: isVi
          ? "Ngưỡng lỗ rất chặt so với quy mô vốn"
          : "Very Tight Loss Budget vs Capital",
        message: isVi
          ? "Trần lỗ hiện tại thấp hơn mức sàn phòng thủ tối thiểu — hệ thống đã tự hạ tỷ trọng LP xuống mức tối thiểu để giữ an toàn vốn."
          : "Current loss budget is below the minimum defensive floor — LP allocation has been automatically reduced to protect principal.",
        metricFormula: "balCrashLossUsd",
        metricFormat: "usd_signed",
      },
      {
        type: "kpi-grid",
        title: isVi ? "Tóm tắt Phương án Cân bằng (Khuyên dùng)" : "Balanced Option Summary (Recommended)",
        items: [
          {
            label: isVi ? "Dòng tiền dự kiến" : "Est. Cashflow",
            formula: "balExpectedYieldUsd",
            format: "usd",
            positiveWhen: "gt0",
          },
          {
            label: isVi ? `Lỗ giá khi sập -${crashDepthPct}% (chưa phí)` : `Crash Price Loss (-${crashDepthPct}%, ex-fees)`,
            formula: "balCrashLossUsd",
            format: "usd_signed",
            positiveWhen: "gt0",
          },
          {
            label: isVi ? "Vốn đưa vào LP" : "LP Capital",
            formula: "balLpCapitalUsd",
            format: "usd",
            positiveWhen: "neutral",
          },
          {
            label: isVi ? "Khiên phòng thủ" : "Defensive Shield",
            formula: "balGoldCapitalUsd + balUsdcCapitalUsd",
            format: "usd",
            positiveWhen: "neutral",
          },
        ],
      },
      {
        type: "strategy-cards",
        title: isVi
          ? "So sánh 3 Phương án theo Ngân sách chịu lỗ"
          : "3-Option Loss-Budget Comparison",
        crashShockPct: crashShock,
        options: [
          {
            id: "safe",
            tier: "safe",
            name: isVi ? "An toàn" : "Conservative",
            tagline: isVi
              ? `Khung rộng ±35%, giữ lỗ sập -${crashDepthPct}% dưới 60% ngân sách`
              : `Wide ±35% band, caps -${crashDepthPct}% crash loss under 60% of budget`,
            poolsSummary: safePoolsLabel,
            lpWeightFormula: "safeLpWeightPct",
            goldWeightFormula: "safeGoldWeightPct",
            usdcWeightFormula: "safeUsdcWeightPct",
            expectedYieldUsdFormula: "safeExpectedYieldUsd",
            effectiveAprFormula: "pct(safeExpectedYieldUsd * safeDiv(365, max(horizonDays, 1)), max(capitalUsd, 1))",
            crashLossUsdFormula: "safeShockPnlUsd",
            withinBudgetFormula: "if(abs(safeCrashLossUsd) <= maxLossBudgetUsd + 0.5, 1, 0)",
            swapAmountUsdFormula: `round(capitalUsd * (safeLpWeightPct / 100) * ${computeClmmBaseWeight(35, 35).toFixed(4)})`,
            targetPoolAddress: primary.pool.address,
          },
          {
            id: "balanced",
            tier: "balanced",
            name: isVi ? "Cân bằng" : "Balanced",
            tagline: isVi
              ? "Cân bằng dòng tiền LP ±22% trong ~88% trần chịu lỗ"
              : "Balances ±22% LP cashflow within ~88% of your loss cap",
            poolsSummary: balPoolsLabel,
            lpWeightFormula: "balLpWeightPct",
            goldWeightFormula: "balGoldWeightPct",
            usdcWeightFormula: "balUsdcWeightPct",
            expectedYieldUsdFormula: "balExpectedYieldUsd",
            effectiveAprFormula: "pct(balExpectedYieldUsd * safeDiv(365, max(horizonDays, 1)), max(capitalUsd, 1))",
            crashLossUsdFormula: "balShockPnlUsd",
            withinBudgetFormula: "balWithinBudget",
            swapAmountUsdFormula: "round(balLpBaseEntryUsd)",
            targetPoolAddress: primary.pool.address,
          },
          {
            id: "yield",
            tier: "yield",
            name: isVi ? "Tối ưu phí" : "Max Fee Yield",
            tagline: isVi
              ? "Tập trung khung ±12% tối đa phí ngay sát trần lỗ"
              : "Concentrated ±12% band for max fees right at your loss cap",
            poolsSummary: aggPoolsLabel,
            lpWeightFormula: "aggLpWeightPct",
            goldWeightFormula: "aggGoldWeightPct",
            usdcWeightFormula: "aggUsdcWeightPct",
            expectedYieldUsdFormula: "aggExpectedYieldUsd",
            effectiveAprFormula: "pct(aggExpectedYieldUsd * safeDiv(365, max(horizonDays, 1)), max(capitalUsd, 1))",
            crashLossUsdFormula: "aggShockPnlUsd",
            withinBudgetFormula: "if(abs(aggCrashLossUsd) <= maxLossBudgetUsd + 0.5, 1, 0)",
            swapAmountUsdFormula: `round(capitalUsd * (aggLpWeightPct / 100) * ${computeClmmBaseWeight(12, 12).toFixed(4)})`,
            targetPoolAddress: primary.pool.address,
          },
        ],
      },
      ...(scan.solCandles90d.length >= 3
        ? [
            {
              type: "historical-backtest" as const,
              title: isVi
                ? `Backtest 90 ngày: Cân bằng vs HODL ${primarySym}`
                : `90d Backtest: Balanced vs ${primarySym} HODL`,
              strategy: "spot-lp-hedge" as const,
              symbol: primarySym,
              source:
                scan.ohlcvSource === "fallback"
                  ? isVi
                    ? "⚠ Chuỗi mô phỏng dự phòng (OHLCV không khả dụng)"
                    : "⚠ Synthetic Fallback Series (OHLCV unavailable)"
                  : scan.ohlcvSource === "coingecko-pro"
                    ? "CoinGecko Pro 90d OHLCV"
                    : "CoinGecko 90d OHLCV",
              ...(scan.ohlcvSource === "fallback" ? { isSyntheticFallback: true } : {}),
              capitalVar: "capitalUsd",
              defaultRangePct: 22,
              lpWeightVar: "balLpWeightPct",
              hedgeWeightVar: "balHedgeWeightPct",
              goldShareVar: "goldShareOfHedgePct",
              strategyLabel: isVi ? `Cân bằng (LP + ${goldSym} + USDC)` : `Balanced (LP + ${goldSym} + USDC)`,
              benchmarkLabel: isVi ? `Giữ 100% Spot ${primarySym}` : `100% Spot ${primarySym} (HODL)`,
              candles: scan.solCandles90d,
              ...(scan.goldCandles90d.length >= 2
                ? { goldCandles: scan.goldCandles90d }
                : {}),
            },
          ]
        : []),
      {
        type: "scenario-table",
        title: isVi
          ? "So sánh Lãi/Lỗ ròng 3 Phương án (đã gồm phí LP)"
          : "3-Option Net PnL Across Shocks (incl. LP fees)",
        rowVar: "shockPct",
        rowValues: shockTableRows,
        rowLabel: isVi ? "Sốc giá" : "Shock",
        rowLabelFormat: "pct_signed",
        columns: [
          {
            label: isVi ? "An toàn ($)" : "Safe ($)",
            formula: "safeShockPnlUsd",
            format: "usd_signed",
            highlightNegative: true,
          },
          {
            label: isVi ? "Cân bằng ($)" : "Balanced ($)",
            formula: "balShockPnlUsd",
            format: "usd_signed",
            highlightNegative: true,
          },
          {
            label: isVi ? "Tối ưu phí ($)" : "Max Fee ($)",
            formula: "aggShockPnlUsd",
            format: "usd_signed",
            highlightNegative: true,
          },
          {
            label: isVi ? `Giữ 100% ${primarySym}` : `Hold 100% ${primarySym}`,
            formula: "holdBaseShockPnlUsd",
            format: "usd_signed",
            highlightNegative: true,
          },
        ],
      },
      {
        type: "breakdown",
        title: isVi
          ? `Phân bổ vốn Phương án Cân bằng (${primarySym} LP + ${goldSym} + USDC)`
          : `Balanced Capital Split (${primarySym} LP + ${goldSym} + USDC)`,
        items: [
          {
            label: isVi ? `CLMM LP (${primarySym}/${quoteSym})` : `CLMM LP (${primarySym}/${quoteSym})`,
            formula: "balLpCapitalUsd",
            format: "usd",
            color: "emerald",
          },
          {
            label: isVi ? `Vàng RWA (${goldSym})` : `RWA Gold (${goldSym})`,
            formula: "balGoldCapitalUsd",
            format: "usd",
            color: "amber",
          },
          {
            label: isVi ? "USDC dự phòng" : "USDC Reserve",
            formula: "balUsdcCapitalUsd",
            format: "usd",
            color: "sky",
          },
        ],
      },
    ],
    executionSteps: [
      {
        id: "step_prep_lp_base",
        protocol: "jupiter",
        action: "swap",
        title: isVi
          ? `Đổi ${quoteSym} → ${primarySym} (LP)`
          : `Swap ${quoteSym} → ${primarySym} (LP)`,
        subtitle: isVi
          ? `Đổi ${quoteSym} → ${primarySym} qua Jupiter`
          : `Swap ${quoteSym} → ${primarySym} via Jupiter`,
        inputSymbol: quoteSym,
        outputSymbol: primarySym,
        amountFormula: "balLpBaseEntryUsd",
        fundingSource: "lp-prep",
        feedsLpStepId: "step_clmm_lp",
        conditionFormula: "balLpBaseEntryUsd >= 1",
        ...(primary.pool.quoteMint ? { inputMint: primary.pool.quoteMint } : {}),
        ...(primary.pool.baseMint ? { outputMint: primary.pool.baseMint } : {}),
        ...(primary.pool.address ? { poolAddress: primary.pool.address } : {}),
      },
      {
        id: "step_clmm_lp",
        protocol: lpProtocol,
        action: "lp",
        title: isVi
          ? `Nạp LP ${primarySym}/${quoteSym}`
          : `Deposit ${primarySym}/${quoteSym} LP`,
        subtitle: isVi
          ? `Nạp cặp ${primarySym}/${quoteSym} trên ${lpDexLabel}`
          : `Add ${primarySym}/${quoteSym} LP on ${lpDexLabel}`,
        inputSymbol: primarySym,
        secondaryInputSymbol: quoteSym,
        outputSymbol: `${primarySym}/${quoteSym}`,
        amountFormula: "balLpCapitalUsd",
        rangeLowFormula: "22",
        rangeHighFormula: "22",
        fundingSource: "wallet",
        dependsOnStepId: "step_prep_lp_base",
        conditionFormula: "balLpCapitalUsd >= 1",
        ...(primary.pool.baseMint
          ? { inputMint: primary.pool.baseMint, outputMint: primary.pool.baseMint }
          : {}),
        ...(primary.pool.quoteMint ? { secondaryInputMint: primary.pool.quoteMint } : {}),
        ...(primary.pool.address ? { poolAddress: primary.pool.address } : {}),
      },
      {
        id: "step_swap_gold",
        protocol: "jupiter",
        action: "swap",
        title: isVi ? `Mua ${goldSym}` : `Buy ${goldSym}`,
        subtitle: isVi
          ? `Đổi ${quoteSym} → ${goldSym} qua Jupiter`
          : `Swap ${quoteSym} → ${goldSym} via Jupiter`,
        inputSymbol: quoteSym,
        outputSymbol: goldSym,
        amountFormula: "balGoldCapitalUsd",
        fundingSource: "wallet",
        conditionFormula: "balGoldCapitalUsd >= 1",
        ...(primary.pool.quoteMint ? { inputMint: primary.pool.quoteMint } : {}),
        ...(gold?.pool.baseMint ? { outputMint: gold.pool.baseMint } : {}),
        ...(gold?.pool.address ? { poolAddress: gold.pool.address } : {}),
      },
      {
        id: "step_hold_usdc",
        protocol: "reserve",
        action: "hold",
        title: isVi ? "Giữ / Gửi USDC lấy lãi" : "Hold / Earn USDC Yield",
        subtitle: isVi
          ? "Giữ phần vốn phòng thủ bằng USDC hưởng lãi ~4.5%/năm"
          : "Keep defensive USDC reserve earning ~4.5% APY",
        inputSymbol: "USDC",
        outputSymbol: "USDC",
        amountFormula: "balUsdcCapitalUsd",
        fundingSource: "wallet",
        conditionFormula: "balUsdcCapitalUsd >= 1",
      },
    ],
  };

  return verifyAndAttachMathAudit(spec, primary.pool);
}
