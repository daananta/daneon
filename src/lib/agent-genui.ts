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
  type PreTradeCheckItem,
  type PreTradeVerdictSummary,
} from "@/lib/solana-onchain";
import type { SolanaPool } from "@/lib/types";
import {
  extractParamOverrides,
  extractTargetTokenSymbol,
  runDataFirstLocalFallback,
} from "./genui/heuristics";
import {
  isGenUiModificationPrompt,
  isQuickVerdictPrompt,
  isUnleveragedLpVsHodlPrompt,
  isVietnamesePrompt,
  shouldRouteToGenUiUpdate,
} from "./genui/intent";
import { runLlmReActPlanner } from "./genui/llm-planner";
import { materializeActionPlan } from "./genui/materialize";
import {
  buildQuickVerdictGenUiSpec,
  buildVerdictChecklistFromEvidence,
} from "./genui/presets";
import { AgentToolRunner, resolvePoolByAddress } from "./genui/tools";
import type {
  AgentGenUiRequest,
  AgentGenUiResponse,
  ConversationTurn,
} from "./genui/types";

export type {
  AgentGenUiRequest,
  AgentGenUiResponse,
  ConversationTurn,
  ExecutionFlowConfig,
  ExecutionStepSpec,
  GenUiMathAudit,
  PreTradeCheckItem,
  PreTradeVerdictSummary,
};
export {
  buildExecutionFlowFromGenUi,
  evaluatePreTradeVerdict,
  extractParamOverrides,
  extractTargetTokenSymbol,
  isGenUiModificationPrompt,
  isMultiStepExecutionPrompt,
  isQuickVerdictPrompt,
  resolveLiveStepMetrics,
  shouldRouteToGenUiUpdate,
};

export async function runAgentGenUi(
  req: AgentGenUiRequest
): Promise<AgentGenUiResponse> {
  const {
    prompt,
    currentGraph,
    activePoolAddress,
    sessionId: incomingSessionId,
    conversationHistory = [],
    onTrace,
  } = req;
  const session = getOrCreateHarnessSession(incomingSessionId);
  const runner = new AgentToolRunner(onTrace, session.sessionId);
  const overrides = extractParamOverrides(prompt);

  const apiKey = process.env.LLM_API_KEY?.trim();
  const baseUrl = (
    process.env.LLM_BASE_URL?.trim() || "https://api.deepseek.com/v1"
  ).replace(/\/+$/, "");
  const model = process.env.LLM_MODEL?.trim() || "deepseek-flash";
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
  const resolvedBoardPools = (
    await Promise.all(uniqueBoardPoolAddrs.map((addr) => resolvePoolByAddress(addr)))
  ).filter((p): p is SolanaPool => p !== null);

  const activePoolMeta =
    resolvedBoardPools.find((p) => p.address === effectivePoolAddr) ??
    resolvedBoardPools[0] ??
    null;

  const finalize = (
    response: AgentGenUiResponse,
    llmCallsUsed: number,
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
            activePoolMeta,
            overrides.capitalUsd,
          )
        : null);
    return {
      ...response,
      toolTrace: runner.trace,
      sessionId: session.sessionId,
      llmCallsUsed,
      mathAudit: resolvedAudit,
      verdictChecklist: resolvedChecklist,
    };
  };

  const isGenUiEdit = shouldRouteToGenUiUpdate(prompt, currentGraph);
  const runLocalFallbackOrGenUiUpdate = async (llmCallsUsed: number) => {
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
        const isVi = isVietnamesePrompt(prompt);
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
          plannerSource: "local",
          toolTrace: runner.trace,
        });
        return finalize(materialized, llmCallsUsed);
      }
    }

    if (isQuickVerdictPrompt(prompt)) {
      const isVi = isVietnamesePrompt(prompt);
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

      const capitalUsd = overrides.capitalUsd ?? 2_000;
      if (pool) {
        await Promise.all([
          runner.evidence.risk
            ? Promise.resolve(null)
            : runner.inspectTokenAndOnChainRisk({
                mint: pool.baseMint,
                poolAddress: pool.address,
                symbol: pool.baseSymbol,
              }),
          runner.evidence.jupiter
            ? Promise.resolve(null)
            : runner.checkJupiterExecution({
                outputMint: pool.baseMint,
                amountUsd: capitalUsd,
                poolReserveUsd: pool.reserveUsd,
                feeBps: pool.feeTierBps,
              }),
          runner.evidence.volatility
            ? Promise.resolve(null)
            : runner.analyzeOhlcvVolatility90d({
                poolAddress: pool.address,
                spotPrice: pool.priceUsd,
                capitalUsd,
              }),
        ]);
      }

      const sym = pool?.baseSymbol ?? mentioned ?? "SOL";
      const verdict = buildVerdictChecklistFromEvidence(runner.evidence, pool, capitalUsd, 15);
      const spec = buildQuickVerdictGenUiSpec({
        pool,
        evidence: runner.evidence,
        capitalUsd,
        isVi,
      });
      const verdictLabel =
        verdict.level === "danger"
          ? isVi
            ? "🔴 NGUY HIỂM"
            : "🔴 HIGH RISK"
          : verdict.level === "caution"
            ? isVi
              ? "🟡 CẨN TRỌNG"
              : "🟡 CAUTION"
            : isVi
              ? "🟢 AN TOÀN"
              : "🟢 SAFE";
      const action = currentGraph.nodes.length > 0 ? "tail_chain" : "replace";
      const materialized = materializeActionPlan({
        plan: {
          action,
          reply: isVi
            ? `${verdictLabel} (${verdict.score}/100) cho ${sym} — đã mở Micro-App đo trượt giá thật & lỗ tối đa.`
            : `${verdictLabel} (${verdict.score}/100) for ${sym} — opened live slippage & max-loss Verdict Micro-App.`,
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
        plannerSource: "local",
        toolTrace: runner.trace,
      });
      return finalize(materialized, llmCallsUsed);
    }

    const localResp = await runDataFirstLocalFallback({
      prompt,
      currentGraph,
      activePoolAddress: effectivePoolAddr,
      runner,
      overrides,
    });
    return finalize(localResp, llmCallsUsed);
  };

  if (!apiKey) {
    return runLocalFallbackOrGenUiUpdate(0);
  }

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
    baseUrl,
    apiKey,
    model,
    isThinkingDisabled,
    sessionSummary,
  });

  const lpMisroutedWithoutGenUi =
    Boolean(llmRes.plan) &&
    isUnleveragedLpVsHodlPrompt(prompt) &&
    (llmRes.plan!.action === "branch" ||
      !llmRes.plan!.newNodes.some((n) => n.kind === "genui-app"));

  const multiStepMisrouted =
    Boolean(llmRes.plan) &&
    isMultiStepExecutionPrompt(prompt) &&
    (llmRes.plan!.action === "branch" ||
      !llmRes.plan!.newNodes.some(
        (n) => n.kind === "genui-app" || n.kind === "execution-flow",
      ));

  if (llmRes.plan && !lpMisroutedWithoutGenUi && !multiStepMisrouted) {
    if (!runner.evidence.primaryPool && activePoolMeta) {
      runner.evidence.primaryPool = activePoolMeta;
      if (runner.evidence.pools.length === 0) {
        runner.evidence.pools = [activePoolMeta];
      }
    }
    const materialized = materializeActionPlan({
      plan: llmRes.plan,
      currentGraph,
      activePoolAddress: effectivePoolAddr,
      evidence: runner.evidence,
      prompt,
      overrides,
      plannerSource: "llm",
      toolTrace: runner.trace,
      mathAuditRepaired: llmRes.repaired,
    });
    return finalize(materialized, llmRes.llmCallsUsed);
  }

  return runLocalFallbackOrGenUiUpdate(llmRes.llmCallsUsed);
}
