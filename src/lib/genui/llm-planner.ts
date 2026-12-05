import type { GenUiAppSpec } from "@/lib/genui-engine";
import type { SolanaPool } from "@/lib/types";
import type { WhiteboardGraphState, WhiteboardNodeItem } from "@/whiteboard/types";
import { getTailLeafNode } from "./intent";
import { validatePlanGenUiApps } from "./presets";
import { AGENT_TOOLS, type AgentToolRunner, executeToolCall } from "./tools";
import {
  LlmActionPlanSchema,
  type ChatMessage,
  type ConversationTurn,
  type ExtractedOverrides,
  type LlmActionPlan,
  type OpenAiToolCall,
} from "./types";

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
}): Promise<{
  content: string | null;
  toolCalls: OpenAiToolCall[];
} | null> {
  const {
    baseUrl,
    apiKey,
    model,
    isThinkingDisabled,
    messages,
    includeTools,
    forceJsonFormat,
  } = params;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 28_000);

  try {
    const payload: Record<string, unknown> = {
      model,
      temperature: 0.15,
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

    if (!res.ok) return null;
    const json = (await res.json()) as {
      choices?: Array<{
        message?: {
          content?: string | null;
          tool_calls?: OpenAiToolCall[];
        };
      }>;
    };

    const msg = json?.choices?.[0]?.message;
    if (!msg) return null;

    return {
      content: typeof msg.content === "string" ? msg.content : null,
      toolCalls: Array.isArray(msg.tool_calls) ? msg.tool_calls : [],
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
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
        spec: n.genUiApp,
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
  6) Follow-up modifications to an existing Micro-App ("thêm thanh trượt...", "thêm cột...", "đổi sang VND...", "update micro-app...") -> use action="update_genui" with targetNodeId pointing to currentBoard.activeGenUiApps[i].id, returning the COMPLETE evolved genUiApp spec!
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
CRITICAL FORMULA RULE FOR TABLES & CHARTS:
  Every computed var runs in order AND automatically re-evaluates inside scenario-table rows (with rowVar bound) and chart points (with xVar bound). If you define a computed var with the SAME key as rowVar/xVar (e.g. { "key": "simPrice", "formula": "spotPrice" }), top-level KPIs use spotPrice with ZERO undefined-variable errors, while the table/chart sweeps simPrice and auto-recomputes all downstream computed vars!
MINI EXAMPLE (genUiApp):
{
  "version": "1.0",
  "badge": "Kamino Borrow + LP",
  "subtitle": "SOL collateral borrow carry, living drawdown & liquidation monitor",
  "inputs": [
    { "key": "solQty", "label": "SOL Collateral", "kind": "slider", "min": 10, "max": 1000, "step": 10, "defaultValue": 100, "unit": "SOL" },
    { "key": "borrowUsd", "label": "USDC Borrowed", "kind": "slider", "min": 500, "max": 50000, "step": 250, "defaultValue": 3000, "unit": "$" },
    { "key": "lpApr", "label": "LP Fee APR", "kind": "slider", "min": 5, "max": 150, "step": 5, "defaultValue": 45, "unit": "%" },
    { "key": "monthlySpendVnd", "label": "Chi tiêu/tháng (M₫)", "kind": "slider", "min": 0, "max": 80, "step": 2, "defaultValue": 15, "unit": "M₫" }
  ],
  "computed": [
    { "key": "simPrice", "formula": "spotPrice" },
    { "key": "collateralUsd", "formula": "solQty * simPrice" },
    { "key": "ltvPct", "formula": "clamp(pct(borrowUsd, max(collateralUsd, 1)), 0, 120)" },
    { "key": "liqPrice", "formula": "safeDiv(borrowUsd, solQty * 0.8)" },
    { "key": "monthlyNetUsd", "formula": "borrowUsd * (lpApr / 100) / 12 - safeDiv(monthlySpendVnd * 1000000, usdToVnd)" }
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
1. When analyzing a token on an EMPTY board (or switching to a new token):
   - First call search_coingecko_pools({ query: "<SYMBOL>" }).
   - Next, call inspect_token_and_onchain_risk, check_jupiter_execution, AND analyze_ohlcv_volatility_90d IN PARALLEL (for bespoke genui-app requests on an empty board, calling search_coingecko_pools + analyze_ohlcv_volatility_90d is sufficient if risk/slippage is not the focus, or call all 3).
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
  "reply": "1-3 concise sentences in the user's language (Vietnamese or English) citing EXACT numbers returned by the tools",
  "suggestedPreset": "top-solana" | "rwa" | "meme" (optional),
  "filterQuery": "TICKER" (optional),
  "followUpPrompts": ["3 short clickable follow-up prompts"],
  "newNodes": [
    {
      "kind": "pool-root" | "safety-xray" | "jupiter-routing" | "clmm-monte-carlo" | "rwa-basket" | "stress-hedge" | "custom-calc" | "genui-app" | "whale-catalyst" | "multi-compare",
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

export async function runLlmReActPlanner(params: {
  prompt: string;
  currentGraph: WhiteboardGraphState;
  effectivePoolAddr: string;
  activePoolMeta: SolanaPool | null;
  resolvedBoardPools: SolanaPool[];
  conversationHistory: ConversationTurn[];
  runner: AgentToolRunner;
  overrides: ExtractedOverrides;
  baseUrl: string;
  apiKey: string;
  model: string;
  isThinkingDisabled: boolean;
}): Promise<LlmActionPlan | null> {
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
  } = params;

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

  const messages: ChatMessage[] = [
    { role: "system", content: PLANNER_SYSTEM_PROMPT },
    ...recentHistory,
    {
      role: "user",
      content: `Current Whiteboard State:\n${JSON.stringify(boardSummary)}\n\nUser Prompt: ${prompt}`,
    },
  ];

  let finalPlan: LlmActionPlan | null = null;
  const maxRounds = 5;

  for (let round = 0; round < maxRounds; round += 1) {
    const completion = await callDeepSeekCompletion({
      baseUrl,
      apiKey,
      model,
      isThinkingDisabled,
      messages,
      includeTools: round < maxRounds - 1,
    });

    if (!completion) break;

    if (completion.toolCalls.length > 0) {
      messages.push({
        role: "assistant",
        content: completion.content ?? "",
        tool_calls: completion.toolCalls,
      });

      const toolResults = await Promise.all(
        completion.toolCalls.map(async (tc) => ({
          id: tc.id,
          result: await executeToolCall(runner, tc),
        }))
      );

      for (const tr of toolResults) {
        messages.push({
          role: "tool",
          tool_call_id: tr.id,
          content: JSON.stringify(tr.result),
        });
      }
      continue;
    }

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
        prompt.trim().toLowerCase()
      );

    if (
      runner.trace.length === 0 &&
      !isPureCapital &&
      !isDirectInPlaceGenUiEdit &&
      round < 2
    ) {
      messages.push({
        role: "assistant",
        content: completion.content ?? "",
      });
      messages.push({
        role: "user",
        content:
          "You have not read live data yet. Call the appropriate live data tool(s) (search_coingecko_pools / inspect_token_and_onchain_risk / check_jupiter_execution / analyze_ohlcv_volatility_90d) first before emitting your final JSON plan.",
      });
      continue;
    }

    if (preValidated.success) {
      finalPlan = preValidated.data;
    } else {
      messages.push({
        role: "assistant",
        content: completion.content ?? "",
      });
      messages.push({
        role: "user",
        content:
          "Return ONLY the valid JSON object matching the required schema (action, reply, newNodes, followUpPrompts). No markdown, no extra text.",
      });

      const repair = await callDeepSeekCompletion({
        baseUrl,
        apiKey,
        model,
        isThinkingDisabled,
        messages,
        includeTools: false,
        forceJsonFormat: true,
      });

      if (repair?.content) {
        const parsed = extractJsonObject(repair.content);
        const validated = LlmActionPlanSchema.safeParse(parsed);
        if (validated.success) {
          finalPlan = validated.data;
        }
      }
    }

    if (finalPlan) {
      const check = validatePlanGenUiApps(finalPlan, runner.evidence, activePoolMeta);
      if (check.hasGenUiNodes && check.errors.length > 0) {
        messages.push({
          role: "assistant",
          content: JSON.stringify(finalPlan),
        });
        messages.push({
          role: "user",
          content:
            `Your genUiApp spec had formula validation errors:\n- ${check.errors.join("\n- ")}\n\n` +
            `Fix ONLY these formula/schema issues so every formula evaluates cleanly with ZERO errors. ` +
            `Remember: available live market vars are spotPrice, price, tvl, reserveUsd, vol24h, feeBps, feeRate, baseApr, change24h, fdv, sigmaAnnual, high30d, low30d, usdToVnd; ` +
            `each computed var can only reference market vars, input keys, and EARLIER computed keys; ` +
            `if a scenario-table rowVar or chart xVar is referenced in computed, define a default computed entry with that same key (e.g. { "key": "simPrice", "formula": "spotPrice" }). ` +
            `Return ONLY the complete repaired JSON object.`,
        });

        const formulaRepair = await callDeepSeekCompletion({
          baseUrl,
          apiKey,
          model,
          isThinkingDisabled,
          messages,
          includeTools: false,
          forceJsonFormat: true,
        });

        if (formulaRepair?.content) {
          const parsedRepaired = extractJsonObject(formulaRepair.content);
          const validatedRepaired = LlmActionPlanSchema.safeParse(parsedRepaired);
          if (validatedRepaired.success) {
            const recheck = validatePlanGenUiApps(
              validatedRepaired.data,
              runner.evidence,
              activePoolMeta
            );
            if (recheck.errors.length <= check.errors.length) {
              finalPlan = validatedRepaired.data;
            }
          }
        }
      }
    }

    break;
  }

  return finalPlan;
}
