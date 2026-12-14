"use client";

import { useQuery } from "@tanstack/react-query";
import { poolSearchOptions } from "@/components/workbench/pool-presets";
import { selectDisplayPool } from "@/lib/pool-discovery";
import { canSignMainnet, scenarioStepIds } from "@/lib/execution-policy";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Keypair, VersionedTransaction } from "@solana/web3.js";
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
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Wallet,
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
import { demoReceiptChips, describeDemoReceipt, type DemoReceipt } from "@/lib/demo/receipt";
import { settleDemoStep, type DemoSettlement } from "@/lib/demo/settle";
import { executionIssue, projectionNotice } from "@/lib/strategy-ir/execution-availability";
import { demoTokenQuantity, matchesDemoPlan, pinDemoPlan } from "@/lib/demo/run";
import {
  PROTOCOL_PROGRAM_IDS,
  type ExecutionProtocol,
  type ProtocolSimulateResponse,
} from "@/lib/protocol-simulate";
import type {
  BuiltProtocolTransaction,
  ProtocolTxResponse,
} from "@/lib/protocol-tx/types";
import { getMintTickSnapshot } from "@/lib/live-tick-hub";
import { KNOWN_MINT_DECIMALS, SOL_MINT, USDC_MINT } from "@/lib/solana-assets";
import type { SolanaInjectedProvider } from "@/lib/solana-wallet-client";
import { uiAmountToRawString } from "@/lib/swap-utils";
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
}

type ExtendedProtocolSimulateResponse = ProtocolSimulateResponse & {
  targetProgramInvoked?: boolean;
  error?: string | null;
  errSummary?: string | null;
  rpcErr?: unknown;
  outAmountRaw?: string | null;
  outAmount?: string | null;
};

type SolanaInjectedProviderWithSign = SolanaInjectedProvider & {
  signTransaction?: (
    tx: VersionedTransaction
  ) => Promise<VersionedTransaction | Uint8Array>;
};

interface StepRunState {
  status: StepRunStatus;
  demoReceipt?: DemoReceipt;
  response?: ExtendedProtocolSimulateResponse;
  error?: string;
  simulating?: boolean;
  signing?: boolean;
  executing?: boolean;
  checkingConfirm?: boolean;
  txSignature?: string;
  lastValidBlockHeight?: number | null;
  signError?: string;
  executedAmountUsd?: number;
  executedSummaryVi?: string;
  executedSummaryEn?: string;
}

const MAINNET_CONFIRM_MAX_ATTEMPTS = 15;
const MAINNET_CONFIRM_POLL_INTERVAL_MS = 2_000;
function base64ToBytes(b64: string): Uint8Array {
  const binStr = atob(b64);
  const bytes = new Uint8Array(binStr.length);
  for (let i = 0; i < binStr.length; i += 1) {
    bytes[i] = binStr.charCodeAt(i);
  }
  return bytes;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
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

async function pollSolanaConfirmation(
  signature: string,
  options?: {
    lastValidBlockHeight?: number | null;
    maxAttempts?: number;
    intervalMs?: number;
    initialDelayMs?: number;
    fallbackSlot?: number | null;
  }
): Promise<{
  status: "finalized" | "confirmed" | "processed" | "submitted" | "failed" | "expired";
  slot: number | null;
  errText: string | null;
}> {
  const maxAttempts = options?.maxAttempts ?? MAINNET_CONFIRM_MAX_ATTEMPTS;
  const intervalMs = options?.intervalMs ?? MAINNET_CONFIRM_POLL_INTERVAL_MS;
  const initialDelayMs = options?.initialDelayMs ?? intervalMs;
  let lastStatus: "processed" | "submitted" = "submitted";
  let confirmedSlot: number | null = options?.fallbackSlot ?? null;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const delay = attempt === 0 ? initialDelayMs : intervalMs;
    if (delay > 0) {
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
    try {
      const params = new URLSearchParams({ signature });
      if (
        typeof options?.lastValidBlockHeight === "number" &&
        Number.isFinite(options.lastValidBlockHeight) &&
        options.lastValidBlockHeight > 0
      ) {
        params.set(
          "lastValidBlockHeight",
          String(Math.floor(options.lastValidBlockHeight))
        );
      }
      const confRes = await fetch(`/api/solana-confirm?${params.toString()}`);
      if (!confRes.ok) continue;
      const confJson = (await confRes.json()) as {
        status?:
          | "finalized"
          | "confirmed"
          | "processed"
          | "failed"
          | "expired"
          | "pending";
        slot?: number | null;
        err?: unknown;
      };
      if (typeof confJson.slot === "number") {
        confirmedSlot = confJson.slot;
      }
      if (confJson.status === "finalized" || confJson.status === "confirmed") {
        return { status: confJson.status, slot: confirmedSlot, errText: null };
      }
      if (confJson.status === "processed") {
        lastStatus = "processed";
      }
      if (confJson.status === "expired") {
        return {
          status: "expired",
          slot: confirmedSlot,
          errText: "Transaction blockhash expired before confirmation",
        };
      }
      if (confJson.status === "failed") {
        const errText =
          typeof confJson.err === "string"
            ? confJson.err
            : confJson.err && typeof confJson.err === "object"
              ? JSON.stringify(confJson.err)
              : "On-chain transaction reverted during confirmation";
        return { status: "failed", slot: confirmedSlot, errText };
      }
    } catch {
      // Continue polling until timeout
    }
  }

  return { status: lastStatus, slot: confirmedSlot, errText: null };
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
  return findLatestStrategyRunForNode(runs, {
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
  onOpenWalletConnect,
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
    const issue = executionIssue(linkedGenUiNode?.genUiApp, resolvedPool);
    return issue ? projectionNotice(issue, isVi) : undefined;
  }, [linkedGenUiNode, resolvedPool, isVi]);
  const tradingMode = useWorkbenchStore((s) => s.tradingMode);
  const paperWallet = useWorkbenchStore((s) => s.paperWallet);
  const allStorePools = useWorkbenchStore((s) => s.pools);
  const setPaperWallet = useWorkbenchStore((s) => s.setPaperWallet);
  const topUpPaperWalletUsdc = useWorkbenchStore((s) => s.topUpPaperWalletUsdc);
  const recordLiveTrade = useWorkbenchStore((s) => s.recordLiveTrade);
  const requestWalletRefresh = useWorkbenchStore((s) => s.requestWalletRefresh);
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
  const executionScopeKey = `${tradingMode}::${runWallet ?? ""}::${buildExecutionScopeKey(config)}`;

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
  const [batchHaltedReason, setBatchHaltedReason] = useState<string | null>(null);
  const [allowDangerOverride, setAllowDangerOverride] = useState(false);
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
  const batchInFlightRef = useRef<boolean>(false);
  const prevScopeKeyRef = useRef<string>(executionScopeKey);
  const focusPulseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stepCardRefs = useRef<Record<string, HTMLLIElement | null>>({});
  const activeRun = useWorkbenchStore((s) => s.strategyRuns.find(r => r.id === activeRunId) ?? null);
  const scopeGeneration = useRef(0);
  const pendingDemoStep = useRef<string | null>(null);
  useEffect(() => () => {
    scopeGeneration.current += 1;
    pendingDemoStep.current = null;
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
    setAllowDangerOverride(false);
    const hydrated = buildHydratedStepStatesFromRun(freshMatch, config.steps);
    stepStatesRef.current = hydrated;
    setStepStates(hydrated);
    setBatchHaltedReason(null);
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
  }, []);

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
        setBatchHaltedReason(null);
        return;
      }
      const storeMatch = findMatchingStrategyRun(state.strategyRuns, config, tradingMode, runWallet);
      if (!storeMatch) return;
      const storeExecutedCount = storeMatch.steps.filter(
        (s) => s.state === "executed"
      ).length;
      if (storeExecutedCount === 0) return;

      if (trackedId === storeMatch.id || !trackedId) {
        activeRunRef.current = storeMatch;
        if (!trackedId) {
          setActiveRunId(storeMatch.id);
        }
      }

      setStepStates((prev) => {
        const hydrated = buildHydratedStepStatesFromRun(storeMatch, config.steps);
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
    () => graphSteps.filter(({ step }) => !scenarios.has(step.id)),
    [graphSteps, scenarios]
  );
  const isDemoMode = tradingMode === "demo";
  const pinnedPlan = isDemoMode ? activeRun?.demoPlan : undefined;
  const planChanged = Boolean(pinnedPlan && !matchesDemoPlan(liveSteps, pinnedPlan));
  const displayedSizesChanged = useMemo(() => Boolean(pinnedPlan &&
    JSON.stringify(pinDemoPlan(liveSteps)) !== JSON.stringify(pinnedPlan)), [pinnedPlan, liveSteps]);
  const resolvedSteps = useMemo(() => {
    if (!isDemoMode || planChanged) return liveSteps;
    const plan = pinnedPlan ?? pinDemoPlan(liveSteps);
    return liveSteps.map(({ step, live }, index) => ({
      step, live: { ...live, ...plan[index].sizing },
    }));
  }, [liveSteps, isDemoMode, planChanged, pinnedPlan]);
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

  const flowGraph = useMemo(
    () => buildExecutionFlowGraph(graphSteps, liveExecutionEdges, locale),
    [graphSteps, liveExecutionEdges, locale]
  );

  const narrowScreen = useSyncExternalStore(subscribeToPhoneWidth, isPhoneWidth, () => false);
  const canShowFlowGraph = flowGraph.nodes.length >= 2;
  const showFlowGraph =
    canShowFlowGraph && (graphToggleOverride ?? (!narrowScreen && flowGraph.topology !== "linear"));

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

  const providerWithSign = walletProvider as SolanaInjectedProviderWithSign | null;
  const canSignSwap = Boolean(
    walletAddress &&
      (providerWithSign?.signAndSendTransaction ||
        typeof providerWithSign?.signTransaction === "function")
  );
  const pipelineLocked = !isDemoMode && !canSignMainnet("pipeline", "jupiter");
  const hasPending = Object.values(stepStates).some((state) => state.status === "submitted");
  const lockMessage = t(
    "Ví thật chỉ mô phỏng chuỗi lệnh. Mở Swap để xem và ký từng lệnh Jupiter.",
    "Live strategies are simulation only. Review and sign individual Jupiter swaps in Swap."
  );
  const mintDecimalsCacheRef = useRef<Map<string, number>>(new Map());

  const resolveSpotPriceUsd = useCallback(
    (mint: string, symbol: string) =>
      stepPriceUsd(mint, symbol, resolvedPool, bestPoolByMint) || snapshotPrices.get(mint)?.price || 0,
    [bestPoolByMint, resolvedPool, snapshotPrices]
  );

  const resolveAuthoritativeMintDecimals = useCallback(
    async (
      mint: string,
      priorSim?: ExtendedProtocolSimulateResponse,
      role: "input" | "output" = "input"
    ): Promise<number | null> => {
      const cleanMint = mint.trim();
      if (!cleanMint) return null;
      const known = KNOWN_MINT_DECIMALS[cleanMint];
      if (typeof known === "number" && Number.isInteger(known)) return known;

      const cached = mintDecimalsCacheRef.current.get(cleanMint);
      if (typeof cached === "number" && Number.isInteger(cached)) return cached;

      const poolWithDec = resolvedPool as SolanaPool & {
        baseDecimals?: number;
        quoteDecimals?: number;
      };
      if (
        cleanMint === resolvedPool.baseMint &&
        typeof poolWithDec.baseDecimals === "number" &&
        Number.isInteger(poolWithDec.baseDecimals) &&
        poolWithDec.baseDecimals >= 0 &&
        poolWithDec.baseDecimals <= 18
      ) {
        mintDecimalsCacheRef.current.set(cleanMint, poolWithDec.baseDecimals);
        return poolWithDec.baseDecimals;
      }
      if (
        cleanMint === resolvedPool.quoteMint &&
        typeof poolWithDec.quoteDecimals === "number" &&
        Number.isInteger(poolWithDec.quoteDecimals) &&
        poolWithDec.quoteDecimals >= 0 &&
        poolWithDec.quoteDecimals <= 18
      ) {
        mintDecimalsCacheRef.current.set(cleanMint, poolWithDec.quoteDecimals);
        return poolWithDec.quoteDecimals;
      }

      const matchedPool = bestPoolByMint.get(cleanMint) as
        | (SolanaPool & { baseDecimals?: number })
        | undefined;
      if (
        matchedPool &&
        typeof matchedPool.baseDecimals === "number" &&
        Number.isInteger(matchedPool.baseDecimals) &&
        matchedPool.baseDecimals >= 0 &&
        matchedPool.baseDecimals <= 18
      ) {
        mintDecimalsCacheRef.current.set(cleanMint, matchedPool.baseDecimals);
        return matchedPool.baseDecimals;
      }

      const paperPos = useWorkbenchStore.getState().paperWallet.positions[cleanMint];
      if (
        paperPos &&
        !isSyntheticDemoDefiMint(paperPos.mint) &&
        Number.isInteger(paperPos.decimals) &&
        paperPos.decimals >= 0 &&
        paperPos.decimals <= 18
      ) {
        mintDecimalsCacheRef.current.set(cleanMint, paperPos.decimals);
        return paperPos.decimals;
      }

      const simDec =
        role === "input" ? priorSim?.inputDecimals : priorSim?.outputDecimals;
      if (
        typeof simDec === "number" &&
        Number.isInteger(simDec) &&
        simDec >= 0 &&
        simDec <= 18
      ) {
        mintDecimalsCacheRef.current.set(cleanMint, simDec);
        return simDec;
      }

      try {
        const intelRes = await fetch(
          `/api/solana-intel?mint=${encodeURIComponent(cleanMint)}`
        );
        if (intelRes.ok) {
          const intelJson = (await intelRes.json().catch(() => ({}))) as {
            onChain?: { decimals?: number | null } | null;
          };
          const onChainDec = intelJson.onChain?.decimals;
          if (
            typeof onChainDec === "number" &&
            Number.isInteger(onChainDec) &&
            onChainDec >= 0 &&
            onChainDec <= 18
          ) {
            mintDecimalsCacheRef.current.set(cleanMint, onChainDec);
            return onChainDec;
          }
        }
      } catch {
        // Fall through to null so callers fail explicitly rather than guessing 6 decimals
      }

      return null;
    },
    [bestPoolByMint, resolvedPool]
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
          const auditStepId = resolvedSteps[upstreamAuditIdx].step.id;
          const auditStatus = statesMap[auditStepId]?.status;
          const auditDone =
            Boolean(options?.auditPassedInBatch) ||
            auditStatus === "executed" ||
            options?.activeRunOverride?.steps.find((s) => s.stepId === auditStepId)
              ?.state === "executed";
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
      allowDangerOverride,
      config.baseMint,
      flowGraph,
      isDemoMode,
      paperWallet,
      resolvedSteps,
      t,
    ]
  );

  const graphStepStatusById = useMemo<Record<string, GraphNodeRunStatus>>(() => {
    const map: Record<string, GraphNodeRunStatus> = {};
    resolvedSteps.forEach(({ step }, stepIdx) => {
      const st = stepStates[step.id];
      const isBusy =
        st?.status === "running" ||
        Boolean(st?.executing || st?.signing || st?.simulating);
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
        const lockReason = resolveStepDependencyLock(stepIdx, stepStates);
        map[step.id] = lockReason ? "idle" : "ready";
      }
    });
    return map;
  }, [resolvedSteps, stepStates, resolveStepDependencyLock]);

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
        txSignature?: string;
        summaryVi?: string;
        summaryEn?: string;
      },
      modeForRun: StrategyRunMode,
      scaleFactor = 1,
      runIdOverride?: string
    ) => {
      const nowIso = new Date().toISOString();
      const demoPlan = isDemoMode ? pinDemoPlan(resolvedSteps, scaleFactor) : undefined;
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
        const live = demoPlan?.[idx].sizing ?? entry.live;
        resolvedMap[entry.step.id] = {
          amountUsd: live.amountUsd,
          rangePct: live.rangePct,
          lowerRangePct: live.lowerRangePct,
          upperRangePct: live.upperRangePct,
        };
      }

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
          tradingMode: isDemoMode ? "demo" : "real",
          walletAddress: runWallet ?? undefined,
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
          ...(patch.txSignature ? { txSignature: patch.txSignature } : {}),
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

      if (isDemoMode) {
        if (pendingDemoStep.current || (!storeRecord && activeRunRef.current?.id === targetId)) return false;
        const generation = scopeGeneration.current;
        const valid = () => generation === scopeGeneration.current && !currentPlanIssue();
        pendingDemoStep.current = stepId;
        try {
          if (patch.settlement) {
            const { before, wallet } = patch.settlement;
            updatedRun.demoPlan ??= demoPlan;
            if (!await useWorkbenchStore.getState().commitDemoStep(before, wallet, updatedRun, stepId, valid)) return false;
          } else if (!await upsertStrategyRun(updatedRun, valid)) return false;
          if (generation !== scopeGeneration.current) return false;
        } finally {
          if (generation === scopeGeneration.current) pendingDemoStep.current = null;
        }
      } else {
        // Local persistence is separate from the status of any submitted transaction.
        void upsertStrategyRun(updatedRun).then(saved => {
          if (!saved) toast.warning(t(
            "Chưa lưu được lịch sử trên thiết bị. Hãy kiểm tra trạng thái giao dịch trước khi đóng trang hoặc thử lại.",
            "Could not save local history. Check transaction status before closing this page or retrying.",
          ), { id: "run-history-unsaved" });
        });
      }
      activeRunRef.current = updatedRun;
      setActiveRunId(updatedRun.id);
      return true;
    },
    [
      activeRunId,
      config,
      runWallet,
      isDemoMode,
      resolvedPool.priceUsd,
      resolvedSteps,
      currentPlanIssue,
      upsertStrategyRun,
      t,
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
      if (isDemoMode && stepStatesRef.current[step.id]?.demoReceipt) {
        return { status: "executed", response: stepStatesRef.current[step.id].response };
      }
      const issue = currentPlanIssue();
      if (issue) {
        setStepStates(prev => ({ ...prev, [step.id]: { status: "blocked", error: issue } }));
        return { status: "blocked", error: issue };
      }
      const generation = scopeGeneration.current;
      const amount = options?.overrideAmountUsd ?? live.amountUsd;
      const rawAmountUsd = isDemoMode ? amount : Math.round(amount * 100) / 100;
      const effectiveTokenQty = options?.overrideTokenAmountUi ??
        (isDemoMode ? demoTokenQuantity(step, live, activeRunRef.current) : live.tokenAmountUi ?? step.tokenAmountUi);
      const hasPositiveTokenQty =
        typeof effectiveTokenQty === "number" &&
        Number.isFinite(effectiveTokenQty) &&
        effectiveTokenQty > 0;
      const isAuditStep = step.protocol === "solana-audit" || step.actionKind === "audit";
      if (isDemoMode && (!Number.isFinite(rawAmountUsd) || (!isAuditStep && rawAmountUsd < 1 &&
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
          : step.inputMint || USDC_MINT;
        const rawTargetOutputMint = simUsesUpstreamLst
          ? upstreamJitoForSim!.outputMint
          : step.protocol === "kamino"
            ? step.outputMint || undefined
            : step.outputMint || config.baseMint;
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

        const payload = (await res.json()) as ProtocolSimulateResponse & {
          error?: string;
        };

        if (generation !== scopeGeneration.current || (isDemoMode && stepStatesRef.current[step.id]?.demoReceipt)) {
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
        if (generation !== scopeGeneration.current || (isDemoMode && stepStatesRef.current[step.id]?.demoReceipt)) {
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
      }
    },
    [
      config.baseMint,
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

  const signMainnetSwapStep = useCallback(
    async (
      step: ExecutionStepSpec,
      amountUsd: number,
      tokenAmountUi?: number
    ): Promise<{
      ok: boolean;
      submitted?: boolean;
      txSignature?: string;
      signature?: string;
      lastValidBlockHeight?: number | null;
      confirmationStatus?: "finalized" | "confirmed" | "processed" | "submitted" | "failed";
      confirmedSlot?: number | null;
      summaryVi?: string;
      summaryEn?: string;
      error?: string;
    }> => {
      const provider = walletProvider as SolanaInjectedProviderWithSign | null;
      if (
        !walletAddress ||
        (!provider?.signAndSendTransaction &&
          typeof provider?.signTransaction !== "function")
      ) {
        return {
          ok: false,
          error: t("Chưa kết nối ví Solana để ký", "Connect a Solana wallet to sign"),
        };
      }
      setStepStates((prev) => ({
        ...prev,
        [step.id]: {
          ...(prev[step.id] ?? { status: "idle" }),
          signing: true,
          signError: undefined,
        },
      }));

      try {
        const inputMint = step.inputMint || USDC_MINT;
        const outputMint = step.outputMint || config.baseMint;
        const slippageBps = step.slippageBps ?? 50;
        const priorSim = stepStatesRef.current[step.id]?.response;
        const isSell =
          step.actionKind === "sell" ||
          (isStableSymbol(step.outputSymbol) && !isStableSymbol(step.inputSymbol));

        let amountRaw = "";
        let inAmountUiForLog = amountUsd;

        if (inputMint === USDC_MINT) {
          amountRaw = uiAmountToRawString(amountUsd, 6);
        } else {
          // MEDIUM-3: Resolve authoritative token decimals (NEVER silently default unknown SPL mints to 6!)
          const inDecimals = await resolveAuthoritativeMintDecimals(
            inputMint,
            priorSim,
            "input"
          );
          if (inDecimals === null) {
            throw new Error(
              t(
                `Không xác định được số chữ số thập phân (decimals) của ${step.inputSymbol || inputMint.slice(0, 6)} — đã dừng ký để tránh sai lệch khối lượng.`,
                `Unable to resolve authoritative token decimals for ${step.inputSymbol || inputMint.slice(0, 6)} — signing aborted to prevent wrong amount scaling.`
              )
            );
          }

          if (
            typeof tokenAmountUi === "number" &&
            Number.isFinite(tokenAmountUi) &&
            tokenAmountUi > 0
          ) {
            inAmountUiForLog = tokenAmountUi;
            amountRaw = uiAmountToRawString(tokenAmountUi, inDecimals);
          } else if (
            typeof priorSim?.inAmountUi === "number" &&
            Number.isFinite(priorSim.inAmountUi) &&
            priorSim.inAmountUi > 0
          ) {
            inAmountUiForLog = priorSim.inAmountUi;
            amountRaw = uiAmountToRawString(priorSim.inAmountUi, inDecimals);
          } else {
            const usdcRaw = uiAmountToRawString(amountUsd, 6);
            const priceRes = await fetch(
              `/api/jupiter-quote?inputMint=${encodeURIComponent(
                USDC_MINT
              )}&outputMint=${encodeURIComponent(
                inputMint
              )}&amountRaw=${encodeURIComponent(usdcRaw)}&slippageBps=50&outputDecimals=${inDecimals}`
            );
            const priceJson = (await priceRes.json().catch(() => ({}))) as {
              outAmount?: string;
              quote?: { outAmount?: string; outAmountUi?: number | null };
            };
            const quotedOutRaw =
              priceJson?.quote?.outAmount ?? priceJson?.outAmount;
            if (
              priceRes.ok &&
              typeof quotedOutRaw === "string" &&
              /^\d+$/.test(quotedOutRaw) &&
              BigInt(quotedOutRaw) > BigInt(0)
            ) {
              amountRaw = quotedOutRaw;
              inAmountUiForLog =
                typeof priceJson?.quote?.outAmountUi === "number" &&
                Number.isFinite(priceJson.quote.outAmountUi) &&
                priceJson.quote.outAmountUi > 0
                  ? priceJson.quote.outAmountUi
                  : Number(quotedOutRaw) / 10 ** inDecimals;
            } else if (
              inputMint === resolvedPool.baseMint &&
              resolvedPool.priceUsd > 0
            ) {
              inAmountUiForLog = amountUsd / resolvedPool.priceUsd;
              amountRaw = uiAmountToRawString(inAmountUiForLog, inDecimals);
            }
          }
        }

        if (!amountRaw || amountRaw === "0") {
          throw new Error(
            t(
              "Không quy đổi được số lượng token đầu vào chính xác theo tỷ giá trực tiếp.",
              "Unable to resolve exact input token raw amount from live quote."
            )
          );
        }

        const sanitizedOutputSymbol =
          (step.outputSymbol || config.baseSymbol || "").trim().slice(0, 32) ||
          undefined;
        const outDecimals = await resolveAuthoritativeMintDecimals(
          outputMint,
          priorSim,
          "output"
        );
        // MEDIUM-3: Always forward priorSim.outAmountRaw (or live quote fallback) for zero-TOCTOU drift protection
        let expectedOutAmountRaw: string | undefined =
          typeof priorSim?.outAmountRaw === "string" &&
          /^\d+$/.test(priorSim.outAmountRaw) &&
          BigInt(priorSim.outAmountRaw) > BigInt(0)
            ? priorSim.outAmountRaw
            : typeof priorSim?.outAmount === "string" &&
                /^\d+$/.test(priorSim.outAmount) &&
                BigInt(priorSim.outAmount) > BigInt(0)
              ? priorSim.outAmount
              : typeof priorSim?.outAmountUi === "number" &&
                  Number.isFinite(priorSim.outAmountUi) &&
                  priorSim.outAmountUi > 0 &&
                  outDecimals !== null
                ? uiAmountToRawString(priorSim.outAmountUi, outDecimals)
                : undefined;

        if (!expectedOutAmountRaw) {
          try {
            const qParams = new URLSearchParams({
              inputMint,
              outputMint,
              amountRaw,
              slippageBps: String(slippageBps),
              ...(outDecimals !== null ? { outputDecimals: String(outDecimals) } : {}),
            });
            const qRes = await fetch(`/api/jupiter-quote?${qParams.toString()}`);
            const qJson = (await qRes.json().catch(() => ({}))) as {
              outAmount?: string;
              quote?: { outAmount?: string } | null;
            };
            const qOut = qJson?.quote?.outAmount ?? qJson?.outAmount;
            if (
              qRes.ok &&
              typeof qOut === "string" &&
              /^\d+$/.test(qOut) &&
              BigInt(qOut) > BigInt(0)
            ) {
              expectedOutAmountRaw = qOut;
            }
          } catch {
            // Proceed cleanly if quote pre-fetch fails; /api/jupiter-swap still runs exact simulation
          }
        }

        const res = await fetch("/api/jupiter-swap", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            inputMint,
            outputMint,
            amountRaw,
            slippageBps,
            userPublicKey: walletAddress,
            ...(sanitizedOutputSymbol
              ? { outputSymbol: sanitizedOutputSymbol }
              : {}),
            ...(expectedOutAmountRaw && /^\d+$/.test(expectedOutAmountRaw)
              ? { expectedOutAmountRaw }
              : {}),
            riskOverrideConfirmed: allowDangerOverride,
          }),
        });
        const swapJson = (await res.json()) as {
          swapTransaction?: string;
          lastValidBlockHeight?: number | null;
          outAmount?: string;
          priceImpactPct?: number;
          routeLabels?: string[];
          error?: string;
        };
        if (!res.ok || !swapJson.swapTransaction) {
          throw new Error(
            swapJson.error || `Swap builder returned HTTP ${res.status}`
          );
        }

        // Client-side guard against adverse live quote drift between pre-flight simulation and signing
        const simOutRawStr = expectedOutAmountRaw ?? null;
        const liveOutRawStr =
          typeof swapJson.outAmount === "string" && /^\d+$/.test(swapJson.outAmount)
            ? swapJson.outAmount
            : null;
        if (simOutRawStr && liveOutRawStr) {
          const simOutBig = BigInt(simOutRawStr);
          const liveOutBig = BigInt(liveOutRawStr);
          if (simOutBig > BigInt(0) && liveOutBig > BigInt(0) && liveOutBig < simOutBig) {
            const maxDriftBps = Math.min(9_999, Math.max(0, Math.round(slippageBps + 50)));
            const dropNumer = (simOutBig - liveOutBig) * BigInt(10_000);
            if (dropNumer > simOutBig * BigInt(maxDriftBps)) {
              const dropBps = Number(dropNumer / simOutBig);
              const dropPctStr = (dropBps / 100).toFixed(2);
              const tolPctStr = (maxDriftBps / 100).toFixed(2);
              throw new Error(
                t(
                  `Báo giá thực tế vừa sụt giảm ${dropPctStr}% so với mô phỏng (vượt ngưỡng cho phép ${tolPctStr}%) — đã tự hủy ký giao dịch để bảo vệ ví.`,
                  `Live swap output dropped ${dropPctStr}% below simulated quote (exceeds ${tolPctStr}% tolerance) — signing aborted to protect wallet.`
                )
              );
            }
          }
        }

        const versionedTx = VersionedTransaction.deserialize(
          base64ToBytes(swapJson.swapTransaction)
        );
        let signature = "";
        if (provider.signAndSendTransaction) {
          const signed = await provider.signAndSendTransaction(versionedTx);
          signature =
            typeof signed === "string"
              ? signed
              : signed && typeof signed === "object" && "signature" in signed
                ? String(signed.signature)
                : "";
        } else if (typeof provider.signTransaction === "function") {
          const walletSignedRaw = await provider.signTransaction(versionedTx);
          const signedTx =
            walletSignedRaw instanceof Uint8Array
              ? VersionedTransaction.deserialize(walletSignedRaw)
              : walletSignedRaw;
          const sendRes = await fetch("/api/solana-send", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              signedTransactionBase64: bytesToBase64(signedTx.serialize()),
              skipPreflight: false,
            }),
          });
          const sendJson = (await sendRes.json().catch(() => ({}))) as {
            ok?: boolean;
            signature?: string;
            error?: string;
          };
          if (!sendRes.ok || !sendJson.ok || !sendJson.signature) {
            throw new Error(
              sendJson.error ||
                `Transaction broadcast failed (HTTP ${sendRes.status})`
            );
          }
          signature = sendJson.signature;
        }

        if (!signature) {
          throw new Error(
            t(
              "Ví không trả về chữ ký giao dịch.",
              "Wallet did not return a transaction signature."
            )
          );
        }

        const priorRes = stepStatesRef.current[step.id]?.response;
        const txLastValidBh =
          typeof swapJson.lastValidBlockHeight === "number" &&
          Number.isFinite(swapJson.lastValidBlockHeight)
            ? swapJson.lastValidBlockHeight
            : null;

        setStepStates((prev) => ({
          ...prev,
          [step.id]: {
            ...(prev[step.id] ?? { status: "running" }),
            status: "running",
            signing: true,
            txSignature: signature,
            lastValidBlockHeight: txLastValidBh,
            executedSummaryVi: "Đã gửi giao dịch — đang chờ xác nhận...",
            executedSummaryEn: "Submitted — awaiting confirmation...",
          },
        }));

        // HIGH-1: Poll /api/solana-confirm up to ~30s passing lastValidBlockHeight
        const pollRes = await pollSolanaConfirmation(signature, {
          lastValidBlockHeight: txLastValidBh,
          maxAttempts: MAINNET_CONFIRM_MAX_ATTEMPTS,
          intervalMs: MAINNET_CONFIRM_POLL_INTERVAL_MS,
          fallbackSlot: priorRes?.slot ?? null,
        });
        const confirmedSlot = pollRes.slot;
        const confirmationStatus:
          | "finalized"
          | "confirmed"
          | "processed"
          | "submitted"
          | "failed" =
          pollRes.status === "expired" ? "failed" : pollRes.status;
        const confirmErrText = pollRes.errText;

        const fallbackOutUi =
          liveOutRawStr && outDecimals !== null
            ? Number(liveOutRawStr) / 10 ** outDecimals
            : 0;
        recordLiveTrade({
          id: `live_${Date.now().toString(36)}`,
          walletAddress,
          side: isSell ? "sell" : "buy",
          mint: isSell ? inputMint : outputMint,
          symbol: isSell
            ? step.inputSymbol || config.baseSymbol
            : step.outputSymbol || config.baseSymbol,
          inAmountUi: inAmountUiForLog,
          inSymbol: step.inputSymbol || "USDC",
          outAmountUi: priorRes?.outAmountUi ?? fallbackOutUi,
          outSymbol: step.outputSymbol || config.baseSymbol,
          notionalUsd: amountUsd,
          priceImpactPct:
            priorRes?.priceImpactPct ?? swapJson.priceImpactPct ?? 0,
          routeLabels:
            priorRes?.programsInvoked && priorRes.programsInvoked.length > 0
              ? priorRes.programsInvoked
              : swapJson.routeLabels && swapJson.routeLabels.length > 0
                ? swapJson.routeLabels
                : ["Jupiter v6"],
          signature,
          mainnetSlot: confirmedSlot,
          unitsConsumed: priorRes?.unitsConsumed ?? null,
          confirmationStatus,
          timestamp: new Date().toISOString(),
        });
        requestWalletRefresh();

        if (pollRes.status === "failed" || pollRes.status === "expired") {
          const failMsgVi =
            pollRes.status === "expired"
              ? "Blockhash giao dịch đã hết hạn trước khi xác nhận — quy trình đã dừng."
              : confirmErrText
                ? `Giao dịch bị revert khi xác nhận: ${confirmErrText}`
                : "Giao dịch thất bại khi xác nhận — quy trình đã dừng để bảo vệ vốn.";
          const failMsgEn =
            pollRes.status === "expired"
              ? "Transaction blockhash expired before confirmation — pipeline halted."
              : confirmErrText
                ? `Transaction reverted during confirmation: ${confirmErrText}`
                : "Transaction reverted during confirmation — pipeline halted.";
          const failMsg = isVi ? failMsgVi : failMsgEn;
          const failState: StepRunState = {
            ...(stepStatesRef.current[step.id] ?? { status: "error" }),
            status: "error",
            signing: false,
            executing: false,
            txSignature: signature,
            lastValidBlockHeight: txLastValidBh,
            signError: failMsg,
            executedSummaryVi: failMsgVi,
            executedSummaryEn: failMsgEn,
          };
          stepStatesRef.current = { ...stepStatesRef.current, [step.id]: failState };
          setStepStates((prev) => ({ ...prev, [step.id]: failState }));
          return {
            ok: false,
            txSignature: signature,
            signature,
            lastValidBlockHeight: txLastValidBh,
            confirmationStatus: "failed",
            confirmedSlot,
            summaryVi: failMsgVi,
            summaryEn: failMsgEn,
            error: failMsg,
          };
        }

        const amtStr = Math.round(amountUsd).toLocaleString("en-US");
        const slotPart =
          confirmedSlot !== null
            ? ` · Slot #${confirmedSlot.toLocaleString("en-US")}`
            : "";
        const isConfirmedOnChain =
          pollRes.status === "finalized" || pollRes.status === "confirmed";

        // HIGH-1: NEVER mark unconfirmed "submitted"/"processed" TXs as "executed"!
        if (!isConfirmedOnChain) {
          const pendingVi = `Đã gửi Swap $${amtStr} · Chờ xác nhận${slotPart}`;
          const pendingEn = `Submitted $${amtStr} swap · Pending confirmation${slotPart}`;
          const pendingErr = isVi ? pendingVi : pendingEn;
          const submittedState: StepRunState = {
            ...(stepStatesRef.current[step.id] ?? { status: "submitted" }),
            status: "submitted",
            signing: false,
            executing: false,
            txSignature: signature,
            lastValidBlockHeight: txLastValidBh,
            signError: undefined,
            error: undefined,
            executedSummaryVi: pendingVi,
            executedSummaryEn: pendingEn,
          };
          stepStatesRef.current = {
            ...stepStatesRef.current,
            [step.id]: submittedState,
          };
          setStepStates((prev) => ({ ...prev, [step.id]: submittedState }));
          toast.warning(
            t(
              "Đã gửi giao dịch · Chờ xác nhận",
              "TX Submitted · Pending Confirmation"
            ),
            {
              description: t(
                `TX ${signature.slice(0, 8)}…${signature.slice(-6)} chưa đạt finality sau ~30s — bấm "Kiểm tra xác nhận" hoặc kiểm tra Solscan trước khi tiếp tục.`,
                `TX ${signature.slice(0, 8)}…${signature.slice(-6)} has not finalized after ~30s — click "Check finality" or verify on Solscan before continuing.`
              ),
            }
          );
          return {
            ok: false,
            submitted: true,
            txSignature: signature,
            signature,
            lastValidBlockHeight: txLastValidBh,
            confirmationStatus,
            confirmedSlot,
            summaryVi: pendingVi,
            summaryEn: pendingEn,
            error: pendingErr,
          };
        }

        const summaryVi = `Đã xác nhận Swap $${amtStr}${slotPart}`;
        const summaryEn = `Confirmed $${amtStr} swap${slotPart}`;
        const confirmedState: StepRunState = {
          ...(stepStatesRef.current[step.id] ?? { status: "executed" }),
          status: "executed",
          signing: false,
          executing: false,
          txSignature: signature,
          lastValidBlockHeight: txLastValidBh,
          signError: undefined,
          error: undefined,
          executedAmountUsd: amountUsd,
          executedSummaryVi: summaryVi,
          executedSummaryEn: summaryEn,
        };
        stepStatesRef.current = {
          ...stepStatesRef.current,
          [step.id]: confirmedState,
        };
        setStepStates((prev) => ({ ...prev, [step.id]: confirmedState }));
        return {
          ok: true,
          txSignature: signature,
          signature,
          lastValidBlockHeight: txLastValidBh,
          confirmationStatus,
          confirmedSlot,
          summaryVi,
          summaryEn,
        };
      } catch (err) {
        const msg =
          err instanceof Error
            ? err.message
            : t(
                "Đã hủy hoặc từ chối ký trên ví",
                "Swap cancelled or rejected in wallet"
              );
        setStepStates((prev) => ({
          ...prev,
          [step.id]: {
            ...(prev[step.id] ?? { status: "error" }),
            status: "error",
            signing: false,
            executing: false,
            signError: msg,
          },
        }));
        return { ok: false, error: msg };
      }
    },
    [
      allowDangerOverride,
      walletAddress,
      walletProvider,
      config.baseMint,
      config.baseSymbol,
      isVi,
      resolvedPool.baseMint,
      resolvedPool.priceUsd,
      resolveAuthoritativeMintDecimals,
      recordLiveTrade,
      requestWalletRefresh,
      t,
    ]
  );

  /**
   * Builds, preflight-verifies, signs, and confirms REAL Solana Mainnet transactions
   * via `POST /api/protocol-tx` for Jito, Kamino, Orca, Raydium, and Meteora.
   * Ephemeral LP position keypairs (Orca/Meteora/Raydium) are generated strictly client-side,
   * signed AFTER the wallet provider's `signTransaction` (preventing Lighthouse/priority-fee
   * mutation hazards), and submitted via `POST /api/solana-send`.
   */
  const signMainnetProtocolStep = useCallback(
    async (
      step: ExecutionStepSpec,
      live: {
        amountUsd: number;
        rangePct?: number;
        lowerRangePct?: number;
        upperRangePct?: number;
        tokenAmountUi?: number;
        collateralAmountUsd?: number;
      },
      options?: {
        overrideAmountUsd?: number;
        overrideTokenAmountUi?: number;
        overrideCollateralAmountUsd?: number;
      }
    ): Promise<{
      ok: boolean;
      submitted?: boolean;
      txSignature?: string;
      signature?: string;
      lastValidBlockHeight?: number | null;
      confirmationStatus?: "finalized" | "confirmed" | "processed" | "submitted" | "failed";
      confirmedSlot?: number | null;
      summaryVi?: string;
      summaryEn?: string;
      error?: string;
    }> => {
      const provider = walletProvider as SolanaInjectedProviderWithSign | null;
      if (
        !walletAddress ||
        (!provider?.signAndSendTransaction &&
          typeof provider?.signTransaction !== "function")
      ) {
        return {
          ok: false,
          error: t("Chưa kết nối ví Solana để ký", "Connect a Solana wallet to sign"),
        };
      }
      if (
        step.protocol !== "jito" &&
        step.protocol !== "kamino" &&
        step.protocol !== "orca" &&
        step.protocol !== "raydium" &&
        step.protocol !== "meteora"
      ) {
        return {
          ok: false,
          error: t("Giao thức không hỗ trợ ký trực tiếp", "Protocol does not support direct TX signing"),
        };
      }

      setStepStates((prev) => ({
        ...prev,
        [step.id]: {
          ...(prev[step.id] ?? { status: "idle" }),
          signing: true,
          signError: undefined,
        },
      }));

      try {
        const effectiveAmountUsd = Math.max(
          1,
          Math.round((options?.overrideAmountUsd ?? live.amountUsd) * 100) / 100
        );
        const tokenAmountUi =
          options?.overrideTokenAmountUi ?? live.tokenAmountUi ?? step.tokenAmountUi;
        const hasTokenQty =
          typeof tokenAmountUi === "number" &&
          Number.isFinite(tokenAmountUi) &&
          tokenAmountUi > 0;

        // HIGH-4: Generate client-side ephemeral positionMint for Orca, Meteora, AND Raydium CLMM LP deposits
        const needsClientPositionKp =
          (step.protocol === "orca" ||
            step.protocol === "meteora" ||
            step.protocol === "raydium") &&
          step.actionKind !== "lp-withdraw";
        const ephemeralPositionKp = needsClientPositionKp
          ? Keypair.generate()
          : null;

        const isClmmProtocol =
          step.protocol === "orca" ||
          step.protocol === "raydium" ||
          step.protocol === "meteora";
        const effectiveInputMint = step.inputMint || USDC_MINT;
        const rawTargetOutputMint =
          step.protocol === "kamino"
            ? step.outputMint || USDC_MINT
            : step.outputMint || config.baseMint;
        const usesSecondaryMintPair = Boolean(
          isClmmProtocol &&
            step.secondaryInputMint &&
            effectiveInputMint &&
            rawTargetOutputMint === effectiveInputMint &&
            step.secondaryInputMint !== effectiveInputMint
        );
        const targetOutputMint = usesSecondaryMintPair
          ? step.secondaryInputMint!
          : rawTargetOutputMint;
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
        const safePoolAddress = isNonUsdSecondaryPair
          ? explicitStepPoolMatchesPair
            ? step.poolAddress?.trim() || undefined
            : undefined
          : resolveSafePoolAddressForMint(
              usesSecondaryMintPair ? rawTargetOutputMint : targetOutputMint,
              step.poolAddress
            );
        const mappedActionKind =
          step.protocol === "kamino" && step.actionKind === "lp-withdraw"
            ? "kamino-withdraw"
            : step.actionKind === "kamino-collateral"
              ? "kamino-borrow"
              : step.actionKind;
        const effectiveCollateralUsd =
          options?.overrideCollateralAmountUsd ??
          live.collateralAmountUsd ??
          step.collateralAmountUsd;

        const protocolTxPayload = {
          protocol: step.protocol,
          ...(mappedActionKind &&
          mappedActionKind !== "audit" &&
          mappedActionKind !== "hold" &&
          mappedActionKind !== "external-manual"
            ? { actionKind: mappedActionKind }
            : {}),
          userPublicKey: walletAddress,
          inputMint: effectiveInputMint,
          outputMint: targetOutputMint,
          outputSymbol: (step.outputSymbol || config.baseSymbol || "").trim().slice(0, 32) || undefined,
          ...(safePoolAddress ? { poolAddress: safePoolAddress } : {}),
          ...(ephemeralPositionKp
            ? { positionMint: ephemeralPositionKp.publicKey.toBase58() }
            : {}),
          amountUsd: effectiveAmountUsd,
          ...(hasTokenQty ? { inputAmountUi: tokenAmountUi } : {}),
          ...(step.protocol === "kamino" && isKaminoBorrowAction(step)
            ? {
                borrowAmountUsd: effectiveAmountUsd,
                ...(hasTokenQty ? { collateralAmountUi: tokenAmountUi } : {}),
                ...(typeof effectiveCollateralUsd === "number" &&
                Number.isFinite(effectiveCollateralUsd) &&
                effectiveCollateralUsd > 0
                  ? { collateralAmountUsd: effectiveCollateralUsd }
                  : {}),
              }
            : {}),
          rangePct: live.rangePct ?? step.rangePct,
          lowerRangePct: live.lowerRangePct ?? step.lowerRangePct,
          upperRangePct: live.upperRangePct ?? step.upperRangePct,
          slippageBps: Math.max(10, Math.min(500, step.slippageBps ?? 50)),
          riskOverrideConfirmed: allowDangerOverride,
          dryRunMode: false,
        };

        const fetchProtocolTxBundle = async (): Promise<ProtocolTxResponse> => {
          const txRes = await fetch("/api/protocol-tx", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(protocolTxPayload),
          });
          const txJson = (await txRes.json()) as ProtocolTxResponse & { error?: string };
          if (
            !txRes.ok ||
            !txJson.ok ||
            !Array.isArray(txJson.transactions) ||
            txJson.transactions.length === 0 ||
            !txJson.simulation?.targetProgramInvoked
          ) {
            throw new Error(
              txJson.error ||
                txJson.simulation?.errSummary ||
                txJson.warningVi ||
                `Protocol transaction builder returned HTTP ${txRes.status}`
            );
          }
          return txJson;
        };

        const isKaminoSetupTx = (tx?: BuiltProtocolTransaction): boolean => {
          if (!tx) return false;
          const labelCombined = `${tx.labelEn ?? ""} ${tx.labelVi ?? ""}`;
          return /setup|khởi tạo/i.test(labelCombined) || /\b1\/2\b/.test(labelCombined);
        };

        let activeTxJson = await fetchProtocolTxBundle();

        type PollStatus =
          | "finalized"
          | "confirmed"
          | "processed"
          | "submitted"
          | "failed"
          | "expired";
        const execProgress: {
          lastSignature: string;
          lastValidBh: number | null;
          lastPollStatus: PollStatus;
          confirmedSlot: number | null;
          confirmErrText: string | null;
        } = {
          lastSignature: "",
          lastValidBh: null,
          lastPollStatus: "submitted",
          confirmedSlot: activeTxJson.simulation.slot ?? null,
          confirmErrText: null,
        };

        const signBroadcastAndConfirmTx = async (
          builtTx: BuiltProtocolTransaction
        ): Promise<boolean> => {
          const versionedTx = VersionedTransaction.deserialize(
            base64ToBytes(builtTx.transactionBase64)
          );
          const needsEphemeralSign = Boolean(
            ephemeralPositionKp &&
              Array.isArray(builtTx.requiredClientSigners) &&
              builtTx.requiredClientSigners.includes(
                ephemeralPositionKp.publicKey.toBase58()
              )
          );

          let signature = "";
          if (needsEphemeralSign && ephemeralPositionKp) {
            // HIGH-4: Prefer walletProvider.signTransaction FIRST, THEN ephemeralPositionKp signs,
            // THEN broadcast via POST /api/solana-send so wallet Lighthouse/priority-fee mutations
            // NEVER invalidate the ephemeral keypair's signature!
            if (typeof provider.signTransaction === "function") {
              const walletSignedRaw = await provider.signTransaction(versionedTx);
              const walletSignedTx =
                walletSignedRaw instanceof Uint8Array
                  ? VersionedTransaction.deserialize(walletSignedRaw)
                  : walletSignedRaw;
              walletSignedTx.sign([ephemeralPositionKp]);
              const signedTxBase64 = bytesToBase64(walletSignedTx.serialize());
              const sendRes = await fetch("/api/solana-send", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  signedTransactionBase64: signedTxBase64,
                  skipPreflight: false,
                }),
              });
              const sendJson = (await sendRes.json().catch(() => ({}))) as {
                ok?: boolean;
                signature?: string;
                endpoint?: string;
                error?: string;
                code?: string;
              };
              if (!sendRes.ok || !sendJson.ok || !sendJson.signature) {
                throw new Error(
                  sendJson.error ||
                    `Transaction broadcast failed (HTTP ${sendRes.status})`
                );
              }
              signature = sendJson.signature;
            } else if (provider.signAndSendTransaction) {
              // Fallback ONLY when wallet provider does not implement signTransaction
              versionedTx.sign([ephemeralPositionKp]);
              const signed = await provider.signAndSendTransaction(versionedTx);
              signature =
                typeof signed === "string"
                  ? signed
                  : signed && typeof signed === "object" && "signature" in signed
                    ? String(signed.signature)
                    : "";
            }
          } else if (provider.signAndSendTransaction) {
            const signed = await provider.signAndSendTransaction(versionedTx);
            signature =
              typeof signed === "string"
                ? signed
                : signed && typeof signed === "object" && "signature" in signed
                  ? String(signed.signature)
                  : "";
          } else if (typeof provider.signTransaction === "function") {
            const walletSignedRaw = await provider.signTransaction(versionedTx);
            const walletSignedTx =
              walletSignedRaw instanceof Uint8Array
                ? VersionedTransaction.deserialize(walletSignedRaw)
                : walletSignedRaw;
            const sendRes = await fetch("/api/solana-send", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                signedTransactionBase64: bytesToBase64(walletSignedTx.serialize()),
                skipPreflight: false,
              }),
            });
            const sendJson = (await sendRes.json().catch(() => ({}))) as {
              ok?: boolean;
              signature?: string;
              error?: string;
            };
            if (!sendRes.ok || !sendJson.ok || !sendJson.signature) {
              throw new Error(
                sendJson.error ||
                  `Transaction broadcast failed (HTTP ${sendRes.status})`
              );
            }
            signature = sendJson.signature;
          }

          if (!signature) {
            throw new Error(
              t(
                "Ví không trả về chữ ký giao dịch.",
                "Wallet did not return a transaction signature."
              )
            );
          }
          execProgress.lastSignature = signature;
          execProgress.lastValidBh =
            typeof builtTx.lastValidBlockHeight === "number" &&
            Number.isFinite(builtTx.lastValidBlockHeight)
              ? builtTx.lastValidBlockHeight
              : null;

          setStepStates((prev) => ({
            ...prev,
            [step.id]: {
              ...(prev[step.id] ?? { status: "running" }),
              status: "running",
              signing: true,
              txSignature: signature,
              lastValidBlockHeight: execProgress.lastValidBh,
              executedSummaryVi: "Đã gửi giao dịch — đang chờ xác nhận...",
              executedSummaryEn: "Submitted — awaiting confirmation...",
            },
          }));

          // HIGH-1: Poll /api/solana-confirm up to ~30s passing lastValidBlockHeight
          const pollRes = await pollSolanaConfirmation(signature, {
            lastValidBlockHeight: execProgress.lastValidBh,
            maxAttempts: MAINNET_CONFIRM_MAX_ATTEMPTS,
            intervalMs: MAINNET_CONFIRM_POLL_INTERVAL_MS,
            fallbackSlot: execProgress.confirmedSlot,
          });
          execProgress.lastPollStatus = pollRes.status;
          execProgress.confirmedSlot = pollRes.slot;
          execProgress.confirmErrText = pollRes.errText;

          return pollRes.status === "confirmed" || pollRes.status === "finalized";
        };

        // MEDIUM-3: For Kamino 2-TX Setup + Action bundles, after TX #1 (Setup) confirms on-chain,
        // rebuild & preflight-simulate the main deposit/borrow TX via POST /api/protocol-tx so it uses
        // a FRESH recentBlockhash and fresh post-setup on-chain obligation state.
        const isKaminoSetupSplit =
          step.protocol === "kamino" &&
          activeTxJson.transactions.length > 1 &&
          isKaminoSetupTx(activeTxJson.transactions[0]);

        if (isKaminoSetupSplit) {
          const setupConfirmed = await signBroadcastAndConfirmTx(
            activeTxJson.transactions[0]
          );
          if (setupConfirmed) {
            setStepStates((prev) => ({
              ...prev,
              [step.id]: {
                ...(prev[step.id] ?? { status: "running" }),
                status: "running",
                signing: true,
                executedSummaryVi:
                  "Đã khởi tạo tài khoản Kamino (1/2) — đang tạo giao dịch chính với blockhash mới...",
                executedSummaryEn:
                  "Kamino account setup confirmed (1/2) — rebuilding main transaction with fresh blockhash...",
              },
            }));
            const rebuiltTxJson = await fetchProtocolTxBundle();
            activeTxJson = rebuiltTxJson;
            execProgress.confirmedSlot =
              rebuiltTxJson.simulation.slot ?? execProgress.confirmedSlot;
            const remainingTxs =
              rebuiltTxJson.transactions.length > 1 &&
              isKaminoSetupTx(rebuiltTxJson.transactions[0])
                ? rebuiltTxJson.transactions.slice(1)
                : rebuiltTxJson.transactions;
            for (const nextTx of remainingTxs) {
              const confirmed = await signBroadcastAndConfirmTx(nextTx);
              if (!confirmed) break;
            }
          }
        } else {
          for (const builtTx of activeTxJson.transactions) {
            // Halt immediately if a TX in a multi-TX bundle fails, expires, OR hasn't reached confirmed/finalized
            const confirmed = await signBroadcastAndConfirmTx(builtTx);
            if (!confirmed) break;
          }
        }

        const {
          lastSignature,
          lastValidBh,
          lastPollStatus,
          confirmedSlot,
          confirmErrText,
        } = execProgress;

        const confirmationStatus:
          | "finalized"
          | "confirmed"
          | "processed"
          | "submitted"
          | "failed" =
          lastPollStatus === "expired" ? "failed" : lastPollStatus;

        recordLiveTrade({
          id: `live_${step.protocol}_${Date.now().toString(36)}`,
          walletAddress,
          side: step.actionKind === "unstake" || step.actionKind === "lp-withdraw" ? "sell" : "buy",
          mint: targetOutputMint,
          symbol: step.outputSymbol || config.baseSymbol,
          inAmountUi: activeTxJson.inAmountUi ?? effectiveAmountUsd,
          inSymbol: step.inputSymbol || "SOL",
          outAmountUi: activeTxJson.outAmountUi ?? 0,
          outSymbol: activeTxJson.outSymbol || step.outputSymbol || config.baseSymbol,
          notionalUsd: effectiveAmountUsd,
          priceImpactPct: activeTxJson.priceImpactPct ?? 0,
          routeLabels:
            activeTxJson.simulation.programsInvoked.length > 0
              ? activeTxJson.simulation.programsInvoked
              : [PROTOCOL_DISPLAY_LABELS[step.protocol]],
          signature: lastSignature,
          mainnetSlot: confirmedSlot,
          unitsConsumed: activeTxJson.simulation.unitsConsumed ?? null,
          confirmationStatus,
          timestamp: new Date().toISOString(),
        });
        requestWalletRefresh();

        const protoName = PROTOCOL_DISPLAY_LABELS[step.protocol];
        if (lastPollStatus === "failed" || lastPollStatus === "expired") {
          const failMsgVi =
            lastPollStatus === "expired"
              ? `Blockhash giao dịch ${protoName} đã hết hạn trước khi xác nhận.`
              : confirmErrText
                ? `Giao dịch ${protoName} bị revert: ${confirmErrText}`
                : `Giao dịch ${protoName} thất bại.`;
          const failMsgEn =
            lastPollStatus === "expired"
              ? `${protoName} transaction blockhash expired before confirmation.`
              : confirmErrText
                ? `${protoName} transaction reverted: ${confirmErrText}`
                : `${protoName} transaction failed.`;
          const failMsg = isVi ? failMsgVi : failMsgEn;
          const failState: StepRunState = {
            ...(stepStatesRef.current[step.id] ?? { status: "error" }),
            status: "error",
            signing: false,
            executing: false,
            txSignature: lastSignature || undefined,
            lastValidBlockHeight: lastValidBh,
            signError: failMsg,
            executedSummaryVi: failMsgVi,
            executedSummaryEn: failMsgEn,
          };
          stepStatesRef.current = { ...stepStatesRef.current, [step.id]: failState };
          setStepStates((prev) => ({ ...prev, [step.id]: failState }));
          return {
            ok: false,
            txSignature: lastSignature || undefined,
            signature: lastSignature || undefined,
            lastValidBlockHeight: lastValidBh,
            confirmationStatus: "failed",
            confirmedSlot,
            summaryVi: failMsgVi,
            summaryEn: failMsgEn,
            error: failMsg,
          };
        }

        const slotPart =
          confirmedSlot !== null
            ? ` · Slot #${confirmedSlot.toLocaleString("en-US")}`
            : "";
        const isConfirmedOnChain =
          lastPollStatus === "finalized" || lastPollStatus === "confirmed";

        // HIGH-1: NEVER mark unconfirmed "submitted"/"processed" TXs as "executed"!
        if (!isConfirmedOnChain) {
          const pendingVi = `Đã gửi ${protoName} · Chờ xác nhận${slotPart}`;
          const pendingEn = `Submitted ${protoName} · Pending confirmation${slotPart}`;
          const pendingErr = isVi ? pendingVi : pendingEn;
          const submittedState: StepRunState = {
            ...(stepStatesRef.current[step.id] ?? { status: "submitted" }),
            status: "submitted",
            signing: false,
            executing: false,
            txSignature: lastSignature || undefined,
            lastValidBlockHeight: lastValidBh,
            signError: undefined,
            error: undefined,
            executedSummaryVi: pendingVi,
            executedSummaryEn: pendingEn,
          };
          stepStatesRef.current = {
            ...stepStatesRef.current,
            [step.id]: submittedState,
          };
          setStepStates((prev) => ({ ...prev, [step.id]: submittedState }));
          toast.warning(
            t(
              `Đã gửi ${protoName} · Chờ xác nhận`,
              `${protoName} TX Submitted · Pending Confirmation`
            ),
            {
              description: lastSignature
                ? t(
                    `TX ${lastSignature.slice(0, 8)}…${lastSignature.slice(-6)} chưa đạt finality sau ~30s — bấm "Kiểm tra xác nhận" hoặc xem Solscan trước khi chạy bước tiếp theo.`,
                    `TX ${lastSignature.slice(0, 8)}…${lastSignature.slice(-6)} has not finalized after ~30s — click "Check finality" or inspect Solscan before continuing.`
                  )
                : pendingErr,
            }
          );
          return {
            ok: false,
            submitted: true,
            txSignature: lastSignature || undefined,
            signature: lastSignature || undefined,
            lastValidBlockHeight: lastValidBh,
            confirmationStatus,
            confirmedSlot,
            summaryVi: pendingVi,
            summaryEn: pendingEn,
            error: pendingErr,
          };
        }

        const summaryVi = `Đã xác nhận ${protoName}${slotPart}`;
        const summaryEn = `Confirmed ${protoName}${slotPart}`;
        const confirmedState: StepRunState = {
          ...(stepStatesRef.current[step.id] ?? { status: "executed" }),
          status: "executed",
          signing: false,
          executing: false,
          txSignature: lastSignature || undefined,
          lastValidBlockHeight: lastValidBh,
          signError: undefined,
          error: undefined,
          executedAmountUsd: effectiveAmountUsd,
          executedSummaryVi: summaryVi,
          executedSummaryEn: summaryEn,
        };
        stepStatesRef.current = {
          ...stepStatesRef.current,
          [step.id]: confirmedState,
        };
        setStepStates((prev) => ({ ...prev, [step.id]: confirmedState }));

        return {
          ok: true,
          txSignature: lastSignature || undefined,
          signature: lastSignature || undefined,
          lastValidBlockHeight: lastValidBh,
          confirmationStatus,
          confirmedSlot,
          summaryVi,
          summaryEn,
        };
      } catch (err) {
        const msg =
          err instanceof Error
            ? err.message
            : t(
                "Đã hủy hoặc từ chối ký giao dịch trên ví",
                "Protocol transaction cancelled or rejected in wallet"
              );
        setStepStates((prev) => ({
          ...prev,
          [step.id]: {
            ...(prev[step.id] ?? { status: "error" }),
            status: "error",
            signing: false,
            executing: false,
            signError: msg,
          },
        }));
        return { ok: false, error: msg };
      }
    },
    [
      allowDangerOverride,
      config.baseMint,
      config.baseSymbol,
      isVi,
      recordLiveTrade,
      requestWalletRefresh,
      resolvedPool.address,
      resolvedPool.baseMint,
      resolvedPool.quoteMint,
      resolveSafePoolAddressForMint,
      t,
      walletAddress,
      walletProvider,
    ]
  );

  const recheckSubmittedStepConfirmation = useCallback(
    async (step: ExecutionStepSpec, liveAmountUsd: number) => {
      const curState = stepStatesRef.current[step.id];
      const signature = curState?.txSignature;
      if (!signature || curState?.checkingConfirm) return;

      setStepStates((prev) => ({
        ...prev,
        [step.id]: {
          ...(prev[step.id] ?? { status: "submitted" }),
          checkingConfirm: true,
        },
      }));

      try {
        const pollRes = await pollSolanaConfirmation(signature, {
          lastValidBlockHeight: curState.lastValidBlockHeight ?? null,
          maxAttempts: 3,
          intervalMs: 1_500,
          initialDelayMs: 0,
          fallbackSlot: curState.response?.slot ?? null,
        });
        const protoName = PROTOCOL_DISPLAY_LABELS[step.protocol];
        const slotPart =
          pollRes.slot !== null
            ? ` · Slot #${pollRes.slot.toLocaleString("en-US")}`
            : "";

        if (pollRes.status === "confirmed" || pollRes.status === "finalized") {
          const summaryVi = `Đã xác nhận ${protoName}${slotPart}`;
          const summaryEn = `Confirmed ${protoName}${slotPart}`;
          const doneState: StepRunState = {
            ...(stepStatesRef.current[step.id] ?? { status: "executed" }),
            status: "executed",
            checkingConfirm: false,
            signing: false,
            executing: false,
            signError: undefined,
            error: undefined,
            executedAmountUsd: liveAmountUsd,
            executedSummaryVi: summaryVi,
            executedSummaryEn: summaryEn,
          };
          stepStatesRef.current = {
            ...stepStatesRef.current,
            [step.id]: doneState,
          };
          setStepStates((prev) => ({ ...prev, [step.id]: doneState }));
          persistStepUpdateToRun(
            step.id,
            {
              status: "executed",
              amountUsd: liveAmountUsd,
              response: curState.response,
              txSignature: signature,
              summaryVi,
              summaryEn,
            },
            execMode
          );
          requestWalletRefresh();
          toast.success(isVi ? summaryVi : summaryEn);
          return;
        }

        if (pollRes.status === "failed" || pollRes.status === "expired") {
          const failMsgVi =
            pollRes.status === "expired"
              ? `Blockhash giao dịch ${protoName} đã hết hạn — bạn có thể ký lại giao dịch.`
              : pollRes.errText
                ? `Giao dịch ${protoName} bị revert: ${pollRes.errText}`
                : `Giao dịch ${protoName} thất bại.`;
          const failMsgEn =
            pollRes.status === "expired"
              ? `${protoName} transaction blockhash expired — you may safely sign again.`
              : pollRes.errText
                ? `${protoName} transaction reverted: ${pollRes.errText}`
                : `${protoName} transaction failed.`;
          const failMsg = isVi ? failMsgVi : failMsgEn;
          const errState: StepRunState = {
            ...(stepStatesRef.current[step.id] ?? { status: "error" }),
            status: "error",
            checkingConfirm: false,
            signError: failMsg,
            executedSummaryVi: failMsgVi,
            executedSummaryEn: failMsgEn,
          };
          stepStatesRef.current = {
            ...stepStatesRef.current,
            [step.id]: errState,
          };
          setStepStates((prev) => ({ ...prev, [step.id]: errState }));
          persistStepUpdateToRun(
            step.id,
            {
              status: "error",
              amountUsd: liveAmountUsd,
              response: curState.response,
              txSignature: signature,
              summaryVi: failMsgVi,
              summaryEn: failMsgEn,
            },
            execMode
          );
          toast.error(failMsg);
          return;
        }

        setStepStates((prev) => ({
          ...prev,
          [step.id]: {
            ...(prev[step.id] ?? { status: "submitted" }),
            status: "submitted",
            checkingConfirm: false,
          },
        }));
        toast.info(
          t(
            `TX ${signature.slice(0, 8)}…${signature.slice(-6)} vẫn đang chờ xác nhận`,
            `TX ${signature.slice(0, 8)}…${signature.slice(-6)} is still pending confirmation`
          )
        );
      } catch {
        setStepStates((prev) => ({
          ...prev,
          [step.id]: {
            ...(prev[step.id] ?? { status: "submitted" }),
            checkingConfirm: false,
          },
        }));
      }
    },
    [execMode, isVi, persistStepUpdateToRun, requestWalletRefresh, t]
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
        forceOverrideDanger?: boolean;
        scaleFactor?: number;
        runIdOverride?: string;
        auditPassedInBatch?: boolean;
      }
    ): Promise<{
      ok: boolean;
      submitted?: boolean;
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
      if (pipelineLocked || scenarios.has(step.id) || useWorkbenchStore.getState().tradingMode !== tradingMode) {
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
      if (isDemoMode && (pendingDemoStep.current || planChanged ||
          stepStatesRef.current[step.id]?.status === "executed" ||
          priorRun?.steps.some(r => r.stepId === step.id && r.state === "executed"))) {
        return { ok: false, status: "blocked", error: t("Bước đã chạy hoặc kế hoạch đã đổi.", "Step already processed or plan changed.") };
      }
      const amount = options?.overrideAmountUsd ?? live.amountUsd;
      const rawTargetUsd = isDemoMode ? amount : Math.round(amount * 100) / 100;
      const stepTokenQty = options?.overrideTokenAmountUi ??
        (isDemoMode ? demoTokenQuantity(step, live, priorRun) : live.tokenAmountUi ?? step.tokenAmountUi);
      const hasTokenQty =
        typeof stepTokenQty === "number" &&
        Number.isFinite(stepTokenQty) &&
        stepTokenQty > 0;

      // Prevent double-submitting a step whose TX is already broadcast & awaiting finality
      if (stepStatesRef.current[step.id]?.status === "submitted") {
        const pendingMsg = t(
          "Giao dịch của bước này đã được gửi — hãy bấm Kiểm tra xác nhận trước khi ký lại.",
          "This step already has a submitted transaction — check finality before signing again."
        );
        toast.warning(pendingMsg);
        return {
          ok: false,
          submitted: true,
          status: "submitted",
          error: pendingMsg,
        };
      }

      // STRICT DAG DEPENDENCY GATE (runtime guard matching UI disabled state — Demo & Real):
      // Blocks executing any step whose upstream safety audit, dependsOnStepId, feedsLpStepId,
      // Kamino borrow, or implicit asset-producer step is not yet "executed"!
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
      if (isDemoMode && (!Number.isFinite(rawTargetUsd) || (!isAuditStep && rawTargetUsd < 1 &&
          step.actionKind !== "kamino-repay" && (rawTargetUsd !== 0 || hasTokenQty)))) {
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
        const msgVi = isDemoMode
          ? `Bước thủ công ngoài app trên ${externalLabel} (mô phỏng hướng dẫn) — Mở trực tiếp trên ${externalLabel} để thực thi. DaNeon chỉ mô phỏng quy trình này.`
          : `Mở trực tiếp trên ${externalLabel} để thực thi. DaNeon chỉ mô phỏng quy trình này.`;
        const msgEn = isDemoMode
          ? `External manual step on ${externalLabel} (advisory preview) — Open ${externalLabel} directly to execute. DaNeon only simulates this workflow.`
          : `Open ${externalLabel} directly to execute. DaNeon only simulates this workflow.`;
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
        if (isDemoMode) {
          toast.info(toastTitle, toastOpts);
        } else {
          toast.warning(toastTitle, toastOpts);
        }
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
      if (isDemoMode) pendingDemoStep.current = step.id;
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
      if (expired || (isDemoMode && (!isCurrentDemoWallet(walletAtStart, useWorkbenchStore.getState()) ||
          (priorRun && !useWorkbenchStore.getState().strategyRuns.some(r => r.id === priorRun.id && r.status !== "closed"))))) {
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
          hasUnexcusedSimError ||
          (!isDemoMode && signerBalanceLimited)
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
        const bypass = Boolean(options?.forceOverrideDanger || allowDangerOverride);
        if (isDanger && !bypass) {
          const riskCount = Math.max(1, sim.response.auditVerdict?.failedCount ?? 1);
          const reason = t(
            `Bước 1 phát hiện rủi ro nghiêm trọng (${riskCount} rủi ro) — quy trình đã tự dừng để bảo vệ vốn.`,
            `Step 1 detected high risk (${riskCount} ${riskCount === 1 ? "risk" : "risks"}) — pipeline halted to protect funds.`
          );
          const blockedState: StepRunState = {
            ...(stepStatesRef.current[step.id] ?? { status: "blocked" }),
            status: "blocked",
            executing: false,
            simulating: false,
            response: sim.response,
            executedSummaryVi: reason,
            executedSummaryEn: reason,
          };
          stepStatesRef.current = { ...stepStatesRef.current, [step.id]: blockedState };
          setStepStates((prev) => ({
            ...prev,
            [step.id]: blockedState,
          }));
          await persistStepUpdateToRun(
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
          );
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

      if (isDemoMode) {
        const result = settleDemoStep({
          step, wallet: walletAtStart, sim: sim.response, amountUsd: effectiveUsd,
          tokenQty: hasTokenQty ? stepTokenQty : undefined, runId: runIdOverride,
          run: priorRun, timestamp: new Date().toISOString(),
          spotPool: resolveSafePoolAddressForMint(step.outputMint, step.poolAddress) ?? "",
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
      }

      if (step.protocol === "jupiter") {
        // Real wallet mode -> sign actual Mainnet Jupiter transaction + poll /api/solana-confirm
        if (canSignSwap) {
          const signed = await signMainnetSwapStep(
            step,
            effectiveUsd,
            hasTokenQty ? stepTokenQty : undefined
          );
          const nextStepStatus: StepRunStatus = signed.ok
            ? "executed"
            : signed.submitted
              ? "submitted"
              : "error";
          const signedNextState: StepRunState = {
            ...(stepStatesRef.current[step.id] ?? { status: nextStepStatus }),
            status: nextStepStatus,
            executing: false,
            simulating: false,
            signing: false,
            txSignature: signed.txSignature ?? signed.signature,
            lastValidBlockHeight: signed.lastValidBlockHeight ?? null,
            response: sim.response,
            ...(signed.ok
              ? {
                  executedAmountUsd: effectiveUsd,
                  executedSummaryVi: signed.summaryVi,
                  executedSummaryEn: signed.summaryEn,
                  error: undefined,
                  signError: undefined,
                }
              : signed.submitted
                ? {
                    executedSummaryVi: signed.summaryVi,
                    executedSummaryEn: signed.summaryEn,
                    error: undefined,
                    signError: undefined,
                  }
                : { signError: signed.error }),
          };
          stepStatesRef.current = {
            ...stepStatesRef.current,
            [step.id]: signedNextState,
          };
          setStepStates((prev) => ({
            ...prev,
            [step.id]: signedNextState,
          }));
          persistStepUpdateToRun(
            step.id,
            {
              status: nextStepStatus,
              amountUsd: effectiveUsd,
              response: sim.response,
              txSignature: signed.txSignature ?? signed.signature,
              summaryVi: signed.summaryVi ?? signed.error,
              summaryEn: signed.summaryEn ?? signed.error,
            },
            modeUsed,
            runScaleFactor,
            runIdOverride
          );
          if (signed.ok) {
            return { ok: true, status: "executed", response: sim.response };
          }
          if (signed.submitted) {
            return {
              ok: false,
              submitted: true,
              status: "submitted",
              response: sim.response,
              error: signed.error,
            };
          }
          return {
            ok: false,
            status: "error",
            response: sim.response,
            error: signed.error,
          };
        }

        // Real mode but no wallet connected
        const needWalletMsg = t(
          "Hãy kết nối ví Phantom/Solflare để ký giao dịch, hoặc chuyển sang chế độ Demo để khớp thử.",
          "Connect Phantom/Solflare to sign transactions, or switch to Demo mode for paper execution."
        );
        setStepStates((prev) => ({
          ...prev,
          [step.id]: {
            ...(prev[step.id] ?? { status: "warn" }),
            status: "warn",
            executing: false,
            error: needWalletMsg,
          },
        }));
        return {
          ok: false,
          status: "warn",
          response: sim.response,
          error: needWalletMsg,
        };
      }

      // Protocol C: Real-mode signing for Jito, Kamino, Orca, Raydium, Meteora (ZERO symbolic execution!)
      if (!isDemoMode) {
        if (!canSignSwap) {
          const needWalletMsg = t(
            "Hãy kết nối ví Phantom/Solflare/Backpack để ký giao dịch thật, hoặc chuyển sang chế độ Demo.",
            "Connect Phantom/Solflare/Backpack to sign real transactions, or switch to Demo mode."
          );
          setStepStates((prev) => ({
            ...prev,
            [step.id]: {
              ...(prev[step.id] ?? { status: "warn" }),
              status: "warn",
              executing: false,
              error: needWalletMsg,
            },
          }));
          return {
            ok: false,
            status: "warn",
            response: sim.response,
            error: needWalletMsg,
          };
        }

        const signed = await signMainnetProtocolStep(step, live, {
          overrideAmountUsd: effectiveUsd,
          overrideTokenAmountUi: hasTokenQty ? stepTokenQty : undefined,
          overrideCollateralAmountUsd: options?.overrideCollateralAmountUsd,
        });
        const nextStepStatus: StepRunStatus = signed.ok
          ? "executed"
          : signed.submitted
            ? "submitted"
            : "error";
        const signedNextState: StepRunState = {
          ...(stepStatesRef.current[step.id] ?? { status: nextStepStatus }),
          status: nextStepStatus,
          executing: false,
          simulating: false,
          signing: false,
          txSignature: signed.txSignature ?? signed.signature,
          lastValidBlockHeight: signed.lastValidBlockHeight ?? null,
          response: sim.response,
          ...(signed.ok
            ? {
                executedAmountUsd: effectiveUsd,
                executedSummaryVi: signed.summaryVi,
                executedSummaryEn: signed.summaryEn,
                error: undefined,
                signError: undefined,
              }
            : signed.submitted
              ? {
                  executedSummaryVi: signed.summaryVi,
                  executedSummaryEn: signed.summaryEn,
                  error: undefined,
                  signError: undefined,
                }
              : { signError: signed.error }),
        };
        stepStatesRef.current = {
          ...stepStatesRef.current,
          [step.id]: signedNextState,
        };
        setStepStates((prev) => ({
          ...prev,
          [step.id]: signedNextState,
        }));
        persistStepUpdateToRun(
          step.id,
          {
            status: nextStepStatus,
            amountUsd: effectiveUsd,
            response: sim.response,
            txSignature: signed.txSignature ?? signed.signature,
            summaryVi: signed.summaryVi ?? signed.error,
            summaryEn: signed.summaryEn ?? signed.error,
          },
          modeUsed,
          runScaleFactor,
          runIdOverride
        );
        if (signed.ok) {
          return { ok: true, status: "executed", response: sim.response };
        }
        if (signed.submitted) {
          return {
            ok: false,
            submitted: true,
            status: "submitted",
            response: sim.response,
            error: signed.error,
          };
        }
        return {
          ok: false,
          status: "error",
          response: sim.response,
          error: signed.error,
        };
      }

      return { ok: false, status: "blocked", error: lockMessage };
    },
    [
      lockMessage, pipelineLocked, scenarios, tradingMode, currentPlanIssue,
      allowDangerOverride,
      canSignSwap,
      planChanged,
      execMode,
      isDemoMode,
      isVi,
      persistStepUpdateToRun,
      resolvedSteps,
      resolveSafePoolAddressForMint,
      resolveStepDependencyLock,
      signMainnetProtocolStep,
      signMainnetSwapStep,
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
        signing: false,
        error: undefined,
        signError: undefined,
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
    if (runAllBusy || planChanged || resolvedSteps.length === 0) return;
    const generation = scopeGeneration.current;
    setRunAllBusy(true);
    setBatchHaltedReason(null);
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
        if (isDemoMode && stepStatesRef.current[step.id]?.demoReceipt) continue;
        const result = await simulateSingleStep(step, live, {
          preserveExecutedStatus: true,
        });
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
      setRunAllBusy(false);
    }
  }, [isDemoMode, isVi, planChanged, runAllBusy, resolvedSteps, simulateSingleStep, t]);

  const handleRunBatch = useCallback(
    async (options?: { scaleToAvailableDemo?: boolean }) => {
      if (pipelineLocked || planChanged || pendingDemoStep.current || batchInFlightRef.current || runAllBusy || resolvedSteps.length === 0 ||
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
      if (isDemoMode && !options?.scaleToAvailableDemo && freshFundingCheck.hasShortfall) {
        const blockMsg = t(
          `Ví Demo thiếu $${formatExactUsdc(freshFundingCheck.shortfallUsd)} để chạy trọn quy trình — hãy bấm "Nạp lên" hoặc "Chạy theo khả dụng".`,
          `Demo wallet is short $${formatExactUsdc(freshFundingCheck.shortfallUsd)} for this batch — click Top up or Run with available.`
        );
        setBatchHaltedReason(blockMsg);
        toast.warning(
          t("Không đủ số dư Ví Demo", "Insufficient Demo Balance"),
          { description: blockMsg }
        );
        return;
      }

      let scaleFactor = 1;
      if (
        isDemoMode && !pinnedPlan &&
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

      setRunAllBusy(true);
      setBatchHaltedReason(null);
      batchInFlightRef.current = true;

      // A retry is the same run. Reset is the only explicit way to start over.
      const batchRunId = activeRunRef.current?.id ?? createStrategyRunId("wf");
      const generation = scopeGeneration.current;
      const plan = pinDemoPlan(resolvedSteps, scaleFactor);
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

      try {
        for (const { step, live } of orderedBatchSteps) {
          if (generation !== scopeGeneration.current) return;
          if (isDemoMode && activeRunRef.current?.steps.some(s => s.stepId === step.id && s.state === "executed")) {
            if (step.protocol === "solana-audit") auditPassedInBatch = true;
            executedCount += 1;
            continue;
          }
          const sized = sizing.get(step.id)!;
          const scaledUsd = sized.amountUsd;
          const scaledTokenQty = demoTokenQuantity(step, sized, activeRunRef.current);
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
            setBatchHaltedReason(haltMsg);
            if (res.haltedDanger) {
              toast.error(
                t("Tự dừng an toàn tại Bước 1", "Safety Gate Halted Pipeline"),
                { description: haltMsg }
              );
            } else if (res.submitted) {
              toast.warning(
                t(
                  `Tạm dừng tại Bước ${step.stepNumber}/${resolvedSteps.length} · Chờ xác nhận`,
                  `Halted at Step ${step.stepNumber}/${resolvedSteps.length} · Awaiting Finality`
                ),
                {
                  description: t(
                    "Không tự chạy bước tiếp theo khi giao dịch trước chưa được xác nhận.",
                    "Next step paused until the broadcast transaction reaches confirmed/finalized status."
                  ),
                }
              );
            } else {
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
          isDemoMode
            ? t(
                `Hoàn tất trọn quy trình ${executedCount}/${resolvedSteps.length} bước`,
                `Completed all ${executedCount}/${resolvedSteps.length} steps`
              )
            : t(
                `Đã xử lý ${executedCount}/${resolvedSteps.length} bước`,
                `Processed ${executedCount}/${resolvedSteps.length} steps`
              ),
          {
            description: isDemoMode
              ? t(
                  `${cuText}Trình theo dõi chiến lược trong Danh mục đã cập nhật`,
                  `${cuText}Portfolio strategy tracker updated`
                )
              : t(
                  `${cuText}Kiểm tra liên kết giao thức để hoàn tất các bước ngoài ví`,
                  `${cuText}Review protocol links to finalize external protocol legs`
                ),
          }
        );
      } finally {
        batchInFlightRef.current = false;
        setRunAllBusy(false);
      }
    },
    [
      pinnedPlan, planChanged,
      executeSingleStep,
      tradingMode, pipelineLocked,
      flowGraph.executionOrder,
      isDemoMode,
      resolvedPool.priceUsd,
      resolvedSteps,
      runAllBusy,
      t,
    ]
  );

  const handleResetProgress = useCallback(async () => {
    if (hasPending || pendingDemoStep.current || runAllBusy || batchInFlightRef.current) return;
    const idsToRemove = new Set<string>();
    if (activeRunId) idsToRemove.add(activeRunId);
    if (activeRunRef.current?.id) idsToRemove.add(activeRunRef.current.id);
    if (config.sourceGenUiNodeId) {
      const cleanSpecId = config.specId?.trim();
      const currentRuns = useWorkbenchStore.getState().strategyRuns;
      for (const r of currentRuns) {
        if (
          r.sourceGenUiNodeId === config.sourceGenUiNodeId && r.tradingMode === tradingMode &&
          (tradingMode === "demo" || (!!runWallet && r.walletAddress === runWallet)) &&
          (!cleanSpecId || r.specId === cleanSpecId) &&
          r.status !== "closed"
        ) {
          idsToRemove.add(r.id);
        }
      }
    }
    if (idsToRemove.size) {
      const generation = scopeGeneration.current;
      if (!await removeStrategyRuns([...idsToRemove])) {
        toast.error(t("Chưa đặt lại tiến độ. Hãy tải lại danh sách chiến lược.", "Progress was not reset. Reload the strategy list."));
        return;
      }
      if (generation !== scopeGeneration.current) return;
    }

    stepStatesRef.current = {};
    setStepStates({});
    setBatchHaltedReason(null);
    setAllowDangerOverride(false);
    activeRunRef.current = null;
    setActiveRunId(null);
  }, [activeRunId, config.sourceGenUiNodeId, config.specId, removeStrategyRuns, runWallet, tradingMode, hasPending, runAllBusy, t]);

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
              disabled={planChanged || runAllBusy || resolvedSteps.length === 0 || (isDemoMode && allStepsExecuted)}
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
                  pipelineLocked || planChanged || hasPending || runAllBusy ||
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
      {batchHaltedReason && (
        <div
          role="alert"
          data-testid="exec-safety-halt-banner"
          className="flex flex-wrap items-center justify-between gap-2 border-b border-down/30 bg-down/[0.08] px-3.5 py-2 text-[11px] text-red-200"
        >
          <div className="flex min-w-0 items-center gap-2">
            <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-down" aria-hidden="true" />
            <span>{batchHaltedReason}</span>
          </div>
          {Object.values(stepStates).some((s) => s.status === "blocked") && (
            <button
              type="button"
              onClick={() => {
                setAllowDangerOverride(true);
                setBatchHaltedReason(null);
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
            graph={flowGraph}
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
          const displayNum = stepIdx + 1;
          const isLastStep = stepIdx === resolvedSteps.length - 1;
          const isActiveNext = stepIdx === firstNonExecutedIdx;
          const state = stepStates[step.id] ?? { status: "idle" as StepRunStatus };
          const res = state.response;
          const isRunning =
            state.status === "running" ||
            Boolean(state.executing || state.signing || state.simulating);
          const isAuditStep =
            step.protocol === "solana-audit" || step.actionKind === "audit";
          const isExternalManualStep = isExternalManualExecutionStep(step);
          const isReserveStep =
            !isExternalManualStep &&
            (step.protocol === "reserve" || step.actionKind === "hold");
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

          const isExternalRealStep = false;
          const isNativeRealSwapStep =
            !isDemoMode &&
            (step.protocol === "jupiter" ||
              step.protocol === "jito" ||
              step.protocol === "kamino" ||
              step.protocol === "orca" ||
              step.protocol === "raydium" ||
              step.protocol === "meteora");

          const stepLockReason = pipelineLocked ? lockMessage : planChanged
            ? t("Kế hoạch đã đổi. Hãy đặt lại tiến độ.", "Plan changed. Reset progress.")
            : resolveStepDependencyLock(stepIdx, stepStates);
          const canPreview = isDemoMode && !isAuditStep && !isReserveStep &&
            !isExternalManualStep && state.status !== "executed" && !stepLockReason;
          const tokenQty = demoTokenQuantity(step, live, activeRun);
          const preview = canPreview && res?.ok && res.simulationMode === "public-dry-run"
            ? settleDemoStep({
                step, wallet: paperWallet, sim: res, amountUsd: live.amountUsd,
                tokenQty: tokenQty && tokenQty > 0 ? tokenQty : undefined,
                runId: activeRun?.id ?? "preview", run: activeRun, timestamp: paperWallet.createdAt,
                spotPool: resolveSafePoolAddressForMint(step.outputMint, step.poolAddress) ?? "",
              })
            : null;
          const receipt = planChanged ? undefined : state.demoReceipt ?? (preview?.ok ? preview.receipt : undefined);
          const stepShortfallReason = ((): string | null => {
            if (!canPreview || preview?.ok || isLpWithdrawStep) return null;
            // A stale simulation may be retried. Only an observed wallet deficit
            // should disable the button that requests a fresh quote.
            if (step.inputMint === USDC_MINT && !isLpStep && !isKaminoBorrowStep && live.amountUsd > paperWallet.usdcBalance) {
              const missing = formatExactUsdc(live.amountUsd - paperWallet.usdcBalance);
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
              if (isNativeRealSwapStep) {
                return t("Ký lại trên ví", "Sign Again");
              }
              if (isExternalRealStep) {
                return t("Xác minh lại", "Re-verify");
              }
              return t("Đã chạy", "Done");
            }
            if (isAuditStep) {
              return t("Kiểm tra", "Verify");
            }
            if (isNativeRealSwapStep) {
              return canSignSwap
                ? t("Ký trực tiếp trên ví", "Sign on Wallet")
                : t("Kết nối ví", "Connect Wallet");
            }
            if (isExternalRealStep) {
              const shortLabel = PROTOCOL_SHORT_BADGE_LABELS[step.protocol];
              return t(`Xác minh & Mở ${shortLabel}`, `Verify & Open ${shortLabel}`);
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
                  stepStates[resolvedSteps[stepIdx - 1].step.id]?.signing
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
            (isExternalRealStep &&
              Boolean(safeStepDeepLinkUrl) &&
              state.status === "executed" &&
              !state.signError &&
              !state.error) ||
            (isExternalManualStep &&
              Boolean(safeStepDeepLinkUrl) &&
              (state.status !== "idle" || Boolean(effectiveWarning)));
          const hasBannerAlertOrError = Boolean(
            state.signError || state.error || effectiveWarning
          );
          // Delete redundant inner green banner when executed cleanly with no errors/txSignature/external-link!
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
                                "Giao dịch đã được gửi — bấm Kiểm tra xác nhận hoặc xem Solscan trước khi ký lại",
                                "TX already broadcast — click Check finality or verify on Solscan before signing again"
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
                          if (
                            isNativeRealSwapStep &&
                            !canSignSwap &&
                            onOpenWalletConnect
                          ) {
                            onOpenWalletConnect();
                            return;
                          }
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
                            {isNativeRealSwapStep ? (
                              <Wallet className="h-3.5 w-3.5" aria-hidden="true" />
                            ) : isExternalRealStep ? (
                              <ExternalLink className="h-3 w-3" aria-hidden="true" />
                            ) : state.status === "executed" ? (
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
                                disabled={planChanged || Boolean(state.demoReceipt) || isRunning || runAllBusy}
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
                                        Compute Units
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
                                          : "Program"}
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
                        state.signError || state.status === "blocked"
                          ? "border-down/30 bg-down/10 text-red-200"
                          : isSubmittedPending || state.error || effectiveWarning
                            ? "border-amber-400/30 bg-amber-400/10 text-amber-200"
                            : "border-border bg-surface-1/80 text-zinc-200"
                      }`}
                    >
                      <span className="min-w-0 flex-1">
                        {state.signError ??
                          state.error ??
                          effectiveWarning ??
                          (isVi ? state.executedSummaryVi : state.executedSummaryEn)}
                      </span>
                      <div className="flex shrink-0 items-center gap-2">
                        {isSubmittedPending && state.txSignature && (
                          <button
                            type="button"
                            data-testid={`exec-recheck-confirm-${displayNum}`}
                            disabled={Boolean(state.checkingConfirm)}
                            onClick={() =>
                              void recheckSubmittedStepConfirmation(
                                step,
                                live.amountUsd
                              )
                            }
                            className="nodrag nopan inline-flex h-5 cursor-pointer items-center gap-1 rounded-[3px] border border-amber-400/40 bg-amber-500/15 px-1.5 font-sans text-[10.5px] font-medium text-amber-100 transition-colors hover:bg-amber-500/25 disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            <RefreshCw
                              className={`h-2.5 w-2.5 ${state.checkingConfirm ? "animate-spin" : ""}`}
                              aria-hidden="true"
                            />
                            <span>
                              {state.checkingConfirm
                                ? t("Đang kiểm tra...", "Checking...")
                                : t("Kiểm tra xác nhận", "Check finality")}
                            </span>
                          </button>
                        )}
                        {state.txSignature && (
                          <a
                            href={`https://solscan.io/tx/${state.txSignature}`}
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
                      <div className="py-1">
                        <span
                          className={`inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-[11px] font-medium tabular-nums transition-colors ${handoffPillClass}`}
                        >
                          <ArrowRight
                            className="h-3 w-3 shrink-0 opacity-75"
                            aria-hidden="true"
                          />
                          <span>{edgeHandoffLabel}</span>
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
}: ExecutionFlowPanelProps) {
  const { locale } = useLanguage();
  const isVi = locale === "vi";
  const updateNode = useWorkbenchStore((s) => s.updateNode);

  const sourceGenUiId = node.executionFlowConfig?.sourceGenUiNodeId;
  const rawLinkedGenUiNode = useMemo(
    () =>
      sourceGenUiId
        ? allNodes.find((n) => n.id === sourceGenUiId) ?? null
        : null,
    [allNodes, sourceGenUiId]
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
      : curTitle.replace(/^(?:Quy trình|Flow)\s*·\s*/i, "").trim();
    const desiredPrefix = isVi ? "Quy trình · " : "Flow · ";
    const nextTitle = `${desiredPrefix}${stripped}`;
    if (curTitle !== nextTitle) {
      updateNode(node.id, { title: nextTitle });
    }
  }, [isVi, node.id, node.title, recompiledLinked.title, updateNode]);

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

  // Re-derive from the linked plan on every restore. Detached snapshots are view-only.
  const config = useMemo(() => {
    if (linkedGenUiNode?.genUiApp) {
      return buildExecutionFlowFromGenUi({ genUiNode: linkedGenUiNode, pool: resolvedPool, allPools, isVi });
    }
    return { titleVi: "Chỉ xem", titleEn: "View only", baseSymbol: "", baseMint: "", poolAddress: "",
      ...node.executionFlowConfig, steps: [], edges: [] };
  }, [node.executionFlowConfig, linkedGenUiNode, resolvedPool, allPools, isVi]);

  if (!resolvedPool) return (
    <div role="status" className="p-4 text-sm text-amber-200">
      {isVi ? "Chưa có đúng pool và mint của kế hoạch. Hãy cập nhật dữ liệu để xem các bước."
        : "The plan's pool and mint could not be matched. Refresh market data to view the steps."}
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
