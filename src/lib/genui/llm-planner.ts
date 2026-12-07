import { isMultiStepExecutionPrompt } from "@/lib/execution-flow";
import {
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
  isGenUiModificationPrompt,
  isMultiBranchAllocationPrompt,
  isMultiProtocolChainPrompt,
  isQuickVerdictPrompt,
  isUnleveragedLpVsHodlPrompt,
  resolveIntentWithMarketPrices,
  type PromptIntentContext,
} from "./intent";
import { AGENT_TOOLS, type AgentToolRunner, executeToolCall } from "./tools";
import {
  LlmActionPlanSchema,
  type ChatMessage,
  type ConversationTurn,
  type ExtractedOverrides,
  type LlmActionPlan,
  type LlmPlannerFailureReason,
  type OpenAiToolCall,
  type SemanticFidelityResult,
} from "./types";

export const MAX_LLM_CALLS_PER_TURN = 4;

export interface LlmReActPlannerResult {
  plan: LlmActionPlan | null;
  llmCallsUsed: number;
  repaired: boolean;
  mathAudit: GenUiMathAudit | null;
  semanticFidelity?: SemanticFidelityResult | null;
  failureReason?: LlmPlannerFailureReason;
  failureDetails?: string[];
}

export interface DeepSeekCompletionResult {
  content: string | null;
  toolCalls: OpenAiToolCall[];
  finishReason?: string | null;
  errorKind?: "timeout" | "api_error";
  errorMessage?: string;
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
  forceJsonFormat?: boolean;
  timeoutMs?: number;
}): Promise<DeepSeekCompletionResult> {
  const {
    baseUrl,
    apiKey,
    model,
    isThinkingDisabled,
    messages,
    includeTools,
    forceJsonFormat,
    timeoutMs = 35_000,
  } = params;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const payload: Record<string, unknown> = {
      model,
      temperature: 0.15,
      max_tokens: 4096,
      messages,
      ...(includeTools ? { tools: AGENT_TOOLS, tool_choice: "auto" } : {}),
      ...(forceJsonFormat ? { response_format: { type: "json_object" } } : {}),
      ...(isThinkingDisabled ? { thinking: { type: "disabled" } } : {}),
    };

    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    if (!res.ok) {
      return {
        content: null,
        toolCalls: [],
        finishReason: null,
        errorKind: "api_error",
        errorMessage: `LLM HTTP ${res.status}`,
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
    };

    const choice = json?.choices?.[0];
    const msg = choice?.message;
    if (!msg) {
      return {
        content: null,
        toolCalls: [],
        finishReason: choice?.finish_reason ?? null,
        errorKind: "api_error",
        errorMessage: "Empty LLM completion choice",
      };
    }

    return {
      content: typeof msg.content === "string" ? msg.content : null,
      toolCalls: Array.isArray(msg.tool_calls) ? msg.tool_calls : [],
      finishReason: typeof choice?.finish_reason === "string" ? choice.finish_reason : null,
    };
  } catch (err) {
    const isAbort =
      err instanceof Error &&
      (err.name === "AbortError" || /abort/i.test(err.message));
    return {
      content: null,
      toolCalls: [],
      finishReason: null,
      errorKind: isAbort ? "timeout" : "api_error",
      errorMessage: err instanceof Error ? err.message : "LLM fetch failed",
    };
  } finally {
    clearTimeout(timer);
  }
}

function compactGenUiSpecForBoardSummary(spec: GenUiAppSpec): Record<string, unknown> {
  return {
    ...spec,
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

export function buildBoardSummary(params: {
  currentGraph: WhiteboardGraphState;
  effectivePoolAddr: string;
  activePoolMeta: SolanaPool | null;
  resolvedBoardPools: SolanaPool[];
}) {
  const { currentGraph, effectivePoolAddr, activePoolMeta, resolvedBoardPools } = params;
  const tailLeaf = getTailLeafNode(currentGraph, effectivePoolAddr);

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
    activeGenUiApps: currentGraph.nodes
      .filter(
        (n): n is WhiteboardNodeItem & { genUiApp: GenUiAppSpec } =>
          n.kind === "genui-app" && Boolean(n.genUiApp)
      )
      .slice(-2)
      .map((n) => ({
        id: n.id,
        title: n.title,
        poolAddress: n.poolAddress,
        spec: compactGenUiSpecForBoardSummary(n.genUiApp),
      })),
  };
}

export const PLANNER_SYSTEM_PROMPT = `You are DaNeon's Data-First Agentic Generative UI Planner & Dynamic Micro-App Builder for Solana DeFi & Quantitative Finance.
You MUST read REAL live market/on-chain data using your tools BEFORE deciding which whiteboard nodes to spawn. NEVER invent prices, TVL, risk scores, Token-2022 flags, or slippage!

AVAILABLE NODE KINDS (STRICT enum):
- "pool-root": Compact Live Mini-Chart Window Card with expand button (always first node on a new board)
- "safety-xray": Solana RPC Token-2022 bytecode (PermanentDelegate, TransferFee, Mint/Freeze auth), Top-10 holders & CoinGecko whale tape
- "jupiter-routing": Live Jupiter multi-hop quote vs single-pool AMM slippage & split clips
- "clmm-monte-carlo": 1,000-path Block Bootstrap Monte Carlo CLMM LP range, barrier touch & IL lab
- "rwa-basket": 90d multi-asset RWA (NVDAx/PAXG Gold/USDC) backtest, VaR/CVaR 95% & Pearson correlation
- "stress-hedge": SOL crash domino shockwave & PAXG/USDC hedge shield
- "whale-catalyst": Cross-Tab Intelligence (1280×680) — 48×15m live candlestick chart with Spike #1/#2/#3 pins, Top-3 net-accumulating whale wallets from real trade tape (with Solscan inspect), and synchronized verifiable catalyst timeline (X Live / CoinGecko / GT). Optional whaleConfig: { symbol?, poolAddress?, mint? }.
- "multi-compare": Instant 3-Chart Live Comparison Grid (1280×680) — side-by-side live ticking mini candlestick charts + sortable comparison matrix (Volume, TVL, Vol/TVL, RSI-14, Top-10 Holders, Token-2022/SPL & source provenance). Optional compareConfig: { symbols?: string[], preset?: "ai-meme" | "rwa" | "top", title?: string }.
- "genui-app": TRUE DYNAMIC GENERATIVE UI MICRO-APP — you synthesize a custom interactive calculator, safe formula engine, alerts, gauges, scenario stress tables & Recharts payoff curves tailored 100% to the user's bespoke scenario!
- "execution-flow": CONNECTED MULTI-STEP ON-CHAIN EXECUTION PIPELINE — links a GenUI Micro-App directly to live Solana Mainnet simulations across Solana RPC Audit, Jupiter v6, Orca Whirlpool, Raydium CLMM, Meteora DLMM, Kamino Lend & Jito Stake Pool (live-synced to the Micro-App's sliders!).
- "custom-calc": Legacy 3-slider solver (only if strictly matching simple goal-seek-lp / bag-recovery / rwa-weekend-arb; prefer "genui-app" for richer multi-constraint custom modeling!)

WHEN TO EMIT "genui-app" vs "multi-compare" / "whale-catalyst" vs STANDARD CARDS:
- Use kind="multi-compare" (with compareConfig: { symbols?: [...], preset?: "ai-meme" | "rwa" | "top", title?: "..." }) whenever the user asks to compare volume, holders, RSI-14, charts, or live metrics across 2–4 Solana tokens or top AI memecoins / RWA tokens (can be paired alongside "genui-app" if they also request custom modeling!).
- Use kind="whale-catalyst" (with whaleConfig: { symbol?, poolAddress?, mint? }) whenever the user asks which whale wallets are accumulating during candle spikes, or wants synchronized on-chain whale buying flow + verifiable catalyst timeline (can also be paired with "genui-app"!).
- ALWAYS use kind="genui-app" whenever the user asks ANY bespoke, multi-constraint, scenario-specific, or custom financial modeling question beyond a standard single-focus audit:
  1) Borrowing/leverage + LP yield + living expenses + liquidation price (e.g. Kamino/Marginfi borrow USDC against SOL, monthly withdrawal, VND conversion, 90d net PnL & liquidation alert)
  2) Multi-tranche DCA dip ladders (e.g. split $5,000 across 4 dip buy orders -5%/-10%/-15%/-20%, avg entry, recovery upside)
  3) Take-Profit / exit ladders (TP1/TP2/TP3 + moonbag)
  4) Custom goal-seeking, tax/slippage/fee deduction, breakeven/bag-recovery, custom PnL payoff tables or curves
  5) Connected Solana wallet portfolio stress-tests & yield/hedge allocation (when user submits real wallet balances -> build a Portfolio Stress & Yield Allocation Micro-App using their exact SOL & token balances, LP yield allocation, USDC/PAXG hedge shield, USD/VND scenario table, and drawdown chart!)
  6) Follow-up modifications to an existing Micro-App ("thêm thanh trượt...", "thêm thanh trượt phí trượt giá 0.5%", "thêm biến...", "thêm cột...", "thêm cảnh báo...", "đổi sang VND...", "sửa công thức...", "update micro-app...", "add slider...") -> WHENEVER currentBoard.activeGenUiApps is non-empty, you MUST emit action="update_genui" with targetNodeId pointing to currentBoard.activeGenUiApps[last].id and newNodes=[{ kind: "genui-app", ...COMPLETE evolved genUiApp spec... }]! NEVER spawn "jupiter-routing", "safety-xray", or "clmm-monte-carlo" when the user asks to add a slider/input/column/rule to an existing Micro-App (even if the slider is named "slippage" / "phí trượt giá"!).
  7) Short Pre-Trade Verdict / Entry-Safety questions ("Vào $2k con này an toàn không?", "Is $2k safe?", "Có nên mua?", "Max loss?") -> ALWAYS emit a concise, high-impact 3-slider Verdict Micro-App (ONLY 3 sliders: Position Size $, Stop Loss % default 20%, Take Profit % default 25% — NEVER bloated 6–7 slider forms!), EXACTLY ONE Verdict Alert Banner matching preTradeVerdict.level (🟢 AN TOÀN / 🟡 CẨN TRỌNG / 🔴 NGUY HIỂM — NEVER emit two contradicting alerts and NEVER add a redundant "gauge" score bar!), 4 clear KPIs (Max Loss at SL including REAL Jupiter slippage, Net Profit at TP, REAL Slippage Cost using min(entryUsd, entryUsd * (realJupiterImpactPct / 100)), R:R), 1 PnL Chart, and a compact 6-row Price Shock Table (-30%, -15%, -5%, 0%, +15%, +30% in USD & VND)!
  8) Unleveraged Concentrated CLMM LP / Impermanent Loss / HODL comparison prompts ("Mô phỏng cung cấp thanh khoản LP $5,000 vào pool SOL/USDC ±15% trong 30 ngày...", or asymmetric "-12% đến +18%") -> NEVER inject leverage, borrow APR, or LTV unless the user explicitly asked for leverage/borrowing! If the user gives an ASYMMETRIC price range (e.g. -12% đến +18%), emit TWO sliders (lowerRangePct default 12, upperRangePct default 18) instead of forcing one symmetric ±15% slider! Use exact closed-form Uniswap V3 / Orca Whirlpool piecewise inventory math (pa = spotPrice * max(1 - lowerRangePct/100, 0.05), pb = spotPrice * (1 + upperRangePct/100), virtual liquidity L, exact piecewise lpPosUsd, ilUsd = lpPosUsd - hodlValueUsd). NEVER clamp concentration flat at 5 or hard-cap APR with min(..., 180)! Instead use exact two-sided V3 concentration + smooth monotonic saturation: rawConc = safeDiv(2, max(2 - sqrt(safeDiv(pa, spotPrice)) - sqrt(safeDiv(spotPrice, pb)), 0.04)), relMult = safeDiv(rawConc, 10.3787), rawEffApr = baseAprPct * relMult, effAprPct = safeDiv(260 * rawEffApr, 260 + rawEffApr) so EVERY widening step of range sliders strictly reduces effAprPct and LP fees! Any live-derived APR slider (baseAprPct) MUST have max >= defaultValue * 1.5 (never pinned at 100%). Match 100% of labels/titles/notes to the user's language (VI or EN)!
  9) SINGLE SOURCE OF TRUTH EXECUTION PIPELINE ("executionSteps" INSIDE genUiApp — NEVER DUPLICATE TABS!):
     - Every "genui-app" tab ALREADY renders an embedded [1. Phân tích | 2. Quy trình] switcher directly from genUiApp.executionSteps!
     - THEREFORE, whenever you emit kind="genui-app" (including multi-branch allocations, Spot+LP+Hedge, multi-asset baskets, Kamino/Jito/Jupiter/Orca workflows), NEVER emit a separate companion "execution-flow" node in newNodes! Instead, populate genUiApp.executionSteps[] using the EXACT same inputs & computed variables as your KPIs/charts so Stage 1 (Analysis) and Stage 2 (Execution Pipeline) can NEVER contradict each other!
     - Each item in genUiApp.executionSteps:
       { "id": "step_spot", "protocol": "jupiter"|"orca"|"raydium"|"meteora"|"kamino"|"jito"|"reserve", "action": "swap"|"lp"|"borrow"|"stake"|"hold", "title": "...", "subtitle": "...", "inputSymbol": "USDC", "outputSymbol": "SOL", "amountFormula": "spotUsd", "rangeLowFormula"?: "lowerRangePct", "rangeHighFormula"?: "upperRangePct", "conditionFormula"?: "spotUsd >= 1", "feedsLpStepId"?: "step_lp", "poolAddress"?: "..." }
     - STRICT DEFI RULES FOR executionSteps:
       (a) CAPITAL CONSERVATION: Without borrowing/leverage, principal steps (excluding LP prep swaps marked with feedsLpStepId and sell-funded legs) MUST sum to <= 100% of total capital! For N-leg allocations, make N-1 weight sliders (e.g. leg1Pct, leg2Pct) and compute the final leg as max(0, 100 - leg1Pct - leg2Pct), OR normalize by totalW = max(leg1Pct + leg2Pct, 100) so sliders can NEVER exceed 100% of capital!
       (b) 2-ASSET CLMM LP PREP SWAP: For ANY 2-asset LP leg (lpCapitalUsd with bounds lowerRangePct/upperRangePct), compute exact V3 base weight:
           lpBaseWeight = safeDiv(1 - safeDiv(1, sqrt(1 + upperRangePct / 100)), max((1 - safeDiv(1, sqrt(1 + upperRangePct / 100))) + (1 - sqrt(max(1 - lowerRangePct / 100, 0.05))), 0.0001))
           lpBaseUsd = lpCapitalUsd * lpBaseWeight
           Emit BOTH: (1) Jupiter prep swap { id: "step_lp_prep", protocol: "jupiter", action: "swap", inputSymbol: "USDC", outputSymbol: "<BASE>", amountFormula: "lpBaseUsd", feedsLpStepId: "step_lp_deposit", conditionFormula: "lpBaseUsd >= 1" } AND (2) LP deposit { id: "step_lp_deposit", protocol: "orca"|"raydium"|"meteora", action: "lp", inputSymbol: "USDC", outputSymbol: "<BASE>", amountFormula: "lpCapitalUsd", rangeLowFormula: "lowerRangePct", rangeHighFormula: "upperRangePct", conditionFormula: "lpCapitalUsd >= 1" }. NEVER swap 100% of LP capital into token A!
       (c) CASH / USDC RESERVE LEG: For any USDC cash buffer leg, emit { protocol: "reserve", action: "hold", inputSymbol: "USDC", outputSymbol: "USDC", amountFormula: "usdcReserveUsd", conditionFormula: "usdcReserveUsd >= 1" }. NEVER emit action:"swap" from USDC to USDC!
       (d) LIVE HIDE AT 0%: ALWAYS attach conditionFormula (e.g. "legUsd >= 1") so dragging any branch weight slider to 0% automatically hides/skips that step!
- Keep using "safety-xray", "jupiter-routing", "clmm-monte-carlo", "rwa-basket", "stress-hedge" for standard single-focus CoinGecko/Solana audits (or chaining them alongside "genui-app"!).

DYNAMIC GENUI MICRO-APP SCHEMA (for kind="genui-app" -> newNodes[i].genUiApp):
Live market variables ALREADY in formula scope:
  spotPrice, price, tvl, reserveUsd, vol24h, feeBps, feeRate, baseApr, change24h, fdv, sigmaAnnual, high30d, low30d, usdToVnd (25400).
Allowed formula syntax (NO eval, NO Math.*, NO quotes, NO dots, NO semicolons):
  Operators: + - * / % ^  |  Compare: < <= > >= == !=  |  Logic: && || !  |  Ternary: cond ? a : b
  Functions: min, max, abs, sqrt, pow, round, floor, ceil, log, exp, clamp(x,lo,hi), if(c,a,b), pct(part,total), safeDiv(a,b)
Formats: "usd" | "usd_signed" | "pct" | "pct_signed" | "price" | "number" | "days" | "vnd"
Colors: "sky" | "emerald" | "rose" | "amber" | "violet"
Widgets (use 3-5 widgets: kpi-grid + alert/gauge + scenario-table + chart; 3-5 inputs; 3-6 computed vars; match user's language VI/EN for ALL labels!):
  - kpi-grid: { type:"kpi-grid", title?, items:[{ label, formula, format, positiveWhen?:"gt0"|"lt0"|"neutral", subtitle? }] }
  - alert: { type:"alert", conditionFormula, severity:"danger"|"warning"|"ok"|"info", title, message, metricFormula?, metricFormat? }
  - gauge: { type:"gauge", label, valueFormula, min, max, warnAt?, dangerAt?, invertDanger?, format, caption? }
  - scenario-table: { type:"scenario-table", title, rowVar, rowValues:number[], rowLabel?, rowLabelFormat?, columns:[{ label, formula, format, highlightNegative? }] }
  - chart: { type:"chart", title, chartType:"area"|"line"|"bar", xVar, xMinFormula?, xMaxFormula?, xMin?, xMax?, steps?, xLabel?, xFormat?, yFormat?, referenceXFormula?, referenceXLabel?, zeroLine?, series:[{ key, label, formula, color? }] }
  - breakdown: { type:"breakdown", title, items:[{ label, formula, format, color? }] }
CRITICAL FORMULA & UI HYGIENE RULES FOR GENUI-APP:
  1. TABLES & CHARTS: Every computed var runs in order AND automatically re-evaluates inside scenario-table rows (with rowVar bound) and chart points (with xVar bound). If you define a computed var with the SAME key as rowVar/xVar (e.g. { "key": "simPrice", "formula": "spotPrice" }), top-level KPIs use spotPrice with ZERO undefined-variable errors, while the table/chart sweeps simPrice and auto-recomputes all downstream computed vars!
  2. BREAKDOWN PURITY & ZERO DOUBLE-COUNTING: (a) NEVER mix USD ("usd"/"usd_signed") and VND ("vnd") inside the same "breakdown" widget. (b) NEVER mix projected future yield/fees/PnL ("Phí LP dự kiến", "Projected Gain", "LP ròng", "Net PnL") inside a 100% stacked Principal Capital Allocation breakdown ("Cấu phần vốn LP", "Budget Allocation") — every item in a capital allocation breakdown MUST be a mutually exclusive slice of initial principal summing strictly to 100% (e.g. SOL LP Deposit + USDC LP Deposit, or Spot Capital + LP Capital + USDC Shield). Show projected fees/PnL in KPI cards instead.
  3. SLIDER HEADROOM & PARAMETER-AGNOSTIC LABELS: Every live-derived rate slider (like baseAprPct) MUST have max >= defaultValue * 1.5 so it NEVER boots jammed at 100% of the track. NEVER hardcode mutable slider numbers (like "60% vốn", "Chỉ Spot 60%", "40% LP", "30 ngày") inside static subtitles, captions, or chart series labels! Use parameter-agnostic labels so labels stay accurate when users drag sliders!
  4. SLIDER STEP ALIGNMENT: Ensure (defaultValue - min) is an exact multiple of step (e.g. min=1, defaultValue=30, step=1; NOT min=7, defaultValue=30, step=7) so the browser range slider never snaps away from defaultValue! For ANY percentage slider (unit: "%"), ALWAYS use step: 1 (or step: 0.5 for fine APR/APY rates) — NEVER step: 5 or step: 10!
  5. ULTRA-CONCISE REPLY & ZERO PROSE-VS-KPI CONTRADICTIONS: Keep "reply" to **1–2 crisp sentences MAX** (under ~180 chars) stating ONLY the high-level verdict and action! NEVER dump a long paragraph listing every on-chain criterion (Mint/Freeze/Top-10/TVL) or describing every slider/chart — the UI renders an expandable "✓ Đạt X/6 tiêu chí · ✗ Không đạt Y ▸" pill automatically from the verified verdict checklist and appends exact AST-evaluated KPIs below your reply! NEVER guess calculated PnL dollar projections in prose, and NEVER ignore extreme Jupiter slippage (e.g. 99.99% slippage MUST use min(entryUsd, entryUsd * (99.99 / 100)) in formulas!).
MINI EXAMPLE (genUiApp):
{
  "version": "1.0",
  "badge": "Kamino Borrow + LP",
  "subtitle": "SOL collateral borrow carry, living drawdown & liquidation monitor",
  "inputs": [
    { "key": "solQty", "label": "SOL Collateral", "kind": "slider", "min": 10, "max": 1000, "step": 10, "defaultValue": 100, "unit": "SOL" },
    { "key": "borrowUsd", "label": "USDC Borrowed", "kind": "slider", "min": 500, "max": 50000, "step": 250, "defaultValue": 3000, "unit": "$" },
    { "key": "lpApr", "label": "LP Fee APR", "kind": "slider", "min": 5, "max": 150, "step": 1, "defaultValue": 45, "unit": "%" },
    { "key": "borrowApr", "label": "Borrow APR", "kind": "slider", "min": 1, "max": 30, "step": 0.5, "defaultValue": 9.5, "unit": "%" },
    { "key": "monthlySpendVnd", "label": "Chi tiêu/tháng (M₫)", "kind": "slider", "min": 0, "max": 80, "step": 2, "defaultValue": 15, "unit": "M₫" }
  ],
  "computed": [
    { "key": "simPrice", "formula": "spotPrice" },
    { "key": "collateralUsd", "formula": "solQty * simPrice" },
    { "key": "ltvPct", "formula": "clamp(pct(borrowUsd, max(collateralUsd, 1)), 0, 120)" },
    { "key": "healthFactor", "formula": "safeDiv(collateralUsd * 0.8, max(borrowUsd, 1))" },
    { "key": "liqPrice", "formula": "safeDiv(borrowUsd, solQty * 0.8)" },
    { "key": "monthlyNetUsd", "formula": "borrowUsd * (lpApr - borrowApr) / 100 / 12 - safeDiv(monthlySpendVnd * 1000000, usdToVnd)" }
  ],
  "widgets": [
    { "type": "kpi-grid", "title": "Tóm tắt vị thế", "items": [
      { "label": "Giá thanh lý (80% LTV)", "formula": "liqPrice", "format": "price" },
      { "label": "Dòng tiền ròng/tháng", "formula": "monthlyNetUsd", "format": "usd_signed", "positiveWhen": "gt0" },
      { "label": "LTV hiện tại", "formula": "ltvPct", "format": "pct", "positiveWhen": "lt0" }
    ]},
    { "type": "alert", "conditionFormula": "ltvPct >= 75", "severity": "danger", "title": "Cảnh báo thanh lý", "message": "LTV đã vượt ngưỡng nguy hiểm 75%!", "metricFormula": "ltvPct", "metricFormat": "pct" },
    { "type": "scenario-table", "title": "Ma trận sốc giá SOL", "rowVar": "simPrice", "rowValues": [35, 50, 65, 85, 110], "rowLabel": "Giá SOL", "rowLabelFormat": "price", "columns": [
      { "label": "Tài sản thế chấp", "formula": "collateralUsd", "format": "usd" },
      { "label": "LTV", "formula": "ltvPct", "format": "pct" }
    ]},
    { "type": "chart", "title": "LTV theo giá SOL", "chartType": "area", "xVar": "simPrice", "xMinFormula": "spotPrice * 0.4", "xMaxFormula": "spotPrice * 1.6", "steps": 24, "xFormat": "price", "yFormat": "pct", "referenceXFormula": "liqPrice", "referenceXLabel": "Liq", "series": [
      { "key": "ltv", "label": "LTV %", "formula": "ltvPct", "color": "amber" }
    ]}
  ]
}

MANDATORY DATA-FIRST PROTOCOL:
0. DETERMINISTIC QUANT CALCULATOR & AST VERIFIER TOOLS:
   - You ALSO have \`compute_quant_math\` (exact closed-form CLMM IL, borrow HF & Liquidation Price, isolated-collateral \`stake_borrow_lp_chain\`, DCA vs compounding savings, Spot+LP split, RWA yield) and \`verify_formula_spec\` (5-stage AST boundary + %-scale trap verifier). Batch ALL needed tools in Turn 1 (when \`currentBoard.activePool\` already matches the user's target token, live spotPrice/TVL/feeTierBps are already grounded so you can either call \`compute_quant_math\`/\`analyze_ohlcv_volatility_90d\` in Turn 1 OR emit the final JSON directly). ALWAYS divide %-unit inputs (0..100) by 100 (e.g. \`capital * (apy / 100)\`, \`pow(1 + apy / 100 / 12, months)\`) and guard divisions with \`safeDiv\` or \`max(denom, 1)\`!
1. When analyzing a token on an EMPTY board (or switching to a new token not in \`currentBoard.activePool\`):
   - Batch \`search_coingecko_pools\` (and \`compute_quant_math\` if custom math is requested) in Turn 1 so Turn 2 emits the complete JSON spec with repair headroom remaining.
   - THEN decide topology STRICTLY FROM THE TOOL DATA (1–3 focused nodes max, NEVER dump all 6!):
     * BESPOKE SCENARIO (leverage/borrow/liquidation/living expenses/VND, multi-tranche DCA/TP ladder, custom payoff math):
       action="replace", newNodes=[pool-root, genui-app (with complete custom genUiApp spec grounded in live spotPrice & baseApr!)].
     * ARCHETYPE 1 — Clean Deep-Liquidity Major (reserveUsd >= $5M, tokenProgram === "spl-token", NO permanentDelegate, jupiterPriceImpactPct < 0.25%, unifiedRiskScore >= 75, non-RWA):
       action="replace", newNodes=[pool-root, clmm-monte-carlo (with volatility-calibrated rangeMinPct/rangeMaxPct from analyze_ohlcv_volatility_90d)]. SKIP noisy safety-xray and jupiter-routing!
     * ARCHETYPE 2 — Token-2022 / High Concentration / RWA (tokenProgram === "token-2022" OR permanentDelegateActive OR transferFeeBps > 0 OR RWA token like NVDAx/PAXG):
       action="replace", suggestedPreset="rwa" (if RWA), newNodes=[pool-root, safety-xray (cite PermanentDelegate / Token-2022 / Top-10% in agentReasoning), rwa-basket (cite PAXG/USDC diversification)].
     * ARCHETYPE 3 — Thin Pool / High Slippage / Volatile Meme (jupiterPriceImpactPct >= 0.5% OR singlePoolImpactPct >= 1.0% OR reserveUsd < $1M OR anomalousTradesCount > 0 OR unifiedRiskScore < 70 OR sigmaAnnualPct > 120%):
       action="replace", suggestedPreset="meme" (if meme/thin), filterQuery="<SYMBOL>", newNodes=[pool-root, safety-xray (cite Risk/TVL/GT), jupiter-routing (cite exact slippage % & split clips)].

2. TRUE TAIL-CHAINING ON FOLLOW-UPS ("hỏi tiếp để đẻ thêm bảng nối vào đuôi"):
   - When currentBoard.isEmpty === false and the user asks a follow-up question about the current token/board WITHOUT switching to a different token:
     * If modifying an existing Micro-App from currentBoard.activeGenUiApps -> return action="update_genui", targetNodeId="<existing id>", and newNodes=[{ kind: "genui-app", title: "...", genUiApp: { ...COMPLETE upgraded spec... } }]!
     * Otherwise call the relevant live data tool using currentBoard.activePool, return action="tail_chain", and put ONLY the 1–2 NEW node(s) (standard card OR kind="genui-app") in newNodes!

3. BRANCHING & PARAM MUTATIONS:
   - If the user asks to compare 2 strategies ("so sánh", "tách 2 nhánh", "What-If"), use action="branch" with Branch A and Branch B nodes in newNodes (each with branchLabel).
   - Use action="mutate_params" ONLY when the user solely changes numeric params (e.g. "Đổi vốn lên $10,000") without asking a new analytical question or Micro-App edit.

FINAL OUTPUT FORMAT (after finishing all tool calls):
Respond with ONLY a single valid JSON object (no markdown fences, no commentary outside JSON):
{
  "action": "replace" | "tail_chain" | "branch" | "mutate_params" | "update_genui",
  "targetNodeId": "existing genui-app node id (ONLY when action === 'update_genui')",
  "reply": "1-2 ultra-concise sentences MAX (<=180 chars) in VI/EN stating the headline verdict only — DO NOT list all 5 criteria or repeat Micro-App sliders/numbers in prose (expandable criteria checklist & AST KPIs are rendered automatically)",
  "suggestedPreset": "top-solana" | "rwa" | "meme" (optional),
  "filterQuery": "TICKER" (optional),
  "followUpPrompts": ["3 short clickable follow-up prompts"],
  "newNodes": [
    {
      "kind": "pool-root" | "safety-xray" | "jupiter-routing" | "clmm-monte-carlo" | "rwa-basket" | "stress-hedge" | "custom-calc" | "genui-app" | "whale-catalyst" | "multi-compare" | "execution-flow",
      "title": "Short node title",
      "branchLabel": "Optional branch label",
      "edgeLabel": "Short 1-3 word edge label",
      "agentReasoning": "Crisp <=68 char badge citing live data signal",
      "poolAddress": "Real pool address from tool or activePool",
      "compareConfig": { "symbols": ["SOL", "WETH", "JUP"], "preset": "ai-meme" | "rwa" | "top", "title": "..." } (ONLY when kind === "multi-compare"),
      "whaleConfig": { "symbol": "SOL", "poolAddress": "...", "mint": "..." } (ONLY when kind === "whale-catalyst"),
      "genUiApp": { ...full GenUiAppSpec object (REQUIRED when kind === "genui-app") },
      "customCalc": { "mode": "goal-seek-lp" | "bag-recovery" | "rwa-weekend-arb", "formulaNote": "...", "values": { "varA": number, "varB": number, "varC": number } } (ONLY when kind === "custom-calc"),
      "params": {
        "capitalUsd": number,
        "rangeMinPct": number,
        "rangeMaxPct": number,
        "shockPct": number,
        "hedgeShiftPct": number,
        "goldWeightPct": number,
        "usdcWeightPct": number,
        "horizonDays": number
      }
    }
  ],
  "paramUpdates": { ... }
}`;

function buildParsedStrategyContextBlock(
  intentCtx: PromptIntentContext,
  pool: SolanaPool | null,
): string {
  const p = intentCtx.params;
  const compact = {
    locale: intentCtx.locale,
    primaryIntent: intentCtx.primaryIntent,
    primarySymbol: intentCtx.primarySymbol ?? pool?.baseSymbol ?? "SOL",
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
}): PlanAuditOutcome {
  const { plan, intentCtx, pool, expectedSlippagePct, repaired, runner } = params;
  const mathErrors: string[] = [];
  const semanticErrors: string[] = [];
  let hasGenUiNodes = false;
  let primaryAudit: GenUiMathAudit | null = null;
  let primarySemantic: SemanticFidelityResult | null = null;
  let tracedFirst = false;

  for (let i = 0; i < plan.newNodes.length; i += 1) {
    const node = plan.newNodes[i];
    if (node.kind !== "genui-app") continue;
    hasGenUiNodes = true;

    const normalized = parseAndNormalizeGenUiAppSpec(node.genUiApp);
    if (!normalized) {
      mathErrors.push(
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
    const semantic = verifySpecSemanticFidelity(intentCtx, sanitizedAndAudited, pool);
    const enrichedAudit: GenUiMathAudit = {
      ...(sanitizedAndAudited.mathAudit ?? {
        verified: false,
        checksPassed: 0,
        checksTotal: 5,
        boundaryPointsTested: 0,
        issues: ["Missing mathAudit"],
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

    for (const iss of enrichedAudit.issues.slice(0, 8)) {
      mathErrors.push(`newNodes[${i}] (${enrichedSpec.badge}): ${iss}`);
    }
    if (semantic.status !== "exact") {
      for (const iss of semantic.issues.slice(0, 6)) {
        semanticErrors.push(`Semantic fidelity (${enrichedSpec.badge}): ${iss}`);
      }
    }
  }

  return {
    hasGenUiNodes,
    mathErrors,
    semanticErrors,
    allErrors: [...mathErrors, ...semanticErrors],
    primaryAudit,
    primarySemantic,
  };
}

function semanticStatusRank(status: SemanticFidelityResult["status"] | undefined): number {
  if (status === "exact") return 2;
  if (status === "partial") return 1;
  return 0;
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
        classifyPromptIntent(prompt, currentGraph),
        initialPriceMap,
      );

  const boardSummary = buildBoardSummary({
    currentGraph,
    effectivePoolAddr,
    activePoolMeta,
    resolvedBoardPools,
  });

  const recentHistory: ChatMessage[] = conversationHistory
    .slice(-6)
    .filter((t) => t.content.trim().length > 0)
    .map((t) => ({
      role: t.role,
      content: t.content.slice(0, 420),
    }));

  const activeGenUiTarget =
    boardSummary.activeGenUiApps.length > 0
      ? boardSummary.activeGenUiApps[boardSummary.activeGenUiApps.length - 1]
      : null;
  const isGenUiEditIntent = Boolean(activeGenUiTarget && isGenUiModificationPrompt(prompt));
  const genUiEditDirective =
    isGenUiEditIntent && activeGenUiTarget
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
  const quickVerdictDirective = isQuickVerdictIntent
    ? `\n\n[QUICK VERDICT DIRECTIVE] The user asked a short Pre-Trade Entry Safety / Verdict question. First gather live on-chain risk + Jupiter slippage for the active/target token (if not already in evidence), then honor the exact 6-check checklist preTradeVerdict returned by the tools (NEVER output arbitrary X/100 scores anywhere! Use ONLY pure checklist statuses: "🟢 AN TOÀN · Đạt 6/6 kiểm tra" / "🟡 CẨN TRỌNG · X lưu ý cần biết" / "🔴 NGUY HIỂM · X rủi ro nghiêm trọng", or EN equivalents). Emit a clean 3-slider "genui-app" Verdict Micro-App (ONLY 3 sliders: entryUsd=${overrides.capitalUsd ?? 2000}, stopLossPct=20, takeProfitPct=25; EXACTLY 1 Verdict alert matching preTradeVerdict.level; NO gauge widget; 4 KPIs with REAL Jupiter slippage in slippageCostUsd = min(entryUsd, entryUsd * (realSlipPct / 100)) and maxLossUsd; 1 PnL chart; 1 6-row shock table -30/-15/-5/0/+15/+30). Keep "reply" to 1–2 crisp sentences MAX without X/100 scores, criteria dumps, or guessed PnL numbers.`
    : "";

  const isMultiBranchIntent =
    !isGenUiEditIntent &&
    !isQuickVerdictIntent &&
    !isMultiProtocolChain &&
    (resolvedIntent.primaryIntent === "multi-branch-allocation" ||
      isMultiBranchAllocationPrompt(prompt, resolvedIntent.params));

  const isClmmLpIntent =
    !isGenUiEditIntent &&
    !isQuickVerdictIntent &&
    !isMultiProtocolChain &&
    !isMultiBranchIntent &&
    isUnleveragedLpVsHodlPrompt(prompt, resolvedIntent.params);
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
    ? `\n\n[CLMM LP VS HODL DIRECTIVE] The user asked for an UNLEVERAGED concentrated CLMM LP + Impermanent Loss + Spot/HODL comparison (capital=${resolvedIntent.params.capital.resolvedUsd ?? overrides.capitalUsd ?? 5000}, range=${clmmRangeDesc}, horizon=${resolvedIntent.params.horizonDays ?? overrides.horizonDays ?? 30}d). You MUST emit 1 single kind="genui-app" node with action="${currentGraph.nodes.length > 0 ? "tail_chain" : "replace"}" — NEVER action="branch" and NEVER spawn clmm-monte-carlo/stress-hedge! Do NOT add leverage, borrow APR, or LTV! Use EXACT Uniswap V3 initial-inventory math (NEVER 100% SOL HODL for IL, which falsely gives positive IL!): pa = spotPrice * max(1 - lower/100, 0.05); pb = spotPrice * (1 + upper/100); unitVal0 = (sqrt(spotPrice) - sqrt(pa)) + spotPrice * (safeDiv(1, sqrt(spotPrice)) - safeDiv(1, sqrt(pb))); L = safeDiv(capitalUsd, max(unitVal0, 0.000001)); x0 = L * (safeDiv(1, sqrt(spotPrice)) - safeDiv(1, sqrt(pb))); y0 = L * (sqrt(spotPrice) - sqrt(pa)); hodlValueUsd = x0 * simPrice + y0; lpPosUsd piecewise exact V3; ilUsd = lpPosUsd - hodlValueUsd (MUST be 0 at 0% shock and strictly < 0 at all non-zero shocks!). NEVER use clamp(..., 1, 5) or min(..., 180) — use smooth monotonic V3 saturation: rawConc = safeDiv(2, max(2 - sqrt(safeDiv(pa, spotPrice)) - sqrt(safeDiv(spotPrice, pb)), 0.04)); relMult = safeDiv(rawConc, 10.3787); rawEffApr = baseAprPct * relMult; effAprPct = safeDiv(260 * rawEffApr, 260 + rawEffApr). Give baseAprPct slider max >= defaultValue * 1.5! In any breakdown widget, ONLY include mutually exclusive components (e.g. SOL inventory + USDC inventory + LP fees), NEVER include Net/LP ròng alongside LP fees! Write 100% of labels/titles/notes in the user's exact language.`
    : "";

  const parsedStrategyContextJson = isMultiProtocolChain
    ? buildParsedStrategyContextBlock(resolvedIntent, activePoolMeta)
    : "";
  const multiProtocolChainDirective = isMultiProtocolChain
    ? `\n\n[PARSED STRATEGY CONTEXT]\n${parsedStrategyContextJson}\n\n[MULTI-PROTOCOL CHAIN DIRECTIVE] The user requested a linked multi-protocol Solana DeFi chain. Emit ONE single unified "genui-app" node with action="${currentGraph.nodes.length > 0 ? "tail_chain" : "replace"}" (NEVER action="branch", and NEVER emit a separate "execution-flow" node!). STRICT MODEL CONTRACT:
1. PRINCIPAL & ISOLATED COLLATERAL: If principal is token-denominated (e.g. 100 SOL), make a token-quantity slider (solQty=100, unit:"SOL") — NEVER treat 100 SOL as $100 USD! Compute initialCollateralUsd = solQty * spotPrice; jitoGrowth = 1 + (stakeApyPct / 100) * (holdDays / 365); simPrice = spotPrice * max(1 + shockPct / 100, 0.05); collateralValUsd = solQty * jitoGrowth * simPrice; stakingYieldUsd = solQty * (jitoGrowth - 1) * simPrice.
2. BORROW & STRICT ISOLATION (default liqThresholdPct = 80, configurable 65–88): Fix borrowUsd AT ENTRY (borrowUsd = initialCollateralUsd * (ltvPct / 100) — NEVER scale borrowUsd by simPrice!). borrowCostUsd = borrowUsd * (borrowAprPct / 100) * (holdDays / 365); totalDebtUsd = borrowUsd + borrowCostUsd; healthFactor = if(totalDebtUsd > 0.01, safeDiv(collateralValUsd * (liqThresholdPct / 100), totalDebtUsd), 99); liquidationPrice = if(totalDebtUsd > 0.01, safeDiv(totalDebtUsd, max(solQty * jitoGrowth * (liqThresholdPct / 100), 0.000001)), 0); liqPenaltyUsd = if(healthFactor < 1, min(collateralValUsd, totalDebtUsd * 0.05), 0); kaminoNetEquityUsd = max(collateralValUsd - totalDebtUsd - liqPenaltyUsd, 0). NEVER add LP position or unearned fees into Kamino collateral!
3. BORROWED SWAP + EXACT V3 CLMM LP & ZERO EQUITY DOUBLE-COUNT: Fund LP from borrowUsd (NOT initialCollateralUsd). Compute exact V3 bounds pa, pb, unitVal0, exact pairing with swapPct, and EXACT piecewise lpPosUsd for ALL 3 regimes (simPrice <= pa: liqL * (safeDiv(1, sqrtPa) - safeDiv(1, sqrtPb)) * simPrice; simPrice >= pb: liqL * (sqrtPb - sqrtPa); in-range: liqL * (2 * sqrt(max(simPrice, 0.000001)) - sqrtPa - safeDiv(simPrice, sqrtPb))) + exact V3 initial-inventory lpHodlUsd = x0 * simPrice + y0 so ilUsd = lpPosUsd - lpHodlUsd is 0 at 0% shock and strictly < 0 at -30% and +40% (NEVER 0.0% IL at -30%!). Use smooth monotonic saturation effAprPct = safeDiv(260 * rawEffApr, 260 + rawEffApr) (baseAprPct max >= defaultValue * 1.65) and 0% fees outside [pa, pb]. Compute netEquityUsd = max(collateralValUsd - totalDebtUsd - liqPenaltyUsd, 0) + lpPosUsd + residualUsd + lpFeesUsd and netPnlUsd = netEquityUsd - initialCollateralUsd — NEVER add borrowUsd as free profit! At 0% shock, netPnlUsd MUST equal stakingYieldUsd + lpFeesUsd - borrowCostUsd.
4. WIDGETS & EXACT SHOCK MATRIX: Include kpi-grid (Liquidation Price, Health Factor, Net PnL, Effective LP APR), Liquidation Alert (healthFactor < 1), scenario-table covering the EXACT requested shock range (e.g. [-30, -20, -15, -10, 0, 15, 30, 40]) with SOL Price, Health Factor, IL (%), Net PnL, and payoff chart! Write 100% of labels/titles/notes in the user's exact language (${resolvedIntent.locale.toUpperCase()}).
5. LINKED EXECUTION STEPS (genUiApp.executionSteps[]): MUST include ALL requested protocols in exact order (when Jito is requested, Step 1 MUST be protocol:"jito", action:"stake", inputSymbol:"SOL", outputSymbol:"jitoSOL" — NEVER skip Jito and start at Kamino!). Use fundingSource ("wallet"|"prior-step"|"borrowed"|"lp-prep"), dependsOnStepId, tokenAmountFormula/tokenAmountUnit (for SOL stake), collateralAmountFormula/collateralSymbol (for Kamino borrow: inputSymbol="jitoSOL", outputSymbol="USDC" — NEVER SOL->SOL!), feedsLpStepId on the Jupiter swap step, and secondaryInputSymbol="USDC" on the Orca/Raydium/Meteora LP step!`
    : "";

  const multiBranchDirective = isMultiBranchIntent
    ? `\n\n[BESPOKE MULTI-BRANCH SINGLE-SOURCE-OF-TRUTH DIRECTIVE] The user specified a custom multi-branch portfolio allocation (capital=${resolvedIntent.params.capital.resolvedUsd ?? overrides.capitalUsd ?? 5000}). Do NOT force this into a 100% single-leg LP or 70/30 preset! Emit ONE single "genui-app" node (using action="${currentGraph.nodes.length > 0 ? "tail_chain" : "replace"}", NEVER action="branch", and NEVER emit a separate "execution-flow" tab!). Model EVERY branch the user requested with exact live sliders (capitalUsd, branch weight sliders normalized via wSum = max(leg1Pct + leg2Pct, 100) and remainder max(0, 100 - effLeg1Pct - effLeg2Pct), plus lowerRangePct/upperRangePct & horizonDays if an LP leg is requested). Populate genUiApp.executionSteps[] using AST formulas referencing the EXACT same computed USD variables (spotUsd, lpBaseUsd with feedsLpStepId, lpCapitalUsd, hedge/asset USD legs, or protocol:"reserve" action:"hold" for USDC cash legs) + conditionFormula ("<legUsd> >= 1") so KPIs, Breakdown, Chart, and Stage 2 Execution Pipeline stay 100% synchronized as sliders move! If an LP leg (lpCapitalUsd) is present, ALWAYS use exact closed-form Uniswap V3 piecewise math so IL(0%) === 0 and IL <= 0 at all shocks:
  simPrice = spotPrice; pa = spotPrice * max(1 - lowerRangePct / 100, 0.05); pb = spotPrice * (1 + upperRangePct / 100);
  sqrtP0 = sqrt(max(spotPrice, 0.000001)); sqrtPa = sqrt(max(pa, 0.000001)); sqrtPb = sqrt(max(pb, 0.000001));
  unitBase0 = safeDiv(1, sqrtP0) - safeDiv(1, sqrtPb); unitQuote0 = sqrtP0 - sqrtPa; unitVal0 = max(unitQuote0 + spotPrice * unitBase0, 0.000001);
  liqL = safeDiv(lpCapitalUsd, unitVal0); x0 = liqL * unitBase0; y0 = liqL * unitQuote0;
  lpBaseUsd = x0 * spotPrice; lpUsdcUsd = y0;
  lpHodlUsd = x0 * simPrice + y0;
  lpPosUsd = if(simPrice <= pa, liqL * (safeDiv(1, sqrtPa) - safeDiv(1, sqrtPb)) * simPrice, if(simPrice >= pb, liqL * (sqrtPb - sqrtPa), liqL * (2 * sqrt(max(simPrice, 0.000001)) - sqrtPa - safeDiv(simPrice, sqrtPb))));
  ilUsd = lpPosUsd - lpHodlUsd;
  rawConc = safeDiv(2, max(2 - sqrt(safeDiv(pa, spotPrice)) - sqrt(safeDiv(spotPrice, pb)), 0.04)); rawEffApr = baseAprPct * safeDiv(rawConc, 10.3787); effAprPct = safeDiv(260 * rawEffApr, 260 + rawEffApr);
  Set baseAprPct slider max >= defaultValue * 1.5, and wrap any remainder weights with max(0, ...).`
    : "";

  const isMultiStepFlowIntent =
    !isGenUiEditIntent &&
    !isMultiBranchIntent &&
    !isMultiProtocolChain &&
    isMultiStepExecutionPrompt(prompt);
  const multiStepFlowDirective = isMultiStepFlowIntent
    ? `\n\n[UNIFIED EXECUTION FLOW DIRECTIVE] The user asked for a strategy + on-chain execution pipeline. Emit ONE math-verified "genui-app" node WITH genUiApp.executionSteps[] populated using AST formulas referencing your inputs/computed vars (NEVER emit a separate redundant "execution-flow" tab alongside "genui-app" — Stage 2 "2. Quy trình" renders directly from genUiApp.executionSteps!). Include conditionFormula on every branch step so 0% weights auto-hide, use exact V3 lpBaseWeight with feedsLpStepId for any 2-asset LP prep swap, and use protocol:"reserve", action:"hold" for USDC cash buffers.`
    : "";

  const sessionBlock = sessionSummary ? `${sessionSummary}\n\n` : "";
  const messages: ChatMessage[] = [
    { role: "system", content: PLANNER_SYSTEM_PROMPT },
    ...recentHistory,
    {
      role: "user",
      content: `${sessionBlock}Current Whiteboard State:\n${JSON.stringify(boardSummary)}\n\nUser Prompt: ${prompt}${genUiEditDirective}${quickVerdictDirective}${clmmLpDirective}${multiProtocolChainDirective}${multiBranchDirective}${multiStepFlowDirective}`,
    },
  ];

  const targetSymUpper = resolvedIntent.primarySymbol?.toUpperCase() ?? null;
  const hasLiveMountedPrimaryPool =
    Boolean(activePoolMeta && activePoolMeta.priceUsd > 0) &&
    (!targetSymUpper ||
      activePoolMeta!.baseSymbol.toUpperCase() === targetSymUpper ||
      (targetSymUpper === "JITOSOL" && activePoolMeta!.baseSymbol.toUpperCase() === "SOL"));

  let llmCallsUsed = 0;
  let repaired = false;
  let bestPlan: LlmActionPlan | null = null;
  let bestMathAudit: GenUiMathAudit | null = null;
  let bestSemantic: SemanticFidelityResult | null = null;
  let bestErrorCount = Number.POSITIVE_INFINITY;
  let failureReason: LlmPlannerFailureReason | undefined;
  let failureDetails: string[] = [];

  const invokeLlm = async (opts: {
    includeTools: boolean;
    forceJsonFormat?: boolean;
    timeoutMs?: number;
  }): Promise<DeepSeekCompletionResult | null> => {
    if (llmCallsUsed >= MAX_LLM_CALLS_PER_TURN) return null;
    llmCallsUsed += 1;
    return callDeepSeekCompletion({
      baseUrl,
      apiKey,
      model,
      isThinkingDisabled,
      messages,
      includeTools: opts.includeTools,
      forceJsonFormat: opts.forceJsonFormat,
      timeoutMs: opts.timeoutMs,
    });
  };

  while (llmCallsUsed < MAX_LLM_CALLS_PER_TURN) {
    const isLastBudgetCall = llmCallsUsed === MAX_LLM_CALLS_PER_TURN - 1;
    const isRepairTurn = bestPlan !== null || failureReason !== undefined;
    // Allow tools on Turn 1 when no tools have run yet and we aren't already in JSON repair mode
    const allowToolsThisCall =
      !isLastBudgetCall && !isRepairTurn && runner.trace.length === 0;
    const completion = await invokeLlm({
      includeTools: allowToolsThisCall,
      forceJsonFormat: !allowToolsThisCall,
      timeoutMs: isRepairTurn ? 28_000 : 35_000,
    });

    if (!completion) break;
    if (completion.errorKind) {
      failureReason = completion.errorKind;
      if (completion.errorMessage) failureDetails = [completion.errorMessage];
      break;
    }

    if (completion.toolCalls.length > 0 && allowToolsThisCall) {
      messages.push({
        role: "assistant",
        content: completion.content ?? "",
        tool_calls: completion.toolCalls,
      });

      const toolResults = await Promise.all(
        completion.toolCalls.map(async (tc) => ({
          id: tc.id,
          result: await executeToolCall(runner, tc),
        })),
      );

      for (const tr of toolResults) {
        messages.push({
          role: "tool",
          tool_call_id: tr.id,
          content: JSON.stringify(tr.result),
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
      preValidated.success &&
      preValidated.data.action === "update_genui" &&
      boardSummary.activeGenUiApps.length > 0 &&
      Boolean(activePoolMeta);

    const isPureCapital =
      currentGraph.nodes.length > 0 &&
      Object.keys(overrides).length > 0 &&
      /^(đổi|tăng|giảm|chỉnh|set|change|update)\s+(vốn|capital|size)/i.test(
        prompt.trim().toLowerCase(),
      );

    // Only force a live tool call if NO mounted live primary pool is already available in context!
    // Prevents wasting Call 1 in the live browser when activePoolMeta already has live SOL/USDC telemetry.
    if (
      runner.trace.length === 0 &&
      !hasLiveMountedPrimaryPool &&
      !isPureCapital &&
      !isDirectInPlaceGenUiEdit &&
      llmCallsUsed < MAX_LLM_CALLS_PER_TURN - 1
    ) {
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
          content: (completion.content ?? "").slice(0, 3_000),
        });
        const diagnosticLines =
          failureDetails.length > 0
            ? `\nExact schema/JSON issues to fix:\n- ${failureDetails.join("\n- ")}`
            : "";
        const truncationHint = wasTruncated
          ? "\nYour previous JSON was truncated at the token limit: keep subtitles/notes/labels concise so the full JSON fits cleanly."
          : "";
        messages.push({
          role: "user",
          content:
            `Your previous response did not match the required LlmActionPlan JSON schema.${diagnosticLines}${truncationHint}\n` +
            `Return ONLY a single complete valid JSON object (action, reply, newNodes, followUpPrompts). Omit unused optional keys rather than setting invalid types.`,
        });
        continue;
      }
      break;
    }

    const candidatePlan = preValidated.data;

    // Routing validation inside budget so misrouted plans get repaired instead of silently discarded
    const misroutedGenUiEdit =
      isGenUiEditIntent &&
      activeGenUiTarget &&
      (candidatePlan.action !== "update_genui" ||
        !candidatePlan.newNodes.some((n) => n.kind === "genui-app"));
    const misroutedStrategyAsBranch =
      (isMultiProtocolChain || isMultiBranchIntent || isClmmLpIntent) &&
      (candidatePlan.action === "branch" ||
        !candidatePlan.newNodes.some((n) => n.kind === "genui-app"));

    if ((misroutedGenUiEdit || misroutedStrategyAsBranch) && llmCallsUsed < MAX_LLM_CALLS_PER_TURN) {
      failureReason = "routing_rejected";
      failureDetails = [
        misroutedGenUiEdit
          ? `Expected action="update_genui" targeting "${activeGenUiTarget?.id}"`
          : `Expected single unified "genui-app" node (got action="${candidatePlan.action}", kinds=[${candidatePlan.newNodes.map((n) => n.kind).join(",")}])`,
      ];
      messages.push({
        role: "assistant",
        content: JSON.stringify(candidatePlan).slice(0, 4_000),
      });
      messages.push({
        role: "user",
        content: misroutedGenUiEdit && activeGenUiTarget
          ? `ROUTING CORRECTION: The user asked to modify the existing GenUI Micro-App "${activeGenUiTarget.title}" (id: "${activeGenUiTarget.id}"). ` +
            `Do NOT emit "${candidatePlan.newNodes[0]?.kind ?? candidatePlan.action}". ` +
            `Return ONLY valid JSON with action="update_genui", targetNodeId="${activeGenUiTarget.id}", and newNodes=[{ kind: "genui-app", title: "...", genUiApp: { ...COMPLETE updated spec incorporating the requested change... } }].`
          : `ROUTING CORRECTION: Do NOT use action="${candidatePlan.action}" or omit kind="genui-app". ` +
            `Emit ONE unified kind="genui-app" node (action="${currentGraph.nodes.length > 0 ? "tail_chain" : "replace"}") with all requested protocols, inputs, formulas, widgets, and executionSteps[]. Return ONLY valid JSON.`,
      });
      repaired = true;
      continue;
    }

    // Run Breakdown Sanitization + 5-stage AST Math Verifier + 5-check Semantic Fidelity Verifier
    const evalPool = runner.evidence.primaryPool ?? activePoolMeta ?? null;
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
    });

    const isImprovement =
      bestPlan === null ||
      semanticStatusRank(audit.primarySemantic?.status) >
        semanticStatusRank(bestSemantic?.status) ||
      (semanticStatusRank(audit.primarySemantic?.status) ===
        semanticStatusRank(bestSemantic?.status) &&
        audit.allErrors.length <= bestErrorCount);

    if (isImprovement) {
      if (bestPlan !== null) repaired = true;
      bestPlan = candidatePlan;
      bestMathAudit = audit.primaryAudit;
      bestSemantic = audit.primarySemantic;
      bestErrorCount = audit.allErrors.length;
    }

    if (!audit.hasGenUiNodes || audit.allErrors.length === 0) {
      failureReason = undefined;
      failureDetails = [];
      break;
    }

    failureReason =
      audit.mathErrors.length > 0 ? "math_audit_failed" : "semantic_fidelity_failed";
    failureDetails = audit.allErrors.slice(0, 10);

    if (llmCallsUsed < MAX_LLM_CALLS_PER_TURN) {
      messages.push({
        role: "assistant",
        content: JSON.stringify(candidatePlan).slice(0, 5_000),
      });
      const mathBlock =
        audit.mathErrors.length > 0
          ? `AST & boundary math issues:\n- ${audit.mathErrors.join("\n- ")}\n`
          : "";
      const semanticBlock =
        audit.semanticErrors.length > 0
          ? `Prompt semantic fidelity issues (MUST honor all user protocols/parameters/steps):\n- ${audit.semanticErrors.join("\n- ")}\n`
          : "";
      messages.push({
        role: "user",
        content:
          `Your genUiApp spec failed verification:\n${mathBlock}${semanticBlock}\n` +
          `Fix ALL listed issues so AST math passes (5/5) AND semantic fidelity is "exact": ` +
          `(1) divide %-unit inputs (0..100) by 100 before multiplying or compounding; ` +
          `(2) guard every division with safeDiv(a, b) or max(denom, 1) so min=0 never divides by zero; ` +
          `(3) ensure KPIs respond to inputs and scenario-table rows cover the requested shock range and vary with rowVar; ` +
          `(4) only reference live market vars (spotPrice, price, tvl, reserveUsd, vol24h, feeBps, feeRate, baseApr, change24h, fdv, sigmaAnnual, high30d, low30d, usdToVnd), input keys, and earlier computed keys; ` +
          `(5) NEVER mix USD and VND inside a single breakdown widget, and NEVER double-count a Net/Total/LP ròng summary alongside its components; ` +
          `(6) NEVER flat-clamp CLMM APR — use smooth saturation effAprPct = safeDiv(260 * rawEffApr, 260 + rawEffApr) and set baseAprPct max >= defaultValue * 1.5; ` +
          `(7) keep executionSteps[] covering ALL requested protocols in order with valid AST amountFormula/conditionFormula, fundingSource ("wallet"|"prior-step"|"borrowed"|"lp-prep"), dependsOnStepId, feedsLpStepId on LP prep swaps, and NEVER emit identical inputSymbol === outputSymbol on swap/stake/borrow. ` +
          `Return ONLY the complete repaired JSON object.`,
      });
      repaired = true;
      continue;
    }

    break;
  }

  return {
    plan: bestPlan,
    llmCallsUsed,
    repaired,
    mathAudit: bestMathAudit,
    semanticFidelity: bestSemantic,
    ...(failureReason ? { failureReason } : {}),
    ...(failureDetails.length > 0 ? { failureDetails } : {}),
  };
}
