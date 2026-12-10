import { formatUsdCompact } from "@/lib/format";
import type { GenUiAppSpec, GenUiWidgetSpec } from "@/lib/genui-engine";
import { verifyAndAttachMathAudit } from "@/lib/harness/math-verifier";
import {
  evaluatePreTradeVerdict,
  type PreTradeVerdictSummary,
} from "@/lib/solana-onchain";
import type { SolanaPool } from "@/lib/types";
import { clamp } from "../intent";
import type { GatheredEvidence } from "../types";

function parseCoinGeckoAuthorityFlag(val: string | null | undefined): boolean | null {
  if (!val) return null;
  const lower = val.trim().toLowerCase();
  if (!lower || ["no", "false", "none", "revoked", "disabled", "null"].includes(lower)) {
    return false;
  }
  return true;
}

export function buildVerdictChecklistFromEvidence(
  evidence?: GatheredEvidence,
  pool?: SolanaPool | null,
  tradeAmountUsd?: number,
  stopLossPct = 20,
): PreTradeVerdictSummary {
  const poolMint = pool?.baseMint?.trim() || null;
  const primaryMint = evidence?.primaryPool?.baseMint?.trim() || null;
  const poolHasDedicatedEvidence = Boolean(
    poolMint &&
      (evidence?.risksByMint?.[poolMint] || evidence?.jupiterByMint?.[poolMint]),
  );
  const initialPool =
    pool && (!primaryMint || (poolMint !== primaryMint && poolHasDedicatedEvidence))
      ? pool
      : (evidence?.primaryPool ?? pool ?? null);
  const targetMint =
    (initialPool?.baseMint ?? evidence?.risk?.mint ?? "").trim() || null;

  // Strictly match risk & pool by mint address so multi-token comparisons NEVER mix Token A's symbol with Token B's mint
  const risk =
    (targetMint ? evidence?.risksByMint?.[targetMint] : undefined) ??
    (evidence?.risk && (!targetMint || evidence.risk.mint.trim() === targetMint)
      ? evidence.risk
      : null);
  const resolvedPool =
    initialPool ??
    (risk?.mint ? evidence?.poolsByMint?.[risk.mint.trim()] : undefined) ??
    null;

  const rawJup =
    (targetMint ? evidence?.jupiterByMint?.[targetMint]?.quote : undefined) ??
    (evidence?.jupiter?.quote &&
    (!targetMint || evidence.jupiter.quote.outputMint.trim() === targetMint)
      ? evidence.jupiter.quote
      : null);
  const jup =
    rawJup && (!targetMint || rawJup.outputMint.trim() === targetMint) ? rawJup : null;

  const mintAuthorityActive = risk
    ? risk.onChain.ok
      ? Boolean(risk.onChain.mintAuthority)
      : parseCoinGeckoAuthorityFlag(risk.coingecko.mintAuthority)
    : null;
  const freezeAuthorityActive = risk
    ? risk.onChain.ok
      ? Boolean(risk.onChain.freezeAuthority)
      : parseCoinGeckoAuthorityFlag(risk.coingecko.freezeAuthority)
    : null;

  const jupUnroutable =
    jup !== null &&
    jup.source === "amm-fallback" &&
    Number(jup.outAmount ?? "0") <= 0;

  const jupiterImpactPct =
    jup !== null && !jupUnroutable
      ? Number.isFinite(jup.jupiterPriceImpactPct)
        ? jup.jupiterPriceImpactPct
        : jup.priceImpactPct
      : null;

  const poolTxns24h =
    resolvedPool && (resolvedPool.buys24h > 0 || resolvedPool.sells24h > 0)
      ? resolvedPool.buys24h + resolvedPool.sells24h
      : null;

  const transferFeeBps =
    risk?.onChain.transferFeeBps ??
    risk?.onChain.extensions.transferFeeConfig?.transferFeeBasisPoints ??
    0;
  const hasTransferHook = Boolean(risk?.onChain.extensions.transferHook?.programId);

  return evaluatePreTradeVerdict({
    baseMint: resolvedPool?.baseMint ?? risk?.mint ?? null,
    baseSymbol: resolvedPool?.baseSymbol ?? risk?.symbol ?? null,
    mintAuthorityActive,
    freezeAuthorityActive,
    isToken2022: risk?.onChain.tokenProgram === "token-2022",
    hasPermanentDelegate: Boolean(
      risk?.onChain.extensions.permanentDelegate ?? risk?.onChain.permanentDelegate
    ),
    transferFeeBps,
    hasTransferHook,
    hasTransferHookAuthority: Boolean(
      !hasTransferHook && risk?.onChain.extensions.transferHook?.authority
    ),
    isPaused: Boolean(risk?.onChain.extensions.pausableConfig?.paused),
    defaultAccountStateFrozen:
      risk?.onChain.extensions.defaultAccountState?.toLowerCase() === "frozen",
    hasMintCloseAuthority: Boolean(
      risk?.onChain.extensions.mintCloseAuthority ?? risk?.onChain.mintCloseAuthority
    ),
    hasConfigurableTransferFeeAuthority: Boolean(
      transferFeeBps === 0 && risk?.onChain.extensions.transferFeeConfig?.configAuthority
    ),
    top10Pct: risk?.effectiveTop10Pct ?? null,
    tvlUsd: resolvedPool?.reserveUsd ?? null,
    volume24hUsd: resolvedPool && resolvedPool.volume24hUsd > 0 ? resolvedPool.volume24hUsd : null,
    txns24h: poolTxns24h,
    jupiterImpactPct,
    isHoneypot: risk?.coingecko.isHoneypot ?? null,
    noSellLiquidity: jupUnroutable,
    tradeAmountUsd: tradeAmountUsd ?? jup?.amountUsd ?? 2_000,
    stopLossPct,
  });
}

export function formatConciseVerdictTitle(
  verdict: PreTradeVerdictSummary,
  isVi: boolean,
): string {
  if (verdict.level === "danger") {
    return isVi
      ? `Rủi ro cao · ${verdict.failedCount} cảnh báo`
      : `High risk · ${verdict.failedCount} ${verdict.failedCount === 1 ? "issue" : "issues"}`;
  }
  if (verdict.level === "caution") {
    return isVi
      ? `Lưu ý · ${verdict.warnCount} cảnh báo`
      : `Note · ${verdict.warnCount} ${verdict.warnCount === 1 ? "warning" : "warnings"}`;
  }
  return isVi
    ? `An toàn · ${verdict.passedCount}/${verdict.totalCount} đạt`
    : `Safe · ${verdict.passedCount}/${verdict.totalCount} passed`;
}

export interface BuildQuickVerdictGenUiOptions {
  pool: SolanaPool | null;
  evidence?: GatheredEvidence;
  capitalUsd?: number;
  stopLossPct?: number;
  takeProfitPct?: number;
  isVi?: boolean;
  prompt?: string;
}

const CONDITIONAL_TP_CUE_RE = /(?:chốt\s*lời|chốt\s*lãi|take[\s-]*profit|\btp\b)/i;
const CONDITIONAL_SL_CUE_RE = /(?:cắt\s*lỗ|stop[\s-]*loss|\bsl\b)/i;
const CONDITIONAL_EXPLICIT_TPSL_RE =
  /(?:\bif\b|nếu|conditional|điều\s*kiện)[^.!?\n]{0,80}(?:\btp\s*\/\s*sl\b|\bsl\s*\/\s*tp\b)/i;

function wantsConditionalTpSlBranches(prompt?: string): boolean {
  if (!prompt || !prompt.trim()) return false;
  return (
    (CONDITIONAL_TP_CUE_RE.test(prompt) && CONDITIONAL_SL_CUE_RE.test(prompt)) ||
    CONDITIONAL_EXPLICIT_TPSL_RE.test(prompt)
  );
}

export function extractQuickVerdictSlTp(
  prompt: string,
  overrides?: { stopLossPct?: number; takeProfitPct?: number },
): { stopLossPct?: number; takeProfitPct?: number } {
  let sl = overrides?.stopLossPct;
  let tp = overrides?.takeProfitPct;

  if (sl === undefined) {
    const slMatch =
      prompt.match(
        /(?:cắt\s*lỗ|stop[\s-]*loss|\bsl\b)\s*(?:ở|tại|at|=|:|là|-)?\s*-?\s*(\d{1,2}(?:\.\d+)?)\s*%/i,
      ) ??
      prompt.match(
        /-\s*(\d{1,2}(?:\.\d+)?)\s*%\s*(?:cắt\s*lỗ|stop[\s-]*loss|\bsl\b)/i,
      );
    if (slMatch) {
      const parsed = Number(slMatch[1]);
      if (Number.isFinite(parsed) && parsed >= 2 && parsed <= 50) {
        sl = parsed;
      }
    }
  }

  if (tp === undefined) {
    const tpMatch =
      prompt.match(
        /(?:chốt\s*lời|take[\s-]*profit|mục\s*tiêu|\btp\b)\s*(?:ở|tại|at|=|:|là|\+)?\s*\+?\s*(\d{1,3}(?:\.\d+)?)\s*%/i,
      ) ??
      prompt.match(
        /\+?\s*(\d{1,3}(?:\.\d+)?)\s*%\s*(?:chốt\s*lời|take[\s-]*profit|\btp\b)/i,
      );
    if (tpMatch) {
      const parsed = Number(tpMatch[1]);
      if (Number.isFinite(parsed) && parsed >= 5 && parsed <= 500) {
        tp = parsed;
      }
    }
  }

  return {
    ...(sl !== undefined ? { stopLossPct: sl } : {}),
    ...(tp !== undefined ? { takeProfitPct: tp } : {}),
  };
}

export function buildQuickVerdictGenUiSpec(
  options: BuildQuickVerdictGenUiOptions,
): GenUiAppSpec {
  const {
    pool,
    evidence,
    capitalUsd,
    isVi = true,
    prompt,
  } = options;
  const extractedSlTp = prompt
    ? extractQuickVerdictSlTp(prompt, {
        ...(options.stopLossPct !== undefined ? { stopLossPct: options.stopLossPct } : {}),
        ...(options.takeProfitPct !== undefined ? { takeProfitPct: options.takeProfitPct } : {}),
      })
    : {};
  const stopLossPct = options.stopLossPct ?? extractedSlTp.stopLossPct ?? 20;
  const takeProfitPct = options.takeProfitPct ?? extractedSlTp.takeProfitPct ?? 25;
  const includeConditionalTpSl = wantsConditionalTpSlBranches(prompt);
  const resolvedPool = pool ?? evidence?.primaryPool ?? null;
  const sym = resolvedPool?.baseSymbol ?? evidence?.risk?.symbol ?? "SOL";

  const rawEntry =
    capitalUsd !== undefined && Number.isFinite(capitalUsd) && capitalUsd >= 100
      ? Math.round(capitalUsd)
      : 2_000;
  const maxEntry = Math.max(25_000, Math.ceil((rawEntry * 4) / 1_000) * 1_000);
  const entryDefault = clamp(rawEntry, 100, maxEntry);
  const entryStep = entryDefault % 100 === 0 ? 100 : entryDefault % 50 === 0 ? 50 : 10;
  const slDefault = clamp(Math.round(stopLossPct), 2, 50);
  const tpMax = Math.max(
    150,
    Math.ceil(clamp(Math.round(takeProfitPct), 5, 500) / 10) * 10,
  );
  const tpDefault = clamp(Math.round(takeProfitPct), 5, tpMax);

  const verdict = buildVerdictChecklistFromEvidence(
    evidence,
    resolvedPool,
    entryDefault,
    slDefault,
  );
  const tvlUsd = resolvedPool?.reserveUsd ?? 0;

  // Resolve target-mint-isolated Jupiter quote & Token-2022 transfer fee consistently with checklist
  const targetMint = (resolvedPool?.baseMint ?? evidence?.risk?.mint ?? "").trim();
  const matchedRisk =
    (targetMint ? evidence?.risksByMint?.[targetMint] : undefined) ??
    (evidence?.risk && (!targetMint || evidence.risk.mint.trim() === targetMint)
      ? evidence.risk
      : null);
  const transferFeeBps =
    matchedRisk?.onChain.transferFeeBps ??
    matchedRisk?.onChain.extensions.transferFeeConfig?.transferFeeBasisPoints ??
    0;
  const transferFeePct = Number((Math.max(0, transferFeeBps) / 100).toFixed(4));

  const targetJupQuote =
    (targetMint ? evidence?.jupiterByMint?.[targetMint]?.quote : undefined) ??
    (evidence?.jupiter?.quote &&
    (!targetMint || evidence.jupiter.quote.outputMint.trim() === targetMint)
      ? evidence.jupiter.quote
      : null);
  const hasLiveJupiterImpact =
    targetJupQuote !== null &&
    targetJupQuote.source === "jupiter-live" &&
    Number.isFinite(
      targetJupQuote.jupiterPriceImpactPct ?? targetJupQuote.priceImpactPct,
    );
  const poolFeePct = (resolvedPool?.feeTierBps ?? 25) / 100;
  const rawSlippagePct = hasLiveJupiterImpact
    ? verdict.effectiveSlippagePct
    : Math.max(verdict.effectiveSlippagePct, poolFeePct);
  const effectiveSlippagePct = Number(clamp(rawSlippagePct, 0, 99.99).toFixed(4));
  const totalFrictionPct = Number(
    clamp(effectiveSlippagePct + transferFeePct, 0, 100).toFixed(4),
  );

  const severity: "danger" | "warning" | "ok" =
    verdict.level === "danger"
      ? "danger"
      : verdict.level === "caution"
        ? "warning"
        : "ok";

  const verdictTitle = formatConciseVerdictTitle(verdict, isVi);

  const topFails = verdict.checks
    .filter((c) => c.status === "fail" || c.status === "warn")
    .slice(0, 2)
    .map((c) => (isVi ? c.detailVi : c.detailEn));

  const formattedSlippagePct =
    effectiveSlippagePct > 0 && effectiveSlippagePct < 0.01
      ? "<0.01%"
      : `${effectiveSlippagePct.toFixed(2)}%`;

  const summaryBits = [
    isVi
      ? `Đạt ${verdict.passedCount}/${verdict.totalCount}`
      : `${verdict.passedCount}/${verdict.totalCount} passed`,
    tvlUsd > 0 ? `TVL ${formatUsdCompact(tvlUsd)}` : null,
    isVi
      ? `Trượt giá ${formattedSlippagePct}`
      : `Slippage ${formattedSlippagePct}`,
    ...topFails,
  ].filter(Boolean);

  const verdictMessage = `${sym}: ${summaryBits.join(" · ")}.`;

  const quickVerdictChartWidget: Extract<GenUiWidgetSpec, { type: "chart" }> = {
    type: "chart",
    title: isVi ? `PnL theo giá ${sym}` : `${sym} PnL Curve`,
    chartType: "area",
    xVar: "shockPct",
    xMinFormula: "-max(stopLossPct + 10, 40)",
    xMaxFormula: "max(takeProfitPct + 10, 40)",
    steps: 25,
    xLabel: isVi ? "Kịch bản giá" : "Price Shock",
    xFormat: "pct_signed",
    yFormat: "usd_signed",
    referenceXFormula: "-stopLossPct",
    referenceXLabel: isVi ? "Cắt lỗ" : "Stop",
    secondaryReferenceXFormula: "takeProfitPct",
    secondaryReferenceXLabel: isVi ? "Chốt lời" : "Target",
    secondaryReferenceColor: "emerald",
    zeroLine: true,
    series: [
      {
        key: "pnlUsd",
        label: isVi ? "PnL ròng (USD)" : "Net PnL (USD)",
        formula: "shockPnlUsd",
        color: verdict.level === "danger" ? "rose" : "sky",
      },
    ],
  };

  const spec: GenUiAppSpec = {
    version: "1.0",
    badge: isVi ? `Đánh giá ${sym}` : `${sym} Check`,
    subtitle: isVi
      ? `Kiểm tra on-chain, trượt giá & cắt lỗ ${sym}`
      : `On-chain check, live slippage & stop-loss for ${sym}`,
    swapTargetSymbol: sym,
    ...(resolvedPool?.address ? { swapTargetPoolAddress: resolvedPool.address } : {}),
    inputs: [
      {
        key: "entryUsd",
        label: isVi ? "Số vốn vào lệnh ($)" : "Position Size ($)",
        kind: "slider",
        min: 100,
        max: maxEntry,
        step: entryStep,
        defaultValue: entryDefault,
        unit: "$",
      },
      {
        key: "stopLossPct",
        label: isVi ? "Mức cắt lỗ (%)" : "Stop Loss (%)",
        kind: "slider",
        min: 2,
        max: 50,
        step: 1,
        defaultValue: slDefault,
        unit: "%",
      },
      {
        key: "takeProfitPct",
        label: isVi ? "Mức chốt lời (%)" : "Take Profit (%)",
        kind: "slider",
        min: 5,
        max: tpMax,
        step: 1,
        defaultValue: tpDefault,
        unit: "%",
      },
    ],
    computed: [
      { key: "shockPct", formula: "0" },
      { key: "simPrice", formula: "spotPrice * max(1 + shockPct / 100, 0.05)" },
      {
        key: "slippageCostUsd",
        formula: `min(entryUsd, entryUsd * (${totalFrictionPct} / 100))`,
      },
      { key: "effectiveEntryUsd", formula: "max(entryUsd - slippageCostUsd, 0)" },
      {
        key: "maxLossUsd",
        formula: "-min(entryUsd, slippageCostUsd + effectiveEntryUsd * (stopLossPct / 100))",
      },
      {
        key: "targetProfitUsd",
        formula: "effectiveEntryUsd * (takeProfitPct / 100) - slippageCostUsd",
      },
      {
        key: "rrRatio",
        formula: "safeDiv(max(targetProfitUsd, 0), max(abs(maxLossUsd), 1))",
      },
      {
        key: "shockPnlUsd",
        formula: "effectiveEntryUsd * (shockPct / 100) - slippageCostUsd",
      },
      { key: "shockPnlVnd", formula: "shockPnlUsd * usdToVnd" },
      { key: "shockRoiPct", formula: "pct(shockPnlUsd, max(entryUsd, 1))" },
    ],
    widgets: [
      {
        type: "alert",
        conditionFormula: "entryUsd > 0",
        severity,
        title: verdictTitle,
        message: verdictMessage,
      },
      {
        type: "kpi-grid",
        title: isVi ? "Chỉ số rủi ro & mục tiêu" : "Risk & Target KPIs",
        items: [
          {
            label: isVi ? "Lỗ tối đa tại SL" : "Max Loss at SL",
            formula: "maxLossUsd",
            format: "usd_signed",
            positiveWhen: "gt0",
          },
          {
            label: isVi ? "Lãi ròng tại TP" : "Net Profit at TP",
            formula: "targetProfitUsd",
            format: "usd_signed",
            positiveWhen: "gt0",
          },
          {
            label: isVi ? "Chi phí trượt giá" : "Slippage Cost",
            formula: "slippageCostUsd",
            format: "usd",
            positiveWhen: "lt0",
          },
          {
            label: isVi ? "Tỷ lệ R:R" : "Risk / Reward",
            formula: "rrRatio",
            format: "number",
            positiveWhen: "gt0",
          },
        ],
      },
      quickVerdictChartWidget,
      {
        type: "scenario-table",
        title: isVi ? `Sốc giá ${sym}` : `${sym} Price Shocks`,
        rowVar: "shockPct",
        rowValues: [-30, -15, -5, 0, 15, 30],
        rowLabel: isVi ? "Kịch bản giá" : "Price Shock",
        rowLabelFormat: "pct_signed",
        columns: [
          {
            label: isVi ? `Giá ${sym}` : `${sym} Price`,
            formula: "simPrice",
            format: "price",
          },
          {
            label: isVi ? "Lời / Lỗ (USD)" : "Net PnL (USD)",
            formula: "shockPnlUsd",
            format: "usd_signed",
            highlightNegative: true,
          },
          isVi
            ? {
                label: "Lời / Lỗ (VND)",
                formula: "shockPnlVnd",
                format: "vnd",
                highlightNegative: true,
              }
            : {
                label: "ROI (%)",
                formula: "shockRoiPct",
                format: "pct_signed",
                highlightNegative: true,
              },
        ],
      },
    ],
    ...(sym.toUpperCase() !== "USDC"
      ? {
          executionSteps: [
            {
              id: "step_swap_entry",
              protocol: "jupiter" as const,
              action: "swap" as const,
              title: isVi ? `Đổi USDC → ${sym}` : `Swap USDC → ${sym}`,
              subtitle: isVi
                ? `Mua ${sym} qua Jupiter theo vốn đã chọn`
                : `Buy ${sym} via Jupiter at selected position size`,
              inputSymbol: "USDC",
              outputSymbol: sym,
              amountFormula: "entryUsd",
              fundingSource: "wallet" as const,
              conditionFormula: "entryUsd >= 1",
              ...(targetMint ? { outputMint: targetMint } : {}),
              ...(resolvedPool?.address ? { poolAddress: resolvedPool.address } : {}),
            },
            ...(includeConditionalTpSl
              ? [
                  {
                    id: "step_take_profit",
                    protocol: "jupiter" as const,
                    action: "swap" as const,
                    dependsOnStepId: "step_swap_entry",
                    dependsOnStepIds: ["step_swap_entry"],
                    branchGroup: "conditional-tp",
                    title: isVi ? `Chốt lời ${sym} → USDC` : `Take Profit ${sym} → USDC`,
                    subtitle: isVi
                      ? `Chốt lời ${sym} về USDC qua Jupiter khi đạt mục tiêu`
                      : `Take profit on ${sym} into USDC via Jupiter at target`,
                    inputSymbol: sym,
                    outputSymbol: "USDC",
                    amountFormula: "effectiveEntryUsd * (1 + takeProfitPct / 100)",
                    tokenAmountFormula: "safeDiv(effectiveEntryUsd, max(spotPrice, 0.000001))",
                    tokenAmountUnit: sym,
                    fundingSource: "prior-step" as const,
                    conditionFormula: "entryUsd >= 1 && takeProfitPct > 0",
                    ...(targetMint ? { inputMint: targetMint } : {}),
                    ...(resolvedPool?.quoteMint ? { outputMint: resolvedPool.quoteMint } : {}),
                    ...(resolvedPool?.address ? { poolAddress: resolvedPool.address } : {}),
                  },
                  {
                    id: "step_stop_loss",
                    protocol: "jupiter" as const,
                    action: "swap" as const,
                    dependsOnStepId: "step_swap_entry",
                    dependsOnStepIds: ["step_swap_entry"],
                    branchGroup: "conditional-sl",
                    title: isVi ? `Cắt lỗ ${sym} → USDC` : `Stop Loss ${sym} → USDC`,
                    subtitle: isVi
                      ? `Cắt lỗ ${sym} về USDC qua Jupiter khi chạm ngưỡng`
                      : `Stop loss on ${sym} into USDC via Jupiter at stop`,
                    inputSymbol: sym,
                    outputSymbol: "USDC",
                    amountFormula: "max(effectiveEntryUsd * (1 - stopLossPct / 100), 1)",
                    tokenAmountFormula: "safeDiv(effectiveEntryUsd, max(spotPrice, 0.000001))",
                    tokenAmountUnit: sym,
                    fundingSource: "prior-step" as const,
                    conditionFormula: "entryUsd >= 1 && stopLossPct > 0",
                    ...(targetMint ? { inputMint: targetMint } : {}),
                    ...(resolvedPool?.quoteMint ? { outputMint: resolvedPool.quoteMint } : {}),
                    ...(resolvedPool?.address ? { poolAddress: resolvedPool.address } : {}),
                  },
                ]
              : []),
          ],
          ...(includeConditionalTpSl
            ? {
                executionEdges: [
                  {
                    id: "edge_cond_tp",
                    from: "step_swap_entry",
                    to: "step_take_profit",
                    kind: "conditional" as const,
                    conditionLabel: isVi
                      ? `Nếu ${sym} +{{takeProfitPct}}%`
                      : `If ${sym} +{{takeProfitPct}}%`,
                    amountFormula: "effectiveEntryUsd * (1 + takeProfitPct / 100)",
                  },
                  {
                    id: "edge_cond_sl",
                    from: "step_swap_entry",
                    to: "step_stop_loss",
                    kind: "conditional" as const,
                    conditionLabel: isVi
                      ? `Nếu ${sym} -{{stopLossPct}}%`
                      : `If ${sym} -{{stopLossPct}}%`,
                    amountFormula: "max(effectiveEntryUsd * (1 - stopLossPct / 100), 1)",
                  },
                ],
              }
            : {}),
        }
      : {}),
  };

  return verifyAndAttachMathAudit(spec, resolvedPool, false, {
    expectedSlippagePct: hasLiveJupiterImpact ? effectiveSlippagePct : null,
  });
}
