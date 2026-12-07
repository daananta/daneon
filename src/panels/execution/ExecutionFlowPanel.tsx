"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { VersionedTransaction } from "@solana/web3.js";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  ArrowRightLeft,
  CheckCircle2,
  ChevronDown,
  ExternalLink,
  FlaskConical,
  Layers,
  Link2,
  ListChecks,
  Loader2,
  MoreHorizontal,
  Play,
  PlusCircle,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Wallet,
  Workflow,
  Zap,
} from "lucide-react";
import { toast } from "sonner";
import {
  buildExecutionFlowFromGenUi,
  computePipelineTotalUsdcRequired,
  resolveLiveStepMetrics,
  type ExecutionFlowConfig,
  type ExecutionStepSpec,
} from "@/lib/execution-flow";
import { formatTokenPrice, formatUsdCompact } from "@/lib/format";
import { useLanguage } from "@/lib/i18n";
import { executePaperBuy, executePaperSell } from "@/lib/paper-wallet";
import type {
  ExecutionProtocol,
  ProtocolSimulateResponse,
} from "@/lib/protocol-simulate";
import { KNOWN_MINT_DECIMALS, USDC_MINT } from "@/lib/solana-onchain";
import type { SolanaInjectedProvider } from "@/lib/solana-wallet-client";
import { uiAmountToRawString } from "@/lib/swap-utils";
import {
  buildInitialStrategyRun,
  createStrategyRunId,
  deriveStrategyRunStatus,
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
  onApplyAmountToSwap?: (
    amountUsd: number,
    poolAddress?: string,
    symbol?: string
  ) => void;
  onOpenPortfolio?: () => void;
  onPopOutTab?: () => void;
  /** When embedded inside GenUiPanel Stage 2, omit duplicate outer title bar. */
  embedded?: boolean;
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
  onApplyAmountToSwap?: (
    amountUsd: number,
    poolAddress?: string,
    symbol?: string
  ) => void;
  onOpenPortfolio?: () => void;
}

type StepRunStatus =
  | "idle"
  | "running"
  | "ok"
  | "warn"
  | "executed"
  | "blocked"
  | "error";

interface StepRunState {
  status: StepRunStatus;
  response?: ProtocolSimulateResponse;
  error?: string;
  signing?: boolean;
  executing?: boolean;
  txSignature?: string;
  signError?: string;
  executedAmountUsd?: number;
  executedSummaryVi?: string;
  executedSummaryEn?: string;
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

function isExternalProtocolStep(protocol: ExecutionProtocol): boolean {
  return (
    protocol === "jito" ||
    protocol === "kamino" ||
    protocol === "orca" ||
    protocol === "raydium" ||
    protocol === "meteora"
  );
}

function suggestDemoTopUpTarget(requiredUsd: number): number {
  if (requiredUsd <= 5_000) return 5_000;
  if (requiredUsd <= 10_000) return 10_000;
  if (requiredUsd <= 25_000) return 25_000;
  if (requiredUsd <= 50_000) return 50_000;
  return Math.ceil(requiredUsd / 10_000) * 10_000;
}

function cleanLpBaseSymbol(symbol: string | null | undefined, fallback = "SOL"): string {
  const raw = (symbol ?? "").trim();
  if (!raw) return fallback;
  if (raw.includes("/")) return raw.split("/")[0].trim() || fallback;
  return raw;
}

function findMatchingStrategyRun(
  runs: StrategyRunRecord[],
  config: ExecutionFlowConfig,
): StrategyRunRecord | null {
  if (!config.sourceGenUiNodeId) return null;
  const stepIds = new Set(config.steps.map((s) => s.id));
  return (
    runs.find(
      (r) =>
        r.sourceGenUiNodeId === config.sourceGenUiNodeId &&
        r.status !== "closed" &&
        r.steps.length > 0 &&
        r.steps.some((s) => stepIds.has(s.stepId))
    ) ?? null
  );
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
              verifiedProgramName: PROTOCOL_DISPLAY_LABELS[rec.protocol],
              summaryVi: rec.summaryVi ?? "",
              summaryEn: rec.summaryEn ?? "",
              warningVi: null,
              warningEn: null,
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

function formatRangeCompact(live: {
  rangePct?: number;
  lowerRangePct?: number;
  upperRangePct?: number;
}): string | null {
  if (
    live.lowerRangePct !== undefined &&
    live.upperRangePct !== undefined &&
    Math.abs(live.lowerRangePct - live.upperRangePct) > 0.05
  ) {
    return `-${live.lowerRangePct.toLocaleString("en-US", { maximumFractionDigits: 1 })}%/+${live.upperRangePct.toLocaleString("en-US", { maximumFractionDigits: 1 })}%`;
  }
  if (live.rangePct !== undefined) {
    return `±${live.rangePct.toLocaleString("en-US", { maximumFractionDigits: 1 })}%`;
  }
  return null;
}

function buildEdgeHandoffLabel(params: {
  currStep: ExecutionStepSpec;
  currLive: {
    amountUsd: number;
    tokenAmountUi?: number;
    tokenAmountUnit?: string;
    rangePct?: number;
    lowerRangePct?: number;
    upperRangePct?: number;
  };
  currState: StepRunState;
  nextStep: ExecutionStepSpec;
  nextLive: {
    amountUsd: number;
    tokenAmountUi?: number;
    tokenAmountUnit?: string;
    rangePct?: number;
    lowerRangePct?: number;
    upperRangePct?: number;
  };
  nextState?: StepRunState;
  availableBorrowedForLpUsd?: number;
  nextDisplayNum: number;
  isVi: boolean;
}): string {
  const {
    currStep,
    currLive,
    currState,
    nextStep,
    nextLive,
    nextState,
    availableBorrowedForLpUsd,
    nextDisplayNum,
    isVi,
  } = params;
  const currUsdStr = `$${Math.round(currLive.amountUsd).toLocaleString("en-US")}`;
  const nextQty = nextLive.tokenAmountUi ?? nextStep.tokenAmountUi;
  const nextUnit = nextLive.tokenAmountUnit ?? nextStep.tokenAmountUnit;
  const currQty = currLive.tokenAmountUi ?? currStep.tokenAmountUi;
  const currUnit = currLive.tokenAmountUnit ?? currStep.tokenAmountUnit;
  const simOut = currState.response?.outAmountUi;
  const simOutSym = cleanLpBaseSymbol(
    currState.response?.outSymbol ?? currStep.outputSymbol,
    currStep.outputSymbol
  );

  // Edge 1: Solana RPC Safety Gate -> Next Step
  if (currStep.protocol === "solana-audit") {
    const passed =
      currState.status === "executed" || currState.status === "ok";
    if (nextQty && nextQty > 0 && nextUnit) {
      const qtyStr = nextQty.toLocaleString("en-US", { maximumFractionDigits: 4 });
      return passed
        ? isVi
          ? `✓ Cổng an toàn · Mở khóa ${qtyStr} ${nextUnit}`
          : `✓ Safety Gate Passed · Unlock ${qtyStr} ${nextUnit}`
        : isVi
          ? `Cổng an toàn → ${qtyStr} ${nextUnit} (~$${Math.round(nextLive.amountUsd).toLocaleString("en-US")})`
          : `Safety Gate → ${qtyStr} ${nextUnit} (~$${Math.round(nextLive.amountUsd).toLocaleString("en-US")})`;
    }
    return passed
      ? isVi
        ? "✓ Cổng an toàn · Sẵn sàng thực thi"
        : "✓ Safety Gate · Ready to execute"
      : isVi
        ? `Cổng an toàn → Bước ${nextDisplayNum}`
        : `Safety Gate → Step ${nextDisplayNum}`;
  }

  // Edge 2: Jito Stake -> Kamino Collateral/Borrow
  if (currStep.protocol === "jito" && nextStep.protocol === "kamino") {
    if (typeof simOut === "number" && simOut > 0) {
      const outStr = simOut.toLocaleString("en-US", { maximumFractionDigits: 3 });
      return isVi
        ? `~${outStr} ${simOutSym} (~${currUsdStr}) → Thế chấp Kamino`
        : `~${outStr} ${simOutSym} (~${currUsdStr}) → Kamino Collateral`;
    }
    const fromSuffix =
      currQty && currQty > 0 && currUnit
        ? isVi
          ? ` (từ ${currQty.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${currUnit})`
          : ` (from ${currQty.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${currUnit})`
        : "";
    return isVi
      ? `~${currUsdStr} ${currStep.outputSymbol}${fromSuffix} → Thế chấp Kamino`
      : `~${currUsdStr} ${currStep.outputSymbol}${fromSuffix} → Kamino Collateral`;
  }

  // Edge 3: Kamino Borrow -> Jupiter Swap
  if (currStep.protocol === "kamino" && nextStep.protocol === "jupiter") {
    const swapPct =
      currLive.amountUsd > 0
        ? Math.min(100, Math.max(1, Math.round((nextLive.amountUsd / currLive.amountUsd) * 100)))
        : 50;
    const keepPct = Math.max(0, 100 - swapPct);
    const outSym =
      currStep.outputSymbol.toUpperCase() === currStep.inputSymbol.toUpperCase()
        ? "USDC"
        : currStep.outputSymbol;
    if (nextStep.feedsLpStepId) {
      return isVi
        ? `${currUsdStr} ${outSym} vay → ${swapPct}% Đổi ${nextStep.outputSymbol} · ${keepPct}% giữ cho LP`
        : `${currUsdStr} Borrowed ${outSym} → ${swapPct}% Swap ${nextStep.outputSymbol} · ${keepPct}% kept for LP`;
    }
    return isVi
      ? `${currUsdStr} ${outSym} vay → Phân bổ $${Math.round(nextLive.amountUsd).toLocaleString("en-US")} sang ${nextStep.outputSymbol}`
      : `${currUsdStr} Borrowed ${outSym} → Route $${Math.round(nextLive.amountUsd).toLocaleString("en-US")} into ${nextStep.outputSymbol}`;
  }

  // Edge 4: Jupiter Swap -> CLMM LP (Orca / Raydium / Meteora)
  if (
    currStep.protocol === "jupiter" &&
    (nextStep.protocol === "orca" ||
      nextStep.protocol === "raydium" ||
      nextStep.protocol === "meteora")
  ) {
    const rangeTag = formatRangeCompact(nextLive);
    const rangePart = rangeTag ? ` ${rangeTag}` : "";
    const lpSplit = nextState?.response?.lpDepositSplit;
    if (lpSplit) {
      const baseStr = lpSplit.baseTokenAmount.toLocaleString("en-US", {
        maximumFractionDigits: 3,
      });
      const baseSym = cleanLpBaseSymbol(lpSplit.baseSymbol, currStep.outputSymbol);
      const quoteUsdRounded = Math.round(lpSplit.quoteUsdAmount).toLocaleString("en-US");
      return isVi
        ? `~${baseStr} ${baseSym} + ~$${quoteUsdRounded} USDC → Ghép cặp LP${rangePart}`
        : `~${baseStr} ${baseSym} + ~$${quoteUsdRounded} USDC → Pair LP${rangePart}`;
    }
    const quoteLegUsd =
      currStep.fundingSource === "borrowed" &&
      availableBorrowedForLpUsd !== undefined &&
      availableBorrowedForLpUsd > currLive.amountUsd
        ? Math.max(0, availableBorrowedForLpUsd - currLive.amountUsd)
        : Math.max(0, nextLive.amountUsd - currLive.amountUsd);
    if (typeof simOut === "number" && simOut > 0) {
      const outStr = simOut.toLocaleString("en-US", { maximumFractionDigits: 3 });
      return isVi
        ? `~${outStr} ${simOutSym} + ~$${Math.round(quoteLegUsd).toLocaleString("en-US")} USDC → Ghép cặp LP${rangePart}`
        : `~${outStr} ${simOutSym} + ~$${Math.round(quoteLegUsd).toLocaleString("en-US")} USDC → Pair LP${rangePart}`;
    }
    return isVi
      ? `${currUsdStr} ${currStep.outputSymbol} + $${Math.round(quoteLegUsd).toLocaleString("en-US")} USDC → Ghép cặp LP${rangePart}`
      : `${currUsdStr} ${currStep.outputSymbol} + $${Math.round(quoteLegUsd).toLocaleString("en-US")} USDC → Pair LP${rangePart}`;
  }

  // Generic linked edge
  if (typeof simOut === "number" && simOut > 0) {
    const outStr = simOut.toLocaleString("en-US", { maximumFractionDigits: 3 });
    return isVi
      ? `~${outStr} ${simOutSym} → Bước ${nextDisplayNum}`
      : `~${outStr} ${simOutSym} → Step ${nextDisplayNum}`;
  }
  return isVi
    ? `${currUsdStr} ${currStep.outputSymbol} → Bước ${nextDisplayNum}`
    : `${currUsdStr} ${currStep.outputSymbol} → Step ${nextDisplayNum}`;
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
}: ExecutionPipelineRunnerProps) {
  const { locale, t } = useLanguage();
  const isVi = locale === "vi";
  const tradingMode = useWorkbenchStore((s) => s.tradingMode);
  const paperWallet = useWorkbenchStore((s) => s.paperWallet);
  const setPaperWallet = useWorkbenchStore((s) => s.setPaperWallet);
  const topUpPaperWalletUsdc = useWorkbenchStore((s) => s.topUpPaperWalletUsdc);
  const recordLiveTrade = useWorkbenchStore((s) => s.recordLiveTrade);
  const upsertStrategyRun = useWorkbenchStore((s) => s.upsertStrategyRun);
  const removeStrategyRun = useWorkbenchStore((s) => s.removeStrategyRun);

  const initialMatchedRun = useMemo(
    () =>
      findMatchingStrategyRun(useWorkbenchStore.getState().strategyRuns, config),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [config.sourceGenUiNodeId]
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

  const activeRunRef = useRef<StrategyRunRecord | null>(initialMatchedRun);
  const borrowedUsdcCreditRef = useRef<number>(0);

  useEffect(() => {
    activeRunRef.current = initialMatchedRun;
    if (initialMatchedRun) {
      const executedKaminoUsd = initialMatchedRun.steps
        .filter((s) => s.protocol === "kamino" && s.state === "executed")
        .reduce((acc, s) => acc + s.amountUsd, 0);
      borrowedUsdcCreditRef.current = executedKaminoUsd;
    }
  }, [initialMatchedRun]);

  // Keep embedded Stage 2 and popped-out "Tab riêng" synchronized on external Reset or step completions
  useEffect(() => {
    return useWorkbenchStore.subscribe((state, prevState) => {
      if (state.strategyRuns === prevState.strategyRuns) return;
      const trackedId = activeRunRef.current?.id ?? null;
      if (
        trackedId &&
        !state.strategyRuns.some(
          (r) => r.id === trackedId && r.status !== "closed"
        )
      ) {
        activeRunRef.current = null;
        borrowedUsdcCreditRef.current = 0;
        setActiveRunId(null);
        setStepStates({});
        setBatchHaltedReason(null);
        return;
      }
      const storeMatch = findMatchingStrategyRun(state.strategyRuns, config);
      if (!storeMatch) return;
      const storeExecutedCount = storeMatch.steps.filter(
        (s) => s.state === "executed"
      ).length;
      if (storeExecutedCount === 0) return;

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
        return changed ? merged : prev;
      });
      if (!trackedId) {
        activeRunRef.current = storeMatch;
        setActiveRunId(storeMatch.id);
        const executedKaminoUsd = storeMatch.steps
          .filter((s) => s.protocol === "kamino" && s.state === "executed")
          .reduce((acc, s) => acc + s.amountUsd, 0);
        if (executedKaminoUsd > borrowedUsdcCreditRef.current) {
          borrowedUsdcCreditRef.current = executedKaminoUsd;
        }
      }
    });
  }, [config]);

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
    () =>
      config.steps.map((step) => ({
        step,
        live: resolveLiveStepMetrics(step, linkedGenUiNode, resolvedPool),
      })),
    [config.steps, linkedGenUiNode, resolvedPool]
  );

  const resolvedSteps = useMemo(
    () => allResolvedSteps.filter((entry) => entry.live.active),
    [allResolvedSteps]
  );
  const hiddenZeroStepsCount = allResolvedSteps.length - resolvedSteps.length;

  const anySyncedFromGenUi = resolvedSteps.some(
    (entry) => entry.live.syncedFromGenUi
  );

  const canSignSwap = Boolean(
    walletAddress && walletProvider?.signAndSendTransaction
  );
  const isDemoMode = tradingMode === "demo";

  const totalSwapUsdcNeeded = useMemo(() => {
    return computePipelineTotalUsdcRequired(
      resolvedSteps
        .filter(
          ({ step }) =>
            !(step.actionKind === "stake" && step.inputMint !== USDC_MINT)
        )
        .map(({ step, live }) => ({
          step,
          live,
          alreadyExecuted: stepStates[step.id]?.status === "executed",
        }))
    );
  }, [resolvedSteps, stepStates]);

  const demoShortfallUsd = isDemoMode
    ? Math.max(0, totalSwapUsdcNeeded - paperWallet.usdcBalance)
    : 0;
  const suggestedTopUpTarget = useMemo(
    () => suggestDemoTopUpTarget(totalSwapUsdcNeeded),
    [totalSwapUsdcNeeded]
  );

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
    (
      stepId: string,
      patch: {
        status: StepRunStatus;
        amountUsd?: number;
        response?: ProtocolSimulateResponse;
        txSignature?: string;
        summaryVi?: string;
        summaryEn?: string;
      },
      modeForRun: StrategyRunMode,
      scaleFactor = 1
    ) => {
      const nowIso = new Date().toISOString();
      const resolvedMap: Record<
        string,
        {
          amountUsd: number;
          rangePct?: number;
          lowerRangePct?: number;
          upperRangePct?: number;
        }
      > = {};
      for (const entry of resolvedSteps) {
        const baseAmt = entry.live.amountUsd;
        const scaledAmt =
          scaleFactor < 1 && baseAmt >= 1
            ? Math.round(baseAmt * scaleFactor * 100) / 100
            : baseAmt;
        resolvedMap[entry.step.id] = {
          amountUsd: scaledAmt,
          rangePct: entry.live.rangePct,
          lowerRangePct: entry.live.lowerRangePct,
          upperRangePct: entry.live.upperRangePct,
        };
      }

      let current = activeRunRef.current;
      if (!current) {
        const nextId = activeRunId ?? createStrategyRunId("wf");
        current = buildInitialStrategyRun({
          id: nextId,
          config: { ...config, steps: resolvedSteps.map((r) => r.step) },
          resolvedAmounts: resolvedMap,
          executionMode: modeForRun,
          tradingMode: isDemoMode ? "demo" : "real",
          entryPriceUsd: resolvedPool.priceUsd || 0,
          nowIso,
        });
        setActiveRunId(nextId);
      }

      const nextSteps = current.steps.map((s) => {
        if (s.stepId !== stepId) return s;
        return {
          ...s,
          ...(typeof patch.amountUsd === "number"
            ? { amountUsd: Number(patch.amountUsd.toFixed(2)) }
            : {}),
          state: mapStepStatusToRecordState(patch.status),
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
          updatedAt: nowIso,
        };
      });

      const updatedRun: StrategyRunRecord = {
        ...current,
        executionMode: modeForRun,
        steps: nextSteps,
        status: deriveStrategyRunStatus(nextSteps, current.status),
        updatedAt: nowIso,
      };
      activeRunRef.current = updatedRun;
      upsertStrategyRun(updatedRun);
    },
    [
      activeRunId,
      config,
      isDemoMode,
      resolvedPool.priceUsd,
      resolvedSteps,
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
      options?: { overrideAmountUsd?: number }
    ): Promise<{ status: StepRunStatus; response?: ProtocolSimulateResponse }> => {
      const rawAmountUsd =
        Math.round((options?.overrideAmountUsd ?? live.amountUsd) * 100) / 100;
      if (rawAmountUsd < 1) {
        setStepStates((prev) => ({
          ...prev,
          [step.id]: {
            ...(prev[step.id] ?? { status: "ok" }),
            status: "ok",
            error: undefined,
            executedSummaryVi: "Bỏ qua kiểm tra vì phân bổ $0 theo thanh trượt",
            executedSummaryEn: "Skipped dry-run because slider allocation is $0",
          },
        }));
        return { status: "ok" };
      }
      const effectiveAmountUsd = rawAmountUsd;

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
        setStepStates((prev) => ({
          ...prev,
          [step.id]: {
            ...(prev[step.id] ?? { status: "ok" }),
            status: "ok",
            response: reserveResp,
            error: undefined,
          },
        }));
        return { status: "ok", response: reserveResp };
      }

      setStepStates((prev) => ({
        ...prev,
        [step.id]: {
          ...(prev[step.id] ?? { status: "idle" }),
          status: "running",
          error: undefined,
        },
      }));

      const effectiveSimWallet =
        isDemoMode && !walletProvider ? undefined : (walletAddress ?? undefined);

      try {
        const res = await fetch("/api/protocol-simulate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            protocol: step.protocol,
            inputMint: step.inputMint || USDC_MINT,
            outputMint: step.outputMint || config.baseMint,
            outputSymbol: step.outputSymbol || config.baseSymbol,
            poolAddress:
              step.poolAddress || config.poolAddress || resolvedPool.address,
            amountUsd: effectiveAmountUsd,
            ...((live.tokenAmountUi ?? step.tokenAmountUi) &&
            (live.tokenAmountUi ?? step.tokenAmountUi)! > 0
              ? { inputAmountUi: live.tokenAmountUi ?? step.tokenAmountUi }
              : {}),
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

        if (!res.ok) {
          const errMsg = payload.error || `HTTP ${res.status}`;
          setStepStates((prev) => ({
            ...prev,
            [step.id]: {
              ...(prev[step.id] ?? { status: "idle" }),
              status: "error",
              error: errMsg,
            },
          }));
          return { status: "error" };
        }

        const isAuditDanger =
          step.protocol === "solana-audit" &&
          payload.auditVerdict?.level === "danger";
        const hasWarning =
          Boolean(payload.warningVi || payload.warningEn) ||
          (typeof payload.priceImpactPct === "number" &&
            payload.priceImpactPct >= 10);

        let nextStatus: StepRunStatus;
        if (isAuditDanger) {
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

        setStepStates((prev) => ({
          ...prev,
          [step.id]: {
            ...(prev[step.id] ?? { status: "idle" }),
            status: nextStatus,
            response: payload,
            error: undefined,
          },
        }));
        return { status: nextStatus, response: payload };
      } catch (err) {
        const errMsg =
          err instanceof Error
            ? err.message
            : t(
                "Không thể gọi API mô phỏng Mainnet",
                "Protocol simulation request failed"
              );
        setStepStates((prev) => ({
          ...prev,
          [step.id]: {
            ...(prev[step.id] ?? { status: "idle" }),
            status: "error",
            error: errMsg,
          },
        }));
        return { status: "error" };
      }
    },
    [
      config.baseMint,
      config.baseSymbol,
      config.poolAddress,
      isDemoMode,
      resolvedPool.address,
      walletAddress,
      walletProvider,
      t,
    ]
  );

  const signMainnetSwapStep = useCallback(
    async (
      step: ExecutionStepSpec,
      amountUsd: number
    ): Promise<{
      ok: boolean;
      signature?: string;
      confirmationStatus?: "finalized" | "confirmed" | "processed" | "submitted" | "failed";
      confirmedSlot?: number | null;
      summaryVi?: string;
      summaryEn?: string;
      error?: string;
    }> => {
      if (!walletAddress || !walletProvider?.signAndSendTransaction) {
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
        const isSell =
          step.actionKind === "sell" ||
          (outputMint === USDC_MINT && inputMint !== USDC_MINT);

        let amountRaw = "";
        let inAmountUiForLog = amountUsd;

        if (inputMint === USDC_MINT) {
          amountRaw = uiAmountToRawString(amountUsd, 6);
        } else {
          // Non-USDC input leg (e.g. Wallet Surgery SOL -> USDC sell):
          // Convert USD notional into exact raw input-token units using live Jupiter quote or pool spot price.
          const inDecimals = KNOWN_MINT_DECIMALS[inputMint] ?? 6;
          const priorSim = stepStates[step.id]?.response;
          if (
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
              )}&amountRaw=${encodeURIComponent(usdcRaw)}&slippageBps=50`
            );
            const priceJson = (await priceRes.json().catch(() => ({}))) as {
              outAmount?: string;
            };
            if (
              priceRes.ok &&
              typeof priceJson.outAmount === "string" &&
              /^\d+$/.test(priceJson.outAmount) &&
              BigInt(priceJson.outAmount) > BigInt(0)
            ) {
              amountRaw = priceJson.outAmount;
              inAmountUiForLog = Number(priceJson.outAmount) / 10 ** inDecimals;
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

        const res = await fetch("/api/jupiter-swap", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            inputMint,
            outputMint,
            amountRaw,
            slippageBps: step.slippageBps ?? 50,
            userPublicKey: walletAddress,
            riskOverrideConfirmed: allowDangerOverride,
          }),
        });
        const data = (await res.json()) as {
          swapTransaction?: string;
          error?: string;
        };
        if (!res.ok || !data.swapTransaction) {
          throw new Error(
            data.error || `Swap builder returned HTTP ${res.status}`
          );
        }

        const binStr = atob(data.swapTransaction);
        const txBytes = new Uint8Array(binStr.length);
        for (let i = 0; i < binStr.length; i += 1) {
          txBytes[i] = binStr.charCodeAt(i);
        }

        const versionedTx = VersionedTransaction.deserialize(txBytes);
        const signed = await walletProvider.signAndSendTransaction(versionedTx);
        const signature =
          typeof signed === "string"
            ? signed
            : signed && typeof signed === "object" && "signature" in signed
              ? String(signed.signature)
              : "";

        const priorRes = stepStates[step.id]?.response;
        let confirmationStatus:
          | "finalized"
          | "confirmed"
          | "processed"
          | "submitted"
          | "failed" = "submitted";
        let confirmedSlot: number | null = priorRes?.slot ?? null;
        let confirmErrText: string | null = null;

        if (signature) {
          setStepStates((prev) => ({
            ...prev,
            [step.id]: {
              ...(prev[step.id] ?? { status: "running" }),
              status: "running",
              signing: true,
              txSignature: signature,
              executedSummaryVi: "Đã gửi giao dịch — đang chờ xác nhận Solana Mainnet...",
              executedSummaryEn: "Submitted — awaiting Solana Mainnet confirmation...",
            },
          }));

          for (let attempt = 0; attempt < 6; attempt += 1) {
            await new Promise((resolve) => setTimeout(resolve, 1_800));
            try {
              const confRes = await fetch(
                `/api/solana-confirm?signature=${encodeURIComponent(signature)}`
              );
              if (!confRes.ok) continue;
              const confJson = (await confRes.json()) as {
                status?: "finalized" | "confirmed" | "processed" | "failed" | "pending";
                slot?: number | null;
                err?: unknown;
              };
              if (typeof confJson.slot === "number") {
                confirmedSlot = confJson.slot;
              }
              if (
                confJson.status === "finalized" ||
                confJson.status === "confirmed"
              ) {
                confirmationStatus = confJson.status;
                break;
              }
              if (confJson.status === "processed") {
                confirmationStatus = "processed";
              }
              if (confJson.status === "failed") {
                confirmationStatus = "failed";
                confirmErrText =
                  typeof confJson.err === "string"
                    ? confJson.err
                    : confJson.err && typeof confJson.err === "object"
                      ? JSON.stringify(confJson.err)
                      : "On-chain transaction reverted during confirmation";
                break;
              }
            } catch {
              // Continue polling until attempts complete
            }
          }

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
            outAmountUi: priorRes?.outAmountUi ?? 0,
            outSymbol: step.outputSymbol || config.baseSymbol,
            notionalUsd: amountUsd,
            priceImpactPct: priorRes?.priceImpactPct ?? 0,
            routeLabels: priorRes?.programsInvoked ?? ["Jupiter v6"],
            signature,
            mainnetSlot: confirmedSlot,
            unitsConsumed: priorRes?.unitsConsumed ?? null,
            confirmationStatus,
            timestamp: new Date().toISOString(),
          });
        }

        if (confirmationStatus === "failed") {
          const failMsgVi = confirmErrText
            ? `Giao dịch Mainnet bị revert khi xác nhận: ${confirmErrText}`
            : "Giao dịch bị lỗi khi xác nhận trên Solana Mainnet — quy trình đã dừng để bảo vệ vốn.";
          const failMsgEn = confirmErrText
            ? `Mainnet transaction reverted during confirmation: ${confirmErrText}`
            : "Transaction reverted during Solana Mainnet confirmation — pipeline halted.";
          const failMsg = isVi ? failMsgVi : failMsgEn;
          setStepStates((prev) => ({
            ...prev,
            [step.id]: {
              ...(prev[step.id] ?? { status: "error" }),
              status: "error",
              signing: false,
              txSignature: signature || undefined,
              signError: failMsg,
              executedSummaryVi: failMsgVi,
              executedSummaryEn: failMsgEn,
            },
          }));
          return {
            ok: false,
            signature: signature || undefined,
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
          confirmationStatus === "finalized" || confirmationStatus === "confirmed";
        const summaryVi = isConfirmedOnChain
          ? `Đã xác nhận Swap $${amtStr} trên Solana Mainnet${slotPart}`
          : `Đã gửi Swap $${amtStr} lên Solana Mainnet (đang xác nhận)${slotPart}`;
        const summaryEn = isConfirmedOnChain
          ? `Confirmed $${amtStr} swap on Solana Mainnet${slotPart}`
          : `Submitted $${amtStr} swap to Solana Mainnet (confirming)${slotPart}`;

        setStepStates((prev) => ({
          ...prev,
          [step.id]: {
            ...(prev[step.id] ?? { status: "executed" }),
            status: "executed",
            signing: false,
            txSignature: signature || undefined,
            signError: undefined,
            executedAmountUsd: amountUsd,
            executedSummaryVi: summaryVi,
            executedSummaryEn: summaryEn,
          },
        }));
        return {
          ok: true,
          signature: signature || undefined,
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
      stepStates,
      recordLiveTrade,
      t,
    ]
  );

  /**
   * Executes a single step honestly in Demo OR Real mode:
   * - solana-audit: runs real 6-criteria Solana RPC check; blocks if DANGER unless overridden.
   * - jupiter / jito:
   *   - Demo mode: fetches real Jupiter quote + simulation, then executes actual `executePaperBuy` on Demo wallet.
   *   - Real mode: simulates then triggers Phantom/Solflare signing for Jupiter VersionedTransaction.
   * - orca / raydium / meteora / kamino:
   *   - Demo mode: verifies on-chain program + V3 deposit split via RPC, then persists active strategy position in `strategyRuns`.
   *   - Real mode: verifies on-chain program + deposit split via RPC and marks ready to finalize on the verified protocol UI.
   */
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
        modeForRun?: StrategyRunMode;
        forceOverrideDanger?: boolean;
        scaleFactor?: number;
      }
    ): Promise<{
      ok: boolean;
      haltedDanger?: boolean;
      status: StepRunStatus;
      response?: ProtocolSimulateResponse;
      error?: string;
    }> => {
      const modeUsed = options?.modeForRun ?? execMode;
      const runScaleFactor = options?.scaleFactor ?? 1;
      const rawTargetUsd =
        Math.round((options?.overrideAmountUsd ?? live.amountUsd) * 100) / 100;

      // Never fabricate a $1 order when slider allocation intentionally reduces a step to $0
      if (rawTargetUsd < 1) {
        const skipVi = "Bỏ qua bước này ($0 phân bổ theo thanh trượt hiện tại)";
        const skipEn = "Skipped step ($0 allocation under current slider settings)";
        setStepStates((prev) => ({
          ...prev,
          [step.id]: {
            ...(prev[step.id] ?? { status: "executed" }),
            status: "executed",
            executing: false,
            error: undefined,
            executedAmountUsd: 0,
            executedSummaryVi: skipVi,
            executedSummaryEn: skipEn,
          },
        }));
        persistStepUpdateToRun(
          step.id,
          {
            status: "executed",
            amountUsd: 0,
            summaryVi: skipVi,
            summaryEn: skipEn,
          },
          modeUsed,
          runScaleFactor
        );
        return { ok: true, status: "executed" };
      }

      const effectiveUsd = rawTargetUsd;

      // Reserve / Cash Hold leg: zero-swap defensive cash buffer (never spends USDC!)
      if (step.protocol === "reserve" || step.actionKind === "hold") {
        const summaryVi = `✓ Đã giữ dự phòng $${Math.round(effectiveUsd).toLocaleString("en-US")} ${step.outputSymbol || "USDC"} trong ví`;
        const summaryEn = `✓ Reserved $${Math.round(effectiveUsd).toLocaleString("en-US")} ${step.outputSymbol || "USDC"} cash buffer in wallet`;
        setStepStates((prev) => ({
          ...prev,
          [step.id]: {
            ...(prev[step.id] ?? { status: "executed" }),
            status: "executed",
            executing: false,
            error: undefined,
            executedAmountUsd: effectiveUsd,
            executedSummaryVi: summaryVi,
            executedSummaryEn: summaryEn,
          },
        }));
        persistStepUpdateToRun(
          step.id,
          {
            status: "executed",
            amountUsd: effectiveUsd,
            summaryVi,
            summaryEn,
          },
          modeUsed,
          runScaleFactor
        );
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

      // Step 1: Always run live Mainnet RPC / Jupiter verification first
      const sim = await simulateSingleStep(step, live, {
        overrideAmountUsd: effectiveUsd,
      });

      if (sim.status === "error" || !sim.response) {
        setStepStates((prev) => ({
          ...prev,
          [step.id]: {
            ...(prev[step.id] ?? { status: "error" }),
            executing: false,
          },
        }));
        persistStepUpdateToRun(
          step.id,
          { status: "error", amountUsd: effectiveUsd },
          modeUsed,
          runScaleFactor
        );
        return {
          ok: false,
          status: "error",
          error: t("Xác minh on-chain thất bại", "On-chain verification failed"),
        };
      }

      // Protocol A: Solana RPC Pre-Trade Audit
      if (step.protocol === "solana-audit") {
        const isDanger = sim.response.auditVerdict?.level === "danger";
        const bypass = Boolean(options?.forceOverrideDanger || allowDangerOverride);
        if (isDanger && !bypass) {
          const reason = t(
            `Bước 1 phát hiện rủi ro NGHIÊM TRỌNG (${sim.response.auditVerdict?.failedCount ?? 1} tiêu chí không đạt) — quy trình đã tự dừng để bảo vệ vốn.`,
            `Step 1 detected HIGH RISK (${sim.response.auditVerdict?.failedCount ?? 1} failed criteria) — pipeline halted to protect funds.`
          );
          setStepStates((prev) => ({
            ...prev,
            [step.id]: {
              ...(prev[step.id] ?? { status: "blocked" }),
              status: "blocked",
              executing: false,
              executedSummaryVi: reason,
              executedSummaryEn: reason,
            },
          }));
          persistStepUpdateToRun(
            step.id,
            {
              status: "blocked",
              amountUsd: effectiveUsd,
              response: sim.response,
              summaryVi: reason,
              summaryEn: reason,
            },
            modeUsed,
            runScaleFactor
          );
          return {
            ok: false,
            haltedDanger: true,
            status: "blocked",
            response: sim.response,
            error: reason,
          };
        }

        const passed = sim.response.auditVerdict?.passedCount ?? 6;
        const total = sim.response.auditVerdict?.totalCount ?? 6;
        const summaryVi = isDanger
          ? `Đã ghi nhận cảnh báo rủi ro cao (bỏ qua thủ công) · ${passed}/${total} tiêu chí`
          : `Đạt cổng an toàn on-chain (${passed}/${total} tiêu chí)`;
        const summaryEn = isDanger
          ? `High risk acknowledged manually · ${passed}/${total} checks`
          : `Passed on-chain safety gate (${passed}/${total} checks)`;

        setStepStates((prev) => ({
          ...prev,
          [step.id]: {
            ...(prev[step.id] ?? { status: "executed" }),
            status: "executed",
            executing: false,
            executedAmountUsd: effectiveUsd,
            executedSummaryVi: summaryVi,
            executedSummaryEn: summaryEn,
          },
        }));
        persistStepUpdateToRun(
          step.id,
          {
            status: "executed",
            amountUsd: effectiveUsd,
            response: sim.response,
            summaryVi,
            summaryEn,
          },
          modeUsed,
          runScaleFactor
        );
        return { ok: true, status: "executed", response: sim.response };
      }

      // Protocol B: Jupiter Swap (both Demo & Real native signing) or Jito Stake (Demo paper leg)
      if (step.protocol === "jupiter" || (step.protocol === "jito" && isDemoMode)) {
        const stepInputMint = step.inputMint || USDC_MINT;
        const stepOutputMint = step.outputMint || config.baseMint;
        const isSellLeg =
          step.actionKind === "sell" ||
          (stepOutputMint === USDC_MINT && stepInputMint !== USDC_MINT);

        if (isDemoMode) {
          const latestWallet = useWorkbenchStore.getState().paperWallet;

          // Native token staking leg in Demo (e.g. 100 SOL -> jitoSOL):
          // Do NOT falsely debit Demo USDC for already-held / modeled SOL principal!
          if (step.protocol === "jito" && stepInputMint !== USDC_MINT) {
            const qtyUi = live.tokenAmountUi ?? step.tokenAmountUi;
            const unitLabel = live.tokenAmountUnit || step.tokenAmountUnit || step.inputSymbol || "SOL";
            const inLabel =
              qtyUi && qtyUi > 0
                ? `${qtyUi.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${unitLabel}`
                : `$${Math.round(effectiveUsd).toLocaleString("en-US")} ${step.inputSymbol || "SOL"}`;
            const outLabel =
              sim.response.outAmountUi !== null && sim.response.outAmountUi > 0
                ? `~${sim.response.outAmountUi.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${sim.response.outSymbol ?? step.outputSymbol}`
                : step.outputSymbol || "jitoSOL";
            const summaryVi = `Đã stake ${inLabel} → ${outLabel} (vốn gốc mô phỏng)`;
            const summaryEn = `Staked ${inLabel} → ${outLabel} (modeled principal)`;

            setStepStates((prev) => ({
              ...prev,
              [step.id]: {
                ...(prev[step.id] ?? { status: "executed" }),
                status: "executed",
                executing: false,
                error: undefined,
                executedAmountUsd: effectiveUsd,
                executedSummaryVi: summaryVi,
                executedSummaryEn: summaryEn,
              },
            }));
            persistStepUpdateToRun(
              step.id,
              {
                status: "executed",
                amountUsd: effectiveUsd,
                response: sim.response,
                summaryVi,
                summaryEn,
              },
              modeUsed,
              runScaleFactor
            );
            return { ok: true, status: "executed", response: sim.response };
          }

          // Sell leg in Demo (e.g. Wallet Surgery SOL -> USDC or PAXG -> USDC)
          if (isSellLeg) {
            const heldPos = latestWallet.positions[stepInputMint];
            if (!heldPos || heldPos.amount <= 1e-8) {
              const noteVi = `Đã kiểm tra thanh khoản bán $${effectiveUsd.toLocaleString("en-US")} ${step.inputSymbol} trên Mainnet (chưa nắm giữ ${step.inputSymbol})`;
              const noteEn = `Verified $${effectiveUsd.toLocaleString("en-US")} ${step.inputSymbol} sell route on Mainnet (${step.inputSymbol} not held)`;
              setStepStates((prev) => ({
                ...prev,
                [step.id]: {
                  ...(prev[step.id] ?? { status: "executed" }),
                  status: "executed",
                  executing: false,
                  error: undefined,
                  executedAmountUsd: 0,
                  executedSummaryVi: noteVi,
                  executedSummaryEn: noteEn,
                },
              }));
              persistStepUpdateToRun(
                step.id,
                {
                  status: "executed",
                  amountUsd: 0,
                  response: sim.response,
                  summaryVi: noteVi,
                  summaryEn: noteEn,
                },
                modeUsed,
                runScaleFactor
              );
              return { ok: true, status: "executed", response: sim.response };
            }

            const simInQty =
              typeof sim.response.inAmountUi === "number" &&
              sim.response.inAmountUi > 0
                ? sim.response.inAmountUi
                : heldPos.avgEntryPriceUsd > 0
                  ? effectiveUsd / heldPos.avgEntryPriceUsd
                  : 0;
            const simOutUsdc =
              typeof sim.response.outAmountUi === "number" &&
              sim.response.outAmountUi > 0
                ? sim.response.outAmountUi
                : effectiveUsd;
            const sellQty = Math.min(heldPos.amount, simInQty);
            const impliedUnitPrice =
              simInQty > 0 ? simOutUsdc / simInQty : heldPos.avgEntryPriceUsd;
            const usdcProceeds = Number((sellQty * impliedUnitPrice).toFixed(2));

            const sellFill = executePaperSell(latestWallet, {
              mint: stepInputMint,
              tokenSold: sellQty,
              usdcReceived: usdcProceeds,
              priceImpactPct: sim.response.priceImpactPct ?? 0,
              routeLabels: sim.response.programsInvoked,
              mainnetSlot: sim.response.slot,
              unitsConsumed: sim.response.unitsConsumed,
            });
            if (!sellFill.ok) {
              setStepStates((prev) => ({
                ...prev,
                [step.id]: {
                  ...(prev[step.id] ?? { status: "error" }),
                  status: "error",
                  executing: false,
                  error: sellFill.error,
                },
              }));
              return {
                ok: false,
                status: "error",
                response: sim.response,
                error: sellFill.error,
              };
            }

            setPaperWallet(sellFill.state);
            const summaryVi = `Đã bán -${sellFill.trade.inAmountUi.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${sellFill.trade.inSymbol} → +$${sellFill.trade.outAmountUi.toLocaleString("en-US")} USDC`;
            const summaryEn = `Sold -${sellFill.trade.inAmountUi.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${sellFill.trade.inSymbol} → +$${sellFill.trade.outAmountUi.toLocaleString("en-US")} USDC`;

            setStepStates((prev) => ({
              ...prev,
              [step.id]: {
                ...(prev[step.id] ?? { status: "executed" }),
                status: "executed",
                executing: false,
                error: undefined,
                executedAmountUsd: usdcProceeds,
                executedSummaryVi: summaryVi,
                executedSummaryEn: summaryEn,
              },
            }));
            persistStepUpdateToRun(
              step.id,
              {
                status: "executed",
                amountUsd: usdcProceeds,
                response: sim.response,
                summaryVi,
                summaryEn,
              },
              modeUsed,
              runScaleFactor
            );
            return { ok: true, status: "executed", response: sim.response };
          }

          // Chained swaps funded by Kamino borrowed USDC (e.g. Step 3 USDC -> SOL for Orca LP)
          // draw from pipeline borrowed credit instead of double-charging Demo wallet USDC.
          const isFundedByBorrowedLeg =
            step.fundingSource === "borrowed" ||
            (step.fundingSource === "lp-prep" &&
              (borrowedUsdcCreditRef.current >= effectiveUsd - 0.01 ||
                Boolean(
                  step.dependsOnStepId &&
                    resolvedSteps.some(
                      (e) =>
                        e.step.id === step.dependsOnStepId &&
                        e.step.protocol === "kamino"
                    )
                )));

          if (isFundedByBorrowedLeg) {
            if (borrowedUsdcCreditRef.current >= effectiveUsd) {
              borrowedUsdcCreditRef.current = Math.max(
                0,
                Math.round((borrowedUsdcCreditRef.current - effectiveUsd) * 100) / 100
              );
            }
            const outLabel =
              sim.response.outAmountUi !== null && sim.response.outAmountUi > 0
                ? `${sim.response.outAmountUi.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${sim.response.outSymbol ?? step.outputSymbol}`
                : step.outputSymbol || config.baseSymbol;
            const summaryVi = `Đã đổi từ vốn vay Kamino: $${Math.round(effectiveUsd).toLocaleString("en-US")} USDC → ~${outLabel}`;
            const summaryEn = `Swapped from Kamino borrowed USDC: $${Math.round(effectiveUsd).toLocaleString("en-US")} USDC → ~${outLabel}`;

            setStepStates((prev) => ({
              ...prev,
              [step.id]: {
                ...(prev[step.id] ?? { status: "executed" }),
                status: "executed",
                executing: false,
                error: undefined,
                executedAmountUsd: effectiveUsd,
                executedSummaryVi: summaryVi,
                executedSummaryEn: summaryEn,
              },
            }));
            persistStepUpdateToRun(
              step.id,
              {
                status: "executed",
                amountUsd: effectiveUsd,
                response: sim.response,
                summaryVi,
                summaryEn,
              },
              modeUsed,
              runScaleFactor
            );
            return { ok: true, status: "executed", response: sim.response };
          }

          if (effectiveUsd > latestWallet.usdcBalance + 0.01) {
            const msg = t(
              `Số dư hiện có $${latestWallet.usdcBalance.toFixed(2)} USDC (bước này cần $${effectiveUsd.toLocaleString("en-US")}). Hãy nạp thêm số dư hoặc chạy theo số dư khả dụng.`,
              `Available balance is $${latestWallet.usdcBalance.toFixed(2)} USDC (step requires $${effectiveUsd.toLocaleString("en-US")}). Top up or scale to available balance.`
            );
            setStepStates((prev) => ({
              ...prev,
              [step.id]: {
                ...(prev[step.id] ?? { status: "warn" }),
                status: "warn",
                executing: false,
                error: msg,
              },
            }));
            return { ok: false, status: "warn", response: sim.response, error: msg };
          }

          // Use real Jupiter output amount from live Mainnet simulation
          const fallbackPx =
            stepOutputMint === resolvedPool.baseMint && resolvedPool.priceUsd > 0
              ? resolvedPool.priceUsd
              : 0;
          const outQty =
            sim.response.outAmountUi !== null && sim.response.outAmountUi > 0
              ? sim.response.outAmountUi
              : fallbackPx > 0
                ? effectiveUsd / fallbackPx
                : 0;

          if (outQty <= 0) {
            const msg = t(
              "Không lấy được báo giá Jupiter thực để khớp lệnh.",
              "Could not resolve live Jupiter quote for execution."
            );
            setStepStates((prev) => ({
              ...prev,
              [step.id]: {
                ...(prev[step.id] ?? { status: "error" }),
                status: "error",
                executing: false,
                error: msg,
              },
            }));
            return { ok: false, status: "error", response: sim.response, error: msg };
          }

          const resolvedDecimals = KNOWN_MINT_DECIMALS[stepOutputMint] ?? 6;
          const fill = executePaperBuy(latestWallet, {
            mint: stepOutputMint,
            symbol: step.outputSymbol || config.baseSymbol,
            decimals: resolvedDecimals,
            poolAddress:
              step.poolAddress || config.poolAddress || resolvedPool.address,
            usdcSpent: effectiveUsd,
            tokenReceived: outQty,
            priceImpactPct: sim.response.priceImpactPct ?? 0,
            routeLabels: sim.response.programsInvoked,
            mainnetSlot: sim.response.slot,
            unitsConsumed: sim.response.unitsConsumed,
          });

          if (!fill.ok) {
            setStepStates((prev) => ({
              ...prev,
              [step.id]: {
                ...(prev[step.id] ?? { status: "error" }),
                status: "error",
                executing: false,
                error: fill.error,
              },
            }));
            return {
              ok: false,
              status: "error",
              response: sim.response,
              error: fill.error,
            };
          }

          setPaperWallet(fill.state);
          const summaryVi = `Đã khớp: -$${fill.trade.inAmountUi.toLocaleString("en-US")} USDC → +${fill.trade.outAmountUi.toLocaleString("en-US", { maximumFractionDigits: 6 })} ${fill.trade.outSymbol}`;
          const summaryEn = `Filled: -$${fill.trade.inAmountUi.toLocaleString("en-US")} USDC → +${fill.trade.outAmountUi.toLocaleString("en-US", { maximumFractionDigits: 6 })} ${fill.trade.outSymbol}`;

          setStepStates((prev) => ({
            ...prev,
            [step.id]: {
              ...(prev[step.id] ?? { status: "executed" }),
              status: "executed",
              executing: false,
              error: undefined,
              executedAmountUsd: effectiveUsd,
              executedSummaryVi: summaryVi,
              executedSummaryEn: summaryEn,
            },
          }));
          persistStepUpdateToRun(
            step.id,
            {
              status: "executed",
              amountUsd: effectiveUsd,
              response: sim.response,
              summaryVi,
              summaryEn,
            },
            modeUsed,
            runScaleFactor
          );
          return { ok: true, status: "executed", response: sim.response };
        }

        // Real wallet mode -> sign actual Mainnet Jupiter transaction + poll /api/solana-confirm
        if (canSignSwap) {
          const signed = await signMainnetSwapStep(step, effectiveUsd);
          setStepStates((prev) => ({
            ...prev,
            [step.id]: {
              ...(prev[step.id] ?? { status: signed.ok ? "executed" : "error" }),
              status: signed.ok ? "executed" : "error",
              executing: false,
            },
          }));
          if (signed.ok) {
            persistStepUpdateToRun(
              step.id,
              {
                status: "executed",
                amountUsd: effectiveUsd,
                response: sim.response,
                txSignature: signed.signature,
                summaryVi:
                  signed.summaryVi ??
                  `Đã gửi Swap $${Math.round(effectiveUsd).toLocaleString("en-US")} lên Mainnet`,
                summaryEn:
                  signed.summaryEn ??
                  `Submitted $${Math.round(effectiveUsd).toLocaleString("en-US")} swap on Mainnet`,
              },
              modeUsed,
              runScaleFactor
            );
            return { ok: true, status: "executed", response: sim.response };
          }
          persistStepUpdateToRun(
            step.id,
            {
              status: "error",
              amountUsd: effectiveUsd,
              response: sim.response,
              txSignature: signed.signature,
              summaryVi: signed.summaryVi ?? signed.error,
              summaryEn: signed.summaryEn ?? signed.error,
            },
            modeUsed,
            runScaleFactor
          );
          return {
            ok: false,
            status: "error",
            response: sim.response,
            error: signed.error,
          };
        }

        // Real mode but no wallet connected
        const needWalletMsg = t(
          "Hãy kết nối ví Phantom/Solflare để ký lệnh Mainnet, hoặc chuyển sang chế độ Demo để khớp thử.",
          "Connect Phantom/Solflare to sign on Mainnet, or switch to Demo mode for paper execution."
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

      // Protocol C: External protocols — LP (Orca / Raydium / Meteora), Lending (Kamino), or Real-mode Jito Stake
      const protoLabel = PROTOCOL_DISPLAY_LABELS[step.protocol];
      const isKaminoBorrowStep =
        step.protocol === "kamino" &&
        (step.actionKind === "kamino-collateral" ||
          (step.inputMint !== USDC_MINT && step.outputMint === USDC_MINT));
      if (isDemoMode && isKaminoBorrowStep) {
        borrowedUsdcCreditRef.current =
          Math.round((borrowedUsdcCreditRef.current + effectiveUsd) * 100) / 100;
      }
      const kaminoCollateralUsd =
        live.collateralAmountUsd ?? step.collateralAmountUsd;
      const kaminoCollateralSym =
        live.collateralSymbol ?? step.collateralSymbol ?? step.inputSymbol;
      const kaminoBorrowOutSym =
        step.outputSymbol.toUpperCase() === step.inputSymbol.toUpperCase()
          ? "USDC"
          : step.outputSymbol;

      const jitoRealSplit =
        step.protocol === "jito"
          ? (() => {
              const qtyUi = live.tokenAmountUi ?? step.tokenAmountUi;
              const unitLabel =
                live.tokenAmountUnit || step.tokenAmountUnit || step.inputSymbol || "SOL";
              const inLabel =
                qtyUi && qtyUi > 0
                  ? `${qtyUi.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${unitLabel}`
                  : `$${Math.round(effectiveUsd).toLocaleString("en-US")} ${step.inputSymbol || "SOL"}`;
              const outLabel =
                sim.response.outAmountUi !== null && sim.response.outAmountUi > 0
                  ? `~${sim.response.outAmountUi.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${sim.response.outSymbol ?? step.outputSymbol}`
                  : step.outputSymbol || "jitoSOL";
              return `${inLabel} → ${outLabel}`;
            })()
          : null;

      const splitTextBase = sim.response.lpDepositSplit
        ? `${sim.response.lpDepositSplit.baseTokenAmount.toLocaleString("en-US", { maximumFractionDigits: 3 })} ${cleanLpBaseSymbol(sim.response.lpDepositSplit.baseSymbol, step.inputSymbol)} + ${formatUsdCompact(sim.response.lpDepositSplit.quoteUsdAmount)} USDC [${formatTokenPrice(sim.response.lpDepositSplit.lowerPriceUsd)} – ${formatTokenPrice(sim.response.lpDepositSplit.upperPriceUsd)}]`
        : jitoRealSplit;
      const splitTextVi =
        splitTextBase ??
        (isKaminoBorrowStep && kaminoCollateralUsd && kaminoCollateralUsd > 0
          ? `thế chấp ~$${Math.round(kaminoCollateralUsd).toLocaleString("en-US")} ${kaminoCollateralSym} → vay $${Math.round(effectiveUsd).toLocaleString("en-US")} ${kaminoBorrowOutSym}`
          : `$${Math.round(effectiveUsd).toLocaleString("en-US")} ${kaminoBorrowOutSym}`);
      const splitTextEn =
        splitTextBase ??
        (isKaminoBorrowStep && kaminoCollateralUsd && kaminoCollateralUsd > 0
          ? `collateral ~$${Math.round(kaminoCollateralUsd).toLocaleString("en-US")} ${kaminoCollateralSym} → borrow $${Math.round(effectiveUsd).toLocaleString("en-US")} ${kaminoBorrowOutSym}`
          : `$${Math.round(effectiveUsd).toLocaleString("en-US")} ${kaminoBorrowOutSym}`);

      const shortProtoLabel = PROTOCOL_SHORT_BADGE_LABELS[step.protocol];
      const summaryVi = isDemoMode
        ? isKaminoBorrowStep
          ? `Đã mở vị thế Kamino · ${splitTextVi} (ghi có cho bước kế tiếp)`
          : `Đã mở vị thế ${protoLabel} · ${splitTextVi} (theo dõi trong Danh mục)`
        : `Đã xác minh RPC ${protoLabel} · Sẵn sàng thực thi ${splitTextVi} trên ${shortProtoLabel}`;
      const summaryEn = isDemoMode
        ? isKaminoBorrowStep
          ? `Opened Kamino position · ${splitTextEn} (credited downstream)`
          : `Opened ${protoLabel} position · ${splitTextEn} (tracked in Portfolio)`
        : `RPC verified ${protoLabel} · Ready to finalize ${splitTextEn} on ${shortProtoLabel}`;

      setStepStates((prev) => ({
        ...prev,
        [step.id]: {
          ...(prev[step.id] ?? { status: "executed" }),
          status: "executed",
          executing: false,
          error: undefined,
          executedAmountUsd: effectiveUsd,
          executedSummaryVi: summaryVi,
          executedSummaryEn: summaryEn,
        },
      }));
      persistStepUpdateToRun(
        step.id,
        {
          status: "executed",
          amountUsd: effectiveUsd,
          response: sim.response,
          summaryVi,
          summaryEn,
        },
        modeUsed,
        runScaleFactor
      );
      return { ok: true, status: "executed", response: sim.response };
    },
    [
      allowDangerOverride,
      canSignSwap,
      config.baseMint,
      config.baseSymbol,
      config.poolAddress,
      execMode,
      isDemoMode,
      persistStepUpdateToRun,
      resolvedPool.address,
      resolvedPool.baseMint,
      resolvedPool.priceUsd,
      resolvedSteps,
      setPaperWallet,
      signMainnetSwapStep,
      simulateSingleStep,
      t,
    ]
  );

  const handleSimulateAll = useCallback(async () => {
    if (runAllBusy || resolvedSteps.length === 0) return;
    setRunAllBusy(true);
    setBatchHaltedReason(null);
    let totalCu = 0;
    let latestSlot: number | null = null;
    let okCount = 0;
    let warnCount = 0;
    let errCount = 0;

    try {
      for (const { step, live } of resolvedSteps) {
        const result = await simulateSingleStep(step, live);
        if (result.status === "ok") okCount += 1;
        else if (result.status === "warn") warnCount += 1;
        else errCount += 1;

        if (result.response?.unitsConsumed) {
          totalCu += result.response.unitsConsumed;
        }
        if (result.response?.slot) {
          latestSlot = result.response.slot;
        }
      }

      const slotPart =
        latestSlot !== null
          ? `Slot #${latestSlot.toLocaleString("en-US")}`
          : "Solana Mainnet";
      const cuPart =
        totalCu > 0
          ? `${totalCu.toLocaleString("en-US")} CU`
          : t("Đã xác minh RPC", "RPC Verified");
      const passWord = t("đạt", "PASS");
      const desc = `${slotPart} · ${cuPart} · ${okCount}/${resolvedSteps.length} ${passWord}`;

      if (errCount > 0) {
        toast.error(
          t("Kiểm tra luồng có bước gặp rủi ro/lỗi", "Dry-run found risks or errors"),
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
            "Kiểm tra toàn bộ luồng Mainnet đạt yêu cầu",
            "Full Mainnet dry-run passed"
          ),
          { description: desc }
        );
      }
    } finally {
      setRunAllBusy(false);
    }
  }, [runAllBusy, resolvedSteps, simulateSingleStep, t]);

  const handleRunBatch = useCallback(
    async (options?: { scaleToAvailableDemo?: boolean }) => {
      if (runAllBusy || resolvedSteps.length === 0) return;
      setRunAllBusy(true);
      setBatchHaltedReason(null);

      // Start a fresh tracked strategy run for a new 1-click batch execution
      activeRunRef.current = null;
      borrowedUsdcCreditRef.current = 0;
      setActiveRunId(null);

      let scaleFactor = 1;
      if (isDemoMode && options?.scaleToAvailableDemo && totalSwapUsdcNeeded > 0) {
        const avail = Math.max(
          0,
          useWorkbenchStore.getState().paperWallet.usdcBalance - 0.05
        );
        if (avail < 1) {
          toast.error(
            t("Số dư không còn đủ USDC khả dụng", "No USDC balance available")
          );
          setRunAllBusy(false);
          return;
        }
        scaleFactor = Math.min(1, avail / totalSwapUsdcNeeded);
      }

      let executedCount = 0;
      let totalCu = 0;

      try {
        for (const { step, live } of resolvedSteps) {
          const scaledUsd =
            live.amountUsd < 1
              ? 0
              : scaleFactor < 1
                ? Math.round(live.amountUsd * scaleFactor * 100) / 100
                : live.amountUsd;

          const res = await executeSingleStep(step, live, {
            overrideAmountUsd: scaledUsd,
            modeForRun: "batch",
            scaleFactor,
          });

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
                `Đã xử lý ${executedCount}/${resolvedSteps.length} bước Mainnet`,
                `Processed ${executedCount}/${resolvedSteps.length} Mainnet steps`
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
        setRunAllBusy(false);
      }
    },
    [
      runAllBusy,
      resolvedSteps,
      isDemoMode,
      totalSwapUsdcNeeded,
      executeSingleStep,
      t,
    ]
  );

  const handleResetProgress = useCallback(() => {
    const idsToRemove = new Set<string>();
    if (activeRunId) idsToRemove.add(activeRunId);
    if (activeRunRef.current?.id) idsToRemove.add(activeRunRef.current.id);
    if (config.sourceGenUiNodeId) {
      const currentRuns = useWorkbenchStore.getState().strategyRuns;
      for (const r of currentRuns) {
        if (r.sourceGenUiNodeId === config.sourceGenUiNodeId && r.status !== "closed") {
          idsToRemove.add(r.id);
        }
      }
    }
    for (const id of idsToRemove) {
      removeStrategyRun(id);
    }

    setStepStates({});
    setBatchHaltedReason(null);
    setAllowDangerOverride(false);
    activeRunRef.current = null;
    borrowedUsdcCreditRef.current = 0;
    setActiveRunId(null);
  }, [activeRunId, config.sourceGenUiNodeId, removeStrategyRun]);

  const firstNonExecutedIdx = useMemo(
    () =>
      resolvedSteps.findIndex(
        ({ step }) => stepStates[step.id]?.status !== "executed"
      ),
    [resolvedSteps, stepStates]
  );

  const kaminoBorrowStepUsd = useMemo(() => {
    const kaminoEntry = resolvedSteps.find(
      ({ step }) => step.protocol === "kamino"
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
    const raw = isVi ? config.titleVi : config.titleEn;
    if (/^(?:Quy trình|Flow)\s*·/i.test(raw)) return raw;
    return `${isVi ? "Quy trình" : "Flow"} · ${raw}`;
  }, [config.titleEn, config.titleVi, isVi]);

  return (
    <div
      data-testid="execution-flow-panel"
      className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-surface-1 text-zinc-100"
    >
      {/* Standalone Top Header Bar (omitted when embedded inside GenUiPanel Stage 2) */}
      {!embedded && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface-0 px-3.5 py-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-accent-solid/35 bg-accent-solid/15 text-accent">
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
                className={`nodrag nopan inline-flex h-full cursor-pointer items-center gap-1.5 rounded-[3px] px-2.5 transition-colors ${
                  execMode === "step-by-step"
                    ? "bg-accent-solid font-semibold text-white"
                    : "text-zinc-400 hover:text-zinc-100"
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
                className={`nodrag nopan inline-flex h-full cursor-pointer items-center gap-1.5 rounded-[3px] px-2.5 transition-colors ${
                  execMode === "batch"
                    ? "bg-accent-solid font-semibold text-white"
                    : "text-zinc-400 hover:text-zinc-100"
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
            <button
              type="button"
              data-testid="exec-simulate-all-btn"
              disabled={runAllBusy || resolvedSteps.length === 0}
              onClick={() => void handleSimulateAll()}
              className="nodrag nopan inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-[var(--radius-control)] border border-border bg-surface-0 px-2.5 text-[11px] font-medium text-zinc-200 transition-colors hover:border-border-focus hover:text-zinc-50 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {runAllBusy ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" aria-hidden="true" />
              ) : (
                <FlaskConical className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
              )}
              <span>{t("Kiểm tra thử", "Dry-Run")}</span>
            </button>

            {execMode === "batch" && (
              <button
                type="button"
                data-testid="exec-run-batch-btn"
                disabled={
                  runAllBusy ||
                  resolvedSteps.length === 0 ||
                  allStepsExecuted ||
                  (isDemoMode && demoShortfallUsd > 0.01)
                }
                onClick={() => void handleRunBatch()}
                className={`nodrag nopan inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-[var(--radius-control)] px-3 text-xs font-semibold transition-colors disabled:cursor-not-allowed ${
                  allStepsExecuted
                    ? "border border-up/35 bg-up/12 text-up disabled:opacity-85"
                    : "bg-up text-[#0b090e] hover:bg-up/90 disabled:border disabled:border-border/50 disabled:bg-surface-1/60 disabled:text-zinc-500 disabled:opacity-55 disabled:hover:bg-surface-1/60"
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
                      {t(
                        `Chạy ${resolvedSteps.length} bước`,
                        `Run ${resolvedSteps.length} Steps`
                      )}
                    </span>
                  </>
                )}
              </button>
            )}

            {completedStepsCount > 0 && (
              <button
                type="button"
                onClick={handleResetProgress}
                data-testid="exec-reset-progress-btn"
                title={t("Đặt lại trạng thái phiên chạy", "Reset run state")}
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
                className="nodrag nopan inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface-0 px-2 text-[11px] font-medium text-zinc-300 transition-colors hover:border-border-focus hover:text-zinc-50"
              >
                <Layers className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                <span className="hidden md:inline">
                  {t("Tab riêng", "Pop-out")}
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

      {/* Honest Balance Guard Banner (only for un-executed swap steps; never nags after completion!) */}
      {isDemoMode && !allStepsExecuted && demoShortfallUsd > 0.01 && (
        <div
          data-testid="exec-demo-balance-guard"
          className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-400/25 bg-amber-400/[0.06] px-3.5 py-2 text-[11px]"
        >
          <div className="flex min-w-0 items-center gap-2 text-amber-200">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-300" aria-hidden="true" />
            <span>
              {t(
                `Quy trình cần $${Math.round(totalSwapUsdcNeeded).toLocaleString("en-US")} USDC · Số dư hiện có $${paperWallet.usdcBalance.toLocaleString("en-US", { maximumFractionDigits: 2 })}.`,
                `Pipeline requires $${Math.round(totalSwapUsdcNeeded).toLocaleString("en-US")} USDC · Available balance $${paperWallet.usdcBalance.toLocaleString("en-US", { maximumFractionDigits: 2 })}.`
              )}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              data-testid="exec-topup-demo-btn"
              disabled={runAllBusy}
              onClick={() => {
                topUpPaperWalletUsdc(suggestedTopUpTarget);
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
              className="nodrag nopan inline-flex h-6 cursor-pointer items-center gap-1 rounded-[var(--radius-control)] border border-up/40 bg-up/15 px-2 text-[11px] font-semibold text-up transition-colors hover:bg-up/25"
            >
              <PlusCircle className="h-3 w-3" aria-hidden="true" />
              <span>
                {t(
                  `Nạp thêm $${suggestedTopUpTarget.toLocaleString("en-US")}`,
                  `Top up $${suggestedTopUpTarget.toLocaleString("en-US")}`
                )}
              </span>
            </button>
            {paperWallet.usdcBalance >= 10 && (
              <button
                type="button"
                data-testid="exec-scale-demo-btn"
                disabled={runAllBusy}
                onClick={() => {
                  setExecMode("batch");
                  void handleRunBatch({ scaleToAvailableDemo: true });
                }}
                className="nodrag nopan inline-flex h-6 cursor-pointer items-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface-0 px-2 text-[11px] font-medium text-zinc-200 transition-colors hover:border-border-focus hover:text-zinc-50"
              >
                <Zap className="h-3 w-3 text-accent" aria-hidden="true" />
                <span>
                  {t(
                    `Chạy theo $${Math.floor(paperWallet.usdcBalance).toLocaleString("en-US")} khả dụng`,
                    `Run with $${Math.floor(paperWallet.usdcBalance).toLocaleString("en-US")} avail.`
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
      {allStepsExecuted && (
        <div
          data-testid="exec-completed-banner"
          className="flex flex-wrap items-center justify-between gap-2 border-b border-up/30 bg-up/[0.08] px-3.5 py-2 text-[11px] text-up"
        >
          <div className="flex items-center gap-2 font-medium">
            <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              {isDemoMode
                ? t(
                    `Hoàn tất ${resolvedSteps.length}/${resolvedSteps.length} bước · Trình theo dõi chiến lược trong Danh mục đã cập nhật.`,
                    `Completed ${resolvedSteps.length}/${resolvedSteps.length} steps · Portfolio strategy tracker updated.`
                  )
                : t(
                    `Đã xử lý ${resolvedSteps.length}/${resolvedSteps.length} bước Mainnet · Mở liên kết giao thức để hoàn tất các bước ngoài ví.`,
                    `Processed ${resolvedSteps.length}/${resolvedSteps.length} Mainnet steps · Open protocol links to finalize external legs.`
                  )}
            </span>
          </div>
          {onOpenPortfolio && (
            <button
              type="button"
              data-testid="exec-open-portfolio-btn"
              onClick={onOpenPortfolio}
              className="nodrag nopan inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-[var(--radius-control)] border border-up/40 bg-up/15 px-2.5 text-[11px] font-semibold text-up hover:bg-up/25"
            >
              <span>{t("Theo dõi trong Danh mục →", "Track in Portfolio →")}</span>
            </button>
          )}
        </div>
      )}

      {/* Scrollable Connected Visual Vertical Flowchart */}
      <div className="daneon-scroll min-h-0 flex-1 overflow-y-auto px-3.5 py-3 pb-20">
        <ol role="list" data-testid="exec-flowchart-list" className="m-0 list-none p-0">
        {resolvedSteps.map(({ step, live }, stepIdx) => {
          const displayNum = stepIdx + 1;
          const isLastStep = stepIdx === resolvedSteps.length - 1;
          const isActiveNext = stepIdx === firstNonExecutedIdx;
          const state = stepStates[step.id] ?? { status: "idle" as StepRunStatus };
          const res = state.response;
          const isRunning =
            state.status === "running" || Boolean(state.executing || state.signing);
          const isAuditStep =
            step.protocol === "solana-audit" || step.actionKind === "audit";
          const isReserveStep =
            step.protocol === "reserve" || step.actionKind === "hold";
          const isBorrowStep =
            step.protocol === "kamino" || step.actionKind === "kamino-collateral";
          const isLpStep = step.actionKind === "lp-deposit";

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

          const tokenQty = live.tokenAmountUi ?? step.tokenAmountUi;
          const tokenUnit = live.tokenAmountUnit ?? step.tokenAmountUnit;
          const collateralUsd =
            live.collateralAmountUsd ?? step.collateralAmountUsd;
          const collateralSym =
            live.collateralSymbol ?? step.collateralSymbol ?? step.inputSymbol;
          const safeOutSymbol =
            (isBorrowStep || step.actionKind === "stake") &&
            step.outputSymbol.trim().toUpperCase() ===
              step.inputSymbol.trim().toUpperCase()
              ? step.protocol === "jito"
                ? "jitoSOL"
                : "USDC"
              : step.outputSymbol;
          const lpPrimarySym =
            step.inputSymbol.trim().toUpperCase() === "USDC" &&
            step.outputSymbol.trim().toUpperCase() !== "USDC"
              ? cleanLpBaseSymbol(step.outputSymbol, "SOL")
              : cleanLpBaseSymbol(step.inputSymbol, "SOL");
          const lpSecondarySym =
            step.secondaryInputSymbol ||
            (step.outputSymbol.includes("/")
              ? step.outputSymbol.split("/")[1]?.trim() || "USDC"
              : "USDC");
          const lpTargetLabel =
            step.protocol === "orca"
              ? "Orca LP"
              : step.protocol === "raydium"
                ? "Raydium LP"
                : step.protocol === "meteora"
                  ? "Meteora LP"
                  : `${lpPrimarySym}/${lpSecondarySym} LP`;
          const rangeTagCompact = formatRangeCompact(live);

          // Step 2 -> Step 3 live jitoSOL output consistency
          const upstreamJitoOutUi =
            isBorrowStep &&
            upstreamEntry?.step.protocol === "jito" &&
            typeof upstreamState?.response?.outAmountUi === "number" &&
            upstreamState.response.outAmountUi > 0
              ? upstreamState.response.outAmountUi
              : null;
          const upstreamStakeQty =
            isBorrowStep && upstreamEntry?.step.protocol === "jito"
              ? (upstreamEntry.live.tokenAmountUi ?? upstreamEntry.step.tokenAmountUi)
              : undefined;
          const upstreamStakeUnit =
            isBorrowStep && upstreamEntry?.step.protocol === "jito"
              ? (upstreamEntry.live.tokenAmountUnit ?? upstreamEntry.step.tokenAmountUnit ?? "SOL")
              : undefined;

          // Step 5 residual USDC sub-note when V3 pairing deploys < available borrowed Kamino USDC
          const availableBorrowedForLp = Math.max(
            0,
            kaminoBorrowStepUsd - nonLpBorrowedOtherUsd
          );
          const lpResidualBorrowedUsd =
            isLpStep &&
            step.fundingSource === "borrowed" &&
            availableBorrowedForLp > live.amountUsd + 5
              ? Math.round(availableBorrowedForLp - live.amountUsd)
              : 0;

          const receiptPillClass =
            state.status === "executed"
              ? "border-up/35 bg-up/12 text-up"
              : state.status === "ok"
                ? "border-up/30 bg-up/10 text-up"
                : state.status === "warn"
                  ? "border-amber-400/35 bg-amber-400/10 text-amber-300"
                  : "border-down/35 bg-down/10 text-down";
          const receiptPillLabel =
            state.status === "executed"
              ? isReserveStep
                ? t("✓ Đã giữ dự phòng", "✓ Reserved")
                : t("✓ Đã thực thi", "✓ Executed")
              : state.status === "ok"
                ? step.protocol === "jupiter"
                  ? t("✓ Đã xác thực tuyến Jupiter", "✓ Jupiter Route Verified")
                  : isAuditStep && res?.auditVerdict
                    ? t(
                        `✓ Đạt ${res.auditVerdict.passedCount}/${res.auditVerdict.totalCount} tiêu chí`,
                        `✓ Passed ${res.auditVerdict.passedCount}/${res.auditVerdict.totalCount}`
                      )
                    : isReserveStep
                      ? t("✓ Dự phòng USDC", "✓ USDC Reserve")
                      : t("✓ Đã xác thực Mainnet", "✓ Mainnet Verified")
                : state.status === "warn"
                  ? isHighImpact &&
                    res?.priceImpactPct !== null &&
                    res?.priceImpactPct !== undefined
                    ? t(
                        `⚠ Trượt giá ${res.priceImpactPct.toFixed(1)}%`,
                        `⚠ ${res.priceImpactPct.toFixed(1)}% Impact`
                      )
                    : t("⚠ Lưu ý kiểm tra", "⚠ Notice")
                  : state.status === "blocked"
                    ? t("✗ Bị chặn an toàn", "✗ Safety Blocked")
                    : t("✗ Lỗi mô phỏng", "✗ Error");

          const isExternalRealStep =
            !isDemoMode && isExternalProtocolStep(step.protocol);
          const isNativeRealSwapStep =
            !isDemoMode && step.protocol === "jupiter";

          const isWalletUsdcSpendStep =
            !isAuditStep &&
            !isReserveStep &&
            step.actionKind !== "sell" &&
            !step.fundedByPriorSell &&
            step.fundingSource !== "prior-step" &&
            step.fundingSource !== "borrowed" &&
            !(step.actionKind === "stake" && step.inputMint !== USDC_MINT) &&
            !(step.protocol === "kamino" && step.inputMint !== USDC_MINT) &&
            live.amountUsd >= 1;
          const stepInsufficientBalance =
            isDemoMode &&
            state.status !== "executed" &&
            isWalletUsdcSpendStep &&
            (demoShortfallUsd > 0.01 ||
              live.amountUsd > paperWallet.usdcBalance + 0.01);

          const amtRoundedStr = Math.round(live.amountUsd).toLocaleString("en-US");
          const stepExecButtonLabel = (() => {
            if (live.amountUsd < 1) {
              return t("Bỏ qua ($0)", "Skip ($0)");
            }
            if (isReserveStep) {
              return state.status === "executed"
                ? t("Đã giữ dự phòng", "Reserved")
                : t(`Giữ $${amtRoundedStr}`, `Hold $${amtRoundedStr}`);
            }
            if (state.status === "executed") {
              if (isAuditStep) {
                return t("Chạy lại", "Re-run");
              }
              if (isNativeRealSwapStep) {
                return t("Ký lại trên ví", "Sign Again");
              }
              if (isExternalRealStep) {
                return t("Xác minh lại", "Re-verify");
              }
              if (step.protocol === "jito") {
                return t("Stake lại", "Stake Again");
              }
              if (step.protocol === "jupiter") {
                return t("Đổi lại", "Swap Again");
              }
              if (isLpStep) {
                return t("Cập nhật LP", "Update LP");
              }
              return t("Cập nhật", "Update");
            }
            if (isAuditStep) {
              return t("Kiểm toán", "Run Audit");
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
              return tokenQty && tokenQty > 0 && tokenUnit
                ? `Stake ${tokenQty.toLocaleString("en-US", { maximumFractionDigits: 2 })} ${tokenUnit}`
                : `Stake $${amtRoundedStr}`;
            }
            if (step.protocol === "jupiter") {
              if (step.actionKind === "sell") {
                return t(`Bán $${amtRoundedStr}`, `Sell $${amtRoundedStr}`);
              }
              return t(`Đổi $${amtRoundedStr}`, `Swap $${amtRoundedStr}`);
            }
            if (isBorrowStep) {
              return t(`Vay $${amtRoundedStr}`, `Borrow $${amtRoundedStr}`);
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
              (res.slot !== null ||
                res.unitsConsumed !== null ||
                res.verifiedProgramId ||
                res.programsInvoked.length > 0 ||
                res.logs.length > 0 ||
                res.auditVerdict)
          );
          const isMenuOpen = openMenuStepId === step.id;

          // State-driven flowchart connector classes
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
          const prevConnectorClass =
            prevStepStatus === "executed"
              ? "bg-up shadow-[0_0_8px_rgba(52,211,153,0.4)]"
              : prevIsRunning
                ? "daneon-connector-active"
                : prevStepStatus === "blocked" || prevStepStatus === "error"
                  ? "bg-down/70"
                  : "border-l-2 border-dashed border-accent-solid/35 bg-transparent";
          const outConnectorClass =
            state.status === "executed"
              ? "bg-up shadow-[0_0_8px_rgba(52,211,153,0.4)]"
              : isRunning
                ? "daneon-connector-active"
                : state.status === "blocked" || state.status === "error"
                  ? "bg-down/70"
                  : "border-l-2 border-dashed border-accent-solid/35 bg-transparent";
          const outChevronClass =
            state.status === "executed"
              ? "text-up"
              : isRunning
                ? "text-accent"
                : state.status === "blocked" || state.status === "error"
                  ? "text-down"
                  : "text-accent-solid/70";
          const handoffPillClass =
            state.status === "executed"
              ? "border-up/35 bg-up/10 text-up"
              : isRunning
                ? "border-accent-solid/45 bg-accent-solid/15 text-accent"
                : "border-border bg-surface-0/90 text-zinc-300";

          const nodeBadgeClass =
            state.status === "executed"
              ? "border-up/60 bg-up/15 text-up shadow-[0_0_10px_rgba(52,211,153,0.25)]"
              : state.status === "blocked" || state.status === "error"
                ? "border-down/55 bg-down/15 text-down"
                : isRunning
                  ? "border-accent-solid bg-accent-solid/25 text-accent ring-2 ring-accent-solid/30"
                  : isActiveNext
                    ? "border-accent-solid bg-accent-solid/20 text-zinc-50 ring-2 ring-accent-solid/25"
                    : "border-border bg-surface-2 text-zinc-400";

          const cardSurfaceClass =
            state.status === "executed"
              ? "border-up/30 bg-up/[0.03]"
              : state.status === "blocked"
                ? "border-down/40 bg-down/[0.04]"
                : isActiveNext
                  ? "border-accent-solid/55 bg-surface-0/90 shadow-[inset_2px_0_0_0_var(--accent-solid)]"
                  : "border-border bg-surface-0/65 hover:border-border-focus/45";

          const ctaButtonClass =
            state.status === "executed"
              ? "border border-up/35 bg-up/10 font-medium text-up hover:bg-up/20"
              : isActiveNext
                ? "bg-up font-semibold text-[#0b090e] hover:bg-up/90"
                : "border border-zinc-600/80 bg-surface-2 font-medium text-zinc-100 hover:border-accent/60 hover:bg-surface-3";

          const nextEntry = !isLastStep ? resolvedSteps[stepIdx + 1] : null;
          const nextStepState = nextEntry ? stepStates[nextEntry.step.id] : undefined;
          const edgeHandoffLabel = nextEntry
            ? buildEdgeHandoffLabel({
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

          const subtitleText = isVi ? step.subtitleVi : step.subtitleEn;

          return (
            <li
              key={step.id}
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
                    {state.status === "executed" ? "✓" : displayNum}
                  </span>
                  {!isLastStep && (
                    <div
                      aria-hidden="true"
                      className={`min-h-[16px] w-[2px] flex-1 transition-colors ${outConnectorClass}`}
                    />
                  )}
                </div>

                {/* Elevated Flowchart Step Card */}
                <section
                  className={`min-w-0 flex-1 rounded-[var(--radius-panel)] border px-3 py-2.5 transition-all ${cardSurfaceClass}`}
                >
                  {/* Row 1: Action Title, Badges & Subtitle | Right Scan Metric */}
                  <div className="flex flex-wrap items-start justify-between gap-2.5">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <h3 className="text-[13px] font-semibold text-zinc-100">
                          {isVi ? step.titleVi : step.titleEn}
                        </h3>
                        <span className="rounded-[3px] border border-border bg-surface-2 px-1.5 py-0.5 font-mono text-[10px] text-accent">
                          {PROTOCOL_SHORT_BADGE_LABELS[step.protocol]}
                        </span>
                      </div>
                      {subtitleText && (
                        <p className="mt-0.5 text-[11px] leading-snug text-zinc-400">
                          {subtitleText}
                        </p>
                      )}
                    </div>

                    {/* Right Scan Metric: Audit / Dual-Leg Borrow / 2-Asset LP / Token-Native / Swap */}
                    <div className="min-w-0 max-w-full text-right font-mono tabular-nums">
                      <div className="flex flex-wrap items-baseline justify-end gap-x-1.5 gap-y-0.5 text-xs font-semibold text-zinc-100">
                        {isAuditStep ? (
                          <span className="text-zinc-200">
                            {t("Kiểm tra Mint & Pool", "Mint & Pool Audit")} ·{" "}
                            <span className="text-accent">{step.outputSymbol}</span>
                          </span>
                        ) : isReserveStep ? (
                          <span>
                            ${amtRoundedStr}{" "}
                            <span className="text-zinc-400">
                              {step.outputSymbol || "USDC"}
                            </span>
                          </span>
                        ) : isBorrowStep &&
                          collateralUsd !== undefined &&
                          collateralUsd > 0 ? (
                          <>
                            <span className="text-zinc-300">
                              {t("Thế chấp", "Collateral")}{" "}
                              {upstreamJitoOutUi !== null
                                ? `~${upstreamJitoOutUi.toLocaleString("en-US", { maximumFractionDigits: 3 })} ${collateralSym} (~$${Math.round(collateralUsd).toLocaleString("en-US")})`
                                : upstreamStakeQty && upstreamStakeQty > 0
                                  ? `~$${Math.round(collateralUsd).toLocaleString("en-US")} ${collateralSym} (${isVi ? `từ ${upstreamStakeQty.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${upstreamStakeUnit}` : `from ${upstreamStakeQty.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${upstreamStakeUnit}`})`
                                  : `~$${Math.round(collateralUsd).toLocaleString("en-US")} ${collateralSym}`}
                            </span>
                            <span className="whitespace-nowrap text-up">
                              <span className="mr-1 text-zinc-500">→</span>
                              {t("Vay", "Borrow")} ${amtRoundedStr} {safeOutSymbol}
                            </span>
                          </>
                        ) : isLpStep ? (
                          <>
                            <span>${amtRoundedStr}</span>
                            <span className="text-zinc-400">
                              {lpPrimarySym} + {lpSecondarySym} → {lpTargetLabel}
                              {rangeTagCompact ? ` (${rangeTagCompact})` : ""}
                            </span>
                          </>
                        ) : tokenQty !== undefined && tokenQty > 0 && tokenUnit ? (
                          <>
                            <span>
                              {tokenQty.toLocaleString("en-US", {
                                maximumFractionDigits: 4,
                              })}{" "}
                              {tokenUnit}
                            </span>
                            <span className="text-zinc-400">
                              (~${amtRoundedStr}) · {step.inputSymbol} → {safeOutSymbol}
                            </span>
                          </>
                        ) : (
                          <>
                            <span>${amtRoundedStr}</span>
                            <span className="text-zinc-400">
                              {step.inputSymbol} → {safeOutSymbol}
                            </span>
                          </>
                        )}
                      </div>

                      {/* Sub-line: Live Simulated Telemetry ONLY (zero repeated "Đồng bộ thanh trượt" noise!) */}
                      <div className="mt-0.5 text-[10.5px] text-zinc-400">
                        {isAuditStep ? (
                          res?.auditVerdict ? (
                            <span
                              className={
                                res.auditVerdict.level === "danger"
                                  ? "text-down"
                                  : res.auditVerdict.level === "caution"
                                    ? "text-amber-300"
                                    : "text-up"
                              }
                            >
                              {t(
                                `Đạt ${res.auditVerdict.passedCount}/${res.auditVerdict.totalCount} tiêu chí on-chain`,
                                `Passed ${res.auditVerdict.passedCount}/${res.auditVerdict.totalCount} on-chain checks`
                              )}
                            </span>
                          ) : (
                            <span className="font-sans text-zinc-400">
                              {t("6 tiêu chí on-chain", "6 on-chain checks")}
                            </span>
                          )
                        ) : isLpStep && res?.lpDepositSplit ? (
                          <span className="text-zinc-200">
                            {res.lpDepositSplit.baseTokenAmount.toLocaleString("en-US", {
                              maximumFractionDigits: 4,
                            })}{" "}
                            {cleanLpBaseSymbol(res.lpDepositSplit.baseSymbol, lpPrimarySym)} +{" "}
                            {formatUsdCompact(res.lpDepositSplit.quoteUsdAmount)} USDC
                          </span>
                        ) : res?.outAmountUi !== null &&
                          res?.outAmountUi !== undefined &&
                          !isReserveStep &&
                          !isLpStep ? (
                          <>
                            <span className="text-zinc-200">
                              ~{res.outAmountUi.toLocaleString("en-US", { maximumFractionDigits: 4 })}{" "}
                              {cleanLpBaseSymbol(res.outSymbol ?? step.outputSymbol, safeOutSymbol)}
                            </span>
                            {res.priceImpactPct !== null && (
                              <span
                                className={`ml-1.5 ${
                                  res.priceImpactPct >= 10
                                    ? "text-down"
                                    : res.priceImpactPct >= 2
                                      ? "text-amber-300"
                                      : "text-up"
                                }`}
                              >
                                · {t("Trượt", "Impact")} {res.priceImpactPct.toFixed(2)}%
                              </span>
                            )}
                          </>
                        ) : isReserveStep ? (
                          <span className="font-sans text-zinc-400">
                            {t("Giữ tiền mặt · 0% trượt giá", "Cash reserve · 0% slippage")}
                          </span>
                        ) : null}
                      </div>
                    </div>
                  </div>

                  {/* Row 2: 1 Primary CTA Button + Compact "⋯" Overflow Menu + Status Pill */}
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        data-testid={`exec-run-step-${displayNum}`}
                        disabled={isRunning || runAllBusy || stepInsufficientBalance}
                        title={
                          stepInsufficientBalance
                            ? t(
                                "Số dư USDC không đủ — hãy bấm Nạp thêm ở thanh cảnh báo phía trên",
                                "Insufficient USDC balance — top up using the banner above"
                              )
                            : undefined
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
                        className={`nodrag nopan inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-[var(--radius-control)] px-2.5 text-xs transition-colors disabled:cursor-not-allowed disabled:border disabled:border-border/50 disabled:bg-surface-1/60 disabled:text-zinc-500 disabled:opacity-55 disabled:hover:bg-surface-1/60 ${ctaButtonClass}`}
                      >
                        {isRunning ? (
                          <>
                            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                            <span>{t("Đang chạy...", "Running...")}</span>
                          </>
                        ) : (
                          <>
                            {isNativeRealSwapStep ? (
                              <Wallet className="h-3.5 w-3.5" aria-hidden="true" />
                            ) : isExternalRealStep ? (
                              <ExternalLink className="h-3 w-3" aria-hidden="true" />
                            ) : (
                              <Play className="h-3 w-3 fill-current" aria-hidden="true" />
                            )}
                            <span>{stepExecButtonLabel}</span>
                          </>
                        )}
                      </button>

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
                                disabled={isRunning || runAllBusy}
                                onClick={() => {
                                  setOpenMenuStepId(null);
                                  void simulateSingleStep(step, live);
                                }}
                                className="flex w-full cursor-pointer items-center gap-2 px-2.5 py-1.5 text-left text-[11.5px] text-zinc-200 transition-colors hover:bg-surface-2 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
                              >
                                <FlaskConical className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                                <span>{t("Kiểm tra tuyến (Dry-Run)", "Dry-Run Route")}</span>
                              </button>
                            )}
                            {step.protocol === "jupiter" &&
                              onApplyAmountToSwap &&
                              live.amountUsd >= 1 && (
                                <button
                                  type="button"
                                  role="menuitem"
                                  data-testid={`exec-push-swap-${displayNum}`}
                                  onClick={() => {
                                    setOpenMenuStepId(null);
                                    onApplyAmountToSwap(
                                      live.amountUsd,
                                      step.poolAddress || resolvedPool.address,
                                      step.actionKind === "sell"
                                        ? step.inputSymbol
                                        : step.outputSymbol
                                    );
                                  }}
                                  className="flex w-full cursor-pointer items-center gap-2 px-2.5 py-1.5 text-left text-[11.5px] text-zinc-200 transition-colors hover:bg-surface-2 hover:text-white"
                                >
                                  <ArrowRightLeft className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                                  <span>{t("Đẩy sang Swap", "Send to Swap")}</span>
                                </button>
                              )}
                            <a
                              role="menuitem"
                              href={res?.deepLinkUrl || step.deepLinkUrl}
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
                          </div>
                        )}
                      </div>

                      {state.status !== "idle" && state.status !== "running" && (
                        <span
                          data-testid={`exec-step-status-${displayNum}`}
                          className={`inline-flex items-center rounded-[3px] border px-1.5 py-0.5 font-mono text-[10.5px] font-semibold ${receiptPillClass}`}
                        >
                          {receiptPillLabel}
                        </span>
                      )}
                    </div>

                    {/* Collapsed-by-default Technical Disclosure Trigger */}
                    {hasTechnicalDetails && res && (
                      <details
                        data-testid={`exec-step-details-${displayNum}`}
                        className="daneon-disclosure nodrag nopan w-full pt-1 text-[11px]"
                      >
                        <summary className="inline-flex cursor-pointer select-none items-center gap-1.5 text-[11px] font-medium text-zinc-400 hover:text-zinc-100">
                          <span>{t("Chi tiết Mainnet", "Mainnet Details")}</span>
                          {res.slot !== null && (
                            <span className="font-mono text-[10px] text-zinc-500">
                              · Slot #{res.slot.toLocaleString("en-US")}
                              {!isAuditStep && res.unitsConsumed !== null
                                ? ` · ${res.unitsConsumed.toLocaleString("en-US")} CU`
                                : ""}
                            </span>
                          )}
                        </summary>

                        <div
                          data-testid={`exec-step-receipt-${displayNum}`}
                          className="mt-2 space-y-2 border-l-2 border-border pl-3"
                        >
                          {/* 4-Col Telemetry Grid (Audit-aware: never prints Compute Units: RPC or fake swap output!) */}
                          <div className="grid grid-cols-2 divide-y divide-border border border-border bg-surface-1/80 font-mono text-[11px] tabular-nums sm:grid-cols-4 sm:divide-x sm:divide-y-0">
                            <div className="px-2.5 py-1.5">
                              <div className="font-sans text-[10px] text-zinc-500">Slot</div>
                              <div className="mt-0.5 whitespace-nowrap font-semibold text-zinc-100">
                                {res.slot !== null ? `#${res.slot.toLocaleString("en-US")}` : "—"}
                              </div>
                            </div>
                            <div className="px-2.5 py-1.5">
                              <div className="font-sans text-[10px] text-zinc-500">
                                {isAuditStep
                                  ? t("Tiêu chí an toàn", "Safety Checks")
                                  : "Compute Units"}
                              </div>
                              <div className="mt-0.5 whitespace-nowrap font-semibold text-zinc-100">
                                {isAuditStep
                                  ? res.auditVerdict
                                    ? `${res.auditVerdict.passedCount}/${res.auditVerdict.totalCount}`
                                    : "—"
                                  : res.unitsConsumed !== null
                                    ? `${res.unitsConsumed.toLocaleString("en-US")} CU`
                                    : "—"}
                              </div>
                            </div>
                            <div className="px-2.5 py-1.5">
                              <div className="font-sans text-[10px] text-zinc-500">
                                {isAuditStep
                                  ? t("Phán quyết", "Verdict")
                                  : res.outAmountUi !== null
                                    ? t("Ước tính nhận", "Est. Output")
                                    : t("Trượt giá", "Impact")}
                              </div>
                              <div className="mt-0.5 truncate font-semibold text-zinc-100">
                                {isAuditStep
                                  ? res.auditVerdict
                                    ? res.auditVerdict.level === "safe"
                                      ? t("AN TOÀN", "SAFE")
                                      : res.auditVerdict.level === "caution"
                                        ? t("CẨN TRỌNG", "CAUTION")
                                        : t("NGUY HIỂM", "HIGH RISK")
                                    : "—"
                                  : res.outAmountUi !== null
                                    ? `${res.outAmountUi.toLocaleString("en-US", {
                                        maximumFractionDigits: 4,
                                      })} ${cleanLpBaseSymbol(res.outSymbol ?? step.outputSymbol, safeOutSymbol)}`
                                    : res.priceImpactPct !== null
                                      ? `${res.priceImpactPct.toFixed(2)}%`
                                      : "—"}
                              </div>
                            </div>
                            <div className="px-2.5 py-1.5">
                              <div className="font-sans text-[10px] text-zinc-500">
                                {isAuditStep
                                  ? "Program"
                                  : t("Trượt giá / Program", "Impact / Program")}
                              </div>
                              <div className="mt-0.5 truncate font-semibold text-zinc-100">
                                {!isAuditStep && res.priceImpactPct !== null ? (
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

                          {/* 6-Criteria Audit Checklist inside Mainnet Details */}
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

                          {/* Verified Program / CPI Badges + Solscan Link */}
                          <div className="flex flex-wrap items-center justify-between gap-2 text-[10.5px] text-zinc-400">
                            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                              {res.verifiedProgramId && (
                                <span
                                  title={res.verifiedProgramId}
                                  className="rounded-[3px] border border-up/30 bg-up/10 px-1.5 py-0.5 font-mono text-up"
                                >
                                  RPC:{" "}
                                  {res.verifiedProgramName ||
                                    PROTOCOL_DISPLAY_LABELS[res.protocol]}{" "}
                                  ({shortenProgramId(res.verifiedProgramId)})
                                </span>
                              )}
                              {res.programsInvoked.slice(0, 3).map((prog) => (
                                <span
                                  key={prog}
                                  className="rounded-[3px] border border-accent-solid/25 bg-accent-solid/10 px-1.5 py-0.5 font-mono text-accent"
                                >
                                  CPI: {prog}
                                </span>
                              ))}
                              <span className="font-mono text-zinc-500">
                                {res.latencyMs.toLocaleString("en-US")} ms
                              </span>
                            </div>
                            <a
                              href={res.solscanUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="nodrag nopan inline-flex shrink-0 items-center gap-1 font-mono text-accent hover:underline"
                            >
                              <span>Solscan</span>
                              <ExternalLink className="h-3 w-3" aria-hidden="true" />
                            </a>
                          </div>

                          {/* BPF Execution Logs */}
                          {res.logs.length > 0 && (
                            <pre className="daneon-scroll max-h-40 overflow-y-auto border border-border bg-surface-0 p-2 font-mono text-[10.5px] leading-relaxed whitespace-pre-wrap break-words text-zinc-300">
                              {res.logs.join("\n")}
                            </pre>
                          )}
                        </div>
                      </details>
                    )}
                  </div>

                  {/* Concise LP V3 Deposit Split Line (reconciled symbol + range) */}
                  {res?.lpDepositSplit && (
                    <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] text-zinc-300">
                      <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-up" aria-hidden="true" />
                      <span className="font-mono tabular-nums">
                        {res.lpDepositSplit.baseTokenAmount.toLocaleString("en-US", {
                          maximumFractionDigits: 4,
                        })}{" "}
                        {cleanLpBaseSymbol(res.lpDepositSplit.baseSymbol, lpPrimarySym)} +{" "}
                        {formatUsdCompact(res.lpDepositSplit.quoteUsdAmount)} USDC
                      </span>
                      <span className="font-mono text-[10.5px] text-zinc-400">
                        [{formatTokenPrice(res.lpDepositSplit.lowerPriceUsd)} –{" "}
                        {formatTokenPrice(res.lpDepositSplit.upperPriceUsd)}]
                      </span>
                    </div>
                  )}

                  {/* Residual Borrowed Capital Note (when V3 pairing leaves unpaired dust in wallet) */}
                  {lpResidualBorrowedUsd > 0 && (
                    <div
                      data-testid={`exec-step-residual-${displayNum}`}
                      className="mt-1.5 text-[10.5px] leading-snug text-zinc-400"
                    >
                      {t(
                        `Tỷ lệ V3${rangeTagCompact ? ` ${rangeTagCompact}` : ""} dùng $${amtRoundedStr} vào LP; phần dư ~$${lpResidualBorrowedUsd.toLocaleString("en-US")} từ vốn vay giữ nguyên trong ví (không thất thoát).`,
                        `V3${rangeTagCompact ? ` ${rangeTagCompact}` : ""} ratio deploys $${amtRoundedStr} to LP; ~$${lpResidualBorrowedUsd.toLocaleString("en-US")} borrowed residual stays in wallet (zero leakage).`
                      )}
                    </div>
                  )}

                  {/* Concise Execution Confirmation / Actionable Error Banner */}
                  {(state.executedSummaryVi ||
                    state.txSignature ||
                    state.signError ||
                    state.error ||
                    effectiveWarning) && (
                    <div
                      role={
                        state.signError || state.error || effectiveWarning
                          ? "alert"
                          : "status"
                      }
                      className={`mt-1.5 flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border px-2.5 py-1 text-[11px] ${
                        state.signError || state.status === "blocked"
                          ? "border-down/30 bg-down/10 text-red-200"
                          : state.error || effectiveWarning
                            ? "border-amber-400/30 bg-amber-400/10 text-amber-200"
                            : "border-up/30 bg-up/10 text-up"
                      }`}
                    >
                      <span className="min-w-0 flex-1">
                        {state.signError ??
                          state.error ??
                          effectiveWarning ??
                          (isVi ? state.executedSummaryVi : state.executedSummaryEn)}
                      </span>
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
                      {isExternalRealStep &&
                        state.status === "executed" &&
                        !state.signError &&
                        !state.error && (
                          <a
                            href={res?.deepLinkUrl || step.deepLinkUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            data-testid={`exec-step-open-proto-${displayNum}`}
                            className="inline-flex shrink-0 items-center gap-1 rounded-[3px] border border-up/35 bg-up/15 px-2 py-0.5 font-medium text-up transition-colors hover:bg-up/25"
                          >
                            <span>
                              {t(
                                `Mở ${PROTOCOL_SHORT_BADGE_LABELS[step.protocol]}`,
                                `Open ${PROTOCOL_SHORT_BADGE_LABELS[step.protocol]}`
                              )}
                            </span>
                            <ExternalLink className="h-3 w-3" aria-hidden="true" />
                          </a>
                        )}
                    </div>
                  )}
                </section>
              </div>

              {/* Connected Flowchart Edge: Continuous Vertical Spine + Directional Chevron + Token Handoff Pill */}
              {!isLastStep && (
                <div
                  data-testid={`exec-flow-edge-${displayNum}`}
                  className="flex items-center gap-2.5"
                >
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
  const linkedGenUiNode = useMemo(
    () =>
      sourceGenUiId
        ? allNodes.find((n) => n.id === sourceGenUiId) ?? null
        : null,
    [allNodes, sourceGenUiId]
  );

  // Prefix popped-out tab title cleanly ("Quy trình · ..." / "Flow · ...") so it never
  // duplicates the parent GenUI strategy tab title identically in the Dockview tab strip.
  useEffect(() => {
    const curTitle = node.title.trim();
    if (!curTitle) return;
    const stripped = curTitle.replace(/^(?:Quy trình|Flow)\s*·\s*/i, "").trim();
    const desiredPrefix = isVi ? "Quy trình · " : "Flow · ";
    const nextTitle = `${desiredPrefix}${stripped}`;
    if (curTitle !== nextTitle) {
      updateNode(node.id, { title: nextTitle });
    }
  }, [isVi, node.id, node.title, updateNode]);

  // Lock standalone popped-out flow to linked GenUI's evaluatedSpotPriceUsd ($0.00 drift vs Stage 1!)
  const resolvedPool = useMemo(() => {
    const addr = node.executionFlowConfig?.poolAddress || node.poolAddress;
    const basePool =
      (addr ? allPools.find((p) => p.address === addr) : null) ?? pool;
    const lockedSpot = linkedGenUiNode?.genUiApp?.evaluatedSpotPriceUsd;
    if (
      typeof lockedSpot === "number" &&
      Number.isFinite(lockedSpot) &&
      lockedSpot > 0
    ) {
      return { ...basePool, priceUsd: lockedSpot };
    }
    return basePool;
  }, [
    allPools,
    linkedGenUiNode?.genUiApp?.evaluatedSpotPriceUsd,
    node.executionFlowConfig?.poolAddress,
    node.poolAddress,
    pool,
  ]);

  const config = useMemo(
    () =>
      node.executionFlowConfig ??
      buildExecutionFlowFromGenUi({
        genUiNode: linkedGenUiNode,
        pool: resolvedPool,
        allPools,
        isVi,
      }),
    [node.executionFlowConfig, linkedGenUiNode, resolvedPool, allPools, isVi]
  );

  return (
    <ExecutionPipelineRunner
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
