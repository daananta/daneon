import { formatUsdCompact } from "@/lib/format";
import type { GenUiAppSpec, GenUiExecutionEdgeSpec } from "@/lib/genui-engine";
import { verifyAndAttachMathAudit } from "@/lib/harness/math-verifier";
import { verifySpecSemanticFidelity } from "@/lib/harness/semantic-fidelity";
import { SOL_MINT, USDC_MINT } from "@/lib/solana-onchain";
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

/**
 * General parameterized Single-Source-of-Truth fallback for arbitrary multi-branch allocation prompts
 * (e.g. Spot + CLMM LP + optional RWA/PAXG or USDC buffer) when the LLM planner is unavailable or times out.
 * Dynamically parses user weights, capital, range, and horizon instead of falling back to 100% Spot SL/TP.
 */
export function buildMultiBranchAllocationFallbackSpec(options: {
  prompt: string;
  pool: SolanaPool | null;
  capitalUsd?: number;
  rangeMinPct?: number;
  rangeMaxPct?: number;
  horizonDays?: number;
  isVi?: boolean;
  repaired?: boolean;
}): { spec: GenUiAppSpec; title: string; edgeLabel: string } {
  const {
    prompt,
    pool,
    capitalUsd,
    rangeMinPct,
    rangeMaxPct,
    horizonDays,
    isVi = true,
    repaired = false,
  } = options;
  const sym = pool?.baseSymbol ?? "SOL";
  const quoteSym = pool?.quoteSymbol ?? "USDC";
  const capDefault = clamp(Math.round(capitalUsd ?? 5_000), 500, 1_000_000);
  const maxCap = Math.max(50_000, Math.ceil((capDefault * 4) / 5_000) * 5_000);
  const daysDefault = clamp(Math.round(horizonDays ?? 30), 7, 180);

  // Strip CLMM price-range bounds before reading allocation weights
  const withoutRanges = prompt
    .replace(/(?:±|\+\/-)\s*\d+(?:\.\d+)?\s*%?/gi, " ")
    .replace(
      /(?:khung|range|biên|band)?\s*-\s*\d+(?:\.\d+)?\s*%?\s*(?:đến|tới|to|\/|~|-|–)\s*\+?\s*\d+(?:\.\d+)?\s*%/gi,
      " ",
    );

  const extractLabeledPct = (re: RegExp): number | null => {
    const m = withoutRanges.match(re);
    if (!m) return null;
    const raw = Number(m[1] ?? m[2]);
    return Number.isFinite(raw) ? clamp(Math.round(raw), 0, 100) : null;
  };

  const rawSpotPct = extractLabeledPct(
    /\b(100|\d{1,2}(?:\.\d+)?)\s*%\s*(?:mua\s*)?(?:spot|giữ\s*thẳng|hold)|(?:spot|giữ\s*thẳng)\s*(?:sol|[a-z0-9x]+)?\s*\b(100|\d{1,2}(?:\.\d+)?)\s*%/i,
  );
  const rawLpPct = extractLabeledPct(
    /\b(100|\d{1,2}(?:\.\d+)?)\s*%\s*(?:gửi\s*|rải\s*|nạp\s*)?(?:lp|clmm|whirlpool|orca|raydium|meteora|thanh\s*khoản)|(?:lp|clmm|whirlpool|orca|raydium|meteora)\s*(?:[a-z0-9/]+)?\s*\b(100|\d{1,2}(?:\.\d+)?)\s*%/i,
  );
  const rawPaxgPct = extractLabeledPct(
    /\b(100|\d{1,2}(?:\.\d+)?)\s*%\s*(?:vàng\s*)?(?:paxg|gold|rwa|vàng)|(?:paxg|gold|vàng)\s*\b(100|\d{1,2}(?:\.\d+)?)\s*%/i,
  );
  const hasPaxgBranch =
    /\b(?:paxg|gold|vàng)\b/i.test(withoutRanges) || (rawPaxgPct !== null && rawPaxgPct > 0);
  const hasLpBranch =
    /\b(?:lp|clmm|whirlpool|orca|raydium|meteora)\b|thanh\s*khoản/i.test(prompt);

  // Support slash weight shorthand (e.g. "Build a 50/50 SOL + PAXG portfolio" or "50/30/20 SOL + LP + PAXG")
  let slashSpotPct: number | null = null;
  let slashLpPct: number | null = null;
  let slashPaxgPct: number | null = null;
  if (rawSpotPct === null && rawLpPct === null && rawPaxgPct === null) {
    const slashMatch = withoutRanges.match(
      /\b(\d{1,2})\s*\/\s*(\d{1,2})(?:\s*\/\s*(\d{1,2}))?\b/,
    );
    if (slashMatch) {
      const a = Number(slashMatch[1]);
      const b = Number(slashMatch[2]);
      const c = slashMatch[3] ? Number(slashMatch[3]) : null;
      const total = a + b + (c ?? 0);
      if (Number.isFinite(total) && Math.abs(total - 100) < 0.01 && a > 0 && b > 0) {
        if (c !== null && c > 0) {
          slashSpotPct = a;
          slashLpPct = hasLpBranch ? b : 0;
          slashPaxgPct = hasPaxgBranch ? c : 0;
        } else if (hasLpBranch && !hasPaxgBranch) {
          slashSpotPct = a;
          slashLpPct = b;
        } else if (!hasLpBranch && hasPaxgBranch) {
          slashSpotPct = a;
          slashLpPct = 0;
          slashPaxgPct = b;
        } else {
          slashSpotPct = a;
          slashLpPct = hasLpBranch ? b : 0;
        }
      }
    }
  }

  let spotPct = rawSpotPct ?? slashSpotPct ?? (hasLpBranch ? 50 : 60);
  let lpPct =
    rawLpPct ??
    slashLpPct ??
    (hasLpBranch ? (hasPaxgBranch ? 30 : 100 - spotPct) : 0);
  let hedgePct = hasPaxgBranch
    ? (rawPaxgPct ?? slashPaxgPct ?? Math.max(0, 100 - spotPct - lpPct))
    : Math.max(0, 100 - spotPct - lpPct);

  // Normalize cleanly if user supplied weights summing != 100
  const sumW = spotPct + lpPct + hedgePct;
  if (sumW > 100) {
    spotPct = Math.round((spotPct / sumW) * 100);
    lpPct = Math.round((lpPct / sumW) * 100);
    hedgePct = Math.max(0, 100 - spotPct - lpPct);
  } else if (sumW < 100 && !hasPaxgBranch && hasLpBranch && rawSpotPct !== null && rawLpPct === null) {
    lpPct = 100 - spotPct;
    hedgePct = 0;
  }

  const lowerRangeDefault = clamp(Math.round(Math.abs(rangeMinPct ?? 15)), 5, 60);
  const upperRangeDefault = clamp(Math.round(Math.abs(rangeMaxPct ?? 15)), 5, 120);
  const hasAsymmetricRange = lowerRangeDefault !== upperRangeDefault;
  const rawBaseApr =
    pool && pool.reserveUsd > 0 && pool.volume24hUsd > 0
      ? ((pool.volume24hUsd * ((pool.feeTierBps || 25) / 10_000)) / pool.reserveUsd) * 365 * 100
      : 42;
  const baseAprDefault = clamp(Math.round(rawBaseApr / 5) * 5, 10, 120);
  const baseAprMax = Math.max(180, Math.ceil((baseAprDefault * 2) / 20) * 20);
  const hedgeSymbol = hasPaxgBranch ? "PAXG" : "USDC";

  const lpProtocol: "orca" | "raydium" | "meteora" = /raydium/i.test(prompt)
    ? "raydium"
    : /meteora/i.test(prompt)
      ? "meteora"
      : "orca";
  const lpDexName =
    lpProtocol === "raydium" ? "Raydium" : lpProtocol === "meteora" ? "Meteora" : "Orca";

  const rangeFormulaLow = hasAsymmetricRange ? "lowerRangePct" : "rangePct";
  const rangeFormulaHigh = hasAsymmetricRange ? "upperRangePct" : "rangePct";

  const spec: GenUiAppSpec = {
    version: "1.0",
    badge: hasPaxgBranch
      ? lpPct > 0
        ? `Spot + LP + ${hedgeSymbol}`
        : `${sym} + ${hedgeSymbol}`
      : lpPct > 0
        ? `Spot + CLMM LP · ${sym}`
        : `Spot · ${sym}`,
    subtitle: isVi
      ? `${sym} (${spotPct}% Spot / ${lpPct}% LP ${lpDexName}${hedgePct > 0 ? ` / ${hedgePct}% ${hedgeSymbol}` : ""})`
      : `${sym} (${spotPct}% Spot / ${lpPct}% ${lpDexName} LP${hedgePct > 0 ? ` / ${hedgePct}% ${hedgeSymbol}` : ""})`,
    inputs: [
      {
        key: "capitalUsd",
        label: isVi ? "Tổng vốn ($)" : "Total Capital ($)",
        kind: "slider",
        min: 500,
        max: maxCap,
        step: 250,
        defaultValue: capDefault,
        unit: "$",
      },
      {
        key: "spotPct",
        label: isVi ? `Tỷ trọng Spot ${sym} (%)` : `${sym} Spot Share (%)`,
        kind: "slider",
        min: 0,
        max: 100,
        step: 1,
        defaultValue: spotPct,
        unit: "%",
      },
      {
        key: "lpPct",
        label: isVi ? `Tỷ trọng LP ${lpDexName} (%)` : `${lpDexName} LP Share (%)`,
        kind: "slider",
        min: 0,
        max: 100,
        step: 1,
        defaultValue: lpPct,
        unit: "%",
      },
      ...(hasAsymmetricRange
        ? [
            {
              key: "lowerRangePct",
              label: isVi ? "Biên dưới LP (%)" : "LP Lower Bound (%)",
              kind: "slider" as const,
              min: 5,
              max: 60,
              step: 1,
              defaultValue: lowerRangeDefault,
              unit: "%",
            },
            {
              key: "upperRangePct",
              label: isVi ? "Biên trên LP (%)" : "LP Upper Bound (%)",
              kind: "slider" as const,
              min: 5,
              max: 120,
              step: 1,
              defaultValue: upperRangeDefault,
              unit: "%",
            },
          ]
        : [
            {
              key: "rangePct",
              label: isVi ? "Biên khung LP (±%)" : "LP Range Width (±%)",
              kind: "slider" as const,
              min: 5,
              max: 60,
              step: 1,
              defaultValue: lowerRangeDefault,
              unit: "%",
            },
          ]),
      {
        key: "horizonDays",
        label: isVi ? "Kỳ hạn (ngày)" : "Horizon (days)",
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
      { key: "effSpotPct", formula: "min(spotPct, 100)" },
      { key: "effLpPct", formula: "min(lpPct, max(100 - effSpotPct, 0))" },
      { key: "effReservePct", formula: "max(100 - effSpotPct - effLpPct, 0)" },
      { key: "spotCapUsd", formula: "capitalUsd * (effSpotPct / 100)" },
      { key: "lpCapUsd", formula: "capitalUsd * (effLpPct / 100)" },
      { key: "reserveCapUsd", formula: "capitalUsd * (effReservePct / 100)" },
      { key: "pa", formula: `spotPrice * max(1 - ${rangeFormulaLow} / 100, 0.05)` },
      { key: "pb", formula: `spotPrice * (1 + ${rangeFormulaHigh} / 100)` },
      { key: "sqrtP0", formula: "sqrt(max(spotPrice, 0.000001))" },
      { key: "sqrtPa", formula: "sqrt(max(pa, 0.000001))" },
      { key: "sqrtPb", formula: "sqrt(max(pb, 0.000001))" },
      {
        key: "unitVal0",
        formula: "(sqrtP0 - sqrtPa) + spotPrice * (safeDiv(1, sqrtP0) - safeDiv(1, sqrtPb))",
      },
      { key: "L", formula: "safeDiv(lpCapUsd, max(unitVal0, 0.000001))" },
      { key: "x0", formula: "L * (safeDiv(1, sqrtP0) - safeDiv(1, sqrtPb))" },
      { key: "y0", formula: "L * (sqrtP0 - sqrtPa)" },
      { key: "lpBaseEntryUsd", formula: "x0 * spotPrice" },
      { key: "lpQuoteEntryUsd", formula: "y0" },
      { key: "totalBaseSwapUsd", formula: "spotCapUsd + lpBaseEntryUsd" },
      { key: "simPrice", formula: "spotPrice * max(1 + shockPct / 100, 0.05)" },
      { key: "spotValUsd", formula: "spotCapUsd * safeDiv(simPrice, max(spotPrice, 0.000001))" },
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
      { key: "lpHodlUsd", formula: "x0 * simPrice + y0" },
      { key: "ilUsd", formula: "if(abs(shockPct) < 0.0001, 0, min(lpPosUsd - lpHodlUsd, 0))" },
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
      {
        key: "effectiveAprPct",
        formula:
          "if(lpCapUsd <= 0, 0, safeDiv(260 * anchoredBaseApr * relMult, max((260 - anchoredBaseApr) + anchoredBaseApr * relMult, 0.01)))",
      },
      {
        key: "inRangeRatio",
        formula: "if(simPrice > pa && simPrice < pb, 1, 0)",
      },
      {
        key: "lpFeesUsd",
        formula: "lpCapUsd * (effectiveAprPct / 100) * (horizonDays / 365) * inRangeRatio",
      },
      {
        key: "reserveValUsd",
        formula: hasPaxgBranch
          ? "reserveCapUsd * (1 + (shockPct / 100) * if(shockPct < 0, 0.10, 0.25))"
          : "reserveCapUsd",
      },
      { key: "totalPortValUsd", formula: "spotValUsd + lpPosUsd + lpFeesUsd + reserveValUsd" },
      { key: "netPnlUsd", formula: "totalPortValUsd - capitalUsd" },
      {
        key: "pureSpotPnlUsd",
        formula: "capitalUsd * (safeDiv(simPrice, max(spotPrice, 0.000001)) - 1)",
      },
    ],
    widgets: [
      {
        type: "kpi-grid",
        title: isVi ? "Tóm tắt chiến lược đa nhánh" : "Multi-Branch Strategy Summary",
        items: [
          {
            label: isVi ? `Vốn Spot ${sym}` : `${sym} Spot Capital`,
            formula: "spotCapUsd",
            format: "usd",
          },
          {
            label: isVi ? `Vốn LP ${lpDexName}` : `${lpDexName} LP Capital`,
            formula: "lpCapUsd",
            format: "usd",
          },
          {
            label: isVi ? "Phí LP dự kiến" : "Est. LP Fees",
            formula: "lpFeesUsd",
            format: "usd",
            positiveWhen: "gt0",
          },
          {
            label: isVi ? "APR hiệu dụng LP" : "Effective LP APR",
            formula: "effectiveAprPct",
            format: "pct",
            positiveWhen: "gt0",
          },
        ],
      },
      {
        type: "alert",
        conditionFormula: "spotPct + lpPct > 100",
        severity: "warning",
        title: isVi
          ? "Tổng tỷ trọng vượt 100% — tự động chuẩn hóa"
          : "Total Weights Exceed 100% — Auto-Normalized",
        message: isVi
          ? "Tổng tỷ trọng Spot + LP đang vượt 100%; nhánh LP tự động giới hạn theo phần vốn còn lại để bảo toàn 100% tổng vốn."
          : "Combined Spot + LP weights exceed 100%; the LP leg is automatically capped to remaining capital so total principal stays conserved at 100%.",
        metricFormula: "spotPct + lpPct",
        metricFormat: "pct",
      },
      {
        type: "chart",
        title: isVi
          ? `PnL so với 100% Spot ${sym}`
          : `PnL vs 100% Spot ${sym}`,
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
            key: "comboNet",
            label: isVi ? "Danh mục kết hợp" : "Combined Portfolio",
            formula: "netPnlUsd",
            color: "emerald",
          },
          {
            key: "spot100Net",
            label: isVi ? `100% Spot ${sym}` : `100% Spot ${sym}`,
            formula: "pureSpotPnlUsd",
            color: "sky",
          },
        ],
      },
      {
        type: "breakdown",
        title: isVi ? "Phân bổ vốn" : "Capital Split",
        items: [
          {
            label: isVi ? `Spot ${sym}` : `${sym} Spot`,
            formula: "spotCapUsd",
            format: "usd",
            color: "sky",
          },
          {
            label: isVi ? `LP ${lpDexName} (${sym}+${quoteSym})` : `${lpDexName} LP (${sym}+${quoteSym})`,
            formula: "lpCapUsd",
            format: "usd",
            color: "emerald",
          },
          {
            label: hasPaxgBranch
              ? isVi
                ? "Vàng RWA (PAXG)"
                : "RWA Gold (PAXG)"
              : isVi
                ? "USDC dự phòng"
                : "USDC Reserve",
            formula: "reserveCapUsd",
            format: "usd",
            color: "amber",
          },
        ],
      },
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
            label: isVi ? "Phí LP" : "LP Fees",
            formula: "lpFeesUsd",
            format: "usd",
          },
          {
            label: "IL ($)",
            formula: "ilUsd",
            format: "usd_signed",
            highlightNegative: true,
          },
          {
            label: isVi ? "PnL ròng" : "Net PnL",
            formula: "netPnlUsd",
            format: "usd_signed",
            highlightNegative: true,
          },
          {
            label: isVi ? "So với 100% Spot" : "vs 100% Spot",
            formula: "netPnlUsd - pureSpotPnlUsd",
            format: "usd_signed",
            highlightNegative: true,
          },
        ],
      },
    ],
    executionSteps: [
      {
        id: "step_swap_spot",
        protocol: "jupiter",
        action: "swap",
        branchGroup: "spot",
        fundingSource: "wallet",
        title: isVi ? `Mua Spot ${sym}` : `Buy Spot ${sym}`,
        subtitle: isVi ? `Đổi USDC → ${sym} qua Jupiter` : `Swap USDC → ${sym} via Jupiter`,
        inputSymbol: "USDC",
        outputSymbol: sym,
        amountFormula: "spotCapUsd",
        conditionFormula: "spotCapUsd > 1",
      },
      {
        id: "step_swap_lp_prep",
        protocol: "jupiter",
        action: "swap",
        branchGroup: "lp",
        fundingSource: "lp-prep",
        title: isVi ? `Đổi USDC → ${sym} (LP)` : `Swap USDC → ${sym} (LP)`,
        subtitle: isVi
          ? `Đổi ${quoteSym} → ${sym} qua Jupiter`
          : `Swap ${quoteSym} → ${sym} via Jupiter`,
        inputSymbol: "USDC",
        outputSymbol: sym,
        amountFormula: "lpBaseEntryUsd",
        feedsLpStepId: "step_open_lp",
        conditionFormula: "lpBaseEntryUsd > 1",
      },
      {
        id: "step_open_lp",
        protocol: lpProtocol,
        action: "lp",
        branchGroup: "lp",
        dependsOnStepId: "step_swap_lp_prep",
        dependsOnStepIds: ["step_swap_lp_prep"],
        fundingSource: "wallet",
        title: isVi
          ? `Nạp LP ${sym}/${quoteSym}`
          : `Deposit ${sym}/${quoteSym} LP`,
        subtitle: isVi
          ? `Nạp cặp ${sym}/${quoteSym} trên ${lpDexName}`
          : `Add ${sym}/${quoteSym} LP on ${lpDexName}`,
        inputSymbol: sym,
        secondaryInputSymbol: quoteSym,
        outputSymbol: `${sym}/${quoteSym}`,
        amountFormula: "lpCapUsd",
        rangeLowFormula: rangeFormulaLow,
        rangeHighFormula: rangeFormulaHigh,
        conditionFormula: "lpCapUsd > 1",
      },
      ...(hasPaxgBranch
        ? [
            {
              id: "step_swap_paxg",
              protocol: "jupiter" as const,
              action: "swap" as const,
              branchGroup: "paxg",
              fundingSource: "wallet" as const,
              title: isVi ? "Mua PAXG" : "Buy PAXG",
              subtitle: isVi ? "Đổi USDC → PAXG qua Jupiter" : "Swap USDC → PAXG via Jupiter",
              inputSymbol: "USDC",
              outputSymbol: "PAXG",
              amountFormula: "reserveCapUsd",
              conditionFormula: "reserveCapUsd > 1",
            },
          ]
        : [
            {
              id: "step_hold_reserve",
              protocol: "reserve" as const,
              action: "hold" as const,
              branchGroup: "reserve",
              fundingSource: "wallet" as const,
              title: isVi ? "Giữ USDC dự phòng" : "Hold USDC Reserve",
              subtitle: isVi ? "Giữ phần vốn dự phòng bằng USDC" : "Keep reserve capital in USDC",
              inputSymbol: "USDC",
              outputSymbol: "USDC",
              amountFormula: "reserveCapUsd",
              conditionFormula: "reserveCapUsd > 1",
            },
          ]),
    ],
    executionEdges: [
      {
        id: "edge_wallet_spot",
        from: "wallet_root",
        to: "step_swap_spot",
        kind: "split",
        label: "USDC",
        amountFormula: "spotCapUsd",
        sharePctFormula: "pct(spotCapUsd, max(capitalUsd, 1))",
      },
      {
        id: "edge_wallet_lp",
        from: "wallet_root",
        to: "step_swap_lp_prep",
        kind: "split",
        label: "USDC",
        amountFormula: "lpCapUsd",
        sharePctFormula: "pct(lpCapUsd, max(capitalUsd, 1))",
      },
      {
        id: "edge_lp_prep_open",
        from: "step_swap_lp_prep",
        to: "step_open_lp",
        kind: "handoff",
        label: `${sym}+${quoteSym}`,
        amountFormula: "lpCapUsd",
      },
      {
        id: hasPaxgBranch ? "edge_wallet_paxg" : "edge_wallet_reserve",
        from: "wallet_root",
        to: hasPaxgBranch ? "step_swap_paxg" : "step_hold_reserve",
        kind: "split",
        label: "USDC",
        amountFormula: "reserveCapUsd",
        sharePctFormula: "pct(reserveCapUsd, max(capitalUsd, 1))",
      },
    ],
  };

  const title = isVi
    ? hasPaxgBranch
      ? `${sym} ${spotPct}% Spot + ${lpPct}% LP + ${hedgePct}% PAXG`
      : `${sym} ${spotPct}% Spot + ${lpPct}% LP (${hasAsymmetricRange ? `-${lowerRangeDefault}%/+${upperRangeDefault}%` : `±${lowerRangeDefault}%`})`
    : hasPaxgBranch
      ? `${sym} ${spotPct}% Spot + ${lpPct}% LP + ${hedgePct}% PAXG`
      : `${sym} ${spotPct}% Spot + ${lpPct}% LP (${hasAsymmetricRange ? `-${lowerRangeDefault}%/+${upperRangeDefault}%` : `±${lowerRangeDefault}%`})`;

  return {
    spec: verifyAndAttachMathAudit(spec, pool, repaired),
    title,
    edgeLabel: isVi ? "Đa nhánh" : "Multi-Branch",
  };
}

export interface BuildUnleveragedMultiBranchOptions {
  prompt: string;
  pool: SolanaPool | null;
  intentCtx?: PromptIntentContext;
  evidence?: GatheredEvidence;
  isVi?: boolean;
  repaired?: boolean;
}

/**
 * Deterministic, AST-verified Single-Source-of-Truth builder for arbitrary UNLEVERAGED
 * multi-branch portfolios (2+ allocation legs, e.g. 50% LP SOL/USDC -10%/+20% 45d +
 * 30% Spot JUP SL 15%/TP 35% + 20% USDC Kamino Supply 7%/yr — or Spot + PAXG + Kamino Supply).
 * Strictly enforces ZERO borrow/debt/liquidation contamination, exact V3 piecewise CLMM IL,
 * exact clamped SL/TP payoff on the spot leg, positive Kamino lending supply yield,
 * 100% Spot benchmark comparison, and complete capital-conserving executionSteps[].
 */
export function buildUnleveragedMultiBranchFallbackSpec(
  options: BuildUnleveragedMultiBranchOptions,
): BespokeGenUiFallbackMatch {
  const { prompt, pool, evidence, repaired = false } = options;
  const intentCtx = resolveFallbackIntentCtx(prompt, pool, evidence, options.intentCtx);
  const isVi = options.isVi ?? intentCtx.locale === "vi";
  const params = intentCtx.params;
  const overrides = intentCtx.overrides;

  const capDefault = clamp(
    Math.round(params.capital.resolvedUsd ?? overrides.capitalUsd ?? 5_000),
    500,
    1_000_000,
  );
  const maxCap = Math.max(50_000, Math.ceil((capDefault * 4) / 5_000) * 5_000);
  const capStep =
    capDefault % 500 === 0 ? 500 : capDefault % 250 === 0 ? 250 : capDefault % 100 === 0 ? 100 : 50;
  const daysDefault = clamp(
    Math.round(params.horizonDays ?? overrides.horizonDays ?? 30),
    7,
    365,
  );
  const maxDays = Math.max(180, daysDefault);

  const lpLegSpec = params.allocationLegs.find((l) => l.kind === "lp");
  const stakeLegSpec = params.allocationLegs.find((l) => l.kind === "stake");
  const spotLegSpec = params.allocationLegs.find((l) => l.kind === "spot");
  const hedgeLegSpec = params.allocationLegs.find((l) => l.kind === "hedge");
  const reserveLegSpec = params.allocationLegs.find((l) => l.kind === "reserve");

  const hasLpLeg =
    Boolean(lpLegSpec) ||
    params.lp !== null ||
    params.protocolSteps.some((s) => s.action === "lp_deposit");

  const stakeStepSpec = params.protocolSteps.find((s) => s.action === "stake");
  const hasStakeLeg =
    Boolean(stakeLegSpec) ||
    params.staking !== null ||
    Boolean(stakeStepSpec) ||
    /\b(?:jitosol|msol|bsol|blazestake)\b|liquid\s*stak|\bstak(?:e|ing)\b[^?.!]{0,30}(?:jito|marinade|blazestake|sol)/i.test(
      prompt,
    );
  const stakeProtocol: "jito" | "marinade" | "blazestake" =
    params.staking?.protocol === "marinade" || /\bmarinade\b|\bmsol\b/i.test(prompt)
      ? "marinade"
      : /\bblazestake\b|\bbsol\b/i.test(prompt)
        ? "blazestake"
        : "jito";
  const stakeProtocolName =
    stakeProtocol === "marinade"
      ? "Marinade"
      : stakeProtocol === "blazestake"
        ? "BlazeStake"
        : "Jito";
  const stakeBaseSym = params.staking?.inputSymbol ?? "SOL";
  const stakeLstSym =
    params.staking?.outputSymbol ??
    (stakeProtocol === "marinade"
      ? "mSOL"
      : stakeProtocol === "blazestake"
        ? "bSOL"
        : "jitoSOL");
  const isJitoNativeStake =
    stakeProtocol === "jito" && stakeLstSym.toLowerCase() === "jitosol";
  const stakeLstMint =
    stakeLstSym.toLowerCase() === "msol"
      ? "mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So"
      : stakeLstSym.toLowerCase() === "bsol"
        ? "bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1"
        : "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn";
  const stakeApyDefault = clamp(
    Math.round((params.staking?.aprPct ?? stakeStepSpec?.aprPct ?? 7) * 2) / 2,
    0.5,
    25,
  );
  const stakeApyMax = Math.max(25, Math.ceil(stakeApyDefault * 2));

  const kaminoSupplyStep = params.protocolSteps.find(
    (s) => s.protocol === "kamino" && s.action === "supply",
  );
  const hasKaminoSupply =
    Boolean(kaminoSupplyStep) ||
    (!intentCtx.flags.hasLeverageOrBorrow && /\bkamino\b/i.test(prompt));
  const kaminoSupplyAprDefault = clamp(
    Number((kaminoSupplyStep?.aprPct ?? 7).toFixed(1)),
    0.5,
    25,
  );

  const hasPaxgLeg =
    Boolean(hedgeLegSpec) ||
    (!hasKaminoSupply && /\b(?:paxg|gold|vàng)\b/i.test(prompt));

  const lpBaseSym =
    params.lp?.pairSymbols?.[0] ??
    lpLegSpec?.symbol ??
    pool?.baseSymbol ??
    intentCtx.primarySymbol ??
    "SOL";
  const lpQuoteSym = params.lp?.pairSymbols?.[1] ?? pool?.quoteSymbol ?? "USDC";

  const { primarySymbol, secondarySymbols } = extractPromptSymbols(prompt);
  const nonQuoteMentioned = Array.from(
    new Set(
      [...(primarySymbol ? [primarySymbol] : []), ...secondarySymbols].filter(
        (s) => !PRESET_STABLE_SYMBOLS.has(s.toUpperCase()),
      ),
    ),
  );
  const externalSpotSym = nonQuoteMentioned.find(
    (s) =>
      s.toUpperCase() !== lpBaseSym.toUpperCase() &&
      s.toUpperCase() !== "PAXG" &&
      s.toUpperCase() !== "XAUT" &&
      (!hasStakeLeg || !/^(?:JITOSOL|MSOL|BSOL)$/i.test(s)),
  );
  const spotSym = hasStakeLeg
    ? stakeBaseSym
    : (spotLegSpec?.symbol ??
      (hasLpLeg ? (externalSpotSym ?? lpBaseSym) : (primarySymbol ?? pool?.baseSymbol ?? "SOL")));

  const benchmarkSym =
    /100\s*%\s*spot\s+([A-Za-z0-9x]+)/i.exec(prompt)?.[1]?.toUpperCase() ??
    (hasLpLeg ? lpBaseSym : spotSym);

  const lpPool =
    evidence?.pools.find(
      (p) => p.baseSymbol.toUpperCase() === lpBaseSym.toUpperCase(),
    ) ??
    (pool && pool.baseSymbol.toUpperCase() === lpBaseSym.toUpperCase() ? pool : pool);
  const spotPool =
    evidence?.pools.find(
      (p) => p.baseSymbol.toUpperCase() === spotSym.toUpperCase(),
    ) ?? null;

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
      ? "Raydium"
      : lpProtocol === "meteora"
        ? "Meteora"
        : "Orca";

  // Resolve branch weights conserving <= 100%
  const isPureKaminoSupply =
    hasKaminoSupply &&
    !hasLpLeg &&
    !hasStakeLeg &&
    !hasPaxgLeg &&
    !spotLegSpec &&
    params.allocationLegs.length === 0;
  let lpWeightDefault = hasLpLeg ? (lpLegSpec?.weightPct ?? 50) : 0;
  let spotWeightDefault = isPureKaminoSupply
    ? 0
    : ((hasStakeLeg ? (stakeLegSpec?.weightPct ?? spotLegSpec?.weightPct) : spotLegSpec?.weightPct) ??
      (hasLpLeg ? 30 : 50));
  let paxgWeightDefault = hasPaxgLeg ? (hedgeLegSpec?.weightPct ?? 30) : 0;
  let thirdWeightDefault = isPureKaminoSupply
    ? 100
    : hasLpLeg
      ? reserveLegSpec?.weightPct ??
        hedgeLegSpec?.weightPct ??
        Math.max(0, 100 - lpWeightDefault - spotWeightDefault)
      : reserveLegSpec?.weightPct ??
        Math.max(0, 100 - spotWeightDefault - paxgWeightDefault);

  if (hasLpLeg) {
    const total = lpWeightDefault + spotWeightDefault + thirdWeightDefault;
    if (total > 100) {
      lpWeightDefault = Math.round((lpWeightDefault / total) * 100);
      spotWeightDefault = Math.round((spotWeightDefault / total) * 100);
      thirdWeightDefault = Math.max(0, 100 - lpWeightDefault - spotWeightDefault);
    }
  } else {
    const total = spotWeightDefault + paxgWeightDefault + thirdWeightDefault;
    if (total > 100) {
      spotWeightDefault = Math.round((spotWeightDefault / total) * 100);
      paxgWeightDefault = Math.round((paxgWeightDefault / total) * 100);
      thirdWeightDefault = Math.max(0, 100 - spotWeightDefault - paxgWeightDefault);
    }
  }

  const lowerRangeDefault = clamp(
    Math.round(
      Math.abs(
        params.lpRangeLowerPct ??
          params.lpRange?.lowerPct ??
          overrides.rangeMinPct ??
          15,
      ),
    ),
    5,
    60,
  );
  const upperRangeDefault = clamp(
    Math.round(
      Math.abs(
        params.lpRangeUpperPct ??
          params.lpRange?.upperPct ??
          overrides.rangeMaxPct ??
          15,
      ),
    ),
    5,
    120,
  );
  const hasAsymmetricRange = Math.abs(lowerRangeDefault - upperRangeDefault) >= 1;
  const rangeFormulaLow = hasAsymmetricRange ? "lowerRangePct" : "rangePct";
  const rangeFormulaHigh = hasAsymmetricRange ? "upperRangePct" : "rangePct";

  const liveBaseAprRaw =
    lpPool && Number.isFinite(lpPool.estimatedBaseApr) && lpPool.estimatedBaseApr > 0
      ? lpPool.estimatedBaseApr
      : 45;
  const baseAprDefault = Math.max(
    10,
    Math.round(clamp(liveBaseAprRaw, 10, 120) / 5) * 5,
  );
  const baseAprMax = Math.max(200, Math.ceil((baseAprDefault * 1.65) / 25) * 25);

  const hasSlTp = params.stopLossPct !== null || params.takeProfitPct !== null;
  const stopLossDefault = clamp(Math.round(params.stopLossPct ?? 15), 2, 50);
  const takeProfitDefault = clamp(Math.round(params.takeProfitPct ?? 35), 5, 200);
  const tpMax = Math.max(150, Math.ceil((takeProfitDefault * 1.5) / 10) * 10);

  const shockRows = buildDynamicShockRows(
    hasLpLeg
      ? [-35, -20, -lowerRangeDefault, 0, upperRangeDefault, 35, 50]
      : [-40, -25, -10, 0, 20, 40, 60],
    params.shockRange,
    hasSlTp ? [-stopLossDefault, takeProfitDefault] : [],
  );
  const chartMin = Math.min(-40, shockRows[0] - 5);
  const chartMax = Math.max(55, shockRows[shockRows.length - 1] + 5);

  const thirdLegLabel = hasKaminoSupply
    ? isVi
      ? "USDC gửi Kamino"
      : "Kamino USDC Supply"
    : hasPaxgLeg
      ? isVi
        ? "Vàng RWA (PAXG)"
        : "RWA Gold (PAXG)"
      : isVi
        ? "USDC dự phòng"
        : "USDC Reserve";

  const rangeText = hasAsymmetricRange
    ? `-${lowerRangeDefault}%/+${upperRangeDefault}%`
    : `±${lowerRangeDefault}%`;
  const badgeParts = [
    ...(hasStakeLeg ? [`${spotWeightDefault}% Stake ${stakeProtocolName}`] : []),
    ...(hasLpLeg ? [`${lpWeightDefault}% LP ${lpBaseSym}/${lpQuoteSym}`] : []),
    ...(!hasStakeLeg && spotWeightDefault > 0 ? [`${spotWeightDefault}% Spot ${spotSym}`] : []),
    ...(hasLpLeg
      ? thirdWeightDefault > 0
        ? [
            hasKaminoSupply
              ? `${thirdWeightDefault}% Kamino USDC`
              : hasPaxgLeg
                ? `${thirdWeightDefault}% PAXG`
                : `${thirdWeightDefault}% USDC`,
          ]
        : []
      : [
          ...(hasPaxgLeg && paxgWeightDefault > 0 ? [`${paxgWeightDefault}% PAXG`] : []),
          ...(thirdWeightDefault > 0
            ? [hasKaminoSupply ? `${thirdWeightDefault}% Kamino USDC` : `${thirdWeightDefault}% USDC`]
            : []),
        ]),
  ];
  const badge = badgeParts.join(" · ").slice(0, 60);
  const subtitle = isVi
    ? `Danh mục không đòn bẩy ${formatUsdCompact(capDefault)}${hasStakeLeg ? ` · Stake ${stakeProtocolName} ${stakeApyDefault}%/năm` : ""}${hasLpLeg ? ` · LP ${rangeText}` : ""}${hasSlTp ? ` · SL -${stopLossDefault}% / TP +${takeProfitDefault}%` : ""}${hasKaminoSupply ? ` · Kamino ${kaminoSupplyAprDefault}%/năm` : ""}`
    : `Unleveraged ${formatUsdCompact(capDefault)} portfolio${hasStakeLeg ? ` · ${stakeProtocolName} Stake ${stakeApyDefault}% APY` : ""}${hasLpLeg ? ` · LP ${rangeText}` : ""}${hasSlTp ? ` · SL -${stopLossDefault}% / TP +${takeProfitDefault}%` : ""}${hasKaminoSupply ? ` · Kamino ${kaminoSupplyAprDefault}% APR` : ""}`;

  const inputs: GenUiAppSpec["inputs"] = [
    {
      key: "capitalUsd",
      label: isVi ? "Tổng vốn ($)" : "Total Capital ($)",
      kind: "slider",
      min: 500,
      max: maxCap,
      step: capStep,
      defaultValue: capDefault,
      unit: "$",
    },
    ...(hasStakeLeg
      ? [
          {
            key: "stakeWeightPct",
            label: isVi
              ? `Tỷ trọng Stake ${stakeProtocolName} (${stakeLstSym}) (%)`
              : `${stakeProtocolName} Stake (${stakeLstSym}) Share (%)`,
            kind: "slider" as const,
            min: 0,
            max: 100,
            step: 1,
            defaultValue: spotWeightDefault,
            unit: "%",
          },
          {
            key: "stakeApyPct",
            label: isVi
              ? `Lãi suất Stake ${stakeProtocolName} (%/năm)`
              : `${stakeProtocolName} Staking APY (%)`,
            kind: "slider" as const,
            min: 0,
            max: stakeApyMax,
            step: 0.5,
            defaultValue: stakeApyDefault,
            unit: "%",
          },
        ]
      : []),
    ...(hasLpLeg
      ? [
          {
            key: "lpWeightPct",
            label: isVi
              ? `Tỷ trọng LP ${lpBaseSym}/${lpQuoteSym} (%)`
              : `${lpBaseSym}/${lpQuoteSym} LP Share (%)`,
            kind: "slider" as const,
            min: 0,
            max: 100,
            step: 1,
            defaultValue: lpWeightDefault,
            unit: "%",
          },
        ]
      : []),
    ...(!hasStakeLeg
      ? [
          {
            key: "spotLegWeightPct",
            label: isVi ? `Tỷ trọng Spot ${spotSym} (%)` : `${spotSym} Spot Share (%)`,
            kind: "slider" as const,
            min: 0,
            max: 100,
            step: 1,
            defaultValue: spotWeightDefault,
            unit: "%",
          },
        ]
      : []),
    ...(!hasLpLeg && hasPaxgLeg
      ? [
          {
            key: "paxgWeightPct",
            label: isVi ? "Tỷ trọng PAXG (%)" : "PAXG Share (%)",
            kind: "slider" as const,
            min: 0,
            max: 100,
            step: 1,
            defaultValue: paxgWeightDefault,
            unit: "%",
          },
        ]
      : []),
    ...(hasLpLeg
      ? hasAsymmetricRange
        ? [
            {
              key: "lowerRangePct",
              label: isVi ? "Biên dưới LP (%)" : "LP Lower Bound (%)",
              kind: "slider" as const,
              min: 5,
              max: 60,
              step: 1,
              defaultValue: lowerRangeDefault,
              unit: "%",
            },
            {
              key: "upperRangePct",
              label: isVi ? "Biên trên LP (%)" : "LP Upper Bound (%)",
              kind: "slider" as const,
              min: 5,
              max: 120,
              step: 1,
              defaultValue: upperRangeDefault,
              unit: "%",
            },
          ]
        : [
            {
              key: "rangePct",
              label: isVi ? "Biên khung LP (±%)" : "LP Range Width (±%)",
              kind: "slider" as const,
              min: 5,
              max: 60,
              step: 1,
              defaultValue: lowerRangeDefault,
              unit: "%",
            },
          ]
      : []),
    ...(hasSlTp
      ? [
          {
            key: "stopLossPct",
            label: isVi ? `Cắt lỗ ${spotSym} (%)` : `${spotSym} Stop Loss (%)`,
            kind: "slider" as const,
            min: 2,
            max: 50,
            step: 1,
            defaultValue: stopLossDefault,
            unit: "%",
          },
          {
            key: "takeProfitPct",
            label: isVi ? `Chốt lời ${spotSym} (%)` : `${spotSym} Take Profit (%)`,
            kind: "slider" as const,
            min: 5,
            max: tpMax,
            step: 1,
            defaultValue: takeProfitDefault,
            unit: "%",
          },
        ]
      : []),
    ...(hasKaminoSupply
      ? [
          {
            key: "kaminoSupplyAprPct",
            label: isVi ? "Lãi suất gửi Kamino (%)" : "Kamino Supply APR (%)",
            kind: "slider" as const,
            min: 0,
            max: 25,
            step: 0.5,
            defaultValue: kaminoSupplyAprDefault,
            unit: "%",
          },
        ]
      : []),
    {
      key: "horizonDays",
      label: isVi ? "Kỳ hạn (ngày)" : "Horizon (days)",
      kind: "slider",
      min: 7,
      max: maxDays,
      step: 1,
      defaultValue: daysDefault,
      unit: isVi ? "ngày" : "d",
    },
    ...(hasLpLeg
      ? [
          {
            key: "baseAprPct",
            label: isVi ? "APR tham chiếu pool" : "Pool Reference APR",
            kind: "slider" as const,
            min: 5,
            max: baseAprMax,
            step: 1,
            defaultValue: baseAprDefault,
            unit: "%",
          },
        ]
      : []),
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
  ];

  const computed: GenUiAppSpec["computed"] = [
    ...(hasLpLeg
      ? [
          { key: "effLpPct", formula: "min(lpWeightPct, 100)" },
          ...(hasStakeLeg
            ? [
                { key: "effStakePct", formula: "min(stakeWeightPct, max(100 - effLpPct, 0))" },
                { key: "usdcWeightPct", formula: "max(100 - effLpPct - effStakePct, 0)" },
                { key: "lpCapUsd", formula: "capitalUsd * (effLpPct / 100)" },
                { key: "stakeCapUsd", formula: "capitalUsd * (effStakePct / 100)" },
                { key: "usdcCapUsd", formula: "capitalUsd * (usdcWeightPct / 100)" },
              ]
            : [
                { key: "effSpotPct", formula: "min(spotLegWeightPct, max(100 - effLpPct, 0))" },
                { key: "usdcWeightPct", formula: "max(100 - effLpPct - effSpotPct, 0)" },
                { key: "lpCapUsd", formula: "capitalUsd * (effLpPct / 100)" },
                { key: "spotLegCapUsd", formula: "capitalUsd * (effSpotPct / 100)" },
                { key: "usdcCapUsd", formula: "capitalUsd * (usdcWeightPct / 100)" },
              ]),
          { key: "pa", formula: `spotPrice * max(1 - ${rangeFormulaLow} / 100, 0.05)` },
          { key: "pb", formula: `spotPrice * (1 + ${rangeFormulaHigh} / 100)` },
          { key: "sqrtP0", formula: "sqrt(max(spotPrice, 0.000001))" },
          { key: "sqrtPa", formula: "sqrt(max(pa, 0.000001))" },
          { key: "sqrtPb", formula: "sqrt(max(pb, 0.000001))" },
          {
            key: "unitVal0",
            formula:
              "(sqrtP0 - sqrtPa) + spotPrice * (safeDiv(1, sqrtP0) - safeDiv(1, sqrtPb))",
          },
          { key: "L", formula: "safeDiv(lpCapUsd, max(unitVal0, 0.000001))" },
          { key: "x0", formula: "L * (safeDiv(1, sqrtP0) - safeDiv(1, sqrtPb))" },
          { key: "y0", formula: "L * (sqrtP0 - sqrtPa)" },
          { key: "lpBaseEntryUsd", formula: "x0 * spotPrice" },
          { key: "lpQuoteEntryUsd", formula: "y0" },
          { key: "simPrice", formula: "spotPrice * max(1 + shockPct / 100, 0.05)" },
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
          { key: "lpHodlUsd", formula: "x0 * simPrice + y0" },
          {
            key: "ilUsd",
            formula: "if(abs(shockPct) < 0.0001, 0, min(lpPosUsd - lpHodlUsd, 0))",
          },
          { key: "ilPct", formula: "pct(ilUsd, max(lpHodlUsd, 1))" },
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
          {
            key: "effAprPct",
            formula:
              "if(lpCapUsd <= 0, 0, safeDiv(260 * anchoredBaseApr * relMult, max((260 - anchoredBaseApr) + anchoredBaseApr * relMult, 0.01)))",
          },
          { key: "inRange", formula: "if(simPrice > pa && simPrice < pb, 1, 0)" },
          {
            key: "lpFeesUsd",
            formula: "lpCapUsd * (effAprPct / 100) * (horizonDays / 365) * inRange",
          },
        ]
      : [
          ...(hasStakeLeg
            ? [
                { key: "effStakePct", formula: "min(stakeWeightPct, 100)" },
                {
                  key: "effPaxgPct",
                  formula: hasPaxgLeg ? "min(paxgWeightPct, max(100 - effStakePct, 0))" : "0",
                },
                { key: "usdcWeightPct", formula: "max(100 - effStakePct - effPaxgPct, 0)" },
                { key: "stakeCapUsd", formula: "capitalUsd * (effStakePct / 100)" },
              ]
            : [
                { key: "effSpotPct", formula: "min(spotLegWeightPct, 100)" },
                {
                  key: "effPaxgPct",
                  formula: hasPaxgLeg ? "min(paxgWeightPct, max(100 - effSpotPct, 0))" : "0",
                },
                { key: "usdcWeightPct", formula: "max(100 - effSpotPct - effPaxgPct, 0)" },
                { key: "spotLegCapUsd", formula: "capitalUsd * (effSpotPct / 100)" },
              ]),
          { key: "paxgCapUsd", formula: "capitalUsd * (effPaxgPct / 100)" },
          { key: "usdcCapUsd", formula: "capitalUsd * (usdcWeightPct / 100)" },
          { key: "simPrice", formula: "spotPrice * max(1 + shockPct / 100, 0.05)" },
          {
            key: "paxgValUsd",
            formula: "paxgCapUsd * (1 + (shockPct / 100) * if(shockPct < 0, 0.10, 0.25))",
          },
        ]),
    ...(hasStakeLeg
      ? [
          { key: "shockRatio", formula: "max(1 + shockPct / 100, 0.05)" },
          {
            key: "stakeYieldUsd",
            formula: "stakeCapUsd * (stakeApyPct / 100) * (horizonDays / 365)",
          },
          {
            key: "stakeValUsd",
            formula:
              "stakeCapUsd * (1 + (stakeApyPct / 100) * (horizonDays / 365)) * shockRatio",
          },
          { key: "stakePnlUsd", formula: "stakeValUsd - stakeCapUsd" },
        ]
      : [
          {
            key: "spotLegRetRatio",
            formula: hasSlTp
              ? "max(-stopLossPct / 100, min(takeProfitPct / 100, shockPct / 100))"
              : "max(shockPct / 100, -0.95)",
          },
          { key: "spotLegValUsd", formula: "spotLegCapUsd * (1 + spotLegRetRatio)" },
          { key: "spotLegPnlUsd", formula: "spotLegValUsd - spotLegCapUsd" },
        ]),
    {
      key: "kaminoInterestUsd",
      formula: hasKaminoSupply
        ? "usdcCapUsd * (kaminoSupplyAprPct / 100) * (horizonDays / 365)"
        : "0",
    },
    {
      key: "thirdLegValUsd",
      formula: hasKaminoSupply
        ? "usdcCapUsd + kaminoInterestUsd"
        : hasLpLeg && hasPaxgLeg
          ? "usdcCapUsd * (1 + (shockPct / 100) * if(shockPct < 0, 0.10, 0.25))"
          : "usdcCapUsd",
    },
    {
      key: "totalPortValUsd",
      formula: hasLpLeg
        ? hasStakeLeg
          ? "lpPosUsd + lpFeesUsd + stakeValUsd + thirdLegValUsd"
          : "lpPosUsd + lpFeesUsd + spotLegValUsd + thirdLegValUsd"
        : hasStakeLeg
          ? "stakeValUsd + paxgValUsd + thirdLegValUsd"
          : "spotLegValUsd + paxgValUsd + thirdLegValUsd",
    },
    { key: "netPnlUsd", formula: "totalPortValUsd - capitalUsd" },
    {
      key: "spot100PnlUsd",
      formula: "capitalUsd * (max(1 + shockPct / 100, 0.05) - 1)",
    },
    { key: "vsSpot100Usd", formula: "netPnlUsd - spot100PnlUsd" },
  ];

  const secondWeightVar = hasStakeLeg ? "stakeWeightPct" : "spotLegWeightPct";
  const weightSumFormula = hasLpLeg
    ? `lpWeightPct + ${secondWeightVar}`
    : hasPaxgLeg
      ? `${secondWeightVar} + paxgWeightPct`
      : secondWeightVar;

  const widgets: GenUiAppSpec["widgets"] = [
    {
      type: "alert",
      conditionFormula: `${weightSumFormula} > 100`,
      severity: "warning",
      title: isVi
        ? "Tổng tỷ trọng vượt 100% — tự động chuẩn hóa"
        : "Total Weights Exceed 100% — Auto-Normalized",
      message: isVi
        ? "Tổng tỷ trọng các nhánh đang vượt 100%; hệ thống tự giới hạn theo phần vốn còn lại để bảo toàn 100% tổng vốn."
        : "Combined branch weights exceed 100%; allocations are automatically capped to remaining capital so total principal stays conserved at 100%.",
      metricFormula: weightSumFormula,
      metricFormat: "pct",
    },
    {
      type: "kpi-grid",
      title: isVi ? "Tóm tắt chiến lược đa nhánh" : "Multi-Branch Strategy Summary",
      items: [
        {
          label: isVi ? "Lãi/Lỗ ròng" : "Net PnL",
          formula: "netPnlUsd",
          format: "usd_signed",
          positiveWhen: "gt0",
        },
        ...(hasLpLeg
          ? [
              {
                label: isVi ? "Phí LP dự kiến" : "Est. LP Fees",
                formula: "lpFeesUsd",
                format: "usd" as const,
                positiveWhen: "gt0" as const,
              },
            ]
          : []),
        ...(hasStakeLeg
          ? [
              {
                label: isVi ? `Lãi Stake ${stakeProtocolName}` : `${stakeProtocolName} Staking Yield`,
                formula: "stakeYieldUsd",
                format: "usd" as const,
                positiveWhen: "gt0" as const,
              },
            ]
          : hasKaminoSupply
            ? [
                {
                  label: isVi ? "Lãi Kamino" : "Kamino Yield",
                  formula: "kaminoInterestUsd",
                  format: "usd" as const,
                  positiveWhen: "gt0" as const,
                },
              ]
            : hasLpLeg
              ? [
                  {
                    label: isVi ? "APR hiệu dụng LP" : "Effective LP APR",
                    formula: "effAprPct",
                    format: "pct" as const,
                    positiveWhen: "gt0" as const,
                  },
                ]
              : [
                  {
                    label: isVi ? `Vốn Spot ${spotSym}` : `${spotSym} Spot Capital`,
                    formula: "spotLegCapUsd",
                    format: "usd" as const,
                    positiveWhen: "neutral" as const,
                  },
                ]),
        {
          label: isVi
            ? `So với 100% Spot ${benchmarkSym}`
            : `vs 100% Spot ${benchmarkSym}`,
          formula: "vsSpot100Usd",
          format: "usd_signed",
          positiveWhen: "gt0",
        },
      ],
    },
    {
      type: "chart",
      title: isVi
        ? `PnL so với 100% Spot ${benchmarkSym}`
        : `PnL vs 100% Spot ${benchmarkSym}`,
      chartType: "area",
      xVar: "shockPct",
      xMin: chartMin,
      xMax: chartMax,
      steps: 31,
      xLabel: isVi ? "Kịch bản giá" : "Price Shock",
      xFormat: "pct_signed",
      yFormat: "usd_signed",
      referenceXFormula: "shockPct",
      referenceXLabel: isVi ? "Kịch bản" : "Shock",
      zeroLine: true,
      series: [
        {
          key: "comboNet",
          label: isVi ? "Danh mục kết hợp" : "Combined Portfolio",
          formula: "netPnlUsd",
          color: "emerald",
        },
        {
          key: "spot100Net",
          label: `100% Spot ${benchmarkSym}`,
          formula: "spot100PnlUsd",
          color: "sky",
        },
      ],
    },
    {
      type: "scenario-table",
      title: isVi
        ? `Sốc giá thị trường (${shockRows[0]}% đến +${shockRows[shockRows.length - 1]}%)`
        : `Market Shock Matrix (${shockRows[0]}% to +${shockRows[shockRows.length - 1]}%)`,
      rowVar: "shockPct",
      rowValues: shockRows,
      rowLabel: isVi ? "Sốc giá" : "Shock",
      rowLabelFormat: "pct_signed",
      columns: [
        {
          label: isVi ? "PnL Danh mục" : "Portfolio PnL",
          formula: "netPnlUsd",
          format: "usd_signed",
          highlightNegative: true,
        },
        {
          label: `100% Spot ${benchmarkSym}`,
          formula: "spot100PnlUsd",
          format: "usd_signed",
          highlightNegative: true,
        },
        {
          label: isVi ? "So với 100% Spot" : "vs 100% Spot",
          formula: "vsSpot100Usd",
          format: "usd_signed",
          highlightNegative: true,
        },
        ...(hasLpLeg
          ? [
              {
                label: "IL (%)",
                formula: "ilPct",
                format: "pct_signed" as const,
                highlightNegative: true,
              },
              {
                label: isVi ? "Phí LP" : "LP Fees",
                formula: "lpFeesUsd",
                format: "usd" as const,
              },
            ]
          : [
              {
                label: hasStakeLeg
                  ? isVi
                    ? `PnL Stake ${stakeLstSym}`
                    : `${stakeLstSym} Stake PnL`
                  : isVi
                    ? `PnL ${spotSym}`
                    : `${spotSym} PnL`,
                formula: hasStakeLeg ? "stakePnlUsd" : "spotLegPnlUsd",
                format: "usd_signed" as const,
                highlightNegative: true,
              },
              {
                label: isVi ? "Tổng giá trị" : "Total Value",
                formula: "totalPortValUsd",
                format: "usd" as const,
              },
            ]),
      ],
    },
    {
      type: "breakdown",
      title: isVi ? "Phân bổ vốn" : "Capital Split",
      items: [
        ...(hasStakeLeg
          ? [
              {
                label: isVi
                  ? `Stake ${stakeProtocolName} (${stakeLstSym})`
                  : `${stakeProtocolName} Stake (${stakeLstSym})`,
                formula: "stakeCapUsd",
                format: "usd" as const,
                color: "sky" as const,
              },
            ]
          : []),
        ...(hasLpLeg
          ? [
              {
                label: isVi
                  ? `LP ${lpDexName} (${lpBaseSym}/${lpQuoteSym})`
                  : `${lpDexName} LP (${lpBaseSym}/${lpQuoteSym})`,
                formula: "lpCapUsd",
                format: "usd" as const,
                color: "emerald" as const,
              },
            ]
          : []),
        ...(!hasStakeLeg
          ? [
              {
                label: isVi ? `Spot ${spotSym}` : `${spotSym} Spot`,
                formula: "spotLegCapUsd",
                format: "usd" as const,
                color: "sky" as const,
              },
            ]
          : []),
        ...(!hasLpLeg && hasPaxgLeg
          ? [
              {
                label: isVi ? "Vàng RWA (PAXG)" : "RWA Gold (PAXG)",
                formula: "paxgCapUsd",
                format: "usd" as const,
                color: "amber" as const,
              },
            ]
          : []),
        {
          label: thirdLegLabel,
          formula: "usdcCapUsd",
          format: "usd",
          color: hasKaminoSupply ? "violet" : "amber",
        },
      ],
    },
  ];

  const executionSteps: NonNullable<GenUiAppSpec["executionSteps"]> = [
    ...(hasStakeLeg
      ? [
          {
            id: "step_buy_stake_sol",
            protocol: "jupiter" as const,
            action: "swap" as const,
            branchGroup: "stake",
            title: isVi
              ? `Mua ${stakeBaseSym} (cho ${stakeProtocolName})`
              : `Buy ${stakeBaseSym} (for ${stakeProtocolName})`,
            subtitle: isVi
              ? `Đổi USDC → ${stakeBaseSym} qua Jupiter để stake ${stakeProtocolName}`
              : `Swap USDC → ${stakeBaseSym} via Jupiter for ${stakeProtocolName} staking`,
            inputSymbol: "USDC",
            outputSymbol: stakeBaseSym,
            amountFormula: "stakeCapUsd",
            fundingSource: "wallet" as const,
            conditionFormula: "stakeCapUsd >= 1",
            inputMint: USDC_MINT,
            outputMint: SOL_MINT,
            ...(lpPool?.address && lpBaseSym.toUpperCase() === stakeBaseSym.toUpperCase()
              ? { poolAddress: lpPool.address }
              : {}),
          },
          {
            id: "step_stake_lst",
            protocol: isJitoNativeStake ? ("jito" as const) : ("jupiter" as const),
            action: isJitoNativeStake ? ("stake" as const) : ("swap" as const),
            branchGroup: "stake",
            title: isJitoNativeStake
              ? isVi
                ? `Stake ${stakeBaseSym} → ${stakeLstSym} trên ${stakeProtocolName}`
                : `Stake ${stakeBaseSym} → ${stakeLstSym} on ${stakeProtocolName}`
              : isVi
                ? `Đổi ${stakeBaseSym} → ${stakeLstSym} (${stakeProtocolName}) qua Jupiter`
                : `Swap ${stakeBaseSym} → ${stakeLstSym} (${stakeProtocolName}) via Jupiter`,
            subtitle: isJitoNativeStake
              ? isVi
                ? `Tích lũy lợi suất staking thanh khoản trên ${stakeProtocolName} cho phần vốn ${stakeBaseSym}`
                : `Earn liquid staking yield on ${stakeProtocolName} across your ${stakeBaseSym} leg`
              : isVi
                ? `Đổi ${stakeBaseSym} sang ${stakeLstSym} (${stakeProtocolName}) qua Jupiter v6`
                : `Swap ${stakeBaseSym} into ${stakeLstSym} (${stakeProtocolName}) via Jupiter v6`,
            inputSymbol: stakeBaseSym,
            outputSymbol: stakeLstSym,
            amountFormula: "stakeCapUsd",
            tokenAmountFormula: "safeDiv(stakeCapUsd, max(spotPrice, 0.0001))",
            tokenAmountUnit: stakeBaseSym,
            dependsOnStepId: "step_buy_stake_sol",
            dependsOnStepIds: ["step_buy_stake_sol"],
            fundingSource: "prior-step" as const,
            conditionFormula: "stakeCapUsd >= 1",
            inputMint: SOL_MINT,
            outputMint: stakeLstMint,
          },
        ]
      : []),
    ...(hasLpLeg
      ? [
          {
            id: "step_swap_lp_prep",
            protocol: "jupiter" as const,
            action: "swap" as const,
            branchGroup: "lp",
            title: isVi
              ? `Đổi ${lpQuoteSym} → ${lpBaseSym} (LP)`
              : `Swap ${lpQuoteSym} → ${lpBaseSym} (LP)`,
            subtitle: isVi
              ? `Đổi ${lpQuoteSym} → ${lpBaseSym} qua Jupiter`
              : `Swap ${lpQuoteSym} → ${lpBaseSym} via Jupiter`,
            inputSymbol: lpQuoteSym,
            outputSymbol: lpBaseSym,
            amountFormula: "lpBaseEntryUsd",
            fundingSource: "lp-prep" as const,
            feedsLpStepId: "step_open_lp",
            conditionFormula: "lpBaseEntryUsd >= 1",
            ...(lpPool?.quoteMint ? { inputMint: lpPool.quoteMint } : {}),
            ...(lpPool?.baseMint ? { outputMint: lpPool.baseMint } : {}),
            ...(lpPool?.address ? { poolAddress: lpPool.address } : {}),
          },
          {
            id: "step_open_lp",
            protocol: lpProtocol,
            action: "lp" as const,
            branchGroup: "lp",
            title: isVi
              ? `Nạp LP ${lpBaseSym}/${lpQuoteSym}`
              : `Deposit ${lpBaseSym}/${lpQuoteSym} LP`,
            subtitle: isVi
              ? `Nạp cặp ${lpBaseSym}/${lpQuoteSym} trên ${lpDexName}`
              : `Add ${lpBaseSym}/${lpQuoteSym} LP on ${lpDexName}`,
            inputSymbol: lpBaseSym,
            secondaryInputSymbol: lpQuoteSym,
            outputSymbol: `${lpBaseSym}/${lpQuoteSym}`,
            amountFormula: "lpCapUsd",
            rangeLowFormula: rangeFormulaLow,
            rangeHighFormula: rangeFormulaHigh,
            dependsOnStepId: "step_swap_lp_prep",
            dependsOnStepIds: ["step_swap_lp_prep"],
            fundingSource: "wallet" as const,
            conditionFormula: "lpCapUsd >= 1",
            ...(lpPool?.baseMint
              ? { inputMint: lpPool.baseMint, outputMint: lpPool.baseMint }
              : {}),
            ...(lpPool?.quoteMint ? { secondaryInputMint: lpPool.quoteMint } : {}),
            ...(lpPool?.address ? { poolAddress: lpPool.address } : {}),
          },
        ]
      : []),
    ...(!hasStakeLeg
      ? [
          {
            id: "step_swap_spot",
            protocol: "jupiter" as const,
            action: "swap" as const,
            branchGroup: "spot",
            title: isVi ? `Mua Spot ${spotSym}` : `Buy Spot ${spotSym}`,
            subtitle: isVi
              ? hasSlTp
                ? `Đổi USDC → ${spotSym} qua Jupiter (SL -${stopLossDefault}% / TP +${takeProfitDefault}%)`
                : `Đổi USDC → ${spotSym} qua Jupiter`
              : hasSlTp
                ? `Swap USDC → ${spotSym} via Jupiter (SL -${stopLossDefault}% / TP +${takeProfitDefault}%)`
                : `Swap USDC → ${spotSym} via Jupiter`,
            inputSymbol: "USDC",
            outputSymbol: spotSym,
            amountFormula: "spotLegCapUsd",
            fundingSource: "wallet" as const,
            conditionFormula: "spotLegCapUsd >= 1",
            ...(spotPool?.baseMint ? { outputMint: spotPool.baseMint } : {}),
            ...(spotPool?.address ? { poolAddress: spotPool.address } : {}),
          },
        ]
      : []),
    ...(!hasLpLeg && hasPaxgLeg
      ? [
          {
            id: "step_swap_paxg",
            protocol: "jupiter" as const,
            action: "swap" as const,
            branchGroup: "paxg",
            title: isVi ? "Mua PAXG" : "Buy PAXG",
            subtitle: isVi
              ? "Đổi USDC → PAXG qua Jupiter"
              : "Swap USDC → PAXG via Jupiter",
            inputSymbol: "USDC",
            outputSymbol: "PAXG",
            amountFormula: "paxgCapUsd",
            fundingSource: "wallet" as const,
            conditionFormula: "paxgCapUsd >= 1",
          },
        ]
      : []),
    ...(hasKaminoSupply
      ? [
          {
            id: "step_kamino_supply",
            protocol: "kamino" as const,
            action: "supply" as const,
            branchGroup: "kamino-supply",
            title: isVi ? "Gửi USDC vào Kamino" : "Supply USDC on Kamino",
            subtitle: isVi
              ? "Gửi USDC kiếm lãi trên Kamino Lend (không vay, không thanh lý)"
              : "Supply USDC to earn yield on Kamino Lend (no debt, no liquidation)",
            inputSymbol: "USDC",
            outputSymbol: "kUSDC",
            amountFormula: "usdcCapUsd",
            fundingSource: "wallet" as const,
            conditionFormula: "usdcCapUsd >= 1",
          },
        ]
      : hasLpLeg && hasPaxgLeg
        ? [
            {
              id: "step_swap_paxg",
              protocol: "jupiter" as const,
              action: "swap" as const,
              branchGroup: "paxg",
              title: isVi ? "Mua PAXG" : "Buy PAXG",
              subtitle: isVi
                ? "Đổi USDC → PAXG qua Jupiter"
                : "Swap USDC → PAXG via Jupiter",
              inputSymbol: "USDC",
              outputSymbol: "PAXG",
              amountFormula: "usdcCapUsd",
              fundingSource: "wallet" as const,
              conditionFormula: "usdcCapUsd >= 1",
            },
          ]
        : [
            {
              id: "step_hold_reserve",
              protocol: "reserve" as const,
              action: "hold" as const,
              branchGroup: "reserve",
              title: isVi ? "Giữ USDC dự phòng" : "Hold USDC Reserve",
              subtitle: isVi
                ? "Giữ phần vốn dự phòng bằng USDC"
                : "Keep reserve capital in USDC",
              inputSymbol: "USDC",
              outputSymbol: "USDC",
              amountFormula: "usdcCapUsd",
              fundingSource: "wallet" as const,
              conditionFormula: "usdcCapUsd >= 1",
            },
          ]),
  ];

  const executionEdges: GenUiExecutionEdgeSpec[] = [
    ...(hasStakeLeg
      ? [
          {
            id: "edge_wallet_stake",
            from: "wallet_root",
            to: "step_buy_stake_sol",
            kind: "split" as const,
            label: "USDC",
            amountFormula: "stakeCapUsd",
            sharePctFormula: "pct(stakeCapUsd, max(capitalUsd, 1))",
          },
          {
            id: "edge_stake_buy_lst",
            from: "step_buy_stake_sol",
            to: "step_stake_lst",
            kind: "handoff" as const,
            label: stakeBaseSym,
            amountFormula: "stakeCapUsd",
          },
        ]
      : []),
    ...(hasLpLeg
      ? [
          {
            id: "edge_wallet_lp",
            from: "wallet_root",
            to: "step_swap_lp_prep",
            kind: "split" as const,
            label: lpQuoteSym,
            amountFormula: "lpCapUsd",
            sharePctFormula: "pct(lpCapUsd, max(capitalUsd, 1))",
          },
          {
            id: "edge_lp_prep_open",
            from: "step_swap_lp_prep",
            to: "step_open_lp",
            kind: "handoff" as const,
            label: `${lpBaseSym}+${lpQuoteSym}`,
            amountFormula: "lpCapUsd",
          },
        ]
      : []),
    ...(!hasStakeLeg
      ? [
          {
            id: "edge_wallet_spot",
            from: "wallet_root",
            to: "step_swap_spot",
            kind: "split" as const,
            label: "USDC",
            amountFormula: "spotLegCapUsd",
            sharePctFormula: "pct(spotLegCapUsd, max(capitalUsd, 1))",
          },
        ]
      : []),
    ...(!hasLpLeg && hasPaxgLeg
      ? [
          {
            id: "edge_wallet_paxg",
            from: "wallet_root",
            to: "step_swap_paxg",
            kind: "split" as const,
            label: "USDC",
            amountFormula: "paxgCapUsd",
            sharePctFormula: "pct(paxgCapUsd, max(capitalUsd, 1))",
          },
        ]
      : []),
    ...(hasKaminoSupply
      ? [
          {
            id: "edge_wallet_kamino_supply",
            from: "wallet_root",
            to: "step_kamino_supply",
            kind: "split" as const,
            label: "USDC",
            amountFormula: "usdcCapUsd",
            sharePctFormula: "pct(usdcCapUsd, max(capitalUsd, 1))",
          },
        ]
      : hasLpLeg && hasPaxgLeg
        ? [
            {
              id: "edge_wallet_paxg",
              from: "wallet_root",
              to: "step_swap_paxg",
              kind: "split" as const,
              label: "USDC",
              amountFormula: "usdcCapUsd",
              sharePctFormula: "pct(usdcCapUsd, max(capitalUsd, 1))",
            },
          ]
        : [
            {
              id: "edge_wallet_reserve",
              from: "wallet_root",
              to: "step_hold_reserve",
              kind: "split" as const,
              label: "USDC",
              amountFormula: "usdcCapUsd",
              sharePctFormula: "pct(usdcCapUsd, max(capitalUsd, 1))",
            },
          ]),
  ];

  const spec: GenUiAppSpec = {
    version: "1.0",
    badge,
    subtitle,
    swapTargetSymbol: spotSym,
    ...(lpPool?.address ? { swapTargetPoolAddress: lpPool.address } : {}),
    inputs,
    computed,
    widgets,
    executionSteps,
    ...(executionEdges.length > 0 ? { executionEdges } : {}),
  };

  const audited = verifyAndAttachMathAudit(spec, lpPool ?? pool, repaired);
  const semanticFidelity = verifySpecSemanticFidelity(intentCtx, audited, lpPool ?? pool);
  return {
    spec: {
      ...audited,
      ...(audited.mathAudit
        ? { mathAudit: { ...audited.mathAudit, semanticFidelity } }
        : {}),
    },
    title: badge,
    edgeLabel: isVi ? "Đa nhánh" : "Multi-Branch",
  };
}
