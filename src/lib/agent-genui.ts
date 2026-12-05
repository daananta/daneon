import type { SolanaPool } from "@/lib/types";
import {
  extractParamOverrides,
  extractTargetTokenSymbol,
  runDataFirstLocalFallback,
} from "./genui/heuristics";
import { runLlmReActPlanner } from "./genui/llm-planner";
import { materializeActionPlan } from "./genui/materialize";
import { AgentToolRunner, resolvePoolByAddress } from "./genui/tools";
import type {
  AgentGenUiRequest,
  AgentGenUiResponse,
  ConversationTurn,
} from "./genui/types";

export type { AgentGenUiRequest, AgentGenUiResponse, ConversationTurn };
export { extractParamOverrides, extractTargetTokenSymbol };

export async function runAgentGenUi(
  req: AgentGenUiRequest
): Promise<AgentGenUiResponse> {
  const { prompt, currentGraph, activePoolAddress, conversationHistory = [], onTrace } = req;
  const runner = new AgentToolRunner(onTrace);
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

  if (!apiKey) {
    return runDataFirstLocalFallback({
      prompt,
      currentGraph,
      activePoolAddress: effectivePoolAddr,
      runner,
      overrides,
    });
  }

  const finalPlan = await runLlmReActPlanner({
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
  });

  if (finalPlan) {
    if (!runner.evidence.primaryPool && activePoolMeta) {
      runner.evidence.primaryPool = activePoolMeta;
      if (runner.evidence.pools.length === 0) {
        runner.evidence.pools = [activePoolMeta];
      }
    }
    return materializeActionPlan({
      plan: finalPlan,
      currentGraph,
      activePoolAddress: effectivePoolAddr,
      evidence: runner.evidence,
      prompt,
      overrides,
      plannerSource: "llm",
      toolTrace: runner.trace,
    });
  }

  return runDataFirstLocalFallback({
    prompt,
    currentGraph,
    activePoolAddress: effectivePoolAddr,
    runner,
    overrides,
  });
}
