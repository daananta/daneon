import { buildExecutionFlowFromGenUi } from "@/lib/execution-flow";
import { formatUsdCompact } from "@/lib/format";
import {
  evaluateGenUiApp,
  formatGenUiValue,
  parseAndNormalizeGenUiAppSpec,
  type EvaluatedGenUiApp,
  type GenUiAppSpec,
  type GenUiMathAudit,
  type GenUiValueFormat,
} from "@/lib/genui-engine";
import { verifyAndAttachMathAudit } from "@/lib/harness/math-verifier";
import { verifySpecSemanticFidelity } from "@/lib/harness/semantic-fidelity";
import type { SolanaPool } from "@/lib/types";
import {
  DEFAULT_NODE_PARAMS,
  NODE_KIND_META,
  applyDagreLayout,
  createDefaultCustomCalcConfig,
  createUniqueNodeId,
  evaluateCustomCalc,
  normalizeNodeParams,
  sanitizeNodeId,
} from "@/whiteboard/layout";
import type {
  AgentToolStep,
  CustomCalcConfig,
  WhiteboardEdgeItem,
  WhiteboardGraphState,
  WhiteboardNodeItem,
  WhiteboardNodeKind,
  WhiteboardNodeParams,
} from "@/whiteboard/types";
import {
  classifyPromptIntent,
  customCalcTitleForMode,
  extractTargetTokenSymbol,
  getTailLeafNode,
  hasVietnameseDiacritics,
  inferFollowUpNodeKind,
  isGenUiModificationPrompt,
  isMultiPoolStrategyPrompt,
  isQuickVerdictPrompt,
  isRwaTokenSymbol,
  isVietnamesePrompt,
  resolveIntentWithMarketPrices,
  resolveNodeCompareConfig,
  resolveNodeWhaleConfig,
  type PromptIntentContext,
} from "./intent";
import {
  rehydrateHistoricalBacktestWidgets,
  sanitizeUserFacingReply,
} from "./llm-planner";
import {
  buildCalibratedLeverageFallbackSpec,
  buildClmmLpVsHodlSpec,
  buildDynamicFollowUpPrompts,
  buildEvidenceMarketContext,
  buildQuickVerdictGenUiSpec,
  buildVerdictChecklistFromEvidence,
  detectBespokeGenUiFallback,
  detectCustomCalcFromPrompt,
  mergeCompatibleGenUiValues,
  resolveNodeCustomCalc,
  resolveNodeGenUiApp,
} from "./presets";
import { buildSafePriceMap, poolMetadataCache } from "./tools";
import type {
  AgentGenUiResponse,
  DeclarativeNodeSpec,
  ExtractedOverrides,
  FallbackNotice,
  GatheredEvidence,
  LlmActionPlan,
  PinnedElementContext,
} from "./types";

export function buildReasoningForKind(
  kind: WhiteboardNodeKind,
  evidence: GatheredEvidence,
  params: WhiteboardNodeParams,
  customCalc?: CustomCalcConfig,
  genUiApp?: GenUiAppSpec
): string {
  const pool = evidence.primaryPool;
  const risk = evidence.risk;
  const jup = evidence.jupiter;
  const vol = evidence.volatility;

  switch (kind) {
    case "pool-root": {
      if (pool) {
        const jupStr = jup
          ? ` · Impact ${jup.quote.jupiterPriceImpactPct.toFixed(2)}%`
          : "";
        return `Live CoinGecko: TVL ${formatUsdCompact(pool.reserveUsd)} · Vol ${formatUsdCompact(pool.volume24hUsd)}${jupStr}`;
      }
      return `Live Solana Pool Anchor · Capital ${formatUsdCompact(params.capitalUsd)}`;
    }
    case "safety-xray": {
      if (risk) {
        if (risk.onChain.permanentDelegate) {
          const top10 =
            risk.effectiveTop10Pct !== null
              ? ` · Top-10 ${risk.effectiveTop10Pct.toFixed(0)}%`
              : "";
          return `Token-2022 PermanentDelegate${top10}`;
        }
        if (risk.onChain.transferFeeBps && risk.onChain.transferFeeBps > 0) {
          return `Token-2022 TransferFee ${risk.onChain.transferFeeBps} bps`;
        }
        return `${risk.unified.verdict} · ${risk.coingecko.anomalousTradesCount} anomalies`;
      }
      return "Solana RPC Token-2022 & whale audit";
    }
    case "jupiter-routing": {
      if (jup) {
        const splitStr = jup.recommendedSplits > 1 ? ` · Split ${jup.recommendedSplits}x` : "";
        return `Slippage ${jup.quote.jupiterPriceImpactPct.toFixed(2)}% (pool ${jup.quote.singlePoolImpactPct.toFixed(2)}%)${splitStr}`;
      }
      return `Jupiter multi-hop audit for ${formatUsdCompact(params.capitalUsd)}`;
    }
    case "clmm-monte-carlo": {
      if (vol) {
        return `90d σ ${vol.sigmaAnnualPct}%/yr → [${params.rangeMinPct}%, +${params.rangeMaxPct}%]`;
      }
      return `${params.horizonDays}d CLMM Monte Carlo [${params.rangeMinPct}%, +${params.rangeMaxPct}%]`;
    }
    case "rwa-basket": {
      const top10 =
        risk?.effectiveTop10Pct !== null && risk?.effectiveTop10Pct !== undefined
          ? ` · Top-10 ${risk.effectiveTop10Pct.toFixed(0)}%`
          : "";
      return `RWA diversification (${params.goldWeightPct}% PAXG / ${params.usdcWeightPct}% USDC)${top10}`;
    }
    case "stress-hedge": {
      return `SOL ${params.shockPct}% shockwave · ${params.hedgeShiftPct}% PAXG/USDC shield`;
    }
    case "custom-calc": {
      const cfg = customCalc ?? createDefaultCustomCalcConfig("goal-seek-lp", pool);
      const solved = evaluateCustomCalc(cfg, pool);
      return `Bespoke Solver: ${solved.primaryPill}`;
    }
    case "genui-app": {
      if (!genUiApp) {
        return "Strategy Model";
      }
      const spec = genUiApp;
      const marketCtx = buildEvidenceMarketContext(evidence, pool);
      const evaluated = evaluateGenUiApp(spec, undefined, marketCtx);
      if (evaluated.primaryPill) {
        return `${evaluated.primaryPill.label} ${evaluated.primaryPill.value} · ${spec.inputs.length} controls`;
      }
      return `${spec.badge} · ${spec.inputs.length} inputs · ${spec.widgets.length} widgets`;
    }
    case "whale-catalyst": {
      const sym = pool?.baseSymbol ?? "SOL";
      return `Cross-Tab Radar: ${sym} 48×15m spikes · Top-3 net whale accumulators`;
    }
    case "multi-compare": {
      return "Live Multi-Compare: 3 charts · RSI-14 · Vol/TVL · Top-10 holders";
    }
    case "execution-flow": {
      const sym = pool?.baseSymbol ?? "SOL";
      return `On-Chain Execution Flow: ${sym} multi-step Mainnet simulation`;
    }
    case "new-tab": {
      return "New Tab Launcher";
    }
    case "portfolio": {
      return "Portfolio Dashboard";
    }
  }
}

function evidenceForGenUiResolution(
  evidence: GatheredEvidence,
  intentCtx: PromptIntentContext,
): GatheredEvidence {
  // Prevent auto-appending an unrequested 90d CLMM backtest onto leveraged chains, Kamino supply,
  // DCA/TP ladders, or bespoke portfolio specs unless the user explicitly requested a backtest
  // (or it's a pure unleveraged CLMM LP analysis).
  if (
    !intentCtx.flags.hasHistoricalBacktest &&
    (intentCtx.flags.hasLeverageOrBorrow || !intentCtx.flags.isPureUnleveragedClmmLp)
  ) {
    return {
      ...evidence,
      ohlcvCandles: undefined,
    };
  }
  return evidence;
}

interface KpiLookupEntry {
  label: string;
  varKey: string | null;
  value: number;
  formatted: string;
  format: GenUiValueFormat;
  isUsdFamily: boolean;
  isPctFamily: boolean;
}

const KPI_CONCEPT_GROUPS: Array<{ id: string; re: RegExp }> = [
  {
    id: "liq_price",
    re: /gi[aá]\s*thanh\s*l[yý]|liq(?:uidation)?\s*price|thanh\s*l[yý]/i,
  },
  {
    id: "lp_fees",
    re: /ph[ií]\s*lp|lp\s*fees?|ph[ií]\s*d[uự]\s*ki[eế]n|fee\s*(?:income|revenue|earned)/i,
  },
  {
    id: "borrow_cost",
    re: /chi\s*ph[ií]\s*vay|l[aã]i\s*(?:su[aấ]t\s*)?vay|borrow\s*(?:cost|interest)/i,
  },
  {
    id: "monthly_carry",
    re: /d[oò]ng\s*ti[eề]n|monthly\s*carry|m[oỗ]i\s*th[aá]ng|\/th[aá]ng/i,
  },
  {
    id: "il",
    re: /impermanent\s*loss|\bil\b|t[oổ]n\s*th[aấ]t\s*t[aạ]m\s*th[oờ]i/i,
  },
  {
    id: "max_loss",
    re: /l[oỗ]\s*t[oố]i\s*đ[a]|max\s*loss|c[aắ]t\s*l[oỗ]|stop[\s-]*loss/i,
  },
  {
    id: "final_value",
    re: /t[oổ]ng\s*(?:cu[oố]i\s*k[yỳ]|gi[aá]\s*tr[iị]|nh[aậ]n|v[oố]n)|v[oố]n\s*r[oò]ng|final\s*value|net\s*equity|total\s*value|exit\s*value|cu[oố]i\s*k[yỳ]/i,
  },
  {
    id: "interest_yield",
    re: /l[aã]i(?:\s+\d+\s*(?:ng[aà]y|d|th[aá]ng)|\s*d[uự]\s*ki[eế]n|\s*thu\s*đ[uư][oợ]c|\s*nh[aậ]n|\s*r[oò]ng)?|ti[eề]n\s*l[aã]i|interest|yield|staking\s*yield/i,
  },
  {
    id: "net_pnl",
    re: /\bpnl\b|l[oợ]i\s*nhu[aậ]n|l[aã]i\s*\/\s*l[oỗ]|net\s*profit|projected\s*pnl/i,
  },
  {
    id: "roi",
    re: /\broi\b|t[yỷ]\s*su[aấ]t\s*l[oợ]i\s*nhu[aậ]n|net\s*return/i,
  },
  {
    id: "eff_apr",
    re: /apr\s*hi[eệ]u\s*d[uụ]ng|effective\s*(?:apr|apy)|\bapr\b|\bapy\b/i,
  },
  {
    id: "avg_entry",
    re: /gi[aá]\s*trung\s*b[iì]nh|avg\s*entry|b[iì]nh\s*qu[aâ]n/i,
  },
  {
    id: "breakeven",
    re: /h[oò]a\s*v[oố]n|breakeven/i,
  },
];

const LABEL_STOPWORDS = new Set([
  "the",
  "of",
  "in",
  "at",
  "to",
  "for",
  "and",
  "or",
  "vs",
  "is",
  "của",
  "và",
  "ở",
  "là",
  "trong",
  "sau",
  "với",
  "cho",
  "ước",
  "tính",
  "dự",
  "kiến",
]);

function inferFormatForVarKey(varKey: string): GenUiValueFormat {
  if (/vnd/i.test(varKey)) return "vnd";
  if (
    /(?:price|liqPrice|^pa$|^pb$|breakevenPrice|entryPrice|targetPrice|stopPrice|slPrice|tp\d*Price)$/i.test(
      varKey,
    )
  ) {
    return "price";
  }
  if (
    /(?:pnl|profit|carry|net(?:Return|Gain|Yield)|interest|reward|diff|delta|advantage)/i.test(
      varKey,
    )
  ) {
    return "usd_signed";
  }
  if (
    /(?:usd|capital|equity|debt|borrow|fee|value|balance|budget|cost|loss|collateral|notional)/i.test(
      varKey,
    )
  ) {
    return "usd";
  }
  if (/(?:roi|change|shock|return|ilPct|drawdown|move)/i.test(varKey)) {
    return "pct_signed";
  }
  if (/(?:pct|apr|apy|ltv|rate|ratio|weight|share|prob|slippage)/i.test(varKey)) {
    return "pct";
  }
  if (/(?:days|horizon)/i.test(varKey)) return "days";
  return "number";
}

function isDecimalSlipFactor(absLit: number, absTarget: number): boolean {
  if (absLit <= 0 || absTarget <= 0.01) return false;
  const ratio = absLit / absTarget;
  return (
    Math.abs(ratio - 10) / 10 <= 0.12 ||
    Math.abs(ratio - 100) / 100 <= 0.12 ||
    Math.abs(ratio - 0.1) / 0.1 <= 0.12 ||
    Math.abs(ratio - 0.01) / 0.01 <= 0.12
  );
}

function tokenizeLabelWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\u00C0-\u1EF9]+/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !LABEL_STOPWORDS.has(w));
}

function scoreKpiLabelMatch(localPrefix: string, kpi: KpiLookupEntry): number {
  let score = 0;
  const prefixNorm = localPrefix.toLowerCase();
  const labelNorm = kpi.label.toLowerCase();

  // Direct substring match of KPI label right before the figure
  if (labelNorm.length >= 4 && prefixNorm.includes(labelNorm)) {
    score += 6;
  }

  // Shared semantic concept group
  const kpiConceptText = `${kpi.label} ${kpi.varKey ?? ""}`;
  for (const grp of KPI_CONCEPT_GROUPS) {
    if (grp.re.test(localPrefix) && grp.re.test(kpiConceptText)) {
      // Bonus if the concept appears near the end of localPrefix (immediately preceding the number)
      const tail24 = localPrefix.slice(-28);
      score += grp.re.test(tail24) ? 5 : 3;
    }
  }

  // Word token overlap
  const kpiWords = tokenizeLabelWords(kpi.label);
  if (kpiWords.length > 0) {
    const prefixWords = new Set(tokenizeLabelWords(localPrefix));
    let shared = 0;
    for (const w of kpiWords) {
      if (prefixWords.has(w)) shared += 1;
    }
    if (shared > 0) {
      score += Math.min(4, shared * 1.5);
    }
  }

  return score;
}

/**
 * Reconciles an LLM-generated chat reply against the exact AST-evaluated `GenUiAppSpec`:
 * 1. Interpolates `{{varKey}}` tokens directly from AST-evaluated KPIs/inputs/computed vars.
 * 2. Detects 10x/100x decimal slips (e.g. `+$555` vs `+$55.48`) or labeled KPI contradictions
 *    and surgically patches them in-place with the exact evaluated string.
 * 3. When `resolveNodeGenUiApp` substituted a fallback spec (or multiple irreconcilable
 *    contradictions remain), synthesizes a crisp 1-line trader summary from title + top 2–3 KPIs.
 */
export function reconcileReplyWithEvaluatedApp(
  reply: string,
  finalSpec: GenUiAppSpec,
  evaluated: EvaluatedGenUiApp,
  marketCtx: Record<string, number>,
  wasFallbackSubstituted: boolean,
  isVi: boolean,
  nodeTitle?: string,
): string {
  const buildGroundedSummary = (): string => {
    const title = (
      nodeTitle ||
      finalSpec.badge ||
      (isVi ? "Mô hình chiến lược" : "Strategy Model")
    ).trim();
    const topKpis = evaluated.summaryKpis.slice(0, 3);
    if (topKpis.length === 0) return `${title}.`;
    const kpiStr = topKpis.map((k) => `${k.label}: ${k.formatted}`).join(" · ");
    return `${title} — ${kpiStr}.`;
  };

  if (wasFallbackSubstituted) {
    return buildGroundedSummary();
  }

  // Build KPI catalog matching spec formulas to evaluated formatted KPIs
  const kpiEntries: KpiLookupEntry[] = [];
  const varFormattedMap = new Map<string, string>();
  const varFormattedLowerMap = new Map<string, string>();

  const registerVar = (key: string, formatted: string) => {
    if (!varFormattedMap.has(key)) varFormattedMap.set(key, formatted);
    const lower = key.toLowerCase();
    if (!varFormattedLowerMap.has(lower)) varFormattedLowerMap.set(lower, formatted);
  };

  const specKpiGrids = finalSpec.widgets.filter((w) => w.type === "kpi-grid");
  const evalKpiGrids = evaluated.widgets.filter((w) => w.type === "kpi-grid");
  for (let g = 0; g < Math.min(specKpiGrids.length, evalKpiGrids.length); g += 1) {
    const sg = specKpiGrids[g];
    const eg = evalKpiGrids[g];
    if (sg.type !== "kpi-grid" || eg.type !== "kpi-grid") continue;
    for (let i = 0; i < Math.min(sg.items.length, eg.items.length); i += 1) {
      const si = sg.items[i];
      const ei = eg.items[i];
      const simpleVar = /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(si.formula.trim())
        ? si.formula.trim()
        : null;
      kpiEntries.push({
        label: ei.label,
        varKey: simpleVar,
        value: ei.value,
        formatted: ei.formatted,
        format: ei.format,
        isUsdFamily: ei.format === "usd" || ei.format === "usd_signed" || ei.format === "price",
        isPctFamily: ei.format === "pct" || ei.format === "pct_signed",
      });
      if (simpleVar) {
        registerVar(simpleVar, ei.formatted);
      }
    }
  }

  for (const inp of finalSpec.inputs) {
    const v = evaluated.values[inp.key];
    if (typeof v !== "number" || !Number.isFinite(v)) continue;
    const u = (inp.unit ?? "").trim();
    const uUpper = u.toUpperCase();
    let formatted: string;
    if (uUpper === "$" || uUpper === "USD" || uUpper === "USDC") {
      formatted = formatGenUiValue(v, "usd");
    } else if (u.includes("%")) {
      formatted = formatGenUiValue(v, "pct");
    } else if (uUpper === "D" || uUpper === "DAY" || uUpper === "DAYS" || u.toLowerCase() === "ngày") {
      formatted = formatGenUiValue(v, "days");
    } else if (uUpper === "VND" || u === "₫") {
      formatted = formatGenUiValue(v, "vnd");
    } else {
      formatted = u ? `${formatGenUiValue(v, "number")} ${u}` : formatGenUiValue(v, "number");
    }
    registerVar(inp.key, formatted);
  }

  for (const source of [evaluated.computed, evaluated.scope, marketCtx]) {
    for (const [k, v] of Object.entries(source)) {
      if (typeof v !== "number" || !Number.isFinite(v)) continue;
      if (!varFormattedMap.has(k)) {
        registerVar(k, formatGenUiValue(v, inferFormatForVarKey(k)));
      }
    }
  }

  // Stage 1: Interpolate {{varKey}} tokens and track interpolated ranges
  let unresolvedPlaceholders = 0;
  const interpolatedRanges: Array<{ start: number; end: number }> = [];
  let working = "";
  let lastIdx = 0;
  const placeholderRe = /\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}/g;
  for (const m of reply.matchAll(placeholderRe)) {
    if (m.index === undefined) continue;
    const prefixChunk = reply.slice(lastIdx, m.index);
    const key = m[1];
    const resolved =
      varFormattedMap.get(key) ?? varFormattedLowerMap.get(key.toLowerCase()) ?? null;
    let nextEnd = m.index + m[0].length;
    if (resolved !== null) {
      // Prevent "$$100" when LLM wrote "${{usdVar}}"
      const trimmedPrefix =
        prefixChunk.endsWith("$") && /^[+-]?\$/.test(resolved)
          ? prefixChunk.slice(0, -1)
          : prefixChunk;
      working += trimmedPrefix;
      const start = working.length;
      working += resolved;
      interpolatedRanges.push({ start, end: working.length });
      // Prevent "-20.0%% shock" when LLM wrote "{{shockPct}}% shock"
      if (resolved.endsWith("%") && reply[nextEnd] === "%") {
        while (reply[nextEnd] === "%") nextEnd += 1;
      }
    } else {
      working += prefixChunk;
      unresolvedPlaceholders += 1;
      working += key;
    }
    lastIdx = nextEnd;
  }
  working += reply.slice(lastIdx);

  if (unresolvedPlaceholders > 0) {
    return buildGroundedSummary();
  }

  // Stage 2: Build Known Grounded Numbers Pool from evaluated inputs, marketCtx, KPIs, tables & steps
  const groundedUsd: number[] = [];
  const groundedPct: number[] = [];
  const pushNum = (arr: number[], v: unknown) => {
    if (typeof v === "number" && Number.isFinite(v)) arr.push(v);
  };

  for (const v of Object.values(evaluated.values)) {
    pushNum(groundedUsd, v);
    pushNum(groundedPct, v);
  }
  for (const v of Object.values(evaluated.computed)) {
    pushNum(groundedUsd, v);
    pushNum(groundedPct, v);
  }
  for (const v of Object.values(marketCtx)) {
    pushNum(groundedUsd, v);
    pushNum(groundedPct, v);
  }
  if (Number.isFinite(marketCtx.sigmaAnnual)) {
    pushNum(groundedPct, marketCtx.sigmaAnnual * 100);
  }
  if (Number.isFinite(marketCtx.feeRate)) {
    pushNum(groundedPct, marketCtx.feeRate * 100);
  }
  for (const w of evaluated.widgets) {
    if (w.type === "kpi-grid") {
      for (const it of w.items) {
        if (it.format === "pct" || it.format === "pct_signed") pushNum(groundedPct, it.value);
        else pushNum(groundedUsd, it.value);
      }
    } else if (w.type === "alert") {
      pushNum(groundedUsd, w.metricValue);
      pushNum(groundedPct, w.metricValue);
    } else if (w.type === "gauge") {
      pushNum(groundedUsd, w.value);
      pushNum(groundedPct, w.value);
      pushNum(groundedPct, w.warnAt);
      pushNum(groundedPct, w.dangerAt);
    } else if (w.type === "scenario-table") {
      for (const r of w.rows) {
        pushNum(groundedUsd, r.rowValue);
        pushNum(groundedPct, r.rowValue);
        for (const c of r.cells) {
          if (c.format === "pct" || c.format === "pct_signed") pushNum(groundedPct, c.value);
          else pushNum(groundedUsd, c.value);
        }
      }
    } else if (w.type === "breakdown") {
      for (const it of w.items) {
        pushNum(groundedUsd, it.value);
        pushNum(groundedPct, it.sharePct);
      }
    } else if (w.type === "chart") {
      pushNum(groundedUsd, w.xMin);
      pushNum(groundedUsd, w.xMax);
      pushNum(groundedPct, w.xMin);
      pushNum(groundedPct, w.xMax);
      pushNum(groundedUsd, w.referenceX);
      pushNum(groundedPct, w.referenceX);
      pushNum(groundedUsd, w.secondaryReferenceX);
      pushNum(groundedPct, w.secondaryReferenceX);
    } else if (w.type === "strategy-cards") {
      for (const o of w.options) {
        pushNum(groundedPct, o.lpWeightPct);
        pushNum(groundedPct, o.goldWeightPct);
        pushNum(groundedPct, o.usdcWeightPct);
        pushNum(groundedPct, o.effectiveAprPct);
        pushNum(groundedUsd, o.expectedYieldUsd);
        pushNum(groundedUsd, o.crashLossUsd);
        pushNum(groundedUsd, o.swapAmountUsd);
      }
    } else if (w.type === "historical-backtest") {
      pushNum(groundedUsd, w.netReturnUsd);
      pushNum(groundedUsd, w.alphaVsHodlUsd);
      pushNum(groundedUsd, w.finalStrategyUsd);
      pushNum(groundedUsd, w.finalBenchmarkUsd);
      pushNum(groundedUsd, w.lowerBoundPrice);
      pushNum(groundedUsd, w.upperBoundPrice);
      pushNum(groundedPct, w.netReturnPct);
      pushNum(groundedPct, w.inRangePct);
      pushNum(groundedPct, w.maxDrawdownPct);
      pushNum(groundedPct, w.benchmarkMaxDrawdownPct);
    } else if (w.type === "holdings-audit") {
      for (const it of w.items) {
        pushNum(groundedUsd, it.valueUsd);
        pushNum(groundedPct, it.weightPct);
        pushNum(groundedPct, it.exitSlippagePct);
      }
    }
  }
  for (const st of evaluated.executionSteps) {
    pushNum(groundedUsd, st.amountUsd);
    pushNum(groundedUsd, st.collateralAmountUsd);
    pushNum(groundedPct, st.rangeLowPct);
    pushNum(groundedPct, st.rangeHighPct);
  }

  const isGrounded = (
    val: number,
    hasExplicitSign: boolean,
    pool: number[],
    absFloorTol: number,
  ): boolean => {
    const absV = Math.abs(val);
    return pool.some((g) => {
      const absG = Math.abs(g);
      const tol = Math.max(absFloorTol, absG * 0.03);
      if (Math.abs(absV - absG) > tol) return false;
      if (hasExplicitSign && absG > absFloorTol && Math.sign(val) !== Math.sign(g)) {
        return false;
      }
      return true;
    });
  };

  // Stage 3: Scan remaining literal dollar/percent figures and surgically patch slips/contradictions
  interface LiteralMatch {
    start: number;
    end: number;
    kind: "usd" | "pct";
    signedVal: number;
    absVal: number;
    hasExplicitSign: boolean;
    compactScale: string;
  }

  const literals: LiteralMatch[] = [];
  const usdLiteralRe =
    /(?<![a-zA-Z0-9_])([+-])?\$\s*(\d+(?:,\d{3})*(?:\.\d+)?|\d+(?:\.\d+)?)\s*([kKmMbB])?(?!\p{L})/gu;
  for (const m of working.matchAll(usdLiteralRe)) {
    if (m.index === undefined) continue;
    const signStr = m[1] ?? "";
    const rawNum = Number((m[2] ?? "").replace(/,/g, ""));
    if (!Number.isFinite(rawNum)) continue;
    const suffix = (m[3] ?? "").toLowerCase();
    const mult = suffix === "b" ? 1e9 : suffix === "m" ? 1e6 : suffix === "k" ? 1e3 : 1;
    const absVal = rawNum * mult;
    literals.push({
      start: m.index,
      end: m.index + m[0].length,
      kind: "usd",
      signedVal: signStr === "-" ? -absVal : absVal,
      absVal,
      hasExplicitSign: signStr === "+" || signStr === "-",
      compactScale: suffix,
    });
  }

  const pctLiteralRe = /(?<![a-zA-Z0-9_.$])([+-])?(\d+(?:\.\d+)?)\s*%/gu;
  for (const m of working.matchAll(pctLiteralRe)) {
    if (m.index === undefined) continue;
    const signStr = m[1] ?? "";
    const absVal = Number(m[2] ?? "");
    if (!Number.isFinite(absVal)) continue;
    literals.push({
      start: m.index,
      end: m.index + m[0].length,
      kind: "pct",
      signedVal: signStr === "-" ? -absVal : absVal,
      absVal,
      hasExplicitSign: signStr === "+" || signStr === "-",
      compactScale: "",
    });
  }

  literals.sort((a, b) => a.start - b.start);

  const replacements: Array<{ start: number; end: number; text: string }> = [];
  let irreconcilableCount = 0;

  const isInsideInterpolated = (s: number, e: number): boolean =>
    interpolatedRanges.some((r) => s >= r.start && e <= r.end);

  const computedResultCueRe =
    /(?:l[aã]i|l[oỗ]|pnl|l[oợ]i\s*nhu[aậ]n|thanh\s*l[yý]|t[oổ]ng\s*(?:cu[oố]i\s*k[yỳ]|nh[aậ]n|gi[aá]\s*tr[iị])|v[oố]n\s*r[oò]ng|net\s*profit|liquidation|interest|fees?|ph[ií]|roi|apr\s*hi[eệ]u\s*d[uụ]ng)\s*[:=≈~]?\s*$/i;

  for (const lit of literals) {
    if (isInsideInterpolated(lit.start, lit.end)) continue;
    if (lit.kind === "usd" && (lit.compactScale === "m" || lit.compactScale === "b")) continue;

    const grounded =
      lit.kind === "usd"
        ? isGrounded(lit.signedVal, lit.hasExplicitSign, groundedUsd, 1.5)
        : isGrounded(lit.signedVal, lit.hasExplicitSign, groundedPct, 0.25);
    if (grounded) continue;

    const compatibleKpis = kpiEntries.filter((k) =>
      lit.kind === "usd" ? k.isUsdFamily : k.isPctFamily,
    );
    const localPrefix = working.slice(Math.max(0, lit.start - 50), lit.start);

    // Never overwrite a shocked-scenario outcome (e.g. "SOL -40% → $8,255",
    // "Đã thêm dòng sốc -55%: HF 1.03 · PnL -$2,284", or "Added -55% shock row: Net PnL -$2,284")
    // with a 0%-baseline KPI or treat it as an irreconcilable baseline contradiction!
    const clauseBefore =
      working
        .slice(Math.max(0, lit.start - 100), lit.start)
        .split(/[;!?\n]|\.(?=\s)/)
        .pop() ?? "";
    // Strip CLMM price ranges (e.g. "-12%/+25%", "±15%", "-10% to +20%") so a range header
    // like "LP SOL/USDC -12%/+25%: phí 30 ngày +$5305" is NEVER mistaken for a shock row!
    const clauseWithoutRanges = clauseBefore.replace(
      /(?:±\s*\d+(?:\.\d+)?\s*%|-\d+(?:\.\d+)?\s*%?\s*(?:\/|to|đến|tới|–|-)\s*\+?\d+(?:\.\d+)?\s*%)/gi,
      " ",
    );
    const isShockedScenarioOutcome =
      /(?:[-−–+]\s*(?:[1-9]\d*(?:\.\d+)?|0\.[1-9]\d*)\s*%)\s*(?:→|->|=>|:|còn|lên|về|giảm\s*còn|tăng\s*lên|to|at|gives?|yields?)/i.test(
        clauseWithoutRanges,
      ) ||
      /(?:(?:dòng|hàng|mốc|kịch\s*bản|row|level)\s*(?:sốc(?:\s*giá)?|shock)|(?:sốc(?:\s*giá)?|shock|sập|giảm|tăng|crash|drop|rally))\s*(?:giá\s*)?(?:của\s+\S+\s+)?(?:ở|tại|mức|at|of|=|:)?\s*[-−–+]\s*(?:[1-9]\d*(?:\.\d+)?|0\.[1-9]\d*)\s*%/i.test(
        clauseWithoutRanges,
      ) ||
      /[-−–+]\s*(?:[1-9]\d*(?:\.\d+)?|0\.[1-9]\d*)\s*%\s*(?:shock|stress|crash|drop|rally|sốc|row|dòng|mốc|scenario|kịch\s*bản)/i.test(
        clauseWithoutRanges,
      );
    if (isShockedScenarioOutcome) continue;

    // Method A: 10x / 100x decimal slip detector (e.g. +$555 vs +$55.48)
    const decimalSlipMatches = compatibleKpis.filter((k) => {
      if (!isDecimalSlipFactor(lit.absVal, Math.abs(k.value))) return false;
      if (lit.hasExplicitSign && Math.abs(k.value) > 0.01 && Math.sign(lit.signedVal) !== Math.sign(k.value)) {
        return false;
      }
      return true;
    });

    if (decimalSlipMatches.length === 1) {
      replacements.push({
        start: lit.start,
        end: lit.end,
        text: decimalSlipMatches[0].formatted,
      });
      continue;
    }
    if (decimalSlipMatches.length > 1) {
      const scored = decimalSlipMatches
        .map((k) => ({ k, score: scoreKpiLabelMatch(localPrefix, k) }))
        .sort((a, b) => b.score - a.score);
      if (scored[0].score > 0) {
        replacements.push({
          start: lit.start,
          end: lit.end,
          text: scored[0].k.formatted,
        });
        continue;
      }
    }

    // Method B: Labeled KPI contradiction detector
    const labelScored = compatibleKpis
      .map((k) => ({ k, score: scoreKpiLabelMatch(localPrefix, k) }))
      .filter((item) => item.score >= 3)
      .sort((a, b) => b.score - a.score);

    if (labelScored.length > 0) {
      const best = labelScored[0].k;
      const tol =
        lit.kind === "usd"
          ? Math.max(1.5, Math.abs(best.value) * 0.03)
          : Math.max(0.25, Math.abs(best.value) * 0.03);
      if (Math.abs(lit.absVal - Math.abs(best.value)) > tol) {
        replacements.push({
          start: lit.start,
          end: lit.end,
          text: best.formatted,
        });
        continue;
      }
    }

    // Method C: Track irreconcilable computed claims
    const tailPrefix = working.slice(Math.max(0, lit.start - 32), lit.start);
    if (
      (lit.kind === "usd" && lit.hasExplicitSign) ||
      computedResultCueRe.test(tailPrefix)
    ) {
      irreconcilableCount += 1;
    }
  }

  if (irreconcilableCount >= 2) {
    return buildGroundedSummary();
  }

  let finalWorking = working;
  if (replacements.length > 0) {
    let patched = working;
    for (let i = replacements.length - 1; i >= 0; i -= 1) {
      const rep = replacements[i];
      patched = patched.slice(0, rep.start) + rep.text + patched.slice(rep.end);
    }
    finalWorking = patched;
  }

  finalWorking = finalWorking.replace(/(\d+(?:\.\d+)?)%{2,}/g, "$1%");
  if (!isVi && hasVietnameseDiacritics(finalWorking)) {
    return buildGroundedSummary();
  }
  return finalWorking;
}

function createFreshSpecId(): string {
  return `spec_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function buildCoupledSpotStamp(
  evaluatedSpotPriceUsd: number | undefined,
  pool: SolanaPool | null,
): Partial<Pick<GenUiAppSpec, "evaluatedSpotPriceUsd" | "evaluatedSpotSymbol" | "evaluatedSpotMint">> {
  const hasPrice =
    typeof evaluatedSpotPriceUsd === "number" &&
    Number.isFinite(evaluatedSpotPriceUsd) &&
    evaluatedSpotPriceUsd > 0;
  if (!hasPrice) return {};
  const cleanSym = pool?.baseSymbol?.trim();
  const cleanMint = pool?.baseMint?.trim();
  return {
    evaluatedSpotPriceUsd,
    ...(cleanSym ? { evaluatedSpotSymbol: cleanSym.slice(0, 20) } : {}),
    ...(cleanMint && cleanMint.length >= 32 && cleanMint.length <= 48
      ? { evaluatedSpotMint: cleanMint }
      : {}),
  };
}

function attachSemanticFidelityIfMissing(
  spec: GenUiAppSpec | undefined,
  intentCtx: PromptIntentContext,
  pool: SolanaPool | null,
  repaired = false,
  evaluatedSpotPriceUsd?: number,
  options?: { ensureFreshSpecId?: boolean; preserveSpecId?: string },
): GenUiAppSpec | undefined {
  if (!spec) return undefined;
  const spotStamp = buildCoupledSpotStamp(evaluatedSpotPriceUsd, pool);
  const specIdStamp = options?.preserveSpecId
    ? { specId: options.preserveSpecId }
    : options?.ensureFreshSpecId
      ? { specId: createFreshSpecId() }
      : spec.specId
        ? { specId: spec.specId }
        : {};
  if (spec.mathAudit?.semanticFidelity) {
    return Object.keys(spotStamp).length > 0 || Object.keys(specIdStamp).length > 0
      ? { ...spec, ...spotStamp, ...specIdStamp }
      : spec;
  }
  const withMath = spec.mathAudit
    ? spec
    : verifyAndAttachMathAudit(spec, pool, repaired);
  const semanticFidelity = verifySpecSemanticFidelity(intentCtx, withMath, pool);
  return {
    ...withMath,
    ...spotStamp,
    ...specIdStamp,
    ...(withMath.mathAudit
      ? {
          mathAudit: {
            ...withMath.mathAudit,
            semanticFidelity,
          },
        }
      : {}),
  };
}

const MEME_TOKEN_SYMBOLS = new Set([
  "BONK",
  "WIF",
  "POPCAT",
  "PENGU",
  "FARTCOIN",
  "TRUMP",
  "BOME",
  "MEW",
  "PNUT",
  "AI16Z",
  "GOAT",
  "PIPPIN",
  "ZEREBRO",
  "GRIFFAIN",
  "ALCH",
  "ACT",
  "FIGHT",
]);

function inferPresetForPool(pool: SolanaPool | null): "rwa" | "meme" | "top-solana" {
  if (!pool) return "top-solana";
  if (isRwaTokenSymbol(pool.baseSymbol)) return "rwa";
  if (MEME_TOKEN_SYMBOLS.has(pool.baseSymbol.trim().toUpperCase())) return "meme";
  return "top-solana";
}

function buildNodeItemFromSpec(args: {
  id: string;
  spec: DeclarativeNodeSpec;
  nodeParams: WhiteboardNodeParams;
  resolvedPool: string;
  evidence: GatheredEvidence;
  prompt: string;
  intentCtx: PromptIntentContext;
  branchLabel?: string;
  mathAuditRepaired?: boolean;
  linkedGenUiNode?: WhiteboardNodeItem | null;
  isVi?: boolean;
  plannerSource?: "llm" | "local";
  fallbackTracker?: { substituted: boolean };
}): WhiteboardNodeItem {
  const {
    id,
    spec,
    nodeParams,
    resolvedPool,
    evidence,
    prompt,
    intentCtx,
    branchLabel,
    mathAuditRepaired,
    linkedGenUiNode = null,
    isVi = true,
    plannerSource,
    fallbackTracker,
  } = args;
  const nodePool: SolanaPool | null =
    (resolvedPool
      ? evidence.pools.find((p) => p.address === resolvedPool) ??
        poolMetadataCache.get(resolvedPool) ??
        null
      : null) ?? evidence.primaryPool;
  const nodeEvidence: GatheredEvidence =
    nodePool && nodePool.address !== evidence.primaryPool?.address
      ? { ...evidence, primaryPool: nodePool }
      : evidence;

  const resolvedCalc = resolveNodeCustomCalc(spec, prompt, nodePool);
  const incomingNormalizedGenUi =
    spec.kind === "genui-app" && spec.genUiApp
      ? parseAndNormalizeGenUiAppSpec(spec.genUiApp)
      : null;
  const rawResolvedGenUi = resolveNodeGenUiApp(
    spec,
    prompt,
    nodePool,
    Boolean(mathAuditRepaired),
    evidenceForGenUiResolution(nodeEvidence, intentCtx),
    intentCtx,
  );
  let wasSpecSubstituted = false;
  if (spec.kind === "genui-app" && rawResolvedGenUi) {
    const incomingInputSig = incomingNormalizedGenUi
      ? incomingNormalizedGenUi.inputs.map((i) => i.key).join("|")
      : "";
    const resolvedInputSig = rawResolvedGenUi.inputs.map((i) => i.key).join("|");
    if (
      !incomingNormalizedGenUi ||
      rawResolvedGenUi.badge !== incomingNormalizedGenUi.badge ||
      resolvedInputSig !== incomingInputSig
    ) {
      wasSpecSubstituted = true;
      if (fallbackTracker && plannerSource === "llm") {
        fallbackTracker.substituted = true;
      }
    }
  }
  const evalSpotPriceUsd = buildEvidenceMarketContext(
    nodeEvidence,
    nodePool,
  ).spotPrice;
  const resolvedGenUi = attachSemanticFidelityIfMissing(
    rawResolvedGenUi,
    intentCtx,
    nodePool,
    Boolean(mathAuditRepaired),
    evalSpotPriceUsd,
    { ensureFreshSpecId: true },
  );
  const resolvedGenUiValues = resolvedGenUi
    ? mergeCompatibleGenUiValues(resolvedGenUi, spec.genUiValues)
    : undefined;
  const resolvedCompare = resolveNodeCompareConfig(spec, prompt, isVi);
  const resolvedWhale = resolveNodeWhaleConfig(spec, nodeEvidence, resolvedPool);
  const resolvedExecutionFlow =
    spec.kind === "execution-flow"
      ? buildExecutionFlowFromGenUi({
          genUiNode: linkedGenUiNode,
          pool: nodePool,
          allPools: evidence.pools,
          prompt,
          isVi,
        })
      : undefined;
  const isExpandedByDefault =
    spec.kind === "whale-catalyst" ||
    spec.kind === "multi-compare" ||
    spec.kind === "execution-flow";
  const effectiveBranch = branchLabel ?? spec.branchLabel;
  const fallbackTitle = resolvedExecutionFlow
    ? isVi
      ? resolvedExecutionFlow.titleVi
      : resolvedExecutionFlow.titleEn
    : NODE_KIND_META[spec.kind].defaultTitle;

  const resolvedTitle =
    wasSpecSubstituted && resolvedGenUi?.badge
      ? resolvedGenUi.badge
      : spec.title || fallbackTitle;

  return {
    id,
    kind: spec.kind,
    title: resolvedTitle,
    ...(effectiveBranch ? { branchLabel: effectiveBranch } : {}),
    agentReasoning:
      (!wasSpecSubstituted && spec.agentReasoning?.trim()) ||
      buildReasoningForKind(spec.kind, nodeEvidence, nodeParams, resolvedCalc, resolvedGenUi),
    poolAddress: resolvedPool,
    collapsed: false,
    ...(isExpandedByDefault ? { expanded: true } : {}),
    params: nodeParams,
    ...(resolvedCalc ? { customCalc: resolvedCalc } : {}),
    ...(resolvedGenUi ? { genUiApp: resolvedGenUi, genUiValues: resolvedGenUiValues } : {}),
    ...(resolvedCompare ? { compareConfig: resolvedCompare } : {}),
    ...(resolvedWhale ? { whaleConfig: resolvedWhale } : {}),
    ...(resolvedExecutionFlow ? { executionFlowConfig: resolvedExecutionFlow } : {}),
  };
}

function attachCompanionExecutionFlowIfNeeded(args: {
  nodes: WhiteboardNodeItem[];
  edges: WhiteboardEdgeItem[];
  usedNodeIds: Set<string>;
  usedEdgeIds: Set<string>;
  newlyAddedNodeIds: string[];
  baseParams: WhiteboardNodeParams;
  resolvedPoolAddress: string;
  evidence: GatheredEvidence;
  prompt: string;
  isVi: boolean;
}): void {
  const { nodes, newlyAddedNodeIds } = args;
  const addedSet = new Set(newlyAddedNodeIds);
  // Single Source of Truth: Every GenUiPanel ALREADY embeds [1. Phân tích | 2. Quy trình]
  // synced live to spec.executionSteps — NEVER spawn a duplicate companion "execution-flow" tab!
  const hasAddedGenUi = nodes.some(
    (n) => addedSet.has(n.id) && n.kind === "genui-app",
  );
  if (hasAddedGenUi) return;
}

function extractPrimaryMathAudit(
  nodes: WhiteboardNodeItem[],
  newlyAddedNodeIds: string[],
): GenUiMathAudit | null {
  if (newlyAddedNodeIds.length === 0) return null;
  const idSet = new Set(newlyAddedNodeIds);
  for (let i = nodes.length - 1; i >= 0; i -= 1) {
    const n = nodes[i];
    if (n.kind === "genui-app" && n.genUiApp?.mathAudit && idSet.has(n.id)) {
      return n.genUiApp.mathAudit;
    }
  }
  return null;
}

function condenseReplyIfBloated(
  reply: string,
  isQuickVerdict: boolean,
  isVi = false,
): string {
  const sanitized = sanitizeUserFacingReply(reply, { isVi });
  const stripped = isQuickVerdict
    ? sanitized
        .replace(/\s*\(\s*\d{1,3}\s*\/\s*100\s*\)/g, "")
        .replace(/\s*[·\-–—]\s*\d{1,3}\s*\/\s*100\b/g, "")
    : sanitized;
  const cleaned = stripped.replace(/\s+/g, " ").trim();
  if (!isQuickVerdict || cleaned.length <= 240) return cleaned;
  const sentences = cleaned.split(/(?<=[.!?])\s+/).filter(Boolean);
  if (sentences.length <= 2) return cleaned.slice(0, 240).trim();
  const compact = sentences.slice(0, 2).join(" ");
  return compact.length <= 260 ? compact : compact.slice(0, 240).trim();
}

export function materializeActionPlan(params: {
  plan: LlmActionPlan;
  currentGraph: WhiteboardGraphState;
  activePoolAddress: string;
  evidence: GatheredEvidence;
  prompt: string;
  overrides: ExtractedOverrides;
  intentCtx?: PromptIntentContext;
  pinnedTarget?: PinnedElementContext | null;
  fallbackNotice?: FallbackNotice | null;
  plannerSource: "llm" | "local";
  toolTrace: AgentToolStep[];
  mathAuditRepaired?: boolean;
  isVi?: boolean;
}): AgentGenUiResponse {
  const {
    plan,
    currentGraph,
    activePoolAddress,
    evidence,
    prompt,
    overrides,
    pinnedTarget = null,
    fallbackNotice,
    plannerSource,
    toolTrace,
    mathAuditRepaired = false,
  } = params;

  const isVi =
    params.isVi ??
    (params.intentCtx ? params.intentCtx.locale === "vi" : isVietnamesePrompt(prompt));
  const priceMap = buildSafePriceMap([
    ...(evidence.primaryPool ? [evidence.primaryPool] : []),
    ...evidence.pools,
  ]);
  const pickLocaleSafeFollowUps = (
    graphForSuggestions: WhiteboardGraphState,
    capUsd: number,
  ): string[] => {
    const incoming = plan.followUpPrompts;
    if (
      incoming &&
      incoming.length >= 2 &&
      (isVi || incoming.every((item) => !hasVietnameseDiacritics(item)))
    ) {
      return incoming.slice(0, 3);
    }
    return buildDynamicFollowUpPrompts(graphForSuggestions, resolvedSymbol, capUsd, isVi);
  };
  const resolvedIntent: PromptIntentContext = params.intentCtx
    ? resolveIntentWithMarketPrices(params.intentCtx, priceMap)
    : resolveIntentWithMarketPrices(
        classifyPromptIntent(prompt, currentGraph, { locale: isVi ? "vi" : "en" }),
        priceMap,
      );
  const resolvedPoolAddress =
    evidence.primaryPool?.address ||
    activePoolAddress ||
    currentGraph.nodes.find((n) => n.poolAddress)?.poolAddress ||
    "";
  const resolvedSymbol =
    evidence.primaryPool?.baseSymbol ||
    evidence.risk?.symbol ||
    extractTargetTokenSymbol(prompt) ||
    "SOL";
  const isTargetingDifferentPool = Boolean(
    evidence.primaryPool?.address &&
      evidence.primaryPool.address !== activePoolAddress &&
      evidence.primaryPool.baseSymbol,
  );
  const effectiveFilterQuery =
    plan.filterQuery ??
    (!pinnedTarget && isTargetingDifferentPool ? evidence.primaryPool!.baseSymbol : undefined);
  const effectiveSuggestedPreset =
    plan.suggestedPreset ??
    (!pinnedTarget && isTargetingDifferentPool ? inferPresetForPool(evidence.primaryPool) : undefined);

  const baseParams = normalizeNodeParams({
    ...(currentGraph.nodes[0]?.params ?? DEFAULT_NODE_PARAMS),
    ...(evidence.volatility
      ? {
          rangeMinPct: evidence.volatility.suggestedRangeMinPct,
          rangeMaxPct: evidence.volatility.suggestedRangeMaxPct,
        }
      : {}),
    ...overrides,
    ...(plan.paramUpdates ?? {}),
  });

  // Safety guardrail: preserve upstream nodes on follow-ups for mounted pools
  let effectiveAction = plan.action;
  const rootNodes = currentGraph.nodes.filter((n) => n.kind === "pool-root");
  const isSamePoolFollowUp =
    currentGraph.nodes.length > 0 &&
    (!evidence.primaryPool ||
      rootNodes.length === 0 ||
      rootNodes.some(
        (rn) =>
          !rn.poolAddress ||
          rn.poolAddress === evidence.primaryPool?.address ||
          (poolMetadataCache.get(rn.poolAddress)?.baseSymbol?.toUpperCase() ?? "") ===
            evidence.primaryPool?.baseSymbol.toUpperCase()
      ));

  const lower = prompt.toLowerCase();
  const quickVerdictPrompt = isQuickVerdictPrompt(prompt, resolvedIntent.params);
  const resolvedStopLossPct = overrides.stopLossPct ?? resolvedIntent.params.stopLossPct ?? 20;
  const verdictChecklist =
    evidence.risk || evidence.jupiter || quickVerdictPrompt
      ? buildVerdictChecklistFromEvidence(
          evidence,
          evidence.primaryPool,
          overrides.capitalUsd ?? evidence.jupiter?.quote.amountUsd ?? baseParams.capitalUsd,
          resolvedStopLossPct,
        )
      : null;

  const reconcileFinalReply = (
    rawReply: string,
    graphNodes: WhiteboardNodeItem[],
    addedIds: string[],
    wasFallbackSubstituted: boolean,
  ): string => {
    const addedSet = new Set(addedIds);
    const primaryGenUiNode = [...graphNodes]
      .reverse()
      .find(
        (n) =>
          n.kind === "genui-app" &&
          Boolean(n.genUiApp) &&
          (addedSet.size === 0 || addedSet.has(n.id)),
      );
    let grounded = rawReply;
    if (
      plannerSource === "local" &&
      isMultiPoolStrategyPrompt(prompt) &&
      resolvedIntent.params.pointShockPct !== null &&
      resolvedIntent.params.pointShockPct < 0 &&
      Math.round(Math.abs(resolvedIntent.params.pointShockPct)) !== 30
    ) {
      const crashDepth = Math.round(Math.abs(resolvedIntent.params.pointShockPct));
      grounded = grounded.replace(/-30%/g, `-${crashDepth}%`);
    }
    if (
      primaryGenUiNode?.genUiApp &&
      (plannerSource === "llm" || wasFallbackSubstituted || grounded.includes("{{"))
    ) {
      const nodePool =
        (primaryGenUiNode.poolAddress
          ? evidence.pools.find((p) => p.address === primaryGenUiNode.poolAddress) ??
            poolMetadataCache.get(primaryGenUiNode.poolAddress) ??
            null
          : null) ?? evidence.primaryPool;
      const marketCtx = buildEvidenceMarketContext(evidence, nodePool);
      const evaluated = evaluateGenUiApp(
        primaryGenUiNode.genUiApp,
        primaryGenUiNode.genUiValues,
        marketCtx,
      );
      grounded = reconcileReplyWithEvaluatedApp(
        grounded,
        primaryGenUiNode.genUiApp,
        evaluated,
        marketCtx,
        wasFallbackSubstituted,
        isVi,
        primaryGenUiNode.title,
      );
    }
    return condenseReplyIfBloated(grounded, quickVerdictPrompt, isVi);
  };
  const promptGenUiFallback = detectBespokeGenUiFallback(
    prompt,
    evidence.primaryPool,
    evidence,
    resolvedIntent,
  );
  const promptCustomCalc = detectCustomCalcFromPrompt(prompt, evidence.primaryPool);
  const asksNewAnalyticalAngle =
    Boolean(promptGenUiFallback) ||
    Boolean(promptCustomCalc) ||
    /\blp\b|clmm|rải lp|lọt khung|monte carlo|sập|crash|shock|phòng vệ|hedge|jupiter|trượt giá|rug|safety|x-ray|xray|token-2022|rwa|rổ|vàng|paxg|nối thêm|thêm bảng|thêm node|micro[\s-]?app|thanh trượt|thêm cột|kamino|marginfi|vay|borrow|thanh lý|liquidation|dca|chốt lời|take[\s-]?profit|vnd|cá voi|whale|gom mạnh|đột biến|spike|catalyst|so sánh.*(?:volume|holders|memecoin|coin|token|chart|rsi)|ai[\s-]?meme/i.test(
      lower
    );

  const existingGenUiNodes = currentGraph.nodes.filter((n) => n.kind === "genui-app");
  const asksModifyExistingMicroApp =
    existingGenUiNodes.length > 0 &&
    (Boolean(pinnedTarget) || isGenUiModificationPrompt(prompt));

  if (asksModifyExistingMicroApp && effectiveAction !== "update_genui") {
    const hasIncomingGenUi = plan.newNodes.some((s) => s.kind === "genui-app");
    const isMisroutedStandardCard =
      plan.newNodes.length === 0 ||
      plan.newNodes.every(
        (s) =>
          s.kind === "jupiter-routing" ||
          s.kind === "safety-xray" ||
          s.kind === "clmm-monte-carlo",
      );
    if (hasIncomingGenUi || isMisroutedStandardCard) {
      effectiveAction = "update_genui";
    }
  }

  if (
    effectiveAction === "replace" &&
    isSamePoolFollowUp &&
    !/reset|tạo lại từ đầu|làm mới bảng|new board/i.test(lower)
  ) {
    effectiveAction = "tail_chain";
  }

  let effectiveNewNodes = [...plan.newNodes];
  if (
    effectiveAction === "mutate_params" &&
    currentGraph.nodes.length > 0 &&
    asksNewAnalyticalAngle &&
    !/^(đổi vốn|tăng vốn|giảm vốn|set capital|change capital)/i.test(lower.trim())
  ) {
    effectiveAction = "tail_chain";
    if (effectiveNewNodes.length === 0) {
      if (promptGenUiFallback) {
        effectiveNewNodes = [
          {
            kind: "genui-app",
            title: promptGenUiFallback.title,
            edgeLabel: promptGenUiFallback.edgeLabel,
            agentReasoning: buildReasoningForKind(
              "genui-app",
              evidence,
              baseParams,
              undefined,
              promptGenUiFallback.spec
            ),
            poolAddress: resolvedPoolAddress,
            params: baseParams,
            genUiApp: promptGenUiFallback.spec,
          },
        ];
      } else {
        const inferredKind = promptCustomCalc
          ? "custom-calc"
          : inferFollowUpNodeKind(lower, existingGenUiNodes.length > 0);
        effectiveNewNodes = [
          {
            kind: inferredKind,
            title:
              inferredKind === "custom-calc" && promptCustomCalc
                ? customCalcTitleForMode(promptCustomCalc.mode)
                : NODE_KIND_META[inferredKind].defaultTitle,
            edgeLabel: NODE_KIND_META[inferredKind].shortLabel,
            agentReasoning: buildReasoningForKind(
              inferredKind,
              evidence,
              baseParams,
              promptCustomCalc ?? undefined
            ),
            poolAddress: resolvedPoolAddress,
            params: baseParams,
            ...(promptCustomCalc ? { customCalc: promptCustomCalc } : {}),
          },
        ];
      }
    }
  }

  // Case 0: In-Place Dynamic GenUI Micro-App Evolution (`action === "update_genui"`)
  if (effectiveAction === "update_genui") {
    const preferredTargetId = plan.targetNodeId || pinnedTarget?.nodeId;
    const targetNode =
      (preferredTargetId
        ? currentGraph.nodes.find((n) => n.id === preferredTargetId && n.kind === "genui-app")
        : undefined) ?? existingGenUiNodes[existingGenUiNodes.length - 1];

    if (targetNode) {
      const targetPool: SolanaPool | null =
        (targetNode.poolAddress
          ? evidence.pools.find((p) => p.address === targetNode.poolAddress) ??
            poolMetadataCache.get(targetNode.poolAddress) ??
            null
          : null) ?? evidence.primaryPool;
      const targetEvidence: GatheredEvidence =
        targetPool && targetPool.address !== evidence.primaryPool?.address
          ? { ...evidence, primaryPool: targetPool }
          : evidence;

      const incomingSpec =
        effectiveNewNodes.find((s) => s.kind === "genui-app") ?? effectiveNewNodes[0];
      const rehydratedIncomingRaw = incomingSpec?.genUiApp
        ? rehydrateHistoricalBacktestWidgets(incomingSpec.genUiApp, targetNode.genUiApp)
        : undefined;
      const incomingNormalizedUpdate = rehydratedIncomingRaw
        ? parseAndNormalizeGenUiAppSpec(rehydratedIncomingRaw)
        : null;
      const resolvedIncoming =
        pinnedTarget && incomingNormalizedUpdate
          ? incomingNormalizedUpdate
          : incomingSpec
            ? resolveNodeGenUiApp(
                {
                  ...incomingSpec,
                  kind: "genui-app",
                  ...(rehydratedIncomingRaw !== undefined
                    ? { genUiApp: rehydratedIncomingRaw }
                    : {}),
                },
                prompt,
                targetPool,
                mathAuditRepaired,
                evidenceForGenUiResolution(targetEvidence, resolvedIntent),
                resolvedIntent,
              )
            : null;
      const auditedIncoming = resolvedIncoming
        ? verifyAndAttachMathAudit(
            resolvedIncoming,
            targetPool,
            mathAuditRepaired || Boolean(resolvedIncoming.mathAudit?.repaired),
          )
        : null;
      const lastResortUpdateFallback = resolvedIntent.flags.hasLeverageOrBorrow
        ? buildCalibratedLeverageFallbackSpec(targetPool, isVi, resolvedIntent)
        : resolvedIntent.params.lp || resolvedIntent.params.lpRange
          ? buildClmmLpVsHodlSpec({
              pool: targetPool,
              lpProtocol: resolvedIntent.params.lp?.protocol,
              capitalUsd: resolvedIntent.params.capital.resolvedUsd ?? baseParams.capitalUsd,
              rangeMinPct:
                resolvedIntent.params.lpRangeLowerPct ??
                resolvedIntent.params.lpRange?.lowerPct ??
                overrides.rangeMinPct,
              rangeMaxPct:
                resolvedIntent.params.lpRangeUpperPct ??
                resolvedIntent.params.lpRange?.upperPct ??
                overrides.rangeMaxPct,
              horizonDays: resolvedIntent.params.horizonDays ?? baseParams.horizonDays,
              isVi,
              repaired: mathAuditRepaired,
            })
          : buildQuickVerdictGenUiSpec({
              pool: targetPool,
              evidence: targetEvidence,
              capitalUsd: resolvedIntent.params.capital.resolvedUsd ?? baseParams.capitalUsd,
              stopLossPct: resolvedIntent.params.stopLossPct ?? 20,
              takeProfitPct: resolvedIntent.params.takeProfitPct ?? 25,
              isVi,
            });
      const baseNormalizedSpec =
        (auditedIncoming?.mathAudit?.verified ? auditedIncoming : null) ??
        (targetNode.genUiApp
          ? verifyAndAttachMathAudit(targetNode.genUiApp, targetPool, mathAuditRepaired)
          : null) ??
        promptGenUiFallback?.spec ??
        verifyAndAttachMathAudit(
          lastResortUpdateFallback,
          targetPool,
          mathAuditRepaired,
        );
      const updateWasSpecSubstituted = Boolean(
        incomingSpec &&
          (!incomingNormalizedUpdate ||
            !auditedIncoming?.mathAudit?.verified ||
            baseNormalizedSpec.badge !== incomingNormalizedUpdate.badge ||
            baseNormalizedSpec.inputs.map((i) => i.key).join("|") !==
              incomingNormalizedUpdate.inputs.map((i) => i.key).join("|")),
      );
      const updateWasFallbackSubstituted = Boolean(
        plannerSource === "llm" && updateWasSpecSubstituted,
      );
      const updateMarketCtx = buildEvidenceMarketContext(
        targetEvidence,
        targetPool,
      );
      const updateEvalSpotUsd = updateMarketCtx.spotPrice;
      const evaluatedBase = evaluateGenUiApp(
        baseNormalizedSpec,
        undefined,
        updateMarketCtx,
      );
      const hasZeroFormulaErrors = evaluatedBase.formulaErrors.length === 0;
      const existingSemanticFidelity = targetNode.genUiApp?.mathAudit?.semanticFidelity;
      const shouldPreserveSemantic = Boolean(
        baseNormalizedSpec.mathAudit?.verified &&
          hasZeroFormulaErrors &&
          (existingSemanticFidelity || pinnedTarget),
      );
      const preservedSemanticFidelity = existingSemanticFidelity ?? {
        status: "exact" as const,
        checksPassed: 5,
        checksTotal: 5,
        missingProtocols: [],
        missingParams: [],
        missingDeliverables: [],
        issues: [],
      };
      const spotStamp = buildCoupledSpotStamp(updateEvalSpotUsd, targetPool);
      const preservedSpecId = targetNode.genUiApp?.specId;
      const normalizedSpec =
        shouldPreserveSemantic && baseNormalizedSpec.mathAudit
          ? {
              ...baseNormalizedSpec,
              ...spotStamp,
              ...(preservedSpecId ? { specId: preservedSpecId } : {}),
              mathAudit: {
                ...baseNormalizedSpec.mathAudit,
                semanticFidelity: preservedSemanticFidelity,
              },
            }
          : attachSemanticFidelityIfMissing(
              baseNormalizedSpec,
              resolvedIntent,
              targetPool,
              mathAuditRepaired,
              updateEvalSpotUsd,
              { preserveSpecId: preservedSpecId },
            ) ?? baseNormalizedSpec;

      const updatedParams = normalizeNodeParams({
        ...targetNode.params,
        ...(incomingSpec?.params ?? {}),
        ...(pinnedTarget ? {} : overrides),
        ...(plan.paramUpdates ?? {}),
      });

      const mergedValues = mergeCompatibleGenUiValues(
        normalizedSpec,
        incomingSpec?.genUiValues ?? targetNode.genUiValues,
        targetNode.genUiApp
      );

      const updatedNodes = currentGraph.nodes.map((node) => {
        if (node.id !== targetNode.id) return node;
        return {
          ...node,
          title:
            updateWasSpecSubstituted && normalizedSpec.badge
              ? normalizedSpec.badge
              : incomingSpec?.title?.trim() || node.title,
          agentReasoning:
            (!updateWasSpecSubstituted && incomingSpec?.agentReasoning?.trim()) ||
            buildReasoningForKind("genui-app", targetEvidence, updatedParams, undefined, normalizedSpec),
          params: updatedParams,
          genUiApp: normalizedSpec,
          genUiValues: mergedValues,
        };
      });

      const allHavePositions = updatedNodes.every(
        (n) => n.position && Number.isFinite(n.position.x) && Number.isFinite(n.position.y)
      );
      const nextGraph: WhiteboardGraphState = allHavePositions
        ? { nodes: updatedNodes, edges: [...currentGraph.edges] }
        : applyDagreLayout({ nodes: updatedNodes, edges: [...currentGraph.edges] }, "LR");

      const followUpPrompts = pickLocaleSafeFollowUps(nextGraph, updatedParams.capitalUsd);

      return {
        action: "update_genui",
        reply: reconcileFinalReply(
          plan.reply,
          nextGraph.nodes,
          [targetNode.id],
          updateWasFallbackSubstituted,
        ),
        toolTrace,
        followUpPrompts,
        newlyAddedNodeIds: [targetNode.id],
        nextGraph,
        ...(effectiveSuggestedPreset ? { suggestedPreset: effectiveSuggestedPreset } : {}),
        ...(effectiveFilterQuery ? { filterQuery: effectiveFilterQuery } : {}),
        plannerSource,
        mathAudit: extractPrimaryMathAudit(nextGraph.nodes, [targetNode.id]),
        verdictChecklist,
        ...(fallbackNotice !== undefined ? { fallbackNotice } : {}),
      };
    }

    effectiveAction = currentGraph.nodes.length > 0 ? "tail_chain" : "replace";
  }

  // Case 1: Pure Parameter Mutation
  if (effectiveAction === "mutate_params" && currentGraph.nodes.length > 0) {
    const mutatedNodes = currentGraph.nodes.map((node) => ({
      ...node,
      params: normalizeNodeParams({
        ...node.params,
        ...overrides,
        ...(plan.paramUpdates ?? {}),
      }),
    }));
    const nextGraph = applyDagreLayout(
      { nodes: mutatedNodes, edges: [...currentGraph.edges] },
      "LR"
    );
    const followUpPrompts = pickLocaleSafeFollowUps(nextGraph, baseParams.capitalUsd);

    return {
      action: "mutate_params",
      reply: sanitizeUserFacingReply(plan.reply, { isVi, symbol: resolvedSymbol }),
      toolTrace,
      followUpPrompts,
      newlyAddedNodeIds: [],
      nextGraph,
      ...(plan.suggestedPreset ? { suggestedPreset: plan.suggestedPreset } : {}),
      ...(plan.filterQuery ? { filterQuery: plan.filterQuery } : {}),
      plannerSource,
      mathAudit: null,
      verdictChecklist,
      ...(fallbackNotice !== undefined ? { fallbackNotice } : {}),
    };
  }

  // Case 2: Parallel Branching (What-If Compare)
  if (effectiveAction === "branch") {
    const existingRoot = currentGraph.nodes.find((n) => n.kind === "pool-root");
    const rootId = existingRoot
      ? sanitizeNodeId(existingRoot.id, "node_pool")
      : "node_pool_root";
    const rootNode: WhiteboardNodeItem = existingRoot
      ? {
          ...existingRoot,
          poolAddress: existingRoot.poolAddress || resolvedPoolAddress,
          params: normalizeNodeParams({ ...existingRoot.params, ...overrides }),
        }
      : {
          id: rootId,
          kind: "pool-root",
          title: `${resolvedSymbol} Pool Anchor`,
          agentReasoning: buildReasoningForKind("pool-root", evidence, baseParams),
          poolAddress: resolvedPoolAddress,
          collapsed: false,
          params: baseParams,
        };

    const branchSpecs = effectiveNewNodes.filter((s) => s.kind !== "pool-root");
    const nodes: WhiteboardNodeItem[] = [rootNode];
    const edges: WhiteboardEdgeItem[] = [];
    const usedNodeIds = new Set<string>([rootId]);
    const usedEdgeIds = new Set<string>();
    const newlyAddedNodeIds: string[] = [];

    const grouped = new Map<string, DeclarativeNodeSpec[]>();
    if (branchSpecs.length >= 2) {
      branchSpecs.forEach((spec, idx) => {
        const key = spec.branchLabel?.trim() || (idx % 2 === 0 ? "Branch A" : "Branch B");
        const arr = grouped.get(key) ?? [];
        arr.push({ ...spec, branchLabel: key });
        grouped.set(key, arr);
      });
    } else {
      grouped.set("Branch A · Tight LP", [
        {
          kind: "clmm-monte-carlo",
          title: "Tight CLMM Range",
          branchLabel: "Branch A · Tight LP",
          edgeLabel: "Tight LP",
          agentReasoning: `Tight [-8%, +10%] · Higher fee efficiency`,
          params: { ...baseParams, rangeMinPct: -8, rangeMaxPct: 10 },
        },
        {
          kind: "stress-hedge",
          title: "Tight LP Shield",
          branchLabel: "Branch A · Tight LP",
          edgeLabel: "Shock",
          agentReasoning: `Stress ${baseParams.shockPct}% SOL · 20% Hedge`,
          params: { ...baseParams, rangeMinPct: -8, rangeMaxPct: 10, hedgeShiftPct: 20 },
        },
      ]);
      grouped.set("Branch B · Wide LP", [
        {
          kind: "clmm-monte-carlo",
          title: "Wide CLMM Range",
          branchLabel: "Branch B · Wide LP",
          edgeLabel: "Wide LP",
          agentReasoning: `Wide [-25%, +35%] · Higher in-range survival`,
          params: { ...baseParams, rangeMinPct: -25, rangeMaxPct: 35 },
        },
        {
          kind: "stress-hedge",
          title: "Wide LP Shield",
          branchLabel: "Branch B · Wide LP",
          edgeLabel: "Shock",
          agentReasoning: `Stress ${baseParams.shockPct}% SOL · 35% Hedge`,
          params: { ...baseParams, rangeMinPct: -25, rangeMaxPct: 35, hedgeShiftPct: 35 },
        },
      ]);
    }

    const branchFallbackTracker = { substituted: false };
    for (const [label, specs] of grouped.entries()) {
      let prevId = rootId;
      for (let i = 0; i < specs.length; i += 1) {
        const spec = specs[i];
        const newId = createUniqueNodeId(NODE_KIND_META[spec.kind].idPrefix, usedNodeIds);
        usedNodeIds.add(newId);
        newlyAddedNodeIds.push(newId);

        const nodeParams = normalizeNodeParams({ ...baseParams, ...(spec.params ?? {}) });
        const resolvedPool = spec.poolAddress || rootNode.poolAddress || resolvedPoolAddress;
        nodes.push(
          buildNodeItemFromSpec({
            id: newId,
            spec,
            nodeParams,
            resolvedPool,
            evidence,
            prompt,
            intentCtx: resolvedIntent,
            branchLabel: label,
            mathAuditRepaired,
            isVi,
            plannerSource,
            fallbackTracker: branchFallbackTracker,
          })
        );

        const edgeId = createUniqueNodeId(`edge_${prevId}_${newId}`, usedEdgeIds);
        usedEdgeIds.add(edgeId);
        edges.push({
          id: edgeId,
          source: prevId,
          target: newId,
          label: i === 0 ? spec.edgeLabel || label : spec.edgeLabel || NODE_KIND_META[spec.kind].shortLabel,
        });
        prevId = newId;
      }
    }

    const nextGraph = applyDagreLayout({ nodes, edges }, "LR");
    const followUpPrompts = pickLocaleSafeFollowUps(nextGraph, baseParams.capitalUsd);

    return {
      action: "branch",
      reply: reconcileFinalReply(
        plan.reply,
        nextGraph.nodes,
        newlyAddedNodeIds,
        branchFallbackTracker.substituted,
      ),
      toolTrace,
      followUpPrompts,
      newlyAddedNodeIds,
      nextGraph,
      ...(plan.suggestedPreset ? { suggestedPreset: plan.suggestedPreset } : {}),
      ...(plan.filterQuery ? { filterQuery: plan.filterQuery } : {}),
      plannerSource,
      mathAudit: extractPrimaryMathAudit(nextGraph.nodes, newlyAddedNodeIds),
      verdictChecklist,
      ...(fallbackNotice !== undefined ? { fallbackNotice } : {}),
    };
  }

  // Case 3: True Tail-Chaining
  if (effectiveAction === "tail_chain" && currentGraph.nodes.length > 0) {
    const tailLeaf = getTailLeafNode(currentGraph, resolvedPoolAddress);
    const nodes = [...currentGraph.nodes];
    const edges = [...currentGraph.edges];
    const usedNodeIds = new Set(nodes.map((n) => n.id));
    const usedEdgeIds = new Set(edges.map((e) => e.id));
    const newlyAddedNodeIds: string[] = [];
    const anchorPool =
      evidence.primaryPool?.address || resolvedPoolAddress || tailLeaf?.poolAddress || "";

    let specsToAppend = effectiveNewNodes.filter((s) => s.kind !== "pool-root").slice(0, 2);
    // Deduplicate: when a genui-app is already being added, drop redundant companion execution-flow tabs
    if (specsToAppend.some((s) => s.kind === "genui-app")) {
      specsToAppend = specsToAppend.filter((s) => s.kind !== "execution-flow");
    }
    if (specsToAppend.length === 0) {
      if (
        plannerSource === "llm" &&
        !promptGenUiFallback &&
        !promptCustomCalc &&
        !asksNewAnalyticalAngle &&
        plan.reply.trim().length > 0
      ) {
        const followUpPrompts = pickLocaleSafeFollowUps(currentGraph, baseParams.capitalUsd);
        return {
          action: "mutate_params",
          reply: condenseReplyIfBloated(plan.reply, quickVerdictPrompt, isVi),
          toolTrace,
          followUpPrompts,
          newlyAddedNodeIds: [],
          nextGraph: currentGraph,
          plannerSource,
          mathAudit: null,
          verdictChecklist: null,
          ...(fallbackNotice !== undefined ? { fallbackNotice } : {}),
        };
      }
      if (promptGenUiFallback) {
        specsToAppend = [
          {
            kind: "genui-app",
            title: promptGenUiFallback.title,
            edgeLabel: promptGenUiFallback.edgeLabel,
            agentReasoning: buildReasoningForKind(
              "genui-app",
              evidence,
              baseParams,
              undefined,
              promptGenUiFallback.spec
            ),
            poolAddress: anchorPool,
            params: baseParams,
            genUiApp: promptGenUiFallback.spec,
          },
        ];
      } else {
        const fallbackKind = promptCustomCalc
          ? ("custom-calc" as const)
          : inferFollowUpNodeKind(lower, existingGenUiNodes.length > 0);
        specsToAppend = [
          {
            kind: fallbackKind,
            title:
              fallbackKind === "custom-calc" && promptCustomCalc
                ? customCalcTitleForMode(promptCustomCalc.mode)
                : NODE_KIND_META[fallbackKind].defaultTitle,
            edgeLabel: NODE_KIND_META[fallbackKind].shortLabel,
            agentReasoning: buildReasoningForKind(
              fallbackKind,
              evidence,
              baseParams,
              promptCustomCalc ?? undefined
            ),
            poolAddress: anchorPool,
            params: baseParams,
            ...(promptCustomCalc ? { customCalc: promptCustomCalc } : {}),
          },
        ];
      }
    }

    let anchorId = tailLeaf?.id ?? nodes[nodes.length - 1].id;
    let latestGenUiNode: WhiteboardNodeItem | null =
      [...nodes].reverse().find((n) => n.kind === "genui-app") ?? null;

    const tailFallbackTracker = { substituted: false };
    for (const spec of specsToAppend) {
      const newId = createUniqueNodeId(NODE_KIND_META[spec.kind].idPrefix, usedNodeIds);
      usedNodeIds.add(newId);
      newlyAddedNodeIds.push(newId);

      const nodeParams = normalizeNodeParams({
        ...baseParams,
        ...(spec.params ?? {}),
        ...overrides,
      });
      const resolvedPool = spec.poolAddress || anchorPool;

      const builtNode = buildNodeItemFromSpec({
        id: newId,
        spec,
        nodeParams,
        resolvedPool,
        evidence,
        prompt,
        intentCtx: resolvedIntent,
        mathAuditRepaired,
        linkedGenUiNode: spec.kind === "execution-flow" ? latestGenUiNode : null,
        isVi,
        plannerSource,
        fallbackTracker: tailFallbackTracker,
      });
      if (builtNode.kind === "genui-app") {
        latestGenUiNode = builtNode;
      }
      nodes.push(builtNode);

      const edgeId = createUniqueNodeId(`edge_${anchorId}_${newId}`, usedEdgeIds);
      usedEdgeIds.add(edgeId);
      edges.push({
        id: edgeId,
        source: anchorId,
        target: newId,
        label: spec.edgeLabel || NODE_KIND_META[spec.kind].shortLabel,
      });

      anchorId = newId;
    }

    attachCompanionExecutionFlowIfNeeded({
      nodes,
      edges,
      usedNodeIds,
      usedEdgeIds,
      newlyAddedNodeIds,
      baseParams,
      resolvedPoolAddress: anchorPool,
      evidence,
      prompt,
      isVi,
    });

    const nextGraph = applyDagreLayout({ nodes, edges }, "LR");
    const followUpPrompts = pickLocaleSafeFollowUps(nextGraph, baseParams.capitalUsd);

    return {
      action: "tail_chain",
      reply: reconcileFinalReply(
        plan.reply,
        nextGraph.nodes,
        newlyAddedNodeIds,
        tailFallbackTracker.substituted,
      ),
      toolTrace,
      followUpPrompts,
      newlyAddedNodeIds,
      nextGraph,
      ...(plan.suggestedPreset ? { suggestedPreset: plan.suggestedPreset } : {}),
      ...(plan.filterQuery ? { filterQuery: plan.filterQuery } : {}),
      plannerSource,
      mathAudit: extractPrimaryMathAudit(nextGraph.nodes, newlyAddedNodeIds),
      verdictChecklist,
      ...(fallbackNotice !== undefined ? { fallbackNotice } : {}),
    };
  }

  // Case 4: Fresh Data-First Board Spawn (`action === "replace"` or empty board)
  let specs = effectiveNewNodes.slice(0, 3);
  if (specs.some((s) => s.kind === "genui-app")) {
    specs = specs.filter((s) => s.kind !== "execution-flow");
  }
  if (specs.length === 0) {
    specs = [
      {
        kind: "pool-root",
        title: `${resolvedSymbol} Pool Anchor`,
        agentReasoning: buildReasoningForKind("pool-root", evidence, baseParams),
        poolAddress: resolvedPoolAddress,
        params: baseParams,
      },
      {
        kind: "clmm-monte-carlo",
        title: "CLMM Monte Carlo Lab",
        edgeLabel: "90d Vol LP",
        agentReasoning: buildReasoningForKind("clmm-monte-carlo", evidence, baseParams),
        poolAddress: resolvedPoolAddress,
        params: baseParams,
      },
    ];
  }

  if (specs[0].kind !== "pool-root") {
    specs = [
      {
        kind: "pool-root",
        title: `${resolvedSymbol} Pool Anchor`,
        agentReasoning: buildReasoningForKind("pool-root", evidence, baseParams),
        poolAddress: resolvedPoolAddress,
        params: baseParams,
      },
      ...specs.filter((s) => s.kind !== "pool-root").slice(0, 2),
    ];
  }

  const nodes: WhiteboardNodeItem[] = [];
  const edges: WhiteboardEdgeItem[] = [];
  const usedNodeIds = new Set<string>();
  const usedEdgeIds = new Set<string>();
  const newlyAddedNodeIds: string[] = [];

  let latestReplaceGenUiNode: WhiteboardNodeItem | null = null;
  const replaceFallbackTracker = { substituted: false };

  for (let i = 0; i < specs.length; i += 1) {
    const spec = specs[i];
    const idPrefix = i === 0 ? "node_pool_root" : NODE_KIND_META[spec.kind].idPrefix;
    const newId =
      i === 0 && !usedNodeIds.has("node_pool_root")
        ? "node_pool_root"
        : createUniqueNodeId(idPrefix, usedNodeIds);
    usedNodeIds.add(newId);
    newlyAddedNodeIds.push(newId);

    const nodeParams = normalizeNodeParams({
      ...baseParams,
      ...(spec.params ?? {}),
      ...overrides,
    });
    const resolvedPool = spec.poolAddress || resolvedPoolAddress;

    const builtNode = buildNodeItemFromSpec({
      id: newId,
      spec,
      nodeParams,
      resolvedPool,
      evidence,
      prompt,
      intentCtx: resolvedIntent,
      mathAuditRepaired,
      linkedGenUiNode: spec.kind === "execution-flow" ? latestReplaceGenUiNode : null,
      isVi,
      plannerSource,
      fallbackTracker: replaceFallbackTracker,
    });
    if (builtNode.kind === "genui-app") {
      latestReplaceGenUiNode = builtNode;
    }
    nodes.push(builtNode);

    if (i > 0) {
      const prevId = nodes[i - 1].id;
      const edgeId = createUniqueNodeId(`edge_${prevId}_${newId}`, usedEdgeIds);
      usedEdgeIds.add(edgeId);
      edges.push({
        id: edgeId,
        source: prevId,
        target: newId,
        label: spec.edgeLabel || NODE_KIND_META[spec.kind].shortLabel,
      });
    }
  }

  attachCompanionExecutionFlowIfNeeded({
    nodes,
    edges,
    usedNodeIds,
    usedEdgeIds,
    newlyAddedNodeIds,
    baseParams,
    resolvedPoolAddress,
    evidence,
    prompt,
    isVi,
  });

  const nextGraph = applyDagreLayout({ nodes, edges }, "LR");
  const followUpPrompts =
    plan.followUpPrompts && plan.followUpPrompts.length >= 2
      ? plan.followUpPrompts.slice(0, 3)
      : buildDynamicFollowUpPrompts(nextGraph, resolvedSymbol, baseParams.capitalUsd, isVi);

  return {
    action: "replace",
    reply: reconcileFinalReply(
      plan.reply,
      nextGraph.nodes,
      newlyAddedNodeIds,
      replaceFallbackTracker.substituted,
    ),
    toolTrace,
    followUpPrompts,
    newlyAddedNodeIds,
    nextGraph,
    ...(plan.suggestedPreset ? { suggestedPreset: plan.suggestedPreset } : {}),
    ...(plan.filterQuery ? { filterQuery: plan.filterQuery } : {}),
    plannerSource,
    mathAudit: extractPrimaryMathAudit(nextGraph.nodes, newlyAddedNodeIds),
    verdictChecklist,
    ...(fallbackNotice !== undefined ? { fallbackNotice } : {}),
  };
}
