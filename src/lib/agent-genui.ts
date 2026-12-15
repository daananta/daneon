import { advice, classify } from "@/lib/harness/advice";
import { isLpVenue, readIntent } from "@/lib/harness/intent";
import { groundPlannerRates, mismatch } from "@/lib/harness/intent-check";
import { marketAdvice } from "@/lib/harness/market-advice";
import { readChange, rememberStrategy, reviseStrategy, selectedStrategy } from "@/lib/harness/strategy-context";
import { validateStrategyIR } from "@/lib/strategy-ir/validator";
import { resolveLlmConfig } from "@/lib/strategy-ir/llm-translator";
import { followUpQuestions } from "@/lib/genui/assistant-starters";
import { supportedReplayDays } from "@/lib/genui/replay-series";
import { lpReplayPrompt } from "@/lib/genui/replay-starter";
import { explicitReplayPair, singleLpReplay } from "@/lib/strategy-ir/lp-replay";
import { MissingMarketEvidence } from "@/lib/strategy-ir/formula-helpers";
import { fetchSolanaPools } from "@/lib/coingecko";
import { formatUsdCompact } from "@/lib/format";
import { buildGenUiMarketContext, evaluateGenUiApp } from "@/lib/genui-engine";
import {
  fromPinnedElementContext,
  tryApplyLocalGenUiPatch,
} from "@/lib/genui/element-patch";
import { buildVerdictChecklistFromEvidence } from "@/lib/genui/presets/quick-verdict";
import { buildWalletSurgerySpec } from "@/lib/genui/presets/wallet-surgery";
import { tokenAuditIssue } from "@/lib/strategy-ir/execution-availability";
import { AgentToolRunner, selectBestPoolForSymbol, resolvePoolByAddress } from "@/lib/genui/tools";
import type {
  AgentGenUiRequest,
  AgentGenUiResponse,
  FallbackNotice,
  LlmUsageTelemetry,
} from "@/lib/genui/types";
import {
  getOrCreateHarnessSession,
  recordSessionAudit,
  recordSessionEvidence,
} from "@/lib/harness/session-store";
import { KNOWN_SOL_DOMAINS, isValidSolanaPubkey } from "@/lib/solana-wallet-client";
import {
  appendNodeToGraph,
  buildStarterFallbackIR,
  compileStrategyIR,
  detectLocaleSimple,
  detectStructuralInvalidAddress,
  fetchEvidenceForStrategyIR,
  inferPresetForAsset,
  mergePreservedGenUiValues,
  translatePromptToStrategyIR,
  tryParseExplicitCommandToIR,
} from "@/lib/strategy-ir";
import type { StrategyIR } from "@/lib/strategy-ir";
import type { SolanaPool } from "@/lib/types";

export type {
  AgentGenUiRequest,
  AgentGenUiResponse,
  ConversationTurn,
  LlmUsageTelemetry,
  PinnedElementContext,
  RefreshPlanTarget,
} from "@/lib/genui/types";
export type { GenUiMathAudit } from "@/lib/genui-engine";
export type { ExecutionFlowConfig, ExecutionStepSpec } from "@/lib/execution-flow";
export type { PreTradeCheckItem, PreTradeVerdictSummary } from "@/lib/solana-onchain";
export { evaluatePreTradeVerdict } from "@/lib/solana-onchain";
export {
  buildExecutionFlowFromGenUi,
  isMultiStepExecutionPrompt,
  resolveLiveStepMetrics,
} from "@/lib/execution-flow";

const TOLY_WALLET_ADDRESS = "86xCnPeV69n6t3DnyGvkKobf9FdN2H9oiVDdaMpo2MMY";

function buildOutOfScopeReply(
  reason: "off-topic" | "evm-address" | "invalid-address",
  isVi: boolean,
): { reply: string; followUpPrompts: string[] } {
  const reply =
    reason === "evm-address"
      ? isVi
        ? "Địa chỉ 0x... thuộc mạng EVM. DaNeon chỉ hỗ trợ địa chỉ Solana Base58 (32–44 ký tự) hoặc tên miền .sol."
        : "0x... addresses belong to EVM networks. DaNeon only supports Solana Base58 addresses (32–44 chars) or .sol domains."
      : reason === "invalid-address"
        ? isVi
          ? "Địa chỉ Solana không hợp lệ (cần 32–44 ký tự Base58). Dán lại mint/pool hoặc nhập mã token như SOL, JUP, PAXG."
          : "Invalid Solana address (32–44 Base58 characters required). Paste a valid address or enter a ticker like SOL, JUP, or PAXG."
        : isVi
          ? "DaNeon chỉ hỗ trợ phân tích token, LP, backtest và danh mục trên Solana."
          : "DaNeon only covers Solana token checks, LP modeling, backtests, and portfolios.";

  const followUpPrompts = isVi
    ? [
        "Kiểm tra vào $2,500 WIF cắt lỗ -15%, chốt lời +35%",
        "$3,000 kiếm dòng tiền 30 ngày, lỗ tối đa $300",
        "Kiểm toán & tái cân bằng ví toly.sol",
      ]
    : [
        "Check entering $2,500 WIF, SL -15%, TP +35%",
        "$3,000 for 30d yield, $300 max loss",
        "Audit & rebalance toly.sol",
      ];

  return { reply, followUpPrompts };
}

function resolveWalletTarget(
  rawTarget: string | undefined,
  connectedWalletAddress: string | null | undefined,
  demoPortfolio: AgentGenUiRequest["demoPortfolio"],
): { useDemo: boolean; address?: string; label: string } | null {
  const clean = rawTarget?.trim() ?? "";
  const lower = clean.toLowerCase();
  if ((lower === "demo" || lower === "paper") && demoPortfolio && (demoPortfolio.holdings.length > 0 || demoPortfolio.defiPositions?.length)) {
    return { useDemo: true, label: "Demo" };
  }
  if (lower && Object.hasOwn(KNOWN_SOL_DOMAINS, lower)) {
    return { useDemo: false, address: KNOWN_SOL_DOMAINS[lower], label: clean };
  }
  if (isValidSolanaPubkey(clean)) {
    const label =
      clean === TOLY_WALLET_ADDRESS
        ? "toly.sol"
        : `${clean.slice(0, 4)}…${clean.slice(-4)}`;
    return { useDemo: false, address: clean, label };
  }
  if (!clean && connectedWalletAddress && isValidSolanaPubkey(connectedWalletAddress)) {
    const addr = connectedWalletAddress.trim();
    return {
      useDemo: false,
      address: addr,
      label: `${addr.slice(0, 4)}…${addr.slice(-4)}`,
    };
  }
  return null;
}

/**
 * Route advice, bounded revisions and new simulations. Only unrecognized plans
 * need translation. All generated strategies pass through the typed compiler.
 */
export async function runAgentGenUi(
  req: AgentGenUiRequest & { signal?: AbortSignal },
): Promise<AgentGenUiResponse> {
  const signal = req.signal;
  signal?.throwIfAborted();
  const turn = planTurn(req);
  if (!signal) return turn;
  let cancel: (() => void) | undefined;
  try {
    return await Promise.race([turn, new Promise<never>((_, reject) => {
      cancel = () => reject(signal.reason);
      if (signal.aborted) cancel();
      else signal.addEventListener("abort", cancel, { once: true });
    })]);
  } finally {
    if (cancel) signal.removeEventListener("abort", cancel);
  }
}

async function planTurn(req: AgentGenUiRequest & { signal?: AbortSignal }): Promise<AgentGenUiResponse> {
  const {
    prompt: input,
    currentGraph,
    activePoolAddress,
    locale,
    sessionId: incomingSessionId,
    conversationHistory = [],
    walletAddress: connectedWalletAddress,
    demoPortfolio,
    pinnedTarget = null,
    refreshTarget = null,
    onTrace,
    signal,
  } = req;

  const uiLocale = locale ?? detectLocaleSimple(input, locale);
  signal?.throwIfAborted();
  const session = getOrCreateHarnessSession(incomingSessionId);
  const runner = new AgentToolRunner(step => { if (!signal?.aborted) onTrace?.(step); }, session.sessionId, uiLocale);

  const llm = resolveLlmConfig();

  const isVi = uiLocale === "vi";
  const tr = (vi: string, en: string) => isVi ? vi : en;
  // Consume at most one server-side clarification. A tab change, timeout or
  // unrelated request cancels it. Never infer a trade from chat history.
  const pending = session.pending;
  delete session.pending;
  const sameChart = !pinnedTarget && pending?.chart === activePoolAddress && Date.now() - pending.at < 120_000;
  const initial = readIntent(input, uiLocale);
  const continuePlan = sameChart && pending.kind === "capital" && !initial.capital &&
    (initial.stake || initial.equal || initial.buy) && !initial.invalid && !initial.loss && !initial.banned.length;
  const prompt = continuePlan ? pending.amount + " " + pending.symbol + ", " + input : input;
  const terms = continuePlan ? readIntent(prompt, uiLocale) : initial;
  const ctx = selectedStrategy(pinnedTarget ? { ...req, selectedNodeId: pinnedTarget.nodeId } : req, session);
  const effectivePoolAddr =
    refreshTarget?.poolAddress ||
    activePoolAddress ||
    currentGraph.nodes.find(n => n.kind === "pool-root")?.poolAddress ||
    "";
  const activePool = async () => {
    if (!effectivePoolAddr) return null;
    const pool = await resolvePoolByAddress(effectivePoolAddr).catch(() => null);
    signal?.throwIfAborted();
    return pool?.address === effectivePoolAddr ? pool : null;
  };
  let plannerSource: "llm" | "local" = "local";
  let llmCallsUsed = 0;
  let llmUsage: LlmUsageTelemetry | null = null;
  let fallbackNotice: FallbackNotice | null = null;

  const finalize = (
    res: AgentGenUiResponse,
    llmCallsUsed: number,
    llmUsage: LlmUsageTelemetry | null = null,
  ): AgentGenUiResponse => {
    signal?.throwIfAborted();
    runner.finishIncompleteSteps();
    recordSessionEvidence(session.sessionId, runner.evidence);
    recordSessionAudit(session.sessionId, res.mathAudit ?? null, llmCallsUsed);
    return {
      ...res,
      toolTrace: runner.trace,
      sessionId: session.sessionId,
      llmCallsUsed,
      llmUsage: llmUsage ?? res.llmUsage ?? null,
    };
  };

  const replyOnly = (reply: string) => finalize({
    action: "reply", reply, toolTrace: [], followUpPrompts: [], newlyAddedNodeIds: [],
    nextGraph: currentGraph, mathAudit: null, plannerSource, fallbackNotice,
  }, llmCallsUsed, llmUsage);
  if (terms.ambiguousPeriod || (terms.replay && terms.days !== undefined && !supportedReplayDays(terms.days))) {
    return replyOnly(tr(
      "Hãy chọn một kỳ backtest từ 1 đến 90 ngày, theo số ngày nguyên.",
      "Choose one backtest period of 1 to 90 whole days."));
  }
  const ask = () => replyOnly(tr(
    "Chưa tạo bảng. Hãy nêu số vốn, đơn vị, tài sản và cách phân bổ. Nếu muốn vay, hãy ghi rõ giao thức và LTV.",
    "No plan created. Specify capital, unit, assets and allocation. For borrowing, include the protocol and LTV."));
  const revise = (change: NonNullable<ReturnType<typeof readChange>>) => {
    if (!ctx) return replyOnly(advice("reason", terms, undefined, isVi));
    const result = reviseStrategy(ctx, change, terms, session, uiLocale);
    if (!result.node) return replyOnly(result.reply);
    return finalize({
      action: "update_genui", updatedNodeId: ctx.node.id, reply: result.reply, toolTrace: [], followUpPrompts: [], newlyAddedNodeIds: [],
      nextGraph: { ...currentGraph, nodes: currentGraph.nodes.map(n => n.id === ctx.node.id ? result.node : n) },
      mathAudit: result.node.genUiApp?.mathAudit, plannerSource,
    }, 0);
  };

  if (pinnedTarget) {
    const node = currentGraph.nodes.find(n => n.id === pinnedTarget.nodeId && n.kind === "genui-app");
    const target = fromPinnedElementContext(pinnedTarget);
    if (!node?.genUiApp || !target) return replyOnly(tr("Không tìm thấy phần tử đã ghim.", "Pinned element not found."));
    if (node.genUiApp.specId?.startsWith("sim_") && !ctx) return replyOnly(advice("reason", terms, undefined, isVi));
    const comment = prompt.replace(/^(?:Chỉnh sửa|Update) \[[^\n]*?\]:\s*/i, "");
    const change = readChange(readIntent(comment, uiLocale));
    if (target.kind === "execution-step" && change?.kind === "dex" && !change.shock && ctx?.node.id === node.id &&
        ctx.spec.executionSteps?.some(s => s.id === target.stepId && s.action === "lp")) return revise(change);
    if (target.kind === "execution-step" && change) return replyOnly(tr("Chưa thể sửa bước này.", "Cannot edit this step."));
    const pool = ctx?.node.id === node.id ? ctx.evidence.primaryPool : null;
    const editable = ctx?.spec ?? node.genUiApp;
    const local = tryApplyLocalGenUiPatch(editable, target, comment, pool, isVi, node.genUiValues);
    if (!local.applied) return replyOnly(tr(
      "Chưa chỉnh sửa. Hãy ghi rõ nhãn mới hoặc một thay đổi hiển thị cho phần tử ghim. Sửa LTV, vốn hoặc DEX trong chat.",
      "No changes. Specify a new label or one supported display change for this pin. Edit LTV, principal or venue in chat."));
    const spec = local.nextSpec;
    const updated = { ...node, genUiApp: spec, genUiValues: mergePreservedGenUiValues(spec, node.genUiValues) };
    return finalize({
      action: "update_genui", updatedNodeId: node.id, reply: local.summary, toolTrace: [],
      followUpPrompts: [], newlyAddedNodeIds: [], mathAudit: spec.mathAudit, plannerSource: "local",
      nextGraph: { ...currentGraph, nodes: currentGraph.nodes.map(n => n.id === node.id ? updated : n) },
    }, 0);
  }

  // 2. Structural Address Guard (0 Regex, 0 LLM calls)
  const invalidAddrReason = detectStructuralInvalidAddress(prompt);
  if (invalidAddrReason) {
    const { reply, followUpPrompts } = buildOutOfScopeReply(invalidAddrReason, uiLocale === "vi");
    return finalize(
      {
        action: "reply",
        reply,
        toolTrace: [],
        followUpPrompts,
        newlyAddedNodeIds: [],
        nextGraph: currentGraph,
        plannerSource: "local",
        mathAudit: null,
        verdictChecklist: null,
      },
      0,
    );
  }

  const direct = tryParseExplicitCommandToIR(prompt, uiLocale);
  const route = classify(terms);
  if (!direct && terms.bareCapital && terms.capital) {
    if (sameChart && pending.kind === "size") {
      route.market = pending.topic;
      terms.target = pending.symbol;
    } else {
      session.pending = { kind: "capital", ...terms.capital, chart: activePoolAddress, at: Date.now() };
      return replyOnly(terms.capital.amount + " " + terms.capital.symbol + tr(
        " là số vốn. Bạn muốn mô phỏng stake, chia vốn hay kiểm tra một token?",
        " is your capital. Would you like to model staking, split it, or analyze a token?"));
    }
  }
  if (!direct && route.advice) return replyOnly(advice(route.advice, terms, ctx, isVi));
  if (!direct && route.market) {
    const quoted = route.market === "exit" || route.market === "liquidity";
    if (terms.invalid || (quoted && terms.capital && terms.capital.symbol !== "USDC")) {
      return replyOnly(tr("Hãy nhập một giá trị lệnh bằng USDC.", "Specify one order size in USDC."));
    }
    const token = ctx?.ir.mode === "token-audit" ? ctx.evidence.primaryPool : null;
    const focused = token && (!terms.target || token.baseSymbol.toUpperCase() === terms.target.toUpperCase());
    const usd = terms.capital?.amount ?? (focused ? ctx?.values.capitalUsd : undefined);
    const symbol = terms.target ?? (focused ? token.baseSymbol : undefined);
    if ((route.market === "liquidity" || route.market === "exit") && !usd) {
      session.pending = { kind: "size", chart: activePoolAddress, symbol, topic: route.market, at: Date.now() };
      return replyOnly(tr("Bạn muốn kiểm tra lệnh bao nhiêu USDC", "What USDC order size should I check") +
        (symbol ? " · " + symbol : "") + "?");
    }
    const selected = focused ? await resolvePoolByAddress(token.address).catch(() => null) : await activePool();
    signal?.throwIfAborted();
    if ((focused && selected?.baseMint !== token.baseMint) || (effectivePoolAddr && !selected)) {
      return replyOnly(tr("Chưa xác minh được pool đang chọn. Hãy kiểm tra lại mint.", "Cannot verify the selected pool. Check the mint."));
    }
    return replyOnly(await marketAdvice({ runner, topic: route.market, selected, symbol, usd, vi: isVi, signal }));
  }
  const change = readChange(terms);
  if (!direct && change) return revise(change);
  if (terms.stakePct !== undefined && terms.stakePct !== 100 && !terms.reserve && !terms.weights) {
    return replyOnly(tr("Bạn yêu cầu stake ", "You requested staking ") + terms.stakePct +
      tr("% vốn. Phần còn lại giữ ở tài sản nào? Chưa tạo bảng.", "% of capital. Which asset should hold the rest? No plan created."));
  }
  if (terms.invalid || (ctx && !direct && !terms.stake && !terms.buy && !terms.replay &&
      /\b(?:change|switch|reduce|adjust|doi|giam|giu nguyen|thay)\b/.test(terms.text) &&
      (terms.ltv !== undefined || terms.days !== undefined || terms.band !== undefined || terms.reserve !== undefined)) ||
      (ctx && !direct && !terms.capital && !terms.stake && !terms.buy && !terms.replay && terms.loss === undefined &&
      (terms.ambiguousShock || terms.shockPct !== undefined))) return ask();
  if (!direct && !terms.capital && (terms.loss !== undefined || terms.banned.length || terms.stake || terms.buy ||
      terms.noBorrow || terms.noLp || terms.borrow || terms.reserve !== undefined)) {
    if (terms.loss) return replyOnly(tr("Mức lỗ ", "The loss budget of ") + "$" + terms.loss +
      tr(" chỉ là giới hạn thử kịch bản. Tổng vốn là bao nhiêu? Không có bảo đảm cắt lỗ.",
        " is for stress testing. What is your starting capital? It cannot guarantee a loss limit."));
    if (terms.banned.length) return replyOnly(tr("Chưa sửa bảng. Bạn muốn bỏ hẳn bước này hay thay ", "No changes. Remove the step or replace ") +
      terms.banned.join(", ") + tr(" bằng giao thức nào?", " with which protocol?"));
    return ask();
  }

  // Resolve only the selected chart (or pinned refresh target pool). Never fan out across all tabs or use client prices.
  const activePoolMeta = direct?.mode === "compare" ? null : await activePool();
  if (refreshTarget && refreshTarget.mode !== "wallet-audit") {
    const mismatchMsg = tr(
      "Không thể xác minh lại đúng pool hoặc mint gốc của kế hoạch. Chưa cập nhật bảng — hãy chọn lại đúng pool.",
      "Could not verify the original plan's pool or mint. Workspace unchanged — please re-select the target pool.",
    );
    if (refreshTarget.poolAddress && (!activePoolMeta || activePoolMeta.address !== refreshTarget.poolAddress)) {
      return replyOnly(mismatchMsg);
    }
    if (refreshTarget.mint && activePoolMeta && activePoolMeta.baseMint !== refreshTarget.mint) {
      return replyOnly(mismatchMsg);
    }
    if (refreshTarget.venue && activePoolMeta && activePoolMeta.dexId !== refreshTarget.venue) {
      return replyOnly(mismatchMsg);
    }
  }
  const resolvedBoardPools = activePoolMeta ? [activePoolMeta] : [];
  const pairLabel = activePoolMeta ? activePoolMeta.baseSymbol + "/" + activePoolMeta.quoteSymbol : "";
  const isReplayCard = !!pairLabel && (prompt === lpReplayPrompt(pairLabel, "vi") || prompt === lpReplayPrompt(pairLabel, "en"));
  const validatedRefreshIr = refreshTarget?.ir ? validateStrategyIR(refreshTarget.ir).ir : null;
  const starter = buildStarterFallbackIR(prompt, uiLocale, activePoolMeta?.baseSymbol, activePoolMeta?.quoteSymbol);
  const local = starter.mode !== "out-of-scope" && !mismatch(terms, starter) ? starter : null;
  let ir: StrategyIR | null =
    validatedRefreshIr
      ? { ...validatedRefreshIr, locale: uiLocale }
      : direct ?? (isReplayCard || !req.forceLlmRetry ? local : null);
  const bypassTextIntentCheck = Boolean(direct || validatedRefreshIr);
  if (!ir && !llm.ok) {
    fallbackNotice = { isFallback: true, tier: "generic-fallback", reason: llm.error };
    ir = local;
  } else if (!ir && llm.ok && llm.config.apiKey) {
    const translated = await translatePromptToStrategyIR({
      prompt, uiLocale, activeSymbol: activePoolMeta?.baseSymbol, conversationHistory,
      config: { ...llm.config, signal },
    });
    signal?.throwIfAborted();
    llmCallsUsed = translated.llmCallsUsed;
    llmUsage = translated.usage;
    if (translated.ir) {
      ir = translated.ir;
      plannerSource = "llm";
    } else {
      fallbackNotice = { isFallback: true, tier: "generic-fallback", reason: translated.error ?? "llm_unavailable" };
      if (translated.error?.startsWith("intent_")) return replyOnly(tr(
        "Bản dịch chiến lược không khớp yêu cầu. Chưa thay đổi bảng. Hãy xác nhận vốn, tài sản và các bước được phép.",
        "The proposed plan conflicts with your request. Nothing changed. Confirm the capital, assets and allowed steps."));
      ir = local;
    }
  }
  if (!ir) return ask();
  if (!bypassTextIntentCheck && ir.mode !== "out-of-scope") {
    if (plannerSource === "llm") {
      if (mismatch(terms, ir)) return ask();
      ir = groundPlannerRates(terms, ir);
    }
    const validated = validateStrategyIR(ir);
    if (!validated.ir || mismatch(terms, validated.ir)) return ask();
    ir = validated.ir;
    if ((ir.mode === "strategy" || ir.mode === "token-audit") && !terms.capital &&
        !(singleLpReplay(ir) && local?.capital.denomination === "token" && ir.capital.denomination === "token" &&
          ir.capital.amount === local.capital.amount && ir.capital.symbol === local.capital.symbol && ir.capital.amount > 0)) return ask();
    if (ir.legs.some(l => l.kind === "borrow") && (terms.ltv === undefined || !terms.borrow)) return ask();
    if (ir.legs.some(l => l.kind === "clmm-lp" && !ir!.wantsBacktest90d) && terms.band === undefined) return ask();
    if (ir.mode === "token-audit" && (!terms.target || ir.capital.symbol !== "USDC")) return ask();
  }

  // The selected pair and the user's explicit request take precedence over
  // a translator default. Neither the prompt nor the LLM can supply a price.
  const lp = singleLpReplay(ir);
  if (lp) {
    const requested = isReplayCard && activePoolMeta
      ? { baseAsset: activePoolMeta.baseSymbol, quoteAsset: activePoolMeta.quoteSymbol }
      : explicitReplayPair(prompt);
    if (requested) ir = { ...ir, legs: [{ ...lp, ...requested }] };
  }

  const displayLocale = uiLocale;

  // 4A. Out-of-scope guardrail
  if (ir.mode === "out-of-scope") {
    const { reply, followUpPrompts } = buildOutOfScopeReply(
      ir.outOfScopeReason ?? "off-topic",
      isVi,
    );
    return finalize(
      {
        action: "reply",
        reply,
        toolTrace: [],
        followUpPrompts,
        newlyAddedNodeIds: [],
        nextGraph: currentGraph,
        plannerSource,
        mathAudit: null,
        verdictChecklist: null,
        fallbackNotice,
      },
      llmCallsUsed,
      llmUsage,
    );
  }

  // 4B. Multi-token compare mode
  if (ir.mode === "compare") {
    const symbols = (ir.compareSymbols && ir.compareSymbols.length >= 2
      ? ir.compareSymbols
      : ["SOL", "PAXG", "JUP"]).slice(0, 4);
    const title = isVi ? `So sánh ${symbols.join(" · ")}` : `Compare ${symbols.join(" · ")}`;
    const built = appendNodeToGraph({
      currentGraph,
      poolAddress: effectivePoolAddr,
      pool: activePoolMeta,
      nodeKind: "multi-compare",
      title,
      edgeLabel: isVi ? "So sánh" : "Compare",
      compareConfig: { symbols, title },
    });
    return finalize(
      {
        action: built.action,
        reply: isVi
          ? `Đã mở bảng so sánh trực tiếp cho ${symbols.join(", ")} (biểu đồ, RSI-14, Vol/TVL, Top-10 holders).`
          : `Opened live multi-token comparison for ${symbols.join(", ")} (charts, RSI-14, Vol/TVL, Top-10 holders).`,
        toolTrace: runner.trace,
        followUpPrompts: [],
        newlyAddedNodeIds: built.newlyAddedNodeIds,
        nextGraph: built.nextGraph,
        suggestedPreset: inferPresetForAsset(symbols[0]),
        filterQuery: symbols[0],
        plannerSource,
        mathAudit: null,
        fallbackNotice,
      },
      llmCallsUsed,
      llmUsage,
    );
  }

  // 4C. Whale catalyst mode
  if (ir.mode === "whale") {
    const primaryPool = await fetchEvidenceForStrategyIR({
      ir,
      runner,
      activePoolMeta,
      resolvedBoardPools, signal,
    }).catch((error: unknown) => {
      if (error instanceof MissingMarketEvidence) return error;
      throw error;
    });
    if (primaryPool instanceof MissingMarketEvidence) return replyOnly(primaryPool.describe(isVi));
    const sym = primaryPool?.baseSymbol ?? ir.whaleSymbol ?? "SOL";
    const built = appendNodeToGraph({
      currentGraph,
      poolAddress: primaryPool?.address ?? effectivePoolAddr,
      pool: primaryPool,
      nodeKind: "whale-catalyst",
      title: isVi ? `Cá voi · ${sym}` : `Whale Radar · ${sym}`,
      edgeLabel: "Whale",
      whaleConfig: {
        symbol: sym,
        ...(primaryPool?.address ? { poolAddress: primaryPool.address } : {}),
        ...(primaryPool?.baseMint ? { mint: primaryPool.baseMint } : {}),
      },
    });
    return finalize(
      {
        action: built.action,
        reply: isVi ? `Đã mở radar dòng tiền cá voi trực tiếp cho ${sym}.` : `Opened live whale flow radar for ${sym}.`,
        toolTrace: runner.trace,
        followUpPrompts: [],
        newlyAddedNodeIds: built.newlyAddedNodeIds,
        nextGraph: built.nextGraph,
        suggestedPreset: inferPresetForAsset(sym),
        filterQuery: sym,
        plannerSource,
        mathAudit: null,
        fallbackNotice,
      },
      llmCallsUsed,
      llmUsage,
    );
  }

  // 4D. Wallet Audit & Rebalance mode (.sol / Base58 / Demo wallet)
  if (ir.mode === "wallet-audit") {
    const target = resolveWalletTarget(ir.targetWallet, connectedWalletAddress, demoPortfolio);
    if (!target || (ir.targetWallet && !["demo", "paper"].includes(ir.targetWallet) && !prompt.includes(ir.targetWallet))) {
      return replyOnly(tr("Hãy chọn ví Demo có số dư hoặc nhập đúng địa chỉ Solana. Chưa phân tích ví nào.",
        "Select a funded Demo wallet or provide the exact Solana address. No wallet analyzed."));
    }
    const [report, rwaRes, topRes] = await Promise.all([
      runner.auditWalletSurgery({
        address: target.address,
        label: target.label,
        portfolioOverride: target.useDemo ? demoPortfolio : null,
      }),
      fetchSolanaPools("", "rwa", signal).catch(() => ({ pools: [] as SolanaPool[] })),
      fetchSolanaPools("", "top-solana", signal).catch(() => ({ pools: [] as SolanaPool[] })),
    ]);
    signal?.throwIfAborted();
    const ledger = report.ledger;
    if (ledger?.readOnly) {
      const value = formatUsdCompact(ledger.net);
      const details = ledger.partial
        ? tr("Các khoản đã đối soát có thể chưa bao gồm toàn bộ tài sản và nợ.",
          "Unverified assets or liabilities may be missing from this subtotal.")
        : tr(
          `Trong ví ${formatUsdCompact(ledger.spot)}, khóa ${formatUsdCompact(ledger.locked)}, nợ ${formatUsdCompact(ledger.debt)}, tài sản biến động ${formatUsdCompact(report.riskyBeforeUsd)}.`,
          `Spot ${formatUsdCompact(ledger.spot)}, locked ${formatUsdCompact(ledger.locked)}, debt ${formatUsdCompact(ledger.debt)}, volatile assets ${formatUsdCompact(report.riskyBeforeUsd)}.`);
      return replyOnly((ledger.partial
        ? tr(`${report.label} · Số tạm tính ${value}. Thiếu dữ liệu để đánh giá toàn ví. `,
          `${report.label} · Partial valuation ${value}. Portfolio risk is unknown. `)
        : tr(`${report.label} · Giá trị ròng ${value}. `, `${report.label} · Net equity ${value}. `))
        + details + tr(" Chưa lập kế hoạch tái cân bằng.", " No rebalance created."));
    }
    if (!Number.isFinite(report.totalValueUsd) || report.totalValueUsd <= 0 || report.riskySharePct === null || !Number.isFinite(report.riskySharePct)) {
      return replyOnly(tr("Chưa định giá được danh mục ví này. Chưa tạo bảng.", "Could not value the wallet. No plan created."));
    }
    const isStableTreasury =
      report.riskyBeforeUsd < report.totalValueUsd * 0.02 &&
      report.stableBeforeUsd >= report.totalValueUsd * 0.5;
    const paxgPool = "stale" in rwaRes && rwaRes.stale ? null : selectBestPoolForSymbol(rwaRes.pools, "PAXG");
    const solPool = "stale" in topRes && topRes.stale ? null : selectBestPoolForSymbol(topRes.pools, "SOL");
    const targetPool = isStableTreasury ? solPool : paxgPool;
    if (!targetPool) return replyOnly(tr("Thiếu pool đã kiểm tra cho ", "Missing verified pool for ") +
      (isStableTreasury ? "SOL" : "PAXG") + tr(". Chưa mô phỏng tái cân bằng.", ". No rebalance modeled."));
    const spec = buildWalletSurgerySpec({
      report,
      pool: targetPool ?? activePoolMeta,
      rebalanceTargetPool: targetPool,
      solPool, paxgPool,
      isVi,
    });
    const destinations = isStableTreasury ? "SOL + PAXG" :
      report.riskyBeforeUsd < report.totalValueUsd * 0.02 && report.goldBeforeUsd >= report.totalValueUsd * 0.5 ?
        "SOL + USDC" : "PAXG + USDC";
    const title = isVi ? `Tái cân bằng ${report.label}` : `Rebalance · ${report.label}`;
    const built = appendNodeToGraph({
      currentGraph,
      poolAddress: targetPool?.address ?? effectivePoolAddr,
      pool: targetPool ?? activePoolMeta,
      nodeKind: "genui-app",
      title,
      edgeLabel: isVi ? "Tái cân bằng Ví" : "Wallet Rebalance",
      nodeParams: { capitalUsd: Math.round(report.totalValueUsd) },
      genUiApp: spec,
      dedupeTitlePattern: (n) => n.kind === "genui-app" && n.title.toLowerCase() === title.toLowerCase(),
    });
    return finalize(
      {
        action: built.action,
        reply: isVi
          ? `Ví ${report.label} (${formatUsdCompact(report.totalValueUsd)}, ${report.tokenCount} token): ${report.riskySharePct.toFixed(0)}% tài sản biến động${report.token2022Count > 0 ? `, ${report.token2022Count} Token-2022` : ""}. Kéo tỷ trọng để mô phỏng chuyển sang ${destinations}.`
          : `${report.label} (${formatUsdCompact(report.totalValueUsd)}, ${report.tokenCount} holdings): ${report.riskySharePct.toFixed(0)}% volatile${report.token2022Count > 0 ? `, ${report.token2022Count} Token-2022` : ""}. Adjust weight to simulate rebalancing into ${destinations}.`,
        toolTrace: runner.trace,
        followUpPrompts: [],
        newlyAddedNodeIds: built.newlyAddedNodeIds,
        nextGraph: built.nextGraph,
        suggestedPreset: isStableTreasury ? "top-solana" : "rwa",
        filterQuery: targetPool?.baseSymbol ?? (isStableTreasury ? "SOL" : "PAXG"),
        plannerSource,
        mathAudit: spec.mathAudit ?? null,
        fallbackNotice,
      },
      llmCallsUsed,
      llmUsage,
    );
  }

  // 4E. Strategy & Token-Audit modes -> Fetch Live Evidence -> Deterministic StrategyCompiler
  let primaryPool: SolanaPool | null;
  let compiled;
  let capitalNotionalUsd: number;
  try {
    primaryPool = await fetchEvidenceForStrategyIR({
      ir,
      runner,
      activePoolMeta,
      resolvedBoardPools,
      activePoolAddress: effectivePoolAddr,
      expectedPrimaryMint: refreshTarget?.mint,
      expectedVenue: refreshTarget?.venue,
      preferredLpDex: terms.loss !== undefined && terms.lpVenues.length === 1 ? terms.lpVenues[0] : undefined,
      bannedLpDexes: terms.loss !== undefined ? terms.banned.filter(isLpVenue) : undefined,
      signal,
      replayDays: terms.days,
    });
    signal?.throwIfAborted();
    if (
      refreshTarget &&
      ((refreshTarget.mint && primaryPool?.baseMint !== refreshTarget.mint) ||
        (refreshTarget.poolAddress && primaryPool?.address !== refreshTarget.poolAddress) ||
        (refreshTarget.venue && primaryPool?.dexId !== refreshTarget.venue))
    ) {
      return replyOnly(tr(
        "Không thể xác minh lại đúng pool hoặc mint gốc của kế hoạch. Chưa cập nhật bảng — hãy chọn lại đúng pool.",
        "Could not verify the original plan's pool or mint. Workspace unchanged — please re-select the target pool.",
      ));
    }
    if (ir.mode === "token-audit" && tokenAuditIssue(primaryPool, ir.capital, runner.evidence)) {
      return replyOnly(tr("Chưa đủ báo giá Jupiter và dữ liệu mint từ RPC cho ", "Missing a matching Jupiter quote or RPC mint evidence for ") +
        ir.legs.map(l => l.kind === "spot" ? l.asset : "").join("") + tr(". Chưa tạo mô phỏng mua.", ". No buy simulation created."));
    }
    compiled = compileStrategyIR(ir, runner.evidence, { targetLocale: displayLocale });
    if (ir.mode === "token-audit" && compiled.primary.mint !== primaryPool?.baseMint) {
      throw new MissingMarketEvidence(compiled.primary.symbol);
    }
    if (
      refreshTarget &&
      ((refreshTarget.mint && compiled.primary.mint !== refreshTarget.mint) ||
        (refreshTarget.poolAddress && compiled.primary.poolAddress !== refreshTarget.poolAddress) ||
        (refreshTarget.venue && compiled.primary.pool?.dexId !== refreshTarget.venue))
    ) {
      return replyOnly(tr(
        "Không thể xác minh lại đúng pool hoặc mint gốc của kế hoạch. Chưa cập nhật bảng — hãy chọn lại đúng pool.",
        "Could not verify the original plan's pool or mint. Workspace unchanged — please re-select the target pool.",
      ));
    }
    if (!compiled.spec.mathAudit?.verified) return replyOnly(tr("Kiểm tra công thức chưa đạt. Chưa tạo bảng.",
      "Formula checks did not pass. No plan created."));
    const controls = new Map(compiled.spec.inputs.map(i => [i.key, i.defaultValue]));
    if (terms.supplyApr !== undefined && controls.get("supplyAprPct") !== terms.supplyApr) return replyOnly(tr(
      "Bảng chưa biểu diễn được APR tiền gửi này. Chọn APR từ 0 đến 50% với tối đa một chữ số thập phân. Chưa tạo bảng.",
      "This plan cannot represent that supply APR. Choose 0–50% with at most one decimal place. No plan created."));
    if ((terms.lpApr !== undefined && controls.get("baseAprPct") !== terms.lpApr) ||
        (terms.stop !== undefined && controls.get("stopLossPct") !== terms.stop) ||
        (terms.take !== undefined && controls.get("takeProfitPct") !== terms.take) ||
        (terms.stakeApy !== undefined && controls.get("stakeApyPct") !== terms.stakeApy) ||
        (terms.borrowApr !== undefined && controls.get("borrowAprPct") !== terms.borrowApr) ||
        (terms.ltv !== undefined && controls.get("ltvPct") !== terms.ltv) ||
        (terms.days !== undefined && controls.has("horizonDays") && controls.get("horizonDays") !== terms.days) ||
        (terms.band !== undefined && controls.get("rangePct") !== terms.band) ||
        (terms.loss !== undefined && (!Number.isInteger(terms.loss) || controls.get("maxLossBudgetUsd") !== terms.loss))) return ask();
    // Reuse the compiled capital formula, including a selected pool's quote
    // mark. A second ticker lookup could change the valuation or fail here.
    capitalNotionalUsd = ir.capital.denomination === "token"
      ? evaluateGenUiApp(compiled.spec, {}, buildGenUiMarketContext(compiled.primary.pool)).scope.capitalUsd
      : ir.capital.amount;
    if (!Number.isFinite(capitalNotionalUsd) || capitalNotionalUsd <= 0) {
      throw new MissingMarketEvidence(ir.capital.symbol);
    }
  } catch (error) {
    if (!(error instanceof MissingMarketEvidence)) throw error;
    const reply = error.describe(isVi);
    return finalize({
      action: "reply", reply, toolTrace: runner.trace, followUpPrompts: [],
      newlyAddedNodeIds: [], nextGraph: currentGraph, plannerSource,
      mathAudit: null, verdictChecklist: null, fallbackNotice,
    }, llmCallsUsed, llmUsage);
  }
  const verdictChecklist =
    ir.mode === "token-audit" && (runner.evidence.risk || runner.evidence.jupiter)
      ? buildVerdictChecklistFromEvidence(
          runner.evidence,
          compiled.primary.pool ?? primaryPool,
          capitalNotionalUsd,
          ir.legs.find((l) => l.kind === "spot")?.stopLossPct ?? 15,
        )
      : null;

  const built = appendNodeToGraph({
    currentGraph,
    poolAddress: compiled.primary.poolAddress ?? primaryPool?.address ?? effectivePoolAddr,
    pool: compiled.primary.pool ?? primaryPool,
    nodeKind: "genui-app",
    title: compiled.title,
    edgeLabel: compiled.edgeLabel,
    nodeParams: {
      capitalUsd: Math.round(capitalNotionalUsd),
      horizonDays: Math.round(ir.horizonDays),
    },
    genUiApp: compiled.spec,
  });

  const app = built.nextGraph.nodes.find(n => built.newlyAddedNodeIds.includes(n.id) && n.genUiApp)?.genUiApp;
  if (app) rememberStrategy(session, app);
  return finalize(
    {
      action: built.action,
      reply: compiled.replySummary + (ir.maxLossUsd ? tr(
        " Ngân sách lỗ chỉ áp dụng cho kịch bản trên, không phải mức lỗ được bảo đảm.",
        " The loss budget applies only to this scenario. Actual losses may exceed it.") : ""),
      toolTrace: runner.trace,
      followUpPrompts: followUpQuestions(ir, isVi),
      newlyAddedNodeIds: built.newlyAddedNodeIds,
      nextGraph: built.nextGraph,
      suggestedPreset: inferPresetForAsset(compiled.primary.symbol),
      filterQuery: compiled.primary.symbol,
      plannerSource,
      mathAudit: compiled.spec.mathAudit ?? null,
      verdictChecklist,
      fallbackNotice,
    },
    llmCallsUsed,
    llmUsage,
  );
}
