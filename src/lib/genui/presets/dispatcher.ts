import {
  buildDcaLadderFallbackSpec,
  buildGenUiMarketContext,
  evaluateGenUiApp,
  parseAndNormalizeGenUiAppSpec,
  type GenUiAppSpec,
  type GenUiMathAudit,
} from "@/lib/genui-engine";
import {
  verifyAndAttachMathAudit,
  verifyGenUiSpecMath,
} from "@/lib/harness/math-verifier";
import { verifySpecSemanticFidelity } from "@/lib/harness/semantic-fidelity";
import type { SolanaPool } from "@/lib/types";
import { buildComposableDeFiChainSpec } from "../composable-chain";
import {
  clamp,
  extractParamOverrides,
  isCrossAssetSpotVsLpPrompt,
  isGenUiModificationPrompt,
  isHistoricalBacktestPrompt,
  isMultiBranchAllocationPrompt,
  isMultiPoolStrategyPrompt,
  isMultiProtocolChainPrompt,
  isQuickVerdictPrompt,
  isUnleveragedLpVsHodlPrompt,
  isWalletSurgeryPrompt,
  type PromptIntentContext,
} from "../intent";
import type {
  BespokeGenUiFallbackMatch,
  DeclarativeNodeSpec,
  GatheredEvidence,
  LlmActionPlan,
} from "../types";
import { buildClmmLpVsHodlSpec } from "./clmm-lp";
import { buildCrossAssetSpotVsLpSpec } from "./cross-asset";
import { buildMultiPoolLossBudgetSpec } from "./loss-budget";
import { buildUnleveragedMultiBranchFallbackSpec } from "./multi-branch";
import {
  buildQuickVerdictGenUiSpec,
  buildVerdictChecklistFromEvidence,
  extractQuickVerdictSlTp,
  formatConciseVerdictTitle,
} from "./quick-verdict";
import {
  attachHistoricalBacktestIfAvailable,
  buildCalibratedLeverageFallbackSpec,
  resolveFallbackIntentCtx,
} from "./shared";
import {
  buildWalletPortfolioStressSpec,
  buildWalletSurgerySpec,
} from "./wallet-surgery";

export function detectBespokeGenUiFallback(
  prompt: string,
  pool: SolanaPool | null,
  evidence?: GatheredEvidence,
  intentCtx?: PromptIntentContext,
): BespokeGenUiFallbackMatch | null {
  const lower = prompt.toLowerCase();
  const sym = pool?.baseSymbol ?? "SOL";
  const resolvedIntent = resolveFallbackIntentCtx(prompt, pool, evidence, intentCtx);
  const isVi = resolvedIntent.locale === "vi";
  const overrides = resolvedIntent.overrides;

  // -2. Multi-Pool Loss-Budget 3-Option Comparison Desk (when multiPoolScan evidence is available)
  if (isMultiPoolStrategyPrompt(prompt) && evidence?.multiPoolScan) {
    const customCrashShockPct =
      resolvedIntent.params.pointShockPct !== null && resolvedIntent.params.pointShockPct < 0
        ? resolvedIntent.params.pointShockPct
        : overrides.shockPct !== undefined && overrides.shockPct < 0
          ? overrides.shockPct
          : undefined;
    return {
      spec: buildMultiPoolLossBudgetSpec({
        scan: evidence.multiPoolScan,
        capitalUsd: resolvedIntent.params.capital.resolvedUsd ?? overrides.capitalUsd,
        maxLossUsd: resolvedIntent.params.capital.maxLossUsd ?? overrides.maxLossUsd,
        horizonDays: resolvedIntent.params.horizonDays ?? overrides.horizonDays,
        ...(customCrashShockPct !== undefined ? { crashShockPct: customCrashShockPct } : {}),
        isVi,
      }),
      title: isVi
        ? "Bàn So Sánh 3 Chiến Lược (Crypto + RWA)"
        : "3-Strategy Loss-Budget Comparison Desk",
      edgeLabel: isVi ? "3 Phương án" : "3 Options",
    };
  }

  // -1. Real Wallet Surgery & Before -> After Rebalance (when walletSurgery evidence is available)
  if (isWalletSurgeryPrompt(prompt) && evidence?.walletSurgery) {
    return {
      spec: buildWalletSurgerySpec({
        report: evidence.walletSurgery,
        pool,
        isVi,
      }),
      title: isVi
        ? `Tái cân bằng ${evidence.walletSurgery.label}`
        : `Rebalance · ${evidence.walletSurgery.label}`,
      edgeLabel: isVi ? "Tái cân bằng Ví" : "Wallet Rebalance",
    };
  }

  // 0. Connected / Watch Solana Wallet Portfolio Stress-Test & Yield Allocation
  if (
    /danh mục ví|ví solana|wallet.*portfolio|wallet.*holdings|connected wallet|stress[\s-]?test.*ví|mô phỏng.*ví/i.test(
      lower
    )
  ) {
    const totalMatch = prompt.match(/tổng giá trị\s*\$?\s*([\d,]+(?:\.\d+)?)/i);
    const parsedTotal = totalMatch
      ? Number(totalMatch[1].replace(/,/g, ""))
      : overrides.capitalUsd;
    const initialUsd =
      parsedTotal && Number.isFinite(parsedTotal) && parsedTotal >= 100
        ? parsedTotal
        : 25_000;
    return {
      spec: verifyAndAttachMathAudit(
        buildWalletPortfolioStressSpec(pool, initialUsd, isVi),
        pool,
      ),
      title: isVi ? "Stress-Test Danh mục Ví Solana" : "Solana Wallet Stress & Yield",
      edgeLabel: isVi ? "Danh mục Ví" : "Wallet Stress",
    };
  }

  // Tier 1: General Composable Multi-Protocol Chain (e.g. Jito -> Kamino -> Jupiter -> Orca)
  if (
    resolvedIntent.primaryIntent === "multi-protocol-chain" ||
    isMultiProtocolChainPrompt(prompt, resolvedIntent.params)
  ) {
    return buildComposableDeFiChainSpec({
      intentCtx: resolvedIntent,
      pool,
      prompt,
      isVi,
    });
  }

  // Tier 2.0: Unleveraged Multi-Branch Portfolio Allocation OR Pure Unleveraged Lending Supply
  // (BEFORE leverage/DCA regexes!) Handles LP + Secondary Spot (with optional SL/TP) + Kamino Supply USDC / PAXG / Reserve
  const isUnleveragedSupplyOnly =
    !resolvedIntent.flags.hasLeverageOrBorrow &&
    resolvedIntent.params.protocolSteps.some((s) => s.action === "supply");
  if (
    resolvedIntent.primaryIntent === "multi-branch-allocation" ||
    isMultiBranchAllocationPrompt(prompt, resolvedIntent.params) ||
    isUnleveragedSupplyOnly
  ) {
    return buildUnleveragedMultiBranchFallbackSpec({
      prompt,
      pool,
      intentCtx: resolvedIntent,
      evidence,
      isVi,
    });
  }

  // Tier 2.05: Cross-Asset Spot vs CLMM LP Head-to-Head Comparison (e.g. WIF vs LP SOL/USDC ±8%)
  if (
    resolvedIntent.primaryIntent === "cross-asset-spot-vs-lp" ||
    isCrossAssetSpotVsLpPrompt(prompt, resolvedIntent.params)
  ) {
    return buildCrossAssetSpotVsLpSpec({
      prompt,
      pool,
      intentCtx: resolvedIntent,
      evidence,
      isVi,
    });
  }

  // Tier 2.1: Legitimate Borrowing / Leverage / Liquidation / Living Expenses / Cashflow / VND
  // HARD GUARD: NEVER hijack unleveraged Kamino supply or multi-branch portfolios into 2x Kamino debt!
  const hasExplicitCashflowVndCue =
    /chi\s*tiêu|sinh\s*hoạt|living\s*expense|rút.*tháng|monthly\s*withdraw|cashflow|dòng\s*tiền|\bvnd\b|triệu\s*(?:đồng|vnd)/i.test(
      lower,
    );
  if (resolvedIntent.flags.hasLeverageOrBorrow || hasExplicitCashflowVndCue) {
    const spec = buildCalibratedLeverageFallbackSpec(pool, isVi, resolvedIntent);
    return {
      spec: verifyAndAttachMathAudit(spec, pool),
      title: isVi ? `LP Đòn Bẩy & Vay ${sym}` : `${sym} Borrow + LP Cashflow Lab`,
      edgeLabel: isVi ? "Đòn bẩy & Vay" : "Leverage",
    };
  }

  // Tier 2.2: Multi-tranche DCA dip ladder / Take-Profit ladder (never hijack Quick Verdict)
  if (
    !isQuickVerdictPrompt(prompt, resolvedIntent.params) &&
    /\bdca\b|rải lệnh|chia lệnh|bắt đáy|dip\s*ladder|ladder|tranche|nhiều mức giá|take[\s-]?profit|chốt lời|\btp1\b|moonbag|bình quân giá/i.test(
      lower,
    )
  ) {
    const baseSpec = buildDcaLadderFallbackSpec(pool, isVi);
    const resolvedCapUsd =
      resolvedIntent.params.capital.resolvedUsd ?? overrides.capitalUsd;
    const spec: GenUiAppSpec =
      resolvedCapUsd && Number.isFinite(resolvedCapUsd) && resolvedCapUsd > 0
        ? {
            ...baseSpec,
            inputs: baseSpec.inputs.map((inp) =>
              inp.key === "totalBudgetUsd"
                ? {
                    ...inp,
                    max: Math.max(inp.max, Math.ceil((resolvedCapUsd * 2) / 200) * 200),
                    defaultValue: clamp(
                      Math.round(resolvedCapUsd),
                      inp.min,
                      Math.max(inp.max, Math.ceil((resolvedCapUsd * 2) / 200) * 200),
                    ),
                  }
                : inp,
            ),
          }
        : baseSpec;
    return {
      spec: verifyAndAttachMathAudit(spec, pool),
      title: `${sym} DCA & Exit Ladder`,
      edgeLabel: "DCA Ladder",
    };
  }

  // Tier 2.4: Unleveraged Concentrated CLMM LP vs HODL / Impermanent Loss / 90d Backtest Simulation
  if (
    isUnleveragedLpVsHodlPrompt(prompt, resolvedIntent.params) ||
    isHistoricalBacktestPrompt(prompt, resolvedIntent.params)
  ) {
    const rangePct =
      overrides.rangeMaxPct ??
      (overrides.rangeMinPct !== undefined ? Math.abs(overrides.rangeMinPct) : undefined) ??
      15;
    const spec = buildClmmLpVsHodlSpec({
      pool,
      lpProtocol: resolvedIntent.params.lp?.protocol,
      capitalUsd: resolvedIntent.params.capital.resolvedUsd ?? overrides.capitalUsd,
      rangePct,
      rangeMinPct: overrides.rangeMinPct,
      rangeMaxPct: overrides.rangeMaxPct,
      horizonDays: overrides.horizonDays,
      isVi,
      candles90d: evidence?.ohlcvCandles,
      ohlcvSource: evidence?.ohlcvSource,
    });
    return {
      spec,
      title: isHistoricalBacktestPrompt(prompt, resolvedIntent.params)
        ? isVi
          ? `Backtest 90 ngày · LP ${sym}/${pool?.quoteSymbol ?? "USDC"} vs HODL`
          : `90d Backtest · ${sym}/${pool?.quoteSymbol ?? "USDC"} LP vs HODL`
        : isVi
          ? `LP ${sym}/${pool?.quoteSymbol ?? "USDC"} vs Spot — IL Lab`
          : `${sym}/${pool?.quoteSymbol ?? "USDC"} CLMM LP vs Spot Lab`,
      edgeLabel: isHistoricalBacktestPrompt(prompt, resolvedIntent.params)
        ? isVi
          ? "Backtest 90 ngày"
          : "90d Backtest"
        : "CLMM LP",
    };
  }

  // Tier 2.5: Short Pre-Trade Verdict / Entry-Safety Prompt ("Vào $2k con này an toàn không?", "Is $2k safe?")
  if (isQuickVerdictPrompt(prompt, resolvedIntent.params)) {
    const slTp = extractQuickVerdictSlTp(prompt, overrides);
    const spec = buildQuickVerdictGenUiSpec({
      pool,
      evidence,
      prompt,
      capitalUsd: resolvedIntent.params.capital.resolvedUsd ?? overrides.capitalUsd,
      ...(slTp.stopLossPct !== undefined ? { stopLossPct: slTp.stopLossPct } : {}),
      ...(slTp.takeProfitPct !== undefined ? { takeProfitPct: slTp.takeProfitPct } : {}),
      isVi,
    });
    return {
      spec,
      title: isVi ? `Đánh giá ${sym}` : `${sym} Check`,
      edgeLabel: isVi ? "Đánh giá" : "Check",
    };
  }

  return null;
}

export function resolveNodeGenUiApp(
  spec: DeclarativeNodeSpec,
  prompt: string,
  pool: SolanaPool | null,
  repaired = false,
  evidence?: GatheredEvidence,
  intentCtx?: PromptIntentContext,
): GenUiAppSpec | undefined {
  if (spec.kind !== "genui-app") return undefined;
  const resolvedIntent = resolveFallbackIntentCtx(prompt, pool, evidence, intentCtx);
  const isVi = resolvedIntent.locale === "vi";
  const backtestExplicitlyRequested =
    Boolean(resolvedIntent.flags.hasHistoricalBacktest) ||
    isHistoricalBacktestPrompt(prompt, resolvedIntent.params);
  const normalized = parseAndNormalizeGenUiAppSpec(spec.genUiApp);
  if (normalized) {
    // Honor custom crash depth (e.g. -45%) on multi-pool loss-budget specs when a caller passed default -30%
    if (
      isMultiPoolStrategyPrompt(prompt) &&
      evidence?.multiPoolScan &&
      normalized.widgets.some((w) => w.type === "strategy-cards")
    ) {
      const requestedCrashShock =
        resolvedIntent.params.pointShockPct !== null && resolvedIntent.params.pointShockPct < 0
          ? resolvedIntent.params.pointShockPct
          : resolvedIntent.overrides.shockPct !== undefined && resolvedIntent.overrides.shockPct < 0
            ? resolvedIntent.overrides.shockPct
            : null;
      const specShockFormula = (normalized.computed ?? [])
        .find((c) => c.key === "shockPct")
        ?.formula?.trim();
      if (
        requestedCrashShock !== null &&
        Math.round(Math.abs(requestedCrashShock)) !== 30 &&
        specShockFormula === "-30"
      ) {
        return buildMultiPoolLossBudgetSpec({
          scan: evidence.multiPoolScan,
          capitalUsd:
            resolvedIntent.params.capital.resolvedUsd ?? resolvedIntent.overrides.capitalUsd,
          maxLossUsd:
            resolvedIntent.params.capital.maxLossUsd ?? resolvedIntent.overrides.maxLossUsd,
          horizonDays:
            resolvedIntent.params.horizonDays ?? resolvedIntent.overrides.horizonDays,
          crashShockPct: requestedCrashShock,
          isVi,
        });
      }
    }

    // Hard truth guard: for Quick Verdict prompts, NEVER ship an LLM spec whose alert contradicts
    // the exact 6-check deterministic preTradeVerdict (level, count, or legacy /100 score)!
    if (
      isQuickVerdictPrompt(prompt, resolvedIntent.params) &&
      evidence &&
      (evidence.risk || evidence.jupiter)
    ) {
      const verdictOverrides = intentCtx?.overrides ?? extractParamOverrides(prompt);
      const slTp = extractQuickVerdictSlTp(prompt, verdictOverrides);
      const truthVerdict = buildVerdictChecklistFromEvidence(
        evidence,
        pool,
        verdictOverrides.capitalUsd,
        slTp.stopLossPct ?? 20,
      );
      const expectedSeverity: "danger" | "warning" | "ok" =
        truthVerdict.level === "danger"
          ? "danger"
          : truthVerdict.level === "caution"
            ? "warning"
            : "ok";
      const canonicalHeadline = formatConciseVerdictTitle(truthVerdict, isVi);
      const alertWidgets = normalized.widgets.filter((w) => w.type === "alert");
      const hasLegacyOutOf100 = alertWidgets.some(
        (w) =>
          w.type === "alert" &&
          (/\b\d{1,3}\s*\/\s*100\b/.test(w.title) || /\b\d{1,3}\s*\/\s*100\b/.test(w.message)),
      );
      const hasConflictingAlerts =
        alertWidgets.length !== 1 ||
        !alertWidgets.some((w) => w.type === "alert" && w.severity === expectedSeverity);
      const hasGauge = normalized.widgets.some((w) => w.type === "gauge");
      const realSlip = truthVerdict.effectiveSlippagePct;
      const specFormulaStr = JSON.stringify(normalized.computed ?? []) + JSON.stringify(normalized.widgets);
      const missesSevereSlippage =
        realSlip >= 10 && !specFormulaStr.includes(String(Math.floor(realSlip)));
      const hasLiveJup =
        evidence.jupiter?.quote.source === "jupiter-live" ||
        Boolean(
          pool?.baseMint &&
            evidence.jupiterByMint?.[pool.baseMint]?.quote.source === "jupiter-live",
        );
      const evalVerdictSpec = evaluateGenUiApp(
        normalized,
        undefined,
        buildGenUiMarketContext(pool),
      );
      const entryUsdEval =
        evalVerdictSpec.scope.entryUsd ??
        evalVerdictSpec.scope.capitalUsd ??
        verdictOverrides.capitalUsd ??
        0;
      const specSlipUsd =
        evalVerdictSpec.computed.slippageCostUsd ??
        evalVerdictSpec.computed.slippageUsd ??
        null;
      const impliedSpecSlipPct =
        entryUsdEval > 0 && specSlipUsd !== null && Number.isFinite(specSlipUsd)
          ? (Math.abs(specSlipUsd) / entryUsdEval) * 100
          : null;
      const contradictsLiveJupiterSlippage =
        hasLiveJup &&
        impliedSpecSlipPct !== null &&
        Math.abs(impliedSpecSlipPct - realSlip) > 0.5;

      if (
        hasConflictingAlerts ||
        hasGauge ||
        missesSevereSlippage ||
        hasLegacyOutOf100 ||
        contradictsLiveJupiterSlippage
      ) {
        return buildQuickVerdictGenUiSpec({
          pool,
          evidence,
          prompt,
          capitalUsd: verdictOverrides.capitalUsd,
          ...(slTp.stopLossPct !== undefined ? { stopLossPct: slTp.stopLossPct } : {}),
          ...(slTp.takeProfitPct !== undefined ? { takeProfitPct: slTp.takeProfitPct } : {}),
          isVi,
        });
      }

      // Sync the single alert widget's title verbatim to the exact 6-check checklist count
      // and localize any stray English "price impact" / "Stop:" in VI mode.
      normalized.widgets = normalized.widgets.map((w) => {
        if (w.type === "alert") {
          return {
            ...w,
            metricFormula: undefined,
            severity: expectedSeverity,
            title: canonicalHeadline,
            message: isVi
              ? w.message
                  .replace(/\bprice impact\b/gi, "trượt giá")
                  .replace(/\bStop:\s*/gi, "Cắt lỗ: ")
              : w.message,
          };
        }
        if (w.type === "chart" && (w.referenceXLabel || w.secondaryReferenceXLabel)) {
          const baseRef = w.referenceXLabel
            ? (isVi
                ? w.referenceXLabel.replace(/^Stop:?$/i, "Cắt lỗ")
                : w.referenceXLabel
              ).replace(/:+\s*$/, "")
            : undefined;
          const secondaryRef = w.secondaryReferenceXLabel
            ? (isVi
                ? w.secondaryReferenceXLabel.replace(/^Target:?$/i, "Chốt lời")
                : w.secondaryReferenceXLabel
              ).replace(/:+\s*$/, "")
            : undefined;
          return {
            ...w,
            ...(baseRef !== undefined ? { referenceXLabel: baseRef } : {}),
            ...(secondaryRef !== undefined ? { secondaryReferenceXLabel: secondaryRef } : {}),
          };
        }
        return w;
      });
    }

    if (isUnleveragedLpVsHodlPrompt(prompt, resolvedIntent.params)) {
      const overrides = resolvedIntent.overrides;
      const wantsAsymmetricRange =
        overrides.rangeMinPct !== undefined &&
        overrides.rangeMaxPct !== undefined &&
        Math.abs(Math.abs(overrides.rangeMinPct) - Math.abs(overrides.rangeMaxPct)) >= 1;
      const hasAsymmetricSliders =
        normalized.inputs.some((inp) => /lower|min.*range|down/i.test(inp.key)) &&
        normalized.inputs.some((inp) => /upper|max.*range|up/i.test(inp.key));
      const hasLeverageInputs = normalized.inputs.some((inp) =>
        /leverage|borrow|ltv/i.test(inp.key),
      );
      const hasIlVar = (normalized.computed ?? []).some((c) =>
        /^(?:il|impermanent[_-]?loss)/i.test(c.key),
      );
      const hasHodlVar = (normalized.computed ?? []).some((c) => /hodl/i.test(c.key));
      const lpAudited = verifyAndAttachMathAudit(
        normalized,
        pool,
        repaired || Boolean(normalized.mathAudit?.repaired),
      );
      const lpEval = evaluateGenUiApp(
        lpAudited,
        undefined,
        buildGenUiMarketContext(pool),
      );
      const hasAbsurdApr = Object.entries(lpEval.computed).some(
        ([k, v]) =>
          /(?:eff.*apr|effective.*apr|eff.*apy)/i.test(k) &&
          Number.isFinite(v) &&
          v > 265,
      );

      const lpSemantic = verifySpecSemanticFidelity(resolvedIntent, lpAudited, pool);
      const missingRequestedLpProtocol = lpSemantic.missingProtocols.length > 0;
      const lpAuditedWithSemantic: GenUiAppSpec = lpAudited.mathAudit
        ? {
            ...lpAudited,
            mathAudit: {
              ...lpAudited.mathAudit,
              semanticFidelity: lpSemantic,
            },
          }
        : lpAudited;

      if (
        hasLeverageInputs ||
        !hasIlVar ||
        !hasHodlVar ||
        (wantsAsymmetricRange && !hasAsymmetricSliders) ||
        !lpAudited.mathAudit?.verified ||
        hasAbsurdApr ||
        missingRequestedLpProtocol
      ) {
        const rangePct =
          overrides.rangeMaxPct ??
          (overrides.rangeMinPct !== undefined ? Math.abs(overrides.rangeMinPct) : undefined) ??
          15;
        const rebuiltLp = buildClmmLpVsHodlSpec({
          pool,
          lpProtocol: resolvedIntent.params.lp?.protocol,
          capitalUsd: resolvedIntent.params.capital.resolvedUsd ?? overrides.capitalUsd,
          rangePct,
          rangeMinPct: overrides.rangeMinPct,
          rangeMaxPct: overrides.rangeMaxPct,
          horizonDays: overrides.horizonDays,
          isVi,
          repaired: true,
          candles90d: evidence?.ohlcvCandles,
          ohlcvSource: evidence?.ohlcvSource,
        });
        const rebuiltSemantic = verifySpecSemanticFidelity(resolvedIntent, rebuiltLp, pool);
        return rebuiltLp.mathAudit
          ? {
              ...rebuiltLp,
              mathAudit: {
                ...rebuiltLp.mathAudit,
                semanticFidelity: rebuiltSemantic,
              },
            }
          : rebuiltLp;
      }
      return attachHistoricalBacktestIfAvailable(
        lpAuditedWithSemantic,
        evidence,
        pool,
        isVi,
        { explicitlyRequested: backtestExplicitlyRequested },
      );
    }

    const rawAudited = verifyAndAttachMathAudit(
      normalized,
      pool,
      repaired || Boolean(normalized.mathAudit?.repaired),
    );
    const liveSemantic = verifySpecSemanticFidelity(resolvedIntent, rawAudited, pool);
    const audited: GenUiAppSpec = rawAudited.mathAudit
      ? {
          ...rawAudited,
          mathAudit: {
            ...rawAudited.mathAudit,
            semanticFidelity: liveSemantic,
          },
        }
      : rawAudited;
    // Hard semantic guard: NEVER ship an LLM spec with severe semantic mismatch (unrequested leverage
    // inversion or dropped target asset like WIF/JUP) when a clean deterministic builder exists!
    // Skip for in-place follow-up edits ("Thêm thanh trượt...") whose short prompt doesn't repeat
    // the original node's leverage/assets.
    const isInPlaceModification =
      resolvedIntent.primaryIntent === "genui-modification" ||
      isGenUiModificationPrompt(prompt);
    const hasSevereSemanticMismatch =
      !isInPlaceModification &&
      liveSemantic.status === "mismatch" &&
      (liveSemantic.issues.some((iss) =>
        /unrequested leverage|missing requested target asset|allocation|reserve buffer/i.test(
          iss,
        ),
      ) ||
        !audited.mathAudit?.verified);
    if (!hasSevereSemanticMismatch && audited.mathAudit?.verified) {
      return attachHistoricalBacktestIfAvailable(
        audited,
        evidence,
        pool,
        isVi,
        { explicitlyRequested: backtestExplicitlyRequested },
      );
    }
    // Never discard a syntactically valid, semantically aligned LLM spec for an unrelated fallback
    const evalCheck = evaluateGenUiApp(
      audited,
      undefined,
      buildGenUiMarketContext(pool),
    );
    const hasSevereExecBug = (audited.mathAudit?.issues ?? []).some((iss) =>
      /2-asset CLMM LP violation|capital conservation|identical token/i.test(iss),
    );
    if (
      !hasSevereSemanticMismatch &&
      evalCheck.formulaErrors.length === 0 &&
      (audited.executionSteps?.length ?? 0) > 0 &&
      !hasSevereExecBug
    ) {
      return attachHistoricalBacktestIfAvailable(
        audited,
        evidence,
        pool,
        isVi,
        { explicitlyRequested: backtestExplicitlyRequested },
      );
    }
  }
  const fallback = detectBespokeGenUiFallback(prompt, pool, evidence, resolvedIntent);
  if (fallback) {
    return attachHistoricalBacktestIfAvailable(
      fallback.spec,
      evidence,
      pool,
      isVi,
      { explicitlyRequested: backtestExplicitlyRequested },
    );
  }
  if (
    isUnleveragedLpVsHodlPrompt(prompt, resolvedIntent.params) ||
    isHistoricalBacktestPrompt(prompt, resolvedIntent.params)
  ) {
    const overrides = resolvedIntent.overrides;
    const rangePct =
      overrides.rangeMaxPct ??
      (overrides.rangeMinPct !== undefined ? Math.abs(overrides.rangeMinPct) : undefined) ??
      15;
    const builtLp = buildClmmLpVsHodlSpec({
      pool,
      lpProtocol: resolvedIntent.params.lp?.protocol,
      capitalUsd: resolvedIntent.params.capital.resolvedUsd ?? overrides.capitalUsd,
      rangePct,
      rangeMinPct: overrides.rangeMinPct,
      rangeMaxPct: overrides.rangeMaxPct,
      horizonDays: overrides.horizonDays,
      isVi,
      candles90d: evidence?.ohlcvCandles,
      ohlcvSource: evidence?.ohlcvSource,
    });
    const builtSemantic = verifySpecSemanticFidelity(resolvedIntent, builtLp, pool);
    return builtLp.mathAudit
      ? {
          ...builtLp,
          mathAudit: {
            ...builtLp.mathAudit,
            semanticFidelity: builtSemantic,
          },
        }
      : builtLp;
  }
  // HARD ARCHITECTURAL GUARD: NEVER fall back to 2x leveraged Kamino debt unless the prompt
  // actually has leverage/borrow intent!
  if (resolvedIntent.flags.hasLeverageOrBorrow) {
    return verifyAndAttachMathAudit(
      buildCalibratedLeverageFallbackSpec(pool, isVi, resolvedIntent),
      pool,
      repaired,
    );
  }
  if (
    resolvedIntent.params.allocationLegs.length >= 2 ||
    isMultiBranchAllocationPrompt(prompt, resolvedIntent.params) ||
    (!resolvedIntent.flags.hasLeverageOrBorrow &&
      resolvedIntent.params.protocolSteps.some((s) => s.action === "supply"))
  ) {
    return buildUnleveragedMultiBranchFallbackSpec({
      prompt,
      pool,
      intentCtx: resolvedIntent,
      evidence,
      isVi,
      repaired,
    }).spec;
  }
  if (isCrossAssetSpotVsLpPrompt(prompt, resolvedIntent.params)) {
    return buildCrossAssetSpotVsLpSpec({
      prompt,
      pool,
      intentCtx: resolvedIntent,
      evidence,
      isVi,
      repaired,
    }).spec;
  }
  if (resolvedIntent.flags.hasClmmLp) {
    const overrides = resolvedIntent.overrides;
    const rangePct =
      overrides.rangeMaxPct ??
      (overrides.rangeMinPct !== undefined ? Math.abs(overrides.rangeMinPct) : undefined) ??
      15;
    const builtLp = buildClmmLpVsHodlSpec({
      pool,
      lpProtocol: resolvedIntent.params.lp?.protocol,
      capitalUsd: resolvedIntent.params.capital.resolvedUsd ?? overrides.capitalUsd,
      rangePct,
      rangeMinPct: overrides.rangeMinPct,
      rangeMaxPct: overrides.rangeMaxPct,
      horizonDays: overrides.horizonDays,
      isVi,
      repaired,
    });
    const builtSemantic = verifySpecSemanticFidelity(resolvedIntent, builtLp, pool);
    return builtLp.mathAudit
      ? {
          ...builtLp,
          mathAudit: {
            ...builtLp.mathAudit,
            semanticFidelity: builtSemantic,
          },
        }
      : builtLp;
  }
  return buildQuickVerdictGenUiSpec({
    pool,
    evidence,
    prompt,
    capitalUsd:
      resolvedIntent.params.capital.resolvedUsd ?? resolvedIntent.overrides.capitalUsd,
    ...(resolvedIntent.params.stopLossPct !== null
      ? { stopLossPct: resolvedIntent.params.stopLossPct }
      : {}),
    ...(resolvedIntent.params.takeProfitPct !== null
      ? { takeProfitPct: resolvedIntent.params.takeProfitPct }
      : {}),
    isVi,
  });
}

export function validatePlanGenUiApps(
  plan: LlmActionPlan,
  evidence: GatheredEvidence,
  fallbackPool: SolanaPool | null,
  repaired = false,
): { errors: string[]; hasGenUiNodes: boolean; audits: GenUiMathAudit[] } {
  const errors: string[] = [];
  const audits: GenUiMathAudit[] = [];
  let hasGenUiNodes = false;
  const pool = evidence.primaryPool ?? fallbackPool ?? null;

  for (let i = 0; i < plan.newNodes.length; i += 1) {
    const spec = plan.newNodes[i];
    if (spec.kind !== "genui-app") continue;
    hasGenUiNodes = true;
    const normalized = parseAndNormalizeGenUiAppSpec(spec.genUiApp);
    if (!normalized) {
      errors.push(
        `newNodes[${i}].genUiApp is missing or malformed (must be an object with version:"1.0", badge, subtitle, inputs[], optional computed[], and >=1 valid widget in widgets[])`
      );
      continue;
    }
    const expectedSlippagePct =
      evidence.jupiter?.quote !== undefined
        ? Number.isFinite(evidence.jupiter.quote.jupiterPriceImpactPct)
          ? evidence.jupiter.quote.jupiterPriceImpactPct
          : evidence.jupiter.quote.priceImpactPct
        : null;
    const audit = verifyGenUiSpecMath(normalized, pool, repaired, {
      expectedSlippagePct,
    });
    audits.push(audit);
    for (const issue of audit.issues.slice(0, 10)) {
      errors.push(`newNodes[${i}] (${normalized.badge}): ${issue}`);
    }
  }

  return { errors, hasGenUiNodes, audits };
}
