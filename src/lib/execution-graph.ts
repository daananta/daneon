import type {
  ExecutionStepActionKind,
  ExecutionStepSpec,
} from "@/lib/execution-flow";
import type {
  EvaluatedExecutionEdge,
  EvaluatedExecutionStep,
  GenUiExecutionEdgeKind,
  GenUiExecutionStepAction,
  GenUiExecutionStepFundingSource,
} from "@/lib/genui-engine";
import type { ExecutionProtocol } from "@/lib/protocol-simulate";

export const WALLET_ROOT_NODE_ID = "wallet_root" as const;

export type ExecutionGraphTopology =
  | "linear"
  | "fan-out"
  | "diamond"
  | "conditional"
  | "loop"
  | "complex";

export type ExecutionGraphNodeKind = "wallet-root" | "audit" | "step";

export interface ExecutionGraphNode {
  id: string;
  kind: ExecutionGraphNodeKind;
  /** 1-based step index matching Stage 2 execution cards (omitted for wallet_root). */
  stepIndex?: number;
  protocol?: ExecutionProtocol;
  actionKind?: ExecutionStepActionKind;
  title: string;
  shortTitle: string;
  subtitle?: string;
  inputSymbol?: string;
  outputSymbol?: string;
  amountUsd: number;
  tokenAmountUi?: number;
  tokenAmountUnit?: string;
  sharePct?: number;
  branchGroup?: string;
  loopIterations?: number;
  isConditional?: boolean;
  isActive: boolean;
}

export interface ExecutionGraphEdge {
  id: string;
  from: string;
  to: string;
  kind: GenUiExecutionEdgeKind;
  label?: string;
  amountUsd?: number;
  sharePct?: number;
  conditionLabel?: string;
  loopIterations?: number;
}

export interface ExecutionFlowGraph {
  nodes: ExecutionGraphNode[];
  edges: ExecutionGraphEdge[];
  topology: ExecutionGraphTopology;
  hasWalletRoot: boolean;
  /**
   * Active capital-flow step IDs that MUST be executed before each step.
   * Never includes "wallet_root", never includes "audit" nodes (which are gated
   * separately by the Stage 2 Audit Safety Gate), never includes "loop-back"
   * edges, and never contains cycles.
   */
  dagParentsByStepId: Record<string, string[]>;
  /** Deterministic, cycle-free topological order of active capital-flow step IDs. */
  executionOrder: string[];
}

export interface ExecutionGraphStepLiveInput {
  step: ExecutionStepSpec;
  live: {
    amountUsd: number;
    tokenAmountUi?: number;
    tokenAmountUnit?: string;
    titleVi?: string;
    titleEn?: string;
    subtitleVi?: string;
    subtitleEn?: string;
    active?: boolean;
  };
  active?: boolean;
}

export type ExecutionGraphStepInput =
  | EvaluatedExecutionStep
  | ExecutionGraphStepLiveInput;

const STABLE_GRAPH_SYMBOLS = new Set(["USDC", "USDT", "PYUSD", "USDY", "USDS", "USD"]);

function isStableSym(symbol: string | null | undefined): boolean {
  const upper = (symbol ?? "").trim().toUpperCase();
  return upper.length > 0 && STABLE_GRAPH_SYMBOLS.has(upper);
}

function cleanBaseSymbol(symbol: string | null | undefined): string {
  const raw = (symbol ?? "").trim();
  if (!raw) return "";
  return (raw.includes("/") ? raw.split("/")[0] : raw).trim().toUpperCase();
}

function round2(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.round(Math.max(0, n) * 100) / 100;
}

function round1(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.min(100, Math.max(0, Math.round(n * 10) / 10));
}

function isLiveStepInput(
  input: ExecutionGraphStepInput,
): input is ExecutionGraphStepLiveInput {
  return (
    typeof input === "object" &&
    input !== null &&
    "step" in input &&
    "live" in input
  );
}

function mergeUniqueParentIds(
  ids: ReadonlyArray<string> | undefined,
  singleId: string | undefined,
  selfId: string,
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (raw: string | undefined) => {
    const clean = (raw ?? "").trim();
    if (!clean || clean === selfId || seen.has(clean)) return;
    seen.add(clean);
    out.push(clean);
  };
  if (ids) {
    for (const id of ids) push(id);
  }
  push(singleId);
  return out;
}

function inferActionKindFromEvaluated(
  step: EvaluatedExecutionStep,
): ExecutionStepActionKind {
  const act: GenUiExecutionStepAction = step.action;
  const proto = step.protocol;
  if (proto === "reserve" || act === "hold") return "hold";
  if (act === "repay") return "kamino-repay";
  if (act === "withdraw") {
    return proto === "jito" ? "unstake" : "lp-withdraw";
  }
  if (act === "supply") {
    if (proto === "orca" || proto === "raydium" || proto === "meteora") {
      return "lp-deposit";
    }
    if (proto === "jito") return "stake";
    return "kamino-supply";
  }
  if (act === "lp") return "lp-deposit";
  if (act === "borrow") return "kamino-borrow";
  if (act === "stake") return "stake";
  // swap
  if (isStableSym(step.outputSymbol) && !isStableSym(step.inputSymbol)) {
    return "sell";
  }
  return "buy";
}

function buildShortTitle(title: string, maxLen = 28): string {
  const trimmed = title.trim();
  if (trimmed.length <= maxLen) return trimmed;
  const cleaned = trimmed
    .replace(
      /\s+(?:qua|via|trên|on)\s+(?:Jupiter(?:\s+v6)?|Orca(?:\s+Whirlpool)?|Raydium(?:\s+CLMM)?|Meteora(?:\s+DLMM)?|Kamino(?:\s+Lend)?|Jito(?:\s+Stake\s+Pool)?)\s*$/i,
      "",
    )
    .trim();
  if (cleaned.length > 0 && cleaned.length <= maxLen) return cleaned;
  const base = cleaned.length > 0 ? cleaned : trimmed;
  return `${base.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

interface NormalizedGraphStep {
  id: string;
  stepIndex: number;
  protocol: ExecutionProtocol;
  actionKind: ExecutionStepActionKind;
  isAudit: boolean;
  isLp: boolean;
  isSwap: boolean;
  isBorrow: boolean;
  isExit: boolean;
  isAcquire: boolean;
  isHold: boolean;
  title: string;
  shortTitle: string;
  subtitle?: string;
  inputSymbol: string;
  outputSymbol: string;
  secondaryInputSymbol?: string;
  inputMint?: string;
  outputMint?: string;
  amountUsd: number;
  collateralAmountUsd?: number;
  tokenAmountUi?: number;
  tokenAmountUnit?: string;
  isActive: boolean;
  feedsLpStepId?: string;
  fundedByPriorSell?: boolean;
  fundingSource?: GenUiExecutionStepFundingSource;
  dependsOnStepIds: string[];
  branchGroup?: string;
  loopIterations?: number;
}

function normalizeStepInput(
  input: ExecutionGraphStepInput,
  locale: "vi" | "en",
): NormalizedGraphStep {
  if (isLiveStepInput(input)) {
    const { step, live } = input;
    const protocol = step.protocol;
    const actionKind: ExecutionStepActionKind =
      step.actionKind ??
      (protocol === "solana-audit"
        ? "audit"
        : protocol === "reserve"
          ? "hold"
          : protocol === "jito"
            ? "stake"
            : protocol === "kamino"
              ? "kamino-borrow"
              : protocol === "orca" || protocol === "raydium" || protocol === "meteora"
                ? "lp-deposit"
                : isStableSym(step.outputSymbol) && !isStableSym(step.inputSymbol)
                  ? "sell"
                  : "buy");
    const isAudit = protocol === "solana-audit" || actionKind === "audit";
    const amountUsd = Number.isFinite(live.amountUsd)
      ? round2(live.amountUsd)
      : round2(step.amountUsd);
    const activeFlag = input.active !== undefined ? input.active : live.active;
    const isActive =
      activeFlag === false ? false : isAudit ? true : amountUsd >= 1;
    const stepTitleVi = live.titleVi ?? step.titleVi;
    const stepTitleEn = live.titleEn ?? step.titleEn;
    const stepSubtitleVi = live.subtitleVi ?? step.subtitleVi;
    const stepSubtitleEn = live.subtitleEn ?? step.subtitleEn;
    const title =
      (locale === "vi" ? stepTitleVi || stepTitleEn : stepTitleEn || stepTitleVi) ||
      step.id;
    const subtitle =
      (locale === "vi"
        ? stepSubtitleVi || stepSubtitleEn
        : stepSubtitleEn || stepSubtitleVi) || undefined;

    return {
      id: step.id,
      stepIndex: 0,
      protocol,
      actionKind,
      isAudit,
      isLp: actionKind === "lp-deposit",
      isSwap: actionKind === "buy" || actionKind === "sell",
      isBorrow:
        actionKind === "kamino-borrow" || actionKind === "kamino-collateral",
      isExit:
        actionKind === "sell" ||
        actionKind === "unstake" ||
        actionKind === "lp-withdraw",
      isAcquire:
        actionKind === "buy" ||
        actionKind === "stake" ||
        actionKind === "lp-deposit",
      isHold: protocol === "reserve" || actionKind === "hold",
      title,
      shortTitle: buildShortTitle(title),
      subtitle,
      inputSymbol: step.inputSymbol,
      outputSymbol: step.outputSymbol,
      secondaryInputSymbol: step.secondaryInputSymbol,
      inputMint: step.inputMint || undefined,
      outputMint: step.outputMint || undefined,
      amountUsd,
      collateralAmountUsd: step.collateralAmountUsd,
      tokenAmountUi: live.tokenAmountUi ?? step.tokenAmountUi,
      tokenAmountUnit: live.tokenAmountUnit ?? step.tokenAmountUnit,
      isActive,
      feedsLpStepId: step.feedsLpStepId,
      fundedByPriorSell: step.fundedByPriorSell,
      fundingSource: step.fundingSource,
      dependsOnStepIds: mergeUniqueParentIds(
        step.dependsOnStepIds,
        step.dependsOnStepId,
        step.id,
      ),
      branchGroup: step.branchGroup,
      loopIterations: step.loopIterations,
    };
  }

  const actionKind = inferActionKindFromEvaluated(input);
  const amountUsd = round2(input.amountUsd);
  const isActive = input.active !== false && amountUsd >= 1;
  const title = input.title || input.id;

  return {
    id: input.id,
    stepIndex: 0,
    protocol: input.protocol,
    actionKind,
    isAudit: false,
    isLp: input.action === "lp" || actionKind === "lp-deposit",
    isSwap: input.action === "swap" || actionKind === "buy" || actionKind === "sell",
    isBorrow:
      input.action === "borrow" ||
      actionKind === "kamino-borrow" ||
      actionKind === "kamino-collateral",
    isExit:
      actionKind === "sell" ||
      actionKind === "unstake" ||
      actionKind === "lp-withdraw",
    isAcquire:
      actionKind === "buy" ||
      actionKind === "stake" ||
      actionKind === "lp-deposit",
    isHold: input.protocol === "reserve" || input.action === "hold" || actionKind === "hold",
    title,
    shortTitle: buildShortTitle(title),
    subtitle: input.subtitle,
    inputSymbol: input.inputSymbol,
    outputSymbol: input.outputSymbol,
    secondaryInputSymbol: input.secondaryInputSymbol,
    inputMint: input.inputMint,
    outputMint: input.outputMint,
    amountUsd,
    collateralAmountUsd: input.collateralAmountUsd,
    tokenAmountUi: input.tokenAmountUi,
    tokenAmountUnit: input.tokenAmountUnit,
    isActive,
    feedsLpStepId: input.feedsLpStepId,
    fundedByPriorSell: input.fundedByPriorSell,
    fundingSource: input.fundingSource,
    dependsOnStepIds: mergeUniqueParentIds(
      input.dependsOnStepIds,
      input.dependsOnStepId,
      input.id,
    ),
    branchGroup: input.branchGroup,
    loopIterations: input.loopIterations,
  };
}

/**
 * Classifies the structural topology of a directed cashflow graph (ignoring audit nodes).
 */
export function detectFlowTopology(
  graph: Pick<ExecutionFlowGraph, "nodes" | "edges">,
): ExecutionGraphTopology {
  const activeNodes = graph.nodes.filter(
    (n) => n.isActive && n.kind !== "audit",
  );
  if (activeNodes.length === 0) return "linear";

  const activeIds = new Set(activeNodes.map((n) => n.id));
  const activeEdges = graph.edges.filter(
    (e) => activeIds.has(e.from) && activeIds.has(e.to),
  );

  const hasLoop =
    activeEdges.some((e) => e.kind === "loop-back") ||
    activeNodes.some((n) => (n.loopIterations ?? 1) > 1);
  const hasConditional = activeEdges.some((e) => e.kind === "conditional");

  const dagInSources = new Map<string, Set<string>>();
  const dagOutTargets = new Map<string, Set<string>>();
  for (const e of activeEdges) {
    if (e.kind === "loop-back" || e.kind === "repay-target" || e.kind === "conditional") continue;
    if (e.from === e.to) continue;
    let inSet = dagInSources.get(e.to);
    if (!inSet) {
      inSet = new Set<string>();
      dagInSources.set(e.to, inSet);
    }
    inSet.add(e.from);

    let outSet = dagOutTargets.get(e.from);
    if (!outSet) {
      outSet = new Set<string>();
      dagOutTargets.set(e.from, outSet);
    }
    outSet.add(e.to);
  }

  const hasMerge = activeNodes.some(
    (n) => n.kind !== "wallet-root" && (dagInSources.get(n.id)?.size ?? 0) >= 2,
  );
  const hasFanOut = activeNodes.some(
    (n) => (dagOutTargets.get(n.id)?.size ?? 0) >= 2,
  );

  if (hasLoop && !hasConditional && !hasMerge && !hasFanOut) return "loop";
  if (hasConditional && !hasLoop && !hasMerge && !hasFanOut) return "conditional";
  if (hasMerge && !hasLoop && !hasConditional) return "diamond";
  if (hasFanOut && !hasMerge && !hasLoop && !hasConditional) return "fan-out";

  const featureCount =
    (hasLoop ? 1 : 0) +
    (hasConditional ? 1 : 0) +
    (hasMerge ? 1 : 0) +
    (hasFanOut ? 1 : 0);
  if (featureCount >= 2) return "complex";
  return "linear";
}

/**
 * Computes a guaranteed cycle-free, deterministic topological execution order
 * and per-step DAG parent lock map over active step nodes.
 * Excludes "wallet_root", "audit" nodes, and "loop-back" edges from lock constraints.
 */
export function computeSafeExecutionOrder(
  graph: Pick<ExecutionFlowGraph, "nodes" | "edges">,
): {
  order: string[];
  dagParentsByStepId: Record<string, string[]>;
  brokenCycleEdges: string[];
} {
  const stepNodes = graph.nodes.filter(
    (n) => n.kind === "step" && n.isActive,
  );
  const indexById = new Map<string, number>();
  stepNodes.forEach((n, idx) => {
    indexById.set(n.id, n.stepIndex ?? idx + 1);
  });

  const sortedStepIds = [...stepNodes]
    .sort((a, b) => (indexById.get(a.id) ?? 0) - (indexById.get(b.id) ?? 0))
    .map((n) => n.id);

  const dagParentsByStepId: Record<string, string[]> = {};
  for (const id of sortedStepIds) {
    dagParentsByStepId[id] = [];
  }

  const brokenCycleEdges: string[] = [];
  const candidateEdges: ExecutionGraphEdge[] = [];
  for (const edge of graph.edges) {
    if (edge.kind === "loop-back" || edge.kind === "repay-target") continue;
    if (!indexById.has(edge.from) || !indexById.has(edge.to)) continue;
    if (edge.from === edge.to) {
      brokenCycleEdges.push(edge.id);
      continue;
    }
    candidateEdges.push(edge);
  }

  // Build deterministic adjacency list sorted by target step index
  const adj = new Map<string, ExecutionGraphEdge[]>();
  for (const id of sortedStepIds) adj.set(id, []);
  for (const edge of candidateEdges) {
    adj.get(edge.from)?.push(edge);
  }
  for (const list of adj.values()) {
    list.sort(
      (a, b) => (indexById.get(a.to) ?? 0) - (indexById.get(b.to) ?? 0),
    );
  }

  // DFS back-edge detection starting from earliest step indices so earlier steps
  // never end up blocked by later steps in an accidental cycle.
  const visitState = new Map<string, 0 | 1 | 2>();
  for (const id of sortedStepIds) visitState.set(id, 0);
  const droppedEdges = new Set<ExecutionGraphEdge>();

  const dfs = (u: string) => {
    visitState.set(u, 1);
    for (const edge of adj.get(u) ?? []) {
      const vState = visitState.get(edge.to) ?? 0;
      if (vState === 1) {
        droppedEdges.add(edge);
        brokenCycleEdges.push(edge.id);
      } else if (vState === 0) {
        dfs(edge.to);
      }
    }
    visitState.set(u, 2);
  };

  for (const id of sortedStepIds) {
    if (visitState.get(id) === 0) {
      dfs(id);
    }
  }

  // Build deduplicated DAG parent & child maps from surviving acyclic edges
  const parentSets = new Map<string, Set<string>>();
  const childSets = new Map<string, Set<string>>();
  for (const id of sortedStepIds) {
    parentSets.set(id, new Set());
    childSets.set(id, new Set());
  }
  for (const edge of candidateEdges) {
    if (droppedEdges.has(edge)) continue;
    parentSets.get(edge.to)?.add(edge.from);
    childSets.get(edge.from)?.add(edge.to);
  }

  const inDegree = new Map<string, number>();
  for (const id of sortedStepIds) {
    const parents = Array.from(parentSets.get(id) ?? []).sort(
      (a, b) => (indexById.get(a) ?? 0) - (indexById.get(b) ?? 0),
    );
    dagParentsByStepId[id] = parents;
    inDegree.set(id, parents.length);
  }

  // Kahn's topological sort with deterministic original-index priority order
  const ready: string[] = sortedStepIds.filter(
    (id) => (inDegree.get(id) ?? 0) === 0,
  );
  const order: string[] = [];
  const emitted = new Set<string>();

  while (ready.length > 0) {
    ready.sort((a, b) => (indexById.get(a) ?? 0) - (indexById.get(b) ?? 0));
    const u = ready.shift()!;
    if (emitted.has(u)) continue;
    emitted.add(u);
    order.push(u);

    for (const v of childSets.get(u) ?? []) {
      const nextDeg = (inDegree.get(v) ?? 0) - 1;
      inDegree.set(v, nextDeg);
      if (nextDeg === 0 && !emitted.has(v)) {
        ready.push(v);
      }
    }
  }

  // Defensive invariant: always return every active step exactly once
  if (order.length < sortedStepIds.length) {
    for (const id of sortedStepIds) {
      if (!emitted.has(id)) {
        order.push(id);
      }
    }
  }

  return { order, dagParentsByStepId, brokenCycleEdges };
}

/**
 * Pure DAG step-lock evaluator. A step is unlocked iff all of its active
 * capital-flow DAG parents have been executed.
 */
export function evaluateStepLockStatus(
  graph: ExecutionFlowGraph,
  stepId: string,
  executedStepIds: ReadonlySet<string>,
): { unlocked: boolean; blockingParentIds: string[] } {
  const parents = graph.dagParentsByStepId[stepId] ?? [];
  const blockingParentIds = parents.filter((pid) => !executedStepIds.has(pid));
  return {
    unlocked: blockingParentIds.length === 0,
    blockingParentIds,
  };
}

/**
 * Builds the complete, deterministic 2D Directed Cashflow Graph (DAG + loop support)
 * from either `EvaluatedExecutionStep[]` or live `ExecutionFlowPanel` resolved steps.
 *
 * Design invariants:
 * - Prunes inactive steps (`active === false` or non-audit `amountUsd < 1`).
 * - Excludes pre-flight audit safety gates from cashflow nodes/edges while preserving
 *   exact 1-based `stepIndex` alignment with Stage 2 execution cards.
 * - Uses explicit `evaluatedEdges` when present (pruning dangling or 0-amount legs),
 *   or runs deterministic auto-inference for Diamond LP convergence, Y-shape parallel
 *   wallet fan-outs, conditional TP/SL exits, and recursive loops.
 * - Guarantees cycle-free `dagParentsByStepId` and `executionOrder`.
 */
export function buildExecutionFlowGraph(
  steps: ReadonlyArray<ExecutionGraphStepInput>,
  evaluatedEdges: ReadonlyArray<EvaluatedExecutionEdge> | undefined,
  locale: "vi" | "en" = "vi",
): ExecutionFlowGraph {
  const allNormalized = steps.map((s) => normalizeStepInput(s, locale));
  const allById = new Map(allNormalized.map((s) => [s.id, s]));

  // Active pruning: filter out inactive steps & assign 1-based Stage 2 card indices
  const activeAll = allNormalized.filter((s) => s.isActive);
  activeAll.forEach((s, idx) => {
    s.stepIndex = idx + 1;
  });

  // Capital-flow steps exclude pre-flight audit gates so 2D cashflow geometry stays crisp
  const capitalSteps = activeAll.filter((s) => !s.isAudit);
  if (capitalSteps.length === 0) {
    return {
      nodes: [],
      edges: [],
      topology: "linear",
      hasWalletRoot: false,
      dagParentsByStepId: {},
      executionOrder: [],
    };
  }

  const capitalById = new Map(capitalSteps.map((s) => [s.id, s]));
  const posById = new Map(capitalSteps.map((s, idx) => [s.id, idx]));

  // Helper: compute branch capital of an entry step without double-counting LP prep swaps
  const getBranchCapitalUsd = (stepId: string): number => {
    const step = capitalById.get(stepId);
    if (!step) return 0;
    if (step.feedsLpStepId) {
      const lpTarget = capitalById.get(step.feedsLpStepId);
      if (lpTarget && lpTarget.amountUsd >= step.amountUsd) {
        return lpTarget.amountUsd;
      }
    }
    return step.amountUsd;
  };

  // Edge deduplication store
  const edges: ExecutionGraphEdge[] = [];
  const edgeKeys = new Set<string>();
  const pairConnected = new Set<string>();

  const addEdge = (edge: ExecutionGraphEdge) => {
    const key = `${edge.from}=>${edge.to}::${edge.kind}`;
    if (edgeKeys.has(key)) return;
    edgeKeys.add(key);
    if (edge.kind !== "loop-back" && edge.kind !== "repay-target") {
      pairConnected.add(`${edge.from}=>${edge.to}`);
    }
    edges.push(edge);
  };

  const hasNonLoopEdge = (from: string, to: string): boolean =>
    pairConnected.has(`${from}=>${to}`);

  // 1. Try explicit evaluatedEdges first (filtering dangling & 0-amount legs)
  const rawExplicit = evaluatedEdges ?? [];
  let explicitCount = 0;

  for (let i = 0; i < rawExplicit.length; i++) {
    const raw = rawExplicit[i];
    const fromOk =
      raw.from === WALLET_ROOT_NODE_ID || capitalById.has(raw.from);
    const toOk = capitalById.has(raw.to);
    if (!fromOk || !toOk) continue;
    if (raw.from === raw.to && raw.kind !== "loop-back") continue;
    if (raw.kind !== "conditional" && raw.kind !== "loop-back" && raw.kind !== "repay-target") {
      if (raw.amountUsd !== undefined && raw.amountUsd < 0.01) continue;
      if (
        raw.amountUsd === undefined &&
        raw.sharePct !== undefined &&
        raw.sharePct < 0.05
      ) {
        continue;
      }
    }

    const fromStep = capitalById.get(raw.from);
    const toStep = capitalById.get(raw.to);
    const inferredLoopIter =
      raw.kind === "loop-back"
        ? (fromStep?.loopIterations ?? toStep?.loopIterations)
        : undefined;

    addEdge({
      id: raw.id || `edge_${i + 1}_${raw.from}_${raw.to}`.slice(0, 60),
      from: raw.from,
      to: raw.to,
      kind: raw.kind,
      ...(raw.label ? { label: raw.label } : {}),
      ...(raw.amountUsd !== undefined ? { amountUsd: round2(raw.amountUsd) } : {}),
      ...(raw.sharePct !== undefined ? { sharePct: round1(raw.sharePct) } : {}),
      ...(raw.conditionLabel ? { conditionLabel: raw.conditionLabel } : {}),
      ...(inferredLoopIter !== undefined && inferredLoopIter > 1
        ? { loopIterations: inferredLoopIter }
        : {}),
    });
    explicitCount++;
  }

  let hasWalletRoot = edges.some((e) => e.from === WALLET_ROOT_NODE_ID);

  // 2. Smart Auto-Inference when explicit evaluatedEdges are absent or produced 0 surviving edges
  if (explicitCount === 0) {
    // Helper: resolve active declared parents (bridging across pruned intermediate steps)
    const resolveActiveDeclaredParents = (step: NormalizedGraphStep): string[] => {
      const resolved: string[] = [];
      const seen = new Set<string>();
      const visit = (parentId: string, depth: number) => {
        if (depth > 4 || parentId === step.id || seen.has(parentId)) return;
        if (capitalById.has(parentId)) {
          seen.add(parentId);
          resolved.push(parentId);
          return;
        }
        // Bridge across a pruned intermediate step (e.g. prep swap dragged to 0%)
        const inactiveParent = allById.get(parentId);
        if (inactiveParent) {
          for (const gp of inactiveParent.dependsOnStepIds) {
            visit(gp, depth + 1);
          }
        }
      };
      for (const pid of step.dependsOnStepIds) {
        visit(pid, 0);
      }
      return resolved;
    };

    const matchesAsset = (
      producer: NormalizedGraphStep,
      consumer: NormalizedGraphStep,
    ): boolean => {
      if (
        producer.outputMint &&
        consumer.inputMint &&
        producer.outputMint === consumer.inputMint
      ) {
        return true;
      }
      const pOut = cleanBaseSymbol(producer.outputSymbol);
      const cIn = cleanBaseSymbol(consumer.inputSymbol);
      return Boolean(pOut && cIn && pOut === cIn);
    };

    // Phase 2A: Diamond / Triangle Convergence Auto-Inference into LP steps
    for (const lpStep of capitalSteps) {
      if (!lpStep.isLp) continue;
      const lpPos = posById.get(lpStep.id) ?? 0;

      // Find prep swap S feeding lpStep
      let prepSwap = capitalSteps.find(
        (s) => s.id !== lpStep.id && s.feedsLpStepId === lpStep.id,
      );
      if (!prepSwap) {
        const lpBase = cleanBaseSymbol(lpStep.outputSymbol) || cleanBaseSymbol(lpStep.inputSymbol);
        prepSwap = capitalSteps.find((s, idx) => {
          if (idx >= lpPos || !s.isSwap || s.id === lpStep.id) return false;
          const outBase = cleanBaseSymbol(s.outputSymbol);
          if (!lpBase || outBase !== lpBase) return false;
          return (
            s.fundingSource === "lp-prep" ||
            lpStep.dependsOnStepIds.includes(s.id)
          );
        });
      }

      if (!prepSwap) continue;

      // Find upstream funding parent U of prepSwap (e.g. Kamino borrow or prior sell)
      const prepPos = posById.get(prepSwap.id) ?? 0;
      const prepParents = resolveActiveDeclaredParents(prepSwap).filter(
        (pid) => pid !== lpStep.id,
      );
      let upstream: NormalizedGraphStep | undefined =
        prepParents.length > 0 ? capitalById.get(prepParents[0]) : undefined;

      if (
        !upstream &&
        (prepSwap.fundingSource === "borrowed" || prepSwap.fundingSource === "lp-prep")
      ) {
        for (let i = prepPos - 1; i >= 0; i--) {
          const cand = capitalSteps[i];
          if (cand.isBorrow && matchesAsset(cand, prepSwap)) {
            upstream = cand;
            break;
          }
        }
      }
      if (!upstream && prepSwap.fundedByPriorSell) {
        for (let i = prepPos - 1; i >= 0; i--) {
          const cand = capitalSteps[i];
          if (cand.actionKind === "sell") {
            upstream = cand;
            break;
          }
        }
      }

      if (upstream && upstream.id !== prepSwap.id && upstream.id !== lpStep.id) {
        const swapLegUsd = prepSwap.amountUsd;
        const quoteLegUsd = round2(Math.max(0, lpStep.amountUsd - swapLegUsd));
        const hasDualMerge = quoteLegUsd >= 1;
        const upBudget = upstream.amountUsd > 0 ? upstream.amountUsd : lpStep.amountUsd;
        const swapSharePct =
          hasDualMerge && upBudget > 0
            ? round1((swapLegUsd / upBudget) * 100)
            : undefined;
        const quoteSharePct =
          hasDualMerge && upBudget > 0
            ? round1((quoteLegUsd / upBudget) * 100)
            : undefined;

        addEdge({
          id: `infer_${upstream.id}_${prepSwap.id}`.slice(0, 60),
          from: upstream.id,
          to: prepSwap.id,
          kind: hasDualMerge ? "split" : "handoff",
          label: prepSwap.inputSymbol,
          amountUsd: swapLegUsd,
          ...(swapSharePct !== undefined ? { sharePct: swapSharePct } : {}),
        });

        addEdge({
          id: `infer_${prepSwap.id}_${lpStep.id}`.slice(0, 60),
          from: prepSwap.id,
          to: lpStep.id,
          kind: hasDualMerge ? "merge" : "handoff",
          label: prepSwap.outputSymbol,
          amountUsd: swapLegUsd,
        });

        if (hasDualMerge) {
          addEdge({
            id: `infer_${upstream.id}_${lpStep.id}`.slice(0, 60),
            from: upstream.id,
            to: lpStep.id,
            kind: "merge",
            label: lpStep.secondaryInputSymbol || upstream.outputSymbol || "USDC",
            amountUsd: quoteLegUsd,
            ...(quoteSharePct !== undefined ? { sharePct: quoteSharePct } : {}),
          });
        }
      } else {
        // Wallet-funded prep swap -> LP leg
        addEdge({
          id: `infer_${prepSwap.id}_${lpStep.id}`.slice(0, 60),
          from: prepSwap.id,
          to: lpStep.id,
          kind: "handoff",
          label: prepSwap.outputSymbol,
          amountUsd: prepSwap.amountUsd,
        });
      }
    }

    // Phase 2B: Remaining declared dependencies (dependsOnStepIds, feedsLpStepId, provenance)
    for (let idx = 0; idx < capitalSteps.length; idx++) {
      const step = capitalSteps[idx];
      const declaredParents = resolveActiveDeclaredParents(step);

      // Add any active feedsLpStepId reverse links targeting this step
      for (const other of capitalSteps) {
        if (other.id !== step.id && other.feedsLpStepId === step.id) {
          if (!declaredParents.includes(other.id)) {
            declaredParents.push(other.id);
          }
        }
      }

      // Emit declared parent edges not already created
      for (const pid of declaredParents) {
        if (hasNonLoopEdge(pid, step.id)) continue;
        const parent = capitalById.get(pid);
        if (!parent) continue;

        const isConditionalExit =
          step.isExit && parent.isAcquire && matchesAsset(parent, step);
        const edgeAmount = step.isBorrow
          ? (step.collateralAmountUsd ?? parent.amountUsd)
          : step.amountUsd;

        addEdge({
          id: `infer_${pid}_${step.id}`.slice(0, 60),
          from: pid,
          to: step.id,
          kind: isConditionalExit ? "conditional" : "handoff",
          label: isConditionalExit ? step.inputSymbol : parent.outputSymbol,
          amountUsd: round2(edgeAmount),
        });
      }

      // Provenance fallback if step has no incoming edge yet
      const hasIncomingAlready = edges.some(
        (e) => e.to === step.id && e.kind !== "loop-back",
      );
      if (!hasIncomingAlready) {
        let inferredParent: NormalizedGraphStep | undefined;
        let inferredKind: GenUiExecutionEdgeKind = "handoff";

        if (step.fundedByPriorSell) {
          for (let j = idx - 1; j >= 0; j--) {
            if (capitalSteps[j].actionKind === "sell") {
              inferredParent = capitalSteps[j];
              break;
            }
          }
        } else if (step.fundingSource === "borrowed") {
          for (let j = idx - 1; j >= 0; j--) {
            if (capitalSteps[j].isBorrow) {
              inferredParent = capitalSteps[j];
              break;
            }
          }
        } else if (step.fundingSource === "prior-step") {
          for (let j = idx - 1; j >= 0; j--) {
            if (matchesAsset(capitalSteps[j], step)) {
              inferredParent = capitalSteps[j];
              break;
            }
          }
        } else if (step.isExit) {
          // Conditional TP/SL / Unstake / LP-withdraw exit matching a prior acquisition
          for (let j = idx - 1; j >= 0; j--) {
            const cand = capitalSteps[j];
            if (cand.isAcquire && matchesAsset(cand, step)) {
              inferredParent = cand;
              inferredKind = "conditional";
              break;
            }
          }
        }

        if (inferredParent && !hasNonLoopEdge(inferredParent.id, step.id)) {
          const edgeAmount = step.isBorrow
            ? (step.collateralAmountUsd ?? inferredParent.amountUsd)
            : step.amountUsd;
          addEdge({
            id: `infer_${inferredParent.id}_${step.id}`.slice(0, 60),
            from: inferredParent.id,
            to: step.id,
            kind: inferredKind,
            label:
              inferredKind === "conditional"
                ? step.inputSymbol
                : inferredParent.outputSymbol,
            amountUsd: round2(edgeAmount),
          });
        }
      }
    }

    // Phase 2C: Y-Shape Parallel Fan-Out Auto-Inference (virtual wallet_root)
    const entrySteps = capitalSteps.filter(
      (s) => !edges.some((e) => e.to === s.id && e.kind !== "loop-back"),
    );

    if (entrySteps.length >= 2) {
      hasWalletRoot = true;
      const branchAmounts = entrySteps.map((s) => getBranchCapitalUsd(s.id));
      const totalBudgetUsd = round2(
        branchAmounts.reduce((sum, amt) => sum + amt, 0),
      );

      entrySteps.forEach((entry, i) => {
        const branchUsd = branchAmounts[i];
        const sharePct =
          totalBudgetUsd > 0
            ? round1((branchUsd / totalBudgetUsd) * 100)
            : undefined;
        addEdge({
          id: `infer_wallet_${entry.id}`.slice(0, 60),
          from: WALLET_ROOT_NODE_ID,
          to: entry.id,
          kind: "split",
          amountUsd: round2(branchUsd),
          ...(sharePct !== undefined ? { sharePct } : {}),
        });
      });
    }

    // Phase 2D: Upgrade handoff edges at multi-branch splits & multi-input merges
    const outDagCount = new Map<string, number>();
    const inDagStepCount = new Map<string, number>();
    for (const e of edges) {
      if (e.kind === "loop-back" || e.kind === "conditional") continue;
      outDagCount.set(e.from, (outDagCount.get(e.from) ?? 0) + 1);
      if (e.from !== WALLET_ROOT_NODE_ID) {
        inDagStepCount.set(e.to, (inDagStepCount.get(e.to) ?? 0) + 1);
      }
    }

    for (const e of edges) {
      if (e.kind !== "handoff") continue;
      if ((inDagStepCount.get(e.to) ?? 0) >= 2) {
        e.kind = "merge";
      } else if ((outDagCount.get(e.from) ?? 0) >= 2) {
        e.kind = "split";
        const src = capitalById.get(e.from);
        if (
          src &&
          src.amountUsd > 0 &&
          e.amountUsd !== undefined &&
          e.sharePct === undefined
        ) {
          e.sharePct = round1((e.amountUsd / src.amountUsd) * 100);
        }
      }
    }

    // Phase 2E: Synthesize loop-back edge when a step declares loopIterations > 1
    const loopSteps = capitalSteps.filter((s) => (s.loopIterations ?? 1) > 1);
    if (
      loopSteps.length > 0 &&
      !edges.some((e) => e.kind === "loop-back") &&
      capitalSteps.length >= 2
    ) {
      const maxIter = Math.max(...loopSteps.map((s) => s.loopIterations ?? 1));
      const loopHead = capitalSteps[0];
      const loopTail = capitalSteps[capitalSteps.length - 1];
      if (loopTail.id !== loopHead.id) {
        addEdge({
          id: `infer_loop_${loopTail.id}_${loopHead.id}`.slice(0, 60),
          from: loopTail.id,
          to: loopHead.id,
          kind: "loop-back",
          label: locale === "vi" ? `Lặp ×${maxIter}` : `Loop ×${maxIter}`,
          loopIterations: maxIter,
        });
      }
    }
  } else {
    // Explicit edges exist: enrich loop-back labels/iterations if omitted
    const maxLoopIter = capitalSteps.reduce(
      (max, s) => Math.max(max, s.loopIterations ?? 0),
      0,
    );
    for (const e of edges) {
      if (e.kind === "loop-back") {
        const iter = e.loopIterations ?? (maxLoopIter > 1 ? maxLoopIter : undefined);
        if (iter && iter > 1) {
          e.loopIterations = iter;
          if (!e.label) {
            e.label = locale === "vi" ? `Lặp ×${iter}` : `Loop ×${iter}`;
          }
        }
      }
    }
  }

  // 3. Assemble ExecutionGraphNode[] (with optional virtual wallet_root node)
  const nodes: ExecutionGraphNode[] = [];

  if (hasWalletRoot) {
    const walletOutgoing = edges.filter(
      (e) =>
        e.from === WALLET_ROOT_NODE_ID &&
        e.kind !== "loop-back" &&
        e.kind !== "repay-target",
    );
    const seenTargets = new Set<string>();
    let walletTotalUsd = 0;
    const allHaveAmount =
      walletOutgoing.length > 0 &&
      walletOutgoing.every((e) => e.amountUsd !== undefined);

    if (allHaveAmount) {
      walletTotalUsd = round2(
        walletOutgoing.reduce((acc, e) => acc + (e.amountUsd ?? 0), 0),
      );
    } else {
      for (const e of walletOutgoing) {
        if (seenTargets.has(e.to)) continue;
        seenTargets.add(e.to);
        walletTotalUsd += e.amountUsd ?? getBranchCapitalUsd(e.to);
      }
      walletTotalUsd = round2(walletTotalUsd);
    }

    // Fill missing sharePct on wallet_root split edges when total is positive
    if (walletTotalUsd > 0) {
      for (const e of walletOutgoing) {
        if (
          e.kind === "split" &&
          e.sharePct === undefined &&
          e.amountUsd !== undefined
        ) {
          e.sharePct = round1((e.amountUsd / walletTotalUsd) * 100);
        }
      }
    }

    const walletTitle = locale === "vi" ? "Ví" : "Wallet";
    nodes.push({
      id: WALLET_ROOT_NODE_ID,
      kind: "wallet-root",
      title: walletTitle,
      shortTitle: walletTitle,
      amountUsd: walletTotalUsd,
      sharePct: 100,
      isActive: true,
    });
  }

  const incomingByStepId = new Map<string, ExecutionGraphEdge[]>();
  for (const e of edges) {
    if (e.kind === "loop-back" || e.kind === "repay-target") continue;
    let list = incomingByStepId.get(e.to);
    if (!list) {
      list = [];
      incomingByStepId.set(e.to, list);
    }
    list.push(e);
  }

  for (const step of capitalSteps) {
    const incoming = incomingByStepId.get(step.id) ?? [];
    const isConditional =
      incoming.length > 0 && incoming.every((e) => e.kind === "conditional");
    const walletEdge = incoming.find(
      (e) => e.from === WALLET_ROOT_NODE_ID && e.sharePct !== undefined,
    );

    nodes.push({
      id: step.id,
      kind: "step",
      stepIndex: step.stepIndex,
      protocol: step.protocol,
      actionKind: step.actionKind,
      title: step.title,
      shortTitle: step.shortTitle,
      ...(step.subtitle ? { subtitle: step.subtitle } : {}),
      inputSymbol: step.inputSymbol,
      outputSymbol: step.outputSymbol,
      amountUsd: step.amountUsd,
      ...(step.tokenAmountUi !== undefined
        ? { tokenAmountUi: step.tokenAmountUi }
        : {}),
      ...(step.tokenAmountUnit ? { tokenAmountUnit: step.tokenAmountUnit } : {}),
      ...(walletEdge?.sharePct !== undefined
        ? { sharePct: walletEdge.sharePct }
        : {}),
      ...(step.branchGroup ? { branchGroup: step.branchGroup } : {}),
      ...(step.loopIterations !== undefined
        ? { loopIterations: step.loopIterations }
        : {}),
      ...(isConditional ? { isConditional: true } : {}),
      isActive: true,
    });
  }

  // 4. Compute safe topological order, DAG lock parents, and topology classification
  const { order: executionOrder, dagParentsByStepId } = computeSafeExecutionOrder({
    nodes,
    edges,
  });
  const topology = detectFlowTopology({ nodes, edges });

  return {
    nodes,
    edges,
    topology,
    hasWalletRoot,
    dagParentsByStepId,
    executionOrder,
  };
}
