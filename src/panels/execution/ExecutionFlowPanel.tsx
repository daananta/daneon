"use client";

import { useQuery } from "@tanstack/react-query";
import { poolSearchOptions } from "@/components/workbench/pool-presets";
import { selectDisplayPool } from "@/lib/pool-discovery";
import { scenarioStepIds } from "@/lib/execution-policy";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  ArrowRightLeft,
  CheckCircle2,
  ChevronDown,
  Clock,
  ExternalLink,
  FlaskConical,
  GitBranch,
  Layers,
  Link2,
  ListChecks,
  Loader2,
  Lock,
  MoreHorizontal,
  Play,
  PlusCircle,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Workflow,
  Zap,
} from "lucide-react";
import { toast } from "sonner";
import {
  StrategyFlowGraph,
  type GraphNodeRunStatus,
} from "@/components/execution/StrategyFlowGraph";
import {
  InspectableGenUiBlock,
  type GenUiInspectProps,
} from "@/components/genui/GenUiElementCommentPopover";
import {
  cleanLpBaseSymbol,
  resolveLpDisplayPairSymbols,
  resolvePipelineMetrics,
  snapshotDisplayPrices,
  stepPriceUsd,
} from "@/lib/execution-step-metrics";
import {
  buildEdgeHandoffLabel,
  buildSimulateAllToastDescription,
  formatRangeCompact,
  type StepRunStatus,
} from "./step-presentation";
import {
  computeExpectedStepBalanceDelta,
  type ExpectedDeltaTone,
} from "@/lib/execution-step-delta";
import {
  buildExecutionFlowFromGenUi,
  buildExecutionScopeKey,
  classifyStepEdge,
  computeLpPairingBreakdown,
  computePipelineDemoFundingCheck,
  formatStepAmountDisplay,
  isExternalManualExecutionStep,
  isKaminoBorrowAction,
  isStableSymbol,
  JITOSOL_SOLANA_MINT,
  resolveLiveExecutionEdges,
  type ExecutionFlowConfig,
  type ExecutionStepSpec,
  type StepEdgeKind,
} from "@/lib/execution-flow";
import {
  buildExecutionFlowGraph,
  evaluateStepLockStatus,
} from "@/lib/execution-graph";
import { PanelState } from "@/components/ui/PanelState";
import { formatTokenPrice, formatUsdCompact } from "@/lib/format";
import { resolveSpecCoupledPool } from "@/lib/genui-engine";
import type { PinnedGenUiTarget } from "@/lib/genui/element-patch";
import { localizeGenUiTitle } from "@/lib/genui/localize-spec";
import {
  recompileGenUiSpecForLocale,
  resolveStrategyTitleForLocale,
} from "@/lib/strategy-ir/recompile";
import { useLanguage } from "@/lib/i18n";
import { isPublicDryRunBalanceShortageError } from "@/lib/jupiter-simulate";
import {
  depositDemoSol,
  isCurrentDemoWallet,
  type PaperWalletState,
} from "@/lib/paper-wallet";
import { isSyntheticDemoDefiMint } from "@/lib/portfolio-analytics";
import { demoUnderlyingMint } from "@/lib/demo/positions";
import { demoReceiptChips, describeDemoReceipt, type DemoReceipt } from "@/lib/demo/receipt";
import { settleDemoStep, type DemoSettlement } from "@/lib/demo/settle";
import { buildFallbackRefreshPrompt, buildRefreshTarget } from "@/lib/genui/refresh-plan";
import type { RefreshPlanTarget } from "@/lib/genui/types";
import { executionIssue, planExpiryAtClientMs, projectionNotice } from "@/lib/strategy-ir/execution-availability";
import { demoTokenQuantity, matchesDemoPlan, pinDemoPlan } from "@/lib/demo/run";
import {
  PROTOCOL_PROGRAM_IDS,
  type ExecutionProtocol,
  type ProtocolSimulateResponse,
} from "@/lib/protocol-simulate";
import { getMintTickSnapshot } from "@/lib/live-tick-hub";
import { SOL_MINT, USDC_MINT } from "@/lib/solana-assets";
import { demoWalletLedgerReadOnly, type SolanaInjectedProvider } from "@/lib/solana-wallet-client";
import {
  applyStepUpdateToStrategyRun,
  buildInitialStrategyRun,
  createStrategyRunId,
  findLatestStrategyRunForNode,
  type StrategyRunMode,
  type StrategyRunRecord,
  type StrategyStepExecState,
} from "@/lib/strategy-runs";
import type { SolanaPool } from "@/lib/types";
import { useWorkbenchStore } from "@/store/workbenchStore";
import type { WhiteboardNodeItem } from "@/whiteboard/types";

export interface ExecutionPipelineRunnerProps {
  config: ExecutionFlowConfig;
  linkedGenUiNode: WhiteboardNodeItem | null;
  resolvedPool: SolanaPool;
  walletAddress?: string | null;
  walletProvider?: SolanaInjectedProvider | null;
  onOpenWalletConnect?: () => void;
  onFocusNode?: (nodeId: string) => void;
  onApplyAmountToSwap?: import("@/terminal/swap-prefill").ApplyUsdcBuy;
  onOpenPortfolio?: () => void;
  onPopOutTab?: () => void;
  /** When embedded inside GenUiPanel Stage 2, omit duplicate outer title bar. */
  embedded?: boolean;
  /** Optional Inspect-to-Edit state & handlers for picking and commenting on execution steps. */
  inspect?: GenUiInspectProps;
}

export interface ExecutionFlowPanelProps {
  node: WhiteboardNodeItem;
  pool: SolanaPool;
  allNodes: WhiteboardNodeItem[];
  allPools: SolanaPool[];
  walletAddress?: string | null;
  walletProvider?: SolanaInjectedProvider | null;
  onOpenWalletConnect?: () => void;
  onFocusNode?: (nodeId: string) => void;
  onApplyAmountToSwap?: import("@/terminal/swap-prefill").ApplyUsdcBuy;
  onOpenPortfolio?: () => void;
  onRunPrompt?: (prompt: string) => void;
  onRefreshPlan?: (prompt: string, target: RefreshPlanTarget) => void;
}

type ExtendedProtocolSimulateResponse = ProtocolSimulateResponse & {
  targetProgramInvoked?: boolean;
  error?: string | null;
  errSummary?: string | null;
  rpcErr?: unknown;
};

interface StepRunState {
  status: StepRunStatus;
  demoReceipt?: DemoReceipt;
  response?: ExtendedProtocolSimulateResponse;
  error?: string;
  simulating?: boolean;
  executing?: boolean;
  txSignature?: string;
  executedAmountUsd?: number;
  executedTokenAmountUi?: number;
  executedAuditKey?: string;
  executedSummaryVi?: string;
  executedSummaryEn?: string;
}

function collectDemoTickPrices(paperWallet: PaperWalletState): Record<string, number> {
  const map: Record<string, number> = {};
  for (const pos of Object.values(paperWallet.positions)) {
    if (!pos?.mint) continue;
    const mint = demoUnderlyingMint(pos.mint);
    const tick = getMintTickSnapshot(mint);
    if (tick.priceUsd !== null && Number.isFinite(tick.priceUsd) && tick.priceUsd > 0) {
      map[mint] = tick.priceUsd;
    }
  }
  return map;
}

function auditIdentityKey(
  step: ExecutionStepSpec,
  live: { amountUsd: number; tokenAmountUi?: number },
): string {
  return JSON.stringify([
    step.outputMint,
    step.poolAddress ?? "",
    step.slippageBps ?? 50,
    live.amountUsd,
    live.tokenAmountUi ?? null,
  ]);
}

function isAuditExecutionCurrent(params: {
  auditEntry: { step: ExecutionStepSpec; live: { amountUsd: number; tokenAmountUi?: number } };
  auditRecord?: StrategyRunRecord["steps"][number];
  auditState?: StepRunState;
  run?: StrategyRunRecord | null;
  liveSteps: ReadonlyArray<{ step: ExecutionStepSpec; live: { amountUsd: number; tokenAmountUi?: number } }>;
}): boolean {
  const { auditEntry, auditRecord, auditState, run, liveSteps } = params;
  if (run?.demoPlan && !matchesDemoPlan(liveSteps, run.demoPlan)) return false;
  const expectedKey = auditIdentityKey(auditEntry.step, auditEntry.live);
  if (auditState?.executedAuditKey && auditState.executedAuditKey !== expectedKey) return false;
  const recordedUsd = auditRecord?.amountUsd ?? auditState?.executedAmountUsd;
  if (typeof recordedUsd === "number" && recordedUsd !== auditEntry.live.amountUsd) return false;
  if (
    auditState?.executedTokenAmountUi !== undefined &&
    auditEntry.live.tokenAmountUi !== undefined &&
    auditState.executedTokenAmountUi !== auditEntry.live.tokenAmountUi
  ) {
    return false;
  }
  return true;
}

// A dry run must never replace a receipt or the status of a historic signature.
function canDryRun(state?: StepRunState) {
  return !state?.demoReceipt && !state?.txSignature;
}

function safeExternalHttpUrl(url?: string | null): string | undefined {
  if (typeof url !== "string") return undefined;
  const trimmed = url.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return trimmed;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function isPublicSignerBalanceLimitedSim(
  res: ExtendedProtocolSimulateResponse | undefined
): boolean {
  if (!res) return false;
  if (res.signerBalanceLimited === true) return true;
  if (
    res.simulationMode === "public-dry-run" &&
    isPublicDryRunBalanceShortageError({
      logs: res.logs,
      errSummary: res.errSummary,
    })
  ) {
    return true;
  }
  return false;
}

const EMPTY_GENUI_VALUES: Record<string, number> = {};

const PROTOCOL_DISPLAY_LABELS: Record<ExecutionProtocol, string> = {
  "solana-audit": "Solana RPC",
  jupiter: "Jupiter v6",
  orca: "Orca Whirlpool",
  raydium: "Raydium CLMM",
  meteora: "Meteora DLMM",
  kamino: "Kamino Lend",
  jito: "Jito Stake",
  reserve: "USDC Reserve",
};

const PROTOCOL_SHORT_BADGE_LABELS: Record<ExecutionProtocol, string> = {
  "solana-audit": "Solana RPC",
  jupiter: "Jupiter",
  orca: "Orca",
  raydium: "Raydium",
  meteora: "Meteora",
  kamino: "Kamino",
  jito: "Jito",
  reserve: "USDC",
};

function shortenProgramId(id: string): string {
  if (!id || id.length <= 12) return id;
  return `${id.slice(0, 4)}…${id.slice(-4)}`;
}

function mapStepStatusToRecordState(status: StepRunStatus): StrategyStepExecState {
  switch (status) {
    case "executed":
      return "executed";
    case "submitted":
      return "pending";
    case "ok":
    case "warn":
      return "simulated";
    case "blocked":
      return "blocked";
    case "error":
      return "error";
    default:
      return "pending";
  }
}

function suggestDemoTopUpTarget(requiredUsd: number): number {
  if (requiredUsd <= 5_000) return 5_000;
  if (requiredUsd <= 10_000) return 10_000;
  if (requiredUsd <= 25_000) return 25_000;
  if (requiredUsd <= 50_000) return 50_000;
  return Math.ceil(requiredUsd / 10_000) * 10_000;
}

function roundToCents(amountUsd: number): number {
  if (!Number.isFinite(amountUsd)) return 0;
  return Math.round(Math.max(0, amountUsd) * 100) / 100;
}

function formatExactUsdc(amountUsd: number): string {
  return amountUsd.toLocaleString("en-US", { maximumFractionDigits: 6 });
}

function formatAdaptiveQty(qty: number): string {
  const abs = Math.abs(qty);
  const maxFrac = abs >= 1 ? 6 : 9;
  return qty.toLocaleString("en-US", { maximumFractionDigits: maxFrac });
}

function findMatchingStrategyRun(
  runs: StrategyRunRecord[],
  config: ExecutionFlowConfig,
  tradingMode: "demo" | "real",
  walletAddress: string | null,
): StrategyRunRecord | null {
  const matchingPools = runs.filter((run) =>
    run.baseMint === config.baseMint &&
    (!run.poolAddress || !config.poolAddress || run.poolAddress === config.poolAddress)
  );
  return findLatestStrategyRunForNode(matchingPools, {
    tradingMode,
    walletAddress: walletAddress ?? undefined,
    nodeId: config.sourceGenUiNodeId,
    specId: config.specId,
    stepIds: config.steps.map((s) => s.id),
  });
}

function buildHydratedStepStatesFromRun(
  run: StrategyRunRecord | null,
  steps: ExecutionStepSpec[],
): Record<string, StepRunState> {
  if (!run) return {};
  const validIds = new Set(steps.map((s) => s.id));
  const out: Record<string, StepRunState> = {};
  for (const rec of run.steps) {
    if (!validIds.has(rec.stepId)) continue;
    const status: StepRunStatus =
      rec.state === "executed"
        ? "executed"
        : rec.state === "pending" && rec.txSignature
          ? "submitted"
          : rec.state === "simulated"
            ? "ok"
            : rec.state === "blocked"
              ? "blocked"
              : rec.state === "error"
                ? "error"
                : "idle";
    if (status === "idle") continue;
    out[rec.stepId] = {
      status,
      executedAmountUsd: rec.amountUsd,
      demoReceipt: rec.demoReceipt,
      txSignature: rec.txSignature,
      executedSummaryVi: rec.summaryVi,
      executedSummaryEn: rec.summaryEn,
      ...(rec.outAmountUi !== undefined || rec.slot !== undefined
        ? {
            response: {
              ok: status === "executed" || status === "ok",
              protocol: rec.protocol,
              protocolLabel: PROTOCOL_DISPLAY_LABELS[rec.protocol],
              slot: rec.slot ?? null,
              unitsConsumed: rec.unitsConsumed ?? null,
              priceImpactPct: rec.priceImpactPct ?? null,
              outAmountUi: rec.outAmountUi ?? null,
              outSymbol: rec.outputSymbol,
              routeLabels: [],
              programsInvoked: [],
              logs: [],
              verifiedProgramId: null,
              verifiedProgramName:
                rec.protocol === "solana-audit"
                  ? "SPL Token"
                  : PROTOCOL_DISPLAY_LABELS[rec.protocol],
              summaryVi: rec.summaryVi ?? "",
              summaryEn: rec.summaryEn ?? "",
              warningVi: typeof rec.warningVi === "string" ? rec.warningVi : null,
              warningEn: typeof rec.warningEn === "string" ? rec.warningEn : null,
              deepLinkUrl: "",
              deepLinkLabel: PROTOCOL_DISPLAY_LABELS[rec.protocol],
              solscanUrl: "https://solscan.io",
              latencyMs: 0,
              simulationMode: "rpc-verify",
              simulatedSigner: "",
              rpcEndpointLabel: "restored",
            },
          }
        : {}),
    };
  }
  return out;
}

export function ExecutionPipelineRunner({
  config,
  linkedGenUiNode,
  resolvedPool,
  walletAddress,
  walletProvider,
  onFocusNode,
  onApplyAmountToSwap,
  onOpenPortfolio,
  onPopOutTab,
  embedded = false,
  inspect,
}: ExecutionPipelineRunnerProps) {
  const { locale, t } = useLanguage();
  const isVi = locale === "vi";
  const currentPlanIssue = useCallback(() => {
    const spec = linkedGenUiNode?.genUiApp;
    const state = useWorkbenchStore.getState();
    const walletReadOnly =
      Boolean(spec?.walletExecution) &&
      state.tradingMode === "demo" &&
      demoWalletLedgerReadOnly(
        state.paperWallet,
        resolvedPool ? [resolvedPool, ...state.pools] : state.pools,
        collectDemoTickPrices(state.paperWallet),
      );
    const issue = executionIssue(spec, resolvedPool, undefined, {
      walletReadOnly,
      pools: state.pools,
    });
    return issue ? projectionNotice(issue, isVi) : undefined;
  }, [linkedGenUiNode, resolvedPool, isVi]);
  const tradingMode = useWorkbenchStore((s) => s.tradingMode);
  const paperWallet = useWorkbenchStore((s) => s.paperWallet);
  const allStorePools = useWorkbenchStore((s) => s.pools);
  const liveWalletRebalanceReadOnly = useMemo(() => {
    const spec = linkedGenUiNode?.genUiApp;
    if (!spec?.walletExecution || tradingMode !== "demo") return false;
    return demoWalletLedgerReadOnly(
      paperWallet,
      resolvedPool ? [resolvedPool, ...allStorePools] : allStorePools,
      collectDemoTickPrices(paperWallet),
    );
  }, [linkedGenUiNode?.genUiApp, tradingMode, paperWallet, resolvedPool, allStorePools]);
  const [runnerExpiryTick, setRunnerExpiryTick] = useState(0);
  const runnerExpiryMs = planExpiryAtClientMs(linkedGenUiNode?.genUiApp);
  useEffect(() => {
    if (runnerExpiryMs === null) return;
    const delay = runnerExpiryMs - Date.now() + 25;
    if (delay <= 0) return;
    const clampedDelay = Math.min(delay, 2_147_483_647);
    const timer = window.setTimeout(() => {
      setRunnerExpiryTick((n) => n + 1);
    }, clampedDelay);
    return () => window.clearTimeout(timer);
  }, [runnerExpiryMs, runnerExpiryTick]);
  const livePlanIssue = useMemo(() => {
    void runnerExpiryTick;
    const issue = executionIssue(linkedGenUiNode?.genUiApp, resolvedPool, undefined, {
      walletReadOnly: liveWalletRebalanceReadOnly,
      pools: allStorePools,
    });
    return issue ? projectionNotice(issue, isVi) : undefined;
  }, [linkedGenUiNode, resolvedPool, liveWalletRebalanceReadOnly, allStorePools, isVi, runnerExpiryTick]);
  const setPaperWallet = useWorkbenchStore((s) => s.setPaperWallet);
  const topUpPaperWalletUsdc = useWorkbenchStore((s) => s.topUpPaperWalletUsdc);
  const upsertStrategyRun = useWorkbenchStore((s) => s.upsertStrategyRun);
  const removeStrategyRuns = useWorkbenchStore((s) => s.removeStrategyRuns);

  const allPoolsByAddress = useMemo(
    () => new Map(allStorePools.map((p) => [p.address, p])),
    [allStorePools]
  );

  const bestPoolByMint = useMemo(() => {
    const map = new Map<string, SolanaPool>();
    for (const p of allStorePools) {
      if (!p.baseMint || !p.address) continue;
      const cur = map.get(p.baseMint);
      const pSusp = Boolean(p.suspiciousFlags && p.suspiciousFlags.length > 0);
      const curSusp = Boolean(
        cur?.suspiciousFlags && cur.suspiciousFlags.length > 0
      );
      if (
        !cur ||
        (curSusp && !pSusp) ||
        (curSusp === pSusp && (p.reserveUsd ?? 0) > (cur.reserveUsd ?? 0))
      ) {
        map.set(p.baseMint, p);
      }
    }
    return map;
  }, [allStorePools]);

  const snapshotPrices = useMemo(
    () => snapshotDisplayPrices(linkedGenUiNode?.genUiApp?.strategySource?.market),
    [linkedGenUiNode?.genUiApp?.strategySource?.market],
  );

  const resolveSafePoolAddressForMint = useCallback(
    (
      targetMint: string | undefined,
      explicitPoolAddress?: string
    ): string | undefined => {
      const cleanMint = targetMint?.trim() || "";
      const cleanExplicit = explicitPoolAddress?.trim() || "";
      if (cleanExplicit) {
        const known = allPoolsByAddress.get(cleanExplicit);
        if (known) {
          if (!cleanMint || known.baseMint === cleanMint) {
            return cleanExplicit;
          }
        } else if (
          !cleanMint ||
          ((cleanExplicit !== resolvedPool.address ||
            resolvedPool.baseMint === cleanMint) &&
            (cleanExplicit !== config.poolAddress ||
              config.baseMint === cleanMint))
        ) {
          return cleanExplicit;
        }
      }
      if (cleanMint && resolvedPool.baseMint === cleanMint && resolvedPool.address) {
        return resolvedPool.address;
      }
      if (cleanMint) {
        const matched = bestPoolByMint.get(cleanMint);
        if (matched?.address) return matched.address;
      }
      if (
        config.poolAddress &&
        (!cleanMint || config.baseMint === cleanMint)
      ) {
        const cfgPool = allPoolsByAddress.get(config.poolAddress);
        if (!cfgPool || !cleanMint || cfgPool.baseMint === cleanMint) {
          return config.poolAddress;
        }
      }
      return undefined;
    },
    [
      allPoolsByAddress,
      bestPoolByMint,
      config.baseMint,
      config.poolAddress,
      resolvedPool.address,
      resolvedPool.baseMint,
    ]
  );

  const runWallet = tradingMode === "real" ? (walletAddress ?? null) : null;
  // A spec can keep its ID while the selected market changes.
  const executionScopeKey = [
    tradingMode, runWallet, buildExecutionScopeKey(config), config.poolAddress, config.baseMint,
    resolvedPool.address, resolvedPool.baseMint,
  ].join("::");

  const initialMatchedRun = useMemo(
    () =>
      findMatchingStrategyRun(useWorkbenchStore.getState().strategyRuns, config, tradingMode, runWallet),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [executionScopeKey]
  );

  const [execMode, setExecMode] = useState<StrategyRunMode>(
    () => initialMatchedRun?.executionMode ?? "step-by-step"
  );
  const [stepStates, setStepStates] = useState<Record<string, StepRunState>>(() =>
    buildHydratedStepStatesFromRun(initialMatchedRun, config.steps)
  );
  const [runAllBusy, setRunAllBusy] = useState(false);
  const [halt, setHalt] = useState<{ reason: string; dangerStepId?: string } | null>(null);
  const [acknowledgedAuditId, setAcknowledgedAuditId] = useState<string | null>(null);
  const [activeRunId, setActiveRunId] = useState<string | null>(
    () => initialMatchedRun?.id ?? null
  );
  const [openMenuStepId, setOpenMenuStepId] = useState<string | null>(null);
  const [graphToggleOverride, setGraphToggleOverride] = useState<boolean | null>(
    null
  );
  const [graphExpanded, setGraphExpanded] = useState(false);
  const [hoveredStepId, setHoveredStepId] = useState<string | null>(null);
  const [focusedStepId, setFocusedStepId] = useState<string | null>(null);

  const activeRunRef = useRef<StrategyRunRecord | null>(initialMatchedRun);
  const stepStatesRef = useRef<Record<string, StepRunState>>(stepStates);
  const batchInFlightRef = useRef(false);
  const simulateAllInFlightRef = useRef(false);
  const simulationControllersRef = useRef(new Set<AbortController>());
  const prevScopeKeyRef = useRef<string>(executionScopeKey);
  const focusPulseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stepCardRefs = useRef<Record<string, HTMLLIElement | null>>({});
  const activeRun = useWorkbenchStore((s) => s.strategyRuns.find(r => r.id === activeRunId) ?? null);
  const scopeGeneration = useRef(0);
  const pendingDemoStep = useRef<string | null>(null);
  useEffect(() => {
    const controllers = simulationControllersRef.current;
    return () => {
      scopeGeneration.current += 1;
      for (const controller of controllers) controller.abort();
      controllers.clear();
      pendingDemoStep.current = null;
      batchInFlightRef.current = false;
      simulateAllInFlightRef.current = false;
      setRunAllBusy(false);
    };
  }, [executionScopeKey]);

  useEffect(() => {
    stepStatesRef.current = stepStates;
  }, [stepStates]);

  // Strictly isolate stepStates per `(nodeId + specId)` so switching tabs or replacing
  // a strategy ALWAYS starts cleanly in `idle` — never inheriting `✓ Executed` from an older tab!
  useEffect(() => {
    if (prevScopeKeyRef.current === executionScopeKey) return;
    prevScopeKeyRef.current = executionScopeKey;
    const freshMatch = findMatchingStrategyRun(
      useWorkbenchStore.getState().strategyRuns,
      config, tradingMode, runWallet
    );
    activeRunRef.current = freshMatch;
    setActiveRunId(freshMatch?.id ?? null);
    setAcknowledgedAuditId(null);
    setOpenMenuStepId(null);
    const hydrated = buildHydratedStepStatesFromRun(freshMatch, config.steps);
    stepStatesRef.current = hydrated;
    setStepStates(hydrated);
    setHalt(null);
    setGraphToggleOverride(null);
    setGraphExpanded(false);
    setHoveredStepId(null);
    setFocusedStepId(null);
  }, [config, executionScopeKey, tradingMode, runWallet]);

  useEffect(() => {
    return () => {
      if (focusPulseTimerRef.current) {
        clearTimeout(focusPulseTimerRef.current);
      }
    };
  }, [executionScopeKey]);

  // Keep embedded Stage 2 and popped-out "Tab riêng" synchronized on external Reset or step completions
  useEffect(() => {
    return useWorkbenchStore.subscribe((state, prevState) => {
      if (state.strategyRuns === prevState.strategyRuns) return;
      if (batchInFlightRef.current) return;
      const trackedId = activeRunRef.current?.id ?? null;
      if (
        trackedId &&
        !state.strategyRuns.some(
          (r) => r.id === trackedId && r.status !== "closed"
        )
      ) {
        activeRunRef.current = null;
        stepStatesRef.current = {};
        setActiveRunId(null);
        setStepStates({});
        setHalt(null);
        setAcknowledgedAuditId(null);
        return;
      }
      const storeMatch = findMatchingStrategyRun(state.strategyRuns, config, tradingMode, runWallet);
      if (!storeMatch || (trackedId && trackedId !== storeMatch.id)) return;
      if (!storeMatch.steps.some(s => s.state === "executed" || s.txSignature)) return;
      activeRunRef.current = storeMatch;
      if (!trackedId) setActiveRunId(storeMatch.id);

      const hydrated = buildHydratedStepStatesFromRun(storeMatch, config.steps);
      // Storage can hydrate after a dry run starts. A pending signature is already history.
      if (tradingMode === "real") {
        stepStatesRef.current = { ...stepStatesRef.current, ...hydrated };
        setStepStates(prev => ({ ...prev, ...hydrated }));
        return;
      }
      setStepStates((prev) => {
        let changed = false;
        const merged: Record<string, StepRunState> = { ...prev };
        for (const [stepId, hState] of Object.entries(hydrated)) {
          const cur = prev[stepId];
          if (!cur || (cur.status !== "executed" && hState.status === "executed")) {
            merged[stepId] = cur?.response
              ? { ...hState, response: cur.response }
              : hState;
            changed = true;
          }
        }
        if (changed) {
          stepStatesRef.current = merged;
          return merged;
        }
        return prev;
      });
    });
  }, [config, runWallet, tradingMode]);

  useEffect(() => {
    if (!openMenuStepId) return;
    const onPointerDown = (ev: MouseEvent) => {
      const target = ev.target as HTMLElement | null;
      if (!target?.closest("[data-step-menu-root]")) {
        setOpenMenuStepId(null);
      }
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") setOpenMenuStepId(null);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [openMenuStepId]);

  const allResolvedSteps = useMemo(
    () => resolvePipelineMetrics(
      { steps: config.steps, baseSymbol: config.baseSymbol }, linkedGenUiNode, resolvedPool, bestPoolByMint,
    ),
    [bestPoolByMint, config.baseSymbol, config.steps, linkedGenUiNode, resolvedPool],
  );

  // Contingency branches are part of the plan, never market orders.
  const scenarios = useMemo(() => scenarioStepIds(config), [config]);
  const graphSteps = useMemo(() => allResolvedSteps.filter(({ live }) => live.active), [allResolvedSteps]);
  const liveSteps = useMemo(
    () => graphSteps
      .filter(({ step }) => !scenarios.has(step.id))
      .map(({ step, live }, index) => ({ step: { ...step, stepNumber: index + 1 }, live })),
    [graphSteps, scenarios]
  );
  const isDemoMode = tradingMode === "demo";
  const pinnedPlan = isDemoMode ? activeRun?.demoPlan : undefined;
  const planChanged = Boolean(pinnedPlan && !matchesDemoPlan(liveSteps, pinnedPlan));
  const displayedSizesChanged = useMemo(() => Boolean(pinnedPlan &&
    JSON.stringify(pinDemoPlan(liveSteps, 1, paperWallet)) !== JSON.stringify(pinnedPlan)), [pinnedPlan, liveSteps, paperWallet]);
  const resolvedSteps = useMemo(() => {
    if (!isDemoMode || planChanged) return liveSteps;
    const plan = pinnedPlan ?? pinDemoPlan(liveSteps, 1, paperWallet);
    return liveSteps.map(({ step, live }, index) => ({
      step, live: { ...live, ...plan[index].sizing },
    }));
  }, [liveSteps, isDemoMode, planChanged, pinnedPlan, paperWallet]);
  const unpinnedSizingSignature = useMemo(
    () =>
      pinnedPlan
        ? ""
        : JSON.stringify(
            resolvedSteps.map(({ step, live }) => [
              step.id,
              step.protocol,
              step.actionKind,
              step.inputMint,
              step.outputMint,
              step.poolAddress ?? "",
              step.slippageBps ?? 50,
              live.amountUsd,
              live.tokenAmountUi ?? null,
              live.collateralAmountUsd ?? null,
            ])
          ),
    [pinnedPlan, resolvedSteps]
  );
  const prevUnpinnedSizingRef = useRef(unpinnedSizingSignature);
  useEffect(() => {
    if (!unpinnedSizingSignature) {
      prevUnpinnedSizingRef.current = "";
      return;
    }
    if (prevUnpinnedSizingRef.current && prevUnpinnedSizingRef.current !== unpinnedSizingSignature) {
      setAcknowledgedAuditId(null);
      setHalt(null);
      setStepStates((prev) => {
        let changed = false;
        const next: Record<string, StepRunState> = {};
        for (const [id, st] of Object.entries(prev)) {
          if (st.status === "executed" || st.status === "submitted") {
            next[id] = st;
          } else {
            changed = true;
          }
        }
        if (changed) {
          stepStatesRef.current = next;
          return next;
        }
        return prev;
      });
    }
    prevUnpinnedSizingRef.current = unpinnedSizingSignature;
  }, [unpinnedSizingSignature]);
  const hiddenZeroStepsCount = allResolvedSteps.length - graphSteps.length;

  // A display-only price. Never inject it into the plan, funding checks, ledger or transactions.
  const jitoQuery = useQuery({
    ...poolSearchOptions(JITOSOL_SOLANA_MINT),
    enabled: resolvedSteps.some(({ step }) => step.protocol === "jito" && step.actionKind === "stake"),
    staleTime: 60_000,
    refetchInterval: 60_000,
  });
  const jitoReference = jitoQuery.isError || jitoQuery.isStale
    ? null : selectDisplayPool(jitoQuery.data, JITOSOL_SOLANA_MINT);

  const anySyncedFromGenUi = resolvedSteps.some(
    (entry) => entry.live.syncedFromGenUi
  );

  const liveExecutionEdges = useMemo(
    () => resolveLiveExecutionEdges(config.edges, linkedGenUiNode, resolvedPool),
    [config.edges, linkedGenUiNode, resolvedPool]
  );

  // Only executable cards participate in ordering and dependency checks.
  const flowGraph = useMemo(
    () => buildExecutionFlowGraph(resolvedSteps, liveExecutionEdges, locale),
    [resolvedSteps, liveExecutionEdges, locale]
  );
  const displayGraph = useMemo(() => {
    const cards = new Map(resolvedSteps.map(entry => [entry.step.id, entry]));
    const graph = scenarios.size
      ? buildExecutionFlowGraph(graphSteps.map(entry => cards.get(entry.step.id) ?? entry), liveExecutionEdges, locale)
      : flowGraph;
    // Graph layout can prune tiny positions. Number by card ID and leave scenarios unnumbered.
    return {
      ...graph,
      nodes: graph.nodes.map(node => ({ ...node, stepIndex: cards.get(node.id)?.step.stepNumber })),
    };
  }, [flowGraph, graphSteps, liveExecutionEdges, locale, resolvedSteps, scenarios]);

  const narrowScreen = useSyncExternalStore(subscribeToPhoneWidth, isPhoneWidth, () => false);
  const canShowFlowGraph = displayGraph.nodes.length >= 2;
  const showFlowGraph =
    canShowFlowGraph && (graphToggleOverride ?? (!narrowScreen && displayGraph.topology !== "linear"));

  const handleSelectGraphStep = useCallback((stepId: string) => {
    setFocusedStepId(stepId);
    if (focusPulseTimerRef.current) {
      clearTimeout(focusPulseTimerRef.current);
    }
    focusPulseTimerRef.current = setTimeout(() => {
      setFocusedStepId((cur) => (cur === stepId ? null : cur));
      focusPulseTimerRef.current = null;
    }, 2500);
    stepCardRefs.current[stepId]?.scrollIntoView({
      behavior: "smooth",
      block: "nearest",
    });
  }, []);

  const pipelineLocked = !isDemoMode;
  const hasPending = Object.values(stepStates).some((state) => state.status === "submitted");
  const hasStepInFlight = Object.values(stepStates).some(state => state.simulating || state.executing);
  const lockMessage = t(
    "Ví thật chỉ mô phỏng chuỗi lệnh. Mở Swap để xem và ký từng lệnh Jupiter.",
    "Live strategies are simulation only. Review and sign individual Jupiter swaps in Swap."
  );

  const resolveSpotPriceUsd = useCallback(
    (mint: string, symbol: string) =>
      stepPriceUsd(mint, symbol, resolvedPool, bestPoolByMint) || snapshotPrices.get(mint)?.price || 0,
    [bestPoolByMint, resolvedPool, snapshotPrices]
  );

  const resolveStepDependencyLock = useCallback(
    (
      stepIdx: number,
      statesMap: Record<string, StepRunState>,
      options?: {
        auditPassedInBatch?: boolean;
        walletOverride?: PaperWalletState;
        activeRunOverride?: StrategyRunRecord | null;
      }
    ): string | null => {
      const entry = resolvedSteps[stepIdx];
      if (!entry) return null;
      const { step } = entry;
      const curStatus = statesMap[step.id]?.status;
      if (curStatus === "executed") return null;

      const isAuditStep =
        step.protocol === "solana-audit" || step.actionKind === "audit";
      const isKaminoBorrowStep = isKaminoBorrowAction(step);
      const isKaminoRepayStep = step.actionKind === "kamino-repay";
      const isLpStep = step.actionKind === "lp-deposit";
      const isLpWithdrawStep = step.actionKind === "lp-withdraw";

      const depBlockedLabel = (depIdx: number) => {
        const depStatus = statesMap[resolvedSteps[depIdx].step.id]?.status;
        if (depStatus === "submitted") {
          return t(
            `Chờ Bước ${depIdx + 1} xác nhận`,
            `Await Step ${depIdx + 1} confirmation`
          );
        }
        return t(
          `Hoàn tất Bước ${depIdx + 1} trước`,
          `Complete Step ${depIdx + 1} first`
        );
      };

      // 1. MANDATORY Upstream Safety Audit Gate
      if (!isAuditStep) {
        const upstreamAuditIdx = resolvedSteps.findIndex(
          (e, idx) =>
            idx < stepIdx &&
            (e.step.protocol === "solana-audit" || e.step.actionKind === "audit")
        );
        if (upstreamAuditIdx >= 0) {
          const auditEntry = resolvedSteps[upstreamAuditIdx];
          const auditStepId = auditEntry.step.id;
          const auditState = statesMap[auditStepId];
          const auditStatus = auditState?.status;
          const auditRun = options?.activeRunOverride ?? activeRun;
          const auditRecord = auditRun?.steps.find(
            (s) => s.stepId === auditStepId
          );
          const allowDangerOverride = acknowledgedAuditId === auditStepId &&
            auditState?.response?.auditVerdict?.level === "danger";
          const auditExecuted =
            auditStatus === "executed" ||
            auditRecord?.state === "executed";
          const auditChecked =
            auditExecuted || (auditStatus === "blocked" && allowDangerOverride);
          const auditMatchesOrder =
            !auditChecked ||
            isAuditExecutionCurrent({
              auditEntry,
              auditRecord,
              auditState,
              run: auditRun,
              liveSteps,
            });
          const auditDone =
            Boolean(options?.auditPassedInBatch) ||
            (auditChecked && auditMatchesOrder);
          if (auditChecked && !auditMatchesOrder) {
            return t(
              `Thông số lệnh đã đổi sau Bước ${upstreamAuditIdx + 1} (Kiểm tra) — đặt lại tiến độ để kiểm tra lại`,
              `Order changed after Step ${upstreamAuditIdx + 1} (Audit) — reset progress to re-verify`
            );
          }
          if (auditStatus === "blocked" && !allowDangerOverride) {
            return t(
              `Bước ${upstreamAuditIdx + 1} đã chặn an toàn — hãy mở khóa trước`,
              `Step ${upstreamAuditIdx + 1} safety blocked — unlock first`
            );
          }
          if (!auditDone) {
            return upstreamAuditIdx === 0
              ? t(
                  "Hoàn tất Bước 1 (Kiểm tra an toàn) trước",
                  "Complete Step 1 (Safety Audit) first"
                )
              : t(
                  `Hoàn tất Bước ${upstreamAuditIdx + 1} (Kiểm tra an toàn) trước`,
                  `Complete Step ${upstreamAuditIdx + 1} (Safety Audit) first`
                );
          }
        }
      }

      // 2. Multi-parent DAG check via evaluateStepLockStatus (cycle-free, loop-back excluded)
      const executedStepIdsSet = new Set<string>();
      for (const [id, st] of Object.entries(statesMap)) {
        if (st?.status === "executed") executedStepIdsSet.add(id);
      }
      const stepIndexById = new Map<string, number>();
      resolvedSteps.forEach((e, idx) => stepIndexById.set(e.step.id, idx));

      const isIndependentWalletBranchParent = (
        parentEntry: (typeof resolvedSteps)[number]
      ) =>
        step.fundingSource === "wallet" &&
        parentEntry.step.feedsLpStepId !== step.id &&
        !step.fundedByPriorSell &&
        !(
          parentEntry.step.outputMint &&
          (step.inputMint === parentEntry.step.outputMint ||
            step.outputMint === parentEntry.step.outputMint)
        ) &&
        cleanLpBaseSymbol(parentEntry.step.outputSymbol, "").toUpperCase() !==
          cleanLpBaseSymbol(step.inputSymbol, "").toUpperCase();

      const formatMultiDepBlockedLabel = (depIndices: number[]) => {
        const uniqueSorted = Array.from(new Set(depIndices)).sort((a, b) => a - b);
        if (uniqueSorted.length === 1) {
          return depBlockedLabel(uniqueSorted[0]);
        }
        const anySubmitted = uniqueSorted.some(
          (idx) => statesMap[resolvedSteps[idx].step.id]?.status === "submitted"
        );
        const viParts = uniqueSorted.map((idx) => `Bước ${idx + 1}`);
        const enParts = uniqueSorted.map((idx) => `Step ${idx + 1}`);
        const viJoined =
          viParts.length === 2
            ? `${viParts[0]} & ${viParts[1]}`
            : `${viParts.slice(0, -1).join(", ")} & ${viParts[viParts.length - 1]}`;
        const enJoined =
          enParts.length === 2
            ? `${enParts[0]} & ${enParts[1]}`
            : `${enParts.slice(0, -1).join(", ")} & ${enParts[enParts.length - 1]}`;
        if (anySubmitted) {
          return t(
            `Chờ ${viJoined} xác nhận`,
            `Await ${enJoined} confirmation`
          );
        }
        return t(
          `Hoàn tất ${viJoined} trước`,
          `Complete ${enJoined} first`
        );
      };

      const dagParentsForStep = flowGraph.dagParentsByStepId[step.id] ?? [];
      const isIndependentWalletRootBranch =
        step.fundingSource === "wallet" && dagParentsForStep.length === 0;
      const loopBackSourcesForStep = new Set(
        flowGraph.edges
          .filter((e) => e.kind === "loop-back" && e.to === step.id)
          .map((e) => e.from)
      );
      const isAncestorInFlowGraph = (
        ancestorId: string,
        descendantId: string
      ): boolean => {
        const visited = new Set<string>();
        const stack = [...(flowGraph.dagParentsByStepId[descendantId] ?? [])];
        while (stack.length > 0) {
          const cur = stack.pop()!;
          if (cur === ancestorId) return true;
          if (visited.has(cur)) continue;
          visited.add(cur);
          for (const p of flowGraph.dagParentsByStepId[cur] ?? []) {
            stack.push(p);
          }
        }
        return false;
      };
      const wouldDeadlockWithStep = (candidateStepId: string): boolean =>
        loopBackSourcesForStep.has(candidateStepId) ||
        isAncestorInFlowGraph(step.id, candidateStepId);

      const dagLock = evaluateStepLockStatus(
        flowGraph,
        step.id,
        executedStepIdsSet
      );
      const activeBlockingIndices: number[] = [];
      for (const pid of dagLock.blockingParentIds) {
        const pIdx = stepIndexById.get(pid);
        if (pIdx === undefined) continue;
        const pEntry = resolvedSteps[pIdx];
        if (!pEntry) continue;
        if (isIndependentWalletBranchParent(pEntry)) continue;
        activeBlockingIndices.push(pIdx);
      }
      if (activeBlockingIndices.length > 0) {
        return formatMultiDepBlockedLabel(activeBlockingIndices);
      }

      // 3. Any active step with feedsLpStepId === step.id not yet executed
      const pendingPrepIdx = resolvedSteps.findIndex(
        (e) =>
          e.step.feedsLpStepId === step.id &&
          !wouldDeadlockWithStep(e.step.id) &&
          statesMap[e.step.id]?.status !== "executed"
      );
      if (pendingPrepIdx >= 0) {
        return depBlockedLabel(pendingPrepIdx);
      }

      // 4. fundedByPriorSell and no prior sell is executed
      if (step.fundedByPriorSell) {
        const priorSells = resolvedSteps
          .map((e, idx) => ({ e, idx }))
          .filter(
            ({ e, idx }) =>
              idx < stepIdx &&
              e.step.actionKind === "sell" &&
              !wouldDeadlockWithStep(e.step.id)
          );
        if (
          priorSells.length > 0 &&
          !priorSells.some(({ e }) => statesMap[e.step.id]?.status === "executed")
        ) {
          return depBlockedLabel(priorSells[0].idx);
        }
      }

      // 5. Borrow-funded step (including borrowed-funded LP / prep-swap) while Kamino borrow is not executed
      const declaredParentIds = new Set<string>([
        ...(step.dependsOnStepIds ?? []),
        ...(step.dependsOnStepId ? [step.dependsOnStepId] : []),
      ]);
      const isBorrowFundedStep =
        !isIndependentWalletRootBranch &&
        (step.fundingSource === "borrowed" ||
          (step.fundingSource === "lp-prep" &&
            resolvedSteps.some(
              (e) =>
                declaredParentIds.has(e.step.id) && isKaminoBorrowAction(e.step)
            )));
      if (isBorrowFundedStep) {
        const borrowIdx = resolvedSteps.findIndex(
          (e) =>
            e.step.id !== step.id &&
            !wouldDeadlockWithStep(e.step.id) &&
            (isKaminoBorrowAction(e.step) ||
              isExternalManualExecutionStep(e.step))
        );
        if (
          borrowIdx >= 0 &&
          statesMap[resolvedSteps[borrowIdx].step.id]?.status !== "executed"
        ) {
          return depBlockedLabel(borrowIdx);
        }
      }

      // 6. Implicit producer dependency for Kamino Borrow (e.g. Jito Stake -> Kamino Borrow, or Buy Collateral -> Kamino Borrow)
      if (
        !isIndependentWalletRootBranch &&
        isKaminoBorrowStep &&
        step.inputMint !== USDC_MINT &&
        !isStableSymbol(step.inputSymbol)
      ) {
        const collatSymUpper = cleanLpBaseSymbol(
          entry.live.collateralSymbol ?? step.collateralSymbol ?? step.inputSymbol,
          ""
        ).toUpperCase();
        const collatMint =
          step.inputMint && step.inputMint !== USDC_MINT
            ? step.inputMint
            : collatSymUpper === "JITOSOL"
              ? JITOSOL_SOLANA_MINT
              : collatSymUpper === "SOL" || collatSymUpper === "WSOL"
                ? SOL_MINT
                : "";
        const producerIdx = resolvedSteps.findIndex((e, idx) => {
          if (idx >= stepIdx) return false;
          if (wouldDeadlockWithStep(e.step.id)) return false;
          if (statesMap[e.step.id]?.status === "executed") return false;
          const produces =
            e.step.actionKind === "stake" ||
            e.step.actionKind === "buy" ||
            (e.step.protocol === "jito" && e.step.actionKind !== "unstake") ||
            (e.step.protocol === "jupiter" && e.step.actionKind !== "sell");
          if (!produces) return false;
          const outSymUpper = cleanLpBaseSymbol(e.step.outputSymbol, "").toUpperCase();
          return Boolean(
            (collatMint && e.step.outputMint === collatMint) ||
              (collatSymUpper && outSymUpper === collatSymUpper)
          );
        });
        if (producerIdx >= 0) {
          return depBlockedLabel(producerIdx);
        }
      }

      // 7. Implicit producer dependency for CLMM LP (e.g. prior Jupiter buy/swap or Jito stake producing the LP's base asset)
      if (!isIndependentWalletRootBranch && isLpStep) {
        const lpBaseSymUpper = cleanLpBaseSymbol(
          step.inputSymbol.trim().toUpperCase() === "USDC" &&
            step.outputSymbol.trim().toUpperCase() !== "USDC"
            ? step.outputSymbol
            : step.inputSymbol,
          ""
        ).toUpperCase();
        const lpBaseMint =
          step.outputMint && step.outputMint !== USDC_MINT
            ? step.outputMint
            : step.inputMint && step.inputMint !== USDC_MINT
              ? step.inputMint
              : config.baseMint;
        const lpProducerIdx = resolvedSteps.findIndex((e, idx) => {
          if (idx >= stepIdx) return false;
          if (wouldDeadlockWithStep(e.step.id)) return false;
          if (statesMap[e.step.id]?.status === "executed") return false;
          if (e.step.feedsLpStepId && e.step.feedsLpStepId !== step.id) return false;
          const isPrepProducer =
            (e.step.protocol === "jupiter" && e.step.actionKind !== "sell") ||
            (e.step.protocol === "jito" &&
              e.step.actionKind !== "unstake" &&
              step.fundingSource === "prior-step");
          if (!isPrepProducer) return false;
          const outSymUpper = cleanLpBaseSymbol(e.step.outputSymbol, "").toUpperCase();
          const mintMatch = Boolean(lpBaseMint && e.step.outputMint === lpBaseMint);
          const symMatch = Boolean(lpBaseSymUpper && outSymUpper === lpBaseSymUpper);
          if (!mintMatch && !symMatch) return false;
          // If both steps are explicitly marked as independent wallet branches and neither links to the other, skip
          if (
            step.fundingSource === "wallet" &&
            e.step.fundingSource === "wallet" &&
            !e.step.feedsLpStepId &&
            !declaredParentIds.has(e.step.id)
          ) {
            return false;
          }
          return true;
        });
        if (lpProducerIdx >= 0) {
          return depBlockedLabel(lpProducerIdx);
        }
      }

      // 8. Kamino Repay waits for prior Kamino Borrow; LP Withdraw waits for prior LP Deposit
      if (isKaminoRepayStep) {
        const priorBorrowIdx = resolvedSteps.findIndex(
          (e, idx) =>
            idx < stepIdx &&
            isKaminoBorrowAction(e.step) &&
            statesMap[e.step.id]?.status !== "executed"
        );
        if (priorBorrowIdx >= 0) return depBlockedLabel(priorBorrowIdx);
      }
      if (isLpWithdrawStep) {
        const priorLpIdx = resolvedSteps.findIndex(
          (e, idx) =>
            idx < stepIdx &&
            e.step.actionKind === "lp-deposit" &&
            e.step.protocol === step.protocol &&
            statesMap[e.step.id]?.status !== "executed"
        );
        if (priorLpIdx >= 0) return depBlockedLabel(priorLpIdx);
      }

      // 9. Demo mode sell / unstake without held token
      if (
        isDemoMode &&
        (step.actionKind === "sell" || step.actionKind === "unstake")
      ) {
        const walletSnap = options?.walletOverride ?? paperWallet;
        const heldPos = walletSnap.positions[step.inputMint];
        if (!heldPos || heldPos.amount <= 0 || isSyntheticDemoDefiMint(step.inputMint)) {
          const priorAcqIdx = resolvedSteps.findIndex(
            (e, idx) =>
              idx < stepIdx &&
              (e.step.actionKind === "buy" || e.step.actionKind === "stake") &&
              (e.step.outputMint === step.inputMint ||
                cleanLpBaseSymbol(e.step.outputSymbol, "").toUpperCase() ===
                  cleanLpBaseSymbol(step.inputSymbol, "").toUpperCase()) &&
              statesMap[e.step.id]?.status !== "executed"
          );
          if (priorAcqIdx >= 0) {
            return depBlockedLabel(priorAcqIdx);
          }
          return t(
            `Chưa có ${step.inputSymbol} trong Ví Demo`,
            `No ${step.inputSymbol} held in Demo wallet`
          );
        }
      }

      return null;
    },
    [
      acknowledgedAuditId,
      activeRun,
      config.baseMint,
      flowGraph,
      isDemoMode,
      liveSteps,
      paperWallet,
      resolvedSteps,
      t,
    ]
  );

  const stepPreviews = useMemo(() => resolvedSteps.map(({ step, live }, stepIdx) => {
    const state = stepStates[step.id];
    const res = state?.response;
    const isAuditStep = step.protocol === "solana-audit" || step.actionKind === "audit";
    const isExternalManualStep = isExternalManualExecutionStep(step);
    const isReserveStep = !isExternalManualStep && (step.protocol === "reserve" || step.actionKind === "hold");
    const stepLockReason = pipelineLocked ? lockMessage : livePlanIssue
      ? livePlanIssue
      : planChanged
        ? t("Kế hoạch đã đổi. Hãy đặt lại tiến độ.", "Plan changed. Reset progress.")
        : resolveStepDependencyLock(stepIdx, stepStates);
    const canPreview = isDemoMode && !isAuditStep && !isReserveStep &&
      !isExternalManualStep && state?.status !== "executed" && !stepLockReason;
    const tokenQty = demoTokenQuantity(step, live, activeRun, paperWallet);
    const preview = canPreview && res?.ok && res.simulationMode === "public-dry-run"
      ? settleDemoStep({
          step, wallet: paperWallet, sim: res, amountUsd: live.amountUsd,
          tokenQty: tokenQty && tokenQty > 0 ? tokenQty : undefined,
          runId: activeRun?.id ?? "preview", run: activeRun, timestamp: paperWallet.createdAt,
          spotPool: resolveSafePoolAddressForMint(step.outputMint, step.poolAddress) ?? "",
          walletExecution: Boolean(linkedGenUiNode?.genUiApp?.walletExecution),
          walletLedgerReadOnly: liveWalletRebalanceReadOnly,
        })
      : null;
    return { isAuditStep, isExternalManualStep, isReserveStep, stepLockReason, canPreview, tokenQty, preview };
  }), [
    activeRun, isDemoMode, linkedGenUiNode?.genUiApp?.walletExecution, livePlanIssue,
    liveWalletRebalanceReadOnly, lockMessage, paperWallet, pipelineLocked, planChanged, resolvedSteps,
    resolveSafePoolAddressForMint, resolveStepDependencyLock, stepStates, t,
  ]);

  const graphStepStatusById = useMemo<Record<string, GraphNodeRunStatus>>(() => {
    const map: Record<string, GraphNodeRunStatus> = {};
    resolvedSteps.forEach(({ step }, stepIdx) => {
      const st = stepStates[step.id];
      const isBusy =
        st?.status === "running" ||
        Boolean(st?.executing || st?.simulating);
      if (isBusy) {
        map[step.id] = "running";
      } else if (st?.status === "executed") {
        map[step.id] = "executed";
      } else if (st?.status === "submitted") {
        map[step.id] = "pending";
      } else if (st?.status === "blocked") {
        map[step.id] = "blocked";
      } else if (st?.status === "error") {
        map[step.id] = "error";
      } else {
        map[step.id] = stepPreviews[stepIdx].stepLockReason ? "idle" : "ready";
      }
    });
    return map;
  }, [resolvedSteps, stepStates, stepPreviews]);

  const demoFundingCheck = useMemo(() => {
    return computePipelineDemoFundingCheck(
      resolvedSteps.map(({ step, live }) => ({
        step,
        live,
        alreadyExecuted: stepStates[step.id]?.status === "executed",
      })),
      paperWallet,
      resolvedPool.priceUsd
    );
  }, [resolvedSteps, stepStates, paperWallet, resolvedPool.priceUsd]);

  const demoShortfallUsd = isDemoMode ? demoFundingCheck.shortfallUsd : 0;
  const hasDemoShortfall = isDemoMode && demoFundingCheck.hasShortfall;
  const suggestedTopUpTarget = useMemo(
    () => suggestDemoTopUpTarget(demoFundingCheck.requiredUsdc),
    [demoFundingCheck.requiredUsdc]
  );
  const solDeficit = demoFundingCheck.tokenShortfalls.reduce((qty, s) =>
    s.mint === SOL_MINT ? qty + Math.max(0, s.requiredQty - s.heldQty) : qty, 0);
  const fundingPool = bestPoolByMint.get(SOL_MINT) ??
    (resolvedPool.baseMint === SOL_MINT ? resolvedPool : null);
  const scalableAvailableDemoUsd = demoFundingCheck.tokenShortfalls.length ? 0 : paperWallet.usdcBalance;

  const completedStepsCount = useMemo(
    () =>
      resolvedSteps.filter(
        ({ step }) => stepStates[step.id]?.status === "executed"
      ).length,
    [resolvedSteps, stepStates]
  );
  const allStepsExecuted =
    resolvedSteps.length > 0 && completedStepsCount === resolvedSteps.length;

  const persistStepUpdateToRun = useCallback(
    async (
      stepId: string,
      patch: {
        status: StepRunStatus;
        amountUsd?: number;
        response?: ProtocolSimulateResponse;
        settlement?: DemoSettlement;
        summaryVi?: string;
        summaryEn?: string;
      },
      modeForRun: StrategyRunMode,
      scaleFactor = 1,
      runIdOverride?: string
    ) => {
      const nowIso = new Date().toISOString();
      if (!isDemoMode || useWorkbenchStore.getState().tradingMode !== "demo") return false;
      const targetId =
        runIdOverride ??
        activeRunRef.current?.id ??
        activeRunId ??
        createStrategyRunId("wf");
      const storeRuns = useWorkbenchStore.getState().strategyRuns;
      const storeRecord =
        storeRuns.find((r) => r.id === targetId && r.status !== "closed") ?? null;

      let current: StrategyRunRecord | null =
        storeRecord ??
        (activeRunRef.current && activeRunRef.current.id === targetId
          ? activeRunRef.current
          : null);

      const demoPlan = current?.demoPlan ?? pinDemoPlan(resolvedSteps, scaleFactor, useWorkbenchStore.getState().paperWallet);
      const resolvedMap: Record<
        string,
        {
          amountUsd: number;
          rangePct?: number;
          lowerRangePct?: number;
          upperRangePct?: number;
        }
      > = {};
      for (const [idx, entry] of resolvedSteps.entries()) {
        const live = demoPlan[idx]?.sizing ?? entry.live;
        resolvedMap[entry.step.id] = {
          amountUsd: live.amountUsd,
          rangePct: live.rangePct,
          lowerRangePct: live.lowerRangePct,
          upperRangePct: live.upperRangePct,
        };
      }

      if (!current) {
        current = buildInitialStrategyRun({
          id: targetId,
          config: {
            ...config,
            steps: resolvedSteps.map((r) => ({
              ...r.step,
              titleVi: r.live.titleVi ?? r.step.titleVi,
              titleEn: r.live.titleEn ?? r.step.titleEn,
              subtitleVi: r.live.subtitleVi ?? r.step.subtitleVi,
              subtitleEn: r.live.subtitleEn ?? r.step.subtitleEn,
            })),
          },
          resolvedAmounts: resolvedMap,
          executionMode: modeForRun,
          tradingMode: "demo",
          entryPriceUsd: resolvedPool.priceUsd || 0,
          nowIso,
        });
      }

      const syncSteps = resolvedSteps.map((entry, idx) => ({
        stepId: entry.step.id,
        stepNumber: idx + 1,
        protocol: entry.step.protocol,
        titleVi: entry.live.titleVi ?? entry.step.titleVi,
        titleEn: entry.live.titleEn ?? entry.step.titleEn,
        amountUsd: resolvedMap[entry.step.id]?.amountUsd ?? entry.live.amountUsd,
        inputSymbol: entry.step.inputSymbol,
        outputSymbol: entry.step.outputSymbol,
        ...(entry.step.feedsLpStepId ? { feedsLpStepId: entry.step.feedsLpStepId } : {}),
        rangePct: entry.live.rangePct ?? entry.step.rangePct,
      }));

      const updatedRun = applyStepUpdateToStrategyRun(
        current,
        stepId,
        {
          state: mapStepStatusToRecordState(patch.status),
          demoReceipt: patch.settlement?.receipt,
          warningVi: patch.response?.warningVi ?? undefined,
          warningEn: patch.response?.warningEn ?? undefined,
          ...(typeof patch.amountUsd === "number"
            ? { amountUsd: patch.amountUsd }
            : {}),
          ...(patch.response
            ? {
                slot: patch.response.slot,
                unitsConsumed: patch.response.unitsConsumed,
                outAmountUi: patch.response.outAmountUi,
                priceImpactPct: patch.response.priceImpactPct,
              }
            : {}),
          ...(patch.summaryVi ? { summaryVi: patch.summaryVi } : {}),
          ...(patch.summaryEn ? { summaryEn: patch.summaryEn } : {}),
        },
        {
          executionMode: modeForRun,
          syncSteps,
          titleVi: config.titleVi,
          titleEn: config.titleEn,
          nowIso,
        }
      );

      if (pendingDemoStep.current || (!storeRecord && activeRunRef.current?.id === targetId)) return false;
      const generation = scopeGeneration.current;
      const stepIdxForAudit = resolvedSteps.findIndex((e) => e.step.id === stepId);
      const auditCheckValid = () => {
        if (stepIdxForAudit < 0) return true;
        const stepObj = resolvedSteps[stepIdxForAudit].step;
        if (stepObj.protocol === "solana-audit" || stepObj.actionKind === "audit") return true;
        const upstreamAuditIdx = resolvedSteps.findIndex(
          (e, idx) =>
            idx < stepIdxForAudit &&
            (e.step.protocol === "solana-audit" || e.step.actionKind === "audit")
        );
        if (upstreamAuditIdx < 0) return true;
        const auditEntry = resolvedSteps[upstreamAuditIdx];
        const auditRecord = updatedRun.steps.find((s) => s.stepId === auditEntry.step.id);
        const auditState = stepStatesRef.current[auditEntry.step.id];
        const allowDangerOverride =
          auditRecord?.state === "blocked" &&
          acknowledgedAuditId === auditEntry.step.id &&
          auditState?.response?.auditVerdict?.level === "danger";
        if (auditRecord?.state !== "executed" && !allowDangerOverride) return false;
        return isAuditExecutionCurrent({
          auditEntry,
          auditRecord,
          auditState,
          run: updatedRun,
          liveSteps,
        });
      };
      const valid = () => generation === scopeGeneration.current && !currentPlanIssue() && auditCheckValid();
      pendingDemoStep.current = stepId;
      try {
        if (patch.settlement || patch.status === "executed") {
          updatedRun.demoPlan ??= demoPlan;
        }
        if (patch.settlement) {
          const { before, wallet } = patch.settlement;
          if (!await useWorkbenchStore.getState().commitDemoStep(before, wallet, updatedRun, stepId, valid)) return false;
        } else if (!await upsertStrategyRun(updatedRun, valid)) return false;
        if (generation !== scopeGeneration.current) return false;
      } finally {
        if (generation === scopeGeneration.current) pendingDemoStep.current = null;
      }
      activeRunRef.current = updatedRun;
      setActiveRunId(updatedRun.id);
      return true;
    },
    [
      acknowledgedAuditId,
      activeRunId,
      config,
      isDemoMode,
      liveSteps,
      resolvedPool.priceUsd,
      resolvedSteps,
      currentPlanIssue,
      upsertStrategyRun,
    ]
  );

  const simulateSingleStep = useCallback(
    async (
      step: ExecutionStepSpec,
      live: {
        amountUsd: number;
        rangePct?: number;
        lowerRangePct?: number;
        upperRangePct?: number;
        tokenAmountUi?: number;
        tokenAmountUnit?: string;
        collateralAmountUsd?: number;
        collateralSymbol?: string;
      },
      options?: {
        overrideAmountUsd?: number;
        overrideTokenAmountUi?: number;
        overrideCollateralAmountUsd?: number;
        preserveExecutedStatus?: boolean;
      }
    ): Promise<{
      status: StepRunStatus;
      response?: ExtendedProtocolSimulateResponse;
      error?: string;
    }> => {
      const preserveExecuted = options?.preserveExecutedStatus ?? false;
      if (step.protocol === "solana-audit") {
        setAcknowledgedAuditId(null);
        setHalt(previous => previous?.dangerStepId === step.id ? null : previous);
      }
      const existing = stepStatesRef.current[step.id];
      if (existing && !canDryRun(existing)) {
        return { status: existing.status, response: existing.response };
      }
      const issue = currentPlanIssue();
      if (issue) {
        setStepStates(prev => ({ ...prev, [step.id]: { status: "blocked", error: issue } }));
        return { status: "blocked", error: issue };
      }
      const generation = scopeGeneration.current;
      const amount = options?.overrideAmountUsd ?? live.amountUsd;
      const rawAmountUsd = amount;
      const effectiveTokenQty = options?.overrideTokenAmountUi ??
        (isDemoMode
          ? demoTokenQuantity(step, live, activeRunRef.current, useWorkbenchStore.getState().paperWallet)
          : live.tokenAmountUi ?? step.tokenAmountUi);
      const hasPositiveTokenQty =
        typeof effectiveTokenQty === "number" &&
        Number.isFinite(effectiveTokenQty) &&
        effectiveTokenQty > 0;
      const isAuditStep = step.protocol === "solana-audit" || step.actionKind === "audit";
      const meetsUsdcMin = step.inputMint === USDC_MINT && hasPositiveTokenQty && effectiveTokenQty >= 1;
      if (isDemoMode && (!Number.isFinite(rawAmountUsd) || (!isAuditStep && rawAmountUsd < 1 && !meetsUsdcMin &&
          step.actionKind !== "kamino-repay" && (rawAmountUsd !== 0 || hasPositiveTokenQty)))) {
        const error = t("Mức mô phỏng tối thiểu là $1.", "Simulation requires at least $1.");
        setStepStates(prev => ({ ...prev, [step.id]: { status: "error", error } }));
        return { status: "error", error };
      }
      if (!isAuditStep && rawAmountUsd === 0 && !hasPositiveTokenQty) {
        setStepStates((prev) => {
          const prevStep = prev[step.id];
          const keepExecuted = preserveExecuted && prevStep?.status === "executed";
          return {
            ...prev,
            [step.id]: {
              ...(prevStep ?? { status: "ok" }),
              status: keepExecuted ? "executed" : "ok",
              simulating: false,
              error: undefined,
              ...(keepExecuted
                ? {}
                : {
                    executedSummaryVi: "Bỏ qua kiểm tra vì phân bổ $0 theo thanh trượt",
                    executedSummaryEn: "Skipped dry-run because slider allocation is $0",
                  }),
            },
          };
        });
        return { status: "ok" };
      }
      const effectiveAmountUsd = isAuditStep || (isDemoMode && step.actionKind === "kamino-repay")
        ? rawAmountUsd
        : Math.max(1, rawAmountUsd);

      if (isExternalManualExecutionStep(step)) {
        const externalLabel =
          step.deepLinkLabel && step.deepLinkLabel !== "USDC"
            ? step.deepLinkLabel
            : /\bdrift\b/i.test(
                  `${step.titleVi} ${step.titleEn} ${step.subtitleVi} ${step.subtitleEn} ${step.deepLinkUrl}`
                )
              ? "Drift"
              : "Marginfi";
        const warnVi = `Mở trực tiếp trên ${externalLabel} để thực thi. DaNeon chỉ mô phỏng quy trình này.`;
        const warnEn = `Open ${externalLabel} directly to execute. DaNeon only simulates this workflow.`;
        const externalResp: ProtocolSimulateResponse = {
          ok: true,
          protocol: "reserve",
          protocolLabel: externalLabel,
          slot: null,
          unitsConsumed: 0,
          priceImpactPct: 0,
          inAmountUi: effectiveAmountUsd,
          outAmountUi: effectiveAmountUsd,
          outSymbol: step.outputSymbol || "USDC",
          routeLabels: [externalLabel],
          programsInvoked: [],
          verificationScope: "account-verify-only",
          logs: [],
          verifiedProgramId: null,
          verifiedProgramName: externalLabel,
          summaryVi: warnVi,
          summaryEn: warnEn,
          warningVi: warnVi,
          warningEn: warnEn,
          deepLinkUrl: step.deepLinkUrl,
          deepLinkLabel: externalLabel,
          solscanUrl: step.deepLinkUrl,
          latencyMs: 1,
          simulationMode: "rpc-verify",
          simulatedSigner: walletAddress ?? "external-manual",
          rpcEndpointLabel: "external-manual",
          auditVerdict: null,
          lpDepositSplit: null,
        };
        const prevExternalRef = stepStatesRef.current[step.id];
        const nextExternalState: StepRunState = {
          ...(prevExternalRef ?? { status: "warn" }),
          status: "warn",
          simulating: false,
          response: externalResp,
          error: undefined,
        };
        stepStatesRef.current = {
          ...stepStatesRef.current,
          [step.id]: nextExternalState,
        };
        setStepStates((prev) => ({
          ...prev,
          [step.id]: nextExternalState,
        }));
        return { status: "warn", response: externalResp };
      }

      if (step.protocol === "reserve" || step.actionKind === "hold") {
        const reserveResp: ProtocolSimulateResponse = {
          ok: true,
          protocol: "reserve",
          protocolLabel: PROTOCOL_DISPLAY_LABELS.reserve,
          slot: null,
          unitsConsumed: 0,
          priceImpactPct: 0,
          inAmountUi: effectiveAmountUsd,
          outAmountUi: effectiveAmountUsd,
          outSymbol: step.outputSymbol || "USDC",
          routeLabels: ["USDC Reserve"],
          programsInvoked: [],
          verificationScope: "account-verify-only",
          logs: [],
          verifiedProgramId: null,
          verifiedProgramName: "USDC Cash Reserve",
          summaryVi: `✓ Giữ dự phòng $${Math.round(effectiveAmountUsd).toLocaleString("en-US")} ${step.outputSymbol || "USDC"} trong ví (không hoán đổi)`,
          summaryEn: `✓ Hold $${Math.round(effectiveAmountUsd).toLocaleString("en-US")} ${step.outputSymbol || "USDC"} cash reserve (no swap)`,
          warningVi: null,
          warningEn: null,
          deepLinkUrl: step.deepLinkUrl,
          deepLinkLabel: step.deepLinkLabel,
          solscanUrl: `https://solscan.io/token/${encodeURIComponent(USDC_MINT)}`,
          latencyMs: 1,
          simulationMode: "rpc-verify",
          simulatedSigner: walletAddress ?? "local-reserve",
          rpcEndpointLabel: "local-reserve",
          auditVerdict: null,
          lpDepositSplit: null,
        };
        const prevReserveRef = stepStatesRef.current[step.id];
        const keepReserveExecuted =
          preserveExecuted && prevReserveRef?.status === "executed";
        const nextReserveState: StepRunState = {
          ...(prevReserveRef ?? { status: "ok" }),
          status: keepReserveExecuted ? "executed" : "ok",
          simulating: false,
          response: reserveResp,
          error: undefined,
        };
        stepStatesRef.current = {
          ...stepStatesRef.current,
          [step.id]: nextReserveState,
        };
        setStepStates((prev) => {
          const prevStep = prev[step.id];
          const keepExecuted = preserveExecuted && prevStep?.status === "executed";
          return {
            ...prev,
            [step.id]: {
              ...(prevStep ?? { status: "ok" }),
              status: keepExecuted ? "executed" : "ok",
              simulating: false,
              response: reserveResp,
              error: undefined,
            },
          };
        });
        return { status: "ok", response: reserveResp };
      }

      setStepStates((prev) => {
        const prevStep = prev[step.id];
        const keepExecuted = preserveExecuted && prevStep?.status === "executed";
        return {
          ...prev,
          [step.id]: {
            ...(prevStep ?? { status: "idle" }),
            status: keepExecuted ? "executed" : "running",
            simulating: true,
            error: undefined,
          },
        };
      });

      const effectiveSimWallet =
        isDemoMode ? undefined : (walletAddress ?? undefined);

      const controller = new AbortController();
      simulationControllersRef.current.add(controller);
      try {
        // Reconcile cached legacy sequential Jito -> LP configs so LP dry-run quotes jitoSOL instead of SOL
        const upstreamJitoForSim =
          step.actionKind === "lp-deposit" &&
          step.fundingSource === "prior-step" &&
          step.dependsOnStepId &&
          !resolvedSteps.some(
            (e) => e.step.feedsLpStepId === step.id && e.step.protocol === "jupiter"
          )
            ? resolvedSteps.find(
                (e) =>
                  e.step.id === step.dependsOnStepId &&
                  e.step.protocol === "jito" &&
                  e.step.actionKind !== "unstake"
              )?.step
            : undefined;
        const simUsesUpstreamLst = Boolean(
          upstreamJitoForSim &&
            upstreamJitoForSim.outputMint &&
            upstreamJitoForSim.outputMint !== step.outputMint
        );
        const isClmmProtocol =
          step.protocol === "orca" ||
          step.protocol === "raydium" ||
          step.protocol === "meteora";
        const effectiveInputMint = simUsesUpstreamLst
          ? upstreamJitoForSim!.outputMint
          : step.inputMint || (isAuditStep ? USDC_MINT : "");
        const rawTargetOutputMint = simUsesUpstreamLst
          ? upstreamJitoForSim!.outputMint
          : step.outputMint || undefined;
        const usesSecondaryMintPair = Boolean(
          isClmmProtocol &&
            step.secondaryInputMint &&
            effectiveInputMint &&
            rawTargetOutputMint === effectiveInputMint &&
            step.secondaryInputMint !== effectiveInputMint
        );
        const targetOutputMint = usesSecondaryMintPair
          ? step.secondaryInputMint
          : rawTargetOutputMint;
        const needsOutputMint =
          isAuditStep ||
          step.actionKind === "buy" ||
          step.actionKind === "sell" ||
          step.actionKind === "stake" ||
          step.actionKind === "unstake" ||
          step.actionKind === "lp-deposit" ||
          step.actionKind === "lp-withdraw" ||
          step.actionKind === "kamino-borrow" ||
          step.actionKind === "kamino-collateral";
        const needsSecondaryMint = isClmmProtocol && step.actionKind === "lp-deposit";
        if (
          (!isAuditStep && !effectiveInputMint) ||
          (needsOutputMint && !targetOutputMint) ||
          (needsSecondaryMint && !step.secondaryInputMint)
        ) {
          const error = t(
            "Chưa xác minh được danh tính token (mint) cho bước này.",
            "Token mint identity is unconfirmed for this step.",
          );
          setStepStates((prev) => ({
            ...prev,
            [step.id]: {
              ...(prev[step.id] ?? { status: "error" }),
              status: "error",
              simulating: false,
              error,
            },
          }));
          return { status: "error", error };
        }
        const targetOutputSymbol = simUsesUpstreamLst
          ? `${upstreamJitoForSim!.outputSymbol}/${step.secondaryInputSymbol || "USDC"}`
          : step.outputSymbol || config.baseSymbol;
        const isNonUsdSecondaryPair =
          usesSecondaryMintPair && step.secondaryInputMint !== USDC_MINT;
        const explicitStepPoolMatchesPair = Boolean(
          step.poolAddress?.trim() &&
            (!resolvedPool.address ||
              step.poolAddress.trim() !== resolvedPool.address ||
              ((resolvedPool.baseMint === effectiveInputMint &&
                (resolvedPool.quoteMint || USDC_MINT) === targetOutputMint) ||
                (resolvedPool.baseMint === targetOutputMint &&
                  (resolvedPool.quoteMint || USDC_MINT) === effectiveInputMint)))
        );
        const safeStepPoolAddress = isNonUsdSecondaryPair
          ? simUsesUpstreamLst || !explicitStepPoolMatchesPair
            ? undefined
            : step.poolAddress?.trim() || undefined
          : resolveSafePoolAddressForMint(
              usesSecondaryMintPair ? rawTargetOutputMint : targetOutputMint,
              simUsesUpstreamLst ? undefined : step.poolAddress
            );
        const mappedSimActionKind =
          step.protocol === "kamino" && step.actionKind === "lp-withdraw"
            ? "kamino-withdraw"
            : step.actionKind === "kamino-collateral"
              ? "kamino-borrow"
              : step.actionKind;
        const effectiveCollateralUsd =
          options?.overrideCollateralAmountUsd ??
          live.collateralAmountUsd ??
          step.collateralAmountUsd;
        const kaminoBorrowSimFields =
          step.protocol === "kamino" && isKaminoBorrowAction(step)
            ? {
                borrowAmountUsd: effectiveAmountUsd,
                ...(hasPositiveTokenQty
                  ? { collateralAmountUi: effectiveTokenQty }
                  : {}),
                ...(typeof effectiveCollateralUsd === "number" &&
                Number.isFinite(effectiveCollateralUsd) &&
                effectiveCollateralUsd > 0
                  ? { collateralAmountUsd: effectiveCollateralUsd }
                  : {}),
              }
            : {};
        const res = await fetch("/api/protocol-simulate", {
          method: "POST",
          signal: controller.signal,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            protocol: step.protocol,
            actionKind: mappedSimActionKind,
            inputMint: effectiveInputMint,
            ...(targetOutputMint ? { outputMint: targetOutputMint } : {}),
            outputSymbol: targetOutputSymbol,
            ...(safeStepPoolAddress ? { poolAddress: safeStepPoolAddress } : {}),
            amountUsd: effectiveAmountUsd,
            ...(hasPositiveTokenQty ? { inputAmountUi: effectiveTokenQty } : {}),
            ...kaminoBorrowSimFields,
            rangePct: live.rangePct ?? step.rangePct,
            lowerRangePct: live.lowerRangePct ?? step.lowerRangePct,
            upperRangePct: live.upperRangePct ?? step.upperRangePct,
            slippageBps: step.slippageBps ?? 50,
            userPublicKey: effectiveSimWallet,
          }),
        });

        if (generation !== scopeGeneration.current) return { status: "blocked" };
        const payload = (await res.json()) as ProtocolSimulateResponse & {
          error?: string;
        };

        if (generation !== scopeGeneration.current || !canDryRun(stepStatesRef.current[step.id])) {
          return { status: "blocked" };
        }
        if (!res.ok) {
          const errMsg = payload.error || `HTTP ${res.status}`;
          setStepStates((prev) => {
            const prevStep = prev[step.id];
            const keepExecuted = preserveExecuted && prevStep?.status === "executed";
            return {
              ...prev,
              [step.id]: {
                ...(prevStep ?? { status: "idle" }),
                status: keepExecuted ? "executed" : "error",
                simulating: false,
                error: errMsg,
              },
            };
          });
          return { status: "error", error: errMsg };
        }

        const isAuditDanger =
          step.protocol === "solana-audit" &&
          payload.auditVerdict?.level === "danger";
        const hasWarning =
          Boolean(payload.warningVi || payload.warningEn) ||
          (typeof payload.priceImpactPct === "number" &&
            payload.priceImpactPct >= 10);

        let nextStatus: StepRunStatus;
        if (isAuditDanger || payload.dryRunResized) {
          nextStatus = "blocked";
        } else if (!payload.ok) {
          nextStatus =
            payload.slot !== null ||
            payload.unitsConsumed !== null ||
            Boolean(payload.auditVerdict)
              ? "warn"
              : "error";
        } else if (hasWarning) {
          nextStatus = "warn";
        } else {
          nextStatus = "ok";
        }

        const prevSimRef = stepStatesRef.current[step.id];
        const keepSimExecuted =
          preserveExecuted &&
          prevSimRef?.status === "executed" &&
          nextStatus !== "blocked";
        stepStatesRef.current = {
          ...stepStatesRef.current,
          [step.id]: {
            ...(prevSimRef ?? { status: "idle" }),
            status: keepSimExecuted ? "executed" : nextStatus,
            simulating: false,
            response: payload,
            error: undefined,
          },
        };
        setStepStates((prev) => {
          const prevStep = prev[step.id];
          const keepExecuted =
            preserveExecuted &&
            prevStep?.status === "executed" &&
            nextStatus !== "blocked";
          return {
            ...prev,
            [step.id]: {
              ...(prevStep ?? { status: "idle" }),
              status: keepExecuted ? "executed" : nextStatus,
              simulating: false,
              response: payload,
              error: undefined,
            },
          };
        });
        return { status: nextStatus, response: payload };
      } catch (err) {
        if (generation !== scopeGeneration.current || !canDryRun(stepStatesRef.current[step.id])) {
          return { status: "blocked" };
        }
        const errMsg =
          err instanceof Error
            ? err.message
            : t(
                "Không thể mô phỏng giao dịch",
                "Protocol simulation request failed"
              );
        setStepStates((prev) => {
          const prevStep = prev[step.id];
          const keepExecuted = preserveExecuted && prevStep?.status === "executed";
          return {
            ...prev,
            [step.id]: {
              ...(prevStep ?? { status: "idle" }),
              status: keepExecuted ? "executed" : "error",
              simulating: false,
              error: errMsg,
            },
          };
        });
        return { status: "error", error: errMsg };
      } finally {
        simulationControllersRef.current.delete(controller);
      }
    },
    [
      config.baseSymbol,
      currentPlanIssue,
      isDemoMode,
      resolvedPool.address,
      resolvedPool.baseMint,
      resolvedPool.quoteMint,
      resolvedSteps,
      resolveSafePoolAddressForMint,
      walletAddress,
      t,
    ]
  );

  // Wallet mutations are published only after a fresh simulation and a durable receipt.
  const executeSingleStep = useCallback(
    async (
      step: ExecutionStepSpec,
      live: {
        amountUsd: number;
        rangePct?: number;
        lowerRangePct?: number;
        upperRangePct?: number;
        tokenAmountUi?: number;
        tokenAmountUnit?: string;
        collateralAmountUsd?: number;
        collateralSymbol?: string;
      },
      options?: {
        overrideAmountUsd?: number;
        overrideTokenAmountUi?: number;
        overrideCollateralAmountUsd?: number;
        modeForRun?: StrategyRunMode;
        scaleFactor?: number;
        runIdOverride?: string;
        auditPassedInBatch?: boolean;
      }
    ): Promise<{
      ok: boolean;
      haltedDanger?: boolean;
      status: StepRunStatus;
      response?: ProtocolSimulateResponse;
      error?: string;
    }> => {
      const issue = currentPlanIssue();
      if (issue) {
        toast.warning(issue);
        return { ok: false, status: "blocked", error: issue };
      }
      if (pipelineLocked || scenarios.has(step.id) || useWorkbenchStore.getState().tradingMode !== tradingMode ||
          simulationControllersRef.current.size ||
          simulateAllInFlightRef.current || (batchInFlightRef.current && !options?.runIdOverride)) {
        return { ok: false, status: "blocked", error: lockMessage };
      }
      const modeUsed = options?.modeForRun ?? execMode;
      const runScaleFactor = options?.scaleFactor ?? 1;
      const saveFailure = () => {
        const error = t("Chưa lưu được tiến độ Demo. Hãy tải lại và thử lại.", "Demo progress was not saved. Reload and retry.");
        if (generation === scopeGeneration.current) {
          const failed: StepRunState = { status: "error", error };
          stepStatesRef.current = { ...stepStatesRef.current, [step.id]: failed };
          setStepStates(prev => ({ ...prev, [step.id]: failed }));
        }
        return { ok: false, status: "error" as const, error };
      };
      const priorRun = activeRunRef.current;
      const runIdOverride = options?.runIdOverride ?? priorRun?.id ?? createStrategyRunId("wf");
      const generation = scopeGeneration.current;
      if (pendingDemoStep.current || planChanged ||
          stepStatesRef.current[step.id]?.status === "executed" ||
          priorRun?.steps.some(r => r.stepId === step.id && r.state === "executed")) {
        return { ok: false, status: "blocked", error: t("Bước đã chạy hoặc kế hoạch đã đổi.", "Step already processed or plan changed.") };
      }
      const rawTargetUsd = options?.overrideAmountUsd ?? live.amountUsd;
      const stepTokenQty =
        options?.overrideTokenAmountUi ??
        demoTokenQuantity(step, live, priorRun, useWorkbenchStore.getState().paperWallet);
      const hasTokenQty =
        typeof stepTokenQty === "number" &&
        Number.isFinite(stepTokenQty) &&
        stepTokenQty > 0;

      // Match the disabled state at the point of execution, using the latest wallet.
      const currentIdx = resolvedSteps.findIndex((e) => e.step.id === step.id);
      if (currentIdx >= 0) {
        const depLockMsg = resolveStepDependencyLock(
          currentIdx,
          stepStatesRef.current,
          {
            auditPassedInBatch: options?.auditPassedInBatch,
            walletOverride: useWorkbenchStore.getState().paperWallet,
            activeRunOverride: activeRunRef.current,
          }
        );
        if (depLockMsg) {
          toast.warning(depLockMsg);
          return { ok: false, status: "blocked", error: depLockMsg };
        }
      }

      const isAuditStep = step.protocol === "solana-audit" || step.actionKind === "audit";
      const meetsUsdcMin = step.inputMint === USDC_MINT && hasTokenQty && stepTokenQty >= 1;
      if (!Number.isFinite(rawTargetUsd) || (!isAuditStep && rawTargetUsd < 1 && !meetsUsdcMin &&
          step.actionKind !== "kamino-repay" && (rawTargetUsd !== 0 || hasTokenQty))) {
        const error = t("Mức mô phỏng tối thiểu là $1.", "Simulation requires at least $1.");
        setStepStates(prev => ({ ...prev, [step.id]: { status: "error", error } }));
        return { ok: false, status: "error", error };
      }
      if (!isAuditStep && rawTargetUsd === 0 && !hasTokenQty) {
        const skipVi = "Bỏ qua bước này ($0 phân bổ theo thanh trượt hiện tại)";
        const skipEn = "Skipped step ($0 allocation under current slider settings)";
        const skippedState: StepRunState = {
          ...(stepStatesRef.current[step.id] ?? { status: "executed" }),
          status: "executed",
          executing: false,
          simulating: false,
          error: undefined,
          executedAmountUsd: 0,
          executedSummaryVi: skipVi,
          executedSummaryEn: skipEn,
        };
        if (!await persistStepUpdateToRun(
          step.id,
          {
            status: "executed",
            amountUsd: 0,
            summaryVi: skipVi,
            summaryEn: skipEn,
          },
          modeUsed,
          runScaleFactor,
          runIdOverride
        )) return saveFailure();
        stepStatesRef.current = { ...stepStatesRef.current, [step.id]: skippedState };
        setStepStates((prev) => ({
          ...prev,
          [step.id]: skippedState,
        }));
        return { ok: true, status: "executed" };
      }

      const effectiveUsd = rawTargetUsd;

      // External manual dApp step (e.g. Marginfi / Drift borrow):
      // NEVER auto-mark as "executed" ("Reserved $X USDC") or advance batch into downstream steps!
      if (isExternalManualExecutionStep(step)) {
        const externalLabel =
          step.deepLinkLabel && step.deepLinkLabel !== "USDC"
            ? step.deepLinkLabel
            : /\bdrift\b/i.test(
                  `${step.titleVi} ${step.titleEn} ${step.subtitleVi} ${step.subtitleEn} ${step.deepLinkUrl}`
                )
              ? "Drift"
              : "Marginfi";
        const safeExtUrl = safeExternalHttpUrl(step.deepLinkUrl);
        const msgVi = `Bước thủ công ngoài app trên ${externalLabel} (mô phỏng hướng dẫn) — Mở trực tiếp trên ${externalLabel} để thực thi. DaNeon chỉ mô phỏng quy trình này.`;
        const msgEn = `External manual step on ${externalLabel} (advisory preview) — Open ${externalLabel} directly to execute. DaNeon only simulates this workflow.`;
        const externalResp: ProtocolSimulateResponse = {
          ok: true,
          protocol: "reserve",
          protocolLabel: externalLabel,
          slot: null,
          unitsConsumed: 0,
          priceImpactPct: 0,
          inAmountUi: effectiveUsd,
          outAmountUi: effectiveUsd,
          outSymbol: step.outputSymbol || "USDC",
          routeLabels: [externalLabel],
          programsInvoked: [],
          verificationScope: "account-verify-only",
          logs: [],
          verifiedProgramId: null,
          verifiedProgramName: externalLabel,
          summaryVi: msgVi,
          summaryEn: msgEn,
          warningVi: msgVi,
          warningEn: msgEn,
          deepLinkUrl: step.deepLinkUrl,
          deepLinkLabel: externalLabel,
          solscanUrl: step.deepLinkUrl,
          latencyMs: 1,
          simulationMode: "rpc-verify",
          simulatedSigner: walletAddress ?? "external-manual",
          rpcEndpointLabel: "external-manual",
          auditVerdict: null,
          lpDepositSplit: null,
        };
        const manualState: StepRunState = {
          ...(stepStatesRef.current[step.id] ?? { status: "warn" }),
          status: "warn",
          executing: false,
          simulating: false,
          response: externalResp,
          error: isVi ? msgVi : msgEn,
          executedSummaryVi: msgVi,
          executedSummaryEn: msgEn,
        };
        if (!await persistStepUpdateToRun(
          step.id,
          {
            status: "warn",
            amountUsd: effectiveUsd,
            response: externalResp,
            summaryVi: msgVi,
            summaryEn: msgEn,
          },
          modeUsed,
          runScaleFactor,
          runIdOverride
        )) return saveFailure();
        stepStatesRef.current = { ...stepStatesRef.current, [step.id]: manualState };
        setStepStates((prev) => ({
          ...prev,
          [step.id]: manualState,
        }));
        if (
          modeUsed !== "batch" &&
          safeExtUrl &&
          typeof window !== "undefined"
        ) {
          window.open(safeExtUrl, "_blank", "noopener,noreferrer");
        }
        const toastTitle = t(
          `Thực thi thủ công trên ${externalLabel}`,
          `Manual Execution on ${externalLabel}`
        );
        const toastOpts = {
          description: isVi ? msgVi : msgEn,
          ...(safeExtUrl
            ? {
                action: {
                  label: t(`Mở ${externalLabel}`, `Open ${externalLabel}`),
                  onClick: () => {
                    window.open(safeExtUrl, "_blank", "noopener,noreferrer");
                  },
                },
              }
            : {}),
        };
        toast.info(toastTitle, toastOpts);
        return {
          ok: false,
          status: "warn",
          response: externalResp,
          error: isVi ? msgVi : msgEn,
        };
      }

      // Reserve / Cash Hold leg: zero-swap defensive cash buffer (never spends USDC!)
      if (step.protocol === "reserve" || step.actionKind === "hold") {
        const summaryVi = `✓ Đã giữ dự phòng $${Math.round(effectiveUsd).toLocaleString("en-US")} ${step.outputSymbol || "USDC"} trong ví`;
        const summaryEn = `✓ Reserved $${Math.round(effectiveUsd).toLocaleString("en-US")} ${step.outputSymbol || "USDC"} cash buffer in wallet`;
        const reserveState: StepRunState = {
          ...(stepStatesRef.current[step.id] ?? { status: "executed" }),
          status: "executed",
          executing: false,
          simulating: false,
          error: undefined,
          executedAmountUsd: effectiveUsd,
          executedSummaryVi: summaryVi,
          executedSummaryEn: summaryEn,
        };
        if (!await persistStepUpdateToRun(
          step.id,
          {
            status: "executed",
            amountUsd: effectiveUsd,
            summaryVi,
            summaryEn,
          },
          modeUsed,
          runScaleFactor,
          runIdOverride
        )) return saveFailure();
        stepStatesRef.current = { ...stepStatesRef.current, [step.id]: reserveState };
        setStepStates((prev) => ({
          ...prev,
          [step.id]: reserveState,
        }));
        return { ok: true, status: "executed" };
      }

      setStepStates((prev) => ({
        ...prev,
        [step.id]: {
          ...(prev[step.id] ?? { status: "idle" }),
          executing: true,
          error: undefined,
        },
      }));

      // Batch steps each capture the balance left by the preceding step.
      const walletAtStart = useWorkbenchStore.getState().paperWallet;
      pendingDemoStep.current = step.id;
      const sim = await simulateSingleStep(step, live, {
        overrideAmountUsd: effectiveUsd,
        overrideTokenAmountUi: hasTokenQty ? stepTokenQty : undefined,
        overrideCollateralAmountUsd: options?.overrideCollateralAmountUsd,
        preserveExecutedStatus: false,
      }).finally(() => {
        if (generation === scopeGeneration.current) pendingDemoStep.current = null;
      });

      if (generation !== scopeGeneration.current) return { ok: false, status: "blocked" };
      const expired = currentPlanIssue();
      if (expired || !isCurrentDemoWallet(walletAtStart, useWorkbenchStore.getState()) ||
          (priorRun && !useWorkbenchStore.getState().strategyRuns.some(r => r.id === priorRun.id && r.status !== "closed"))) {
        const msg = expired ?? t("Ví Demo đã thay đổi. Hãy kiểm tra lại bước này.", "Demo wallet changed. Review this step again.");
        const cancelled: StepRunState = { status: "blocked", executing: false, simulating: false, error: msg };
        stepStatesRef.current = { ...stepStatesRef.current, [step.id]: cancelled };
        setStepStates(prev => ({ ...prev, [step.id]: cancelled }));
        return { ok: false, status: "blocked", error: msg };
      }

      if (sim.status === "error" || !sim.response) {
        setStepStates((prev) => ({
          ...prev,
          [step.id]: {
            ...(prev[step.id] ?? { status: "error" }),
            executing: false,
          },
        }));
        await persistStepUpdateToRun(
          step.id,
          { status: "error", amountUsd: effectiveUsd },
          modeUsed,
          runScaleFactor,
          runIdOverride
        );
        return {
          ok: false,
          status: "error",
          error: sim.error ?? t("Xác minh thất bại", "Verification failed"),
        };
      }

      // STRICT ZERO-SYMBOLIC & HONEST BPF EXECUTION GATE:
      // Every non-audit, non-reserve protocol step MUST pass a REAL BPF simulateTransaction
      // that invoked the target protocol's Solana program ID.
      // If sim.ok === false OR (sim.error/errSummary/rpcErr && !signerBalanceLimited), NEVER mark executed!
      if (step.protocol !== "solana-audit") {
        const simExt = sim.response as ExtendedProtocolSimulateResponse;
        const expectedProto = PROTOCOL_PROGRAM_IDS[step.protocol];
        const expectedProgramId = expectedProto?.programId;
        const expectedProgramLabel = expectedProto?.label;
        const invokedLabels = simExt.programsInvoked ?? [];
        const invokedIds = simExt.programIdsInvoked ?? [];
        const matchesProtocol = (id?: string, label?: string) =>
          Boolean(
            (id && (invokedIds.includes(id) || invokedLabels.includes(id))) ||
              (label && invokedLabels.includes(label))
          );
        const hasRealTargetCpi =
          simExt.verificationScope === "bpf-tx-simulation" &&
          (simExt.targetProgramInvoked === true ||
            matchesProtocol(expectedProgramId, expectedProgramLabel) ||
            (step.protocol === "jito" &&
              step.actionKind === "unstake" &&
              matchesProtocol(
                PROTOCOL_PROGRAM_IDS.jupiter.programId,
                PROTOCOL_PROGRAM_IDS.jupiter.label
              )));
        const signerBalanceLimited = isPublicSignerBalanceLimitedSim(simExt);
        const hasUnexcusedSimError = Boolean(
          (simExt.error || simExt.errSummary || simExt.rpcErr) &&
            !signerBalanceLimited
        );
        if (
          simExt.ok !== true ||
          !hasRealTargetCpi ||
          hasUnexcusedSimError
        ) {
          const cpiErr =
            simExt.error ||
            simExt.errSummary ||
            (isVi ? simExt.warningVi : simExt.warningEn) ||
            t(
              `Không thể mô phỏng CPI thật cho ${PROTOCOL_DISPLAY_LABELS[step.protocol]} — đã chặn đánh dấu thực thi.`,
              `Real CPI simulation failed for ${PROTOCOL_DISPLAY_LABELS[step.protocol]} — execution blocked.`
            );
          const errState: StepRunState = {
            ...(stepStatesRef.current[step.id] ?? { status: "error" }),
            status: "error",
            executing: false,
            simulating: false,
            response: simExt,
            error: cpiErr,
          };
          stepStatesRef.current = { ...stepStatesRef.current, [step.id]: errState };
          setStepStates((prev) => ({ ...prev, [step.id]: errState }));
          await persistStepUpdateToRun(
            step.id,
            {
              status: "error",
              amountUsd: effectiveUsd,
              response: simExt,
              summaryVi: cpiErr,
              summaryEn: cpiErr,
            },
            modeUsed,
            runScaleFactor,
            runIdOverride
          );
          return { ok: false, status: "error", response: simExt, error: cpiErr };
        }
      }

      // Protocol A: Solana RPC Pre-Trade Audit
      if (step.protocol === "solana-audit") {
        if (sim.response.protocol !== "solana-audit" || sim.response.verificationScope !== "onchain-audit" ||
            !sim.response.auditVerdict || !["safe", "caution", "danger"].includes(sim.response.auditVerdict.level) ||
            (!sim.response.ok && sim.response.auditVerdict.level !== "danger")) {
          const error = t("Chưa có kết luận kiểm tra. Hãy thử lại.", "Audit result unavailable. Retry the check.");
          const failed: StepRunState = { status: "error", error };
          stepStatesRef.current = { ...stepStatesRef.current, [step.id]: failed };
          setStepStates(prev => ({ ...prev, [step.id]: failed }));
          return { ok: false, status: "error", error };
        }
        const isDanger = sim.response.auditVerdict.level === "danger";
        if (isDanger && acknowledgedAuditId !== step.id) {
          const riskCount = Math.max(1, sim.response.auditVerdict?.failedCount ?? 1);
          const reason = t(
            `Bước ${step.stepNumber} phát hiện rủi ro nghiêm trọng (${riskCount} rủi ro) — quy trình đã tự dừng để bảo vệ vốn.`,
            `Step ${step.stepNumber} detected high risk (${riskCount} ${riskCount === 1 ? "risk" : "risks"}) — pipeline halted to protect funds.`
          );
          const blockedState: StepRunState = {
            ...(stepStatesRef.current[step.id] ?? { status: "blocked" }),
            status: "blocked",
            executing: false,
            simulating: false,
            response: sim.response,
            executedAmountUsd: effectiveUsd,
            ...(hasTokenQty ? { executedTokenAmountUi: stepTokenQty } : {}),
            executedAuditKey: auditIdentityKey(step, {
              amountUsd: effectiveUsd,
              ...(hasTokenQty ? { tokenAmountUi: stepTokenQty } : {}),
            }),
            executedSummaryVi: reason,
            executedSummaryEn: reason,
          };
          stepStatesRef.current = { ...stepStatesRef.current, [step.id]: blockedState };
          setStepStates((prev) => ({
            ...prev,
            [step.id]: blockedState,
          }));
          if (!await persistStepUpdateToRun(
            step.id,
            {
              status: "blocked",
              amountUsd: effectiveUsd,
              response: sim.response,
              summaryVi: reason,
              summaryEn: reason,
            },
            modeUsed,
            runScaleFactor,
            runIdOverride
          )) return saveFailure();
          setHalt({ reason, dangerStepId: step.id });
          return {
            ok: false,
            haltedDanger: true,
            status: "blocked",
            response: sim.response,
            error: reason,
          };
        }

        const auditLevel = sim.response.auditVerdict.level;
        const summaryVi = isDanger
          ? "Rủi ro (đã xác nhận thủ công)"
          : auditLevel === "caution"
            ? "Cẩn trọng"
            : "An toàn";
        const summaryEn = isDanger
          ? "Risk (acknowledged manually)"
          : auditLevel === "caution"
            ? "Caution"
            : "Safe";

        const auditOkState: StepRunState = {
          ...(stepStatesRef.current[step.id] ?? { status: "executed" }),
          status: "executed",
          executing: false,
          simulating: false,
          response: sim.response,
          executedAmountUsd: effectiveUsd,
          ...(hasTokenQty ? { executedTokenAmountUi: stepTokenQty } : {}),
          executedAuditKey: auditIdentityKey(step, {
            amountUsd: effectiveUsd,
            ...(hasTokenQty ? { tokenAmountUi: stepTokenQty } : {}),
          }),
          executedSummaryVi: summaryVi,
          executedSummaryEn: summaryEn,
        };
        if (!await persistStepUpdateToRun(
          step.id,
          {
            status: "executed",
            amountUsd: effectiveUsd,
            response: sim.response,
            summaryVi,
            summaryEn,
          },
          modeUsed,
          runScaleFactor,
          runIdOverride
        )) return saveFailure();
        stepStatesRef.current = { ...stepStatesRef.current, [step.id]: auditOkState };
        setStepStates((prev) => ({
          ...prev,
          [step.id]: auditOkState,
        }));
        return { ok: true, status: "executed", response: sim.response };
      }

      const latestPools = useWorkbenchStore.getState().pools;
      const isWalletExec = Boolean(linkedGenUiNode?.genUiApp?.walletExecution);
      const latestWalletReadOnly =
        isWalletExec &&
        demoWalletLedgerReadOnly(
          walletAtStart,
          resolvedPool ? [resolvedPool, ...latestPools] : latestPools,
          collectDemoTickPrices(walletAtStart),
        );
      const result = settleDemoStep({
        step, wallet: walletAtStart, sim: sim.response, amountUsd: effectiveUsd,
        tokenQty: hasTokenQty ? stepTokenQty : undefined, runId: runIdOverride,
        run: priorRun, timestamp: new Date().toISOString(),
        spotPool: resolveSafePoolAddressForMint(step.outputMint, step.poolAddress) ?? "",
        walletExecution: isWalletExec,
        walletLedgerReadOnly: latestWalletReadOnly,
      });
      const summaryVi = result.ok ? describeDemoReceipt(result.receipt, true) : result.vi;
      const summaryEn = result.ok ? describeDemoReceipt(result.receipt, false) : result.en;
      const persisted = result.ok && await persistStepUpdateToRun(
        step.id, { status: "executed", amountUsd: result.bookedUsd, response: sim.response,
          settlement: result, summaryVi, summaryEn },
        modeUsed, runScaleFactor, runIdOverride
      );
      if (generation !== scopeGeneration.current) return { ok: false, status: "blocked" };
      if (!result.ok || !persisted) {
        const error = result.ok
          ? currentPlanIssue() ?? t("Chưa lưu được biên nhận. Số dư chưa đổi. Kiểm tra bộ nhớ hoặc tải lại nếu đang mở nhiều tab.",
              "Receipt not saved. Balance unchanged. Check storage or reload if another tab is open.")
          : t(result.vi, result.en);
        const failed: StepRunState = { status: "error", response: sim.response, error };
        stepStatesRef.current = { ...stepStatesRef.current, [step.id]: failed };
        setStepStates(prev => ({ ...prev, [step.id]: failed }));
        return { ok: false, status: "error", response: sim.response, error };
      }
      const booked: StepRunState = {
        status: "executed", response: sim.response, demoReceipt: result.receipt,
        executedAmountUsd: result.bookedUsd, executedSummaryVi: summaryVi, executedSummaryEn: summaryEn,
      };
      stepStatesRef.current = { ...stepStatesRef.current, [step.id]: booked };
      setStepStates(prev => ({ ...prev, [step.id]: booked }));
      return { ok: true, status: "executed", response: sim.response };
    },
    [
      lockMessage, pipelineLocked, scenarios, tradingMode, currentPlanIssue,
      acknowledgedAuditId,
      linkedGenUiNode?.genUiApp?.walletExecution,
      planChanged,
      execMode,
      isVi,
      persistStepUpdateToRun,
      resolvedPool,
      resolvedSteps,
      resolveSafePoolAddressForMint,
      resolveStepDependencyLock,
      simulateSingleStep,
      t,
      walletAddress,
    ]
  );

  const markExternalManualStepDone = useCallback(
    async (
      step: ExecutionStepSpec,
      live: {
        amountUsd: number;
      }
    ) => {
      const externalLabel =
        step.deepLinkLabel && step.deepLinkLabel !== "USDC"
          ? step.deepLinkLabel
          : /\bdrift\b/i.test(
                `${step.titleVi} ${step.titleEn} ${step.subtitleVi} ${step.subtitleEn} ${step.deepLinkUrl}`
              )
            ? "Drift"
            : "Marginfi";
      const effectiveUsd = Math.max(0, roundToCents(live.amountUsd));
      const doneVi = `Đã xác nhận thực hiện thủ công trên ${externalLabel} — các bước tiếp theo đã được mở khóa.`;
      const doneEn = `Confirmed manual execution on ${externalLabel} — downstream steps are now unlocked.`;
      const prevState = stepStatesRef.current[step.id];
      const nextState: StepRunState = {
        ...(prevState ?? { status: "executed" }),
        status: "executed",
        executing: false,
        simulating: false,
        error: undefined,
        executedAmountUsd: effectiveUsd,
        executedSummaryVi: doneVi,
        executedSummaryEn: doneEn,
      };
      if (!await persistStepUpdateToRun(
        step.id,
        {
          status: "executed",
          amountUsd: effectiveUsd,
          response: prevState?.response,
          summaryVi: doneVi,
          summaryEn: doneEn,
        },
        execMode
      )) {
        toast.error(t("Chưa lưu tiến độ. Hãy tải lại và thử lại.", "Progress was not saved. Reload and retry."));
        return;
      }
      stepStatesRef.current = {
        ...stepStatesRef.current,
        [step.id]: nextState,
      };
      setStepStates((prev) => ({
        ...prev,
        [step.id]: nextState,
      }));
      toast.success(
        t(`Đã đánh dấu hoàn tất ${externalLabel}`, `Marked ${externalLabel} done`),
        { description: isVi ? doneVi : doneEn }
      );
    },
    [execMode, isVi, persistStepUpdateToRun, t]
  );

  const handleSimulateAll = useCallback(async () => {
    if (simulateAllInFlightRef.current || batchInFlightRef.current || pendingDemoStep.current ||
        simulationControllersRef.current.size || planChanged || resolvedSteps.length === 0 ||
        useWorkbenchStore.getState().tradingMode !== tradingMode) return;
    const generation = scopeGeneration.current;
    simulateAllInFlightRef.current = true;
    setRunAllBusy(true);
    setHalt(null);
    let totalCu = 0;
    let latestSlot: number | null = null;
    let okCount = 0;
    let warnCount = 0;
    let errCount = 0;
    const warnedDetails: string[] = [];
    const errorDetails: string[] = [];

    const summarizeStepReason = (
      step: ExecutionStepSpec,
      result: {
        status: StepRunStatus;
        response?: ExtendedProtocolSimulateResponse;
        error?: string;
      }
    ): string => {
      const resp = result.response;
      if (resp?.auditVerdict) {
        const flaggedChecks = (resp.auditVerdict.checks ?? [])
          .filter((c) => c.status === "fail" || c.status === "warn")
          .slice(0, 2)
          .map((c) => (isVi ? c.labelVi : c.labelEn))
          .filter(Boolean);
        if (flaggedChecks.length > 0) {
          return flaggedChecks.join(", ");
        }
        if (resp.auditVerdict.level === "danger") {
          return t("Rủi ro cao", "High Risk");
        }
        if (resp.auditVerdict.level === "caution") {
          return t("Cẩn trọng", "Caution");
        }
      }
      if (isExternalManualExecutionStep(step)) {
        return t("Thủ công ngoài app", "Manual external");
      }
      if (typeof resp?.priceImpactPct === "number" && resp.priceImpactPct >= 10) {
        return t(
          `Trượt giá cao (${resp.priceImpactPct.toFixed(1)}%)`,
          `High price impact (${resp.priceImpactPct.toFixed(1)}%)`
        );
      }
      const explicitWarning = (isVi ? resp?.warningVi : resp?.warningEn)
        ?.replace(/\s+/g, " ")
        .trim();
      const rawErrorMsg = (result.error || resp?.errSummary || "")
        .replace(/\s+/g, " ")
        .trim();
      if (isPublicSignerBalanceLimitedSim(resp) && (!resp?.ok || !explicitWarning)) {
        return t(
          "Giới hạn số dư ví chạy thử công khai",
          "dry-run signer balance limited"
        );
      }
      const clean = explicitWarning || rawErrorMsg;
      if (!clean) {
        return result.status === "warn"
          ? t("Cần lưu ý on-chain", "on-chain caution")
          : t("Lỗi mô phỏng RPC", "simulation failed");
      }
      return clean.length > 64 ? `${clean.slice(0, 61)}...` : clean;
    };

    try {
      for (let idx = 0; idx < resolvedSteps.length; idx += 1) {
        const { step, live } = resolvedSteps[idx];
        const stepNum = idx + 1;
        const stepTitle = (
          isVi ? (live.titleVi ?? step.titleVi) : (live.titleEn ?? step.titleEn)
        ).trim();
        if (generation !== scopeGeneration.current) return;
        if (!canDryRun(stepStatesRef.current[step.id])) continue;
        const result = await simulateSingleStep(step, live, {
          preserveExecutedStatus: true,
        });
        if (generation !== scopeGeneration.current) return;
        if (!canDryRun(stepStatesRef.current[step.id])) continue;
        if (result.status === "ok") {
          okCount += 1;
        } else if (result.status === "warn") {
          warnCount += 1;
          const reason = summarizeStepReason(step, result);
          warnedDetails.push(
            t(
              `Bước ${stepNum} (${stepTitle}): ${reason}`,
              `Step ${stepNum} (${stepTitle}): ${reason}`
            )
          );
        } else {
          errCount += 1;
          const reason = summarizeStepReason(step, result);
          errorDetails.push(
            t(
              `Bước ${stepNum} (${stepTitle}): ${reason}`,
              `Step ${stepNum} (${stepTitle}): ${reason}`
            )
          );
        }

        if (result.response?.unitsConsumed) {
          totalCu += result.response.unitsConsumed;
        }
        if (result.response?.slot) {
          latestSlot = result.response.slot;
        }
      }

      if (okCount + warnCount + errCount === 0) return;
      const desc = buildSimulateAllToastDescription({
        totalSteps: okCount + warnCount + errCount,
        okCount,
        warnCount,
        errCount,
        warnedDetails,
        errorDetails,
        latestSlot,
        totalCu,
        isVi,
      });

      if (errCount > 0) {
        toast.error(
          t(
            `Kiểm tra luồng phát hiện ${errCount} bước lỗi/rủi ro`,
            `Dry-run found ${errCount} error${errCount > 1 ? "s" : ""}`
          ),
          { description: desc }
        );
      } else if (warnCount > 0) {
        toast.warning(
          t(
            `Kiểm tra hoàn tất (${warnCount} lưu ý)`,
            `Dry-run finished (${warnCount} notice${warnCount > 1 ? "s" : ""})`
          ),
          { description: desc }
        );
      } else {
        toast.success(
          t(
            "Các bước vừa mô phỏng đều đạt",
            "All simulated steps passed"
          ),
          { description: desc }
        );
      }
    } finally {
      if (generation === scopeGeneration.current) {
        simulateAllInFlightRef.current = false;
        setRunAllBusy(false);
      }
    }
  }, [isVi, planChanged, resolvedSteps, simulateSingleStep, t, tradingMode]);

  const handleRunBatch = useCallback(
    async (options?: { scaleToAvailableDemo?: boolean }) => {
      const batchIssue = currentPlanIssue();
      if (batchIssue) {
        toast.warning(batchIssue);
        return;
      }
      if (pipelineLocked || planChanged || pendingDemoStep.current || batchInFlightRef.current ||
          simulateAllInFlightRef.current || simulationControllersRef.current.size || resolvedSteps.length === 0 ||
          useWorkbenchStore.getState().tradingMode !== tradingMode ||
          Object.values(stepStatesRef.current).some((s) => s.status === "submitted")) return;

      const latestPaperWallet = useWorkbenchStore.getState().paperWallet;
      const freshFundingCheck = computePipelineDemoFundingCheck(
        resolvedSteps.map(({ step, live }) => ({
          step,
          live,
          alreadyExecuted: stepStatesRef.current[step.id]?.status === "executed",
        })),
        latestPaperWallet,
        resolvedPool.priceUsd
      );

      // HARD-BLOCK batch execution in Demo mode whenever wallet lacks funding (zero phantom strategies!)
      if (!options?.scaleToAvailableDemo && freshFundingCheck.hasShortfall) {
        const blockMsg = t(
          `Ví Demo thiếu $${formatExactUsdc(freshFundingCheck.shortfallUsd)} để chạy trọn quy trình — hãy bấm "Nạp lên" hoặc "Chạy theo khả dụng".`,
          `Demo wallet is short $${formatExactUsdc(freshFundingCheck.shortfallUsd)} for this batch — click Top up or Run with available.`
        );
        setHalt({ reason: blockMsg });
        toast.warning(
          t("Không đủ số dư Ví Demo", "Insufficient Demo Balance"),
          { description: blockMsg }
        );
        return;
      }

      let scaleFactor = 1;
      if (
        !pinnedPlan &&
        options?.scaleToAvailableDemo &&
        freshFundingCheck.totalRequiredUsd > 0
      ) {
        if (freshFundingCheck.tokenShortfalls.length > 0) return;
        const denom = freshFundingCheck.requiredUsdc || freshFundingCheck.totalRequiredUsd;
        const avail = Math.max(0, latestPaperWallet.usdcBalance - 0.05);
        if (avail < 1) {
          toast.error(
            t("Số dư Demo không còn đủ khả dụng", "No Demo balance available")
          );
          return;
        }
        scaleFactor = Math.min(1, avail / denom);
      }

      // A retry is the same run. Reset is the only explicit way to start over.
      const batchRunId = activeRunRef.current?.id ?? createStrategyRunId("wf");
      const generation = scopeGeneration.current;
      const plan = pinnedPlan ?? pinDemoPlan(resolvedSteps, scaleFactor, latestPaperWallet);
      const sizing = new Map(plan.map(p => [p.id, p.sizing]));

      let executedCount = 0;
      let totalCu = 0;
      let auditPassedInBatch = false;

      const entryById = new Map(
        resolvedSteps.map((entry) => [entry.step.id, entry])
      );
      const orderedBatchSteps: typeof resolvedSteps = [];
      const addedBatchIds = new Set<string>();
      for (const entry of resolvedSteps) {
        if (
          entry.step.protocol === "solana-audit" ||
          entry.step.actionKind === "audit"
        ) {
          orderedBatchSteps.push(entry);
          addedBatchIds.add(entry.step.id);
        }
      }
      for (const stepId of flowGraph.executionOrder) {
        if (addedBatchIds.has(stepId)) continue;
        const entry = entryById.get(stepId);
        if (entry) {
          orderedBatchSteps.push(entry);
          addedBatchIds.add(stepId);
        }
      }
      for (const entry of resolvedSteps) {
        if (!addedBatchIds.has(entry.step.id)) {
          orderedBatchSteps.push(entry);
          addedBatchIds.add(entry.step.id);
        }
      }

      batchInFlightRef.current = true;
      setRunAllBusy(true);
      setHalt(null);
      try {
        for (const { step, live } of orderedBatchSteps) {
          if (generation !== scopeGeneration.current) return;
          const sized = sizing.get(step.id)!;
          const existingRecord = activeRunRef.current?.steps.find(
            (s) => s.stepId === step.id && s.state === "executed"
          );
          if (existingRecord) {
            if (step.protocol === "solana-audit" || step.actionKind === "audit") {
              const matchesAudit = isAuditExecutionCurrent({
                auditEntry: { step, live: sized },
                auditRecord: existingRecord,
                auditState: stepStatesRef.current[step.id],
                run: activeRunRef.current,
                liveSteps,
              });
              if (!matchesAudit) {
                const msg = t(
                  "Thông số lệnh đã đổi sau bước kiểm tra — đặt lại tiến độ để kiểm tra lại.",
                  "Order changed after safety audit — reset progress to re-verify."
                );
                setHalt({ reason: msg });
                toast.warning(msg);
                return;
              }
              auditPassedInBatch = true;
            }
            executedCount += 1;
            continue;
          }
          const scaledUsd = sized.amountUsd;
          const scaledTokenQty = demoTokenQuantity(
            step,
            sized,
            activeRunRef.current,
            useWorkbenchStore.getState().paperWallet,
          );
          const scaledCollatUsd = sized.collateralAmountUsd;

          const res = await executeSingleStep(step, live, {
            overrideAmountUsd: scaledUsd,
            overrideTokenAmountUi: scaledTokenQty,
            overrideCollateralAmountUsd: scaledCollatUsd,
            modeForRun: "batch",
            scaleFactor,
            runIdOverride: batchRunId,
            auditPassedInBatch,
          });

          if (generation !== scopeGeneration.current) return;
          if (res.response?.unitsConsumed) {
            totalCu += res.response.unitsConsumed;
          }

          if (!res.ok) {
            const haltMsg =
              res.error ||
              t(
                `Quy trình dừng tại Bước ${step.stepNumber}.`,
                `Pipeline stopped at Step ${step.stepNumber}.`
              );
            if (res.haltedDanger) {
              toast.error(
                t(`Tự dừng an toàn tại Bước ${step.stepNumber}`, "Safety Gate Halted Pipeline"),
                { description: haltMsg }
              );
            } else {
              setHalt({ reason: haltMsg });
              toast.warning(
                t(
                  `Dừng tại Bước ${step.stepNumber}/${resolvedSteps.length}`,
                  `Paused at Step ${step.stepNumber}/${resolvedSteps.length}`
                ),
                { description: haltMsg }
              );
            }
            return;
          }

          if (step.protocol === "solana-audit" || step.actionKind === "audit") {
            auditPassedInBatch = true;
          }
          executedCount += 1;
        }

        const cuText =
          totalCu > 0 ? `${totalCu.toLocaleString("en-US")} CU · ` : "";
        toast.success(
          t(
            `Hoàn tất trọn quy trình ${executedCount}/${resolvedSteps.length} bước`,
            `Completed all ${executedCount}/${resolvedSteps.length} steps`
          ),
          {
            description: t(
              `${cuText}Trình theo dõi chiến lược trong Danh mục đã cập nhật`,
              `${cuText}Portfolio strategy tracker updated`
            ),
          }
        );
      } finally {
        if (generation === scopeGeneration.current) {
          batchInFlightRef.current = false;
          setRunAllBusy(false);
        }
      }
    },
    [
      currentPlanIssue,
      pinnedPlan, planChanged,
      liveSteps,
      executeSingleStep,
      tradingMode, pipelineLocked,
      flowGraph.executionOrder,
      resolvedPool.priceUsd,
      resolvedSteps,
      t,
    ]
  );

  const handleResetProgress = useCallback(async () => {
    if (pendingDemoStep.current || simulateAllInFlightRef.current || batchInFlightRef.current ||
        simulationControllersRef.current.size) return;
    if (pipelineLocked) {
      // Reset only the local dry run. The legacy wallet history stays read-only.
      const restored = buildHydratedStepStatesFromRun(activeRunRef.current, config.steps);
      stepStatesRef.current = restored;
      setStepStates(restored);
      return;
    }
    if (hasPending) return;
    const idsToRemove = new Set<string>();
    if (activeRunId) idsToRemove.add(activeRunId);
    if (activeRunRef.current?.id) idsToRemove.add(activeRunRef.current.id);
    if (config.sourceGenUiNodeId) {
      const cleanSpecId = config.specId?.trim();
      const currentRuns = useWorkbenchStore.getState().strategyRuns;
      for (const r of currentRuns) {
        if (
          r.sourceGenUiNodeId === config.sourceGenUiNodeId && r.tradingMode === "demo" &&
          r.baseMint === config.baseMint && (!r.poolAddress || !config.poolAddress || r.poolAddress === config.poolAddress) &&
          (!cleanSpecId || r.specId === cleanSpecId) &&
          r.status !== "closed"
        ) {
          idsToRemove.add(r.id);
        }
      }
    }
    if (idsToRemove.size) {
      const generation = scopeGeneration.current;
      const removed = await removeStrategyRuns([...idsToRemove]);
      if (generation !== scopeGeneration.current) return;
      if (!removed) {
        toast.error(t("Chưa đặt lại tiến độ. Hãy tải lại danh sách chiến lược.", "Progress was not reset. Reload the strategy list."));
        return;
      }
    }

    stepStatesRef.current = {};
    setStepStates({});
    setHalt(null);
    setAcknowledgedAuditId(null);
    activeRunRef.current = null;
    setActiveRunId(null);
  }, [activeRunId, config, removeStrategyRuns, pipelineLocked, hasPending, t]);

  const firstNonExecutedIdx = useMemo(
    () =>
      resolvedSteps.findIndex(
        ({ step }) => stepStates[step.id]?.status !== "executed"
      ),
    [resolvedSteps, stepStates]
  );

  const kaminoBorrowStepUsd = useMemo(() => {
    const kaminoEntry = resolvedSteps.find(({ step }) =>
      isKaminoBorrowAction(step)
    );
    return kaminoEntry ? kaminoEntry.live.amountUsd : 0;
  }, [resolvedSteps]);

  // Independent non-LP borrowed legs (e.g. PAXG Gold Shield funded from borrowed USDC)
  const nonLpBorrowedOtherUsd = useMemo(
    () =>
      resolvedSteps
        .filter(
          ({ step }) =>
            step.fundingSource === "borrowed" &&
            step.actionKind !== "lp-deposit" &&
            !step.feedsLpStepId
        )
        .reduce((acc, { live }) => acc + live.amountUsd, 0),
    [resolvedSteps]
  );

  const standaloneTitle = useMemo(() => {
    const irTitle = resolveStrategyTitleForLocale(linkedGenUiNode?.genUiApp, locale);
    const raw =
      irTitle ??
      localizeGenUiTitle(
        isVi ? config.titleVi || config.titleEn : config.titleEn || config.titleVi,
        locale
      );
    if (/^(?:Quy trình|Flow)\s*·/i.test(raw)) return raw;
    return `${isVi ? "Quy trình" : "Flow"} · ${raw}`;
  }, [config.titleEn, config.titleVi, isVi, linkedGenUiNode?.genUiApp, locale]);

  return (
    <div
      data-testid="execution-flow-panel"
      className="@container flex h-full min-h-0 w-full flex-col overflow-hidden bg-surface-1 text-zinc-100"
    >
      {(pipelineLocked || scenarios.size > 0) && (
        <div data-testid="exec-simulation-notice" className="shrink-0 border-b border-amber-500/20 bg-amber-500/5 px-3 py-2 text-xs text-amber-200">
          {pipelineLocked && lockMessage}{" "}
          {scenarios.size > 0 && t("Nhánh có điều kiện chỉ minh họa trên sơ đồ, không tự đặt lệnh.", "Conditional branches are shown on the graph only. No orders are scheduled.")}
        </div>
      )}
      {/* Standalone Top Header Bar (omitted when embedded inside GenUiPanel Stage 2) */}
      {!embedded && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface-0 px-3.5 py-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-border bg-surface-2 text-zinc-300">
              <Workflow className="h-3.5 w-3.5" aria-hidden="true" />
            </span>
            <h2 className="truncate text-xs font-semibold tracking-tight text-zinc-50">
              {standaloneTitle}
            </h2>
            {anySyncedFromGenUi && (
              <span className="inline-flex shrink-0 items-center gap-1 rounded-[3px] border border-up/25 bg-up/10 px-1.5 py-0.5 text-[10.5px] font-medium text-up">
                <Link2 className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span>{t("Đồng bộ thông số", "Live Synced")}</span>
              </span>
            )}
            {linkedGenUiNode && onFocusNode && (
              <button
                type="button"
                data-testid="exec-back-to-genui-btn"
                onClick={() => onFocusNode(linkedGenUiNode.id)}
                className="nodrag nopan inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface-2 px-2 text-[11px] font-medium text-zinc-200 transition-colors hover:border-border-focus hover:text-zinc-50"
              >
                <ArrowLeft className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span>{t("Chỉnh thông số", "Edit Params")}</span>
              </button>
            )}
          </div>

          {!isDemoMode && !walletProvider && (
            <span
              data-testid="exec-sim-signer-badge"
              className="inline-flex shrink-0 items-center rounded-[3px] border border-border bg-surface-2 px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-zinc-300"
            >
              {walletAddress
                ? t("Xem ví (Chỉ đọc)", "Watch-Only")
                : t("Chưa nối ví", "No Wallet")}
            </span>
          )}
        </div>
      )}

      {/* Single 42px Control Bar + Flush 2px Native <progress> */}
      <div className="shrink-0 border-b border-border bg-surface-2/65">
        <div className="flex min-h-[40px] flex-wrap items-center justify-between gap-2 px-3.5 py-1.5">
          <div className="flex flex-wrap items-center gap-2">
            {!pipelineLocked && (
              <div
                role="group"
                aria-label={t("Chọn cách chạy quy trình", "Execution mode")}
                className="inline-flex h-7 items-center rounded-[var(--radius-control)] border border-border bg-surface-0 p-0.5 text-[11px] font-medium"
              >
                <button
                  type="button"
                  data-testid="exec-mode-step"
                  aria-pressed={execMode === "step-by-step"}
                  onClick={() => setExecMode("step-by-step")}
                  className={`nodrag nopan inline-flex h-full cursor-pointer items-center gap-1.5 rounded-[3px] border px-2.5 transition-colors ${
                    execMode === "step-by-step"
                      ? "border-zinc-500/70 bg-surface-3 font-semibold text-zinc-50"
                      : "border-transparent text-zinc-400 hover:text-zinc-100"
                  }`}
                >
                  <ListChecks className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t("Từng bước", "Step-by-Step")}</span>
                </button>
                <button
                  type="button"
                  data-testid="exec-mode-batch"
                  aria-pressed={execMode === "batch"}
                  onClick={() => setExecMode("batch")}
                  className={`nodrag nopan inline-flex h-full cursor-pointer items-center gap-1.5 rounded-[3px] border px-2.5 transition-colors ${
                    execMode === "batch"
                      ? "border-zinc-500/70 bg-surface-3 font-semibold text-zinc-50"
                      : "border-transparent text-zinc-400 hover:text-zinc-100"
                  }`}
                >
                  <Zap className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t("Chạy 1 lần", "1-Click Batch")}</span>
                </button>
              </div>
            )}

            <span
              data-testid="exec-progress-count"
              className="font-mono text-[11px] font-medium tabular-nums text-zinc-400"
            >
              {completedStepsCount}/{resolvedSteps.length}
            </span>

            {embedded && !isDemoMode && !walletProvider && (
              <span
                data-testid="exec-sim-signer-badge"
                className="hidden items-center rounded-[3px] border border-border bg-surface-0 px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-zinc-400 sm:inline-flex"
              >
                {walletAddress
                  ? t("Chỉ đọc", "Watch-Only")
                  : t("Chưa nối ví", "No Wallet")}
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {canShowFlowGraph && (
              <button
                type="button"
                data-testid="exec-toggle-graph-btn"
                aria-pressed={showFlowGraph}
                onClick={() => setGraphToggleOverride(!showFlowGraph)}
                title={
                  showFlowGraph
                    ? t("Ẩn sơ đồ dòng tiền 2D", "Hide 2D cashflow graph")
                    : t("Hiện sơ đồ dòng tiền 2D", "Show 2D cashflow graph")
                }
                className={`nodrag nopan inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-[var(--radius-control)] border px-2.5 text-[11px] font-medium transition-colors ${
                  showFlowGraph
                    ? "border-accent/55 bg-accent/10 text-zinc-100 hover:border-accent/80"
                    : "border-border bg-surface-0 text-zinc-300 hover:border-zinc-600 hover:text-zinc-50"
                }`}
              >
                <GitBranch className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{t("Sơ đồ", "Graph")}</span>
              </button>
            )}

            <button
              type="button"
              data-testid="exec-simulate-all-btn"
              disabled={planChanged || runAllBusy || hasStepInFlight || (isDemoMode && allStepsExecuted) ||
                !resolvedSteps.some(({ step }) => canDryRun(stepStates[step.id]))}
              onClick={() => void handleSimulateAll()}
              className="nodrag nopan inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-[var(--radius-control)] border border-border bg-surface-0 px-2.5 text-[11px] font-medium text-zinc-200 transition-colors hover:border-zinc-600 hover:text-zinc-50 disabled:cursor-not-allowed disabled:opacity-45"
            >
              {runAllBusy ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-zinc-300" aria-hidden="true" />
              ) : (
                <FlaskConical className="h-3.5 w-3.5 text-zinc-400" aria-hidden="true" />
              )}
              <span>{t("Chạy thử", "Dry run")}</span>
            </button>

            {execMode === "batch" && !pipelineLocked && (
              <button
                type="button"
                data-testid="exec-run-batch-btn"
                disabled={
                  pipelineLocked || Boolean(livePlanIssue) || planChanged || hasPending || runAllBusy || hasStepInFlight ||
                  resolvedSteps.length === 0 ||
                  allStepsExecuted ||
                  hasDemoShortfall
                }
                title={
                  hasDemoShortfall
                    ? t(
                        `Thiếu $${formatExactUsdc(demoShortfallUsd)} trong Ví Demo — hãy bấm "Nạp lên" hoặc "Chạy theo khả dụng" ở thanh cảnh báo phía trên`,
                        `Short $${formatExactUsdc(demoShortfallUsd)} in Demo Wallet — click Top up or Run with available above`
                      )
                    : undefined
                }
                onClick={() => void handleRunBatch()}
                className={`nodrag nopan inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-[var(--radius-control)] px-3 text-xs font-semibold transition-colors disabled:cursor-not-allowed ${
                  allStepsExecuted
                    ? "border border-up/35 bg-up/10 text-up disabled:opacity-85"
                    : "bg-btn-primary text-btn-primary-fg hover:bg-btn-primary-hover disabled:border disabled:border-border/50 disabled:bg-surface-1/60 disabled:text-zinc-500 disabled:opacity-45 disabled:hover:bg-surface-1/60"
                }`}
              >
                {runAllBusy ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    <span>{t("Đang chạy...", "Running...")}</span>
                  </>
                ) : allStepsExecuted ? (
                  <>
                    <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>
                      {t(
                        `Hoàn tất ${resolvedSteps.length}/${resolvedSteps.length}`,
                        `Done ${resolvedSteps.length}/${resolvedSteps.length}`
                      )}
                    </span>
                  </>
                ) : (
                  <>
                    <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                    <span>
                      {completedStepsCount > 0
                        ? t(`Tiếp tục · còn ${resolvedSteps.length - completedStepsCount} bước`,
                            `Resume · ${resolvedSteps.length - completedStepsCount} left`)
                        : t(`Chạy ${resolvedSteps.length} bước`, `Run ${resolvedSteps.length} Steps`)}
                    </span>
                  </>
                )}
              </button>
            )}

            {(completedStepsCount > 0 ||
              activeRunId !== null ||
              Object.keys(stepStates).length > 0) && (
              <button
                type="button"
                onClick={handleResetProgress}
                data-testid="exec-reset-progress-btn"
                disabled={hasStepInFlight || runAllBusy}
                title={t("Đặt lại tiến độ. Số dư và tài sản đã ghi sổ được giữ nguyên.", "Reset progress. Booked wallet balances and positions are kept.")}
                className="nodrag nopan inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-[var(--radius-control)] border border-border bg-surface-0 text-zinc-400 transition-colors hover:border-border-focus hover:text-zinc-100"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}

            {onPopOutTab && (
              <button
                type="button"
                data-testid="exec-popout-tab-btn"
                onClick={onPopOutTab}
                title={t("Mở quy trình ra tab riêng", "Pop out to separate tab")}
                className="nodrag nopan inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface-0 px-2 text-[11px] font-medium text-zinc-300 transition-colors hover:border-zinc-600 hover:text-zinc-50"
              >
                <Layers className="h-3.5 w-3.5 text-zinc-400" aria-hidden="true" />
                <span className="hidden md:inline">
                  {t("Tách tab", "Pop out")}
                </span>
              </button>
            )}
          </div>
        </div>

        <div className="px-3.5 pb-1.5">
          <div className="overflow-hidden rounded-full border border-border/60 bg-surface-3">
            <progress
              data-testid="exec-pipeline-progress"
              className="daneon-progress block w-full bg-surface-3"
              style={{ height: 4 }}
              value={completedStepsCount}
              max={Math.max(resolvedSteps.length, 1)}
              aria-label={t(
                `Tiến độ quy trình: ${completedStepsCount}/${resolvedSteps.length} bước`,
                `Pipeline progress: ${completedStepsCount}/${resolvedSteps.length} steps`
              )}
            />
          </div>
        </div>
      </div>

      {pinnedPlan && (displayedSizesChanged || !allStepsExecuted) && (
        <p className="px-3.5 py-1 text-[11px] text-zinc-400" data-testid="exec-pinned-plan">
          {planChanged
            ? t("Các bước đã thay đổi. Đặt lại tiến độ để dùng kế hoạch mới. Số dư đã ghi sổ được giữ nguyên.",
                "Steps changed. Reset progress to use the new plan. Booked balances are kept.")
            : displayedSizesChanged
              ? t("Sơ đồ theo thông số hiện tại. Lệnh vẫn giữ khối lượng đã chốt. Đặt lại tiến độ để dùng thông số mới.",
                  "The graph follows current inputs. Orders keep the original sizes. Reset progress to apply new inputs.")
              : t("Phiên này giữ nguyên khối lượng lúc bắt đầu. Đặt lại tiến độ để đổi khối lượng.",
                  "Order sizes are fixed for this run. Reset progress to change them.")}
        </p>
      )}
      {isDemoMode && !allStepsExecuted && hasDemoShortfall && (
        <div
          data-testid="exec-demo-balance-guard"
          className="flex flex-wrap items-center justify-between gap-2 border-b border-border border-l-2 border-l-amber-400/70 bg-surface-2/80 px-3.5 py-2 text-[11px]"
        >
          <div className="flex min-w-0 items-center gap-2 text-zinc-200">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-400" aria-hidden="true" />
            <span>
              {(() => {
                if (demoFundingCheck.tokenShortfalls.length > 0) {
                  const primaryTs = demoFundingCheck.tokenShortfalls[0];
                  const reqQtyStr = formatAdaptiveQty(primaryTs.requiredQty);
                  const reqUsdRounded = Math.round(
                    primaryTs.requiredUsd
                  ).toLocaleString("en-US");
                  const needsPart =
                    demoFundingCheck.requiredUsdc >= 1
                      ? `${reqQtyStr} ${primaryTs.symbol} (~$${reqUsdRounded}) + $${formatExactUsdc(demoFundingCheck.requiredUsdc)} USDC`
                      : `${reqQtyStr} ${primaryTs.symbol} (~$${reqUsdRounded})`;
                  const shortTokens = demoFundingCheck.tokenShortfalls
                    .map(item => `${formatAdaptiveQty(Math.max(0, item.requiredQty - item.heldQty))} ${item.symbol}`);
                  if (demoFundingCheck.usdcShortfall > 0) shortTokens.push(`${formatExactUsdc(demoFundingCheck.usdcShortfall)} USDC`);
                  return t(
                    `Cần ${needsPart} · Thiếu ${shortTokens.join(" + ")}. USDC không tự đổi.`,
                    `Needs ${needsPart} · Short ${shortTokens.join(" + ")}. No automatic USDC swap.`
                  );
                }
                return t(
                  `Cần $${formatExactUsdc(demoFundingCheck.requiredUsdc)} USDC · Hiện có $${formatExactUsdc(demoFundingCheck.availableUsdc)} USDC (thiếu $${formatExactUsdc(demoShortfallUsd)} USDC)`,
                  `Needs $${formatExactUsdc(demoFundingCheck.requiredUsdc)} USDC · Available $${formatExactUsdc(demoFundingCheck.availableUsdc)} USDC (short $${formatExactUsdc(demoShortfallUsd)} USDC)`
                );
              })()}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {solDeficit > 0 && (
              <button type="button" data-testid="exec-fund-demo-sol"
                disabled={paperWallet.readOnly || runAllBusy || !fundingPool || fundingPool.priceUsd <= 0 || !!fundingPool.suspiciousFlags?.length}
                className="nodrag nopan inline-flex h-6 cursor-pointer items-center gap-1 rounded-[var(--radius-control)] bg-btn-primary px-2 text-[11px] font-semibold text-btn-primary-fg disabled:opacity-50"
                onClick={async () => {
                  const current = useWorkbenchStore.getState();
                  if (current.tradingMode !== "demo" || current.paperWallet !== paperWallet || !fundingPool) return;
                  const funded = depositDemoSol(current.paperWallet, solDeficit, fundingPool, getMintTickSnapshot(SOL_MINT));
                  if (funded === current.paperWallet) {
                    toast.error(t("Chưa có giá SOL hợp lệ.", "A valid SOL price is required."));
                    return;
                  }
                  if (!await setPaperWallet(funded, paperWallet)) {
                    toast.error(t("Không thể lưu ví Demo. Hãy tải lại trước khi nạp.", "Could not save the Demo wallet. Reload before depositing."));
                    return;
                  }
                  toast.success(t("Đã thêm vốn SOL ảo. USDC giữ nguyên.", "Demo SOL deposited. USDC unchanged."));
                }}>
                <PlusCircle className="h-3 w-3" aria-hidden="true" />
                {t(`Nạp ${formatAdaptiveQty(solDeficit)} SOL ảo`, `Deposit ${formatAdaptiveQty(solDeficit)} Demo SOL`)}
              </button>
            )}
            {demoFundingCheck.usdcShortfall > 0 && <button
              type="button"
              data-testid="exec-topup-demo-btn"
              disabled={paperWallet.readOnly || runAllBusy}
              onClick={async () => {
                if (!await topUpPaperWalletUsdc(suggestedTopUpTarget, paperWallet)) {
                  toast.error(t("Không thể lưu ví Demo. Hãy tải lại trước khi nạp.", "Could not save the Demo wallet. Reload before depositing."));
                  return;
                }
                toast.success(
                  t(
                    `Đã nạp số dư lên $${suggestedTopUpTarget.toLocaleString("en-US")} USDC`,
                    `Balance topped up to $${suggestedTopUpTarget.toLocaleString("en-US")} USDC`
                  ),
                  {
                    description: t(
                      "Vốn gốc cập nhật tương ứng — PnL giữ nguyên chính xác",
                      "Base deposit adjusted proportionally — PnL stays accurate"
                    ),
                  }
                );
              }}
              className="nodrag nopan inline-flex h-6 cursor-pointer items-center gap-1 rounded-[var(--radius-control)] bg-btn-primary px-2 text-[11px] font-semibold text-btn-primary-fg transition-colors hover:bg-btn-primary-hover"
            >
              <PlusCircle className="h-3 w-3" aria-hidden="true" />
              <span>
                {t(
                  `Nạp lên $${suggestedTopUpTarget.toLocaleString("en-US")} USDC`,
                  `Top up to $${suggestedTopUpTarget.toLocaleString("en-US")} USDC`
                )}
              </span>
            </button>}
            {!pinnedPlan && scalableAvailableDemoUsd >= 10 && (
              <button
                type="button"
                data-testid="exec-scale-demo-btn"
                disabled={runAllBusy}
                onClick={() => {
                  setExecMode("batch");
                  void handleRunBatch({ scaleToAvailableDemo: true });
                }}
                className="nodrag nopan inline-flex h-6 cursor-pointer items-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface-0 px-2 text-[11px] font-medium text-zinc-200 transition-colors hover:border-zinc-600 hover:text-zinc-50"
              >
                <Zap className="h-3 w-3 text-zinc-400" aria-hidden="true" />
                <span>
                  {t(
                    `Chạy theo $${Math.floor(scalableAvailableDemoUsd).toLocaleString("en-US")} khả dụng`,
                    `Run with $${Math.floor(scalableAvailableDemoUsd).toLocaleString("en-US")} avail.`
                  )}
                </span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Safety Gate Halted Banner */}
      {halt && (
        <div
          role="alert"
          data-testid="exec-safety-halt-banner"
          className="flex flex-wrap items-center justify-between gap-2 border-b border-down/30 bg-down/[0.08] px-3.5 py-2 text-[11px] text-red-200"
        >
          <div className="flex min-w-0 items-center gap-2">
            <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-down" aria-hidden="true" />
            <span>{halt.reason}</span>
          </div>
          {isDemoMode && !planChanged && halt.dangerStepId &&
            stepStates[halt.dangerStepId]?.status === "blocked" &&
            stepStates[halt.dangerStepId]?.response?.auditVerdict?.level === "danger" && (
            <button
              type="button"
              onClick={() => {
                setAcknowledgedAuditId(halt.dangerStepId ?? null);
                setHalt(null);
              }}
              className="nodrag nopan shrink-0 rounded-[var(--radius-control)] border border-down/40 bg-surface-0 px-2 py-0.5 text-[10.5px] font-medium text-red-200 hover:bg-down/15"
            >
              {t("Tôi hiểu rủi ro, mở khóa thủ công", "Acknowledge risk & unlock")}
            </button>
          )}
        </div>
      )}

      {/* Pipeline Completed Summary Banner */}
      {allStepsExecuted && !planChanged && (
        <div
          data-testid="exec-completed-banner"
          className="flex flex-wrap items-center justify-between gap-2 border-b border-border border-l-2 border-l-up bg-surface-2/80 px-3.5 py-2 text-[11px] text-zinc-200"
        >
          <div className="flex items-center gap-2 font-medium">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-up" aria-hidden="true" />
            <span>
              {isDemoMode
                ? t(
                    `Hoàn tất ${resolvedSteps.length}/${resolvedSteps.length} bước · Trình theo dõi chiến lược trong Danh mục đã cập nhật.`,
                    `Completed ${resolvedSteps.length}/${resolvedSteps.length} steps · Portfolio strategy tracker updated.`
                  )
                : t(
                    `Đã xử lý ${resolvedSteps.length}/${resolvedSteps.length} bước · Mở liên kết giao thức để hoàn tất các bước ngoài ví.`,
                    `Processed ${resolvedSteps.length}/${resolvedSteps.length} steps · Open protocol links to finalize external legs.`
                  )}
            </span>
          </div>
          {onOpenPortfolio && (
            <button
              type="button"
              data-testid="exec-open-portfolio-btn"
              onClick={onOpenPortfolio}
              className="nodrag nopan inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface-0 px-2.5 text-[11px] font-medium text-zinc-200 hover:border-zinc-600 hover:text-zinc-50"
            >
              <span>{t("Theo dõi trong Danh mục →", "Track in Portfolio →")}</span>
            </button>
          )}
        </div>
      )}

      {/* Pinned 2D Cashflow Graph (stays fixed while scrolling step cards below) */}
      {showFlowGraph && (
        <div
          data-testid="exec-pinned-graph-region"
          className="shrink-0 border-b border-border/80 bg-surface-0 px-3.5 pt-2.5 pb-2"
        >
          <StrategyFlowGraph
            graph={displayGraph}
            stepStatusById={graphStepStatusById}
            hoveredStepId={hoveredStepId}
            focusedStepId={focusedStepId}
            locale={locale}
            expanded={graphExpanded}
            pinned
            onToggleExpanded={() => setGraphExpanded((prev) => !prev)}
            onHoverStep={setHoveredStepId}
            onSelectStep={handleSelectGraphStep}
            onHideGraph={() => setGraphToggleOverride(false)}
          />
        </div>
      )}

      {/* Independently Scrollable Step Cards List */}
      <div
        data-testid="exec-steps-scroll-region"
        className="daneon-scroll min-h-0 flex-1 overflow-y-auto px-3.5 py-3 pb-20"
      >
        <ol role="list" data-testid="exec-flowchart-list" className="m-0 list-none p-0">
        {resolvedSteps.map(({ step, live }, stepIdx) => {
          const displayNum = step.stepNumber;
          const isLastStep = stepIdx === resolvedSteps.length - 1;
          const isActiveNext = stepIdx === firstNonExecutedIdx;
          const state = stepStates[step.id] ?? { status: "idle" as StepRunStatus };
          const res = state.response;
          const isRunning =
            state.status === "running" ||
            Boolean(state.executing || state.simulating);
          const {
            isAuditStep, isExternalManualStep, isReserveStep, stepLockReason, canPreview, tokenQty, preview,
          } = stepPreviews[stepIdx];
          const externalProtocolBadge = isExternalManualStep
            ? step.deepLinkLabel && step.deepLinkLabel !== "USDC"
              ? step.deepLinkLabel
              : /\bdrift\b/i.test(
                    `${step.titleVi} ${step.titleEn} ${step.subtitleVi} ${step.subtitleEn} ${step.deepLinkUrl}`
                  )
                ? "Drift"
                : "Marginfi"
            : null;
          const isKaminoSupplyStep = step.actionKind === "kamino-supply";
          const isKaminoRepayStep = step.actionKind === "kamino-repay";
          const isKaminoBorrowStep = isKaminoBorrowAction(step);
          const isLpStep = step.actionKind === "lp-deposit";
          const isLpWithdrawStep = step.actionKind === "lp-withdraw";
          const isUnstakeStep = step.actionKind === "unstake";

          // Build exact specific warning detail for audit caution/danger alerts
          const auditFlaggedBanner = (() => {
            if (!isAuditStep || !res?.auditVerdict) return null;
            if (res.auditVerdict.level === "safe") return null;
            const flagged = res.auditVerdict.checks.filter(
              (c) => c.status === "fail" || c.status === "warn"
            );
            if (flagged.length === 0) return null;
            const details = flagged
              .slice(0, 2)
              .map((c) => `${isVi ? c.labelVi : c.labelEn}: ${isVi ? c.detailVi : c.detailEn}`)
              .join(" · ");
            return isVi
              ? `${res.auditVerdict.level === "danger" ? "Rủi ro nghiêm trọng" : "Cẩn trọng"}: ${details}`
              : `${res.auditVerdict.level === "danger" ? "High Risk" : "Caution"}: ${details}`;
          })();

          const effectiveWarning =
            auditFlaggedBanner ??
            (res ? (isVi ? res.warningVi : res.warningEn) : null);
          const isHighImpact =
            !isAuditStep &&
            typeof res?.priceImpactPct === "number" &&
            res.priceImpactPct >= 10;

          const upstreamStepIdx = step.dependsOnStepId
            ? resolvedSteps.findIndex((e) => e.step.id === step.dependsOnStepId)
            : -1;
          const upstreamEntry =
            upstreamStepIdx >= 0 ? resolvedSteps[upstreamStepIdx] : null;
          const upstreamState = upstreamEntry
            ? stepStates[upstreamEntry.step.id]
            : undefined;

          const amtDisplay = formatStepAmountDisplay(step, live);
          const collateralSym =
            live.collateralSymbol ?? step.collateralSymbol ?? step.inputSymbol;
          const safeOutSymbol =
            (isKaminoBorrowStep || step.actionKind === "stake") &&
            step.outputSymbol.trim().toUpperCase() ===
              step.inputSymbol.trim().toUpperCase()
              ? step.protocol === "jito"
                ? "jitoSOL"
                : "USDC"
              : step.outputSymbol;
          const hasSwapPrepFeedingLp =
            isLpStep &&
            resolvedSteps.some(
              (e) => e.step.feedsLpStepId === step.id && e.step.protocol === "jupiter"
            );
          const lpUsesUpstreamJitoLst =
            isLpStep &&
            step.fundingSource === "prior-step" &&
            !hasSwapPrepFeedingLp &&
            upstreamEntry?.step.protocol === "jito" &&
            upstreamEntry.step.actionKind !== "unstake" &&
            Boolean(upstreamEntry.step.outputSymbol.trim());
          const lpPrepEntryForSym = isLpStep
            ? resolvedSteps.find(
                (e) => e.step.feedsLpStepId === step.id && e.step.protocol === "jupiter"
              )
            : null;
          const lpResolvedPair = resolveLpDisplayPairSymbols({
            inputSymbol: step.inputSymbol,
            secondaryInputSymbol: step.secondaryInputSymbol,
            outputSymbol: step.outputSymbol,
            fallbackBaseSymbol: config.baseSymbol || resolvedPool.baseSymbol,
            upstreamBaseSymbol: lpUsesUpstreamJitoLst
              ? upstreamEntry!.step.outputSymbol
              : lpPrepEntryForSym?.step.outputSymbol,
          });
          const lpPrimarySym = lpResolvedPair.primarySym;
          const lpSecondarySym = lpResolvedPair.secondarySym;
          const rangeTagCompact = formatRangeCompact(live);

          // Step 2 -> Step 3 live jitoSOL output consistency
          const upstreamJitoOutUi =
            isKaminoBorrowStep &&
            upstreamEntry?.step.protocol === "jito" &&
            typeof upstreamState?.response?.outAmountUi === "number" &&
            upstreamState.response.outAmountUi > 0
              ? upstreamState.response.outAmountUi
              : null;
          // Step 5 residual idle asset sub-note (accurately distinguishes SOL vs USDC idle!)
          const availableBorrowedForLp = Math.max(
            0,
            kaminoBorrowStepUsd - nonLpBorrowedOtherUsd
          );
          const prepEntryForLp = isLpStep
            ? (resolvedSteps.find(
                (e) =>
                  e.step.feedsLpStepId === step.id && e.step.protocol === "jupiter"
              ) ??
                (upstreamEntry?.step.protocol === "jupiter"
                  ? upstreamEntry
                  : null))
            : null;
          const lpCardPairing = isLpStep
            ? computeLpPairingBreakdown({
                lpPrincipalUsd: live.amountUsd,
                swappedBaseUsd: prepEntryForLp?.live.amountUsd ?? 0,
                totalBudgetUsd:
                  step.fundingSource === "borrowed"
                    ? availableBorrowedForLp
                    : undefined,
                baseSymbol: lpPrimarySym,
                quoteSymbol: lpSecondarySym,
                rangePct: live.rangePct,
                lowerRangePct: live.lowerRangePct,
                upperRangePct: live.upperRangePct,
                explicitBaseUsedUsd: live.lpBaseUsedUsd,
                explicitQuoteUsedUsd: live.lpQuoteUsedUsd,
                explicitResidualBaseUsd: live.residualBaseUsd,
                explicitResidualQuoteUsd: live.residualQuoteUsd,
              })
            : null;
          const lpResidualBorrowedUsd = lpCardPairing?.idleUsd ?? 0;
          const lpResidualIdleSymbol = lpCardPairing?.idleSymbol ?? null;

          const isSubmittedPending = state.status === "submitted";
          const auditVerdictLevel = res?.auditVerdict?.level ?? null;
          const isAuditCaution = isAuditStep && auditVerdictLevel === "caution";
          const auditVerdictPillText =
            auditVerdictLevel === "danger"
              ? t("Rủi ro", "Risk")
              : auditVerdictLevel === "caution"
                ? t("Cẩn trọng", "Caution")
                : t("An toàn", "Safe");
          const receiptIsCompactPositive =
            (state.status === "executed" || state.status === "ok") &&
            !(isAuditStep && auditVerdictLevel === "danger");
          const receiptPillClass = isSubmittedPending
            ? "rounded-[3px] border border-amber-400/40 bg-amber-500/15 px-1.5 py-0.5 text-amber-200"
            : state.status === "warn"
              ? "rounded-[3px] border border-amber-400/35 bg-amber-400/10 px-1.5 py-0.5 text-amber-300"
              : "rounded-[3px] border border-down/35 bg-down/10 px-1.5 py-0.5 text-down";
          const receiptPillLabel =
            state.status === "executed"
              ? isReserveStep
                ? t("Đã giữ dự phòng", "Reserved")
                : isAuditStep && res?.auditVerdict
                  ? auditVerdictPillText
                  : t("Đã thực thi", "Executed")
              : isSubmittedPending
                ? t("Đã gửi · Chờ xác nhận", "Submitted · Pending")
                : state.status === "ok"
                  ? step.protocol === "jupiter"
                    ? t("Tuyến Jupiter hợp lệ", "Jupiter Route Verified")
                    : isAuditStep && res?.auditVerdict
                      ? auditVerdictPillText
                      : isReserveStep
                        ? t("Dự phòng USDC", "USDC Reserve")
                        : t("Hợp lệ", "Verified")
                  : state.status === "warn"
                    ? isExternalManualStep
                      ? t("Thủ công ngoài app", "Manual External")
                      : isAuditStep && res?.auditVerdict
                        ? auditVerdictPillText
                        : isHighImpact &&
                            res?.priceImpactPct !== null &&
                            res?.priceImpactPct !== undefined
                          ? t(
                              `⚠ Trượt giá ${res.priceImpactPct.toFixed(1)}%`,
                              `⚠ ${res.priceImpactPct.toFixed(1)}% Impact`
                            )
                          : t("⚠ Lưu ý", "⚠ Notice")
                    : state.status === "blocked"
                      ? isAuditStep
                        ? t("Rủi ro", "Risk")
                        : t("✗ Bị chặn an toàn", "✗ Safety Blocked")
                      : t("✗ Lỗi mô phỏng", "✗ Error");

          const receipt = planChanged ? undefined : state.demoReceipt ?? (preview?.ok ? preview.receipt : undefined);
          const stepShortfallReason = ((): string | null => {
            if (!canPreview || preview?.ok || isLpWithdrawStep) return null;
            // A stale simulation may be retried. Only an observed wallet deficit
            // should disable the button that requests a fresh quote.
            const requiredUsdcForStep =
              step.inputMint === USDC_MINT && tokenQty && tokenQty > 0
                ? tokenQty
                : live.amountUsd;
            if (step.inputMint === USDC_MINT && !isLpStep && !isKaminoBorrowStep && requiredUsdcForStep > paperWallet.usdcBalance) {
              const missing = formatExactUsdc(requiredUsdcForStep - paperWallet.usdcBalance);
              return t(`Thiếu ${missing} USDC`, `Need ${missing} more USDC`);
            }
            if (step.inputMint !== USDC_MINT && !isLpStep && tokenQty && tokenQty > 0) {
              const available = paperWallet.positions[step.inputMint]?.amount ?? 0;
              if (available < tokenQty) {
                const missing = formatAdaptiveQty(tokenQty - available);
                return t(`Thiếu ${missing} ${step.inputSymbol}`, `Need ${missing} more ${step.inputSymbol}`);
              }
            }
            return null;
          })();
          const stepInsufficientBalance = Boolean(stepShortfallReason);
          const effectiveLockReason = stepLockReason ?? stepShortfallReason;

          const amtRoundedStr = amtDisplay.usdRoundedStr;
          const stepExecButtonLabel = (() => {
            if (pipelineLocked) return t("Chỉ mô phỏng", "Simulation only");
            if (isSubmittedPending) {
              return t("Chờ xác nhận", "Pending Finality");
            }
            if (amtDisplay.isZero) {
              return t("Bỏ qua ($0)", "Skip ($0)");
            }
            if (isExternalManualStep) {
              return t(
                `Mở ${externalProtocolBadge ?? "dApp"}`,
                `Open ${externalProtocolBadge ?? "dApp"}`
              );
            }
            if (isReserveStep) {
              return state.status === "executed"
                ? t("Đã giữ dự phòng", "Reserved")
                : t(`Giữ $${amtRoundedStr}`, `Hold $${amtRoundedStr}`);
            }
            if (state.status === "executed") {
              return t("Đã chạy", "Done");
            }
            if (isAuditStep) {
              return t("Kiểm tra", "Verify");
            }
            if (step.protocol === "jito") {
              if (isUnstakeStep) {
                return `Unstake ${amtDisplay.ctaAmountText}`;
              }
              return `Stake ${amtDisplay.ctaAmountText}`;
            }
            if (step.protocol === "jupiter") {
              const inStable = isStableSymbol(step.inputSymbol);
              const outStable = isStableSymbol(step.outputSymbol);
              if (step.actionKind === "sell" || (!inStable && outStable)) {
                return t(
                  `Bán ${amtDisplay.ctaAmountText}`,
                  `Sell ${amtDisplay.ctaAmountText}`
                );
              }
              if (inStable && !outStable) {
                return t(
                  `Mua ${amtDisplay.ctaAmountText}`,
                  `Buy ${amtDisplay.ctaAmountText}`
                );
              }
              return t(
                `Đổi ${amtDisplay.ctaAmountText}`,
                `Swap ${amtDisplay.ctaAmountText}`
              );
            }
            if (isKaminoSupplyStep) {
              return t(
                `Gửi ${amtDisplay.ctaAmountText}`,
                `Supply ${amtDisplay.ctaAmountText}`
              );
            }
            if (isKaminoRepayStep) {
              return t(
                `Trả nợ ${amtDisplay.ctaAmountText}`,
                `Repay ${amtDisplay.ctaAmountText}`
              );
            }
            if (isKaminoBorrowStep) {
              return t(`Vay $${amtRoundedStr}`, `Borrow $${amtRoundedStr}`);
            }
            if (step.protocol === "kamino" && isLpWithdrawStep) {
              return t(
                `Rút ${amtDisplay.ctaAmountText}`,
                `Withdraw ${amtDisplay.ctaAmountText}`
              );
            }
            if (isLpWithdrawStep) {
              return t("Rút LP", "Withdraw LP");
            }
            if (isLpStep) {
              const rangeSuffix = rangeTagCompact ? ` ${rangeTagCompact}` : "";
              return t(`Nạp LP${rangeSuffix}`, `Deposit LP${rangeSuffix}`);
            }
            return t(
              `Thực thi ${PROTOCOL_SHORT_BADGE_LABELS[step.protocol]}`,
              `Run ${PROTOCOL_SHORT_BADGE_LABELS[step.protocol]}`
            );
          })();

          const hasTechnicalDetails = Boolean(
            res &&
              !isReserveStep &&
              !isExternalManualStep &&
              (res.slot !== null ||
                res.unitsConsumed !== null ||
                res.verifiedProgramId ||
                res.programsInvoked.length > 0 ||
                res.logs.length > 0 ||
                res.auditVerdict)
          );
          const isMenuOpen = openMenuStepId === step.id;

          const allActiveSteps = resolvedSteps.map((e) => e.step);
          const prevEdgeKind: StepEdgeKind | null =
            stepIdx > 0
              ? classifyStepEdge(
                  resolvedSteps[stepIdx - 1].step,
                  step,
                  allActiveSteps
                )
              : null;
          const nextEntry = !isLastStep ? resolvedSteps[stepIdx + 1] : null;
          const nextStepState = nextEntry ? stepStates[nextEntry.step.id] : undefined;
          const outEdgeKind: StepEdgeKind | null = nextEntry
            ? classifyStepEdge(step, nextEntry.step, allActiveSteps)
            : null;
          const isParallelOutEdge = outEdgeKind === "parallel-branch";
          const isConditionalOutEdge = outEdgeKind === "conditional-exit";
          const isParallelPrevEdge =
            prevEdgeKind === "parallel-branch" ||
            prevEdgeKind === "conditional-exit";

          // Clean neutral obsidian connectors (NO neon green connector lines or green slop!)
          const prevStepStatus =
            stepIdx > 0
              ? (stepStates[resolvedSteps[stepIdx - 1].step.id]?.status ?? "idle")
              : "idle";
          const prevIsRunning =
            stepIdx > 0 &&
            (prevStepStatus === "running" ||
              Boolean(
                stepStates[resolvedSteps[stepIdx - 1].step.id]?.executing ||
                  stepStates[resolvedSteps[stepIdx - 1].step.id]?.simulating
              ));
          const prevConnectorClass = isParallelPrevEdge
            ? "border-l border-dashed border-zinc-800 bg-transparent"
            : prevStepStatus === "executed"
              ? "bg-zinc-700"
              : prevIsRunning
                ? "daneon-connector-active"
                : prevStepStatus === "blocked" || prevStepStatus === "error"
                  ? "bg-down/70"
                  : "border-l border-dashed border-zinc-700 bg-transparent";
          const outConnectorClass =
            isParallelOutEdge || isConditionalOutEdge
              ? "border-l border-dashed border-zinc-800 bg-transparent"
              : state.status === "executed"
                ? "bg-zinc-700"
                : isRunning
                  ? "daneon-connector-active"
                  : state.status === "blocked" || state.status === "error"
                    ? "bg-down/70"
                    : "border-l border-dashed border-zinc-700 bg-transparent";
          const outChevronClass =
            state.status === "executed"
              ? "text-zinc-500"
              : isRunning
                ? "text-zinc-200"
                : state.status === "blocked" || state.status === "error"
                  ? "text-down"
                  : "text-zinc-600";
          const handoffPillClass =
            isRunning
              ? "border-zinc-500 bg-surface-2 text-zinc-100"
              : "border-border bg-surface-0 text-zinc-400";

          // ONLY ONE subtle emerald cue on executed steps: the left spine ✓ circle!
          const nodeBadgeClass =
            state.status === "executed"
              ? "border-up/45 bg-up/10 text-up"
              : isSubmittedPending
                ? "border-amber-400/55 bg-amber-500/15 text-amber-300"
                : state.status === "blocked" || state.status === "error"
                  ? "border-down/50 bg-down/12 text-down"
                  : isRunning
                    ? "border-btn-primary bg-btn-primary text-btn-primary-fg"
                    : isActiveNext && !effectiveLockReason
                      ? "border-btn-primary bg-btn-primary text-btn-primary-fg"
                      : isActiveNext && stepShortfallReason
                        ? "border-amber-400/50 bg-amber-400/10 text-amber-300"
                        : "border-border bg-surface-2 text-zinc-500";

          // Executed card: clean neutral obsidian (NO green border/background wash!)
          const cardSurfaceClass =
            state.status === "executed"
              ? "border-border bg-surface-0/60"
              : isSubmittedPending
                ? "border-amber-400/40 bg-amber-500/[0.04]"
                : state.status === "blocked"
                  ? "border-down/35 bg-down/[0.04]"
                  : isActiveNext && !effectiveLockReason
                    ? "border-zinc-500/70 bg-surface-0"
                    : "border-border bg-surface-0/70 hover:border-zinc-700";

          // Executed re-run button: quiet neutral outline (NO green border/tint!)
          const ctaButtonClass =
            state.status === "executed"
              ? "border border-border bg-surface-2 font-medium text-zinc-300 hover:bg-surface-3 hover:text-zinc-100"
              : isActiveNext && !effectiveLockReason
                ? "bg-btn-primary font-semibold text-btn-primary-fg hover:bg-btn-primary-hover"
                : "border border-zinc-700 bg-surface-2 font-medium text-zinc-200 hover:border-zinc-500 hover:bg-surface-3 hover:text-zinc-50";

          const edgeHandoffLabel =
            nextEntry && outEdgeKind
              ? buildEdgeHandoffLabel({
                  edgeKind: outEdgeKind,
                  currStep: step,
                  currLive: live,
                  currState: state,
                  nextStep: nextEntry.step,
                  nextLive: nextEntry.live,
                  nextState: nextStepState,
                  availableBorrowedForLpUsd: availableBorrowedForLp,
                  nextDisplayNum: displayNum + 1,
                  isVi,
                })
              : "";

          const titleText = isVi
            ? (live.titleVi ?? step.titleVi)
            : (live.titleEn ?? step.titleEn);
          const protocolBadge = externalProtocolBadge ?? PROTOCOL_SHORT_BADGE_LABELS[step.protocol];
          const showProtocol = !isAuditStep && protocolBadge &&
            !titleText.toLowerCase().includes(protocolBadge.toLowerCase());
          const subtitleText = isVi
            ? (live.subtitleVi ?? step.subtitleVi)
            : (live.subtitleEn ?? step.subtitleEn);

          const safeStepDeepLinkUrl = safeExternalHttpUrl(
            res?.deepLinkUrl || step.deepLinkUrl
          );
          const safeSolscanUrl = safeExternalHttpUrl(res?.solscanUrl);
          const showExternalLink =
            isExternalManualStep && Boolean(safeStepDeepLinkUrl) &&
            (state.status !== "idle" || Boolean(effectiveWarning));
          const hasBannerAlertOrError = Boolean(state.error || effectiveWarning);
          const showExecutionBanner = Boolean(
            hasBannerAlertOrError ||
              state.txSignature ||
              showExternalLink ||
              (state.executedSummaryVi && state.status !== "executed")
          );

          const matchingSpecStep =
            linkedGenUiNode?.genUiApp?.executionSteps?.find(
              (s) => s.id === step.id
            );
          const stepInspectTarget: PinnedGenUiTarget | null =
            inspect && !isAuditStep
              ? {
                  id: `step:${step.id}`,
                  kind: "execution-step",
                  stepId: step.id,
                  label: titleText,
                  shortTypeLabel: t("Bước thực thi", "Execution Step"),
                  formula: matchingSpecStep?.amountFormula ?? step.amountFormula,
                  currentValueText: amtDisplay.isTokenNative
                    ? amtDisplay.metricPrimaryText
                    : `$${amtRoundedStr}`,
                  contextSnippet: JSON.stringify(
                    matchingSpecStep ?? {
                      id: step.id,
                      protocol: step.protocol,
                      actionKind: step.actionKind,
                      title: titleText,
                      inputSymbol: step.inputSymbol,
                      outputSymbol: step.outputSymbol,
                      amountUsd: live.amountUsd,
                    }
                  ).slice(0, 1100),
                }
              : null;

          const jitoStake = step.protocol === "jito" && step.actionKind === "stake" &&
            step.outputMint === JITOSOL_SOLANA_MINT;
          const jitoCollateral = isKaminoBorrowStep && step.inputMint === JITOSOL_SOLANA_MINT &&
            collateralSym.trim().toUpperCase() === "JITOSOL";
          const expectedBalanceDelta = computeExpectedStepBalanceDelta({
            step,
            live,
            simResponse: planChanged || (preview && !preview.ok) || !res?.ok ? undefined : res,
            inputPriceUsd: jitoCollateral ? jitoReference?.priceUsd ?? 0 :
              resolveSpotPriceUsd(step.inputMint, step.inputSymbol),
            outputPriceUsd: jitoStake ? jitoReference?.priceUsd ?? 0 :
              resolveSpotPriceUsd(step.outputMint, safeOutSymbol),
            collateralPriceUsd: jitoCollateral ? jitoReference?.priceUsd ?? 0 :
              resolveSpotPriceUsd(step.inputMint, collateralSym),
            lpBasePriceUsd: resolveSpotPriceUsd(
              step.inputMint && step.inputMint !== USDC_MINT ? step.inputMint : config.baseMint,
              lpPrimarySym
            ),
            lpPrimarySym,
            lpSecondarySym,
            lpBaseUsedUsd: lpCardPairing?.usedBaseUsd,
            lpQuoteUsedUsd: lpCardPairing?.usedQuoteUsd,
            rangeTag: rangeTagCompact ?? undefined,
            protocolLabel:
              externalProtocolBadge ??
              PROTOCOL_SHORT_BADGE_LABELS[step.protocol] ??
              "Kamino",
            upstreamJitoOutUi,
            isAuditStep,
            isReserveStep,
            isKaminoSupplyStep,
            isKaminoBorrowStep,
            isKaminoRepayStep,
            isLpStep,
            isLpWithdrawStep,
            isUnstakeStep,
            isExternalManualStep,
            isVi,
          });
          const deltaToneClass = (tone: ExpectedDeltaTone): string =>
            tone === "out"
              ? "border-down/25 bg-down/[0.08] text-red-200/95"
              : tone === "in"
                ? "border-up/25 bg-up/[0.08] text-emerald-200/95"
                : tone === "debt"
                  ? "border-amber-400/30 bg-amber-400/[0.08] text-amber-200/95"
                  : "border-border/70 bg-surface-1/80 text-zinc-300";

          const isGraphFocused = focusedStepId === step.id;
          const isGraphHovered = hoveredStepId === step.id;

          const stepCardSection = (
            <section
              className={`min-w-0 flex-1 rounded-[var(--radius-panel)] border px-3 py-2.5 transition-all ${
                isGraphFocused
                  ? "border-sky-400/70 bg-surface-2/80 ring-1 ring-sky-400/70"
                  : isGraphHovered
                    ? `${cardSurfaceClass} border-sky-400/45 ring-1 ring-sky-400/35`
                    : cardSurfaceClass
              }`}
            >
                  {/* Row 1: Action Title, Badges & Subtitle | Right Scan Metric */}
                  <div className="flex flex-col gap-1.5 @[680px]:flex-row @[680px]:items-start @[680px]:justify-between @[680px]:gap-4">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
                        <h3 className="min-w-0 break-words text-[13px] font-semibold leading-snug text-zinc-100">
                          {titleText}
                        </h3>
                        {showProtocol && (
                          <span className="shrink-0 whitespace-nowrap text-xs font-normal text-zinc-400">
                            · {protocolBadge}
                          </span>
                        )}
                      </div>
                      {subtitleText && (
                        <p className="mt-0.5 break-words text-[11px] leading-snug text-zinc-400">
                          {subtitleText}
                        </p>
                      )}
                    </div>

                    {/* The signed deltas below own the token quantities. Keep only extra context here. */}
                    {(isAuditStep ? res?.auditVerdict : isExternalManualStep || res?.priceImpactPct != null ||
                      (amtDisplay.isTokenNative && amtDisplay.metricUsdApproxText) || isLpStep) && (
                      <div className="min-w-0 max-w-full text-left font-mono tabular-nums @[680px]:max-w-[48%] @[680px]:shrink-0 @[680px]:text-right">
                        {isAuditStep && res?.auditVerdict ? (
                          <span
                            className={`font-sans text-xs font-medium ${
                              res.auditVerdict.level === "danger"
                                ? "text-down"
                                : res.auditVerdict.level === "caution"
                                  ? "text-amber-300"
                                  : "text-up"
                            }`}
                          >
                            {res.auditVerdict.level === "danger"
                              ? (() => {
                                  const n = Math.max(1, res.auditVerdict.failedCount);
                                  return t(
                                    `${n} rủi ro`,
                                    `${n} ${n === 1 ? "risk" : "risks"}`
                                  );
                                })()
                              : res.auditVerdict.level === "caution"
                                ? (() => {
                                    const n = Math.max(1, res.auditVerdict.warnCount);
                                    return t(
                                      `${n} lưu ý`,
                                      `${n} ${n === 1 ? "caution" : "cautions"}`
                                    );
                                  })()
                                : t("Không có cảnh báo", "No alerts")}
                          </span>
                        ) : (
                          <div className="flex flex-wrap items-baseline gap-2 text-[11px] text-zinc-400">
                            {isExternalManualStep && (
                              <span className="font-sans text-amber-300">{t("Thực thi thủ công bên ngoài", "Manual external dApp")}</span>
                            )}
                            {amtDisplay.isTokenNative && amtDisplay.metricUsdApproxText
                              ? <span>{amtDisplay.metricUsdApproxText}</span>
                              : isLpStep && !amtDisplay.isZero && !receipt && <span>${amtRoundedStr}</span>}
                            {res?.priceImpactPct != null && (
                              <span className={res.priceImpactPct >= 10 ? "text-down" : res.priceImpactPct >= 2 ? "text-amber-300" : "text-zinc-300"}>
                                {t("Tác động giá", "Impact")} {res.priceImpactPct.toFixed(2)}%
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Expected Post-TX Balance Delta Strip (-X asset / +Y asset) */}
                  <div
                    data-testid={`exec-step-delta-${displayNum}`}
                    className="mt-2 flex flex-wrap items-center gap-1.5 text-xs"
                  >
                    {!isAuditStep && (
                      <span className="shrink-0 font-sans text-[11px] text-zinc-400">
                        {state.demoReceipt && !planChanged ? t("Đã ghi sổ", "Booked") :
                          receipt || expectedBalanceDelta.isSimulated ? t("Mô phỏng", "Simulated") :
                          jitoReference && (jitoStake || (jitoCollateral && !upstreamJitoOutUi)) ?
                            <span title={`CoinGecko · ${jitoReference.dexName} · 1 jitoSOL ≈ $${jitoReference.priceUsd.toFixed(4)}`}>
                              {t("Ước tính theo giá pool", "Est. at pool price")}
                            </span> : t("Dự kiến", "Estimated")}
                      </span>
                    )}
                    {(receipt ? demoReceiptChips(receipt, isVi) : expectedBalanceDelta.chips).map((chip, chipIdx) => (
                      <span
                        key={`${step.id}-delta-${chipIdx}`}
                        className={isAuditStep ? "text-[11px] text-zinc-400" : `min-w-0 break-words rounded border px-2 py-1 font-mono font-medium tabular-nums ${deltaToneClass(chip.tone)}`}
                      >
                        {chip.text}
                      </span>
                    ))}
                    {receipt?.model && (
                      <span className="basis-full text-[11px] text-zinc-400">
                        {receipt.model === "lp-inventory"
                          ? t("LP Demo giữ nguyên cặp đã nạp, chưa tính tái cân bằng và phí.",
                              "Demo LP tracks deposited tokens only. No rebalancing or fees.")
                          : t("Demo chỉ tính gốc, mở khóa theo tỷ lệ trả nợ. Chưa tính lãi.",
                              "Demo tracks principal only. Proportional unlock, no interest.")}
                        {receipt.lpScale !== undefined && receipt.lpScale < 1 &&
                          t(" Đã giảm cả hai phần theo lượng swap nhận được.", " Both legs reduced to match swap proceeds.")}
                      </span>
                    )}
                    {preview && !preview.ok && !state.error && (
                      <span className="basis-full text-[11px] text-amber-400">{t(preview.vi, preview.en)}</span>
                    )}
                  </div>

                  {/* Row 2: 1 Primary CTA Button + Compact "⋯" Overflow Menu + Status Pill */}
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        data-testid={`exec-run-step-${displayNum}`}
                        disabled={
                          isRunning ||
                          runAllBusy ||
                          isSubmittedPending ||
                          (isDemoMode && state.status === "executed") ||
                          stepInsufficientBalance ||
                          Boolean(stepLockReason)
                        }
                        title={
                          isSubmittedPending
                            ? t(
                                "Giao dịch đã được gửi. Xem trạng thái trên Solscan.",
                                "Transaction submitted. Check its status on Solscan."
                              )
                            : stepLockReason ??
                              (stepShortfallReason
                                ? t(
                                    `${stepShortfallReason} — hãy bấm Nạp lên ở thanh cảnh báo phía trên`,
                                    `${stepShortfallReason} — top up using the banner above`
                                  )
                                : undefined)
                        }
                        onClick={() => {
                          void executeSingleStep(step, live, {
                            modeForRun: execMode,
                          });
                        }}
                        className={`nodrag nopan inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-[var(--radius-control)] px-2.5 text-xs transition-colors disabled:cursor-not-allowed disabled:border disabled:border-border/50 disabled:bg-surface-1/60 disabled:text-zinc-500 disabled:opacity-45 disabled:hover:bg-surface-1/60 ${ctaButtonClass}`}
                      >
                        {isRunning ? (
                          <>
                            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                            <span>{t("Đang chạy...", "Running...")}</span>
                          </>
                        ) : isSubmittedPending ? (
                          <>
                            <Clock className="h-3 w-3" aria-hidden="true" />
                            <span>{stepExecButtonLabel}</span>
                          </>
                        ) : effectiveLockReason ? (
                          <>
                            <Lock className="h-3 w-3" aria-hidden="true" />
                            <span>{stepExecButtonLabel}</span>
                          </>
                        ) : (
                          <>
                            {state.status === "executed" ? (
                              <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                            ) : (
                              <Play className="h-3 w-3 fill-current" aria-hidden="true" />
                            )}
                            <span>{stepExecButtonLabel}</span>
                          </>
                        )}
                      </button>

                      {isExternalManualStep &&
                        state.status !== "executed" &&
                        !effectiveLockReason && (
                          <button
                            type="button"
                            data-testid={`exec-mark-done-step-${displayNum}`}
                            disabled={isRunning || runAllBusy}
                            onClick={() => markExternalManualStepDone(step, live)}
                            className="nodrag nopan inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-[var(--radius-control)] border border-up/40 bg-up/10 px-2.5 text-xs font-medium text-up transition-colors hover:bg-up/20 disabled:cursor-not-allowed disabled:opacity-45"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>{t("Đã thực hiện xong", "Mark done")}</span>
                          </button>
                        )}

                      {/* Compact "⋯" Overflow Menu for Secondary Actions */}
                      <div className="relative" data-step-menu-root>
                        <button
                          type="button"
                          data-testid={`exec-step-menu-${displayNum}`}
                          aria-haspopup="menu"
                          aria-expanded={isMenuOpen}
                          aria-label={t("Thêm tùy chọn bước", "More step actions")}
                          onClick={() =>
                            setOpenMenuStepId((prev) => (prev === step.id ? null : step.id))
                          }
                          className="nodrag nopan inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-[var(--radius-control)] border border-border bg-surface-1 text-zinc-400 transition-colors hover:border-border-focus hover:text-zinc-100"
                        >
                          <MoreHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>

                        {isMenuOpen && (
                          <div
                            role="menu"
                            className="absolute left-0 top-full z-30 mt-1 min-w-[184px] rounded-[var(--radius-control)] border border-border-focus bg-surface-0 py-1 shadow-xl"
                          >
                            {!isReserveStep && (
                              <button
                                type="button"
                                role="menuitem"
                                data-testid={`exec-sim-step-${displayNum}`}
                                disabled={planChanged || !canDryRun(state) || isRunning || runAllBusy}
                                onClick={() => {
                                  setOpenMenuStepId(null);
                                  void simulateSingleStep(step, live, {
                                    preserveExecutedStatus: true,
                                  });
                                }}
                                className="flex w-full cursor-pointer items-center gap-2 px-2.5 py-1.5 text-left text-[11.5px] text-zinc-200 transition-colors hover:bg-surface-2 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
                              >
                                <FlaskConical className="h-3.5 w-3.5 text-zinc-400" aria-hidden="true" />
                                <span>{t("Chạy thử tuyến", "Dry run route")}</span>
                              </button>
                            )}
                            {step.protocol === "jupiter" && step.actionKind === "buy" &&
                              step.inputMint === USDC_MINT && step.outputMint && step.outputMint !== USDC_MINT &&
                              onApplyAmountToSwap &&
                              live.amountUsd >= 1 && (
                                <button
                                  type="button"
                                  role="menuitem"
                                  data-testid={`exec-push-swap-${displayNum}`}
                                  onClick={() => {
                                    setOpenMenuStepId(null);
                                    const issue = currentPlanIssue();
                                    if (issue) {
                                      toast.warning(issue);
                                      return;
                                    }
                                    onApplyAmountToSwap(
                                      live.amountUsd,
                                      resolveSafePoolAddressForMint(step.outputMint, step.poolAddress),
                                      step.outputMint
                                    );
                                  }}
                                  className="flex w-full cursor-pointer items-center gap-2 px-2.5 py-1.5 text-left text-[11.5px] text-zinc-200 transition-colors hover:bg-surface-2 hover:text-white"
                                >
                                  <ArrowRightLeft className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                                  <span>{t("Đẩy sang Swap", "Send to Swap")}</span>
                                </button>
                              )}
                            {safeStepDeepLinkUrl && (
                              <a
                                role="menuitem"
                                href={safeStepDeepLinkUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                onClick={() => setOpenMenuStepId(null)}
                                className="flex w-full cursor-pointer items-center justify-between gap-2 px-2.5 py-1.5 text-[11.5px] text-zinc-300 transition-colors hover:bg-surface-2 hover:text-white"
                              >
                                <span>
                                  {t(
                                    `Mở ${res?.deepLinkLabel || step.deepLinkLabel}`,
                                    `Open ${res?.deepLinkLabel || step.deepLinkLabel}`
                                  )}
                                </span>
                                <ExternalLink className="h-3 w-3 shrink-0 text-zinc-400" aria-hidden="true" />
                              </a>
                            )}
                          </div>
                        )}
                      </div>

                      {effectiveLockReason &&
                        state.status !== "executed" &&
                        !isRunning && (
                          <span
                            data-testid={`exec-step-lock-${displayNum}`}
                            className={`inline-flex items-center gap-1 text-[10.5px] ${
                              stepShortfallReason
                                ? "font-medium text-amber-300/90"
                                : "text-zinc-500"
                            }`}
                          >
                            <Lock className="h-3 w-3 shrink-0" aria-hidden="true" />
                            <span>{effectiveLockReason}</span>
                          </span>
                        )}

                      {state.status !== "idle" && state.status !== "running" && (
                        receiptIsCompactPositive ? (
                          <span
                            data-testid={`exec-step-status-${displayNum}`}
                            className={`inline-flex items-center gap-1 font-mono text-[10.5px] font-medium ${
                              isAuditCaution ? "text-amber-300" : "text-zinc-300"
                            }`}
                          >
                            {isAuditCaution ? (
                              <AlertTriangle
                                className="h-3 w-3 shrink-0 text-amber-400"
                                aria-hidden="true"
                              />
                            ) : (
                              <CheckCircle2
                                className="h-3 w-3 shrink-0 text-up"
                                aria-hidden="true"
                              />
                            )}
                            <span>{receiptPillLabel}</span>
                          </span>
                        ) : (
                          <span
                            data-testid={`exec-step-status-${displayNum}`}
                            className={`inline-flex items-center gap-1 font-mono text-[10.5px] font-semibold ${receiptPillClass}`}
                          >
                            {isAuditCaution && (
                              <AlertTriangle
                                className="h-3 w-3 shrink-0 text-amber-400"
                                aria-hidden="true"
                              />
                            )}
                            <span>{receiptPillLabel}</span>
                          </span>
                        )
                      )}
                    </div>

                    {/* Collapsed-by-default Progressive Disclosure Trigger */}
                    {hasTechnicalDetails && res && (
                      <details
                        data-testid={`exec-step-details-${displayNum}`}
                        className="daneon-disclosure nodrag nopan w-full pt-1 text-[11px]"
                      >
                        <summary className="inline-flex cursor-pointer select-none items-center gap-1.5 text-[11px] font-medium text-zinc-400 hover:text-zinc-100">
                          <span>{t("Chi tiết", "Details")}</span>
                        </summary>

                        <div
                          data-testid={`exec-step-receipt-${displayNum}`}
                          className="mt-2 space-y-2 border-l-2 border-border pl-3"
                        >
                          {isAuditStep ? (
                            <>
                              {/* Crisp Audit Checklist */}
                              {res.auditVerdict && (
                                <div className="space-y-1 border border-border bg-surface-1/60 px-2.5 py-2 text-[11px]">
                                  {res.auditVerdict.checks.map((chk) => {
                                    const glyph =
                                      chk.status === "pass"
                                        ? "✓"
                                        : chk.status === "warn"
                                          ? "⚠"
                                          : "✗";
                                    const tone =
                                      chk.status === "pass"
                                        ? "text-up"
                                        : chk.status === "warn"
                                          ? "text-amber-300"
                                          : "text-down";
                                    return (
                                      <div
                                        key={chk.id}
                                        className="flex items-start gap-1.5 leading-snug"
                                      >
                                        <span
                                          className={`shrink-0 font-mono font-bold ${tone}`}
                                          aria-hidden="true"
                                        >
                                          {glyph}
                                        </span>
                                        <div className="min-w-0 flex-1">
                                          <span className="font-medium text-zinc-200">
                                            {isVi ? chk.labelVi : chk.labelEn}:{" "}
                                          </span>
                                          <span
                                            className={
                                              chk.status === "pass" ? "text-zinc-400" : tone
                                            }
                                          >
                                            {isVi ? chk.detailVi : chk.detailEn}
                                          </span>
                                        </div>
                                      </div>
                                    );
                                  })}
                                </div>
                              )}

                              {/* Calm single-line metadata footer (keeps data-program-id quietly on program name) */}
                              <div className="flex flex-wrap items-center justify-between gap-2 text-[10.5px] text-zinc-400">
                                <div className="flex min-w-0 flex-wrap items-center gap-1.5 font-mono tabular-nums text-zinc-500">
                                  {res.slot !== null && (
                                    <span>Slot #{res.slot.toLocaleString("en-US")}</span>
                                  )}
                                  {(res.verifiedProgramName || res.verifiedProgramId) && (
                                    <>
                                      {res.slot !== null && (
                                        <span className="text-zinc-600" aria-hidden="true">
                                          ·
                                        </span>
                                      )}
                                      <span
                                        title={res.verifiedProgramId ?? undefined}
                                        data-program-id={res.verifiedProgramId ?? undefined}
                                        className="text-zinc-400"
                                      >
                                        {res.verifiedProgramName ||
                                          (res.verifiedProgramId
                                            ? shortenProgramId(res.verifiedProgramId)
                                            : "SPL Token")}
                                      </span>
                                    </>
                                  )}
                                  {res.latencyMs > 0 && (
                                    <>
                                      {(res.slot !== null ||
                                        res.verifiedProgramName ||
                                        res.verifiedProgramId) && (
                                        <span className="text-zinc-600" aria-hidden="true">
                                          ·
                                        </span>
                                      )}
                                      <span>{res.latencyMs.toLocaleString("en-US")} ms</span>
                                    </>
                                  )}
                                </div>
                                {safeSolscanUrl && (
                                  <a
                                    href={safeSolscanUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="nodrag nopan inline-flex shrink-0 items-center gap-1 font-mono text-accent hover:underline"
                                  >
                                    <span>Solscan</span>
                                    <ExternalLink className="h-3 w-3" aria-hidden="true" />
                                  </a>
                                )}
                              </div>
                            </>
                          ) : (
                            (() => {
                              const isBpfSim =
                                res.verificationScope === "bpf-tx-simulation";
                              const verifiedProgramLabel =
                                res.verifiedProgramName ||
                                PROTOCOL_DISPLAY_LABELS[res.protocol];
                              const targetPid =
                                res.verifiedProgramId ??
                                (res.protocol !== "solana-audit" &&
                                res.protocol !== "reserve"
                                  ? PROTOCOL_PROGRAM_IDS[res.protocol]?.programId
                                  : null);
                              const rawCpiItems = res.programsInvoked.map(
                                (prog, idx) => ({
                                  prog,
                                  pid: res.programIdsInvoked?.[idx],
                                })
                              );
                              // Put target program FIRST so it is never truncated!
                              const orderedCpiItems = [...rawCpiItems].sort(
                                (a, b) => {
                                  const aIsTarget = Boolean(
                                    (targetPid && a.pid === targetPid) ||
                                      a.prog === verifiedProgramLabel
                                  );
                                  const bIsTarget = Boolean(
                                    (targetPid && b.pid === targetPid) ||
                                      b.prog === verifiedProgramLabel
                                  );
                                  if (aIsTarget && !bIsTarget) return -1;
                                  if (!aIsTarget && bIsTarget) return 1;
                                  return 0;
                                }
                              );
                              // Avoid duplicating the green target CPI badge in secondary grey pills
                              const secondaryCpiItems =
                                isBpfSim && res.verifiedProgramId
                                  ? orderedCpiItems.filter(
                                      (item) =>
                                        item.pid !== res.verifiedProgramId &&
                                        item.prog !== verifiedProgramLabel
                                    )
                                  : orderedCpiItems;
                              const inlineSecondaryCpiItems = secondaryCpiItems.slice(0, 2);
                              const overflowSecondaryCpiItems = secondaryCpiItems.slice(2);
                              const showBalanceLimitedNote =
                                isDemoMode &&
                                isPublicSignerBalanceLimitedSim(res);

                              return (
                                <>
                                  {/* Compact 4-Col Telemetry Grid */}
                                  <div className="grid grid-cols-2 divide-y divide-border border border-border bg-surface-1/80 font-mono text-[11px] tabular-nums sm:grid-cols-4 sm:divide-x sm:divide-y-0">
                                    <div className="px-2.5 py-1.5">
                                      <div className="font-sans text-[10px] text-zinc-500">Slot</div>
                                      <div className="mt-0.5 whitespace-nowrap font-semibold text-zinc-100">
                                        {res.slot !== null ? `#${res.slot.toLocaleString("en-US")}` : "—"}
                                      </div>
                                    </div>
                                    <div className="px-2.5 py-1.5">
                                      <div className="font-sans text-[10px] text-zinc-500">
                                        {t("Đơn vị tính toán", "Compute Units")}
                                      </div>
                                      <div className="mt-0.5 whitespace-nowrap font-semibold text-zinc-100">
                                        {res.unitsConsumed !== null
                                          ? `${res.unitsConsumed.toLocaleString("en-US")} CU`
                                          : "—"}
                                      </div>
                                    </div>
                                    <div className="px-2.5 py-1.5">
                                      <div className="font-sans text-[10px] text-zinc-500">
                                        {t("Ước tính nhận", "Est. Output")}
                                      </div>
                                      <div className="mt-0.5 truncate font-semibold text-zinc-100">
                                        {res.outAmountUi !== null
                                          ? `${res.outAmountUi.toLocaleString("en-US", {
                                              maximumFractionDigits: 4,
                                            })} ${cleanLpBaseSymbol(res.outSymbol ?? step.outputSymbol, safeOutSymbol)}`
                                          : "—"}
                                      </div>
                                    </div>
                                    <div className="px-2.5 py-1.5">
                                      <div className="font-sans text-[10px] text-zinc-500">
                                        {res.priceImpactPct !== null
                                          ? t("Trượt giá", "Impact")
                                          : t("Chương trình", "Program")}
                                      </div>
                                      <div className="mt-0.5 truncate font-semibold text-zinc-100">
                                        {res.priceImpactPct !== null ? (
                                          <span
                                            className={
                                              res.priceImpactPct >= 10
                                                ? "text-down"
                                                : res.priceImpactPct >= 2
                                                  ? "text-amber-300"
                                                  : "text-up"
                                            }
                                          >
                                            {res.priceImpactPct.toFixed(2)}%
                                          </span>
                                        ) : res.verifiedProgramName ? (
                                          res.verifiedProgramName
                                        ) : (
                                          "—"
                                        )}
                                      </div>
                                    </div>
                                  </div>

                                  {/* Target CPI Verification Badge + Compact Secondary CPIs + Solscan */}
                                  <div className="flex flex-wrap items-center justify-between gap-2 text-[10.5px] text-zinc-400">
                                    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                                      {res.verifiedProgramId && (
                                        <span
                                          title={res.verifiedProgramId}
                                          data-program-id={res.verifiedProgramId}
                                          className="rounded-[3px] border border-up/30 bg-up/10 px-1.5 py-0.5 font-mono text-up"
                                        >
                                          {isBpfSim ? "CPI" : "RPC"}:{" "}
                                          {verifiedProgramLabel} (
                                          {shortenProgramId(res.verifiedProgramId)})
                                        </span>
                                      )}
                                      {inlineSecondaryCpiItems.map((item, idx) => (
                                        <span
                                          key={`${item.prog}-${item.pid ?? idx}`}
                                          title={item.pid ?? item.prog}
                                          data-program-id={item.pid ?? undefined}
                                          className="rounded-[3px] border border-border bg-surface-2 px-1.5 py-0.5 font-mono text-zinc-300"
                                        >
                                          CPI: {item.prog}
                                          {item.pid
                                            ? ` (${shortenProgramId(item.pid)})`
                                            : ""}
                                        </span>
                                      ))}
                                      {showBalanceLimitedNote && (
                                        <span
                                          data-testid={`exec-step-balance-limited-${displayNum}`}
                                          className="rounded-[3px] border border-amber-400/35 bg-amber-400/10 px-1.5 py-0.5 font-sans text-[10px] font-medium text-amber-200"
                                        >
                                          {t(
                                            "Mô phỏng qua ví công khai",
                                            "Public dry-run signer"
                                          )}
                                        </span>
                                      )}
                                      <span className="font-mono text-zinc-500">
                                        {res.latencyMs.toLocaleString("en-US")} ms
                                      </span>
                                    </div>
                                    {safeSolscanUrl && (
                                      <a
                                        href={safeSolscanUrl}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="nodrag nopan inline-flex shrink-0 items-center gap-1 font-mono text-accent hover:underline"
                                      >
                                        <span>Solscan</span>
                                        <ExternalLink className="h-3 w-3" aria-hidden="true" />
                                      </a>
                                    )}
                                  </div>

                                  {/* Nested collapsed-by-default BPF Execution Logs & Overflow CPIs */}
                                  {(res.logs.length > 0 ||
                                    overflowSecondaryCpiItems.length > 0) && (
                                    <details className="daneon-disclosure nodrag nopan pt-0.5 text-[10.5px]">
                                      <summary className="inline-flex cursor-pointer select-none items-center gap-1.5 font-medium text-zinc-500 hover:text-zinc-200">
                                        <span>
                                          {t("Xem log thực thi", "View execution logs")}
                                        </span>
                                      </summary>
                                      <div className="mt-1.5 space-y-1.5">
                                        {overflowSecondaryCpiItems.length > 0 && (
                                          <div className="flex flex-wrap items-center gap-1 text-[10px]">
                                            {overflowSecondaryCpiItems.map((item, idx) => (
                                              <span
                                                key={`${item.prog}-${item.pid ?? idx}`}
                                                title={item.pid ?? item.prog}
                                                data-program-id={item.pid ?? undefined}
                                                className="rounded-[3px] border border-border bg-surface-2 px-1.5 py-0.5 font-mono text-zinc-400"
                                              >
                                                CPI: {item.prog}
                                                {item.pid
                                                  ? ` (${shortenProgramId(item.pid)})`
                                                  : ""}
                                              </span>
                                            ))}
                                          </div>
                                        )}
                                        {res.logs.length > 0 && (
                                          <pre className="daneon-scroll max-h-40 overflow-y-auto border border-border bg-surface-0 p-2 font-mono text-[10.5px] leading-relaxed whitespace-pre-wrap break-words text-zinc-300">
                                            {res.logs.join("\n")}
                                          </pre>
                                        )}
                                      </div>
                                    </details>
                                  )}
                                </>
                              );
                            })()
                          )}
                        </div>
                      </details>
                    )}
                  </div>

                  {/* The receipt already shows both deposited quantities. */}
                  {res?.lpDepositSplit && !receipt && (
                    <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] text-zinc-300">
                      <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-zinc-400" aria-hidden="true" />
                      <span className="font-mono tabular-nums">
                        {res.lpDepositSplit.baseTokenAmount.toLocaleString("en-US", {
                          maximumFractionDigits: 4,
                        })}{" "}
                        {(() => {
                          const sym = cleanLpBaseSymbol(
                            res.lpDepositSplit.baseSymbol,
                            lpPrimarySym
                          );
                          return isStableSymbol(sym) ? lpPrimarySym : sym;
                        })()}{" "}
                        + {formatUsdCompact(res.lpDepositSplit.quoteUsdAmount)} USDC
                      </span>
                      <span className="font-mono text-[10.5px] text-zinc-400">
                        [{formatTokenPrice(res.lpDepositSplit.lowerPriceUsd)} –{" "}
                        {formatTokenPrice(res.lpDepositSplit.upperPriceUsd)}]
                      </span>
                    </div>
                  )}

                  {/* Residual Idle Capital Note (accurately labels idle SOL vs idle USDC in wallet) */}
                  {lpResidualBorrowedUsd > 0 && !receipt && !res?.lpDepositSplit && (
                    <div
                      data-testid={`exec-step-residual-${displayNum}`}
                      className="mt-1.5 text-[10.5px] leading-snug text-zinc-400"
                    >
                      {t(
                        `LP V3${rangeTagCompact ? ` ${rangeTagCompact}` : ""} dùng $${amtRoundedStr} · dư ~$${lpResidualBorrowedUsd.toLocaleString("en-US")}${lpResidualIdleSymbol ? ` ${lpResidualIdleSymbol}` : ""} giữ trong ví`,
                        `V3${rangeTagCompact ? ` ${rangeTagCompact}` : ""} LP uses $${amtRoundedStr} · ~$${lpResidualBorrowedUsd.toLocaleString("en-US")}${lpResidualIdleSymbol ? ` ${lpResidualIdleSymbol}` : ""} stays in wallet`
                      )}
                    </div>
                  )}

                  {/* Actionable Error / Warning / Pending Finality / Mainnet Tx Link Banner */}
                  {showExecutionBanner && (
                    <div
                      role={hasBannerAlertOrError ? "alert" : "status"}
                      className={`mt-1.5 flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border px-2.5 py-1 text-[11px] ${
                        state.status === "blocked"
                          ? "border-down/30 bg-down/10 text-red-200"
                          : isSubmittedPending || state.error || effectiveWarning
                            ? "border-amber-400/30 bg-amber-400/10 text-amber-200"
                            : "border-border bg-surface-1/80 text-zinc-200"
                      }`}
                    >
                      <span className="min-w-0 flex-1">
                        {state.error ??
                          effectiveWarning ??
                          (isVi ? state.executedSummaryVi : state.executedSummaryEn)}
                      </span>
                      <div className="flex shrink-0 items-center gap-2">
                        {state.txSignature && (
                          <a
                            href={`https://solscan.io/tx/${encodeURIComponent(state.txSignature)}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex shrink-0 items-center gap-1 font-mono text-accent hover:underline"
                          >
                            Solscan <ExternalLink className="h-3 w-3" aria-hidden="true" />
                          </a>
                        )}
                        {showExternalLink && safeStepDeepLinkUrl && (
                          <a
                            href={safeStepDeepLinkUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            data-testid={`exec-step-open-proto-${displayNum}`}
                            className="inline-flex shrink-0 items-center gap-1 rounded-[3px] border border-border bg-surface-2 px-2 py-0.5 font-medium text-zinc-100 transition-colors hover:bg-surface-3"
                          >
                            <span>
                              {t(
                                `Mở ${externalProtocolBadge ?? PROTOCOL_SHORT_BADGE_LABELS[step.protocol]}`,
                                `Open ${externalProtocolBadge ?? PROTOCOL_SHORT_BADGE_LABELS[step.protocol]}`
                              )}
                            </span>
                            <ExternalLink className="h-3 w-3" aria-hidden="true" />
                          </a>
                        )}
                      </div>
                    </div>
                  )}
                </section>
          );

          return (
            <li
              key={step.id}
              ref={(el) => {
                stepCardRefs.current[step.id] = el;
              }}
              onMouseEnter={() => setHoveredStepId(step.id)}
              onMouseLeave={() =>
                setHoveredStepId((cur) => (cur === step.id ? null : cur))
              }
              data-testid={`exec-step-card-${displayNum}`}
              aria-current={isActiveNext ? "step" : undefined}
              className="relative"
            >
              <div className="flex items-stretch gap-2.5">
                {/* Dedicated Left Vertical Flow Spine */}
                <div className="relative flex w-10 shrink-0 flex-col items-center">
                  {stepIdx > 0 ? (
                    <div
                      aria-hidden="true"
                      className={`h-3 w-[2px] shrink-0 transition-colors ${prevConnectorClass}`}
                    />
                  ) : (
                    <div aria-hidden="true" className="h-3 shrink-0" />
                  )}
                  <span
                    className={`relative z-10 flex h-7 w-7 shrink-0 items-center justify-center rounded-full border font-mono text-xs font-semibold transition-all ${nodeBadgeClass}`}
                  >
                    {state.status === "executed" ? (
                      "✓"
                    ) : isSubmittedPending ? (
                      <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                    ) : (
                      displayNum
                    )}
                  </span>
                  {!isLastStep && (
                    <div
                      aria-hidden="true"
                      className={`min-h-[16px] w-[2px] flex-1 transition-colors ${outConnectorClass}`}
                    />
                  )}
                </div>

                {/* Elevated Flowchart Step Card */}
                {stepInspectTarget ? (
                  <InspectableGenUiBlock
                    target={stepInspectTarget}
                    inspect={inspect}
                    isVi={isVi}
                    className="min-w-0 flex-1 rounded-[var(--radius-panel)]"
                  >
                    {stepCardSection}
                  </InspectableGenUiBlock>
                ) : (
                  stepCardSection
                )}
              </div>

              {/* Flowchart Edge: Sequential Data Handoff / Safety Gate vs Subtle Parallel or Conditional Exit Divider */}
              {!isLastStep && (
                <div
                  data-testid={`exec-flow-edge-${displayNum}`}
                  data-edge-kind={outEdgeKind ?? "data-handoff"}
                  className="flex items-center gap-2.5"
                >
                  {isParallelOutEdge || isConditionalOutEdge ? (
                    <>
                      <div className="flex w-10 shrink-0 flex-col items-center">
                        <div
                          aria-hidden="true"
                          className="h-2.5 w-[2px] border-l border-dashed border-zinc-800"
                        />
                        <span
                          aria-hidden="true"
                          className="h-1.5 w-1.5 rounded-full bg-zinc-700"
                        />
                        <div
                          aria-hidden="true"
                          className="h-2.5 w-[2px] border-l border-dashed border-zinc-800"
                        />
                      </div>
                      <div className="flex min-w-0 flex-1 items-center gap-2 py-1">
                        <span className="h-px w-3 shrink-0 bg-zinc-800" aria-hidden="true" />
                        <span className="truncate text-[10.5px] font-medium text-zinc-500">
                          {edgeHandoffLabel}
                        </span>
                        <span className="h-px flex-1 bg-zinc-800/70" aria-hidden="true" />
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="flex w-10 shrink-0 flex-col items-center">
                        <div
                          aria-hidden="true"
                          className={`h-3 w-[2px] transition-colors ${outConnectorClass}`}
                        />
                        <ChevronDown
                          aria-hidden="true"
                          className={`-my-1 h-3.5 w-3.5 shrink-0 transition-colors ${outChevronClass}`}
                        />
                        <div
                          aria-hidden="true"
                          className={`h-2.5 w-[2px] transition-colors ${outConnectorClass}`}
                        />
                      </div>
                      <div className="min-w-0 flex-1 py-1">
                        <span
                          className={`inline-flex max-w-full min-h-7 items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11px] leading-snug font-medium tabular-nums break-words transition-colors ${handoffPillClass}`}
                        >
                          <ArrowRight
                            className="h-3 w-3 shrink-0 opacity-75"
                            aria-hidden="true"
                          />
                          <span className="min-w-0 break-words">{edgeHandoffLabel}</span>
                        </span>
                      </div>
                    </>
                  )}
                </div>
              )}
            </li>
          );
        })}
        </ol>

        {hiddenZeroStepsCount > 0 && (
          <div className="px-2 py-2 text-[11px] text-zinc-500">
            {t(
              `Đã tự động ẩn ${hiddenZeroStepsCount} bước có phân bổ 0% theo thanh trượt.`,
              `Automatically hid ${hiddenZeroStepsCount} step${hiddenZeroStepsCount > 1 ? "s" : ""} with 0% slider allocation.`
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function isPhoneWidth() {
  return window.matchMedia("(max-width: 519px)").matches;
}

function subscribeToPhoneWidth(sync: () => void) {
  const media = window.matchMedia("(max-width: 519px)");
  media.addEventListener("change", sync);
  return () => media.removeEventListener("change", sync);
}

export function ExecutionFlowPanel({
  node,
  pool,
  allNodes,
  allPools,
  walletAddress,
  walletProvider,
  onOpenWalletConnect,
  onFocusNode,
  onApplyAmountToSwap,
  onOpenPortfolio,
  onRunPrompt,
  onRefreshPlan,
}: ExecutionFlowPanelProps) {
  const { locale } = useLanguage();
  const isVi = locale === "vi";
  const updateNode = useWorkbenchStore((s) => s.updateNode);

  const sourceGenUiId = node.executionFlowConfig?.sourceGenUiNodeId;
  const expectedSpecId = node.executionFlowConfig?.specId;
  const rawLinkedGenUiNode = useMemo(
    () =>
      sourceGenUiId
        ? allNodes.find(
            (n) =>
              n.id === sourceGenUiId &&
              n.kind === "genui-app" &&
              (!expectedSpecId || n.genUiApp?.specId === expectedSpecId)
          ) ?? null
        : null,
    [allNodes, sourceGenUiId, expectedSpecId]
  );

  // Single Source of Truth 0ms locale re-compile for popped-out Execution Flow tabs
  const recompiledLinked = useMemo(() => {
    if (!rawLinkedGenUiNode?.genUiApp) {
      return { node: rawLinkedGenUiNode, recompiled: false, title: undefined as string | undefined };
    }
    const res = recompileGenUiSpecForLocale(rawLinkedGenUiNode.genUiApp, locale);
    if (!res.recompiled) {
      return { node: rawLinkedGenUiNode, recompiled: false, title: undefined as string | undefined };
    }
    return {
      node: {
        ...rawLinkedGenUiNode,
        title: res.title ?? rawLinkedGenUiNode.title,
        genUiApp: res.spec,
      },
      recompiled: true,
      title: res.title,
    };
  }, [rawLinkedGenUiNode, locale]);
  const linkedGenUiNode = recompiledLinked.node;

  // Prefix popped-out tab title cleanly ("Quy trình · ..." / "Flow · ...") so it never
  // duplicates the parent GenUI strategy tab title identically in the Dockview tab strip.
  useEffect(() => {
    const curTitle = node.title.trim();
    if (!curTitle && !recompiledLinked.title) return;
    const stripped = recompiledLinked.title
      ? recompiledLinked.title
      : localizeGenUiTitle(
          curTitle.replace(/^(?:(?:Quy trình|Luồng thực thi|Flow|Execution Flow)\s*[·:\-]\s*)+/i, "").trim(),
          locale,
        );
    const desiredPrefix = isVi ? "Quy trình · " : "Flow · ";
    const nextTitle = `${desiredPrefix}${stripped}`;
    if (curTitle !== nextTitle) {
      updateNode(node.id, { title: nextTitle });
    }
  }, [isVi, locale, node.id, node.title, recompiledLinked.title, updateNode]);

  // Lock standalone popped-out flow to linked GenUI's coupled `(symbol, mint, priceUsd)`
  const resolvedPool = useMemo(() => {
    const addr = node.executionFlowConfig?.poolAddress || node.poolAddress;
    const basePool =
      (addr ? allPools.find((p) => p.address === addr) : null) ?? pool;
    const coupled = resolveSpecCoupledPool(
      linkedGenUiNode?.genUiApp,
      basePool,
      allPools
    );
    return linkedGenUiNode?.genUiApp ? coupled.pool : basePool;
  }, [
    allPools,
    linkedGenUiNode?.genUiApp,
    node.executionFlowConfig?.poolAddress,
    node.poolAddress,
    pool,
  ]);

  const panelTradingMode = useWorkbenchStore((s) => s.tradingMode);
  const panelPaperWallet = useWorkbenchStore((s) => s.paperWallet);
  const panelWalletReadOnly = useMemo(() => {
    const spec = linkedGenUiNode?.genUiApp;
    if (!spec?.walletExecution || panelTradingMode !== "demo") return false;
    return demoWalletLedgerReadOnly(
      panelPaperWallet,
      resolvedPool ? [resolvedPool, ...allPools] : allPools,
      collectDemoTickPrices(panelPaperWallet),
    );
  }, [linkedGenUiNode?.genUiApp, panelTradingMode, panelPaperWallet, resolvedPool, allPools]);

  const [panelExpiryTick, setPanelExpiryTick] = useState(0);
  const panelExpiryMs = planExpiryAtClientMs(linkedGenUiNode?.genUiApp);
  useEffect(() => {
    if (panelExpiryMs === null) return;
    const delay = panelExpiryMs - Date.now() + 25;
    if (delay <= 0) return;
    const clampedDelay = Math.min(delay, 2_147_483_647);
    const timer = window.setTimeout(() => {
      setPanelExpiryTick((n) => n + 1);
    }, clampedDelay);
    return () => window.clearTimeout(timer);
  }, [panelExpiryMs, panelExpiryTick]);

  const panelPlanIssue = useMemo(
    () => {
      void panelExpiryTick;
      return linkedGenUiNode?.genUiApp
        ? executionIssue(linkedGenUiNode.genUiApp, resolvedPool, undefined, {
            walletReadOnly: panelWalletReadOnly,
            pools: pool ? [pool, ...allPools] : allPools,
          })
        : undefined;
    },
    [linkedGenUiNode, resolvedPool, panelWalletReadOnly, pool, allPools, panelExpiryTick]
  );

  // Re-derive from the linked plan on every restore. Detached snapshots are view-only.
  const config = useMemo(() => {
    void panelExpiryTick;
    if (linkedGenUiNode?.genUiApp) {
      return buildExecutionFlowFromGenUi({
        genUiNode: linkedGenUiNode,
        pool: resolvedPool,
        allPools,
        isVi,
        walletReadOnly: panelWalletReadOnly,
      });
    }
    return { titleVi: "Chỉ xem", titleEn: "View only", baseSymbol: "", baseMint: "", poolAddress: "",
      ...node.executionFlowConfig, steps: [], edges: [] };
  }, [node.executionFlowConfig, linkedGenUiNode, resolvedPool, allPools, isVi, panelWalletReadOnly, panelExpiryTick]);

  const panelRefreshSpec = linkedGenUiNode?.genUiApp;
  const panelRefreshValues = linkedGenUiNode?.genUiValues ?? EMPTY_GENUI_VALUES;
  const panelRefreshTarget = useMemo(
    () =>
      panelPlanIssue === "stale" && panelRefreshSpec
        ? buildRefreshTarget(linkedGenUiNode ?? undefined, panelRefreshSpec, panelRefreshValues)
        : null,
    [panelPlanIssue, linkedGenUiNode, panelRefreshSpec, panelRefreshValues]
  );
  const panelRefreshPrompt =
    panelPlanIssue === "stale" && panelRefreshSpec
      ? linkedGenUiNode?.sourcePrompt?.trim() || buildFallbackRefreshPrompt(panelRefreshSpec, panelRefreshValues, isVi)
      : null;

  if (!linkedGenUiNode?.genUiApp) return (
    <PanelState
      status="empty"
      title={isVi ? "Tab mô phỏng liên kết đã đóng" : "Linked simulation tab closed"}
      description={isVi ? "Mở lại hoặc tạo kế hoạch mới để chạy các bước thực thi." : "Reopen or create a new plan to run execution steps."}
    />
  );
  if (!resolvedPool) return (
    <div role="status" className="p-4 text-sm text-amber-200">
      {isVi ? "Chưa có đúng pool và mint của kế hoạch. Hãy cập nhật dữ liệu để xem các bước."
        : "The plan's pool and mint could not be matched. Refresh market data to view the steps."}
    </div>
  );
  if (panelPlanIssue && config.steps.length === 0) return (
    <div role="status" className="flex flex-wrap items-center justify-between gap-2 p-4 text-sm text-amber-200">
      <div>{projectionNotice(panelPlanIssue, isVi)}</div>
      {panelPlanIssue === "stale" && (onRefreshPlan || onRunPrompt) && panelRefreshPrompt && (
        <button
          type="button"
          data-testid="exec-refresh-plan-btn"
          onClick={() => {
            if (onRefreshPlan && panelRefreshTarget) {
              onRefreshPlan(panelRefreshPrompt, panelRefreshTarget);
            } else {
              onRunPrompt?.(panelRefreshPrompt);
            }
          }}
          className="shrink-0 rounded border border-amber-300/40 bg-amber-400/15 px-2.5 py-1 text-xs font-medium text-amber-100 hover:bg-amber-400/25"
        >
          {isVi ? "Cập nhật dữ liệu" : "Refresh plan"}
        </button>
      )}
    </div>
  );
  return (
    <ExecutionPipelineRunner
      key={buildExecutionScopeKey(config)}
      config={config}
      linkedGenUiNode={linkedGenUiNode}
      resolvedPool={resolvedPool}
      walletAddress={walletAddress}
      walletProvider={walletProvider}
      onOpenWalletConnect={onOpenWalletConnect}
      onFocusNode={onFocusNode}
      onApplyAmountToSwap={onApplyAmountToSwap}
      onOpenPortfolio={onOpenPortfolio}
    />
  );
}

export default ExecutionFlowPanel;
