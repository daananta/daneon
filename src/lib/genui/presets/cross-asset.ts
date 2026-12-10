import { formatUsdCompact } from "@/lib/format";
import type { GenUiAppSpec } from "@/lib/genui-engine";
import { verifyAndAttachMathAudit } from "@/lib/harness/math-verifier";
import { verifySpecSemanticFidelity } from "@/lib/harness/semantic-fidelity";
import type { SolanaPool } from "@/lib/types";
import {
  clamp,
  extractPromptSymbols,
  type PromptIntentContext,
} from "../intent";
import type { BespokeGenUiFallbackMatch, GatheredEvidence } from "../types";
import {
  PRESET_STABLE_SYMBOLS,
  buildDynamicShockRows,
  resolveFallbackIntentCtx,
} from "./shared";

export interface BuildCrossAssetSpotVsLpOptions {
  prompt: string;
  pool: SolanaPool | null;
  intentCtx?: PromptIntentContext;
  evidence?: GatheredEvidence;
  isVi?: boolean;
  repaired?: boolean;
}

/**
 * Deterministic, math-verified head-to-head comparison builder for cross-asset Spot vs CLMM LP
 * prompts (e.g. "$2,500 memecoin WIF vs LP SOL/USDC ±8% for 14 days").
 * Preserves BOTH assets in KPIs, chart, shock table, and executionSteps[] using exact scale-invariant
 * Uniswap V3 CLMM math and calibrated reference APR (<= 120%).
 */
export function buildCrossAssetSpotVsLpSpec(
  options: BuildCrossAssetSpotVsLpOptions,
): BespokeGenUiFallbackMatch {
  const { prompt, pool, evidence, repaired = false } = options;
  const intentCtx = resolveFallbackIntentCtx(prompt, pool, evidence, options.intentCtx);
  const isVi = options.isVi ?? intentCtx.locale === "vi";
  const params = intentCtx.params;
  const overrides = intentCtx.overrides;

  const lpBaseSym = params.lp?.pairSymbols?.[0] ?? "SOL";
  const lpQuoteSym = params.lp?.pairSymbols?.[1] ?? "USDC";
  const { primarySymbol, secondarySymbols } = extractPromptSymbols(prompt);
  const distinctNonQuote = Array.from(
    new Set(
      [...(primarySymbol ? [primarySymbol] : []), ...secondarySymbols].filter(
        (s) => !PRESET_STABLE_SYMBOLS.has(s.toUpperCase()),
      ),
    ),
  );
  const spotAltSym =
    distinctNonQuote.find((s) => s.toUpperCase() !== lpBaseSym.toUpperCase()) ??
    primarySymbol ??
    "WIF";

  const lpPool =
    evidence?.pools.find(
      (p) => p.baseSymbol.toUpperCase() === lpBaseSym.toUpperCase(),
    ) ??
    (pool && pool.baseSymbol.toUpperCase() === lpBaseSym.toUpperCase() ? pool : null);
  const altPool =
    evidence?.pools.find(
      (p) => p.baseSymbol.toUpperCase() === spotAltSym.toUpperCase(),
    ) ??
    (pool && pool.baseSymbol.toUpperCase() === spotAltSym.toUpperCase() ? pool : null);

  const capDefault = clamp(
    Math.round(params.capital.resolvedUsd ?? overrides.capitalUsd ?? 2_500),
    250,
    1_000_000,
  );
  const maxCap = Math.max(50_000, Math.ceil((capDefault * 4) / 500) * 500);
  const capStep =
    capDefault % 500 === 0 ? 500 : capDefault % 250 === 0 ? 250 : capDefault % 100 === 0 ? 100 : 50;

  const lowerDefault = clamp(
    Math.round(
      Math.abs(
        params.lpRangeLowerPct ??
          params.lpRange?.lowerPct ??
          overrides.rangeMinPct ??
          8,
      ),
    ),
    3,
    60,
  );
  const upperDefault = clamp(
    Math.round(
      Math.abs(
        params.lpRangeUpperPct ??
          params.lpRange?.upperPct ??
          overrides.rangeMaxPct ??
          8,
      ),
    ),
    3,
    120,
  );
  const hasAsymmetricRange = Math.abs(lowerDefault - upperDefault) >= 1;
  const rangeFormulaLow = hasAsymmetricRange ? "lowerRangePct" : "rangePct";
  const rangeFormulaHigh = hasAsymmetricRange ? "upperRangePct" : "rangePct";

  const daysDefault = clamp(
    Math.round(params.horizonDays ?? overrides.horizonDays ?? 14),
    1,
    180,
  );

  const liveBaseAprRaw =
    lpPool && Number.isFinite(lpPool.estimatedBaseApr) && lpPool.estimatedBaseApr > 0
      ? lpPool.estimatedBaseApr
      : 45;
  const baseAprDefault = Math.max(
    10,
    Math.round(clamp(liveBaseAprRaw, 10, 120) / 5) * 5,
  );
  const baseAprMax = Math.max(200, Math.ceil((baseAprDefault * 1.65) / 25) * 25);

  const lpProtocol: "orca" | "raydium" | "meteora" =
    params.lp?.protocol ??
    (/raydium/i.test(prompt)
      ? "raydium"
      : /meteora/i.test(prompt)
        ? "meteora"
        : lpPool?.dexId?.toLowerCase().includes("raydium")
          ? "raydium"
          : lpPool?.dexId?.toLowerCase().includes("meteora")
            ? "meteora"
            : "orca");
  const lpDexName =
    lpProtocol === "raydium"
      ? "Raydium CLMM"
      : lpProtocol === "meteora"
        ? "Meteora DLMM"
        : "Orca Whirlpool";

  const shockRows = buildDynamicShockRows(
    [-30, -15, -lowerDefault, 0, upperDefault, 15, 30],
    params.shockRange,
  );
  const chartMin = Math.min(-40, shockRows[0] - 5);
  const chartMax = Math.max(40, shockRows[shockRows.length - 1] + 5);
  const rangeBadge = hasAsymmetricRange
    ? `-${lowerDefault}%/+${upperDefault}%`
    : `±${lowerDefault}%`;

  const badge = isVi
    ? `Spot ${spotAltSym} vs LP ${lpBaseSym}/${lpQuoteSym}`
    : `Spot ${spotAltSym} vs ${lpBaseSym}/${lpQuoteSym} LP`;
  const subtitle = isVi
    ? `So sánh ${formatUsdCompact(capDefault)} vào Spot ${spotAltSym} hay LP ${lpBaseSym}/${lpQuoteSym} (${rangeBadge}, ${daysDefault} ngày)`
    : `Head-to-head ${formatUsdCompact(capDefault)}: 100% Spot ${spotAltSym} vs ${lpBaseSym}/${lpQuoteSym} CLMM LP (${rangeBadge}, ${daysDefault}d)`;

  const spec: GenUiAppSpec = {
    version: "1.0",
    badge,
    subtitle,
    swapTargetSymbol: spotAltSym,
    ...(altPool?.address
      ? { swapTargetPoolAddress: altPool.address }
      : lpPool?.address
        ? { swapTargetPoolAddress: lpPool.address }
        : {}),
    inputs: [
      {
        key: "capitalUsd",
        label: isVi ? "Tổng vốn ($)" : "Total Capital ($)",
        kind: "slider",
        min: 250,
        max: maxCap,
        step: capStep,
        defaultValue: capDefault,
        unit: "$",
      },
      ...(hasAsymmetricRange
        ? [
            {
              key: "lowerRangePct",
              label: isVi ? "Biên dưới LP (%)" : "LP Lower Bound (%)",
              kind: "slider" as const,
              min: 3,
              max: 60,
              step: 1,
              defaultValue: lowerDefault,
              unit: "%",
            },
            {
              key: "upperRangePct",
              label: isVi ? "Biên trên LP (%)" : "LP Upper Bound (%)",
              kind: "slider" as const,
              min: 3,
              max: 120,
              step: 1,
              defaultValue: upperDefault,
              unit: "%",
            },
          ]
        : [
            {
              key: "rangePct",
              label: isVi ? "Biên khung LP (±%)" : "LP Range Width (±%)",
              kind: "slider" as const,
              min: 3,
              max: 60,
              step: 1,
              defaultValue: lowerDefault,
              unit: "%",
            },
          ]),
      {
        key: "horizonDays",
        label: isVi ? "Kỳ hạn (ngày)" : "Horizon (days)",
        kind: "slider",
        min: 1,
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
        min: Math.min(-60, chartMin),
        max: Math.max(100, chartMax),
        step: 1,
        defaultValue: 0,
        unit: "%",
      },
      {
        key: "chooseOptionLp",
        label: isVi
          ? `Phương án thực thi (0=Spot ${spotAltSym}, 1=LP ${lpBaseSym})`
          : `Execution Mode (0=Spot ${spotAltSym}, 1=${lpBaseSym} LP)`,
        kind: "toggle",
        min: 0,
        max: 1,
        step: 1,
        defaultValue: 1,
      },
    ],
    computed: [
      { key: "shockRatio", formula: "max(1 + shockPct / 100, 0.05)" },
      // Option A: 100% Spot Altcoin (e.g. WIF)
      { key: "altValueUsd", formula: "capitalUsd * shockRatio" },
      { key: "altNetPnlUsd", formula: "altValueUsd - capitalUsd" },
      { key: "altMaxLoss30Usd", formula: "-capitalUsd * 0.30" },
      // Option B: 100% Scale-Invariant Exact Uniswap V3 CLMM LP (e.g. SOL/USDC)
      { key: "paRatio", formula: `max(1 - ${rangeFormulaLow} / 100, 0.05)` },
      { key: "pbRatio", formula: `1 + ${rangeFormulaHigh} / 100` },
      { key: "sqrtRa", formula: "sqrt(max(paRatio, 0.000001))" },
      { key: "sqrtRb", formula: "sqrt(max(pbRatio, 0.000001))" },
      {
        key: "unitVal0",
        formula: "(1 - sqrtRa) + (1 - safeDiv(1, sqrtRb))",
      },
      { key: "L0", formula: "safeDiv(capitalUsd, max(unitVal0, 0.000001))" },
      { key: "baseEntryUsd", formula: "L0 * (1 - safeDiv(1, sqrtRb))" },
      { key: "quoteEntryUsd", formula: "L0 * (1 - sqrtRa)" },
      { key: "lpHodlUsd", formula: "baseEntryUsd * shockRatio + quoteEntryUsd" },
      {
        key: "lpPosUsd",
        formula:
          "if(shockRatio <= paRatio, L0 * (safeDiv(1, sqrtRa) - safeDiv(1, sqrtRb)) * shockRatio, if(shockRatio >= pbRatio, L0 * (sqrtRb - sqrtRa), L0 * (2 * sqrt(max(shockRatio, 0.000001)) - sqrtRa - safeDiv(shockRatio, sqrtRb))))",
      },
      {
        key: "ilUsd",
        formula: "if(abs(shockPct) < 0.0001, 0, min(lpPosUsd - lpHodlUsd, 0))",
      },
      { key: "ilPct", formula: "pct(ilUsd, max(lpHodlUsd, 1))" },
      {
        key: "rawConc",
        formula: "safeDiv(2, max(2 - sqrtRa - safeDiv(1, sqrtRb), 0.04))",
      },
      { key: "relMult", formula: "safeDiv(rawConc, 10.3787)" },
      {
        key: "anchoredBaseApr",
        formula:
          "if(baseAprPct <= 200, baseAprPct, 200 + safeDiv(40 * (baseAprPct - 200), 40 + (baseAprPct - 200)))",
      },
      {
        key: "effAprPct",
        formula:
          "safeDiv(260 * anchoredBaseApr * relMult, max((260 - anchoredBaseApr) + anchoredBaseApr * relMult, 0.01))",
      },
      { key: "inRange", formula: "if(shockRatio > paRatio && shockRatio < pbRatio, 1, 0)" },
      {
        key: "lpFeesUsd",
        formula: "capitalUsd * (effAprPct / 100) * (horizonDays / 365) * inRange",
      },
      {
        key: "lpExpectedFlatUsd",
        formula: "capitalUsd * (effAprPct / 100) * (horizonDays / 365)",
      },
      { key: "lpTotalUsd", formula: "lpPosUsd + lpFeesUsd" },
      { key: "lpNetPnlUsd", formula: "lpTotalUsd - capitalUsd" },
      {
        key: "lpPos30Usd",
        formula:
          "if(0.70 <= paRatio, L0 * (safeDiv(1, sqrtRa) - safeDiv(1, sqrtRb)) * 0.70, L0 * (2 * sqrt(0.70) - sqrtRa - safeDiv(0.70, sqrtRb)))",
      },
      {
        key: "lpMaxLoss30Usd",
        formula:
          "lpPos30Usd + lpExpectedFlatUsd * if(0.70 > paRatio, 1, 0) - capitalUsd",
      },
      { key: "lpVsAltUsd", formula: "lpNetPnlUsd - altNetPnlUsd" },
    ],
    widgets: [
      {
        type: "alert",
        conditionFormula: "inRange == 0",
        severity: "warning",
        title: isVi
          ? "Ngoài khung giá — tạm dừng phí LP"
          : "Out of range — LP fees paused",
        message: isVi
          ? `Giá ${lpBaseSym} ra ngoài khung ${rangeBadge}: vị thế LP chuyển 100% sang một tài sản và tạm dừng tích phí (0%).`
          : `${lpBaseSym} price exited ${rangeBadge}: LP shifted 100% into one asset and fee accrual paused (0%).`,
        metricFormula: "ilPct",
        metricFormat: "pct_signed",
      },
      {
        type: "kpi-grid",
        title: isVi
          ? `So sánh Spot ${spotAltSym} vs LP ${lpBaseSym}/${lpQuoteSym}`
          : `Spot ${spotAltSym} vs ${lpBaseSym}/${lpQuoteSym} LP`,
        items: [
          {
            label: isVi ? "Lãi kỳ vọng 0% (LP)" : "Expected 0% Yield (LP)",
            formula: "lpExpectedFlatUsd",
            format: "usd_signed",
            positiveWhen: "gt0",
          },
          {
            label: isVi
              ? `Lỗ tối đa -30% (${spotAltSym})`
              : `Max Loss -30% (${spotAltSym})`,
            formula: "altMaxLoss30Usd",
            format: "usd_signed",
            positiveWhen: "gt0",
          },
          {
            label: isVi
              ? `Lỗ tối đa -30% (LP ${lpBaseSym})`
              : `Max Loss -30% (${lpBaseSym} LP)`,
            formula: "lpMaxLoss30Usd",
            format: "usd_signed",
            positiveWhen: "gt0",
          },
          {
            label: isVi
              ? `Chênh lệch LP vs ${spotAltSym}`
              : `LP vs ${spotAltSym} Delta`,
            formula: "lpVsAltUsd",
            format: "usd_signed",
            positiveWhen: "gt0",
          },
          {
            label: isVi ? "APR hiệu dụng LP" : "Effective LP APR",
            formula: "effAprPct",
            format: "pct",
            positiveWhen: "gt0",
          },
          {
            label: "Impermanent Loss (%)",
            formula: "ilPct",
            format: "pct_signed",
            positiveWhen: "gt0",
          },
        ],
      },
      {
        type: "scenario-table",
        title: isVi
          ? `So sánh Spot ${spotAltSym} vs LP ${lpBaseSym}/${lpQuoteSym}`
          : `Spot ${spotAltSym} vs ${lpBaseSym}/${lpQuoteSym} LP Shocks`,
        rowVar: "shockPct",
        rowValues: shockRows,
        rowLabel: isVi ? "Sốc giá" : "Shock",
        rowLabelFormat: "pct_signed",
        columns: [
          {
            label: `Spot ${spotAltSym}`,
            formula: "altNetPnlUsd",
            format: "usd_signed",
            highlightNegative: true,
          },
          {
            label: `LP ${lpBaseSym}/${lpQuoteSym}`,
            formula: "lpNetPnlUsd",
            format: "usd_signed",
            highlightNegative: true,
          },
          {
            label: isVi ? "Phí LP" : "LP Fees",
            formula: "lpFeesUsd",
            format: "usd",
          },
          {
            label: "IL (%)",
            formula: "ilPct",
            format: "pct_signed",
            highlightNegative: true,
          },
          {
            label: isVi ? `LP vs ${spotAltSym}` : `LP vs ${spotAltSym}`,
            formula: "lpVsAltUsd",
            format: "usd_signed",
            highlightNegative: true,
          },
        ],
      },
      {
        type: "chart",
        title: isVi
          ? `Đường cong PnL: Spot ${spotAltSym} vs LP ${lpBaseSym}/${lpQuoteSym}`
          : `PnL Curve: Spot ${spotAltSym} vs ${lpBaseSym}/${lpQuoteSym} LP`,
        chartType: "area",
        xVar: "shockPct",
        xMin: chartMin,
        xMax: chartMax,
        steps: 33,
        xLabel: isVi ? "Kịch bản giá" : "Price Shock",
        xFormat: "pct_signed",
        yFormat: "usd_signed",
        referenceXFormula: "shockPct",
        referenceXLabel: isVi ? "Kịch bản" : "Shock",
        zeroLine: true,
        series: [
          {
            key: "lpNet",
            label: `CLMM LP ${lpBaseSym}/${lpQuoteSym}`,
            formula: "lpNetPnlUsd",
            color: "emerald",
          },
          {
            key: "altNet",
            label: `Spot ${spotAltSym}`,
            formula: "altNetPnlUsd",
            color: "rose",
          },
        ],
      },
      {
        type: "breakdown",
        title: isVi
          ? `Tỷ lệ nạp LP (${lpBaseSym} + ${lpQuoteSym})`
          : `LP Deposit Split (${lpBaseSym} + ${lpQuoteSym})`,
        items: [
          {
            label: lpBaseSym,
            formula: "baseEntryUsd",
            format: "usd",
            color: "sky",
          },
          {
            label: lpQuoteSym,
            formula: "quoteEntryUsd",
            format: "usd",
            color: "amber",
          },
        ],
      },
    ],
    executionSteps: [
      {
        id: "step_swap_alt",
        protocol: "jupiter",
        action: "swap",
        title: isVi ? `Mua Spot ${spotAltSym}` : `Buy Spot ${spotAltSym}`,
        subtitle: isVi
          ? `Phương án A: Đổi USDC → ${spotAltSym} qua Jupiter`
          : `Option A: Swap USDC → ${spotAltSym} via Jupiter`,
        inputSymbol: "USDC",
        outputSymbol: spotAltSym,
        amountFormula: "capitalUsd",
        fundingSource: "wallet",
        conditionFormula: "chooseOptionLp == 0",
        ...(altPool?.baseMint ? { outputMint: altPool.baseMint } : {}),
        ...(altPool?.address ? { poolAddress: altPool.address } : {}),
      },
      {
        id: "step_prep_lp_base",
        protocol: "jupiter",
        action: "swap",
        title: isVi
          ? `Đổi ${lpQuoteSym} → ${lpBaseSym} (LP)`
          : `Swap ${lpQuoteSym} → ${lpBaseSym} (LP)`,
        subtitle: isVi
          ? `Phương án B: Đổi phần ${lpBaseSym} nạp LP qua Jupiter`
          : `Option B: Swap ${lpBaseSym} leg for LP via Jupiter`,
        inputSymbol: lpQuoteSym,
        outputSymbol: lpBaseSym,
        amountFormula: "baseEntryUsd",
        fundingSource: "lp-prep",
        feedsLpStepId: "step_open_lp",
        conditionFormula: "chooseOptionLp == 1",
        ...(lpPool?.quoteMint ? { inputMint: lpPool.quoteMint } : {}),
        ...(lpPool?.baseMint ? { outputMint: lpPool.baseMint } : {}),
        ...(lpPool?.address ? { poolAddress: lpPool.address } : {}),
      },
      {
        id: "step_open_lp",
        protocol: lpProtocol,
        action: "lp",
        title: isVi
          ? `Nạp LP ${lpBaseSym}/${lpQuoteSym}`
          : `Deposit ${lpBaseSym}/${lpQuoteSym} LP`,
        subtitle: isVi
          ? `Phương án B: Nạp cặp ${lpBaseSym}/${lpQuoteSym} trên ${lpDexName}`
          : `Option B: Add ${lpBaseSym}/${lpQuoteSym} LP on ${lpDexName}`,
        inputSymbol: lpBaseSym,
        secondaryInputSymbol: lpQuoteSym,
        outputSymbol: `${lpBaseSym}/${lpQuoteSym}`,
        amountFormula: "capitalUsd",
        rangeLowFormula: rangeFormulaLow,
        rangeHighFormula: rangeFormulaHigh,
        dependsOnStepId: "step_prep_lp_base",
        fundingSource: "wallet",
        conditionFormula: "chooseOptionLp == 1",
        ...(lpPool?.baseMint
          ? { inputMint: lpPool.baseMint, outputMint: lpPool.baseMint }
          : {}),
        ...(lpPool?.quoteMint ? { secondaryInputMint: lpPool.quoteMint } : {}),
        ...(lpPool?.address ? { poolAddress: lpPool.address } : {}),
      },
    ],
  };

  const evalPool = lpPool ?? pool;
  const audited = verifyAndAttachMathAudit(spec, evalPool, repaired);
  const semanticFidelity = verifySpecSemanticFidelity(intentCtx, audited, evalPool);
  return {
    spec: {
      ...audited,
      ...(audited.mathAudit
        ? { mathAudit: { ...audited.mathAudit, semanticFidelity } }
        : {}),
    },
    title: badge,
    edgeLabel: isVi ? `${spotAltSym} vs LP` : `${spotAltSym} vs LP`,
  };
}
