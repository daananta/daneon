import type { GenUiAppSpec, HistoricalCandlePoint } from "@/lib/genui-engine";
import { verifyAndAttachMathAudit } from "@/lib/harness/math-verifier";
import type { SolanaPool } from "@/lib/types";
import { clamp } from "../intent";

export interface BuildClmmLpVsHodlOptions {
  pool: SolanaPool | null;
  lpProtocol?: "orca" | "raydium" | "meteora" | null;
  capitalUsd?: number;
  rangePct?: number;
  rangeMinPct?: number;
  rangeMaxPct?: number;
  horizonDays?: number;
  isVi?: boolean;
  repaired?: boolean;
  candles90d?: HistoricalCandlePoint[];
  ohlcvSource?: string;
  explicitBacktestRequested?: boolean;
}

export function buildClmmLpVsHodlSpec(
  options: BuildClmmLpVsHodlOptions,
): GenUiAppSpec {
  const {
    pool,
    lpProtocol: requestedLpProtocol,
    capitalUsd,
    rangePct,
    rangeMinPct,
    rangeMaxPct,
    horizonDays,
    isVi = true,
    repaired = false,
    candles90d,
    ohlcvSource,
    explicitBacktestRequested = false,
  } = options;
  const sym = pool?.baseSymbol ?? "SOL";
  const quoteSym = pool?.quoteSymbol ?? "USDC";

  const rawCap =
    capitalUsd !== undefined && Number.isFinite(capitalUsd) && capitalUsd >= 500
      ? Math.round(capitalUsd)
      : 5_000;
  const maxCap = Math.max(50_000, Math.ceil((rawCap * 4) / 500) * 500);
  const capDefault = clamp(rawCap, 500, maxCap);
  const capStep =
    capDefault % 500 === 0 ? 500 : capDefault % 100 === 0 ? 100 : 50;

  const hasAsymmetricRange =
    rangeMinPct !== undefined &&
    rangeMaxPct !== undefined &&
    Number.isFinite(rangeMinPct) &&
    Number.isFinite(rangeMaxPct) &&
    Math.abs(Math.abs(rangeMinPct) - Math.abs(rangeMaxPct)) >= 1;

  const lowerDefault =
    rangeMinPct !== undefined && Number.isFinite(rangeMinPct)
      ? Math.round(clamp(Math.abs(rangeMinPct), 5, 75))
      : 15;
  const upperDefault =
    rangeMaxPct !== undefined && Number.isFinite(rangeMaxPct)
      ? Math.round(clamp(Math.abs(rangeMaxPct), 5, 120))
      : 15;

  const rawRange =
    rangePct !== undefined && Number.isFinite(rangePct)
      ? Math.round(clamp(Math.abs(rangePct), 5, 80))
      : 15;
  const rangeDefault = clamp(rawRange, 5, 80);

  const dexText = `${pool?.dexId ?? ""} ${pool?.dexName ?? ""}`.toLowerCase();
  const poolDexProtocol: "orca" | "raydium" | "meteora" | null = dexText.includes("raydium")
    ? "raydium"
    : dexText.includes("meteora")
      ? "meteora"
      : dexText.includes("orca") || dexText.includes("whirlpool")
        ? "orca"
        : null;
  const lpProtocol: "orca" | "raydium" | "meteora" =
    requestedLpProtocol ?? poolDexProtocol ?? "orca";
  const poolMatchesLpProtocol = Boolean(
    pool?.address && poolDexProtocol === lpProtocol,
  );
  const lpDexLabel =
    lpProtocol === "raydium"
      ? "Raydium CLMM"
      : lpProtocol === "meteora"
        ? "Meteora DLMM"
        : "Orca Whirlpool";

  const daysDefault =
    horizonDays !== undefined && Number.isFinite(horizonDays)
      ? Math.round(clamp(horizonDays, 7, 180))
      : 30;

  const liveBaseAprRaw =
    pool && Number.isFinite(pool.estimatedBaseApr) && pool.estimatedBaseApr > 0
      ? pool.estimatedBaseApr
      : 45;
  // Cap default ±20% pool reference APR at a realistic 120% (never raw 450%)
  const baseAprDefault = Math.max(
    10,
    Math.round(clamp(liveBaseAprRaw, 10, 120) / 5) * 5,
  );
  // Always provide >= 1.65x headroom above default APR so the slider never boots pinned at 100%
  const baseAprMax = Math.max(
    200,
    Math.ceil((baseAprDefault * 1.65) / 25) * 25,
  );

  const rangeInputs: GenUiAppSpec["inputs"] = hasAsymmetricRange
    ? [
        {
          key: "lowerRangePct",
          label: isVi ? "Biên dưới khung giá (-%)" : "Lower Range Bound (-%)",
          kind: "slider",
          min: 5,
          max: 75,
          step: 1,
          defaultValue: lowerDefault,
          unit: "%",
        },
        {
          key: "upperRangePct",
          label: isVi ? "Biên trên khung giá (+%)" : "Upper Range Bound (+%)",
          kind: "slider",
          min: 5,
          max: 120,
          step: 1,
          defaultValue: upperDefault,
          unit: "%",
        },
      ]
    : [
        {
          key: "rangePct",
          label: isVi ? "Biên khung giá ± (%)" : "Price Range ± (%)",
          kind: "slider",
          min: 5,
          max: 80,
          step: 1,
          defaultValue: rangeDefault,
          unit: "%",
        },
      ];

  const spec: GenUiAppSpec = {
    version: "1.0",
    badge: isVi
      ? `LP ${sym}/${quoteSym} so với Spot`
      : `${sym}/${quoteSym} LP vs Spot`,
    subtitle: isVi
      ? `Thanh khoản tập trung ${sym}/${quoteSym} so với giữ Spot`
      : `Concentrated ${sym}/${quoteSym} liquidity vs holding Spot`,
    swapTargetSymbol: sym,
    ...(pool?.address ? { swapTargetPoolAddress: pool.address } : {}),
    inputs: [
      {
        key: "capitalUsd",
        label: isVi ? "Vốn LP ($)" : "LP Capital ($)",
        kind: "slider",
        min: 500,
        max: maxCap,
        step: capStep,
        defaultValue: capDefault,
        unit: "$",
      },
      ...rangeInputs,
      {
        key: "horizonDays",
        label: isVi ? "Số ngày giữ LP" : "Holding Horizon",
        kind: "slider",
        min: 7,
        max: 180,
        step: 1,
        defaultValue: daysDefault,
        unit: isVi ? "ngày" : "d",
      },
      {
        key: "baseAprPct",
        label: isVi ? "APR tham chiếu pool" : "Pool Reference APR",
        kind: "slider",
        min: 5,
        max: baseAprMax,
        step: 1,
        defaultValue: baseAprDefault,
        unit: "%",
      },
      {
        key: "shockPct",
        label: isVi ? "Kịch bản giá (%)" : "Price Shock (%)",
        kind: "slider",
        min: -50,
        max: 100,
        step: 1,
        defaultValue: 0,
        unit: "%",
      },
    ],
    computed: [
      {
        key: "pa",
        formula: hasAsymmetricRange
          ? "spotPrice * max(1 - lowerRangePct / 100, 0.05)"
          : "spotPrice * max(1 - rangePct / 100, 0.05)",
      },
      {
        key: "pb",
        formula: hasAsymmetricRange
          ? "spotPrice * (1 + upperRangePct / 100)"
          : "spotPrice * (1 + rangePct / 100)",
      },
      { key: "sqrtP0", formula: "sqrt(max(spotPrice, 0.000001))" },
      { key: "sqrtPa", formula: "sqrt(max(pa, 0.000001))" },
      { key: "sqrtPb", formula: "sqrt(max(pb, 0.000001))" },
      {
        key: "unitVal0",
        formula: "(sqrtP0 - sqrtPa) + spotPrice * (safeDiv(1, sqrtP0) - safeDiv(1, sqrtPb))",
      },
      { key: "L", formula: "safeDiv(capitalUsd, max(unitVal0, 0.000001))" },
      { key: "x0", formula: "L * (safeDiv(1, sqrtP0) - safeDiv(1, sqrtPb))" },
      { key: "y0", formula: "L * (sqrtP0 - sqrtPa)" },
      // Exact V3 initial deposit leg values at entry spotPrice (baseEntryUsd + quoteEntryUsd === capitalUsd)
      { key: "baseEntryUsd", formula: "x0 * spotPrice" },
      { key: "quoteEntryUsd", formula: "y0" },
      { key: "simPrice", formula: "spotPrice * max(1 + shockPct / 100, 0.05)" },
      { key: "hodlValueUsd", formula: "x0 * simPrice + y0" },
      { key: "spot100Usd", formula: "capitalUsd * safeDiv(simPrice, max(spotPrice, 0.000001))" },
      {
        key: "lpBaseValUsd",
        formula:
          "if(simPrice <= pa, L * (safeDiv(1, sqrtPa) - safeDiv(1, sqrtPb)) * simPrice, if(simPrice >= pb, 0, L * (safeDiv(1, sqrt(max(simPrice, 0.000001))) - safeDiv(1, sqrtPb)) * simPrice))",
      },
      {
        key: "lpQuoteValUsd",
        formula:
          "if(simPrice <= pa, 0, if(simPrice >= pb, L * (sqrtPb - sqrtPa), L * (sqrt(max(simPrice, 0.000001)) - sqrtPa)))",
      },
      { key: "lpPosUsd", formula: "lpBaseValUsd + lpQuoteValUsd" },
      {
        key: "ilUsd",
        formula: "if(abs(shockPct) < 0.0001, 0, min(lpPosUsd - hodlValueUsd, 0))",
      },
      { key: "ilPct", formula: "pct(ilUsd, max(hodlValueUsd, 1))" },
      {
        key: "rawConc",
        formula:
          "safeDiv(2, max(2 - sqrt(safeDiv(pa, max(spotPrice, 0.000001))) - sqrt(safeDiv(max(spotPrice, 0.000001), max(pb, 0.000001))), 0.04))",
      },
      { key: "relMult", formula: "safeDiv(rawConc, 10.3787)" },
      {
        key: "anchoredBaseApr",
        formula:
          "if(baseAprPct <= 200, baseAprPct, 200 + safeDiv(40 * (baseAprPct - 200), 40 + (baseAprPct - 200)))",
      },
      { key: "inRange", formula: "if(simPrice > pa && simPrice < pb, 1, 0)" },
      {
        key: "effAprPct",
        formula:
          "if(inRange == 1, safeDiv(260 * anchoredBaseApr * relMult, max((260 - anchoredBaseApr) + anchoredBaseApr * relMult, 0.01)), 0)",
      },
      {
        key: "lpFeesUsd",
        formula: "capitalUsd * (effAprPct / 100) * (horizonDays / 365)",
      },
      { key: "lpTotalUsd", formula: "lpPosUsd + lpFeesUsd" },
      { key: "lpNetPnlUsd", formula: "lpTotalUsd - capitalUsd" },
      { key: "hodlNetPnlUsd", formula: "hodlValueUsd - capitalUsd" },
      { key: "spotNetPnlUsd", formula: "spot100Usd - capitalUsd" },
      { key: "lpVsHodlUsd", formula: "lpTotalUsd - hodlValueUsd" },
    ],
    widgets: [
      {
        type: "alert",
        conditionFormula: "inRange == 0",
        severity: "warning",
        title: isVi ? "Ngoài khung giá — tạm dừng phí LP" : "Out of range — LP fees paused",
        message: isVi
          ? "Giá ra ngoài biên độ tập trung: vị thế chuyển 100% sang một tài sản và tạm dừng tích phí LP (0%)."
          : "Price left your range: position shifted 100% into one asset and LP fee accrual paused (0%).",
        metricFormula: "ilPct",
        metricFormat: "pct_signed",
      },
      {
        type: "kpi-grid",
        title: isVi ? "Tổng quan LP" : "LP Summary",
        items: [
          {
            label: isVi ? "Lãi/Lỗ ròng LP" : "LP Net PnL",
            formula: "lpNetPnlUsd",
            format: "usd_signed",
            positiveWhen: "gt0",
          },
          {
            label: isVi ? "Phí LP dự kiến" : "Est. LP Fees",
            formula: "lpFeesUsd",
            format: "usd",
            positiveWhen: "gt0",
          },
          {
            label: "Impermanent Loss (%)",
            formula: "ilPct",
            format: "pct_signed",
            positiveWhen: "gt0",
          },
          {
            label: isVi ? "APR hiệu dụng" : "Effective APR",
            formula: "effAprPct",
            format: "pct",
            positiveWhen: "gt0",
          },
          {
            label: isVi ? "Giá sàn khung (Pa)" : "Lower Bound (Pa)",
            formula: "pa",
            format: "price",
            positiveWhen: "neutral",
          },
          {
            label: isVi ? "Giá trần khung (Pb)" : "Upper Bound (Pb)",
            formula: "pb",
            format: "price",
            positiveWhen: "neutral",
          },
        ],
      },
      ...((candles90d && candles90d.length >= 3) || explicitBacktestRequested
        ? [
            {
              type: "historical-backtest" as const,
              title: isVi
                ? `Backtest 90 ngày (${sym}/${quoteSym})`
                : `90d Backtest (${sym}/${quoteSym})`,
              strategy: "clmm-lp" as const,
              symbol: sym,
              source:
                !candles90d || candles90d.length < 3
                  ? "CoinGecko OHLCV"
                  : ohlcvSource === "fallback"
                    ? isVi
                      ? "Dữ liệu dự phòng"
                      : "Fallback Series"
                    : ohlcvSource === "coingecko-pro"
                      ? "CoinGecko Pro 90d OHLCV"
                      : "CoinGecko 90d OHLCV",
              ...(candles90d && candles90d.length >= 3 && ohlcvSource === "fallback"
                ? { isSyntheticFallback: true }
                : {}),
              capitalVar: "capitalUsd",
              ...(hasAsymmetricRange
                ? {
                    lowerRangeVar: "lowerRangePct",
                    upperRangeVar: "upperRangePct",
                  }
                : { rangeVar: "rangePct" }),
              baseAprVar: "baseAprPct",
              strategyLabel: isVi ? "LP + Phí" : "LP + Fees",
              benchmarkLabel: isVi
                ? `HODL đầu kỳ (${sym}+${quoteSym})`
                : `Initial Split HODL (${sym}+${quoteSym})`,
              candles: candles90d && candles90d.length >= 3 ? candles90d : [],
            },
          ]
        : []),
      {
        type: "scenario-table",
        title: isVi ? `Sốc giá ${sym}` : `${sym} Price Shocks`,
        rowVar: "shockPct",
        rowValues: [-30, -15, -5, 0, 15, 30, 40],
        rowLabel: isVi ? "Sốc giá" : "Shock",
        rowLabelFormat: "pct_signed",
        columns: [
          {
            label: isVi ? `Giá ${sym}` : `${sym} Price`,
            formula: "simPrice",
            format: "price",
          },
          {
            label: "IL (%)",
            formula: "ilPct",
            format: "pct_signed",
            highlightNegative: true,
          },
          {
            label: isVi ? "Phí LP" : "LP Fees",
            formula: "lpFeesUsd",
            format: "usd",
          },
          {
            label: isVi ? "LP ròng" : "LP Net",
            formula: "lpNetPnlUsd",
            format: "usd_signed",
            highlightNegative: true,
          },
          {
            label: isVi ? "So với Spot" : "vs Spot",
            formula: "lpTotalUsd - spot100Usd",
            format: "usd_signed",
            highlightNegative: true,
          },
        ],
      },
      {
        type: "chart",
        title: isVi
          ? `PnL so với giữ ${sym}`
          : `PnL vs Hold ${sym}`,
        chartType: "area",
        xVar: "shockPct",
        xMin: -40,
        xMax: 50,
        steps: 37,
        xLabel: isVi ? "Kịch bản giá" : "Price Shock",
        xFormat: "pct_signed",
        yFormat: "usd_signed",
        referenceXFormula: "shockPct",
        referenceXLabel: isVi ? "Kịch bản" : "Shock",
        zeroLine: true,
        series: [
          {
            key: "lpNet",
            label: isVi ? "LP + Phí" : "LP + Fees",
            formula: "lpNetPnlUsd",
            color: "emerald",
          },
          {
            key: "spotNet",
            label: isVi ? `Spot ${sym}` : `Spot ${sym}`,
            formula: "spotNetPnlUsd",
            color: "sky",
          },
          {
            key: "hodlNet",
            label: isVi ? "HODL đầu kỳ" : "Initial HODL",
            formula: "hodlNetPnlUsd",
            color: "amber",
          },
        ],
      },
      {
        type: "breakdown",
        title: isVi
          ? `Tỷ lệ nạp LP (${sym} + ${quoteSym})`
          : `LP Deposit Split (${sym} + ${quoteSym})`,
        items: [
          {
            label: sym,
            formula: "baseEntryUsd",
            format: "usd",
            color: "sky",
          },
          {
            label: quoteSym,
            formula: "quoteEntryUsd",
            format: "usd",
            color: "amber",
          },
        ],
      },
    ],
    executionSteps: [
      {
        id: "step_prep_base",
        protocol: "jupiter",
        action: "swap",
        title: isVi
          ? `Đổi ${quoteSym} → ${sym}`
          : `Swap ${quoteSym} → ${sym}`,
        subtitle: isVi
          ? `Đổi ${quoteSym} → ${sym} qua Jupiter`
          : `Swap ${quoteSym} → ${sym} via Jupiter`,
        inputSymbol: quoteSym,
        outputSymbol: sym,
        amountFormula: "baseEntryUsd",
        fundingSource: "lp-prep",
        feedsLpStepId: "step_clmm_lp",
        ...(pool?.quoteMint ? { inputMint: pool.quoteMint } : {}),
        ...(pool?.baseMint ? { outputMint: pool.baseMint } : {}),
        ...(pool?.address ? { poolAddress: pool.address } : {}),
      },
      {
        id: "step_clmm_lp",
        protocol: lpProtocol,
        action: "lp",
        title: isVi
          ? `Nạp LP ${sym}/${quoteSym}`
          : `Deposit ${sym}/${quoteSym} LP`,
        subtitle: isVi
          ? `Nạp cặp ${sym}/${quoteSym} trên ${lpDexLabel}`
          : `Add ${sym}/${quoteSym} LP on ${lpDexLabel}`,
        inputSymbol: sym,
        secondaryInputSymbol: quoteSym,
        outputSymbol: sym,
        amountFormula: "capitalUsd",
        rangeLowFormula: hasAsymmetricRange ? "lowerRangePct" : "rangePct",
        rangeHighFormula: hasAsymmetricRange ? "upperRangePct" : "rangePct",
        dependsOnStepId: "step_prep_base",
        fundingSource: "wallet",
        ...(pool?.baseMint
          ? { inputMint: pool.baseMint, outputMint: pool.baseMint }
          : {}),
        ...(pool?.quoteMint ? { secondaryInputMint: pool.quoteMint } : {}),
        ...(poolMatchesLpProtocol && pool?.address ? { poolAddress: pool.address } : {}),
      },
    ],
  };

  return verifyAndAttachMathAudit(spec, pool, repaired);
}
