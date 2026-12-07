import { buildExecutionFlowFromGenUi } from "@/lib/execution-flow";
import { formatUsdCompact } from "@/lib/format";
import {
  buildLeverageLpCashflowFallbackSpec,
  evaluateGenUiApp,
  type GenUiAppSpec,
  type GenUiMathAudit,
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
  inferFollowUpNodeKind,
  isGenUiModificationPrompt,
  isQuickVerdictPrompt,
  isVietnamesePrompt,
  resolveIntentWithMarketPrices,
  resolveNodeCompareConfig,
  resolveNodeWhaleConfig,
  type PromptIntentContext,
} from "./intent";
import { sanitizeUserFacingReply } from "./llm-planner";
import {
  buildDynamicFollowUpPrompts,
  buildEvidenceMarketContext,
  buildVerdictChecklistFromEvidence,
  detectBespokeGenUiFallback,
  detectCustomCalcFromPrompt,
  mergeCompatibleGenUiValues,
  resolveNodeCustomCalc,
  resolveNodeGenUiApp,
} from "./presets";
import { poolMetadataCache } from "./tools";
import type {
  AgentGenUiResponse,
  DeclarativeNodeSpec,
  ExtractedOverrides,
  FallbackNotice,
  GatheredEvidence,
  LlmActionPlan,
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
          return `Auto-spawned: Token-2022 PermanentDelegate${top10}`;
        }
        if (risk.onChain.transferFeeBps && risk.onChain.transferFeeBps > 0) {
          return `Auto-spawned: Token-2022 TransferFee ${risk.onChain.transferFeeBps} bps`;
        }
        return `Auto-spawned: ${risk.unified.verdict} · ${risk.coingecko.anomalousTradesCount} anomalies`;
      }
      return "Auto-spawned: Solana RPC Token-2022 & whale audit";
    }
    case "jupiter-routing": {
      if (jup) {
        const splitStr = jup.recommendedSplits > 1 ? ` · Split ${jup.recommendedSplits}x` : "";
        return `Auto-spawned: Slippage ${jup.quote.jupiterPriceImpactPct.toFixed(2)}% (pool ${jup.quote.singlePoolImpactPct.toFixed(2)}%)${splitStr}`;
      }
      return `Auto-spawned: Jupiter multi-hop audit for ${formatUsdCompact(params.capitalUsd)}`;
    }
    case "clmm-monte-carlo": {
      if (vol) {
        return `Auto-spawned: 90d σ ${vol.sigmaAnnualPct}%/yr → [${params.rangeMinPct}%, +${params.rangeMaxPct}%]`;
      }
      return `Tail-chained: ${params.horizonDays}d CLMM Monte Carlo [${params.rangeMinPct}%, +${params.rangeMaxPct}%]`;
    }
    case "rwa-basket": {
      const top10 =
        risk?.effectiveTop10Pct !== null && risk?.effectiveTop10Pct !== undefined
          ? ` · Top-10 ${risk.effectiveTop10Pct.toFixed(0)}%`
          : "";
      return `Auto-spawned: RWA diversification (${params.goldWeightPct}% PAXG / ${params.usdcWeightPct}% USDC)${top10}`;
    }
    case "stress-hedge": {
      return `Tail-chained: SOL ${params.shockPct}% shockwave · ${params.hedgeShiftPct}% PAXG/USDC shield`;
    }
    case "custom-calc": {
      const cfg = customCalc ?? createDefaultCustomCalcConfig("goal-seek-lp", pool);
      const solved = evaluateCustomCalc(cfg, pool);
      return `Bespoke Solver: ${solved.primaryPill}`;
    }
    case "genui-app": {
      const spec = genUiApp ?? buildLeverageLpCashflowFallbackSpec(pool);
      const marketCtx = buildEvidenceMarketContext(evidence, pool);
      const evaluated = evaluateGenUiApp(spec, undefined, marketCtx);
      if (evaluated.primaryPill) {
        return `AI Micro-App: ${evaluated.primaryPill.label} ${evaluated.primaryPill.value} · ${spec.inputs.length} controls`;
      }
      return `AI Micro-App: ${spec.badge} · ${spec.inputs.length} inputs · ${spec.widgets.length} widgets`;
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
  // Prevent auto-appending an unleveraged 90d CLMM backtest onto leveraged / isolated-collateral chains
  // unless the user explicitly asked for a historical backtest (keeps requested Shock Matrix visible).
  if (intentCtx.flags.hasLeverageOrBorrow && !intentCtx.flags.hasHistoricalBacktest) {
    return {
      ...evidence,
      ohlcvCandles: undefined,
    };
  }
  return evidence;
}

function attachSemanticFidelityIfMissing(
  spec: GenUiAppSpec | undefined,
  intentCtx: PromptIntentContext,
  pool: SolanaPool | null,
  repaired = false,
  evaluatedSpotPriceUsd?: number,
): GenUiAppSpec | undefined {
  if (!spec) return undefined;
  const spotStamp =
    typeof evaluatedSpotPriceUsd === "number" &&
    Number.isFinite(evaluatedSpotPriceUsd) &&
    evaluatedSpotPriceUsd > 0
      ? { evaluatedSpotPriceUsd }
      : {};
  if (spec.mathAudit?.semanticFidelity) {
    return Object.keys(spotStamp).length > 0 ? { ...spec, ...spotStamp } : spec;
  }
  const withMath = spec.mathAudit
    ? spec
    : verifyAndAttachMathAudit(spec, pool, repaired);
  const semanticFidelity = verifySpecSemanticFidelity(intentCtx, withMath, pool);
  return {
    ...withMath,
    ...spotStamp,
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
  } = args;
  const resolvedCalc = resolveNodeCustomCalc(spec, prompt, evidence.primaryPool);
  const rawResolvedGenUi = resolveNodeGenUiApp(
    spec,
    prompt,
    evidence.primaryPool,
    Boolean(mathAuditRepaired),
    evidenceForGenUiResolution(evidence, intentCtx),
  );
  const evalSpotPriceUsd = buildEvidenceMarketContext(
    evidence,
    evidence.primaryPool,
  ).spotPrice;
  const resolvedGenUi = attachSemanticFidelityIfMissing(
    rawResolvedGenUi,
    intentCtx,
    evidence.primaryPool,
    Boolean(mathAuditRepaired),
    evalSpotPriceUsd,
  );
  const resolvedGenUiValues = resolvedGenUi
    ? mergeCompatibleGenUiValues(resolvedGenUi, spec.genUiValues)
    : undefined;
  const resolvedCompare = resolveNodeCompareConfig(spec, prompt);
  const resolvedWhale = resolveNodeWhaleConfig(spec, evidence, resolvedPool);
  const resolvedExecutionFlow =
    spec.kind === "execution-flow"
      ? buildExecutionFlowFromGenUi({
          genUiNode: linkedGenUiNode,
          pool: evidence.primaryPool,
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

  return {
    id,
    kind: spec.kind,
    title: spec.title || fallbackTitle,
    ...(effectiveBranch ? { branchLabel: effectiveBranch } : {}),
    agentReasoning:
      spec.agentReasoning?.trim() ||
      buildReasoningForKind(spec.kind, evidence, nodeParams, resolvedCalc, resolvedGenUi),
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

function appendVerifiedKpiSummary(
  reply: string,
  nodes: WhiteboardNodeItem[],
  newlyAddedNodeIds: string[],
  evidence: GatheredEvidence,
  isVi: boolean,
  isQuickVerdict = false,
): string {
  const conciseReply = condenseReplyIfBloated(reply, isQuickVerdict, isVi);
  if (newlyAddedNodeIds.length === 0) return conciseReply;
  const idSet = new Set(newlyAddedNodeIds);
  const genUiNode = [...nodes]
    .reverse()
    .find((n) => n.kind === "genui-app" && n.genUiApp && idSet.has(n.id));
  if (!genUiNode?.genUiApp) return conciseReply;
  const marketCtx = buildEvidenceMarketContext(evidence, evidence.primaryPool);
  const evaluated = evaluateGenUiApp(genUiNode.genUiApp, genUiNode.genUiValues, marketCtx);
  const kpiItems = evaluated.widgets
    .filter((w) => w.type === "kpi-grid")
    .flatMap((w) => w.items);
  const topKpis = (kpiItems.length > 0 ? kpiItems : evaluated.summaryKpis).slice(0, 4);
  if (topKpis.length === 0) return conciseReply;
  const kpiLine = topKpis
    .map((k) => `${k.label}: ${k.formatted}`)
    .join(" · ");
  if (!kpiLine || conciseReply.includes(kpiLine)) return conciseReply;
  const prefix = isVi ? "KPI mặc định đã kiểm chứng" : "Verified default KPIs";
  return `${conciseReply}\n${prefix}: ${kpiLine}`;
}

export function materializeActionPlan(params: {
  plan: LlmActionPlan;
  currentGraph: WhiteboardGraphState;
  activePoolAddress: string;
  evidence: GatheredEvidence;
  prompt: string;
  overrides: ExtractedOverrides;
  intentCtx?: PromptIntentContext;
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
    fallbackNotice,
    plannerSource,
    toolTrace,
    mathAuditRepaired = false,
  } = params;

  const isVi = params.isVi ?? isVietnamesePrompt(prompt);
  const priceMap: Record<string, number> = {};
  for (const p of evidence.pools) {
    if (p.baseSymbol && p.priceUsd > 0) {
      priceMap[p.baseSymbol.toUpperCase()] = p.priceUsd;
    }
  }
  if (evidence.primaryPool?.baseSymbol && evidence.primaryPool.priceUsd > 0) {
    priceMap[evidence.primaryPool.baseSymbol.toUpperCase()] = evidence.primaryPool.priceUsd;
  }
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
  const quickVerdictPrompt = isQuickVerdictPrompt(prompt);
  const verdictChecklist =
    evidence.risk || evidence.jupiter || quickVerdictPrompt
      ? buildVerdictChecklistFromEvidence(
          evidence,
          evidence.primaryPool,
          overrides.capitalUsd ?? evidence.jupiter?.quote.amountUsd ?? baseParams.capitalUsd,
          20,
        )
      : null;
  const promptGenUiFallback = detectBespokeGenUiFallback(prompt, evidence.primaryPool, evidence);
  const promptCustomCalc = detectCustomCalcFromPrompt(prompt, evidence.primaryPool);
  const asksNewAnalyticalAngle =
    Boolean(promptGenUiFallback) ||
    Boolean(promptCustomCalc) ||
    /\blp\b|clmm|rải lp|lọt khung|monte carlo|sập|crash|shock|phòng vệ|hedge|jupiter|trượt giá|rug|safety|x-ray|xray|token-2022|rwa|rổ|vàng|paxg|nối thêm|thêm bảng|thêm node|micro[\s-]?app|thanh trượt|thêm cột|kamino|marginfi|vay|borrow|thanh lý|liquidation|dca|chốt lời|take[\s-]?profit|vnd|cá voi|whale|gom mạnh|đột biến|spike|catalyst|so sánh.*(?:volume|holders|memecoin|coin|token|chart|rsi)|ai[\s-]?meme/i.test(
      lower
    );

  const existingGenUiNodes = currentGraph.nodes.filter((n) => n.kind === "genui-app");
  const asksModifyExistingMicroApp =
    existingGenUiNodes.length > 0 && isGenUiModificationPrompt(prompt);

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
    const targetNode =
      (plan.targetNodeId
        ? currentGraph.nodes.find((n) => n.id === plan.targetNodeId && n.kind === "genui-app")
        : undefined) ?? existingGenUiNodes[existingGenUiNodes.length - 1];

    if (targetNode) {
      const incomingSpec =
        effectiveNewNodes.find((s) => s.kind === "genui-app") ?? effectiveNewNodes[0];
      const resolvedIncoming = incomingSpec
        ? resolveNodeGenUiApp(
            { ...incomingSpec, kind: "genui-app" },
            prompt,
            evidence.primaryPool,
            mathAuditRepaired,
            evidenceForGenUiResolution(evidence, resolvedIntent),
          )
        : null;
      const auditedIncoming = resolvedIncoming
        ? verifyAndAttachMathAudit(
            resolvedIncoming,
            evidence.primaryPool,
            mathAuditRepaired || Boolean(resolvedIncoming.mathAudit?.repaired),
          )
        : null;
      const baseNormalizedSpec =
        (auditedIncoming?.mathAudit?.verified ? auditedIncoming : null) ??
        (targetNode.genUiApp
          ? verifyAndAttachMathAudit(targetNode.genUiApp, evidence.primaryPool, mathAuditRepaired)
          : null) ??
        promptGenUiFallback?.spec ??
        verifyAndAttachMathAudit(
          buildLeverageLpCashflowFallbackSpec(evidence.primaryPool, isVi),
          evidence.primaryPool,
          mathAuditRepaired,
        );
      const updateEvalSpotUsd = buildEvidenceMarketContext(
        evidence,
        evidence.primaryPool,
      ).spotPrice;
      const normalizedSpec =
        attachSemanticFidelityIfMissing(
          baseNormalizedSpec,
          resolvedIntent,
          evidence.primaryPool,
          mathAuditRepaired,
          updateEvalSpotUsd,
        ) ?? baseNormalizedSpec;

      const updatedParams = normalizeNodeParams({
        ...targetNode.params,
        ...(incomingSpec?.params ?? {}),
        ...overrides,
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
          title: incomingSpec?.title?.trim() || node.title,
          agentReasoning:
            incomingSpec?.agentReasoning?.trim() ||
            buildReasoningForKind("genui-app", evidence, updatedParams, undefined, normalizedSpec),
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

      const followUpPrompts =
        plan.followUpPrompts && plan.followUpPrompts.length >= 2
          ? plan.followUpPrompts.slice(0, 3)
          : buildDynamicFollowUpPrompts(nextGraph, resolvedSymbol, updatedParams.capitalUsd, isVi);

      return {
        action: "update_genui",
        reply: appendVerifiedKpiSummary(
          plan.reply,
          nextGraph.nodes,
          [targetNode.id],
          evidence,
          isVi,
          quickVerdictPrompt,
        ),
        toolTrace,
        followUpPrompts,
        newlyAddedNodeIds: [targetNode.id],
        nextGraph,
        ...(plan.suggestedPreset ? { suggestedPreset: plan.suggestedPreset } : {}),
        ...(plan.filterQuery ? { filterQuery: plan.filterQuery } : {}),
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
    const followUpPrompts =
      plan.followUpPrompts && plan.followUpPrompts.length >= 2
        ? plan.followUpPrompts.slice(0, 3)
        : buildDynamicFollowUpPrompts(nextGraph, resolvedSymbol, baseParams.capitalUsd, isVi);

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
    const followUpPrompts =
      plan.followUpPrompts && plan.followUpPrompts.length >= 2
        ? plan.followUpPrompts.slice(0, 3)
        : buildDynamicFollowUpPrompts(nextGraph, resolvedSymbol, baseParams.capitalUsd, isVi);

    return {
      action: "branch",
      reply: sanitizeUserFacingReply(plan.reply, { isVi, symbol: resolvedSymbol }),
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
        const followUpPrompts =
          plan.followUpPrompts && plan.followUpPrompts.length >= 2
            ? plan.followUpPrompts.slice(0, 3)
            : buildDynamicFollowUpPrompts(currentGraph, resolvedSymbol, baseParams.capitalUsd, isVi);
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
            poolAddress: tailLeaf?.poolAddress || resolvedPoolAddress,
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
            poolAddress: tailLeaf?.poolAddress || resolvedPoolAddress,
            params: baseParams,
            ...(promptCustomCalc ? { customCalc: promptCustomCalc } : {}),
          },
        ];
      }
    }

    let anchorId = tailLeaf?.id ?? nodes[nodes.length - 1].id;
    const anchorPool = tailLeaf?.poolAddress || resolvedPoolAddress;
    let latestGenUiNode: WhiteboardNodeItem | null =
      [...nodes].reverse().find((n) => n.kind === "genui-app") ?? null;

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
    const followUpPrompts =
      plan.followUpPrompts && plan.followUpPrompts.length >= 2
        ? plan.followUpPrompts.slice(0, 3)
        : buildDynamicFollowUpPrompts(nextGraph, resolvedSymbol, baseParams.capitalUsd, isVi);

    return {
      action: "tail_chain",
      reply: appendVerifiedKpiSummary(
        plan.reply,
        nextGraph.nodes,
        newlyAddedNodeIds,
        evidence,
        isVi,
        quickVerdictPrompt,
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
    reply: appendVerifiedKpiSummary(
      plan.reply,
      nextGraph.nodes,
      newlyAddedNodeIds,
      evidence,
      isVi,
      quickVerdictPrompt,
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
