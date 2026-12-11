import {
  computePipelineTotalUsdcRequired,
  type ExecutionFlowConfig,
} from "@/lib/execution-flow";
import type { ExecutionProtocol } from "@/lib/protocol-simulate";

export const STRATEGY_RUNS_STORAGE_KEY = "daneon_strategy_runs_v1";
const MAX_STRATEGY_RUNS = 40;

export type StrategyRunMode = "step-by-step" | "batch";
export type StrategyRunStatus =
  | "in_progress"
  | "completed"
  | "halted_risk"
  | "closed";

export type StrategyStepExecState =
  | "pending"
  | "simulated"
  | "executed"
  | "blocked"
  | "error";

export interface StrategyStepExecutionRecord {
  stepId: string;
  stepNumber: number;
  protocol: ExecutionProtocol;
  titleVi: string;
  titleEn: string;
  amountUsd: number;
  inputSymbol: string;
  outputSymbol: string;
  rangePct?: number;
  state: StrategyStepExecState;
  slot?: number | null;
  unitsConsumed?: number | null;
  outAmountUi?: number | null;
  priceImpactPct?: number | null;
  txSignature?: string;
  summaryVi?: string;
  summaryEn?: string;
  updatedAt: string;
}

export interface StrategyRunRecord {
  id: string;
  titleVi: string;
  titleEn: string;
  sourceGenUiNodeId?: string;
  specId?: string;
  baseSymbol: string;
  baseMint: string;
  poolAddress: string;
  executionMode: StrategyRunMode;
  tradingMode: "demo" | "real";
  capitalUsd: number;
  entryPriceUsd: number;
  rangePct?: number;
  lowerPriceUsd?: number;
  upperPriceUsd?: number;
  status: StrategyRunStatus;
  steps: StrategyStepExecutionRecord[];
  createdAt: string;
  updatedAt: string;
}

export interface StrategyRunLiveStatus {
  completedSteps: number;
  totalSteps: number;
  progressPct: number;
  livePriceUsd: number;
  priceChangePct: number;
  rangeState: "in_range" | "below_range" | "above_range" | "none";
}

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isValidStepRecord(v: unknown): v is StrategyStepExecutionRecord {
  if (!isPlainRecord(v)) return false;
  return (
    typeof v.stepId === "string" &&
    typeof v.stepNumber === "number" &&
    typeof v.protocol === "string" &&
    typeof v.titleVi === "string" &&
    typeof v.titleEn === "string" &&
    typeof v.amountUsd === "number" &&
    Number.isFinite(v.amountUsd) &&
    typeof v.state === "string"
  );
}

function isValidRunRecord(v: unknown): v is StrategyRunRecord {
  if (!isPlainRecord(v)) return false;
  return (
    typeof v.id === "string" &&
    v.id.length > 0 &&
    typeof v.titleVi === "string" &&
    typeof v.titleEn === "string" &&
    typeof v.baseSymbol === "string" &&
    typeof v.baseMint === "string" &&
    typeof v.capitalUsd === "number" &&
    Number.isFinite(v.capitalUsd) &&
    typeof v.entryPriceUsd === "number" &&
    Number.isFinite(v.entryPriceUsd) &&
    Array.isArray(v.steps) &&
    v.steps.every(isValidStepRecord) &&
    typeof v.createdAt === "string" &&
    typeof v.updatedAt === "string"
  );
}

export function loadStrategyRuns(): StrategyRunRecord[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(STRATEGY_RUNS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isValidRunRecord).slice(0, MAX_STRATEGY_RUNS);
  } catch {
    return [];
  }
}

export function saveStrategyRuns(runs: StrategyRunRecord[]): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      STRATEGY_RUNS_STORAGE_KEY,
      JSON.stringify(runs.slice(0, MAX_STRATEGY_RUNS))
    );
  } catch {
    // Ignore storage quota errors
  }
}

export function createStrategyRunId(prefix = "run"): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

export function buildInitialStrategyRun(params: {
  id?: string;
  config: ExecutionFlowConfig;
  resolvedAmounts: Record<
    string,
    {
      amountUsd: number;
      rangePct?: number;
      lowerRangePct?: number;
      upperRangePct?: number;
    }
  >;
  executionMode: StrategyRunMode;
  tradingMode: "demo" | "real";
  entryPriceUsd: number;
  nowIso?: string;
}): StrategyRunRecord {
  const {
    id = createStrategyRunId(),
    config,
    resolvedAmounts,
    executionMode,
    tradingMode,
    entryPriceUsd,
    nowIso = new Date().toISOString(),
  } = params;

  const steps: StrategyStepExecutionRecord[] = config.steps.map((step) => {
    const live = resolvedAmounts[step.id];
    return {
      stepId: step.id,
      stepNumber: step.stepNumber,
      protocol: step.protocol,
      titleVi: step.titleVi,
      titleEn: step.titleEn,
      amountUsd: live?.amountUsd ?? step.amountUsd,
      inputSymbol: step.inputSymbol,
      outputSymbol: step.outputSymbol,
      rangePct: live?.rangePct ?? step.rangePct,
      state: "pending",
      updatedAt: nowIso,
    };
  });

  const rangeStepSpec = config.steps.find((s) => {
    const live = resolvedAmounts[s.id];
    return (
      (typeof (live?.rangePct ?? s.rangePct) === "number" &&
        (live?.rangePct ?? s.rangePct ?? 0) > 0) ||
      (typeof (live?.lowerRangePct ?? s.lowerRangePct) === "number" &&
        (live?.lowerRangePct ?? s.lowerRangePct ?? 0) > 0)
    );
  });
  const rangeLive = rangeStepSpec ? resolvedAmounts[rangeStepSpec.id] : undefined;
  const rangePct = rangeLive?.rangePct ?? rangeStepSpec?.rangePct;
  const lowerPct = rangeLive?.lowerRangePct ?? rangeStepSpec?.lowerRangePct ?? rangePct;
  const upperPct = rangeLive?.upperRangePct ?? rangeStepSpec?.upperRangePct ?? rangePct;

  const lowerPriceUsd =
    lowerPct && entryPriceUsd > 0
      ? Number((entryPriceUsd * Math.max(0.01, 1 - lowerPct / 100)).toFixed(6))
      : undefined;
  const upperPriceUsd =
    upperPct && entryPriceUsd > 0
      ? Number((entryPriceUsd * (1 + upperPct / 100)).toFixed(6))
      : undefined;

  const pipelineCapital = computePipelineTotalUsdcRequired(
    config.steps.map((step) => ({
      step,
      live: { amountUsd: resolvedAmounts[step.id]?.amountUsd ?? step.amountUsd },
    }))
  );
  const capitalUsd =
    pipelineCapital > 0
      ? pipelineCapital
      : Math.max(...steps.map((s) => s.amountUsd), steps[0]?.amountUsd ?? 0);

  return {
    id,
    titleVi: config.titleVi,
    titleEn: config.titleEn,
    ...(config.sourceGenUiNodeId
      ? { sourceGenUiNodeId: config.sourceGenUiNodeId }
      : {}),
    ...(config.specId ? { specId: config.specId } : {}),
    baseSymbol: config.baseSymbol,
    baseMint: config.baseMint,
    poolAddress: config.poolAddress,
    executionMode,
    tradingMode,
    capitalUsd: Number(capitalUsd.toFixed(2)),
    entryPriceUsd,
    ...(rangePct !== undefined ? { rangePct } : {}),
    ...(lowerPriceUsd !== undefined ? { lowerPriceUsd } : {}),
    ...(upperPriceUsd !== undefined ? { upperPriceUsd } : {}),
    status: "in_progress",
    steps,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}

export function deriveStrategyRunStatus(
  steps: StrategyStepExecutionRecord[],
  priorStatus?: StrategyRunStatus
): StrategyRunStatus {
  if (priorStatus === "closed") return "closed";
  if (steps.some((s) => s.state === "blocked")) return "halted_risk";
  if (steps.length > 0 && steps.every((s) => s.state === "executed")) {
    return "completed";
  }
  return "in_progress";
}

export function computeStrategyRunLiveStatus(
  run: StrategyRunRecord,
  livePriceUsd?: number | null
): StrategyRunLiveStatus {
  const totalSteps = run.steps.length;
  const completedSteps = run.steps.filter((s) => s.state === "executed").length;
  const progressPct =
    totalSteps > 0 ? Math.round((completedSteps / totalSteps) * 100) : 0;

  const effectiveLivePrice =
    typeof livePriceUsd === "number" &&
    Number.isFinite(livePriceUsd) &&
    livePriceUsd > 0
      ? livePriceUsd
      : run.entryPriceUsd;

  const priceChangePct =
    run.entryPriceUsd > 0
      ? Number(
          (((effectiveLivePrice - run.entryPriceUsd) / run.entryPriceUsd) * 100).toFixed(2)
        )
      : 0;

  let rangeState: StrategyRunLiveStatus["rangeState"] = "none";
  if (
    typeof run.lowerPriceUsd === "number" &&
    typeof run.upperPriceUsd === "number" &&
    run.lowerPriceUsd > 0 &&
    run.upperPriceUsd > run.lowerPriceUsd &&
    effectiveLivePrice > 0
  ) {
    if (effectiveLivePrice < run.lowerPriceUsd) {
      rangeState = "below_range";
    } else if (effectiveLivePrice > run.upperPriceUsd) {
      rangeState = "above_range";
    } else {
      rangeState = "in_range";
    }
  }

  return {
    completedSteps,
    totalSteps,
    progressPct,
    livePriceUsd: effectiveLivePrice,
    priceChangePct,
    rangeState,
  };
}

export interface StrategyStepSyncDescriptor {
  stepId: string;
  stepNumber: number;
  protocol: ExecutionProtocol;
  titleVi: string;
  titleEn: string;
  amountUsd: number;
  inputSymbol: string;
  outputSymbol: string;
  rangePct?: number;
}

export interface StrategyStepUpdatePatch {
  state: StrategyStepExecState;
  amountUsd?: number;
  slot?: number | null;
  unitsConsumed?: number | null;
  outAmountUi?: number | null;
  priceImpactPct?: number | null;
  txSignature?: string;
  summaryVi?: string;
  summaryEn?: string;
}

/**
 * Matches the freshest non-closed StrategyRunRecord for a GenUI node & spec instance.
 * When `specId` is provided, strictly requires `r.specId === specId` so replacing a
 * strategy or opening a new tab NEVER leaks `✓ Executed` state from a prior tab/spec.
 */
export function findLatestStrategyRunForNode(
  runs: ReadonlyArray<StrategyRunRecord>,
  params: {
    nodeId?: string;
    specId?: string;
    stepIds?: ReadonlyArray<string>;
  }
): StrategyRunRecord | null {
  const { nodeId, specId, stepIds } = params;
  if (!nodeId) return null;

  const cleanSpecId = specId?.trim();
  const candidates = runs.filter(
    (r) =>
      r.sourceGenUiNodeId === nodeId &&
      r.status !== "closed" &&
      r.steps.length > 0 &&
      (!cleanSpecId || r.specId === cleanSpecId)
  );
  if (candidates.length === 0) return null;
  if (candidates.length === 1) return candidates[0];

  const stepIdSet = stepIds && stepIds.length > 0 ? new Set(stepIds) : null;
  const parseTs = (iso: string): number => {
    const ms = Date.parse(iso);
    return Number.isFinite(ms) ? ms : 0;
  };
  const overlapCount = (run: StrategyRunRecord): number => {
    if (!stepIdSet) return 0;
    let count = 0;
    for (const s of run.steps) {
      if (stepIdSet.has(s.stepId)) count += 1;
    }
    return count;
  };

  let best = candidates[0];
  let bestTs = parseTs(best.updatedAt);
  let bestOverlap = overlapCount(best);

  for (let i = 1; i < candidates.length; i += 1) {
    const cur = candidates[i];
    const curTs = parseTs(cur.updatedAt);
    const curOverlap = overlapCount(cur);
    if (
      curTs > bestTs ||
      (curTs === bestTs && curOverlap > bestOverlap)
    ) {
      best = cur;
      bestTs = curTs;
      bestOverlap = curOverlap;
    }
  }
  return best;
}

/**
 * Applies a single step execution update onto a StrategyRunRecord while preserving
 * all previously executed steps and optionally reconciling active step metadata
 * (e.g. after DEX rename or step edits).
 */
export function applyStepUpdateToStrategyRun(
  run: StrategyRunRecord,
  stepId: string,
  patch: StrategyStepUpdatePatch,
  options?: {
    executionMode?: StrategyRunMode;
    syncSteps?: ReadonlyArray<StrategyStepSyncDescriptor>;
    titleVi?: string;
    titleEn?: string;
    nowIso?: string;
  }
): StrategyRunRecord {
  const nowIso = options?.nowIso ?? new Date().toISOString();
  const existingById = new Map(run.steps.map((s) => [s.stepId, s]));

  const baseSteps: StrategyStepExecutionRecord[] =
    options?.syncSteps && options.syncSteps.length > 0
      ? options.syncSteps.map((desc) => {
          const prev = existingById.get(desc.stepId);
          if (prev) {
            return {
              ...prev,
              stepNumber: desc.stepNumber,
              protocol: desc.protocol,
              titleVi: desc.titleVi,
              titleEn: desc.titleEn,
              inputSymbol: desc.inputSymbol,
              outputSymbol: desc.outputSymbol,
              ...(desc.rangePct !== undefined ? { rangePct: desc.rangePct } : {}),
            };
          }
          return {
            stepId: desc.stepId,
            stepNumber: desc.stepNumber,
            protocol: desc.protocol,
            titleVi: desc.titleVi,
            titleEn: desc.titleEn,
            amountUsd: Number(desc.amountUsd.toFixed(2)),
            inputSymbol: desc.inputSymbol,
            outputSymbol: desc.outputSymbol,
            ...(desc.rangePct !== undefined ? { rangePct: desc.rangePct } : {}),
            state: "pending",
            updatedAt: nowIso,
          };
        })
      : run.steps;

  const nextSteps = baseSteps.map((s) => {
    if (s.stepId !== stepId) return s;
    return {
      ...s,
      ...(typeof patch.amountUsd === "number"
        ? { amountUsd: Number(patch.amountUsd.toFixed(2)) }
        : {}),
      state: patch.state,
      ...(patch.slot !== undefined ? { slot: patch.slot } : {}),
      ...(patch.unitsConsumed !== undefined
        ? { unitsConsumed: patch.unitsConsumed }
        : {}),
      ...(patch.outAmountUi !== undefined ? { outAmountUi: patch.outAmountUi } : {}),
      ...(patch.priceImpactPct !== undefined
        ? { priceImpactPct: patch.priceImpactPct }
        : {}),
      ...(patch.txSignature ? { txSignature: patch.txSignature } : {}),
      ...(patch.summaryVi ? { summaryVi: patch.summaryVi } : {}),
      ...(patch.summaryEn ? { summaryEn: patch.summaryEn } : {}),
      updatedAt: nowIso,
    };
  });

  return {
    ...run,
    ...(options?.titleVi ? { titleVi: options.titleVi } : {}),
    ...(options?.titleEn ? { titleEn: options.titleEn } : {}),
    executionMode: options?.executionMode ?? run.executionMode,
    steps: nextSteps,
    status: deriveStrategyRunStatus(nextSteps, run.status),
    updatedAt: nowIso,
  };
}

/**
 * Resets all step execution states on a StrategyRunRecord back to "pending".
 */
export function resetStrategyRunSteps(
  run: StrategyRunRecord,
  nowIso = new Date().toISOString()
): StrategyRunRecord {
  return {
    ...run,
    status: "in_progress",
    steps: run.steps.map((s) => ({
      stepId: s.stepId,
      stepNumber: s.stepNumber,
      protocol: s.protocol,
      titleVi: s.titleVi,
      titleEn: s.titleEn,
      amountUsd: s.amountUsd,
      inputSymbol: s.inputSymbol,
      outputSymbol: s.outputSymbol,
      ...(s.rangePct !== undefined ? { rangePct: s.rangePct } : {}),
      state: "pending",
      updatedAt: nowIso,
    })),
    updatedAt: nowIso,
  };
}
