import {
  buildExecutionFlowFromGenUi,
  isMultiStepExecutionPrompt,
  resolveLiveStepMetrics,
  type ExecutionFlowConfig,
  type ExecutionStepSpec,
} from "@/lib/execution-flow";
import type { GenUiMathAudit } from "@/lib/genui-engine";
import {
  getOrCreateHarnessSession,
  getSessionSummaryPrompt,
  recordSessionAudit,
  recordSessionEvidence,
} from "@/lib/harness/session-store";
import {
  evaluatePreTradeVerdict,
  formatPreTradeVerdictHeadline,
  type PreTradeCheckItem,
  type PreTradeVerdictSummary,
} from "@/lib/solana-onchain";
import type { SolanaPool } from "@/lib/types";
import {
  extractParamOverrides,
  extractTargetTokenSymbol,
  runDataFirstLocalFallback,
} from "./genui/heuristics";
import { formatUsdCompact } from "@/lib/format";
import { fetchSolanaPools } from "@/lib/coingecko";
import {
  classifyOutOfScopeOrInvalidPrompt,
  classifyPromptIntent,
  isGenUiModificationPrompt,
  isHistoricalBacktestPrompt,
  isMultiBranchAllocationPrompt,
  isMultiPoolStrategyPrompt,
  isMultiProtocolChainPrompt,
  isPureUnleveragedClmmLp,
  isQuickVerdictPrompt,
  isUnleveragedLpVsHodlPrompt,
  isVietnamesePrompt,
  isWalletSurgeryPrompt,
  resolveIntentWithMarketPrices,
  shouldRouteToGenUiUpdate,
  type PromptIntentContext,
} from "./genui/intent";
import { runLlmReActPlanner } from "./genui/llm-planner";
import { materializeActionPlan } from "./genui/materialize";
import {
  buildClmmLpVsHodlSpec,
  buildMultiPoolLossBudgetSpec,
  buildQuickVerdictGenUiSpec,
  buildVerdictChecklistFromEvidence,
  buildWalletSurgerySpec,
} from "./genui/presets";
import { AgentToolRunner, resolvePoolByAddress } from "./genui/tools";
import type {
  AgentGenUiRequest,
  AgentGenUiResponse,
  ConversationTurn,
  FallbackNotice,
  LlmUsageTelemetry,
} from "./genui/types";

export type {
  AgentGenUiRequest,
  AgentGenUiResponse,
  ConversationTurn,
  ExecutionFlowConfig,
  ExecutionStepSpec,
  GenUiMathAudit,
  LlmUsageTelemetry,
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

const COMPOSABLE_CHAIN_FASTPATH_PROTOCOLS = new Set<string>([
  "jito",
  "marinade",
  "kamino",
  "marginfi",
  "jupiter",
  "orca",
  "raydium",
  "meteora",
]);

export async function runAgentGenUi(
  req: AgentGenUiRequest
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
    onTrace,
  } = req;
  const resolvedIsVi =
    locale === "vi"
      ? true
      : locale === "en"
        ? false
        : isVietnamesePrompt(prompt);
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

  const apiKey = process.env.LLM_API_KEY?.trim();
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
  const uniqueBoardPoolAddrs = Array.from(
    new Set(
      [
        effectivePoolAddr,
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

  const buildPriceMap = (pools: SolanaPool[]): Record<string, number> => {
    const map: Record<string, number> = {};
    for (const p of pools) {
      if (p.baseSymbol && Number.isFinite(p.priceUsd) && p.priceUsd > 0) {
        map[p.baseSymbol.toUpperCase()] = p.priceUsd;
      }
    }
    return map;
  };

  let priceMap = buildPriceMap(resolvedBoardPools);
  const principalToken = intentCtx.params.capital.principal;
  if (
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
    const resolvedChecklist =
      response.verdictChecklist ??
      (runner.evidence.risk || runner.evidence.jupiter
        ? buildVerdictChecklistFromEvidence(
            runner.evidence,
            runner.evidence.primaryPool ?? activePoolMeta,
            overrides.capitalUsd ?? runner.evidence.jupiter?.quote.amountUsd,
            20,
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

  const isGenUiEdit = shouldRouteToGenUiUpdate(prompt, currentGraph);

  // Input Guardrail: reject EVM 0x addresses, malformed mint strings, and off-topic chatter
  // politely in the user's active locale without spawning tabs or attaching stale math audits.
  const outOfScopeReason = classifyOutOfScopeOrInvalidPrompt(prompt, isGenUiEdit);
  if (outOfScopeReason) {
    const isVi = resolvedIsVi;
    const reply =
      outOfScopeReason === "evm-address"
        ? isVi
          ? "Địa chỉ bắt đầu bằng `0x...` thuộc mạng EVM (Ethereum/Base/Arbitrum), không phải địa chỉ Solana. DaNeon chỉ hỗ trợ token mint, pool và ví chuẩn Solana Base58 (32–44 ký tự) hoặc tên miền `.sol` (ví dụ `toly.sol`)."
          : "Addresses starting with `0x...` belong to EVM networks (Ethereum/Base/Arbitrum), not Solana. DaNeon only supports Solana Base58 mints, pools, and wallets (32–44 characters) or `.sol` domains (e.g. `toly.sol`)."
        : outOfScopeReason === "invalid-address"
          ? isVi
            ? "Chuỗi bạn vừa nhập không phải địa chỉ mint, pool hay ví Solana Base58 hợp lệ (địa chỉ Solana dài 32–44 ký tự Base58, không chứa ký tự đặc biệt hay `0/O/I/l`). Hãy dán đúng địa chỉ Solana hoặc nhập mã token như `SOL`, `JUP`, `PAXG`, `NVDAx`."
            : "That input is not a valid Solana Base58 mint, pool, or wallet address (Solana addresses are 32–44 Base58 characters without special symbols or `0/O/I/l`). Paste a valid Solana address or try a ticker such as `SOL`, `JUP`, `PAXG`, or `NVDAx`."
          : isVi
            ? "Mình là trợ lý giao dịch & phân tích định lượng Solana (DaNeon), nên không hỗ trợ các câu hỏi ngoài chủ đề tài chính/crypto. Bạn có thể nhờ mình kiểm tra an toàn token Solana, so sánh 3 chiến lược LP + RWA, backtest 90 ngày, hoặc phẫu thuật Ví Demo nhé!"
            : "I'm DaNeon, a Solana trading and quantitative DeFi assistant, so I can't answer off-topic questions. Ask me to run a pre-trade safety verdict on a Solana token, compare 3 LP + RWA strategies, run a 90-day backtest, or audit your Demo wallet!";

    const followUpPrompts = isVi
      ? [
          "Vào $500 SOL ngay lúc này có an toàn không?",
          "Tôi có $3,000, không muốn lỗ quá $300 nếu thị trường sập -30% — đề xuất 3 phương án",
          "Phẫu thuật Ví Demo của tôi và tái cân bằng sang PAXG",
        ]
      : [
          "Is entering $500 SOL right now safe?",
          "I have $3,000 and max loss $300 on a -30% crash — propose 3 options",
          "Audit my Demo Wallet and rebalance into PAXG",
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
  if (!isGenUiEdit && isMultiPoolStrategyPrompt(prompt)) {
    const isVi = resolvedIsVi;
    const capitalUsd = overrides.capitalUsd ?? 3_000;
    const maxLossUsd = overrides.maxLossUsd ?? Math.round(capitalUsd * 0.1);
    const horizonDays = overrides.horizonDays ?? 30;
    const scan = await runner.scanMultiPoolStrategies({ capitalUsd });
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
          ? `Đã quét ${scan.scannedCount} pool Solana & RWA (lọc ${scan.filteredOutCount} pool rủi ro, σ 90d = ${scan.primaryCrypto.sigmaAnnualPct}%). Mở Bàn 3 Phương án tự cân tỷ trọng LP + PAXG + USDC giữ lỗ -30% trong ngân sách ${formatUsdCompact(maxLossUsd)}.`
          : `Scanned ${scan.scannedCount} Solana & RWA pools (filtered ${scan.filteredOutCount} risky, 90d σ=${scan.primaryCrypto.sigmaAnnualPct}%). Built the 3-Option Desk auto-sizing LP + PAXG + USDC to keep -30% crash loss within ${formatUsdCompact(maxLossUsd)}.`,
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
  if (!isGenUiEdit && isWalletSurgeryPrompt(prompt)) {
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
      ? isVi
        ? "Ví Demo"
        : "Demo Wallet"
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
      ? `Phẫu thuật ${report.label}`
      : `Surgery · ${report.label}`;
    const dedupedGraph = pruneDuplicatePresetGraph(
      (n) =>
        n.kind === "genui-app" &&
        (n.title.trim().toLowerCase() === nodeTitle.toLowerCase() ||
          (useDemoPortfolio &&
            /phẫu thuật ví demo|demo \$1k wallet surgery|surgery · demo/i.test(n.title))),
    );
    const action = dedupedGraph.nodes.length > 0 ? "tail_chain" : "replace";
    const poolAddr = rebalanceTargetPool?.address || activePoolMeta?.address || effectivePoolAddr;
    const materialized = materializeActionPlan({
      plan: {
        action,
        suggestedPreset: isStableTreasury ? "top-solana" : "rwa",
        filterQuery: rebalanceTargetPool?.baseSymbol || (isStableTreasury ? "SOL" : "PAXG"),
        reply: isVi
          ? `Đã phẫu thuật ví ${report.label} (${formatUsdCompact(report.totalValueUsd)} · ${report.tokenCount} token · ${report.riskySharePct.toFixed(0)}% tài sản rủi ro · ${report.token2022Count} Token-2022 · ${report.redFlagCount} cảnh báo). Kéo thanh tái cân bằng để xem lỗ Trước → Sau và đẩy lệnh mua ${rebalanceTargetPool?.baseSymbol ?? "PAXG"} sang Swap.`
          : `Audited ${report.label} (${formatUsdCompact(report.totalValueUsd)} · ${report.tokenCount} holdings · ${report.riskySharePct.toFixed(0)}% volatile · ${report.token2022Count} Token-2022 · ${report.redFlagCount} alert(s)). Drag the rebalance slider to inspect Before → After impact and push the ${rebalanceTargetPool?.baseSymbol ?? "PAXG"} rebalance leg to Swap.`,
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
            edgeLabel: isVi ? "Phẫu thuật Ví" : "Wallet Surgery",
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

  // Flagship Route 3: Real 90-Day Historical OHLCV Backtest (CLMM LP vs HODL)
  if (!isGenUiEdit && isHistoricalBacktestPrompt(prompt)) {
    const isVi = resolvedIsVi;
    const mentioned = extractTargetTokenSymbol(prompt);
    let pool: SolanaPool | null = activePoolMeta;
    if (mentioned && (!pool || pool.baseSymbol.toUpperCase() !== mentioned.toUpperCase())) {
      await runner.searchCoinGeckoPools({ query: mentioned });
      pool = runner.evidence.primaryPool ?? pool;
    } else if (!pool) {
      await runner.searchCoinGeckoPools({ query: "SOL" });
      pool = runner.evidence.primaryPool ?? null;
    }
    if (pool && !runner.evidence.primaryPool) {
      runner.evidence.primaryPool = pool;
      if (runner.evidence.pools.length === 0) {
        runner.evidence.pools = [pool];
      }
    }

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
      capitalUsd,
      rangePct,
      rangeMinPct: backtestLower !== undefined ? -Math.abs(backtestLower) : overrides.rangeMinPct,
      rangeMaxPct: backtestUpper !== undefined ? Math.abs(backtestUpper) : overrides.rangeMaxPct,
      horizonDays: intentCtx.params.horizonDays ?? overrides.horizonDays ?? 90,
      isVi,
      candles90d: runner.evidence.ohlcvCandles,
      ohlcvSource: runner.evidence.ohlcvSource,
    });
    const vol = runner.evidence.volatility;
    const action = currentGraph.nodes.length > 0 ? "tail_chain" : "replace";
    const poolAddr = pool?.address || effectivePoolAddr;
    const materialized = materializeActionPlan({
      plan: {
        action,
        reply: isVi
          ? `Đã tải ${runner.evidence.ohlcvCandles?.length ?? 0} nến ngày thật CoinGecko Pro cho ${sym}/${quoteSym}${vol ? ` (σ=${vol.sigmaAnnualPct}%/năm, Max DD ${vol.maxDrawdown90dPct}%)` : ""}. Kéo thanh trượt biên khung giá hoặc vốn để backtest 90 ngày tức thì ngay trên trình duyệt.`
          : `Loaded ${runner.evidence.ohlcvCandles?.length ?? 0} real CoinGecko Pro daily candles for ${sym}/${quoteSym}${vol ? ` (σ=${vol.sigmaAnnualPct}%/yr, Max DD ${vol.maxDrawdown90dPct}%)` : ""}. Drag range or capital sliders for instant browser-side 90d backtest replay.`,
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

  const resolveFastPathTargetPool = async (
    targetSymbol: string | null | undefined,
  ): Promise<SolanaPool | null> => {
    const cleanSym = targetSymbol?.trim() || null;
    const upper = cleanSym?.toUpperCase() ?? null;
    let pool: SolanaPool | null = activePoolMeta;
    if (upper && (!pool || pool.baseSymbol.toUpperCase() !== upper)) {
      const existingMatch =
        runner.evidence.pools.find((p) => p.baseSymbol.toUpperCase() === upper) ??
        resolvedBoardPools.find((p) => p.baseSymbol.toUpperCase() === upper) ??
        null;
      if (existingMatch) {
        pool = existingMatch;
      } else {
        await runner.searchCoinGeckoPools({ query: cleanSym! });
        pool =
          runner.evidence.pools.find((p) => p.baseSymbol.toUpperCase() === upper) ??
          runner.evidence.primaryPool ??
          pool;
      }
    } else if (!pool) {
      await runner.searchCoinGeckoPools({ query: "SOL" });
      pool = runner.evidence.primaryPool ?? null;
    }
    if (pool) {
      runner.evidence.primaryPool = pool;
      if (!runner.evidence.pools.some((p) => p.address === pool!.address)) {
        runner.evidence.pools = [pool, ...runner.evidence.pools];
      }
      if (!runner.evidence.poolsByMint) runner.evidence.poolsByMint = {};
      if (pool.baseMint && !runner.evidence.poolsByMint[pool.baseMint]) {
        runner.evidence.poolsByMint[pool.baseMint] = pool;
      }
    }
    return pool;
  };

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

  const executeQuickVerdictPlan = async (
    llmCallsUsed: number,
    fallbackNotice?: FallbackNotice | null,
    llmUsage: LlmUsageTelemetry | null = null,
  ): Promise<AgentGenUiResponse> => {
    const isVi = resolvedIsVi;
    const { pool, capitalUsd, mentioned } = await groundQuickVerdictEvidence();
    const sym = pool?.baseSymbol ?? mentioned ?? "SOL";
    // Unified stopLossPct=20 and exact live Jupiter priceImpactPct across verdict, alert banner, KPI & chat summary
    const verdict = buildVerdictChecklistFromEvidence(runner.evidence, pool, capitalUsd, 20);
    const spec = buildQuickVerdictGenUiSpec({
      pool,
      evidence: runner.evidence,
      capitalUsd,
      isVi,
    });
    const verdictHeadline = formatPreTradeVerdictHeadline(verdict, isVi);
    const action = currentGraph.nodes.length > 0 ? "tail_chain" : "replace";
    const materialized = materializeActionPlan({
      plan: {
        action,
        reply: isVi
          ? `${verdictHeadline} cho ${sym} — đã mở Micro-App đo trượt giá thật & lỗ tối đa.`
          : `${verdictHeadline} for ${sym} — opened live slippage & max-loss Verdict Micro-App.`,
        newNodes: [
          ...(action === "replace"
            ? [
                {
                  kind: "pool-root" as const,
                  title: `${sym}/${pool?.quoteSymbol ?? "USDC"} Chart`,
                  poolAddress: pool?.address || effectivePoolAddr,
                  params: { capitalUsd },
                },
              ]
            : []),
          {
            kind: "genui-app" as const,
            title: isVi ? `Phán quyết nhanh ${sym}` : `${sym} Pre-Trade Verdict`,
            edgeLabel: isVi ? "Phán quyết" : "Verdict",
            poolAddress: pool?.address || effectivePoolAddr,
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
    return finalize(materialized, llmCallsUsed, llmUsage);
  };

  const executeUnleveragedClmmLpPlan = async (
    llmCallsUsed: number,
    fallbackNotice?: FallbackNotice | null,
    llmUsage: LlmUsageTelemetry | null = null,
  ): Promise<AgentGenUiResponse> => {
    const isVi = resolvedIsVi;
    const pairPrimary = intentCtx.params.lp?.pairSymbols?.[0] ?? null;
    const mentioned = pairPrimary ?? intentCtx.primarySymbol ?? extractTargetTokenSymbol(prompt);
    const pool = await resolveFastPathTargetPool(mentioned);
    if (pool?.baseSymbol && pool.priceUsd > 0) {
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
      capitalUsd,
      rangePct,
      rangeMinPct,
      rangeMaxPct,
      horizonDays,
      isVi,
    });

    const rangeBadge = isAsymmetric ? `-${lowerPct}%/+${upperPct}%` : `±${rangePct}%`;
    const rangeDescVi = isAsymmetric
      ? `khung bất đối xứng -${lowerPct}% đến +${upperPct}%`
      : `khung ±${rangePct}%`;
    const rangeDescEn = isAsymmetric
      ? `asymmetric -${lowerPct}% to +${upperPct}% range`
      : `±${rangePct}% range`;
    const action = currentGraph.nodes.length > 0 ? "tail_chain" : "replace";
    const poolAddr = pool?.address || effectivePoolAddr;
    const materialized = materializeActionPlan({
      plan: {
        action,
        reply: isVi
          ? `Đã dựng mô hình nạp ${formatUsdCompact(capitalUsd)} vào pool LP ${sym}/${quoteSym} ${rangeDescVi} trong ${horizonDays} ngày (không đòn bẩy), so sánh trực tiếp với giữ Spot & HODL.`
          : `Built unleveraged ${formatUsdCompact(capitalUsd)} ${sym}/${quoteSym} CLMM LP model (${rangeDescEn}, ${horizonDays}d) compared directly against Spot & HODL.`,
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
    return finalize(materialized, llmCallsUsed, llmUsage);
  };

  const runLocalFallbackOrGenUiUpdate = async (
    llmCallsUsed: number,
    fallbackNotice?: FallbackNotice | null,
    llmUsage: LlmUsageTelemetry | null = null,
  ) => {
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
        const materialized = materializeActionPlan({
          plan: {
            action: "update_genui",
            targetNodeId: targetGenUi.id,
            reply: isVi
              ? `Đã giữ đúng ngữ cảnh Micro-App "${targetGenUi.title}" và cập nhật trực tiếp tại chỗ theo yêu cầu của bạn.`
              : `Kept your active Micro-App "${targetGenUi.title}" in place and applied your requested update.`,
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
        return finalize(materialized, llmCallsUsed, llmUsage);
      }
    }

    if (isQuickVerdictPrompt(prompt, intentCtx.params)) {
      return executeQuickVerdictPlan(llmCallsUsed, fallbackNotice, llmUsage);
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
      return executeUnleveragedClmmLpPlan(llmCallsUsed, fallbackNotice, llmUsage);
    }

    const localResp = await runDataFirstLocalFallback({
      prompt,
      currentGraph,
      activePoolAddress: effectivePoolAddr,
      runner,
      overrides,
      intentCtx,
      fallbackNotice,
      isVi: resolvedIsVi,
    });
    return finalize(localResp, llmCallsUsed, llmUsage);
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

  // Seed runner.evidence.primaryPool with the active board pool when the prompt targets that
  // same primary asset (prevents secondary hedge lookups like PAXG from hijacking primaryPool!).
  const promptPrimarySym = intentCtx.primarySymbol ?? extractTargetTokenSymbol(prompt);
  if (
    activePoolMeta &&
    !runner.evidence.primaryPool &&
    (!promptPrimarySym ||
      activePoolMeta.baseSymbol.toUpperCase() === promptPrimarySym.toUpperCase() ||
      (promptPrimarySym.toUpperCase() === "JITOSOL" &&
        activePoolMeta.baseSymbol.toUpperCase() === "SOL"))
  ) {
    runner.evidence.primaryPool = activePoolMeta;
    if (!runner.evidence.pools.some((p) => p.address === activePoolMeta.address)) {
      runner.evidence.pools = [activePoolMeta, ...runner.evidence.pools];
    }
  }

  // Deterministic Fast-Path 1: Composable multi-protocol Solana DeFi chains (0 LLM tokens)
  // Bypassed when user explicitly requests LLM synthesis via forceLlmRetry.
  const canUseComposableFastPath =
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
  // Bypassed when user explicitly requests LLM synthesis via forceLlmRetry.
  const canUseUnleveragedClmmLpFastPath =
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
    baseUrl,
    apiKey,
    model,
    isThinkingDisabled,
    sessionSummary,
  });

  // Re-value intentCtx if LLM tool calls discovered a fresher primary pool spotPrice
  if (runner.evidence.primaryPool?.priceUsd && runner.evidence.primaryPool.priceUsd > 0) {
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

  const multiProtocolMathFailed =
    Boolean(llmRes.plan) &&
    isMultiProtocolChain &&
    llmRes.mathAudit?.verified !== true;

  const multiProtocolSemanticNotExact =
    Boolean(llmRes.plan) &&
    isMultiProtocolChain &&
    llmRes.semanticFidelity?.status !== "exact";

  if (
    llmRes.plan &&
    !lpMisroutedWithoutGenUi &&
    !lpSemanticMismatch &&
    !multiBranchMisrouted &&
    !multiProtocolChainMisrouted &&
    !multiStepMisrouted &&
    !multiProtocolMathFailed &&
    !multiProtocolSemanticNotExact
  ) {
    if (!runner.evidence.primaryPool && activePoolMeta) {
      runner.evidence.primaryPool = activePoolMeta;
      if (runner.evidence.pools.length === 0) {
        runner.evidence.pools = [activePoolMeta];
      }
    }
    // Enrich unleveraged LP / hedge / DCA GenUI responses with real 90d CoinGecko Pro candles
    // (skip auto-appending unleveraged 90d backtests on leveraged/isolated-collateral chains unless asked)
    const poolForOhlcv = runner.evidence.primaryPool ?? activePoolMeta;
    const shouldEnrichOhlcv =
      (!intentCtx.flags.hasLeverageOrBorrow || intentCtx.flags.hasHistoricalBacktest) &&
      (isUnleveragedLpVsHodlPrompt(prompt, intentCtx.params) ||
        llmRes.plan.newNodes.some((n) => n.kind === "genui-app"));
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
    const materialized = materializeActionPlan({
      plan: llmRes.plan,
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
    return finalize(materialized, llmRes.llmCallsUsed, llmRes.usage ?? null);
  }

  const fallbackReason = multiProtocolMathFailed
    ? "math-audit-failed"
    : multiProtocolSemanticNotExact || lpSemanticMismatch
      ? "semantic-mismatch"
      : lpMisroutedWithoutGenUi ||
          multiBranchMisrouted ||
          multiProtocolChainMisrouted ||
          multiStepMisrouted
        ? "routing_rejected"
        : (llmRes.failureReason ?? "llm_unavailable");

  return runLocalFallbackOrGenUiUpdate(
    llmRes.llmCallsUsed,
    {
      isFallback: true,
      tier: resolveLocalFallbackTier(),
      reason: fallbackReason,
      ...(llmRes.semanticFidelity?.missingProtocols.length
        ? { droppedElements: llmRes.semanticFidelity.missingProtocols }
        : {}),
    },
    llmRes.usage ?? null,
  );
}
