import {
  buildExecutionFlowFromGenUi,
  isMultiStepExecutionPrompt,
  resolveLiveStepMetrics,
  type ExecutionFlowConfig,
  type ExecutionStepSpec,
} from "@/lib/execution-flow";
import { evaluateGenUiApp, type GenUiMathAudit } from "@/lib/genui-engine";
import {
  getOrCreateHarnessSession,
  getSessionSummaryPrompt,
  recordSessionAudit,
  recordSessionEvidence,
} from "@/lib/harness/session-store";
import {
  evaluatePreTradeVerdict,
  type PreTradeCheckItem,
  type PreTradeVerdictSummary,
} from "@/lib/solana-onchain";
import type { SolanaPool } from "@/lib/types";
import {
  extractParamOverrides,
  extractTargetTokenSymbol,
  runDataFirstLocalFallback,
} from "./genui/heuristics";
import { formatTokenPrice, formatUsdCompact } from "@/lib/format";
import { fetchSolanaPools } from "@/lib/coingecko";
import {
  classifyOutOfScopeOrInvalidPrompt,
  classifyPromptIntent,
  isGenUiModificationPrompt,
  isHistoricalBacktestPrompt,
  isMultiBranchAllocationPrompt,
  isMultiPoolStrategyPrompt,
  isMultiProtocolChainPrompt,
  isMultiTokenComparePrompt,
  isPureUnleveragedClmmLp,
  isQuickVerdictPrompt,
  isRwaTokenSymbol,
  isUnleveragedLpVsHodlPrompt,
  isWalletSurgeryPrompt,
  resolveIntentWithMarketPrices,
  resolveResponseLocale,
  shouldRouteToGenUiUpdate,
  type PromptIntentContext,
} from "./genui/intent";
import {
  extractStructuredIntentWithLlm,
  mergeStructuredIntentIntoContext,
} from "./genui/structured-intent";
import { runLlmReActPlanner } from "./genui/llm-planner";
import { materializeActionPlan } from "./genui/materialize";
import {
  buildClmmLpVsHodlSpec,
  buildEvidenceMarketContext,
  buildMultiPoolLossBudgetSpec,
  buildQuickVerdictGenUiSpec,
  buildVerdictChecklistFromEvidence,
  buildWalletSurgerySpec,
} from "./genui/presets";
import {
  AgentToolRunner,
  buildSafePriceMap,
  isTrustedPoolForBaseSymbol,
  resolvePoolByAddress,
  selectBestPoolForSymbol,
} from "./genui/tools";
import type {
  AgentGenUiRequest,
  AgentGenUiResponse,
  ConversationTurn,
  FallbackNotice,
  LlmUsageTelemetry,
  PinnedElementContext,
  SemanticFidelityResult,
} from "./genui/types";

export interface GenUiCandidateMetrics {
  mathAudit: GenUiMathAudit | null | undefined;
  semanticFidelity?: SemanticFidelityResult | null | undefined;
}

export interface BestCandidateSelectionResult {
  winner: "llm" | "fallback";
  reason: string;
}

export function getAuditHardErrorCount(audit: GenUiMathAudit | null | undefined): number {
  if (!audit) return Number.POSITIVE_INFINITY;
  if (Array.isArray(audit.hardErrors)) return audit.hardErrors.length;
  if (audit.verified) return 0;
  return Math.max(1, audit.issues.length);
}

function getSemanticStatusRank(status: SemanticFidelityResult["status"] | undefined): number {
  if (status === "exact") return 2;
  if (status === "partial") return 1;
  return 0;
}

/**
 * Best-Candidate Selection between an LLM-synthesized GenUI plan and a local deterministic fallback.
 * Prevents "blind downgrade fallbacks" (e.g. discarding a 0-hard-error 4/5 or 5/5 LLM plan for a 2/5 fallback).
 *
 * Priority order:
 *  1. Zero hard math errors (`hardErrors.length === 0`)
 *  2. Higher prompt semantic fidelity ratio (`checksPassed / checksTotal`) — strictly forbids choosing
 *     fallback whenever fallback's semantic fidelity ratio is lower than the LLM plan's ratio.
 *  3. Fewer dropped requested protocols / core deliverables (`missingProtocols`, `missingDeliverables`)
 */
export function selectBestGenUiCandidate(
  llm: GenUiCandidateMetrics,
  fallback: GenUiCandidateMetrics,
): BestCandidateSelectionResult {
  const llmHard = getAuditHardErrorCount(llm.mathAudit);
  const fbHard = getAuditHardErrorCount(fallback.mathAudit);
  const llmClean = llmHard === 0;
  const fbClean = fbHard === 0;

  const llmSem = llm.semanticFidelity ?? llm.mathAudit?.semanticFidelity ?? null;
  const fbSem = fallback.semanticFidelity ?? fallback.mathAudit?.semanticFidelity ?? null;

  const llmRatio = llmSem ? llmSem.checksPassed / Math.max(1, llmSem.checksTotal) : 0;
  const fbRatio = fbSem ? fbSem.checksPassed / Math.max(1, fbSem.checksTotal) : 0;

  const llmMissingCore =
    (llmSem?.missingProtocols.length ?? 0) + (llmSem?.missingDeliverables.length ?? 0);
  const fbMissingCore =
    (fbSem?.missingProtocols.length ?? 0) + (fbSem?.missingDeliverables.length ?? 0);

  // Priority 1: hardErrors.length === 0
  if (llmClean && !fbClean) {
    return { winner: "llm", reason: "llm-zero-hard-errors" };
  }
  if (!llmClean && fbClean) {
    return { winner: "fallback", reason: "fallback-zero-hard-errors" };
  }
  if (!llmClean && !fbClean && llmHard !== fbHard) {
    return llmHard < fbHard
      ? { winner: "llm", reason: "llm-fewer-hard-errors" }
      : { winner: "fallback", reason: "fallback-fewer-hard-errors" };
  }

  // Priority 2: Higher semantic fidelity ratio (ABSOLUTE BAN on semantic downgrade to fallback)
  if (fbRatio < llmRatio - 1e-9) {
    return { winner: "llm", reason: "prevented-semantic-downgrade" };
  }
  if (fbRatio > llmRatio + 1e-9) {
    return { winner: "fallback", reason: "fallback-higher-semantic-fidelity" };
  }

  const llmStatusRank = getSemanticStatusRank(llmSem?.status);
  const fbStatusRank = getSemanticStatusRank(fbSem?.status);
  if (fbStatusRank < llmStatusRank) {
    return { winner: "llm", reason: "prevented-semantic-status-downgrade" };
  }
  if (fbStatusRank > llmStatusRank) {
    return { winner: "fallback", reason: "fallback-higher-semantic-status" };
  }

  // Priority 3: Do not drop user-requested protocols or core branches/deliverables
  if (fbMissingCore > llmMissingCore) {
    return { winner: "llm", reason: "fallback-drops-more-core-elements" };
  }
  if (fbMissingCore < llmMissingCore) {
    return { winner: "fallback", reason: "fallback-preserves-more-core-elements" };
  }

  const llmMissingParams = llmSem?.missingParams.length ?? 0;
  const fbMissingParams = fbSem?.missingParams.length ?? 0;
  if (fbMissingParams < llmMissingParams) {
    return { winner: "fallback", reason: "fallback-preserves-more-params" };
  }

  // Tie with equal hard errors & semantic fidelity -> keep the LLM candidate
  return { winner: "llm", reason: "llm-tie-preferred" };
}

export type {
  AgentGenUiRequest,
  AgentGenUiResponse,
  ConversationTurn,
  ExecutionFlowConfig,
  ExecutionStepSpec,
  GenUiMathAudit,
  LlmUsageTelemetry,
  PinnedElementContext,
  PreTradeCheckItem,
  PreTradeVerdictSummary,
};
export {
  buildExecutionFlowFromGenUi,
  classifyOutOfScopeOrInvalidPrompt,
  evaluatePreTradeVerdict,
  extractParamOverrides,
  extractTargetTokenSymbol,
  isGenUiModificationPrompt,
  isHistoricalBacktestPrompt,
  isMultiBranchAllocationPrompt,
  isMultiPoolStrategyPrompt,
  isMultiStepExecutionPrompt,
  isQuickVerdictPrompt,
  isWalletSurgeryPrompt,
  resolveLiveStepMetrics,
  shouldRouteToGenUiUpdate,
};

const TOLY_WALLET_ADDRESS = "86xCnPeV69n6t3DnyGvkKobf9FdN2H9oiVDdaMpo2MMY";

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

function inferPresetForSymbol(symbol?: string | null): "rwa" | "meme" | "top-solana" {
  const clean = symbol?.trim();
  if (!clean) return "top-solana";
  if (isRwaTokenSymbol(clean)) return "rwa";
  if (MEME_TOKEN_SYMBOLS.has(clean.toUpperCase())) return "meme";
  return "top-solana";
}

const COMPOSABLE_CHAIN_FASTPATH_PROTOCOLS = new Set<string>([
  "jito",
  "marinade",
  "kamino",
  "marginfi",
  "jupiter",
  "orca",
  "raydium",
  "meteora",
  "reserve",
]);

export async function runAgentGenUi(
  req: AgentGenUiRequest & { signal?: AbortSignal }
): Promise<AgentGenUiResponse> {
  const {
    prompt,
    currentGraph,
    activePoolAddress,
    activeSpotPriceUsd,
    locale,
    sessionId: incomingSessionId,
    conversationHistory = [],
    walletAddress: connectedWalletAddress,
    demoPortfolio,
    forceLlmRetry = false,
    pinnedTarget = null,
    onTrace,
    signal,
  } = req;
  const hasPinnedTarget = Boolean(pinnedTarget);
  const resolvedLocale = resolveResponseLocale(prompt, locale);
  const resolvedIsVi = resolvedLocale === "vi";
  const session = getOrCreateHarnessSession(incomingSessionId);
  const runner = new AgentToolRunner(
    onTrace,
    session.sessionId,
    resolvedIsVi ? "vi" : "en",
  );
  // Stage A (sync): clause-scoped semantic prompt parse & unified intent classification
  let intentCtx: PromptIntentContext = classifyPromptIntent(prompt, currentGraph, {
    locale: resolvedIsVi ? "vi" : "en",
  });
  let overrides = intentCtx.overrides;

  // Deduplicate existing flagship preset tabs (same title or badge) before adding a refreshed one
  const pruneDuplicatePresetGraph = (matchFn: (node: { kind: string; title: string; genUiApp?: { badge?: string } }) => boolean) => {
    const kept = currentGraph.nodes.filter((n) => !matchFn(n));
    if (kept.length === currentGraph.nodes.length) return currentGraph;
    const keptIds = new Set(kept.map((n) => n.id));
    return {
      nodes: kept,
      edges: currentGraph.edges.filter(
        (e) => keptIds.has(e.source) && keptIds.has(e.target),
      ),
    };
  };

  const apiKey =
    process.env.LLM_API_KEY?.trim() || process.env.DEEPSEEK_API_KEY?.trim();
  const baseUrl = (
    process.env.LLM_BASE_URL?.trim() || "https://api.deepseek.com/v1"
  ).replace(/\/+$/, "");
  const model = process.env.LLM_MODEL?.trim() || "deepseek-chat";
  const isThinkingDisabled =
    process.env.LLM_THINKING?.toLowerCase() === "disabled" ||
    baseUrl.includes("deepseek.com");

  const effectivePoolAddr =
    activePoolAddress ||
    currentGraph.nodes.find((n) => n.poolAddress)?.poolAddress ||
    "";
  const pinnedNode = pinnedTarget
    ? currentGraph.nodes.find((n) => n.id === pinnedTarget.nodeId)
    : undefined;
  const uniqueBoardPoolAddrs = Array.from(
    new Set(
      [
        effectivePoolAddr,
        ...(pinnedNode?.poolAddress ? [pinnedNode.poolAddress] : []),
        ...currentGraph.nodes
          .filter((n) => n.kind === "pool-root" && n.poolAddress)
          .map((n) => n.poolAddress),
      ].filter(Boolean)
    )
  );
  const rawResolvedBoardPools = (
    await Promise.all(uniqueBoardPoolAddrs.map((addr) => resolvePoolByAddress(addr)))
  ).filter((p): p is SolanaPool => p !== null);

  const rawActivePoolMeta =
    rawResolvedBoardPools.find((p) => p.address === effectivePoolAddr) ??
    rawResolvedBoardPools[0] ??
    null;

  // Stage B: Apply client live spot snapshot (for $0.00 drift between AI chat KPI & Micro-App)
  // without mutating shared pool cache entries, and value token-denominated principals (e.g. 100 SOL).
  const activePoolMeta: SolanaPool | null =
    rawActivePoolMeta &&
    typeof activeSpotPriceUsd === "number" &&
    Number.isFinite(activeSpotPriceUsd) &&
    activeSpotPriceUsd > 0 &&
    Math.abs(activeSpotPriceUsd - rawActivePoolMeta.priceUsd) /
      Math.max(rawActivePoolMeta.priceUsd, 1e-6) <=
      0.25
      ? { ...rawActivePoolMeta, priceUsd: activeSpotPriceUsd }
      : rawActivePoolMeta;

  const resolvedBoardPools: SolanaPool[] = activePoolMeta
    ? [
        activePoolMeta,
        ...rawResolvedBoardPools.filter((p) => p.address !== activePoolMeta.address),
      ]
    : rawResolvedBoardPools;

  const buildPriceMap = (pools: SolanaPool[]): Record<string, number> =>
    buildSafePriceMap(pools);

  let priceMap = buildPriceMap(resolvedBoardPools);
  const principalToken = intentCtx.params.capital.principal;
  if (
    !hasPinnedTarget &&
    principalToken?.denomination === "token" &&
    !classifyOutOfScopeOrInvalidPrompt(prompt, shouldRouteToGenUiUpdate(prompt, currentGraph))
  ) {
    const unitUpper = principalToken.unit.trim().toUpperCase();
    const lookupSym = unitUpper === "JITOSOL" || unitUpper === "MSOL" ? "SOL" : unitUpper;
    if (!priceMap[unitUpper] && !priceMap[lookupSym]) {
      await runner.searchCoinGeckoPools({ query: lookupSym });
      priceMap = {
        ...priceMap,
        ...buildPriceMap(runner.evidence.pools),
      };
    }
  }
  intentCtx = resolveIntentWithMarketPrices(intentCtx, priceMap);

  // Structured Intent Extraction (JSON schema via LLM when LLM_API_KEY/DEEPSEEK_API_KEY is configured and prompt is ambiguous/general;
  // deterministic regex remains the instant 0ms fast-path & offline fallback!)
  if (
    !hasPinnedTarget &&
    intentCtx.primaryIntent === "general-analysis" &&
    process.env.NODE_ENV !== "test" &&
    !process.env.VITEST &&
    !prompt.trim().startsWith("/")
  ) {
    const structuredRes = await extractStructuredIntentWithLlm(prompt, {
      apiKey,
      baseUrl,
      model,
      signal,
    });
    if (structuredRes.intent) {
      intentCtx = mergeStructuredIntentIntoContext(intentCtx, structuredRes.intent);
      const mergedPrincipal = intentCtx.params.capital.principal;
      if (mergedPrincipal?.denomination === "token") {
        const unitUpper = mergedPrincipal.unit.trim().toUpperCase();
        const lookupSym =
          unitUpper === "JITOSOL" || unitUpper === "MSOL" ? "SOL" : unitUpper;
        if (!priceMap[unitUpper] && !priceMap[lookupSym]) {
          await runner.searchCoinGeckoPools({ query: lookupSym });
          priceMap = {
            ...priceMap,
            ...buildPriceMap(runner.evidence.pools),
          };
        }
      }
      intentCtx = resolveIntentWithMarketPrices(intentCtx, priceMap);
    }
  }

  overrides = intentCtx.overrides;

  const finalize = (
    response: AgentGenUiResponse,
    llmCallsUsed: number,
    llmUsage: LlmUsageTelemetry | null = null,
  ): AgentGenUiResponse => {
    recordSessionEvidence(session.sessionId, runner.evidence);
    const resolvedAudit = response.mathAudit ?? null;
    if (
      resolvedAudit &&
      !runner.trace.some((step) => step.tool === "verify_formula_spec")
    ) {
      const genUiNode = response.nextGraph.nodes.find((n) => n.kind === "genui-app");
      if (genUiNode?.genUiApp) {
        runner.runVerifyFormulaSpec(genUiNode.genUiApp, resolvedAudit.repaired);
      }
    }
    recordSessionAudit(session.sessionId, resolvedAudit, llmCallsUsed);
    const resolvedStopLossPct =
      overrides.stopLossPct ?? intentCtx.params.stopLossPct ?? 20;
    const resolvedChecklist =
      response.verdictChecklist ??
      (runner.evidence.risk || runner.evidence.jupiter
        ? buildVerdictChecklistFromEvidence(
            runner.evidence,
            runner.evidence.primaryPool ?? activePoolMeta,
            overrides.capitalUsd ?? runner.evidence.jupiter?.quote.amountUsd,
            resolvedStopLossPct,
          )
        : null);
    return {
      ...response,
      toolTrace: runner.trace,
      sessionId: session.sessionId,
      llmCallsUsed,
      llmUsage: llmUsage ?? response.llmUsage ?? null,
      mathAudit: resolvedAudit,
      verdictChecklist: resolvedChecklist,
    };
  };

  const isGenUiEdit = hasPinnedTarget || shouldRouteToGenUiUpdate(prompt, currentGraph);

  // Input Guardrail: reject EVM 0x addresses, malformed mint strings, and off-topic chatter
  // politely in the user's active locale without spawning tabs or attaching stale math audits.
  const outOfScopeReason = classifyOutOfScopeOrInvalidPrompt(prompt, isGenUiEdit);
  if (outOfScopeReason) {
    const isVi = resolvedIsVi;
    const reply =
      outOfScopeReason === "evm-address"
        ? isVi
          ? "Địa chỉ 0x... thuộc mạng EVM. DaNeon chỉ hỗ trợ địa chỉ Solana Base58 (32–44 ký tự) hoặc tên miền .sol."
          : "0x... addresses belong to EVM networks. DaNeon only supports Solana Base58 addresses (32–44 chars) or .sol domains."
        : outOfScopeReason === "invalid-address"
          ? isVi
            ? "Địa chỉ Solana không hợp lệ (cần 32–44 ký tự Base58). Dán lại mint/pool hoặc nhập mã token như SOL, JUP, PAXG."
            : "Invalid Solana address (32–44 Base58 characters required). Paste a valid address or enter a ticker like SOL, JUP, or PAXG."
          : isVi
            ? "DaNeon chỉ hỗ trợ phân tích token, LP, backtest và danh mục trên Solana."
            : "DaNeon only covers Solana token checks, LP modeling, backtests, and portfolios.";

    const followUpPrompts = isVi
      ? [
          "Kiểm tra vào $500 SOL lúc này",
          "$3,000 kiếm dòng tiền 30 ngày, lỗ tối đa $300",
          "Kiểm tra danh mục và tái cân bằng sang PAXG",
        ]
      : [
          "Check entering $500 SOL",
          "$3,000 for 30d yield, $300 max loss",
          "Audit portfolio and rebalance into PAXG",
        ];

    return {
      action: "mutate_params",
      reply,
      toolTrace: [],
      followUpPrompts,
      newlyAddedNodeIds: [],
      nextGraph: currentGraph,
      plannerSource: "local",
      sessionId: session.sessionId,
      llmCallsUsed: 0,
      mathAudit: null,
      verdictChecklist: null,
    };
  }

  // Flagship Route 1: AI Multi-Pool Investigator (Crypto + RWA) & 3-Strategy Loss-Budget Comparison
  if (!hasPinnedTarget && !isGenUiEdit && isMultiPoolStrategyPrompt(prompt)) {
    const isVi = resolvedIsVi;
    const capitalUsd = overrides.capitalUsd ?? 3_000;
    const maxLossUsd = overrides.maxLossUsd ?? Math.round(capitalUsd * 0.1);
    const horizonDays = overrides.horizonDays ?? 30;
    const scan = await runner.scanMultiPoolStrategies({ capitalUsd });
    if (!scan) {
      return {
        action: "mutate_params",
        reply: isVi
          ? "Không thể tải danh sách pool Solana trực tiếp từ CoinGecko lúc này (không dùng dữ liệu giả). Vui lòng thử lại sau vài giây."
          : "Live Solana pools from CoinGecko are temporarily unavailable (zero mock fallback used). Please retry in a few seconds.",
        toolTrace: runner.trace,
        followUpPrompts: [],
        newlyAddedNodeIds: [],
        nextGraph: currentGraph,
        plannerSource: "local",
        sessionId: session.sessionId,
        llmCallsUsed: 0,
        mathAudit: null,
        verdictChecklist: null,
      };
    }
    const spec = buildMultiPoolLossBudgetSpec({
      scan,
      capitalUsd,
      maxLossUsd,
      horizonDays,
      isVi,
    });
    const dedupedGraph = pruneDuplicatePresetGraph(
      (n) =>
        n.kind === "genui-app" &&
        /^(?:Bàn 3 Chiến Lược|3-Strategy Desk)$/i.test(n.title.trim()),
    );
    const action = dedupedGraph.nodes.length > 0 ? "tail_chain" : "replace";
    const poolAddr = scan.primaryCrypto.pool.address || effectivePoolAddr;
    const materialized = materializeActionPlan({
      plan: {
        action,
        reply: isVi
          ? `Quét ${scan.scannedCount} pool (loại ${scan.filteredOutCount} rủi ro, σ 90 ngày ${scan.primaryCrypto.sigmaAnnualPct}%): 3 phương án LP + PAXG + USDC cho ${formatUsdCompact(capitalUsd)}, giới hạn lỗ -30% trong ${formatUsdCompact(maxLossUsd)}.`
          : `Scanned ${scan.scannedCount} pools (${scan.filteredOutCount} filtered, 90d σ ${scan.primaryCrypto.sigmaAnnualPct}%): 3 LP + PAXG + USDC options for ${formatUsdCompact(capitalUsd)}, capping -30% drawdown at ${formatUsdCompact(maxLossUsd)}.`,
        newNodes: [
          ...(action === "replace"
            ? [
                {
                  kind: "pool-root" as const,
                  title: `${scan.primaryCrypto.pool.baseSymbol}/${scan.primaryCrypto.pool.quoteSymbol} Chart`,
                  poolAddress: poolAddr,
                  params: { capitalUsd, horizonDays },
                },
              ]
            : []),
          {
            kind: "genui-app" as const,
            title: isVi ? "Bàn 3 Chiến Lược" : "3-Strategy Desk",
            edgeLabel: isVi ? "3 Phương án" : "3 Options",
            poolAddress: poolAddr,
            params: { capitalUsd, horizonDays },
            genUiApp: spec,
          },
        ],
      },
      currentGraph: dedupedGraph,
      activePoolAddress: effectivePoolAddr,
      evidence: runner.evidence,
      prompt,
      overrides,
      plannerSource: "local",
      toolTrace: runner.trace,
      isVi,
    });
    return finalize(materialized, 0);
  }

  // Flagship Route 2: Real Wallet Surgery (Token-2022 + Jupiter Exit Slippage + Before->After Rebalance)
  if (!hasPinnedTarget && !isGenUiEdit && isWalletSurgeryPrompt(prompt)) {
    const isVi = resolvedIsVi;
    const wantsDemo =
      /\b(?:ví\s*demo|demo\s*wallet|paper\s*(?:wallet|mode)|ví\s*giả\s*lập)\b/i.test(
        prompt,
      );
    const useDemoPortfolio = Boolean(
      wantsDemo && demoPortfolio && demoPortfolio.holdings.length > 0,
    );

    const targetAddress = useDemoPortfolio
      ? undefined
      : overrides.walletAddress ||
        (connectedWalletAddress && connectedWalletAddress.trim().length >= 32
          ? connectedWalletAddress.trim()
          : TOLY_WALLET_ADDRESS);

    const targetLabel = useDemoPortfolio
      ? "Demo"
      : targetAddress === TOLY_WALLET_ADDRESS
        ? "toly.sol"
        : targetAddress === "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM" ||
            targetAddress === "5tzFkiKscXHK5ZXCGbXZxdw7gTjjD1mBwuoFbhUvuAi9"
          ? "Binance Vault"
          : targetAddress
            ? `${targetAddress.slice(0, 4)}…${targetAddress.slice(-4)}`
            : "toly.sol";

    const [report, rwaPoolsRes, topPoolsRes] = await Promise.all([
      runner.auditWalletSurgery({
        address: targetAddress,
        label: targetLabel,
        portfolioOverride: useDemoPortfolio ? demoPortfolio : null,
      }),
      fetchSolanaPools("", "rwa").catch(() => ({ pools: [] as SolanaPool[] })),
      fetchSolanaPools("", "top-solana").catch(() => ({ pools: [] as SolanaPool[] })),
    ]);

    const isStableTreasury =
      report.riskyBeforeUsd < report.totalValueUsd * 0.02 &&
      report.stableBeforeUsd >= report.totalValueUsd * 0.5;
    const paxgPool =
      rwaPoolsRes.pools.find(
        (p) =>
          p.baseSymbol.toUpperCase() === "PAXG" &&
          !(p.suspiciousFlags && p.suspiciousFlags.length > 0),
      ) ?? null;
    const solPool =
      topPoolsRes.pools.find(
        (p) =>
          p.baseSymbol.toUpperCase() === "SOL" &&
          ["USDC", "USDT"].includes(p.quoteSymbol.toUpperCase()) &&
          !(p.suspiciousFlags && p.suspiciousFlags.length > 0),
      ) ?? null;
    const rebalanceTargetPool = isStableTreasury
      ? (solPool ?? activePoolMeta)
      : (paxgPool ?? solPool ?? activePoolMeta);

    if (rebalanceTargetPool) {
      runner.evidence.primaryPool = rebalanceTargetPool;
      runner.evidence.pools = [
        rebalanceTargetPool,
        ...runner.evidence.pools.filter((p) => p.address !== rebalanceTargetPool.address),
      ];
    } else if (!runner.evidence.primaryPool && activePoolMeta) {
      runner.evidence.primaryPool = activePoolMeta;
      if (runner.evidence.pools.length === 0) {
        runner.evidence.pools = [activePoolMeta];
      }
    }

    const spec = buildWalletSurgerySpec({
      report,
      pool: rebalanceTargetPool ?? activePoolMeta,
      rebalanceTargetPool,
      isVi,
    });

    const nodeTitle = isVi
      ? `Tái cân bằng ${report.label}`
      : `Rebalance · ${report.label}`;
    const dedupedGraph = pruneDuplicatePresetGraph(
      (n) =>
        n.kind === "genui-app" &&
        (n.title.trim().toLowerCase() === nodeTitle.toLowerCase() ||
          (useDemoPortfolio &&
            /(?:phẫu thuật|tái cân bằng) ví demo|demo \$1k wallet (?:surgery|rebalance)|(?:surgery|rebalance) · demo/i.test(
              n.title,
            ))),
    );
    const action = dedupedGraph.nodes.length > 0 ? "tail_chain" : "replace";
    const poolAddr = rebalanceTargetPool?.address || activePoolMeta?.address || effectivePoolAddr;
    const materialized = materializeActionPlan({
      plan: {
        action,
        suggestedPreset: isStableTreasury ? "top-solana" : "rwa",
        filterQuery: rebalanceTargetPool?.baseSymbol || (isStableTreasury ? "SOL" : "PAXG"),
        reply: isVi
          ? `Ví ${report.label} (${formatUsdCompact(report.totalValueUsd)}, ${report.tokenCount} token): ${report.riskySharePct.toFixed(0)}% tài sản biến động${report.token2022Count > 0 ? `, ${report.token2022Count} Token-2022` : ""}${report.redFlagCount > 0 ? `, ${report.redFlagCount} cảnh báo` : ""}. Kéo tỷ trọng để mô phỏng chuyển sang ${rebalanceTargetPool?.baseSymbol ?? "PAXG"}.`
          : `${report.label} (${formatUsdCompact(report.totalValueUsd)}, ${report.tokenCount} holdings): ${report.riskySharePct.toFixed(0)}% volatile${report.token2022Count > 0 ? `, ${report.token2022Count} Token-2022` : ""}${report.redFlagCount > 0 ? `, ${report.redFlagCount} alert(s)` : ""}. Adjust weight to simulate rebalancing into ${rebalanceTargetPool?.baseSymbol ?? "PAXG"}.`,
        newNodes: [
          ...(action === "replace"
            ? [
                {
                  kind: "pool-root" as const,
                  title: `${(rebalanceTargetPool ?? activePoolMeta)?.baseSymbol ?? "SOL"}/${(rebalanceTargetPool ?? activePoolMeta)?.quoteSymbol ?? "USDC"} Chart`,
                  poolAddress: poolAddr,
                  params: { capitalUsd: Math.round(report.totalValueUsd) },
                },
              ]
            : []),
          {
            kind: "genui-app" as const,
            title: nodeTitle,
            edgeLabel: isVi ? "Tái cân bằng Ví" : "Wallet Rebalance",
            poolAddress: poolAddr,
            params: { capitalUsd: Math.round(report.totalValueUsd) },
            genUiApp: spec,
          },
        ],
      },
      currentGraph: dedupedGraph,
      activePoolAddress: effectivePoolAddr,
      evidence: runner.evidence,
      prompt,
      overrides,
      plannerSource: "local",
      toolTrace: runner.trace,
      isVi,
    });
    return finalize(materialized, 0);
  }

  const resolveFastPathTargetPool = async (
    targetSymbol: string | null | undefined,
  ): Promise<SolanaPool | null> => {
    const rawSym = targetSymbol?.trim() || null;
    const cleanSym =
      rawSym && /^(?:jitosol|msol|bsol)$/i.test(rawSym) ? "SOL" : rawSym;
    const upper = cleanSym?.toUpperCase() ?? null;
    const pickBestExact = (list: SolanaPool[]): SolanaPool | null => {
      if (!upper) return null;
      return selectBestPoolForSymbol(list, upper);
    };

    let pool: SolanaPool | null =
      activePoolMeta &&
      (!upper || isTrustedPoolForBaseSymbol(activePoolMeta, upper))
        ? activePoolMeta
        : null;
    if (upper && (!pool || !isTrustedPoolForBaseSymbol(pool, upper))) {
      const existingMatch =
        pickBestExact(runner.evidence.pools) ??
        pickBestExact(resolvedBoardPools) ??
        null;
      if (existingMatch) {
        pool = existingMatch;
      } else {
        await runner.searchCoinGeckoPools({
          query: cleanSym!,
          preset: inferPresetForSymbol(cleanSym),
        });
        const exactSearched = pickBestExact(runner.evidence.pools);
        pool =
          exactSearched ??
          (runner.evidence.primaryPool &&
          isTrustedPoolForBaseSymbol(runner.evidence.primaryPool, upper)
            ? runner.evidence.primaryPool
            : null);
      }
    } else if (!pool) {
      await runner.searchCoinGeckoPools({ query: "SOL" });
      pool =
        selectBestPoolForSymbol(runner.evidence.pools, "SOL") ??
        (runner.evidence.primaryPool &&
        isTrustedPoolForBaseSymbol(runner.evidence.primaryPool, "SOL")
          ? runner.evidence.primaryPool
          : null);
    }
    if (pool) {
      runner.evidence.primaryPool = pool;
      runner.evidence.pools = [
        pool,
        ...runner.evidence.pools.filter((p) => p.address !== pool!.address),
      ];
      if (!runner.evidence.poolsByMint) runner.evidence.poolsByMint = {};
      if (pool.baseMint) {
        runner.evidence.poolsByMint[pool.baseMint] = pool;
      }
    }
    return pool;
  };

  // Flagship Route 3: Real 90-Day Historical OHLCV Backtest (CLMM LP vs HODL)
  if (!hasPinnedTarget && !isGenUiEdit && isHistoricalBacktestPrompt(prompt, intentCtx.params)) {
    const isVi = resolvedIsVi;
    const pairPrimary = intentCtx.params.lp?.pairSymbols?.[0] ?? null;
    const mentioned = pairPrimary ?? intentCtx.primarySymbol ?? extractTargetTokenSymbol(prompt);
    const pool = await resolveFastPathTargetPool(mentioned);

    const capitalUsd = overrides.capitalUsd ?? 5_000;
    if (pool) {
      await runner.analyzeOhlcvVolatility90d({
        poolAddress: pool.address,
        spotPrice: pool.priceUsd,
        capitalUsd,
      });
    }

    const sym = pool?.baseSymbol ?? mentioned ?? "SOL";
    const quoteSym = pool?.quoteSymbol ?? "USDC";
    const backtestLower =
      intentCtx.params.lpRangeLowerPct ??
      intentCtx.params.lpRange?.lowerPct ??
      (overrides.rangeMinPct !== undefined ? Math.abs(overrides.rangeMinPct) : undefined);
    const backtestUpper =
      intentCtx.params.lpRangeUpperPct ??
      intentCtx.params.lpRange?.upperPct ??
      (overrides.rangeMaxPct !== undefined ? Math.abs(overrides.rangeMaxPct) : undefined);
    const rangePct = backtestUpper ?? backtestLower ?? 15;
    const spec = buildClmmLpVsHodlSpec({
      pool,
      lpProtocol: intentCtx.params.lp?.protocol,
      capitalUsd,
      rangePct,
      rangeMinPct: backtestLower !== undefined ? -Math.abs(backtestLower) : overrides.rangeMinPct,
      rangeMaxPct: backtestUpper !== undefined ? Math.abs(backtestUpper) : overrides.rangeMaxPct,
      horizonDays: intentCtx.params.horizonDays ?? overrides.horizonDays ?? 90,
      isVi,
      candles90d: runner.evidence.ohlcvCandles,
      ohlcvSource: runner.evidence.ohlcvSource,
      explicitBacktestRequested: true,
    });
    const vol = runner.evidence.volatility;
    const candleCount = runner.evidence.ohlcvCandles?.length ?? 0;
    const hasEnoughRealHistory = candleCount >= 3;
    const isFallbackOhlcv =
      !hasEnoughRealHistory ||
      runner.evidence.ohlcvSource === "fallback" ||
      vol?.source === "fallback";
    const evalBtApp = evaluateGenUiApp(
      spec,
      undefined,
      buildEvidenceMarketContext(runner.evidence, pool),
    );
    const evalBtWidget = evalBtApp.widgets.find(
      (w) => w.type === "historical-backtest",
    );
    const lpMaxDdPct =
      evalBtWidget && evalBtWidget.type === "historical-backtest"
        ? evalBtWidget.maxDrawdownPct
        : null;
    const rangeTag =
      backtestLower !== undefined &&
      backtestUpper !== undefined &&
      Math.abs(backtestLower - backtestUpper) >= 1
        ? `-${backtestLower}%/+${backtestUpper}%`
        : `±${rangePct}%`;
    const ddSummaryVi =
      lpMaxDdPct !== null
        ? vol
          ? `, LP Max DD ${lpMaxDdPct.toFixed(1)}% (Spot ${sym} ${vol.maxDrawdown90dPct.toFixed(1)}%)`
          : `, LP Max DD ${lpMaxDdPct.toFixed(1)}%`
        : vol
          ? `, Spot ${sym} Max DD ${vol.maxDrawdown90dPct.toFixed(1)}%`
          : "";
    const ddSummaryEn =
      lpMaxDdPct !== null
        ? vol
          ? `, LP Max DD ${lpMaxDdPct.toFixed(1)}% (${sym} spot ${vol.maxDrawdown90dPct.toFixed(1)}%)`
          : `, LP Max DD ${lpMaxDdPct.toFixed(1)}%`
        : vol
          ? `, ${sym} spot Max DD ${vol.maxDrawdown90dPct.toFixed(1)}%`
          : "";
    const barSourceVi = isFallbackOhlcv ? "nến dự phòng" : "nến ngày CoinGecko";
    const barSourceEn = isFallbackOhlcv ? "fallback bars" : "CoinGecko daily bars";
    const action = currentGraph.nodes.length > 0 ? "tail_chain" : "replace";
    const poolAddr = pool?.address || effectivePoolAddr;
    const materialized = materializeActionPlan({
      plan: {
        action,
        suggestedPreset: inferPresetForSymbol(sym),
        filterQuery: sym,
        reply: !hasEnoughRealHistory
          ? isVi
            ? `Chưa đủ lịch sử CoinGecko thật để chạy backtest ${sym}/${quoteSym} (${candleCount} nến hợp lệ; không dựng nến giả). Bạn vẫn có thể kéo thanh trượt để mô phỏng kịch bản sốc giá.`
            : `Insufficient live CoinGecko history to run a backtest for ${sym}/${quoteSym} (${candleCount} real bars; zero synthetic candles generated). You can still drag sliders to model price shocks.`
          : isVi
            ? `Backtest 90 ngày ${sym}/${quoteSym} (${formatUsdCompact(capitalUsd)}, ${rangeTag}): ${candleCount} ${barSourceVi}${vol ? `, σ ${vol.sigmaAnnualPct}%/năm` : ""}${ddSummaryVi}.`
            : `90d backtest ${sym}/${quoteSym} (${formatUsdCompact(capitalUsd)}, ${rangeTag}): ${candleCount} ${barSourceEn}${vol ? `, σ ${vol.sigmaAnnualPct}%/yr` : ""}${ddSummaryEn}.`,
        newNodes: [
          ...(action === "replace"
            ? [
                {
                  kind: "pool-root" as const,
                  title: `${sym}/${quoteSym} Chart`,
                  poolAddress: poolAddr,
                  params: { capitalUsd },
                },
              ]
            : []),
          {
            kind: "genui-app" as const,
            title: isVi
              ? `Backtest 90d · ${sym}`
              : `90d Backtest · ${sym}`,
            edgeLabel: "Backtest 90d",
            poolAddress: poolAddr,
            params: { capitalUsd },
            genUiApp: spec,
          },
        ],
      },
      currentGraph,
      activePoolAddress: effectivePoolAddr,
      evidence: runner.evidence,
      prompt,
      overrides,
      intentCtx,
      plannerSource: "local",
      toolTrace: runner.trace,
      isVi,
    });
    return finalize(materialized, 0);
  }

  const resolveQuickVerdictCapitalUsd = (): number => {
    const demoUsdc =
      demoPortfolio?.holdings.find((h) => h.symbol.toUpperCase() === "USDC")?.valueUsd ?? 0;
    const balanceAwareDefault =
      demoPortfolio && demoPortfolio.totalValueUsd > 0 && demoPortfolio.totalValueUsd <= 1_500
        ? Math.max(
            100,
            Math.min(
              500,
              Math.round((Math.max(demoUsdc, 200) * 0.25) / 50) * 50 || 200,
            ),
          )
        : 2_000;
    return intentCtx.params.capital.resolvedUsd ?? overrides.capitalUsd ?? balanceAwareDefault;
  };

  const groundQuickVerdictEvidence = async (): Promise<{
    pool: SolanaPool | null;
    capitalUsd: number;
    mentioned: string | null;
  }> => {
    const mentioned = intentCtx.primarySymbol ?? extractTargetTokenSymbol(prompt);
    const pool = await resolveFastPathTargetPool(mentioned);
    const capitalUsd = resolveQuickVerdictCapitalUsd();
    if (pool) {
      const hasMatchingRisk = Boolean(
        runner.evidence.risksByMint?.[pool.baseMint] ||
          (runner.evidence.risk && runner.evidence.risk.mint === pool.baseMint),
      );
      const existingJup =
        runner.evidence.jupiterByMint?.[pool.baseMint] ??
        (runner.evidence.jupiter?.quote.outputMint === pool.baseMint
          ? runner.evidence.jupiter
          : null);
      const hasMatchingJupiter = Boolean(
        existingJup && Math.abs(existingJup.quote.amountUsd - capitalUsd) <= 1,
      );
      await Promise.all([
        hasMatchingRisk
          ? Promise.resolve(null)
          : runner.inspectTokenAndOnChainRisk({
              mint: pool.baseMint,
              poolAddress: pool.address,
              symbol: pool.baseSymbol,
            }),
        hasMatchingJupiter
          ? Promise.resolve(null)
          : runner.checkJupiterExecution({
              outputMint: pool.baseMint,
              amountUsd: capitalUsd,
              poolReserveUsd: pool.reserveUsd,
              feeBps: pool.feeTierBps,
            }),
        runner.evidence.volatility?.poolAddress === pool.address
          ? Promise.resolve(null)
          : runner.analyzeOhlcvVolatility90d({
              poolAddress: pool.address,
              spotPrice: pool.priceUsd,
              capitalUsd,
            }),
      ]);
    }
    return { pool, capitalUsd, mentioned };
  };

  const buildQuickVerdictCandidate = async (
    fallbackNotice?: FallbackNotice | null,
  ): Promise<AgentGenUiResponse> => {
    const isVi = resolvedIsVi;
    const { pool, capitalUsd, mentioned } = await groundQuickVerdictEvidence();
    const sym = pool?.baseSymbol ?? mentioned ?? "SOL";
    const stopLossPct = overrides.stopLossPct ?? intentCtx.params.stopLossPct ?? 20;
    const takeProfitPct = overrides.takeProfitPct ?? intentCtx.params.takeProfitPct ?? 25;
    // Unified extracted stopLossPct/takeProfitPct and exact live Jupiter priceImpactPct across verdict, alert banner, KPI & chat summary
    const verdict = buildVerdictChecklistFromEvidence(
      runner.evidence,
      pool,
      capitalUsd,
      stopLossPct,
    );
    const spec = buildQuickVerdictGenUiSpec({
      pool,
      evidence: runner.evidence,
      prompt,
      capitalUsd,
      stopLossPct,
      takeProfitPct,
      isVi,
    });
    const mintCheck = verdict.checks.find((c) => c.id === "mint");
    const freezeCheck = verdict.checks.find((c) => c.id === "freeze");
    const authSummary =
      mintCheck?.status === "pass" && freezeCheck?.status === "pass"
        ? isVi
          ? "Mint/Freeze đã hủy"
          : "Mint/Freeze revoked"
        : null;
    const slipSummary = isVi
      ? `trượt giá ${verdict.effectiveSlippagePct.toFixed(2)}%`
      : `${verdict.effectiveSlippagePct.toFixed(2)}% slippage`;
    const facts = [authSummary, slipSummary].filter(Boolean).join(", ");
    const failedChecks = verdict.checks.filter((c) => c.status === "fail");
    const warnChecks = verdict.checks.filter((c) => c.status === "warn");
    const primaryFindings = (failedChecks.length > 0 ? failedChecks : warnChecks)
      .slice(0, 2)
      .map((c) => {
        const detail = (isVi ? c.detailVi : c.detailEn).replace(/\s*\([^)]*\)\s*/g, " ").trim();
        return detail;
      });
    const findingTail =
      failedChecks.length > 0
        ? isVi
          ? ` Rủi ro: ${primaryFindings.join("; ")}.`
          : ` Risk: ${primaryFindings.join("; ")}.`
        : warnChecks.length > 0
          ? isVi
            ? ` Lưu ý: ${primaryFindings.join("; ")}.`
            : ` Note: ${primaryFindings.join("; ")}.`
          : isVi
            ? " Đạt 6/6 kiểm tra."
            : " Passed 6/6 checks.";
    const formattedCap = `$${Math.round(capitalUsd).toLocaleString("en-US")}`;
    const conciseReply = `${sym} (${formattedCap}): ${facts}.${findingTail}`;
    const action = currentGraph.nodes.length > 0 ? "tail_chain" : "replace";
    const targetPoolAddr = pool?.address || effectivePoolAddr;
    return materializeActionPlan({
      plan: {
        action,
        suggestedPreset: inferPresetForSymbol(sym),
        filterQuery: sym,
        reply: conciseReply,
        newNodes: [
          ...(action === "replace"
            ? [
                {
                  kind: "pool-root" as const,
                  title: `${sym}/${pool?.quoteSymbol ?? "USDC"} Chart`,
                  poolAddress: targetPoolAddr,
                  params: { capitalUsd },
                },
              ]
            : []),
          {
            kind: "genui-app" as const,
            title: isVi ? `Đánh giá ${sym}` : `${sym} Check`,
            edgeLabel: isVi ? "Đánh giá" : "Check",
            poolAddress: targetPoolAddr,
            params: { capitalUsd },
            genUiApp: spec,
          },
        ],
      },
      currentGraph,
      activePoolAddress: effectivePoolAddr,
      evidence: runner.evidence,
      prompt,
      overrides,
      intentCtx,
      fallbackNotice,
      plannerSource: "local",
      toolTrace: runner.trace,
      isVi,
    });
  };

  const executeQuickVerdictPlan = async (
    llmCallsUsed: number,
    fallbackNotice?: FallbackNotice | null,
    llmUsage: LlmUsageTelemetry | null = null,
  ): Promise<AgentGenUiResponse> => {
    return finalize(await buildQuickVerdictCandidate(fallbackNotice), llmCallsUsed, llmUsage);
  };

  const buildUnleveragedClmmLpCandidate = async (
    fallbackNotice?: FallbackNotice | null,
  ): Promise<AgentGenUiResponse> => {
    const isVi = resolvedIsVi;
    const pairPrimary = intentCtx.params.lp?.pairSymbols?.[0] ?? null;
    const mentioned = pairPrimary ?? intentCtx.primarySymbol ?? extractTargetTokenSymbol(prompt);
    const pool = await resolveFastPathTargetPool(mentioned);
    if (pool && isTrustedPoolForBaseSymbol(pool, pool.baseSymbol)) {
      intentCtx = resolveIntentWithMarketPrices(intentCtx, {
        ...priceMap,
        ...buildPriceMap(runner.evidence.pools),
        [pool.baseSymbol.toUpperCase()]: pool.priceUsd,
      });
      overrides = intentCtx.overrides;
    }

    const sym = pool?.baseSymbol ?? mentioned ?? "SOL";
    const quoteSym = pool?.quoteSymbol ?? intentCtx.params.lp?.pairSymbols?.[1] ?? "USDC";
    const capitalUsd =
      intentCtx.params.capital.resolvedUsd ?? overrides.capitalUsd ?? 5_000;
    const lowerPct =
      intentCtx.params.lpRangeLowerPct ??
      intentCtx.params.lpRange?.lowerPct ??
      (overrides.rangeMinPct !== undefined ? Math.abs(overrides.rangeMinPct) : undefined);
    const upperPct =
      intentCtx.params.lpRangeUpperPct ??
      intentCtx.params.lpRange?.upperPct ??
      (overrides.rangeMaxPct !== undefined ? Math.abs(overrides.rangeMaxPct) : undefined);
    const isAsymmetric =
      lowerPct !== undefined &&
      upperPct !== undefined &&
      Math.abs(lowerPct - upperPct) >= 1;
    const rangePct = upperPct ?? lowerPct ?? 15;
    const rangeMinPct = lowerPct !== undefined ? -Math.abs(lowerPct) : overrides.rangeMinPct;
    const rangeMaxPct = upperPct !== undefined ? Math.abs(upperPct) : overrides.rangeMaxPct;
    const horizonDays = intentCtx.params.horizonDays ?? overrides.horizonDays ?? 30;

    const spec = buildClmmLpVsHodlSpec({
      pool,
      lpProtocol: intentCtx.params.lp?.protocol,
      capitalUsd,
      rangePct,
      rangeMinPct,
      rangeMaxPct,
      horizonDays,
      isVi,
    });

    const rangeBadge = isAsymmetric ? `-${lowerPct}%/+${upperPct}%` : `±${rangePct}%`;
    const evaluatedLp = evaluateGenUiApp(
      spec,
      undefined,
      buildEvidenceMarketContext(runner.evidence, pool),
    );
    const estFeesUsd = evaluatedLp.computed.lpFeesUsd;
    const paVal = evaluatedLp.computed.pa;
    const pbVal = evaluatedLp.computed.pb;
    const feesText = Number.isFinite(estFeesUsd)
      ? `+$${Math.round(estFeesUsd).toLocaleString("en-US")}`
      : "";
    const boundsText =
      Number.isFinite(paVal) && Number.isFinite(pbVal) && paVal > 0 && pbVal > 0
        ? `${formatTokenPrice(paVal)}–${formatTokenPrice(pbVal)}`
        : "";
    const formattedCap = `$${Math.round(capitalUsd).toLocaleString("en-US")}`;
    const action = currentGraph.nodes.length > 0 ? "tail_chain" : "replace";
    const poolAddr = pool?.address || effectivePoolAddr;
    return materializeActionPlan({
      plan: {
        action,
        suggestedPreset: inferPresetForSymbol(sym),
        filterQuery: sym,
        reply: isVi
          ? `LP ${sym}/${quoteSym} ${rangeBadge} (${formattedCap}, ${horizonDays} ngày): dự kiến ${feesText ? `${feesText} phí` : "tích phí theo khung"}${boundsText ? `, khung ${boundsText}` : ""}.`
          : `${sym}/${quoteSym} LP ${rangeBadge} (${formattedCap}, ${horizonDays}d): ${feesText ? `est. ${feesText} fees` : "fee projection"}${boundsText ? `, range ${boundsText}` : ""}.`,
        newNodes: [
          ...(action === "replace"
            ? [
                {
                  kind: "pool-root" as const,
                  title: `${sym}/${quoteSym} Chart`,
                  poolAddress: poolAddr,
                  params: {
                    capitalUsd,
                    horizonDays,
                    ...(rangeMinPct !== undefined ? { rangeMinPct } : {}),
                    ...(rangeMaxPct !== undefined ? { rangeMaxPct } : {}),
                  },
                },
              ]
            : []),
          {
            kind: "genui-app" as const,
            title: isVi
              ? `CLMM LP ${sym}/${quoteSym} (${rangeBadge})`
              : `${sym}/${quoteSym} CLMM LP (${rangeBadge})`,
            edgeLabel: isVi ? `CLMM LP ${rangeBadge}` : `CLMM LP ${rangeBadge}`,
            poolAddress: poolAddr,
            params: {
              capitalUsd,
              horizonDays,
              ...(rangeMinPct !== undefined ? { rangeMinPct } : {}),
              ...(rangeMaxPct !== undefined ? { rangeMaxPct } : {}),
            },
            genUiApp: spec,
          },
        ],
      },
      currentGraph,
      activePoolAddress: effectivePoolAddr,
      evidence: runner.evidence,
      prompt,
      overrides,
      intentCtx,
      fallbackNotice,
      plannerSource: "local",
      toolTrace: runner.trace,
      isVi,
    });
  };

  const executeUnleveragedClmmLpPlan = async (
    llmCallsUsed: number,
    fallbackNotice?: FallbackNotice | null,
    llmUsage: LlmUsageTelemetry | null = null,
  ): Promise<AgentGenUiResponse> => {
    return finalize(await buildUnleveragedClmmLpCandidate(fallbackNotice), llmCallsUsed, llmUsage);
  };

  const buildLocalFallbackCandidate = async (
    fallbackNotice?: FallbackNotice | null,
  ): Promise<AgentGenUiResponse> => {
    if (isGenUiEdit) {
      const targetGenUi = [...currentGraph.nodes]
        .reverse()
        .find((n) => n.kind === "genui-app");
      if (targetGenUi) {
        if (!runner.evidence.primaryPool && activePoolMeta) {
          runner.evidence.primaryPool = activePoolMeta;
          if (runner.evidence.pools.length === 0) {
            runner.evidence.pools = [activePoolMeta];
          }
        }
        const isVi = resolvedIsVi;
        return materializeActionPlan({
          plan: {
            action: "update_genui",
            targetNodeId: targetGenUi.id,
            reply: isVi
              ? `Đã cập nhật "${targetGenUi.title}".`
              : `Updated "${targetGenUi.title}".`,
            newNodes: targetGenUi.genUiApp
              ? [
                  {
                    kind: "genui-app",
                    title: targetGenUi.title,
                    poolAddress: targetGenUi.poolAddress,
                    genUiApp: targetGenUi.genUiApp,
                  },
                ]
              : [],
          },
          currentGraph,
          activePoolAddress: effectivePoolAddr,
          evidence: runner.evidence,
          prompt,
          overrides,
          intentCtx,
          fallbackNotice,
          plannerSource: "local",
          toolTrace: runner.trace,
          isVi,
        });
      }
    }

    if (isQuickVerdictPrompt(prompt, intentCtx.params)) {
      return buildQuickVerdictCandidate(fallbackNotice);
    }

    if (
      !isGenUiEdit &&
      (intentCtx.primaryIntent === "unleveraged-clmm-lp" ||
        intentCtx.flags.isPureUnleveragedClmmLp) &&
      !intentCtx.flags.hasLeverageOrBorrow &&
      !intentCtx.flags.hasLiquidStaking &&
      !intentCtx.flags.isSequentialChain &&
      !intentCtx.flags.hasHistoricalBacktest
    ) {
      return buildUnleveragedClmmLpCandidate(fallbackNotice);
    }

    return runDataFirstLocalFallback({
      prompt,
      currentGraph,
      activePoolAddress: effectivePoolAddr,
      runner,
      overrides,
      intentCtx,
      fallbackNotice,
      isVi: resolvedIsVi,
    });
  };

  const runLocalFallbackOrGenUiUpdate = async (
    llmCallsUsed: number,
    fallbackNotice?: FallbackNotice | null,
    llmUsage: LlmUsageTelemetry | null = null,
  ) => {
    return finalize(await buildLocalFallbackCandidate(fallbackNotice), llmCallsUsed, llmUsage);
  };

  const resolveLocalFallbackTier = (): FallbackNotice["tier"] => {
    if (
      intentCtx.primaryIntent === "multi-protocol-chain" ||
      isMultiProtocolChainPrompt(prompt, intentCtx.params)
    ) {
      return "composable-fallback";
    }
    if (
      intentCtx.primaryIntent === "multi-branch-allocation" ||
      intentCtx.primaryIntent === "leveraged-borrow" ||
      intentCtx.primaryIntent === "unleveraged-clmm-lp" ||
      intentCtx.primaryIntent === "dca-ladder" ||
      intentCtx.primaryIntent === "quick-verdict"
    ) {
      return "preset-fallback";
    }
    return "generic-fallback";
  };

  const buildPinnedEditFailureResponse = (
    reason: string,
    llmCallsUsed: number,
    llmUsage: LlmUsageTelemetry | null,
  ): AgentGenUiResponse => {
    const isVi = resolvedIsVi;
    const targetLabel = pinnedTarget?.label?.trim();
    const reply = isVi
      ? targetLabel
        ? `AI chưa thể hoàn tất chỉnh sửa cho "${targetLabel}" lúc này. Hãy nhấn Thử lại hoặc thử một yêu cầu ngắn gọn hơn.`
        : "AI chưa thể hoàn tất chỉnh sửa phần tử này lúc này. Hãy nhấn Thử lại hoặc thử một yêu cầu ngắn gọn hơn."
      : targetLabel
        ? `The AI editor couldn't complete the edit to "${targetLabel}" right now. Click Retry or try a simpler edit.`
        : "The AI editor couldn't complete this element edit right now. Click Retry or try a simpler edit.";
    return finalize(
      {
        action: "mutate_params",
        reply,
        toolTrace: runner.trace,
        followUpPrompts: isVi
          ? ["Thử lại chỉnh sửa này", "Đổi tên nhãn ngắn gọn hơn", "Thêm mốc -40%"]
          : ["Retry this edit", "Shorten this label", "Add a -40% shock row"],
        newlyAddedNodeIds: [],
        nextGraph: currentGraph,
        plannerSource: "local",
        mathAudit: null,
        fallbackNotice: {
          isFallback: true,
          tier: "generic-fallback",
          reason,
        },
      },
      llmCallsUsed,
      llmUsage,
    );
  };

  // Seed runner.evidence.primaryPool with the pinned node's pool (or active board pool when
  // targeting the same primary asset) so formulas evaluate against accurate live telemetry.
  const pinnedNodePool =
    pinnedNode?.poolAddress
      ? resolvedBoardPools.find((p) => p.address === pinnedNode.poolAddress) ?? null
      : null;
  const promptPrimarySym = intentCtx.primarySymbol ?? extractTargetTokenSymbol(prompt);
  if (hasPinnedTarget && (pinnedNodePool ?? activePoolMeta)) {
    const seedPool = (pinnedNodePool ?? activePoolMeta)!;
    runner.evidence.primaryPool = seedPool;
    if (!runner.evidence.pools.some((p) => p.address === seedPool.address)) {
      runner.evidence.pools = [seedPool, ...runner.evidence.pools];
    }
  } else if (
    activePoolMeta &&
    !runner.evidence.primaryPool &&
    isTrustedPoolForBaseSymbol(activePoolMeta, activePoolMeta.baseSymbol) &&
    (!promptPrimarySym ||
      isTrustedPoolForBaseSymbol(activePoolMeta, promptPrimarySym) ||
      ((promptPrimarySym.toUpperCase() === "JITOSOL" ||
        promptPrimarySym.toUpperCase() === "MSOL") &&
        isTrustedPoolForBaseSymbol(activePoolMeta, "SOL")))
  ) {
    runner.evidence.primaryPool = activePoolMeta;
    if (!runner.evidence.pools.some((p) => p.address === activePoolMeta.address)) {
      runner.evidence.pools = [activePoolMeta, ...runner.evidence.pools];
    }
  }

  // Deterministic Fast-Path 1: Composable multi-protocol Solana DeFi chains (0 LLM tokens)
  // Bypassed when user explicitly requests LLM synthesis via forceLlmRetry or pinnedTarget.
  const canUseComposableFastPath =
    !hasPinnedTarget &&
    !isGenUiEdit &&
    !forceLlmRetry &&
    intentCtx.primaryIntent === "multi-protocol-chain" &&
    intentCtx.params.protocolSteps.length >= 2 &&
    intentCtx.params.protocolSteps.every((step) =>
      Boolean(step.protocol && COMPOSABLE_CHAIN_FASTPATH_PROTOCOLS.has(step.protocol)),
    );
  if (canUseComposableFastPath) {
    return runLocalFallbackOrGenUiUpdate(
      0,
      {
        isFallback: false,
        tier: "composable-fallback",
        reason: "deterministic-fast-path",
      },
      null,
    );
  }

  // Deterministic Fast-Path 2: Pure unleveraged CLMM LP vs Spot/HODL (symmetric or asymmetric, 0 LLM tokens)
  // Guarantees exact V3/Orca math, zero Kamino/leverage hallucination, and 5/5 AST + semantic fidelity.
  // Bypassed when user explicitly requests LLM synthesis via forceLlmRetry or pinnedTarget.
  const canUseUnleveragedClmmLpFastPath =
    !hasPinnedTarget &&
    !isGenUiEdit &&
    !forceLlmRetry &&
    (intentCtx.primaryIntent === "unleveraged-clmm-lp" ||
      intentCtx.flags.isPureUnleveragedClmmLp ||
      isPureUnleveragedClmmLp(prompt, intentCtx.params)) &&
    !intentCtx.flags.hasLeverageOrBorrow &&
    !intentCtx.flags.hasLiquidStaking &&
    !intentCtx.flags.isSequentialChain &&
    !intentCtx.flags.hasHistoricalBacktest &&
    !isMultiBranchAllocationPrompt(prompt, intentCtx.params) &&
    !isQuickVerdictPrompt(prompt, intentCtx.params);
  if (canUseUnleveragedClmmLpFastPath) {
    return executeUnleveragedClmmLpPlan(
      0,
      {
        isFallback: false,
        tier: "preset-fallback",
        reason: "deterministic-fast-path",
      },
      null,
    );
  }

  // Deterministic Fast-Path 3: Pre-Trade Entry Safety Verdict (0 LLM tokens)
  // Fetches live Solana RPC + CoinGecko + Jupiter quote at exact entryUsd and unifies priceImpactPct
  // across verdict checks, warning count, alert banner, slippage KPI, and chat summary.
  // When forceLlmRetry is true, pre-grounds live risk + Jupiter evidence before calling the LLM!
  const isQuickVerdictRoute =
    !hasPinnedTarget &&
    !isGenUiEdit &&
    (intentCtx.primaryIntent === "quick-verdict" ||
      isQuickVerdictPrompt(prompt, intentCtx.params));
  if (isQuickVerdictRoute && !forceLlmRetry) {
    return executeQuickVerdictPlan(
      0,
      {
        isFallback: false,
        tier: "preset-fallback",
        reason: "deterministic-fast-path",
      },
      null,
    );
  }
  if (isQuickVerdictRoute && forceLlmRetry) {
    await groundQuickVerdictEvidence();
  }

  if (!apiKey) {
    if (hasPinnedTarget) {
      return buildPinnedEditFailureResponse("no_api_key", 0, null);
    }
    return runLocalFallbackOrGenUiUpdate(
      0,
      {
        isFallback: true,
        tier: resolveLocalFallbackTier(),
        reason: "no_api_key",
      },
      null,
    );
  }

  // Stage C: Run ReAct LLM Planner grounded in resolved intentCtx + live pool telemetry
  const sessionSummary = getSessionSummaryPrompt(session);
  const llmRes = await runLlmReActPlanner({
    prompt,
    currentGraph,
    effectivePoolAddr,
    activePoolMeta,
    resolvedBoardPools,
    conversationHistory,
    runner,
    overrides,
    intentCtx,
    pinnedTarget,
    locale: resolvedLocale,
    signal,
    baseUrl,
    apiKey,
    model,
    isThinkingDisabled,
    sessionSummary,
  });

  if (signal?.aborted) {
    const reason = signal.reason;
    if (reason instanceof Error) throw reason;
    const abortErr = new Error("Request aborted or turn deadline exceeded");
    abortErr.name = "AbortError";
    throw abortErr;
  }

  // Pinned Element Surgical Edit Path: NEVER overwrite existing dashboard with a creation fallback!
  if (hasPinnedTarget) {
    const pinnedPlanValid =
      Boolean(llmRes.plan) &&
      llmRes.plan!.action === "update_genui" &&
      llmRes.plan!.newNodes.some((n) => n.kind === "genui-app") &&
      llmRes.mathAudit?.verified === true;

    if (!pinnedPlanValid || !llmRes.plan) {
      return buildPinnedEditFailureResponse(
        llmRes.failureReason ?? "pinned_edit_failed",
        llmRes.llmCallsUsed,
        llmRes.usage ?? null,
      );
    }

    if (!runner.evidence.primaryPool && (pinnedNodePool ?? activePoolMeta)) {
      const fallbackPool = (pinnedNodePool ?? activePoolMeta)!;
      runner.evidence.primaryPool = fallbackPool;
      if (!runner.evidence.pools.some((p) => p.address === fallbackPool.address)) {
        runner.evidence.pools = [fallbackPool, ...runner.evidence.pools];
      }
    }

    const matchedPinnedTargetId =
      currentGraph.nodes.some(
        (n) => n.id === pinnedTarget!.nodeId && n.kind === "genui-app",
      )
        ? pinnedTarget!.nodeId
        : llmRes.plan.targetNodeId;

    const materialized = materializeActionPlan({
      plan: {
        ...llmRes.plan,
        action: "update_genui",
        ...(matchedPinnedTargetId ? { targetNodeId: matchedPinnedTargetId } : {}),
      },
      currentGraph,
      activePoolAddress: effectivePoolAddr,
      evidence: runner.evidence,
      prompt,
      overrides,
      intentCtx,
      pinnedTarget,
      fallbackNotice: {
        isFallback: false,
        tier: "llm",
      },
      plannerSource: "llm",
      toolTrace: runner.trace,
      mathAuditRepaired: llmRes.repaired,
      isVi: resolvedIsVi,
    });
    return finalize(materialized, llmRes.llmCallsUsed, llmRes.usage ?? null);
  }

  // Re-value intentCtx if LLM tool calls discovered a fresher trusted primary pool spotPrice
  if (
    runner.evidence.primaryPool &&
    isTrustedPoolForBaseSymbol(
      runner.evidence.primaryPool,
      runner.evidence.primaryPool.baseSymbol,
    )
  ) {
    const refreshedPrices = {
      ...priceMap,
      ...buildPriceMap(runner.evidence.pools),
      [runner.evidence.primaryPool.baseSymbol.toUpperCase()]:
        runner.evidence.primaryPool.priceUsd,
    };
    intentCtx = resolveIntentWithMarketPrices(intentCtx, refreshedPrices);
    overrides = intentCtx.overrides;
  }

  const isMultiProtocolChain =
    intentCtx.primaryIntent === "multi-protocol-chain" ||
    isMultiProtocolChainPrompt(prompt, intentCtx.params);

  const lpMisroutedWithoutGenUi =
    Boolean(llmRes.plan) &&
    isUnleveragedLpVsHodlPrompt(prompt, intentCtx.params) &&
    (llmRes.plan!.action === "branch" ||
      !llmRes.plan!.newNodes.some((n) => n.kind === "genui-app"));

  const lpSemanticMismatch =
    Boolean(llmRes.plan) &&
    (intentCtx.primaryIntent === "unleveraged-clmm-lp" ||
      intentCtx.flags.isPureUnleveragedClmmLp) &&
    !intentCtx.flags.hasLeverageOrBorrow &&
    llmRes.semanticFidelity?.status === "mismatch";

  const multiBranchMisrouted =
    Boolean(llmRes.plan) &&
    isMultiBranchAllocationPrompt(prompt, intentCtx.params) &&
    (llmRes.plan!.action === "branch" ||
      !llmRes.plan!.newNodes.some((n) => n.kind === "genui-app"));

  const multiProtocolChainMisrouted =
    Boolean(llmRes.plan) &&
    isMultiProtocolChain &&
    (llmRes.plan!.action === "branch" ||
      !llmRes.plan!.newNodes.some((n) => n.kind === "genui-app"));

  const multiStepMisrouted =
    Boolean(llmRes.plan) &&
    isMultiStepExecutionPrompt(prompt) &&
    (llmRes.plan!.action === "branch" ||
      !llmRes.plan!.newNodes.some(
        (n) => n.kind === "genui-app" || n.kind === "execution-flow",
      ));

  const llmHardErrorCount = getAuditHardErrorCount(llmRes.mathAudit);
  const multiProtocolMathFailed =
    Boolean(llmRes.plan) &&
    isMultiProtocolChain &&
    llmHardErrorCount > 0;

  const multiProtocolSemanticNotExact =
    Boolean(llmRes.plan) &&
    isMultiProtocolChain &&
    llmRes.semanticFidelity?.status !== "exact";

  const multiCompareMisrouted =
    Boolean(llmRes.plan) &&
    isMultiTokenComparePrompt(prompt) &&
    (llmRes.plan!.action === "branch" ||
      !llmRes.plan!.newNodes.some((n) => n.kind === "multi-compare"));

  const hasStructuralRoutingFailure =
    lpMisroutedWithoutGenUi ||
    multiBranchMisrouted ||
    multiCompareMisrouted ||
    multiProtocolChainMisrouted ||
    multiStepMisrouted;

  const materializeLlmCandidate = async (): Promise<AgentGenUiResponse> => {
    if (!runner.evidence.primaryPool && activePoolMeta) {
      runner.evidence.primaryPool = activePoolMeta;
      if (runner.evidence.pools.length === 0) {
        runner.evidence.pools = [activePoolMeta];
      }
    }
    // Only fetch 90d historical candles when explicitly requested for a backtest or for
    // pure unleveraged CLMM LP vs HODL — NEVER unconditionally fetch 90d candles for bespoke
    // DCA/TP ladders, Kamino supply, or multi-branch portfolio specs when no backtest was asked!
    const poolForOhlcv = runner.evidence.primaryPool ?? activePoolMeta;
    const shouldEnrichOhlcv =
      Boolean(intentCtx.flags.hasHistoricalBacktest) ||
      (!intentCtx.flags.hasLeverageOrBorrow &&
        isUnleveragedLpVsHodlPrompt(prompt, intentCtx.params));
    if (
      poolForOhlcv &&
      (!runner.evidence.ohlcvCandles || runner.evidence.ohlcvCandles.length < 3) &&
      shouldEnrichOhlcv
    ) {
      await runner.analyzeOhlcvVolatility90d({
        poolAddress: poolForOhlcv.address,
        spotPrice: poolForOhlcv.priceUsd,
        capitalUsd: overrides.capitalUsd,
      });
    }
    return materializeActionPlan({
      plan: llmRes.plan!,
      currentGraph,
      activePoolAddress: effectivePoolAddr,
      evidence: runner.evidence,
      prompt,
      overrides,
      intentCtx,
      fallbackNotice: {
        isFallback: false,
        tier: "llm",
      },
      plannerSource: "llm",
      toolTrace: runner.trace,
      mathAuditRepaired: llmRes.repaired,
      isVi: resolvedIsVi,
    });
  };

  if (
    llmRes.plan &&
    !hasStructuralRoutingFailure &&
    !lpSemanticMismatch &&
    !multiProtocolMathFailed &&
    !multiProtocolSemanticNotExact
  ) {
    return finalize(await materializeLlmCandidate(), llmRes.llmCallsUsed, llmRes.usage ?? null);
  }

  const fallbackReason = multiProtocolMathFailed
    ? "math-audit-failed"
    : multiProtocolSemanticNotExact || lpSemanticMismatch
      ? "semantic-mismatch"
      : hasStructuralRoutingFailure
        ? "routing_rejected"
        : (llmRes.failureReason ?? "llm_unavailable");

  const fallbackNotice: FallbackNotice = {
    isFallback: true,
    tier: resolveLocalFallbackTier(),
    reason: fallbackReason,
  };

  // Best-Candidate Selection (Anti-Blind-Downgrade):
  // When the LLM produced a structurally valid plan (no routing violation) and we are considering
  // falling back due to math or semantic audit gaps, directly compare the LLM plan vs the local
  // fallback candidate and NEVER downgrade to a worse fallback.
  if (llmRes.plan && !hasStructuralRoutingFailure) {
    const traceCountBeforeFallback = runner.trace.length;
    const fallbackCandidate = await buildLocalFallbackCandidate(fallbackNotice);
    const decision = selectBestGenUiCandidate(
      {
        mathAudit: llmRes.mathAudit,
        semanticFidelity: llmRes.semanticFidelity ?? llmRes.mathAudit?.semanticFidelity ?? null,
      },
      {
        mathAudit: fallbackCandidate.mathAudit ?? null,
        semanticFidelity: fallbackCandidate.mathAudit?.semanticFidelity ?? null,
      },
    );
    if (decision.winner === "llm") {
      runner.trace.length = traceCountBeforeFallback;
      return finalize(await materializeLlmCandidate(), llmRes.llmCallsUsed, llmRes.usage ?? null);
    }
    const fbMissingProtocols =
      fallbackCandidate.mathAudit?.semanticFidelity?.missingProtocols ?? [];
    const reconciledFallback: AgentGenUiResponse =
      fbMissingProtocols.length > 0 && fallbackCandidate.fallbackNotice
        ? {
            ...fallbackCandidate,
            fallbackNotice: {
              ...fallbackCandidate.fallbackNotice,
              droppedElements: fbMissingProtocols,
            },
          }
        : fallbackCandidate;
    return finalize(reconciledFallback, llmRes.llmCallsUsed, llmRes.usage ?? null);
  }

  return runLocalFallbackOrGenUiUpdate(
    llmRes.llmCallsUsed,
    fallbackNotice,
    llmRes.usage ?? null,
  );
}
