import { fetchSolanaPools } from "@/lib/coingecko";
import {
  buildExecutionFlowFromGenUi,
  isMultiStepExecutionPrompt,
  resolveLiveStepMetrics,
  type ExecutionFlowConfig,
  type ExecutionStepSpec,
} from "@/lib/execution-flow";
import { formatUsdCompact } from "@/lib/format";
import { type GenUiMathAudit } from "@/lib/genui-engine";
import {
  fromPinnedElementContext,
  tryApplyLocalGenUiPatch,
} from "@/lib/genui/element-patch";
import { buildVerdictChecklistFromEvidence } from "@/lib/genui/presets/quick-verdict";
import { buildWalletSurgerySpec } from "@/lib/genui/presets/wallet-surgery";
import { AgentToolRunner, resolvePoolByAddress } from "@/lib/genui/tools";
import type {
  AgentGenUiRequest,
  AgentGenUiResponse,
  ConversationTurn,
  FallbackNotice,
  LlmUsageTelemetry,
  PinnedElementContext,
} from "@/lib/genui/types";
import {
  getOrCreateHarnessSession,
  recordSessionAudit,
  recordSessionEvidence,
} from "@/lib/harness/session-store";
import {
  evaluatePreTradeVerdict,
  type PreTradeCheckItem,
  type PreTradeVerdictSummary,
} from "@/lib/solana-onchain";
import { KNOWN_SOL_DOMAINS } from "@/lib/solana-wallet-client";
import {
  appendNodeToGraph,
  buildFollowUpPromptsForIR,
  buildPoolBySymbolMap,
  buildStarterFallbackIR,
  compileStrategyIR,
  detectLocaleSimple,
  detectStructuralInvalidAddress,
  fetchEvidenceForStrategyIR,
  inferPresetForAsset,
  mergePreservedGenUiValues,
  patchPinnedGenUiSpecWithLlm,
  resolveAssetPriceUsd,
  stripTrailingSlashes,
  translatePromptToStrategyIR,
  tryParseExplicitCommandToIR,
  type StrategyIR,
} from "@/lib/strategy-ir";
import type { SolanaPool } from "@/lib/types";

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
  evaluatePreTradeVerdict,
  isMultiStepExecutionPrompt,
  resolveLiveStepMetrics,
};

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
): { useDemo: boolean; address?: string; label: string } {
  const clean = rawTarget?.trim() ?? "";
  const lower = clean.toLowerCase();
  if ((lower === "demo" || lower === "paper") && demoPortfolio && demoPortfolio.holdings.length > 0) {
    return { useDemo: true, label: "Demo" };
  }
  if (lower && lower in KNOWN_SOL_DOMAINS) {
    return { useDemo: false, address: KNOWN_SOL_DOMAINS[lower], label: clean };
  }
  if (clean.length >= 32 && clean.length <= 44 && !clean.includes(" ")) {
    const label =
      clean === TOLY_WALLET_ADDRESS
        ? "toly.sol"
        : `${clean.slice(0, 4)}…${clean.slice(-4)}`;
    return { useDemo: false, address: clean, label };
  }
  if (connectedWalletAddress && connectedWalletAddress.trim().length >= 32) {
    const addr = connectedWalletAddress.trim();
    return {
      useDemo: false,
      address: addr,
      label: `${addr.slice(0, 4)}…${addr.slice(-4)}`,
    };
  }
  return { useDemo: false, address: TOLY_WALLET_ADDRESS, label: "toly.sol" };
}

/**
 * Single Unified Execution Pipeline powered by Typed Strategy IR Compiler:
 * Prompt -> (1 LLM call -> Zod Strict StrategyIR) -> Live Evidence -> Deterministic StrategyCompiler -> GenUiAppSpec + 2D DAG.
 */
export async function runAgentGenUi(
  req: AgentGenUiRequest & { signal?: AbortSignal },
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
    pinnedTarget = null,
    onTrace,
    signal,
  } = req;

  const uiLocale = locale ?? detectLocaleSimple(prompt, locale);
  const session = getOrCreateHarnessSession(incomingSessionId);
  const runner = new AgentToolRunner(onTrace, session.sessionId, uiLocale);

  const apiKey = process.env.LLM_API_KEY?.trim() || process.env.DEEPSEEK_API_KEY?.trim() || "";
  const baseUrl = stripTrailingSlashes(process.env.LLM_BASE_URL?.trim() || "https://api.deepseek.com/v1");
  const model = process.env.LLM_MODEL?.trim() || "deepseek-chat";
  const isThinkingDisabled =
    process.env.LLM_THINKING?.toLowerCase() === "disabled" || baseUrl.includes("deepseek.com");

  // Resolve board pools for accurate spot snapshot & symbol context
  const effectivePoolAddr =
    activePoolAddress || currentGraph.nodes.find((n) => n.poolAddress)?.poolAddress || "";
  const pinnedNode = pinnedTarget
    ? currentGraph.nodes.find((n) => n.id === pinnedTarget.nodeId)
    : undefined;
  const boardAddrs = Array.from(
    new Set(
      [
        effectivePoolAddr,
        ...(pinnedNode?.poolAddress ? [pinnedNode.poolAddress] : []),
        ...currentGraph.nodes.filter((n) => n.kind === "pool-root" && n.poolAddress).map((n) => n.poolAddress),
      ].filter(Boolean),
    ),
  );
  const rawBoardPools = (await Promise.all(boardAddrs.map((a) => resolvePoolByAddress(a)))).filter(
    (p): p is SolanaPool => p !== null,
  );
  const rawActivePool =
    rawBoardPools.find((p) => p.address === effectivePoolAddr) ?? rawBoardPools[0] ?? null;
  const activePoolMeta: SolanaPool | null =
    rawActivePool &&
    typeof activeSpotPriceUsd === "number" &&
    Number.isFinite(activeSpotPriceUsd) &&
    activeSpotPriceUsd > 0 &&
    Math.abs(activeSpotPriceUsd - rawActivePool.priceUsd) / Math.max(rawActivePool.priceUsd, 1e-6) <= 0.25
      ? { ...rawActivePool, priceUsd: activeSpotPriceUsd }
      : rawActivePool;
  const resolvedBoardPools: SolanaPool[] = activePoolMeta
    ? [activePoolMeta, ...rawBoardPools.filter((p) => p.address !== activePoolMeta.address)]
    : rawBoardPools;

  const finalize = (
    res: AgentGenUiResponse,
    llmCallsUsed: number,
    llmUsage: LlmUsageTelemetry | null = null,
  ): AgentGenUiResponse => {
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

  // 1. Inspect-to-Edit Surgical Patch Path (local 0ms patch first, then 1-call LLM patch)
  if (pinnedTarget) {
    const targetNode =
      currentGraph.nodes.find((n) => n.id === pinnedTarget.nodeId && n.kind === "genui-app") ??
      [...currentGraph.nodes].reverse().find((n) => n.kind === "genui-app");
    const targetPool =
      (targetNode?.poolAddress
        ? resolvedBoardPools.find((p) => p.address === targetNode.poolAddress)
        : undefined) ?? activePoolMeta;

    if (!targetNode?.genUiApp) {
      return finalize(
        {
          action: "mutate_params",
          reply: uiLocale === "vi" ? "Không tìm thấy bảng mô phỏng để chỉnh sửa." : "Target simulation panel not found.",
          toolTrace: [],
          followUpPrompts: [],
          newlyAddedNodeIds: [],
          nextGraph: currentGraph,
          plannerSource: "local",
          mathAudit: null,
        },
        0,
      );
    }

    const localTarget = fromPinnedElementContext(pinnedTarget);
    const localPatch = localTarget
      ? tryApplyLocalGenUiPatch(
          targetNode.genUiApp,
          localTarget,
          prompt,
          targetPool,
          uiLocale === "vi",
          targetNode.genUiValues,
        )
      : { applied: false as const };
    if (localPatch.applied) {
      const nextNodes = currentGraph.nodes.map((n) =>
        n.id === targetNode.id
          ? {
              ...n,
              genUiApp: localPatch.nextSpec,
              genUiValues: mergePreservedGenUiValues(localPatch.nextSpec, n.genUiValues),
            }
          : n,
      );
      return finalize(
        {
          action: "update_genui",
          reply: localPatch.summary,
          toolTrace: runner.trace,
          followUpPrompts: [],
          newlyAddedNodeIds: [],
          nextGraph: { ...currentGraph, nodes: nextNodes },
          plannerSource: "local",
          mathAudit: localPatch.nextSpec.mathAudit ?? null,
        },
        0,
      );
    }

    if (apiKey) {
      const llmPatch = await patchPinnedGenUiSpecWithLlm({
        prompt,
        currentSpec: targetNode.genUiApp,
        pinnedTarget,
        pool: targetPool,
        locale: uiLocale,
        config: { apiKey, baseUrl, model, isThinkingDisabled, signal },
      });
      if (llmPatch.spec) {
        const nextNodes = currentGraph.nodes.map((n) =>
          n.id === targetNode.id
            ? {
                ...n,
                genUiApp: llmPatch.spec!,
                genUiValues: mergePreservedGenUiValues(llmPatch.spec!, n.genUiValues),
              }
            : n,
        );
        return finalize(
          {
            action: "update_genui",
            reply: llmPatch.reply,
            toolTrace: runner.trace,
            followUpPrompts: [],
            newlyAddedNodeIds: [],
            nextGraph: { ...currentGraph, nodes: nextNodes },
            plannerSource: "llm",
            mathAudit: llmPatch.spec.mathAudit ?? null,
          },
          llmPatch.llmCallsUsed,
          llmPatch.usage,
        );
      }
      return finalize(
        {
          action: "mutate_params",
          reply:
            uiLocale === "vi"
              ? `Chưa thể áp dụng chỉnh sửa cho "${pinnedTarget.label}" lúc này. Hãy thử yêu cầu ngắn gọn hơn.`
              : `Could not apply edit to "${pinnedTarget.label}" right now. Try a more specific edit.`,
          toolTrace: runner.trace,
          followUpPrompts: [],
          newlyAddedNodeIds: [],
          nextGraph: currentGraph,
          plannerSource: "local",
          mathAudit: null,
          fallbackNotice: { isFallback: true, tier: "generic-fallback", reason: llmPatch.error ?? "pinned_edit_failed" },
        },
        llmPatch.llmCallsUsed,
        llmPatch.usage,
      );
    }
  }

  // 2. Structural Address Guard (0 Regex, 0 LLM calls)
  const invalidAddrReason = detectStructuralInvalidAddress(prompt);
  if (invalidAddrReason) {
    const { reply, followUpPrompts } = buildOutOfScopeReply(invalidAddrReason, uiLocale === "vi");
    return finalize(
      {
        action: "mutate_params",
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

  // 3. Translate Prompt -> Strict Validated StrategyIR (1 LLM call, or explicit slash / offline starter fallback)
  let ir: StrategyIR | null = tryParseExplicitCommandToIR(prompt, uiLocale);
  let plannerSource: "llm" | "local" = "local";
  let llmCallsUsed = 0;
  let llmUsage: LlmUsageTelemetry | null = null;
  let fallbackNotice: FallbackNotice | null = null;

  if (!ir) {
    if (apiKey) {
      const translated = await translatePromptToStrategyIR({
        prompt,
        uiLocale,
        activeSymbol: activePoolMeta?.baseSymbol ?? "SOL",
        conversationHistory,
        config: { apiKey, baseUrl, model, isThinkingDisabled, signal },
      });
      llmCallsUsed = translated.llmCallsUsed;
      llmUsage = translated.usage;
      if (translated.ir) {
        ir = translated.ir;
        plannerSource = "llm";
        fallbackNotice = { isFallback: false, tier: "llm" };
      } else {
        ir = buildStarterFallbackIR(prompt, uiLocale, activePoolMeta?.baseSymbol ?? "SOL");
        fallbackNotice = {
          isFallback: true,
          tier: "preset-fallback",
          reason: translated.error ?? "llm_unavailable",
        };
      }
    } else {
      ir = buildStarterFallbackIR(prompt, uiLocale, activePoolMeta?.baseSymbol ?? "SOL");
      fallbackNotice = { isFallback: true, tier: "preset-fallback", reason: "no_api_key" };
    }
  }

  const displayLocale = locale ?? ir.locale;
  const isVi = displayLocale === "vi";

  // 4A. Out-of-scope guardrail
  if (ir.mode === "out-of-scope") {
    const { reply, followUpPrompts } = buildOutOfScopeReply(
      ir.outOfScopeReason ?? "off-topic",
      isVi,
    );
    return finalize(
      {
        action: "mutate_params",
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
        followUpPrompts: buildFollowUpPromptsForIR(symbols[0], "$2,500", isVi),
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
      resolvedBoardPools,
    });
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
        followUpPrompts: buildFollowUpPromptsForIR(sym, "$2,500", isVi),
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
    const [report, rwaRes, topRes] = await Promise.all([
      runner.auditWalletSurgery({
        address: target.address,
        label: target.label,
        portfolioOverride: target.useDemo ? demoPortfolio : null,
      }),
      fetchSolanaPools("", "rwa").catch(() => ({ pools: [] as SolanaPool[] })),
      fetchSolanaPools("", "top-solana").catch(() => ({ pools: [] as SolanaPool[] })),
    ]);
    const isStableTreasury =
      report.riskyBeforeUsd < report.totalValueUsd * 0.02 &&
      report.stableBeforeUsd >= report.totalValueUsd * 0.5;
    const paxgPool = rwaRes.pools.find((p) => p.baseSymbol.toUpperCase() === "PAXG" && !p.suspiciousFlags?.length) ?? null;
    const solPool = topRes.pools.find((p) => p.baseSymbol.toUpperCase() === "SOL" && !p.suspiciousFlags?.length) ?? null;
    const targetPool = isStableTreasury ? (solPool ?? activePoolMeta) : (paxgPool ?? solPool ?? activePoolMeta);
    const rawWalletSpec = buildWalletSurgerySpec({
      report,
      pool: targetPool ?? activePoolMeta,
      rebalanceTargetPool: targetPool,
      isVi,
    });
    const specPool = targetPool ?? activePoolMeta;
    const spec = specPool
      ? {
          ...rawWalletSpec,
          evaluatedSpotSymbol: specPool.baseSymbol,
          evaluatedSpotMint: specPool.baseMint,
          evaluatedSpotPriceUsd: specPool.priceUsd,
        }
      : rawWalletSpec;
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
          ? `Ví ${report.label} (${formatUsdCompact(report.totalValueUsd)}, ${report.tokenCount} token): ${report.riskySharePct.toFixed(0)}% tài sản biến động${report.token2022Count > 0 ? `, ${report.token2022Count} Token-2022` : ""}. Kéo tỷ trọng để mô phỏng chuyển sang ${targetPool?.baseSymbol ?? "PAXG"} + USDC.`
          : `${report.label} (${formatUsdCompact(report.totalValueUsd)}, ${report.tokenCount} holdings): ${report.riskySharePct.toFixed(0)}% volatile${report.token2022Count > 0 ? `, ${report.token2022Count} Token-2022` : ""}. Adjust weight to simulate rebalancing into ${targetPool?.baseSymbol ?? "PAXG"} + USDC.`,
        toolTrace: runner.trace,
        followUpPrompts: buildFollowUpPromptsForIR(targetPool?.baseSymbol ?? "PAXG", "$3,000", isVi),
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
  const primaryPool = await fetchEvidenceForStrategyIR({
    ir,
    runner,
    activePoolMeta,
    resolvedBoardPools,
  });

  const compiled = compileStrategyIR(ir, runner.evidence, {
    targetLocale: displayLocale,
  });
  const verdictChecklist =
    ir.mode === "token-audit" && (runner.evidence.risk || runner.evidence.jupiter)
      ? buildVerdictChecklistFromEvidence(
          runner.evidence,
          compiled.primary.pool ?? primaryPool,
          ir.capital.amount || 2_000,
          ir.legs.find((l) => l.kind === "spot")?.stopLossPct ?? 15,
        )
      : null;

  const evidencePoolMap = buildPoolBySymbolMap(runner.evidence);
  const capitalNotionalUsd =
    ir.capital.denomination === "token"
      ? ir.capital.amount * resolveAssetPriceUsd(ir.capital.symbol, compiled.primary, evidencePoolMap)
      : ir.capital.amount || 2_000;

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

  const capLabel =
    ir.capital.denomination === "token"
      ? `${ir.capital.amount} ${ir.capital.symbol}`
      : `$${Math.round(ir.capital.amount || 2_000).toLocaleString("en-US")}`;

  return finalize(
    {
      action: built.action,
      reply: compiled.replySummary,
      toolTrace: runner.trace,
      followUpPrompts: buildFollowUpPromptsForIR(compiled.primary.symbol, capLabel, isVi),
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
