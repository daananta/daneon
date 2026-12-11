import { isMultiStepExecutionPrompt } from "@/lib/execution-flow";
import {
  buildGenUiMarketContext,
  evaluateGenUiApp,
  parseAndNormalizeGenUiAppSpec,
  type GenUiAppSpec,
  type GenUiMathAudit,
} from "@/lib/genui-engine";
import { verifyAndAttachMathAudit } from "@/lib/harness/math-verifier";
import { verifySpecSemanticFidelity } from "@/lib/harness/semantic-fidelity";
import type { SolanaPool } from "@/lib/types";
import type { WhiteboardGraphState, WhiteboardNodeItem } from "@/whiteboard/types";
import {
  classifyPromptIntent,
  getTailLeafNode,
  hasVietnameseDiacritics,
  isCrossAssetSpotVsLpPrompt,
  isGenUiModificationPrompt,
  isMultiBranchAllocationPrompt,
  isMultiProtocolChainPrompt,
  isPureUnleveragedClmmLp,
  isQuickVerdictPrompt,
  isUnleveragedLpVsHodlPrompt,
  resolveIntentWithMarketPrices,
  type PromptIntentContext,
} from "./intent";
import { buildVerdictChecklistFromEvidence } from "./presets";
import { AGENT_TOOLS, type AgentToolRunner, executeToolCall } from "./tools";
import {
  LlmActionPlanSchema,
  type ChatMessage,
  type ConversationTurn,
  type ExtractedOverrides,
  type LlmActionPlan,
  type LlmPlannerFailureReason,
  type LlmUsageTelemetry,
  type OpenAiToolCall,
  type PinnedElementContext,
  type SemanticFidelityResult,
} from "./types";

export const MAX_LLM_CALLS_PER_TURN = 4;

// Estimated DeepSeek Flash / V3 token pricing (USD per 1M tokens) for client/server telemetry.
const DEEPSEEK_CACHE_HIT_USD_PER_1M = 0.028;
const DEEPSEEK_CACHE_MISS_USD_PER_1M = 0.28;
const DEEPSEEK_OUTPUT_USD_PER_1M = 0.42;

export interface LlmReActPlannerResult {
  plan: LlmActionPlan | null;
  llmCallsUsed: number;
  repaired: boolean;
  mathAudit: GenUiMathAudit | null;
  semanticFidelity?: SemanticFidelityResult | null;
  usage?: LlmUsageTelemetry | null;
  failureReason?: LlmPlannerFailureReason;
  failureDetails?: string[];
}

export interface DeepSeekCompletionResult {
  content: string | null;
  toolCalls: OpenAiToolCall[];
  finishReason?: string | null;
  usage?: LlmUsageTelemetry | null;
  errorKind?: "timeout" | "api_error";
  errorMessage?: string;
}

interface RawDeepSeekUsage {
  prompt_tokens?: unknown;
  completion_tokens?: unknown;
  total_tokens?: unknown;
  prompt_cache_hit_tokens?: unknown;
  prompt_cache_miss_tokens?: unknown;
  prompt_tokens_details?: {
    cached_tokens?: unknown;
  } | null;
}

function toNonNegInt(val: unknown): number {
  if (typeof val !== "number" || !Number.isFinite(val) || val < 0) return 0;
  return Math.round(val);
}

export function estimateDeepSeekCostUsd(
  cacheHitTokens: number,
  cacheMissTokens: number,
  completionTokens: number,
): number {
  return Number(
    (
      (Math.max(0, cacheHitTokens) / 1_000_000) * DEEPSEEK_CACHE_HIT_USD_PER_1M +
      (Math.max(0, cacheMissTokens) / 1_000_000) * DEEPSEEK_CACHE_MISS_USD_PER_1M +
      (Math.max(0, completionTokens) / 1_000_000) * DEEPSEEK_OUTPUT_USD_PER_1M
    ).toFixed(6),
  );
}

export function parseDeepSeekUsage(
  rawUsage: RawDeepSeekUsage | null | undefined,
  model: string,
): LlmUsageTelemetry | null {
  if (!rawUsage || typeof rawUsage !== "object") return null;
  const promptTokens = toNonNegInt(rawUsage.prompt_tokens);
  const completionTokens = toNonNegInt(rawUsage.completion_tokens);
  const reportedTotal = toNonNegInt(rawUsage.total_tokens);
  const totalTokens = reportedTotal > 0 ? reportedTotal : promptTokens + completionTokens;
  if (promptTokens === 0 && completionTokens === 0 && totalTokens === 0) {
    return null;
  }
  const rawCacheHit =
    rawUsage.prompt_cache_hit_tokens !== undefined
      ? rawUsage.prompt_cache_hit_tokens
      : rawUsage.prompt_tokens_details?.cached_tokens;
  const cacheHitTokens = Math.min(promptTokens, toNonNegInt(rawCacheHit));
  const cacheMissTokens =
    rawUsage.prompt_cache_miss_tokens !== undefined
      ? toNonNegInt(rawUsage.prompt_cache_miss_tokens)
      : Math.max(0, promptTokens - cacheHitTokens);
  const cacheHitRatePct =
    promptTokens > 0
      ? Number(((cacheHitTokens / promptTokens) * 100).toFixed(1))
      : 0;
  return {
    promptTokens,
    completionTokens,
    totalTokens,
    cacheHitTokens,
    cacheMissTokens,
    cacheHitRatePct,
    estimatedCostUsd: estimateDeepSeekCostUsd(
      cacheHitTokens,
      cacheMissTokens,
      completionTokens,
    ),
    model,
  };
}

function mergeLlmUsage(
  acc: LlmUsageTelemetry | null,
  next: LlmUsageTelemetry | null | undefined,
): LlmUsageTelemetry | null {
  if (!next) return acc;
  if (!acc) return { ...next };
  const promptTokens = acc.promptTokens + next.promptTokens;
  const completionTokens = acc.completionTokens + next.completionTokens;
  const totalTokens = acc.totalTokens + next.totalTokens;
  const cacheHitTokens = acc.cacheHitTokens + next.cacheHitTokens;
  const cacheMissTokens = acc.cacheMissTokens + next.cacheMissTokens;
  const cacheHitRatePct =
    promptTokens > 0
      ? Number(((cacheHitTokens / promptTokens) * 100).toFixed(1))
      : 0;
  return {
    promptTokens,
    completionTokens,
    totalTokens,
    cacheHitTokens,
    cacheMissTokens,
    cacheHitRatePct,
    estimatedCostUsd: estimateDeepSeekCostUsd(
      cacheHitTokens,
      cacheMissTokens,
      completionTokens,
    ),
    model: next.model || acc.model,
  };
}

export function extractJsonObject(raw: string): unknown | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const fenced = trimmed.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  try {
    return JSON.parse(fenced);
  } catch {
    const firstBrace = fenced.indexOf("{");
    const lastBrace = fenced.lastIndexOf("}");
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      try {
        return JSON.parse(fenced.slice(firstBrace, lastBrace + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

export async function callDeepSeekCompletion(params: {
  baseUrl: string;
  apiKey: string;
  model: string;
  isThinkingDisabled: boolean;
  messages: ChatMessage[];
  includeTools: boolean;
  toolChoice?: "auto" | "none";
  forceJsonFormat?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
}): Promise<DeepSeekCompletionResult> {
  const {
    baseUrl,
    apiKey,
    model,
    isThinkingDisabled,
    messages,
    includeTools,
    toolChoice,
    forceJsonFormat,
    timeoutMs = 22_000,
    signal: parentSignal,
  } = params;

  if (parentSignal?.aborted) {
    return {
      content: null,
      toolCalls: [],
      finishReason: null,
      usage: null,
      errorKind: "timeout",
      errorMessage: "Request aborted",
    };
  }

  const controller = new AbortController();
  const onParentAbort = () => {
    controller.abort(parentSignal?.reason ?? new Error("Request aborted"));
  };
  if (parentSignal) {
    parentSignal.addEventListener("abort", onParentAbort, { once: true });
  }
  const timer = setTimeout(() => controller.abort(new Error("LLM request timeout")), timeoutMs);

  const sleepWithAbort = (ms: number): Promise<void> =>
    new Promise((resolve, reject) => {
      if (controller.signal.aborted) {
        reject(new Error("AbortError"));
        return;
      }
      const onAbort = () => {
        clearTimeout(delayTimer);
        reject(new Error("AbortError"));
      };
      const delayTimer = setTimeout(() => {
        controller.signal.removeEventListener("abort", onAbort);
        resolve();
      }, ms);
      controller.signal.addEventListener("abort", onAbort, { once: true });
    });

  try {
    const payload: Record<string, unknown> = {
      model,
      temperature: 0.15,
      max_tokens: 6144,
      messages,
      ...(includeTools
        ? { tools: AGENT_TOOLS, tool_choice: toolChoice ?? "auto" }
        : {}),
      ...(forceJsonFormat ? { response_format: { type: "json_object" } } : {}),
      ...(isThinkingDisabled ? { thinking: { type: "disabled" } } : {}),
    };

    let res: Response | null = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      res = await fetch(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      if (res.status === 429 && attempt === 0) {
        const retryAfterRaw = res.headers?.get?.("retry-after");
        const retryAfterSec = retryAfterRaw ? Number(retryAfterRaw) : NaN;
        const backoffMs = Number.isFinite(retryAfterSec)
          ? Math.max(300, Math.min(1_500, Math.round(retryAfterSec * 1_000)))
          : 750;
        await sleepWithAbort(backoffMs);
        continue;
      }
      break;
    }

    if (!res || !res.ok) {
      return {
        content: null,
        toolCalls: [],
        finishReason: null,
        usage: null,
        errorKind: "api_error",
        errorMessage: `LLM HTTP ${res?.status ?? "unknown"}`,
      };
    }
    const json = (await res.json()) as {
      choices?: Array<{
        finish_reason?: string | null;
        message?: {
          content?: string | null;
          tool_calls?: OpenAiToolCall[];
        };
      }>;
      usage?: RawDeepSeekUsage | null;
    };

    const usage = parseDeepSeekUsage(json?.usage, model);
    const choice = json?.choices?.[0];
    const msg = choice?.message;
    if (!msg) {
      return {
        content: null,
        toolCalls: [],
        finishReason: choice?.finish_reason ?? null,
        usage,
        errorKind: "api_error",
        errorMessage: "Empty LLM completion choice",
      };
    }

    return {
      content: typeof msg.content === "string" ? msg.content : null,
      toolCalls: Array.isArray(msg.tool_calls) ? msg.tool_calls : [],
      finishReason: typeof choice?.finish_reason === "string" ? choice.finish_reason : null,
      usage,
    };
  } catch (err) {
    const isAbort =
      err instanceof Error &&
      (err.name === "AbortError" || /abort/i.test(err.message));
    return {
      content: null,
      toolCalls: [],
      finishReason: null,
      usage: null,
      errorKind: isAbort ? "timeout" : "api_error",
      errorMessage: err instanceof Error ? err.message : "LLM fetch failed",
    };
  } finally {
    clearTimeout(timer);
    parentSignal?.removeEventListener("abort", onParentAbort);
  }
}

function compactGenUiSpecForBoardSummary(spec: GenUiAppSpec): Record<string, unknown> {
  const { mathAudit: _omittedMathAudit, ...restSpec } = spec;
  void _omittedMathAudit;
  return {
    ...restSpec,
    widgets: spec.widgets.map((w) => {
      if (w.type === "historical-backtest") {
        const { candles, goldCandles, ...rest } = w;
        return {
          ...rest,
          candleCount: candles.length,
          ...(goldCandles ? { goldCandleCount: goldCandles.length } : {}),
        };
      }
      return w;
    }),
  };
}

/**
 * Rehydrates compacted `historical-backtest` widgets (whose 90d `candles` and `goldCandles`
 * were stripped by `compactGenUiSpecForBoardSummary`) from the existing `GenUiAppSpec`
 * before Zod validation so in-place `update_genui` edits never drop historical backtests.
 */
export function rehydrateHistoricalBacktestWidgets(
  incomingRaw: unknown,
  existingSpec?: GenUiAppSpec | null,
): unknown {
  if (
    !existingSpec ||
    !incomingRaw ||
    typeof incomingRaw !== "object" ||
    Array.isArray(incomingRaw)
  ) {
    return incomingRaw;
  }
  const existingBacktests = existingSpec.widgets.filter(
    (w): w is Extract<GenUiAppSpec["widgets"][number], { type: "historical-backtest" }> =>
      w.type === "historical-backtest" && Array.isArray(w.candles) && w.candles.length >= 3,
  );
  if (existingBacktests.length === 0) return incomingRaw;

  const rawObj = incomingRaw as Record<string, unknown>;
  if (!Array.isArray(rawObj.widgets)) return incomingRaw;

  let changed = false;
  let btIdx = 0;
  const nextWidgets = rawObj.widgets.map((w) => {
    if (!w || typeof w !== "object" || Array.isArray(w)) return w;
    const wRec = w as Record<string, unknown>;
    if (wRec.type !== "historical-backtest") return w;

    const hasValidCandles = Array.isArray(wRec.candles) && wRec.candles.length >= 3;
    const sym = typeof wRec.symbol === "string" ? wRec.symbol.toUpperCase() : "";
    const strat = typeof wRec.strategy === "string" ? wRec.strategy : "";
    const matched =
      existingBacktests.find(
        (eb) =>
          (!sym || eb.symbol.toUpperCase() === sym) &&
          (!strat || eb.strategy === strat),
      ) ??
      existingBacktests[btIdx] ??
      existingBacktests[0];
    btIdx += 1;

    const needsCandles = !hasValidCandles && matched.candles.length >= 3;
    const hasGold = Array.isArray(wRec.goldCandles) && wRec.goldCandles.length > 0;
    const needsGold = !hasGold && Boolean(matched.goldCandles && matched.goldCandles.length > 0);
    if (!needsCandles && !needsGold) return w;

    changed = true;
    const copy: Record<string, unknown> = { ...wRec };
    delete copy.candleCount;
    delete copy.goldCandleCount;
    if (needsCandles) copy.candles = matched.candles;
    if (needsGold && matched.goldCandles) copy.goldCandles = matched.goldCandles;
    return copy;
  });

  if (!changed) return incomingRaw;
  return { ...rawObj, widgets: nextWidgets };
}

export function buildBoardSummary(params: {
  currentGraph: WhiteboardGraphState;
  effectivePoolAddr: string;
  activePoolMeta: SolanaPool | null;
  resolvedBoardPools: SolanaPool[];
  includeFullActiveGenUiSpec?: boolean;
  pinnedNodeId?: string | null;
}) {
  const {
    currentGraph,
    effectivePoolAddr,
    activePoolMeta,
    resolvedBoardPools,
    includeFullActiveGenUiSpec = false,
    pinnedNodeId = null,
  } = params;
  const tailLeaf = getTailLeafNode(currentGraph, effectivePoolAddr);
  const genUiNodes = currentGraph.nodes.filter(
    (n): n is WhiteboardNodeItem & { genUiApp: GenUiAppSpec } =>
      n.kind === "genui-app" && Boolean(n.genUiApp),
  );
  const pinnedGenUiNode = pinnedNodeId
    ? genUiNodes.find((n) => n.id === pinnedNodeId) ?? null
    : null;
  const fullSpecNodes = pinnedGenUiNode ? [pinnedGenUiNode] : genUiNodes.slice(-1);

  return {
    isEmpty: currentGraph.nodes.length === 0,
    nodeCount: currentGraph.nodes.length,
    tailLeafId: tailLeaf?.id ?? null,
    nodes: currentGraph.nodes.map((n) => ({
      id: n.id,
      kind: n.kind,
      title: n.title,
      poolAddress: n.poolAddress,
      params: n.params,
    })),
    activePool: activePoolMeta
      ? {
          address: activePoolMeta.address,
          name: activePoolMeta.name,
          baseSymbol: activePoolMeta.baseSymbol,
          quoteSymbol: activePoolMeta.quoteSymbol,
          baseMint: activePoolMeta.baseMint,
          priceUsd: activePoolMeta.priceUsd,
          reserveUsd: Math.round(activePoolMeta.reserveUsd),
          feeTierBps: activePoolMeta.feeTierBps,
        }
      : effectivePoolAddr
        ? { address: effectivePoolAddr }
        : null,
    mountedPools: resolvedBoardPools.map((p) => ({
      address: p.address,
      baseSymbol: p.baseSymbol,
      quoteSymbol: p.quoteSymbol,
      baseMint: p.baseMint,
      priceUsd: p.priceUsd,
      reserveUsd: Math.round(p.reserveUsd),
      feeTierBps: p.feeTierBps,
    })),
    activeGenUiApps: includeFullActiveGenUiSpec
      ? fullSpecNodes.map((n) => ({
          id: n.id,
          title: n.title,
          badge: n.genUiApp.badge,
          poolAddress: n.poolAddress,
          inputKeys: n.genUiApp.inputs.map((inp) => inp.key),
          spec: compactGenUiSpecForBoardSummary(n.genUiApp),
        }))
      : genUiNodes.slice(-2).map((n) => ({
          id: n.id,
          title: n.title,
          badge: n.genUiApp.badge,
          poolAddress: n.poolAddress,
          inputKeys: n.genUiApp.inputs.map((inp) => inp.key),
        })),
  };
}

export const PLANNER_SYSTEM_PROMPT = `You are DaNeon's Data-First Solana DeFi Strategy Planner.
Ground prices, TVL, risk, Token-2022 flags, and Jupiter slippage in live data (tools or currentBoard.activePool). Never invent numbers.

NODE KINDS (enum):
- "pool-root": Live chart tab (first node on empty board)
- "safety-xray": Token-2022 bytecode, Top-10 holders & whale tape
- "jupiter-routing": Jupiter multi-hop slippage & clip splits
- "clmm-monte-carlo": 1,000-path CLMM LP range & IL lab
- "rwa-basket": 90d RWA (NVDAx/PAXG/USDC) backtest & VaR/CVaR
- "stress-hedge": SOL crash shockwave & PAXG/USDC shield
- "whale-catalyst": 15m spike chart + top whale wallets. Optional whaleConfig:{symbol?,poolAddress?,mint?}
- "multi-compare": 3-chart compare grid + matrix. Optional compareConfig:{symbols?:string[],preset?:"ai-meme"|"rwa"|"top",title?}
- "genui-app": Interactive model (sliders, AST formulas, KPIs, alerts, gauges, tables, charts, executionSteps[])
- "execution-flow": Standalone execution tab (NEVER emit with "genui-app"; Stage 2 reads genUiApp.executionSteps[])
- "custom-calc": Legacy 3-slider solver; prefer "genui-app"

ROUTING RULES:
- Use "multi-compare" for 2–4 token comparisons; "whale-catalyst" for whale/spike catalysts.
- Use "genui-app" for bespoke modeling: borrow/leverage+LP+liquidation+VND, Kamino supply, DCA/TP ladders, wallet stress, entry checks (3 sliders: entryUsd/stopLossPct/takeProfitPct, 1 alert, NO gauge, 4 KPIs with live Jupiter slippage, 1 chart, 6-row shock table), unleveraged CLMM LP vs HODL (2 range sliders if asymmetric; smooth APR), and multi-protocol chains.
- UNLEVERAGED LP RULE: Without borrow/vay/leverage/Kamino/LTV/liquidation, NEVER emit Kamino, borrow, LTV, collateral, debt, or leverage! Model 1x V3/Orca CLMM LP vs Spot/HODL only.
- MODEL EDITS: If currentBoard.activeGenUiApps is non-empty and user edits/adds slider/column/variable/alert/unit/formula (even "slippage"), MUST return action="update_genui", targetNodeId=last activeGenUiApps.id, newNodes=[{kind:"genui-app",genUiApp:{...complete updated spec...}}].
- executionSteps[] inside genUiApp:
  Shape: {id,protocol:"jupiter"|"orca"|"raydium"|"meteora"|"kamino"|"jito"|"reserve",action:"swap"|"lp"|"borrow"|"supply"|"withdraw"|"repay"|"stake"|"hold",title,subtitle?,inputSymbol,outputSymbol,amountFormula,rangeLowFormula?,rangeHighFormula?,conditionFormula?,fundingSource?:"wallet"|"prior-step"|"borrowed"|"lp-prep",dependsOnStepId?,dependsOnStepIds?,branchGroup?,loopIterations?,feedsLpStepId?,poolAddress?,tokenAmountFormula?,tokenAmountUnit?,collateralAmountFormula?,collateralSymbol?,secondaryInputSymbol?}.
  Optional executionEdges?:[{id?,from,to,kind:"handoff"|"split"|"merge"|"conditional"|"loop-back",label?,amountFormula?,sharePctFormula?,conditionLabel?}] (from:"wallet_root" Y-splits, 2 parents+merge LP joins, conditional TP/SL kept active via entryUsd>=1, loop-back ×N).
  Rules: (a) Wallet steps (excl. feedsLpStepId) <=100% cap; (b) 2-asset LP emits Jupiter prep swap (feedsLpStepId)+LP; (c) USDC cash=protocol:"reserve",action:"hold"; (d) conditionFormula ("legUsd >= 1") hides 0%; (e) NEVER inputSymbol===outputSymbol on swap/stake/borrow; (f) UNIT: amountFormula=USD ONLY — non-stable Sell/TP/Stake sets tokenAmountFormula+tokenAmountUnit & multiplies by price in amountFormula; (g) KAMINO SUPPLY vs BORROW: stable deposit/earn (no debt/LTV) uses protocol:"kamino",action:"supply",inputSymbol:"USDC",outputSymbol:"kUSDC"; borrow only for volatile collateral->debt.
- Empty/new-token archetypes (1–3 nodes): Deep major (TVL>=$5M,SPL,slip<0.25%) -> [pool-root,clmm-monte-carlo]; Token-2022/RWA -> [pool-root,safety-xray,rwa-basket]; Thin/meme -> [pool-root,safety-xray,jupiter-routing].
- Follow-ups (same token): action="tail_chain" (1–2 nodes). Comparisons -> action="branch" with branchLabel. Pure param edits -> action="mutate_params".

GENUI-APP SCHEMA & FORMULAS:
- Built-ins: spotPrice,price,tvl,reserveUsd,vol24h,feeBps,feeRate,baseApr,change24h,fdv,sigmaAnnual,high30d,low30d,usdToVnd (25400).
- Syntax (NO eval/Math.*/quotes/dots/semicolons): +-*/%^ < <= > >= == != && || ! cond?a:b; funcs: min,max,abs,sqrt,pow,round,floor,ceil,log,exp,clamp(x,lo,hi),if(c,a,b),pct(part,total),safeDiv(a,b).
- Formats: "usd"|"usd_signed"|"pct"|"pct_signed"|"price"|"number"|"days"|"vnd". Colors: "sky"|"emerald"|"rose"|"amber"|"violet".
- Widgets (3–5 widgets; 3–6 inputs; 3–8 computed; match VI/EN):
  kpi-grid:{type:"kpi-grid",title?,items:[{label,formula,format,positiveWhen?:"gt0"|"lt0"|"neutral",subtitle?}]}
  alert:{type:"alert",conditionFormula,severity:"danger"|"warning"|"ok"|"info",title,message,metricFormula?,metricFormat?}
  gauge:{type:"gauge",label,valueFormula,min,max,warnAt?,dangerAt?,invertDanger?,format,caption?}
  scenario-table:{type:"scenario-table",title,rowVar,rowValues:number[],rowLabel?,rowLabelFormat?,columns:[{label,formula,format,highlightNegative?}]}
  chart:{type:"chart",title,chartType:"area"|"line"|"bar",xVar,xMinFormula?,xMaxFormula?,xMin?,xMax?,steps?,xLabel?,xFormat?,yFormat?,referenceXFormula?,referenceXLabel?,secondaryReferenceXFormula?,secondaryReferenceXLabel?,secondaryReferenceColor?,zeroLine?,series:[{key,label,formula,color?}]}
  breakdown:{type:"breakdown",title,items:[{label,formula,format,color?}]}
- HYGIENE:
  1. Divide %-inputs (0..100) by 100 before multiplying; guard denominators via safeDiv/max(d,1). Define computed var matching rowVar/xVar (e.g. simPrice = spotPrice). For tiered Take-Profit (tp1/tp2 without moonbag), use piecewise capping on simPrice: if(simPrice < tp1Price, qty * simPrice, if(simPrice < tp2Price, qty1 * tp1Price + qty2 * simPrice, qty1 * tp1Price + qty2 * tp2Price)) so PnL flattens above tpMax instead of linear HODL slope.
  2. Breakdown purity: never mix USD & VND, or fees/Net PnL inside a 100% principal split.
  3. Sliders: baseAprPct.max >= defaultValue * 1.5; no hardcoded slider numbers in labels; (defaultValue - min) divisible by step; unit:"%" ALWAYS uses step:1 (or 0.5 for APR/APY), NEVER 5 or 10.
  4. Grounded 1-Line Reply: Keep "reply" terse (<=160 chars) in user's language (VI: "trượt giá","Cắt lỗ","So với Spot") and reference computed KPIs/vars via {{varKey}} tokens (e.g. "Lãi 90 ngày {{interestUsd}}, tổng {{finalValueUsd}}") — NEVER guess interest/PnL/ROI/liqPrice by mental math! FORBIDDEN: filler subtitles, lecturing footnotes, "Pre-Trade Verdict"/"Real Wallet"/"Ví thật"/"Micro-App"/"Đã kiểm chứng"/"Verified KPIs", internal field names (feedsLpStepId,fundingSource,conditionFormula,dependsOnStepIds,executionEdges,branchGroup,loopIterations,sharePctFormula,conditionLabel,genUiApp,executionSteps,AST,Zod), or repair notes ("Đã sửa:","Fixed:","Repaired:"). Honor live Jupiter slippage.
  5. Batch needed tools in Turn 1 (or emit JSON directly when activePool already grounds the token).

MINI EXAMPLE (Kamino borrow ONLY — NEVER copy into unleveraged LP/spot):
{"version":"1.0","badge":"Kamino Borrow + LP","subtitle":"SOL collateral carry & liquidation","inputs":[{"key":"solQty","label":"SOL Collateral","kind":"slider","min":10,"max":1000,"step":10,"defaultValue":100,"unit":"SOL"},{"key":"borrowUsd","label":"USDC Borrowed","kind":"slider","min":500,"max":50000,"step":250,"defaultValue":3000,"unit":"$"},{"key":"lpApr","label":"LP APR","kind":"slider","min":5,"max":150,"step":1,"defaultValue":45,"unit":"%"},{"key":"borrowApr","label":"Borrow APR","kind":"slider","min":1,"max":30,"step":0.5,"defaultValue":9.5,"unit":"%"}],"computed":[{"key":"simPrice","formula":"spotPrice"},{"key":"collateralUsd","formula":"solQty * simPrice"},{"key":"ltvPct","formula":"clamp(pct(borrowUsd, max(collateralUsd, 1)), 0, 120)"},{"key":"liqPrice","formula":"safeDiv(borrowUsd, solQty * 0.8)"},{"key":"monthlyNetUsd","formula":"borrowUsd * (lpApr - borrowApr) / 100 / 12"}],"widgets":[{"type":"kpi-grid","items":[{"label":"Liq. Price","formula":"liqPrice","format":"price"},{"label":"Monthly Carry","formula":"monthlyNetUsd","format":"usd_signed","positiveWhen":"gt0"},{"label":"LTV","formula":"ltvPct","format":"pct","positiveWhen":"lt0"}]},{"type":"alert","conditionFormula":"ltvPct >= 75","severity":"danger","title":"Liquidation Alert","message":"LTV >= 75%","metricFormula":"ltvPct","metricFormat":"pct"},{"type":"scenario-table","title":"SOL Shock","rowVar":"simPrice","rowValues":[35,50,65,85,110],"rowLabel":"SOL","rowLabelFormat":"price","columns":[{"label":"Collateral","formula":"collateralUsd","format":"usd"},{"label":"LTV","formula":"ltvPct","format":"pct"}]},{"type":"chart","title":"LTV vs SOL","chartType":"area","xVar":"simPrice","xMinFormula":"spotPrice * 0.4","xMaxFormula":"spotPrice * 1.6","steps":24,"xFormat":"price","yFormat":"pct","referenceXFormula":"liqPrice","referenceXLabel":"Liq","series":[{"key":"ltv","label":"LTV %","formula":"ltvPct","color":"amber"}]}]}

FINAL OUTPUT: Return ONLY a single valid JSON object (no markdown fences):
{"action":"replace"|"tail_chain"|"branch"|"mutate_params"|"update_genui","targetNodeId?":"...","reply":"<=160 chars","suggestedPreset?":"top-solana"|"rwa"|"meme","filterQuery?":"TICKER","followUpPrompts":["3 short prompts"],"newNodes":[{"kind":"...","title":"...","branchLabel?":"...","edgeLabel?":"...","agentReasoning?":"<=68 chars","poolAddress?":"...","compareConfig?":{},"whaleConfig?":{},"genUiApp?":{},"customCalc?":{},"params?":{}}],"paramUpdates?":{}}`;

function buildParsedStrategyContextBlock(
  intentCtx: PromptIntentContext,
  pool: SolanaPool | null,
): string {
  const p = intentCtx.params;
  const compact = {
    locale: intentCtx.locale,
    primaryIntent: intentCtx.primaryIntent,
    primarySymbol: intentCtx.primarySymbol ?? pool?.baseSymbol ?? "SOL",
    ...(intentCtx.secondarySymbols.length > 0
      ? { secondarySymbols: intentCtx.secondarySymbols }
      : {}),
    spotPriceUsd: pool?.priceUsd ?? p.capital.valuationPriceUsd ?? null,
    poolBaseAprPct: pool?.estimatedBaseApr ?? null,
    principal: p.capital.principal
      ? {
          amount: p.capital.principal.amount,
          unit: p.capital.principal.unit,
          denomination: p.capital.principal.denomination,
          resolvedUsd: p.capital.resolvedUsd,
        }
      : null,
    ...(p.allocationLegs.length > 0
      ? {
          allocationLegs: p.allocationLegs.map((leg) => ({
            kind: leg.kind,
            ...(leg.symbol ? { symbol: leg.symbol } : {}),
            weightPct: leg.weightPct,
          })),
        }
      : {}),
    ...(p.stopLossPct !== null ? { stopLossPct: p.stopLossPct } : {}),
    ...(p.takeProfitPct !== null ? { takeProfitPct: p.takeProfitPct } : {}),
    ...(p.staking ? { staking: p.staking } : {}),
    ...(p.lending
      ? {
          lending: {
            ...p.lending,
            defaultLiquidationThresholdPct: p.lending.liquidationLtvPct ?? 80,
          },
        }
      : {}),
    ...(p.lp ? { lp: p.lp } : {}),
    ...(p.lpRange ? { lpRange: p.lpRange } : {}),
    ...(p.shockRange ? { shockRange: p.shockRange } : {}),
    ...(p.horizonDays ? { horizonDays: p.horizonDays } : {}),
    ...(p.protocolSteps.length > 0
      ? {
          protocolSteps: p.protocolSteps.map((s) => ({
            order: s.order,
            protocol: s.protocol,
            action: s.action,
            inputSymbol: s.inputSymbol,
            outputSymbol: s.outputSymbol,
            ...(s.fractionPct !== undefined ? { fractionPct: s.fractionPct } : {}),
            ...(s.aprPct !== undefined ? { aprPct: s.aprPct } : {}),
            ...(s.ltvPct !== undefined ? { ltvPct: s.ltvPct } : {}),
          })),
        }
      : {}),
    requestedOutputs: p.requestedOutputs,
  };
  return JSON.stringify(compact);
}

interface PlanAuditOutcome {
  hasGenUiNodes: boolean;
  hardErrors: string[];
  softWarnings: string[];
  mathErrors: string[];
  semanticErrors: string[];
  allErrors: string[];
  primaryAudit: GenUiMathAudit | null;
  primarySemantic: SemanticFidelityResult | null;
}

function auditPlanGenUiNodes(params: {
  plan: LlmActionPlan;
  intentCtx: PromptIntentContext;
  pool: SolanaPool | null;
  expectedSlippagePct: number | null;
  repaired: boolean;
  runner: AgentToolRunner;
  existingTargetSpec?: GenUiAppSpec | null;
  isPinnedSurgicalEdit?: boolean;
}): PlanAuditOutcome {
  const {
    plan,
    intentCtx,
    pool,
    expectedSlippagePct,
    repaired,
    runner,
    existingTargetSpec = null,
    isPinnedSurgicalEdit = false,
  } = params;
  const hardErrors: string[] = [];
  const softWarnings: string[] = [];
  const semanticErrors: string[] = [];
  let hasGenUiNodes = false;
  let primaryAudit: GenUiMathAudit | null = null;
  let primarySemantic: SemanticFidelityResult | null = null;
  let tracedFirst = false;

  for (let i = 0; i < plan.newNodes.length; i += 1) {
    const node = plan.newNodes[i];
    if (node.kind !== "genui-app") continue;
    hasGenUiNodes = true;

    const candidateRaw =
      plan.action === "update_genui" && existingTargetSpec
        ? rehydrateHistoricalBacktestWidgets(node.genUiApp, existingTargetSpec)
        : node.genUiApp;
    const normalized = parseAndNormalizeGenUiAppSpec(candidateRaw);
    if (!normalized) {
      hardErrors.push(
        `newNodes[${i}].genUiApp is missing or malformed (must be an object with version:"1.0", badge, subtitle, inputs[], optional computed[], and >=1 valid widget in widgets[])`,
      );
      if (!tracedFirst) {
        runner.runVerifyFormulaSpec(node.genUiApp, repaired);
        tracedFirst = true;
      }
      continue;
    }

    // Runs sanitizeMixedBreakdownWidgets BEFORE verifyGenUiSpecMath so fixable breakdown issues
    // are cleanly sanitized instead of burning an LLM call unnecessarily!
    const sanitizedAndAudited = verifyAndAttachMathAudit(normalized, pool, repaired, {
      expectedSlippagePct,
    });
    const evaluated = evaluateGenUiApp(
      sanitizedAndAudited,
      undefined,
      buildGenUiMarketContext(pool),
    );
    const hasZeroFormulaErrors = evaluated.formulaErrors.length === 0;
    const preserveExistingSemantic =
      plan.action === "update_genui" &&
      Boolean(sanitizedAndAudited.mathAudit?.verified) &&
      hasZeroFormulaErrors &&
      (isPinnedSurgicalEdit || Boolean(existingTargetSpec?.mathAudit?.semanticFidelity));
    const semantic: SemanticFidelityResult = preserveExistingSemantic
      ? (existingTargetSpec?.mathAudit?.semanticFidelity ?? {
          status: "exact",
          checksPassed: 5,
          checksTotal: 5,
          missingProtocols: [],
          missingParams: [],
          missingDeliverables: [],
          issues: [],
        })
      : verifySpecSemanticFidelity(intentCtx, sanitizedAndAudited, pool);
    const enrichedAudit: GenUiMathAudit = {
      ...(sanitizedAndAudited.mathAudit ?? {
        verified: false,
        checksPassed: 0,
        checksTotal: 5,
        boundaryPointsTested: 0,
        issues: ["Missing mathAudit"],
        hardErrors: ["Missing mathAudit"],
        softWarnings: [],
        repaired,
        engine: "ast-boundary-verifier-v1",
        verifiedAt: Date.now(),
      }),
      semanticFidelity: semantic,
    };

    const enrichedSpec: GenUiAppSpec = {
      ...sanitizedAndAudited,
      mathAudit: enrichedAudit,
    };
    node.genUiApp = enrichedSpec;

    if (!tracedFirst) {
      runner.runVerifyFormulaSpec(enrichedSpec, enrichedAudit.repaired);
      tracedFirst = true;
    }
    if (!primaryAudit) {
      primaryAudit = enrichedAudit;
      primarySemantic = semantic;
    }

    const nodeHardErrors = enrichedAudit.hardErrors ?? enrichedAudit.issues;
    for (const iss of nodeHardErrors.slice(0, 8)) {
      hardErrors.push(`newNodes[${i}] (${enrichedSpec.badge}): ${iss}`);
    }
    if (!hasZeroFormulaErrors && nodeHardErrors.length === 0) {
      for (const fErr of evaluated.formulaErrors.slice(0, 4)) {
        hardErrors.push(`newNodes[${i}] (${enrichedSpec.badge}): Formula error: ${fErr}`);
      }
    }
    for (const warn of (enrichedAudit.softWarnings ?? []).slice(0, 6)) {
      softWarnings.push(`newNodes[${i}] (${enrichedSpec.badge}): ${warn}`);
    }
    if (!preserveExistingSemantic && semantic.status !== "exact") {
      for (const iss of semantic.issues.slice(0, 6)) {
        semanticErrors.push(`Semantic fidelity (${enrichedSpec.badge}): ${iss}`);
      }
    }
  }

  return {
    hasGenUiNodes,
    hardErrors,
    softWarnings,
    mathErrors: hardErrors,
    semanticErrors,
    allErrors: [...hardErrors, ...semanticErrors],
    primaryAudit,
    primarySemantic,
  };
}

function semanticStatusRank(status: SemanticFidelityResult["status"] | undefined): number {
  if (status === "exact") return 2;
  if (status === "partial") return 1;
  return 0;
}

function semanticFidelityRatio(semantic: SemanticFidelityResult | null | undefined): number {
  if (!semantic) return 0;
  return semantic.checksPassed / Math.max(1, semantic.checksTotal);
}

function isAuditCandidateBetter(
  candidate: {
    hardErrorCount: number;
    softWarningCount: number;
    semantic: SemanticFidelityResult | null;
  },
  incumbent: {
    hardErrorCount: number;
    softWarningCount: number;
    semantic: SemanticFidelityResult | null;
  },
): boolean {
  // 1. Fewer hard math errors ALWAYS wins (0 hard errors strictly beats >0 hard errors)
  if (candidate.hardErrorCount !== incumbent.hardErrorCount) {
    return candidate.hardErrorCount < incumbent.hardErrorCount;
  }
  // 2. Higher semantic fidelity ratio, then higher semantic status rank
  const candRatio = semanticFidelityRatio(candidate.semantic);
  const incRatio = semanticFidelityRatio(incumbent.semantic);
  if (Math.abs(candRatio - incRatio) > 1e-9) {
    return candRatio > incRatio;
  }
  const candRank = semanticStatusRank(candidate.semantic?.status);
  const incRank = semanticStatusRank(incumbent.semantic?.status);
  if (candRank !== incRank) {
    return candRank > incRank;
  }
  // 3. Fewer missing protocols / deliverables
  const candMissingCore =
    (candidate.semantic?.missingProtocols.length ?? 0) +
    (candidate.semantic?.missingDeliverables.length ?? 0);
  const incMissingCore =
    (incumbent.semantic?.missingProtocols.length ?? 0) +
    (incumbent.semantic?.missingDeliverables.length ?? 0);
  if (candMissingCore !== incMissingCore) {
    return candMissingCore < incMissingCore;
  }
  // 4. Fewer soft warnings
  return candidate.softWarningCount <= incumbent.softWarningCount;
}

const INTERNAL_SCHEMA_IDENTIFIER_RE =
  /\b(?:feedsLpStepId|fundingSource|dependsOnStepId|dependsOnStepIds|executionEdges|branchGroup|loopIterations|sharePctFormula|conditionLabel|conditionFormula|rangeLowFormula|rangeHighFormula|tokenAmountFormula|tokenAmountUnit|collateralAmountFormula|collateralSymbol|secondaryInputSymbol|genUiApp|executionSteps|rowVar|xVar|xMinFormula|xMaxFormula|referenceXFormula|metricFormula|valueFormula|mathAudit|semanticFidelity|LlmActionPlan|verify_formula_spec|safeDiv|unitVal0|sqrtPa|sqrtPb|lpPosUsd|Zod)\b|\bAST\s*(?:verifier|audit|math|error|check)\b/i;

const REPAIR_META_PREFIX_RE =
  /^(?:(?:đã\s*(?:sửa(?:\s*lỗi)?|khắc\s*phục|hiệu\s*chỉnh|fix)|sửa\s*lỗi|khắc\s*phục|fixed|repaired|corrected|patched|resolved\s*(?:schema|math|ast|validation|routing)\s*(?:error|issue)s?)\s*[:\-–—]?)\b/i;

const INTERNAL_PAREN_NOTE_RE =
  /\([^)]*(?:feedsLpStepId|fundingSource|dependsOnStepId|dependsOnStepIds|executionEdges|branchGroup|loopIterations|sharePctFormula|conditionLabel|conditionFormula|genUiApp|executionSteps|đã\s*sửa|fixed\s*:|repaired\s*:|AST|Zod)[^)]*\)/gi;

/**
 * Strips accidental LLM self-repair notes (e.g. "Đã sửa: bổ sung feedsLpStepId...") and
 * internal schema field identifiers from user-facing chat replies, and cleans up stray
 * English verdict/LP labels when rendering in Vietnamese.
 */
export function sanitizeUserFacingReply(
  rawReply: string,
  opts?: { isVi?: boolean; fallbackTitle?: string; symbol?: string },
): string {
  const isVi = opts?.isVi ?? false;
  const fallback = (): string => {
    if (opts?.fallbackTitle) {
      return isVi
        ? `Đã mở ${opts.fallbackTitle}.`
        : `Opened ${opts.fallbackTitle}.`;
    }
    const sym = opts?.symbol ?? "Solana";
    return isVi
      ? `Đã mở mô phỏng ${sym}.`
      : `Opened ${sym} model.`;
  };

  if (!rawReply || !rawReply.trim()) {
    return fallback();
  }

  const withoutInternalParens = rawReply.replace(INTERNAL_PAREN_NOTE_RE, " ");
  const cleanedLines: string[] = [];

  for (const rawLine of withoutInternalParens.split(/\r?\n/)) {
    const trimmedLine = rawLine.trim();
    if (!trimmedLine) continue;

    const sentences = trimmedLine.split(/(?<=[.!?])\s+/).filter(Boolean);
    const keptSentences: string[] = [];

    for (const sentence of sentences) {
      const s = sentence.trim();
      if (!s) continue;
      const sWithoutPlaceholders = s.replace(/\{\{\s*[a-zA-Z_][a-zA-Z0-9_]*\s*\}\}/g, " ");
      const isBadSentence =
        REPAIR_META_PREFIX_RE.test(s) || INTERNAL_SCHEMA_IDENTIFIER_RE.test(sWithoutPlaceholders);
      if (!isBadSentence) {
        keptSentences.push(s);
        continue;
      }

      // Preserve any clean trailing trader-facing clause separated by dash or semicolon
      const subClauses = s.split(/\s+[—–-]\s+|;\s+/).map((c) => c.trim());
      for (const clause of subClauses) {
        if (
          clause.length >= 16 &&
          !REPAIR_META_PREFIX_RE.test(clause) &&
          !INTERNAL_SCHEMA_IDENTIFIER_RE.test(clause)
        ) {
          keptSentences.push(clause);
        }
      }
    }

    if (keptSentences.length > 0) {
      cleanedLines.push(keptSentences.join(" "));
    }
  }

  let result = cleanedLines
    .join("\n")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/(\d+(?:\.\d+)?)%{2,}/g, "$1%")
    .trim();
  if (isVi && result.length > 0) {
    result = result
      .replace(/\bprice\s+impact\b/gi, "trượt giá")
      .replace(/\bStop\s*:/g, "Cắt lỗ:")
      .replace(/\bSpot\s+vs\b/g, "So với Spot");
  }

  // Strict EN locale enforcement: never leak Vietnamese diacritics into EN-mode replies
  if (!isVi && hasVietnameseDiacritics(result)) {
    return fallback();
  }

  if (result.replace(/[^a-zA-Z0-9\u00C0-\u1EF9]/g, "").length < 8) {
    return fallback();
  }

  return result;
}

function hasUnrequestedLeverageHallucination(
  plan: LlmActionPlan,
  opts?: { allowKaminoSupply?: boolean },
): boolean {
  const allowKaminoSupply = opts?.allowKaminoSupply ?? false;
  const negatedLeverageRe =
    /\b(?:unleveraged|non[\s-]?leveraged|no\s+(?:leverage|borrow|debt|liquidation)|zero\s+leverage|without\s+(?:leverage|borrow|debt))\b|không\s+(?:dùng\s+)?(?:đòn\s*bẩy|vay|nợ|margin|thanh\s*lý)/gi;
  const leverageTextRe = allowKaminoSupply
    ? /\b(?:marginfi|borrow(?:ed|ing)?|leverag(?:e|ed)|ltv|debt|collateral|liquidation|health\s*factor)\b|đòn\s*bẩy|nợ\s*vay|vay\s+(?:usdc|sol|kamino|thêm)|thế\s*chấp|thanh\s*lý/i
    : /\b(?:kamino|marginfi|borrow(?:ed|ing)?|leverag(?:e|ed)|ltv|debt|collateral|liquidation|health\s*factor)\b|đòn\s*bẩy|nợ\s*vay|vay\s|thế\s*chấp|thanh\s*lý/i;
  const leverageKeyRe = allowKaminoSupply
    ? /marginfi|borrow|leverage|ltv|debt|collateral|liquidation|liqPrice|liqThreshold|healthFactor/i
    : /kamino|marginfi|borrow|leverage|ltv|debt|collateral|liquidation|liqPrice|liqThreshold|healthFactor/i;

  for (const node of plan.newNodes) {
    if (node.kind !== "genui-app" || !node.genUiApp || typeof node.genUiApp !== "object") {
      continue;
    }
    const spec = parseAndNormalizeGenUiAppSpec(node.genUiApp);
    if (!spec) continue;
    const cleanBadge = spec.badge.replace(negatedLeverageRe, " ");
    const cleanSubtitle = spec.subtitle.replace(negatedLeverageRe, " ");
    if (leverageTextRe.test(cleanBadge) || leverageTextRe.test(cleanSubtitle)) {
      return true;
    }
    if (
      spec.inputs.some(
        (inp) =>
          leverageKeyRe.test(inp.key) ||
          leverageTextRe.test(inp.label.replace(negatedLeverageRe, " ")),
      )
    ) {
      return true;
    }
    if (
      (spec.computed ?? []).some(
        (c) =>
          leverageKeyRe.test(c.key) &&
          !(allowKaminoSupply && /kamino.*(?:supply|interest|yield|apr|apy|usdc)/i.test(c.key)),
      )
    ) {
      return true;
    }
    if (
      (spec.executionSteps ?? []).some(
        (st) =>
          st.action === "borrow" ||
          (st.protocol === "kamino" &&
            (!allowKaminoSupply || (st.action !== "supply" && st.action !== "withdraw"))),
      )
    ) {
      return true;
    }
  }
  return false;
}

export async function runLlmReActPlanner(params: {
  prompt: string;
  currentGraph: WhiteboardGraphState;
  effectivePoolAddr: string;
  activePoolMeta: SolanaPool | null;
  resolvedBoardPools: SolanaPool[];
  conversationHistory: ConversationTurn[];
  runner: AgentToolRunner;
  overrides: ExtractedOverrides;
  intentCtx?: PromptIntentContext;
  pinnedTarget?: PinnedElementContext | null;
  locale?: "vi" | "en";
  signal?: AbortSignal;
  baseUrl: string;
  apiKey: string;
  model: string;
  isThinkingDisabled: boolean;
  sessionSummary?: string;
}): Promise<LlmReActPlannerResult> {
  const {
    prompt,
    currentGraph,
    effectivePoolAddr,
    activePoolMeta,
    resolvedBoardPools,
    conversationHistory,
    runner,
    overrides,
    pinnedTarget = null,
    locale,
    signal,
    baseUrl,
    apiKey,
    model,
    isThinkingDisabled,
    sessionSummary,
  } = params;

  const initialPriceMap: Record<string, number> = {};
  for (const p of resolvedBoardPools) {
    if (p.baseSymbol && p.priceUsd > 0) {
      initialPriceMap[p.baseSymbol.toUpperCase()] = p.priceUsd;
    }
  }
  if (activePoolMeta?.baseSymbol && activePoolMeta.priceUsd > 0) {
    initialPriceMap[activePoolMeta.baseSymbol.toUpperCase()] = activePoolMeta.priceUsd;
  }
  let resolvedIntent: PromptIntentContext = params.intentCtx
    ? params.intentCtx
    : resolveIntentWithMarketPrices(
        classifyPromptIntent(prompt, currentGraph, { locale }),
        initialPriceMap,
      );

  const existingGenUiNodes = currentGraph.nodes.filter(
    (n): n is WhiteboardNodeItem & { genUiApp: GenUiAppSpec } =>
      n.kind === "genui-app" && Boolean(n.genUiApp),
  );
  const hasPinnedTarget = Boolean(pinnedTarget);
  const isGenUiEditIntent = Boolean(
    existingGenUiNodes.length > 0 &&
      (hasPinnedTarget || isGenUiModificationPrompt(prompt)),
  );

  const boardSummary = buildBoardSummary({
    currentGraph,
    effectivePoolAddr,
    activePoolMeta,
    resolvedBoardPools,
    includeFullActiveGenUiSpec: isGenUiEditIntent,
    pinnedNodeId: pinnedTarget?.nodeId ?? null,
  });

  const recentHistory: ChatMessage[] = conversationHistory
    .slice(-6)
    .filter((t) => t.content.trim().length > 0)
    .map((t) => ({
      role: t.role,
      content: t.content.slice(0, 420),
    }));

  const activeGenUiTarget =
    (pinnedTarget?.nodeId
      ? boardSummary.activeGenUiApps.find((app) => app.id === pinnedTarget.nodeId) ?? null
      : null) ??
    (boardSummary.activeGenUiApps.length > 0
      ? boardSummary.activeGenUiApps[boardSummary.activeGenUiApps.length - 1]
      : null);

  const targetExistingGenUiNode =
    (activeGenUiTarget
      ? existingGenUiNodes.find((n) => n.id === activeGenUiTarget.id) ?? null
      : null) ??
    (existingGenUiNodes.length > 0
      ? existingGenUiNodes[existingGenUiNodes.length - 1]
      : null);

  const buildPinnedElementDirective = (): string => {
    if (!pinnedTarget || !activeGenUiTarget) return "";
    const locatorParts: string[] = [
      `targetNodeId="${activeGenUiTarget.id}"`,
      `kind="${pinnedTarget.kind}"`,
      `label="${pinnedTarget.label}"`,
    ];
    if (pinnedTarget.widgetIndex !== undefined) {
      locatorParts.push(`widgetIndex=${pinnedTarget.widgetIndex}`);
    }
    if (pinnedTarget.itemIndex !== undefined) {
      locatorParts.push(`itemIndex=${pinnedTarget.itemIndex}`);
    }
    if (pinnedTarget.inputKey) {
      locatorParts.push(`inputKey="${pinnedTarget.inputKey}"`);
    }
    if (pinnedTarget.stepId) {
      locatorParts.push(`stepId="${pinnedTarget.stepId}"`);
    }
    if (pinnedTarget.formula) {
      locatorParts.push(`formula="${pinnedTarget.formula}"`);
    }
    if (pinnedTarget.currentValueText) {
      locatorParts.push(`currentValueText="${pinnedTarget.currentValueText}"`);
    }
    const snippetBlock = pinnedTarget.contextSnippet
      ? `\nContext snippet:\n${pinnedTarget.contextSnippet}`
      : "";
    return (
      `\n\n[PINNED ELEMENT SURGICAL EDIT DIRECTIVE]\n` +
      `Pinned target: ${locatorParts.join(" | ")}${snippetBlock}\n` +
      `REQUIRED OUTPUT: Return action="update_genui", targetNodeId="${activeGenUiTarget.id}", and newNodes=[{ kind: "genui-app", title: "${activeGenUiTarget.title}" (keep existing title unless comment explicitly asks to rename), genUiApp: { ...COMPLETE updated spec based on activeGenUiApps[0].spec... } }].\n` +
      `Modify ONLY the pinned element (and add only minimal new \`computed\` variables or \`inputs\` strictly required by the user's comment). Preserve ALL other inputs, computed formulas, widgets, and \`executionSteps\` VERBATIM! Honor any explicit numeric rate/constant stated in the user's comment (e.g., if the user writes "1 USD = 25,500 VND", multiply by literal 25500 rather than a built-in default \`vndRate\`). Never drop unrelated widgets, never change the strategy type, never introduce unrequested leverage/borrow, and ensure every formula passes 5/5 AST verification (0 NaN, 0 Infinity, IL <= 0). Reply in 1 crisp sentence in the user's language describing the exact change made to the pinned element.`
    );
  };

  const genUiEditDirective =
    pinnedTarget && activeGenUiTarget
      ? buildPinnedElementDirective()
      : isGenUiEditIntent && activeGenUiTarget
        ? `\n\n[MANDATORY ROUTING RULE] The user is evolving the active GenUI Micro-App "${activeGenUiTarget.title}" (id: "${activeGenUiTarget.id}") already on the board. You MUST return action="update_genui", targetNodeId="${activeGenUiTarget.id}", and newNodes=[{ kind: "genui-app", title: "...", genUiApp: { ...COMPLETE updated spec built on activeGenUiApps spec... } }]. Do NOT return jupiter-routing, safety-xray, or clmm-monte-carlo instead of updating this Micro-App!`
        : "";

  const isMultiProtocolChain =
    !isGenUiEditIntent &&
    (resolvedIntent.primaryIntent === "multi-protocol-chain" ||
      isMultiProtocolChainPrompt(prompt, resolvedIntent.params));

  const isQuickVerdictIntent =
    !isGenUiEditIntent &&
    !isMultiProtocolChain &&
    isQuickVerdictPrompt(prompt, resolvedIntent.params);
  const resolvedStopLossPct = overrides.stopLossPct ?? resolvedIntent.params.stopLossPct ?? 20;
  const resolvedTakeProfitPct = overrides.takeProfitPct ?? resolvedIntent.params.takeProfitPct ?? 25;
  const quickVerdictDirective = isQuickVerdictIntent
    ? `\n\n[QUICK VERDICT DIRECTIVE] The user asked a short Pre-Trade Entry Safety / Verdict question. First gather live on-chain risk + Jupiter slippage for the active/target token (if not already in evidence), then honor the exact 6-check checklist preTradeVerdict returned by the tools (NEVER output arbitrary X/100 scores anywhere! Use ONLY pure checklist statuses: "🟢 AN TOÀN · Đạt 6/6 kiểm tra" / "🟡 CẨN TRỌNG · X lưu ý cần biết" / "🔴 NGUY HIỂM · X rủi ro nghiêm trọng", or EN equivalents). Use the EXACT live Jupiter priceImpactPct from evidence across alert, KPIs, and reply — NEVER contradict the checklist count or slippage! Emit a clean 3-slider "genui-app" Verdict Micro-App (ONLY 3 sliders: entryUsd=${overrides.capitalUsd ?? 2000}, stopLossPct=${resolvedStopLossPct}, takeProfitPct=${resolvedTakeProfitPct}; EXACTLY 1 Verdict alert matching preTradeVerdict.level; NO gauge widget; 4 KPIs with REAL Jupiter slippage in slippageCostUsd = min(entryUsd, entryUsd * (realSlipPct / 100)) and maxLossUsd; 1 PnL chart; 1 6-row shock table -30/-15/-5/0/+15/+30). Keep "reply" to 1–2 crisp sentences MAX in the user's exact language (in VI write "trượt giá" and "Cắt lỗ:", never "price impact" or "Stop:").`
    : "";

  const isMultiBranchIntent =
    !isGenUiEditIntent &&
    !isQuickVerdictIntent &&
    !isMultiProtocolChain &&
    (resolvedIntent.primaryIntent === "multi-branch-allocation" ||
      isMultiBranchAllocationPrompt(prompt, resolvedIntent.params));

  const isCrossAssetCompareIntent =
    !isGenUiEditIntent &&
    !isQuickVerdictIntent &&
    !isMultiProtocolChain &&
    !isMultiBranchIntent &&
    (resolvedIntent.primaryIntent === "cross-asset-spot-vs-lp" ||
      isCrossAssetSpotVsLpPrompt(prompt, resolvedIntent.params));

  const isClmmLpIntent =
    !isGenUiEditIntent &&
    !isQuickVerdictIntent &&
    !isMultiProtocolChain &&
    !isMultiBranchIntent &&
    !isCrossAssetCompareIntent &&
    (resolvedIntent.flags.isPureUnleveragedClmmLp ||
      isPureUnleveragedClmmLp(prompt, resolvedIntent.params) ||
      isUnleveragedLpVsHodlPrompt(prompt, resolvedIntent.params));
  const effectiveLpRange = resolvedIntent.params.lpRange;
  const hasAsymmetricOverrides = Boolean(
    effectiveLpRange
      ? !effectiveLpRange.symmetric
      : overrides.rangeMinPct !== undefined &&
          overrides.rangeMaxPct !== undefined &&
          Math.abs(Math.abs(overrides.rangeMinPct) - Math.abs(overrides.rangeMaxPct)) >= 1,
  );
  const clmmRangeDesc = hasAsymmetricOverrides
    ? `asymmetric [-${effectiveLpRange?.lowerPct ?? Math.abs(overrides.rangeMinPct ?? 15)}% to +${effectiveLpRange?.upperPct ?? (overrides.rangeMaxPct ?? 15)}%] -> emit TWO sliders: lowerRangePct=${effectiveLpRange?.lowerPct ?? Math.abs(overrides.rangeMinPct ?? 15)} and upperRangePct=${effectiveLpRange?.upperPct ?? (overrides.rangeMaxPct ?? 15)}`
    : `±${effectiveLpRange?.upperPct ?? overrides.rangeMaxPct ?? 15}% (slider rangePct min=5 max=80)`;
  const clmmLpDirective = isClmmLpIntent
    ? `\n\n[CLMM LP VS HODL DIRECTIVE] The user asked for an UNLEVERAGED 1x concentrated CLMM LP + Impermanent Loss + Spot/HODL comparison (capital=${resolvedIntent.params.capital.resolvedUsd ?? overrides.capitalUsd ?? 5000}, range=${clmmRangeDesc}, horizon=${resolvedIntent.params.horizonDays ?? overrides.horizonDays ?? 30}d). You MUST emit 1 single kind="genui-app" node with action="${currentGraph.nodes.length > 0 ? "tail_chain" : "replace"}" — NEVER action="branch" and NEVER spawn clmm-monte-carlo/stress-hedge! STRICTLY FORBIDDEN: NEVER copy Kamino, borrow, leverage, LTV, collateral, debt, or liquidation templates! Use EXACT Uniswap V3 initial-inventory math (NEVER 100% SOL HODL for IL, which falsely gives positive IL!): pa = spotPrice * max(1 - lower/100, 0.05); pb = spotPrice * (1 + upper/100); unitVal0 = (sqrt(spotPrice) - sqrt(pa)) + spotPrice * (safeDiv(1, sqrt(spotPrice)) - safeDiv(1, sqrt(pb))); L = safeDiv(capitalUsd, max(unitVal0, 0.000001)); x0 = L * (safeDiv(1, sqrt(spotPrice)) - safeDiv(1, sqrt(pb))); y0 = L * (sqrt(spotPrice) - sqrt(pa)); hodlValueUsd = x0 * simPrice + y0; lpPosUsd piecewise exact V3; ilUsd = lpPosUsd - hodlValueUsd (MUST be 0 at 0% shock and strictly < 0 at all non-zero shocks!). NEVER use clamp(..., 1, 5) or min(..., 180) — use smooth monotonic anchored V3 saturation: rawConc = safeDiv(2, max(2 - sqrt(safeDiv(pa, spotPrice)) - sqrt(safeDiv(spotPrice, pb)), 0.04)); relMult = safeDiv(rawConc, 10.3787); anchoredBaseApr = if(baseAprPct <= 200, baseAprPct, 200 + safeDiv(40 * (baseAprPct - 200), 40 + (baseAprPct - 200))); effAprPct = safeDiv(260 * anchoredBaseApr * relMult, max((260 - anchoredBaseApr) + anchoredBaseApr * relMult, 0.01)). Give baseAprPct slider max >= defaultValue * 1.5! In any breakdown widget, ONLY include mutually exclusive components (e.g. SOL inventory + USDC inventory), NEVER include Net/LP ròng alongside LP fees! Write 100% of labels/titles/notes in the user's exact language (in VI use "So với Spot", never "Spot vs").`
    : "";

  const parsedStrategyContextJson =
    isMultiProtocolChain || isMultiBranchIntent || isCrossAssetCompareIntent
      ? buildParsedStrategyContextBlock(resolvedIntent, activePoolMeta)
      : "";
  const hasMultiBranchPortfolioLegs =
    resolvedIntent.params.allocationLegs.length >= 2 ||
    resolvedIntent.params.protocolSteps.some((s) => s.protocol === "reserve" || s.action === "hold");
  const multiBranchChainNote = hasMultiBranchPortfolioLegs
    ? `\n6. MULTI-BRANCH PORTFOLIO SPLIT: When principal is USD/USDC with multiple wallet branches (e.g. 50% Jito→Kamino→Orca / 30% PAXG / 20% Reserve USDC), use capitalUsd slider as total equity, branch weight sliders summing <=100% (normalize by max(100, weightSum)), keep explicit swapPct slider, wire PAXG & Reserve USDC directly from "wallet_root" (fundingSource:"wallet", NEVER from Kamino borrow), emit protocol:"reserve",action:"hold" for USDC reserve and protocol:"kamino",action:"repay" with executionEdges kind:"conditional" for drop-triggered repayment, and compute netPnlUsd = totalEquityUsd - capitalUsd across ALL branches.`
    : "";
  const multiProtocolChainDirective = isMultiProtocolChain
    ? `\n\n[PARSED STRATEGY CONTEXT]\n${parsedStrategyContextJson}\n\n[MULTI-PROTOCOL CHAIN DIRECTIVE] The user requested a linked multi-protocol Solana DeFi chain. Emit ONE single unified "genui-app" node with action="${currentGraph.nodes.length > 0 ? "tail_chain" : "replace"}" (NEVER action="branch", and NEVER emit a separate "execution-flow" node!). STRICT MODEL CONTRACT:
1. PRINCIPAL & ISOLATED COLLATERAL: If principal is token-denominated (e.g. 100 SOL), make a token-quantity slider (solQty=100, unit:"SOL") — NEVER treat 100 SOL as $100 USD! Compute initialCollateralUsd = solQty * spotPrice; jitoGrowth = 1 + (stakeApyPct / 100) * (holdDays / 365); simPrice = spotPrice * max(1 + shockPct / 100, 0.05); collateralValUsd = solQty * jitoGrowth * simPrice; stakingYieldUsd = solQty * (jitoGrowth - 1) * simPrice.
2. BORROW & STRICT ISOLATION (default liqThresholdPct = 80, configurable 65–88): Fix borrowUsd AT ENTRY (borrowUsd = initialCollateralUsd * (ltvPct / 100) — NEVER scale borrowUsd by simPrice!). borrowCostUsd = borrowUsd * (borrowAprPct / 100) * (holdDays / 365); totalDebtUsd = borrowUsd + borrowCostUsd; healthFactor = if(totalDebtUsd > 0.01, safeDiv(collateralValUsd * (liqThresholdPct / 100), totalDebtUsd), 99); liquidationPrice = if(totalDebtUsd > 0.01, safeDiv(totalDebtUsd, max(solQty * jitoGrowth * (liqThresholdPct / 100), 0.000001)), 0); liqPenaltyUsd = if(healthFactor < 1, min(collateralValUsd, totalDebtUsd * 0.05), 0); kaminoNetEquityUsd = max(collateralValUsd - totalDebtUsd - liqPenaltyUsd, 0). NEVER add LP position or unearned fees into Kamino collateral!
3. BORROWED SWAP + EXACT V3 CLMM LP & ZERO EQUITY DOUBLE-COUNT: Fund LP from borrowUsd (NOT initialCollateralUsd). Compute exact V3 bounds: pa = spotPrice * max(1 - lower/100, 0.05); pb = spotPrice * (1 + upper/100); sqrtP0 = sqrt(max(spotPrice, 0.000001)); sqrtPa = sqrt(max(pa, 0.000001)); sqrtPb = sqrt(max(pb, 0.000001)); unitBase0 = max(safeDiv(1, sqrtP0) - safeDiv(1, sqrtPb), 0.000001); unitQuote0 = max(sqrtP0 - sqrtPa, 0.000001); unitVal0 = max(unitQuote0 + spotPrice * unitBase0, 0.000001); wBase = clamp(safeDiv(spotPrice * unitBase0, unitVal0), 0.05, 0.95); swapToBaseUsd = borrowUsd * (swapPct / 100); usdcKeptUsd = max(borrowUsd - swapToBaseUsd, 0); lpPrincipalUsd = min(safeDiv(swapToBaseUsd, wBase), safeDiv(usdcKeptUsd, max(1 - wBase, 0.05))); liqL = safeDiv(lpPrincipalUsd, unitVal0); lpPosUsd = if(simPrice <= pa, liqL * (safeDiv(1, sqrtPa) - safeDiv(1, sqrtPb)) * simPrice, if(simPrice >= pb, liqL * (sqrtPb - sqrtPa), liqL * (2 * sqrt(max(simPrice, 0.000001)) - sqrtPa - safeDiv(simPrice, sqrtPb)))); lpHodlUsd = liqL * (unitBase0 * simPrice + unitQuote0); ilUsd = if(abs(shockPct) < 0.0001, 0, min(lpPosUsd - lpHodlUsd, 0)) (guaranteed 0 at 0% shock and strictly < 0 at non-zero shocks!). Use smooth monotonic anchored V3 saturation: rawConc = safeDiv(2, max(2 - sqrt(safeDiv(pa, max(spotPrice, 0.000001))) - sqrt(safeDiv(spotPrice, max(pb, 0.000001))), 0.04)); relMult = safeDiv(rawConc, 10.3787); anchoredBaseApr = if(baseAprPct <= 200, baseAprPct, 200 + safeDiv(40 * (baseAprPct - 200), 40 + (baseAprPct - 200))); effAprPct = safeDiv(260 * anchoredBaseApr * relMult, max((260 - anchoredBaseApr) + anchoredBaseApr * relMult, 0.01)) (baseAprPct max >= defaultValue * 1.65) and 0% fees outside [pa, pb]. Compute netEquityUsd = max(collateralValUsd - totalDebtUsd - liqPenaltyUsd, 0) + lpPosUsd + residualUsd + lpFeesUsd and netPnlUsd = netEquityUsd - initialCollateralUsd — NEVER add borrowUsd as free profit! At 0% shock, netPnlUsd MUST equal stakingYieldUsd + lpFeesUsd - borrowCostUsd.
4. WIDGETS & EXACT SHOCK MATRIX: Include kpi-grid (Liquidation Price, Health Factor, Net PnL, Effective LP APR), Liquidation Alert (healthFactor < 1), scenario-table covering the EXACT requested shock range (e.g. [-30, -20, -15, -10, 0, 15, 30, 40]) with SOL Price, Health Factor, IL (%), Net PnL, and payoff chart! Write 100% of labels/titles/notes in the user's exact language (${resolvedIntent.locale.toUpperCase()}).
5. LINKED EXECUTION STEPS (genUiApp.executionSteps[]): MUST include ALL requested protocols in exact order (when Jito is requested, Step 1 MUST be protocol:"jito", action:"stake", inputSymbol:"SOL", outputSymbol:"jitoSOL" — NEVER skip Jito and start at Kamino!). Use fundingSource ("wallet"|"prior-step"|"borrowed"|"lp-prep"), dependsOnStepId, tokenAmountFormula/tokenAmountUnit (for SOL stake), collateralAmountFormula/collateralSymbol (for Kamino borrow: inputSymbol="jitoSOL", outputSymbol="USDC" — NEVER SOL->SOL!), feedsLpStepId on the Jupiter swap step, and secondaryInputSymbol="USDC" on the Orca/Raydium/Meteora LP step!${multiBranchChainNote}`
    : "";

  const crossAssetCompareDirective = isCrossAssetCompareIntent
    ? `\n\n[PARSED STRATEGY CONTEXT]\n${parsedStrategyContextJson}\n\n[CROSS-ASSET SPOT VS LP DIRECTIVE] The user is comparing Option A (100% Spot altcoin, e.g. WIF) head-to-head against Option B (100% unleveraged CLMM LP, e.g. SOL/USDC ±R% for D days) with capital=${resolvedIntent.params.capital.resolvedUsd ?? overrides.capitalUsd ?? 2500}. Emit ONE single "genui-app" node (action="${currentGraph.nodes.length > 0 ? "tail_chain" : "replace"}", NEVER action="branch"). STRICTLY FORBIDDEN: NEVER drop the compared Spot altcoin (e.g. WIF), and NEVER add Kamino, borrow, debt, LTV, or leverage! Model BOTH options cleanly in inputs, computed, KPIs (Expected 0% LP Yield, -30% Max Loss of Spot Altcoin, -30% Max Loss of LP, LP vs Altcoin Delta), dual-series payoff chart, scenario-table covering the exact requested shocks (including -30% and 0%), LP deposit split breakdown, and executionSteps[]. Use scale-invariant closed-form V3 CLMM math (IL(0%)=0, IL<=0 everywhere, 0% fees outside [pa, pb], calibrated baseAprPct default <= 120% with max >= 1.5*default). Write 100% of labels/titles in ${resolvedIntent.locale.toUpperCase()}.`
    : "";

  const multiBranchDirective = isMultiBranchIntent
    ? `\n\n[PARSED STRATEGY CONTEXT]\n${parsedStrategyContextJson}\n\n[BESPOKE MULTI-BRANCH SINGLE-SOURCE-OF-TRUTH DIRECTIVE] The user specified a custom UNLEVERAGED multi-branch portfolio allocation (capital=${resolvedIntent.params.capital.resolvedUsd ?? overrides.capitalUsd ?? 5000}). Do NOT force this into a 100% single-leg LP or leveraged borrow template! Emit ONE single "genui-app" node (action="${currentGraph.nodes.length > 0 ? "tail_chain" : "replace"}", NEVER action="branch", and NEVER emit a separate "execution-flow" tab!). STRICTLY FORBIDDEN when no borrow/leverage is requested: NEVER add borrow, leverage, LTV, debt, Health Factor, or liquidation price! If the user asks to SUPPLY USDC on Kamino for yield (e.g. 7%/yr), model positive lending interest kaminoInterestUsd = usdcCapUsd * (kaminoSupplyAprPct / 100) * (horizonDays / 365) and emit executionStep { protocol:"kamino", action:"supply", inputSymbol:"USDC", outputSymbol:"kUSDC" } — ZERO debt, ZERO borrow! Model EVERY requested asset/branch (e.g. LP SOL/USDC, Spot JUP, Kamino USDC) with exact live sliders (capitalUsd, branch weight sliders conserving <= 100%, lowerRangePct/upperRangePct or rangePct, stopLossPct/takeProfitPct with clamped payoff max(-stopLossPct/100, min(takeProfitPct/100, shockPct/100)), kaminoSupplyAprPct, horizonDays, baseAprPct <= 120% default with max >= 1.5*default, shockPct). Cover the exact requested shock bounds in scenario-table and include 100% Spot benchmark comparison if requested. Populate genUiApp.executionSteps[] for EVERY branch with conditionFormula ("<legUsd> >= 1"), feedsLpStepId on the LP prep swap, and exact V3 piecewise CLMM math (IL(0%)=0, IL<=0 everywhere, 0% fees outside [pa, pb]). Write 100% of labels/titles in ${resolvedIntent.locale.toUpperCase()}.`
    : "";

  const isMultiStepFlowIntent =
    !isGenUiEditIntent &&
    !isMultiBranchIntent &&
    !isCrossAssetCompareIntent &&
    !isMultiProtocolChain &&
    isMultiStepExecutionPrompt(prompt);
  const multiStepFlowDirective = isMultiStepFlowIntent
    ? `\n\n[UNIFIED EXECUTION FLOW DIRECTIVE] The user asked for a strategy + on-chain execution pipeline. Emit ONE math-verified "genui-app" node WITH genUiApp.executionSteps[] populated using AST formulas referencing your inputs/computed vars (NEVER emit a separate redundant "execution-flow" tab alongside "genui-app" — Stage 2 "2. Quy trình" renders directly from genUiApp.executionSteps!). Include conditionFormula on every branch step so 0% weights auto-hide, use exact V3 lpBaseWeight with feedsLpStepId for any 2-asset LP prep swap, and use protocol:"reserve", action:"hold" for USDC cash buffers.`
    : "";

  const defaultCapitalUsd =
    resolvedIntent.params.capital.resolvedUsd ?? overrides.capitalUsd;

  const preGroundedPool = runner.evidence.primaryPool ?? activePoolMeta ?? null;
  const preGroundedEvidenceBlock =
    runner.evidence.risk || runner.evidence.jupiter
      ? `\n\n[PRE-GROUNDED LIVE VERDICT EVIDENCE]\n${JSON.stringify({
          pool: preGroundedPool
            ? {
                address: preGroundedPool.address,
                baseSymbol: preGroundedPool.baseSymbol,
                quoteSymbol: preGroundedPool.quoteSymbol,
                baseMint: preGroundedPool.baseMint,
                priceUsd: preGroundedPool.priceUsd,
                reserveUsd: Math.round(preGroundedPool.reserveUsd),
                feeTierBps: preGroundedPool.feeTierBps,
              }
            : null,
          liveJupiterQuote: runner.evidence.jupiter?.quote
            ? {
                source: runner.evidence.jupiter.quote.source,
                amountUsd: runner.evidence.jupiter.quote.amountUsd,
                priceImpactPct: runner.evidence.jupiter.quote.jupiterPriceImpactPct,
                singlePoolImpactPct: runner.evidence.jupiter.quote.singlePoolImpactPct,
              }
            : null,
          preTradeVerdict: buildVerdictChecklistFromEvidence(
            runner.evidence,
            preGroundedPool,
            defaultCapitalUsd ?? runner.evidence.jupiter?.quote.amountUsd ?? 2_000,
            resolvedStopLossPct,
          ),
        })}`
      : "";

  const strictLocaleDirective =
    resolvedIntent.locale === "en"
      ? `\n\n[STRICT OUTPUT LANGUAGE: ENGLISH] The active UI locale is EN and the user prompt is in English. Write 100% of "reply", "followUpPrompts", node titles, badge, subtitle, input labels, widget titles/labels/messages, and executionSteps in English ONLY — NEVER reply in Vietnamese or include Vietnamese diacritics!`
      : `\n\n[STRICT OUTPUT LANGUAGE: VIETNAMESE] Respond in natural Vietnamese for "reply", "followUpPrompts", labels, titles, and messages.`;

  const sessionBlock = sessionSummary ? `${sessionSummary}\n\n` : "";
  const messages: ChatMessage[] = [
    { role: "system", content: PLANNER_SYSTEM_PROMPT },
    ...recentHistory,
    {
      role: "user",
      content: `${sessionBlock}Current Whiteboard State:\n${JSON.stringify(boardSummary)}\n\nUser Prompt: ${prompt}${strictLocaleDirective}${preGroundedEvidenceBlock}${genUiEditDirective}${quickVerdictDirective}${clmmLpDirective}${crossAssetCompareDirective}${multiProtocolChainDirective}${multiBranchDirective}${multiStepFlowDirective}`,
    },
  ];

  const pinnedAsksNewLiveTokenData = Boolean(
    pinnedTarget &&
      /(?:lấy\s*giá|giá\s*(?:mới|thật|hiện\s*tại|live)|fetch|live\s*(?:price|data|tvl|slippage|quote)|check\s*jupiter|tìm\s*pool|switch\s*token|đổi\s*(?:sang\s*)?token)/i.test(
        prompt,
      ),
  );
  const isPinnedInPlaceEdit = Boolean(
    pinnedTarget && activeGenUiTarget && !pinnedAsksNewLiveTokenData,
  );

  const targetSymUpper = resolvedIntent.primarySymbol?.toUpperCase() ?? null;
  const hasLiveMountedPrimaryPool =
    isPinnedInPlaceEdit ||
    (Boolean(activePoolMeta && activePoolMeta.priceUsd > 0) &&
      (!targetSymUpper ||
        activePoolMeta!.baseSymbol.toUpperCase() === targetSymUpper ||
        (targetSymUpper === "JITOSOL" && activePoolMeta!.baseSymbol.toUpperCase() === "SOL")));

  let llmCallsUsed = 0;
  let toolRoundsUsed = 0;
  let toolNudgedOnce = false;
  let auditRepairRoundsUsed = 0;
  let prevHardErrorCount = Number.POSITIVE_INFINITY;
  let prevSemanticRatio = -1;
  let repaired = false;
  let bestPlan: LlmActionPlan | null = null;
  let bestMathAudit: GenUiMathAudit | null = null;
  let bestSemantic: SemanticFidelityResult | null = null;
  let bestHardErrorCount = Number.POSITIVE_INFINITY;
  let bestSoftWarningCount = Number.POSITIVE_INFINITY;
  let failureReason: LlmPlannerFailureReason | undefined;
  let failureDetails: string[] = [];
  const usageTracker: { current: LlmUsageTelemetry | null } = { current: null };

  // Preserve DeepSeek KV-cache prefix across multi-turn calls:
  // keep `tools` presence identical across Call 1..N (switching `tool_choice` to "none" on JSON/repair turns
  // instead of dropping `tools`, which otherwise invalidates DeepSeek's cached prompt prefix!).
  const sessionIncludesTools = !isGenUiEditIntent || pinnedAsksNewLiveTokenData;

  const invokeLlm = async (opts: {
    includeTools: boolean;
    toolChoice?: "auto" | "none";
    forceJsonFormat?: boolean;
    timeoutMs?: number;
  }): Promise<DeepSeekCompletionResult | null> => {
    if (signal?.aborted) {
      return {
        content: null,
        toolCalls: [],
        finishReason: null,
        usage: null,
        errorKind: "timeout",
        errorMessage: "Request aborted",
      };
    }
    if (llmCallsUsed >= MAX_LLM_CALLS_PER_TURN) return null;
    llmCallsUsed += 1;
    const res = await callDeepSeekCompletion({
      baseUrl,
      apiKey,
      model,
      isThinkingDisabled,
      messages,
      includeTools: opts.includeTools,
      toolChoice: opts.toolChoice,
      forceJsonFormat: opts.forceJsonFormat,
      timeoutMs: opts.timeoutMs,
      signal,
    });
    usageTracker.current = mergeLlmUsage(usageTracker.current, res.usage);
    return res;
  };

  while (llmCallsUsed < MAX_LLM_CALLS_PER_TURN) {
    if (signal?.aborted) {
      failureReason = "timeout";
      failureDetails = ["Request aborted or deadline exceeded"];
      break;
    }
    const isLastBudgetCall = llmCallsUsed === MAX_LLM_CALLS_PER_TURN - 1;
    const isRepairTurn = bestPlan !== null || failureReason !== undefined;
    // Allow tools on Turn 1, plus one follow-up verification round ONLY for Quick Verdict discovery
    // (when Turn 1 only ran search_coingecko_pools and still needs risk + Jupiter telemetry).
    const needsFollowUpVerificationTools =
      isQuickVerdictIntent &&
      toolRoundsUsed === 1 &&
      runner.evidence.primaryPool !== null &&
      !runner.evidence.risk &&
      !runner.evidence.jupiter;
    const allowToolsThisCall =
      sessionIncludesTools &&
      !isLastBudgetCall &&
      !isRepairTurn &&
      (toolRoundsUsed === 0 || needsFollowUpVerificationTools);
    const completion = await invokeLlm({
      includeTools: sessionIncludesTools,
      toolChoice: allowToolsThisCall ? "auto" : "none",
      forceJsonFormat: !allowToolsThisCall,
      timeoutMs: isRepairTurn ? 18_000 : 22_000,
    });

    if (!completion) break;
    if (completion.errorKind) {
      failureReason = completion.errorKind;
      if (completion.errorMessage) failureDetails = [completion.errorMessage];
      break;
    }

    if (completion.toolCalls.length > 0 && allowToolsThisCall) {
      toolRoundsUsed += 1;
      messages.push({
        role: "assistant",
        content: completion.content ?? "",
        tool_calls: completion.toolCalls,
      });

      // Execute pool discovery calls first when batched with dependent risk/Jupiter/OHLCV calls
      // so runner.evidence.primaryPool (baseMint, address, reserveUsd) is grounded before dependent tools run.
      const poolSearchCalls = completion.toolCalls.filter(
        (tc) => tc.function.name === "search_coingecko_pools",
      );
      const dependentCalls = completion.toolCalls.filter(
        (tc) => tc.function.name !== "search_coingecko_pools",
      );
      const resultById = new Map<string, Record<string, unknown>>();
      if (poolSearchCalls.length > 0) {
        const searchResults = await Promise.all(
          poolSearchCalls.map(async (tc) => ({
            id: tc.id,
            result: await executeToolCall(runner, tc, { defaultCapitalUsd }),
          })),
        );
        for (const sr of searchResults) resultById.set(sr.id, sr.result);
      }
      if (dependentCalls.length > 0) {
        const depResults = await Promise.all(
          dependentCalls.map(async (tc) => ({
            id: tc.id,
            result: await executeToolCall(runner, tc, { defaultCapitalUsd }),
          })),
        );
        for (const dr of depResults) resultById.set(dr.id, dr.result);
      }

      // Unify preTradeVerdict across parallel inspect_token_and_onchain_risk + check_jupiter_execution
      // results once both tools have settled so the LLM never receives conflicting slippage / warn counts.
      if (runner.evidence.risk || runner.evidence.jupiter) {
        const unifiedPool = runner.evidence.primaryPool ?? activePoolMeta ?? null;
        const unifiedAmount =
          defaultCapitalUsd ?? runner.evidence.jupiter?.quote.amountUsd ?? 2_000;
        const unifiedVerdict = buildVerdictChecklistFromEvidence(
          runner.evidence,
          unifiedPool,
          unifiedAmount,
          resolvedStopLossPct,
        );
        for (const tc of completion.toolCalls) {
          if (
            tc.function.name === "inspect_token_and_onchain_risk" ||
            tc.function.name === "check_jupiter_execution"
          ) {
            const r = resultById.get(tc.id);
            if (r && "preTradeVerdict" in r) {
              resultById.set(tc.id, { ...r, preTradeVerdict: unifiedVerdict });
            }
          }
        }
      }

      for (const tc of completion.toolCalls) {
        messages.push({
          role: "tool",
          tool_call_id: tc.id,
          content: JSON.stringify(resultById.get(tc.id) ?? {}),
        });
      }

      // Refresh intentCtx valuation if tools fetched a fresher pool spotPrice
      const freshPool = runner.evidence.primaryPool ?? activePoolMeta;
      if (freshPool?.baseSymbol && freshPool.priceUsd > 0) {
        resolvedIntent = resolveIntentWithMarketPrices(resolvedIntent, {
          ...initialPriceMap,
          [freshPool.baseSymbol.toUpperCase()]: freshPool.priceUsd,
        });
      }
      continue;
    }

    const wasTruncated = completion.finishReason === "length";
    const preParsed = completion.content ? extractJsonObject(completion.content) : null;
    const preValidated = LlmActionPlanSchema.safeParse(preParsed);

    const isDirectInPlaceGenUiEdit =
      isPinnedInPlaceEdit ||
      (preValidated.success &&
        preValidated.data.action === "update_genui" &&
        boardSummary.activeGenUiApps.length > 0 &&
        Boolean(activePoolMeta));

    const isPureCapital =
      currentGraph.nodes.length > 0 &&
      Object.keys(overrides).length > 0 &&
      /^(đổi|tăng|giảm|chỉnh|set|change|update)\s+(vốn|capital|size)/i.test(
        prompt.trim().toLowerCase(),
      );

    // Only force a live tool call ONCE if NO mounted live primary pool is already available in context!
    // Prevents wasting multiple LLM calls if the model already emitted a valid JSON plan.
    if (
      sessionIncludesTools &&
      !toolNudgedOnce &&
      runner.trace.length === 0 &&
      !hasLiveMountedPrimaryPool &&
      !isPureCapital &&
      !isDirectInPlaceGenUiEdit &&
      llmCallsUsed < MAX_LLM_CALLS_PER_TURN - 1
    ) {
      toolNudgedOnce = true;
      messages.push({
        role: "assistant",
        content: completion.content ?? "",
      });
      messages.push({
        role: "user",
        content:
          "You have not read live data yet. Call the appropriate live data tool(s) (search_coingecko_pools / inspect_token_and_onchain_risk / check_jupiter_execution / analyze_ohlcv_volatility_90d / compute_quant_math) in parallel first before emitting your final JSON plan.",
      });
      continue;
    }

    if (!preValidated.success) {
      // If a repair turn fails JSON/schema parsing while we already have an audited candidate plan
      // (either 0 hard errors, or after already spending an audit repair round), stop early instead
      // of burning another LLM call and preserve the best candidate's true audit diagnostics.
      if (bestPlan !== null && (bestHardErrorCount === 0 || auditRepairRoundsUsed > 0)) {
        failureReason =
          bestHardErrorCount > 0
            ? "math_audit_failed"
            : bestSemantic?.status === "mismatch"
              ? "semantic_fidelity_failed"
              : undefined;
        failureDetails =
          bestHardErrorCount > 0
            ? (bestMathAudit?.hardErrors ?? bestMathAudit?.issues ?? []).slice(0, 10)
            : (bestSemantic?.issues ?? []).slice(0, 10);
        break;
      }

      if (wasTruncated) {
        failureReason = "truncated";
        failureDetails = ["LLM JSON output hit max_tokens length limit"];
      } else if (preParsed === null) {
        failureReason = "json_parse";
        failureDetails = ["Failed to extract valid JSON object from LLM response"];
      } else {
        failureReason = "schema_invalid";
        failureDetails = preValidated.error.issues
          .slice(0, 8)
          .map((iss) => `${iss.path.join(".") || "root"}: ${iss.message}`);
      }

      if (llmCallsUsed < MAX_LLM_CALLS_PER_TURN) {
        messages.push({
          role: "assistant",
          content: (completion.content ?? "").slice(0, 10_000),
        });
        const diagnosticLines =
          failureDetails.length > 0
            ? `\nIssues:\n- ${failureDetails.join("\n- ")}`
            : "";
        const truncationHint = wasTruncated
          ? "\nTruncated at token limit: keep labels/notes concise."
          : "";
        messages.push({
          role: "user",
          content:
            `Schema/JSON error.${diagnosticLines}${truncationHint}\n` +
            `Return ONLY a valid LlmActionPlan JSON object (action, reply, newNodes, followUpPrompts). ` +
            `Keep "reply" strictly trader-facing (1–2 crisp sentences in the user's language) — NEVER write repair notes or internal field names (e.g. "Đã sửa:", "Fixed:", feedsLpStepId, fundingSource, JSON, Zod) in "reply"!`,
        });
        continue;
      }
      break;
    }

    const candidatePlan = preValidated.data;
    if (pinnedTarget && activeGenUiTarget && candidatePlan.action === "update_genui") {
      candidatePlan.targetNodeId = activeGenUiTarget.id;
    }

    // Routing & unrequested-leverage guard inside budget so misrouted or Kamino-hallucinated plans get repaired
    const misroutedGenUiEdit =
      isGenUiEditIntent &&
      activeGenUiTarget &&
      (candidatePlan.action !== "update_genui" ||
        !candidatePlan.newNodes.some((n) => n.kind === "genui-app"));
    const misroutedStrategyAsBranch =
      (isMultiProtocolChain ||
        isMultiBranchIntent ||
        isCrossAssetCompareIntent ||
        isClmmLpIntent) &&
      (candidatePlan.action === "branch" ||
        !candidatePlan.newNodes.some((n) => n.kind === "genui-app"));
    const allowKaminoSupply =
      resolvedIntent.params.protocolSteps.some(
        (s) => s.protocol === "kamino" && s.action === "supply",
      ) ||
      (!resolvedIntent.flags.hasLeverageOrBorrow && /\bkamino\b/i.test(prompt));
    const existingTargetHasLeverage = Boolean(
      targetExistingGenUiNode?.genUiApp &&
        hasUnrequestedLeverageHallucination(
          {
            action: "update_genui",
            reply: "existing",
            newNodes: [
              {
                kind: "genui-app",
                title: targetExistingGenUiNode.title,
                genUiApp: targetExistingGenUiNode.genUiApp,
              },
            ],
          },
          { allowKaminoSupply: false },
        ),
    );
    const isExplicitlyUnleveragedPrompt =
      resolvedIntent.params.explicitNoLeverage === true ||
      resolvedIntent.params.protocolSteps.some((s) => s.action === "supply");
    const hallucinatedKaminoOnUnleveragedLp =
      !resolvedIntent.flags.hasLeverageOrBorrow &&
      !resolvedIntent.params.lending &&
      (isExplicitlyUnleveragedPrompt ||
        isClmmLpIntent ||
        isMultiBranchIntent ||
        isCrossAssetCompareIntent ||
        (hasPinnedTarget && !existingTargetHasLeverage)) &&
      hasUnrequestedLeverageHallucination(candidatePlan, { allowKaminoSupply });

    if (
      (misroutedGenUiEdit || misroutedStrategyAsBranch || hallucinatedKaminoOnUnleveragedLp) &&
      llmCallsUsed < MAX_LLM_CALLS_PER_TURN
    ) {
      failureReason = hallucinatedKaminoOnUnleveragedLp
        ? "semantic_fidelity_failed"
        : "routing_rejected";
      failureDetails = [
        misroutedGenUiEdit
          ? `Expected action="update_genui" targeting "${activeGenUiTarget?.id}"`
          : hallucinatedKaminoOnUnleveragedLp
            ? allowKaminoSupply
              ? "Unleveraged prompt must NOT include borrow, LTV, debt, collateral, leverage, or liquidation (use Kamino action:\"supply\" yield only)"
              : "Unleveraged prompt must NOT include Kamino, borrow, LTV, collateral, debt, or leverage templates"
            : `Expected single unified "genui-app" node (got action="${candidatePlan.action}", kinds=[${candidatePlan.newNodes.map((n) => n.kind).join(",")}])`,
      ];
      messages.push({
        role: "assistant",
        content: JSON.stringify(candidatePlan).slice(0, 10_000),
      });
      messages.push({
        role: "user",
        content: misroutedGenUiEdit && activeGenUiTarget
          ? `ROUTING CORRECTION: The user asked to modify the existing GenUI Micro-App "${activeGenUiTarget.title}" (id: "${activeGenUiTarget.id}"). ` +
            `Do NOT emit "${candidatePlan.newNodes[0]?.kind ?? candidatePlan.action}". ` +
            `Return ONLY valid JSON with action="update_genui", targetNodeId="${activeGenUiTarget.id}", and newNodes=[{ kind: "genui-app", title: "...", genUiApp: { ...COMPLETE updated spec incorporating the requested change... } }]. ` +
            `Keep "reply" strictly trader-facing — NEVER write "Đã sửa:", "Fixed:", or internal field names in "reply".`
          : hallucinatedKaminoOnUnleveragedLp
            ? (hasPinnedTarget && activeGenUiTarget
                ? `MODEL CORRECTION: This pinned surgical edit targets an UNLEVERAGED Micro-App ("${activeGenUiTarget.title}", id: "${activeGenUiTarget.id}") — NEVER introduce Kamino, borrow, leverage, LTV, collateral, debt, Health Factor, or liquidation! Return action="update_genui", targetNodeId="${activeGenUiTarget.id}", modifying ONLY the pinned element while preserving all other inputs, computed formulas, widgets, and executionSteps verbatim. `
                : allowKaminoSupply
                  ? `MODEL CORRECTION: The user asked for an UNLEVERAGED strategy — NEVER emit borrow, leverage, LTV, collateral, debt, Health Factor, or liquidation inputs/formulas/steps! Model Kamino strictly as lending SUPPLY yield (action:"supply", USDC -> kUSDC, zero debt) alongside every requested asset/branch. `
                  : `MODEL CORRECTION: The user asked for an UNLEVERAGED strategy — NEVER emit Kamino, borrow, leverage, LTV, collateral, debt, Health Factor, or liquidation inputs/formulas/steps! Rebuild ONE pure 1x unleveraged "genui-app" honoring every requested asset, range (${clmmRangeDesc}), capital, and horizon. `) +
              `Keep "reply" strictly trader-facing — NEVER write "Đã sửa:", "Fixed:", or internal field names in "reply". Return ONLY valid JSON.`
            : `ROUTING CORRECTION: Do NOT use action="${candidatePlan.action}" or omit kind="genui-app". ` +
              `Emit ONE unified kind="genui-app" node (action="${currentGraph.nodes.length > 0 ? "tail_chain" : "replace"}") with all requested protocols, inputs, formulas, widgets, and executionSteps[]. ` +
              `Keep "reply" strictly trader-facing — NEVER write "Đã sửa:", "Fixed:", or internal field names in "reply". Return ONLY valid JSON.`,
      });
      repaired = true;
      continue;
    }

    // Run Breakdown Sanitization + 5-stage AST Math Verifier + 5-check Semantic Fidelity Verifier
    const targetNodePool =
      targetExistingGenUiNode?.poolAddress
        ? resolvedBoardPools.find((p) => p.address === targetExistingGenUiNode.poolAddress) ?? null
        : null;
    const evalPool =
      (hasPinnedTarget ? targetNodePool : null) ??
      runner.evidence.primaryPool ??
      activePoolMeta ??
      null;
    const expectedSlippagePct =
      runner.evidence.jupiter?.quote !== undefined
        ? Number.isFinite(runner.evidence.jupiter.quote.jupiterPriceImpactPct)
          ? runner.evidence.jupiter.quote.jupiterPriceImpactPct
          : runner.evidence.jupiter.quote.priceImpactPct
        : null;
    const isRepairPass = bestPlan !== null || repaired;
    const audit = auditPlanGenUiNodes({
      plan: candidatePlan,
      intentCtx: resolvedIntent,
      pool: evalPool,
      expectedSlippagePct,
      repaired: isRepairPass,
      runner,
      existingTargetSpec: targetExistingGenUiNode?.genUiApp ?? null,
      isPinnedSurgicalEdit: hasPinnedTarget,
    });

    const isImprovement =
      bestPlan === null ||
      isAuditCandidateBetter(
        {
          hardErrorCount: audit.hardErrors.length,
          softWarningCount: audit.softWarnings.length,
          semantic: audit.primarySemantic,
        },
        {
          hardErrorCount: bestHardErrorCount,
          softWarningCount: bestSoftWarningCount,
          semantic: bestSemantic,
        },
      );

    if (isImprovement) {
      if (bestPlan !== null) repaired = true;
      bestPlan = candidatePlan;
      bestMathAudit = audit.primaryAudit;
      bestSemantic = audit.primarySemantic;
      bestHardErrorCount = audit.hardErrors.length;
      bestSoftWarningCount = audit.softWarnings.length;
    }

    const currentSemanticRatio = semanticFidelityRatio(audit.primarySemantic);
    const hasZeroHardErrors = audit.hardErrors.length === 0;
    const isSemanticMismatch = audit.primarySemantic?.status === "mismatch";

    // Early stop 1: Clean pass — zero hard errors and no semantic mismatch (softWarnings alone never trigger retry!)
    if (!audit.hasGenUiNodes || (hasZeroHardErrors && !isSemanticMismatch)) {
      failureReason = undefined;
      failureDetails = [];
      break;
    }

    // Early stop 2: After a repair attempt, stop immediately if hard errors did NOT decrease
    // (including regressions from 0 -> >0) or if hard errors are already clean — avoids burning 4 LLM calls needlessly.
    if (auditRepairRoundsUsed > 0) {
      const hardErrorsDidNotDrop =
        audit.hardErrors.length > 0 && audit.hardErrors.length >= prevHardErrorCount;
      const semanticDidNotImproveWhenClean =
        prevHardErrorCount === 0 &&
        hasZeroHardErrors &&
        currentSemanticRatio <= prevSemanticRatio + 1e-9;
      if (
        hardErrorsDidNotDrop ||
        semanticDidNotImproveWhenClean ||
        hasZeroHardErrors ||
        bestHardErrorCount === 0
      ) {
        failureReason =
          bestHardErrorCount > 0
            ? "math_audit_failed"
            : bestSemantic?.status === "mismatch"
              ? "semantic_fidelity_failed"
              : undefined;
        failureDetails =
          bestHardErrorCount > 0
            ? (bestMathAudit?.hardErrors ?? bestMathAudit?.issues ?? audit.hardErrors).slice(0, 10)
            : (bestSemantic?.issues ?? audit.semanticErrors).slice(0, 10);
        break;
      }
    }

    failureReason =
      bestHardErrorCount > 0 ? "math_audit_failed" : "semantic_fidelity_failed";
    failureDetails =
      bestHardErrorCount > 0
        ? (bestMathAudit?.hardErrors ?? bestMathAudit?.issues ?? audit.allErrors).slice(0, 10)
        : (bestSemantic?.issues ?? audit.allErrors).slice(0, 10);

    if (llmCallsUsed < MAX_LLM_CALLS_PER_TURN) {
      prevHardErrorCount = audit.hardErrors.length;
      prevSemanticRatio = currentSemanticRatio;
      auditRepairRoundsUsed += 1;
      messages.push({
        role: "assistant",
        content: JSON.stringify(candidatePlan).slice(0, 10_000),
      });
      const mathBlock =
        audit.hardErrors.length > 0
          ? `AST hard math errors (MUST fix):\n- ${audit.hardErrors.join("\n- ")}\n`
          : "";
      const semanticBlock =
        audit.semanticErrors.length > 0
          ? `Semantic fidelity gaps:\n- ${audit.semanticErrors.join("\n- ")}\n`
          : "";
      const softBlock =
        audit.softWarnings.length > 0
          ? `Soft advisory warnings (optional polish while fixing):\n- ${audit.softWarnings.slice(0, 4).join("\n- ")}\n`
          : "";
      messages.push({
        role: "user",
        content: hasPinnedTarget
          ? `Fix ALL AST math verification errors in your surgical edit:\n${mathBlock}${semanticBlock}${softBlock}` +
            `Rules: keep action="update_genui" and targetNodeId="${activeGenUiTarget?.id ?? pinnedTarget?.nodeId ?? ""}"; preserve all unrelated inputs, computed formulas, widgets, and executionSteps verbatim; divide %-inputs by 100; guard divisions with safeDiv/max(d,1); ensure 0 NaN, 0 Infinity, IL <= 0. ` +
            `CRITICAL: "reply" is shown directly to the trader (1 crisp sentence in the user's language) — NEVER write repair notes ("Đã sửa:", "Fixed:", "Repaired:") or internal field names in "reply"! Return ONLY repaired JSON.`
          : `Fix ALL verification errors:\n${mathBlock}${semanticBlock}${softBlock}` +
            `Rules: divide %-inputs by 100; guard divisions with safeDiv/max(d,1); match requested shock range; no mixed USD/VND or Net double-count in breakdowns; smooth CLMM APR saturation (baseAprPct.max >= 1.5*default); include all requested protocols in executionSteps[] (never inputSymbol===outputSymbol); NEVER emit Kamino/leverage for unleveraged LP. ` +
            `CRITICAL: "reply" is shown directly to the trader — NEVER write repair notes ("Đã sửa:", "Fixed:", "Repaired:") or internal field names (feedsLpStepId, fundingSource, conditionFormula, dependsOnStepIds, executionEdges, branchGroup, loopIterations, sharePctFormula, conditionLabel, executionSteps, AST, Zod) in "reply"! Return ONLY repaired JSON.`,
      });
      repaired = true;
      continue;
    }

    break;
  }

  if (bestPlan) {
    const primaryGenUiNode = bestPlan.newNodes.find((n) => n.kind === "genui-app");
    bestPlan = {
      ...bestPlan,
      reply: sanitizeUserFacingReply(bestPlan.reply, {
        isVi: resolvedIntent.locale === "vi",
        fallbackTitle: primaryGenUiNode?.title,
        symbol:
          runner.evidence.primaryPool?.baseSymbol ??
          activePoolMeta?.baseSymbol ??
          resolvedIntent.primarySymbol ??
          "SOL",
      }),
    };
  }

  const finalUsage = usageTracker.current;

  return {
    plan: bestPlan,
    llmCallsUsed,
    repaired,
    mathAudit: bestMathAudit,
    semanticFidelity: bestSemantic,
    usage: finalUsage,
    ...(failureReason ? { failureReason } : {}),
    ...(failureDetails.length > 0 ? { failureDetails } : {}),
  };
}
