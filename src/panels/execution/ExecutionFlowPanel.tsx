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
  Lock,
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
  InspectableGenUiBlock,
  type GenUiInspectProps,
} from "@/components/genui/GenUiElementCommentPopover";
import {
  buildExecutionFlowFromGenUi,
  classifyStepEdge,
  computeLpPairingBreakdown,
  computePipelineDemoFundingCheck,
  formatStepAmountDisplay,
  isKaminoBorrowAction,
  isStableSymbol,
  JITOSOL_SOLANA_MINT,
  resolveLiveStepMetrics,
  type ExecutionFlowConfig,
  type ExecutionStepSpec,
  type StepEdgeKind,
} from "@/lib/execution-flow";
import { formatTokenPrice, formatUsdCompact } from "@/lib/format";
import type { PinnedGenUiTarget } from "@/lib/genui/element-patch";
import { localizeGenUiTitle } from "@/lib/genui/localize-spec";
import { useLanguage } from "@/lib/i18n";
import {
  executePaperAssetSwap,
  executePaperBuy,
  executePaperSell,
} from "@/lib/paper-wallet";
import type {
  ExecutionProtocol,
  ProtocolSimulateResponse,
} from "@/lib/protocol-simulate";
import { KNOWN_MINT_DECIMALS, SOL_MINT, USDC_MINT } from "@/lib/solana-onchain";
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
  onApplyAmountToSwap?: (
    amountUsd: number,
    poolAddress?: string,
    symbol?: string
  ) => void;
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
  simulating?: boolean;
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

function roundToCents(amountUsd: number): number {
  if (!Number.isFinite(amountUsd)) return 0;
  return Math.round(Math.max(0, amountUsd) * 100) / 100;
}

function computeUsdcShortfall(requiredUsd: number, availableUsd: number): number {
  const reqCents = Math.round(Math.max(0, requiredUsd) * 100);
  const availCents = Math.round(Math.max(0, availableUsd) * 100);
  return Math.max(0, reqCents - availCents) / 100;
}

function formatExactUsdc(amountUsd: number): string {
  const clean = roundToCents(amountUsd);
  const hasCents = Math.abs(clean - Math.round(clean)) >= 0.005;
  return clean.toLocaleString("en-US", {
    minimumFractionDigits: hasCents ? 2 : 0,
    maximumFractionDigits: hasCents ? 2 : 0,
  });
}

function formatAdaptiveQty(qty: number): string {
  const abs = Math.abs(qty);
  const maxFrac = abs >= 1 ? 2 : abs >= 0.01 ? 4 : 6;
  return qty.toLocaleString("en-US", { maximumFractionDigits: maxFrac });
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
  return findLatestStrategyRunForNode(runs, {
    nodeId: config.sourceGenUiNodeId,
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

function isStepBorrowFundedSwap(
  step: ExecutionStepSpec,
  stepById: ReadonlyMap<string, ExecutionStepSpec>
): boolean {
  if (step.protocol !== "jupiter") return false;
  if (step.fundingSource === "borrowed") return true;
  if (step.fundingSource === "lp-prep" && step.dependsOnStepId) {
    const dep = stepById.get(step.dependsOnStepId);
    return dep ? isKaminoBorrowAction(dep) : false;
  }
  return false;
}

function computeRemainingBorrowedUsdcCredit(
  run: StrategyRunRecord | null,
  steps: ReadonlyArray<ExecutionStepSpec>,
  excludeStepId?: string
): number {
  if (!run) return 0;
  const stepById = new Map(steps.map((s) => [s.id, s]));
  let borrowedTotal = 0;
  let spentBorrowed = 0;
  for (const rec of run.steps) {
    if (rec.state !== "executed") continue;
    const specStep = stepById.get(rec.stepId);
    if (!specStep) continue;
    if (rec.protocol === "kamino" && isKaminoBorrowAction(specStep)) {
      borrowedTotal += Math.max(0, rec.amountUsd);
    } else if (
      rec.stepId !== excludeStepId &&
      isStepBorrowFundedSwap(specStep, stepById)
    ) {
      spentBorrowed += Math.max(0, rec.amountUsd);
    }
  }
  return Math.max(0, Math.round((borrowedTotal - spentBorrowed) * 100) / 100);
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
  edgeKind: StepEdgeKind;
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
    lpBaseUsedUsd?: number;
    lpQuoteUsedUsd?: number;
    residualBaseUsd?: number;
    residualQuoteUsd?: number;
  };
  nextState?: StepRunState;
  availableBorrowedForLpUsd?: number;
  nextDisplayNum: number;
  isVi: boolean;
}): string {
  const {
    edgeKind,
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

  // Parallel independent branch: NEVER fabricate a fake token handoff arrow!
  if (edgeKind === "parallel-branch") {
    if (nextStep.fundingSource === "borrowed") {
      return isVi
        ? "Nhánh độc lập · Từ vốn vay USDC"
        : "Parallel · From borrowed USDC";
    }
    if (nextStep.protocol === "reserve" || nextStep.actionKind === "hold") {
      return isVi
        ? "Nhánh độc lập · Giữ lại trong ví USDC"
        : "Parallel · Kept in wallet USDC";
    }
    return isVi
      ? "Nhánh độc lập · Từ ví USDC"
      : "Parallel · From wallet USDC";
  }

  // Conditional exit / take-profit leg following an acquisition leg on the same asset
  if (edgeKind === "conditional-exit") {
    const assetSym = cleanLpBaseSymbol(
      nextStep.inputSymbol || currStep.outputSymbol,
      currStep.outputSymbol
    );
    if (nextStep.actionKind === "sell") {
      return isVi
        ? `Chờ chốt lời · Dùng số dư ${assetSym}`
        : `Exit leg · Uses ${assetSym} balance`;
    }
    return isVi
      ? `Nhánh thoát · Dùng vị thế ${assetSym}`
      : `Exit leg · Uses ${assetSym} position`;
  }

  const currDisplay = formatStepAmountDisplay(currStep, currLive);
  const nextDisplay = formatStepAmountDisplay(nextStep, nextLive);
  const currUsdStr = `$${currDisplay.usdRoundedStr}`;
  const currQty = currDisplay.tokenQty;
  const currUnit = currDisplay.tokenUnit;
  const simOut = currState.response?.outAmountUi;
  const simOutSym = cleanLpBaseSymbol(
    currState.response?.outSymbol ?? currStep.outputSymbol,
    currStep.outputSymbol
  );

  // Edge 1: Solana RPC Safety Gate -> Next Step
  if (edgeKind === "safety-gate" || currStep.protocol === "solana-audit") {
    const passed =
      currState.status === "executed" || currState.status === "ok";
    if (nextDisplay.isTokenNative && nextDisplay.tokenQty && nextDisplay.tokenUnit) {
      const qtyStr = nextDisplay.ctaAmountText;
      const usdPart = nextDisplay.metricUsdApproxText
        ? ` ${nextDisplay.metricUsdApproxText}`
        : "";
      return passed
        ? isVi
          ? `✓ Cổng an toàn · Mở khóa ${qtyStr}`
          : `✓ Safety Gate Passed · Unlock ${qtyStr}`
        : isVi
          ? `Cổng an toàn → ${qtyStr}${usdPart}`
          : `Safety Gate → ${qtyStr}${usdPart}`;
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
  if (currStep.protocol === "jito" && isKaminoBorrowAction(nextStep)) {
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

  // Edge 2b: Jito Stake -> CLMM LP (sequential LST + USDC LP chain)
  if (
    currStep.protocol === "jito" &&
    currStep.actionKind !== "unstake" &&
    nextStep.actionKind === "lp-deposit"
  ) {
    const rangeTag = formatRangeCompact(nextLive);
    const rangePart = rangeTag ? ` ${rangeTag}` : "";
    const quoteSym =
      nextStep.secondaryInputSymbol ||
      (nextStep.outputSymbol.includes("/")
        ? nextStep.outputSymbol.split("/")[1]?.trim() || "USDC"
        : "USDC");
    const lstSym = simOutSym || currStep.outputSymbol || "jitoSOL";
    if (typeof simOut === "number" && simOut > 0) {
      const outStr = simOut.toLocaleString("en-US", { maximumFractionDigits: 3 });
      return isVi
        ? `~${outStr} ${lstSym} + ${quoteSym} → LP ${lstSym}/${quoteSym}${rangePart}`
        : `~${outStr} ${lstSym} + ${quoteSym} → ${lstSym}/${quoteSym} LP${rangePart}`;
    }
    return isVi
      ? `~${currUsdStr} ${lstSym} + ${quoteSym} → LP ${lstSym}/${quoteSym}${rangePart}`
      : `~${currUsdStr} ${lstSym} + ${quoteSym} → ${lstSym}/${quoteSym} LP${rangePart}`;
  }

  // Edge 3: Kamino Borrow -> Jupiter Swap
  if (isKaminoBorrowAction(currStep) && nextStep.protocol === "jupiter") {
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
    const lpBaseSym = cleanLpBaseSymbol(currStep.outputSymbol, "SOL");
    const lpQuoteSym =
      nextStep.secondaryInputSymbol ||
      (nextStep.outputSymbol.includes("/")
        ? nextStep.outputSymbol.split("/")[1]?.trim() || "USDC"
        : "USDC");
    const pairing = computeLpPairingBreakdown({
      lpPrincipalUsd: nextLive.amountUsd,
      swappedBaseUsd: currLive.amountUsd,
      totalBudgetUsd:
        nextStep.fundingSource === "borrowed"
          ? availableBorrowedForLpUsd
          : undefined,
      baseSymbol: lpBaseSym,
      quoteSymbol: lpQuoteSym,
      rangePct: nextLive.rangePct,
      lowerRangePct: nextLive.lowerRangePct,
      upperRangePct: nextLive.upperRangePct,
      explicitBaseUsedUsd: nextLive.lpBaseUsedUsd,
      explicitQuoteUsedUsd: nextLive.lpQuoteUsedUsd,
      explicitResidualBaseUsd: nextLive.residualBaseUsd,
      explicitResidualQuoteUsd: nextLive.residualQuoteUsd,
    });
    const residualSuffix =
      pairing.idleUsd > 0 && pairing.idleSymbol
        ? isVi
          ? ` · dư ~$${pairing.idleUsd.toLocaleString("en-US")} ${pairing.idleSymbol}`
          : ` · ~$${pairing.idleUsd.toLocaleString("en-US")} ${pairing.idleSymbol} idle`
        : "";
    const lpSplit = nextState?.response?.lpDepositSplit;
    if (lpSplit) {
      const baseStr = lpSplit.baseTokenAmount.toLocaleString("en-US", {
        maximumFractionDigits: 3,
      });
      const baseSym = cleanLpBaseSymbol(lpSplit.baseSymbol, lpBaseSym);
      const quoteUsdRounded = Math.round(lpSplit.quoteUsdAmount).toLocaleString("en-US");
      return `~${baseStr} ${baseSym} + ~$${quoteUsdRounded} ${lpQuoteSym} → LP${rangePart}${residualSuffix}`;
    }
    const usedBaseUsdRounded = Math.round(pairing.usedBaseUsd).toLocaleString("en-US");
    const usedQuoteUsdRounded = Math.round(pairing.usedQuoteUsd).toLocaleString("en-US");
    if (typeof simOut === "number" && simOut > 0) {
      const usedBaseFraction =
        currLive.amountUsd > 0
          ? Math.min(1, pairing.usedBaseUsd / currLive.amountUsd)
          : 1;
      const lpBaseQty = simOut * usedBaseFraction;
      const outStr = lpBaseQty.toLocaleString("en-US", { maximumFractionDigits: 3 });
      return `~${outStr} ${simOutSym} + ~$${usedQuoteUsdRounded} ${lpQuoteSym} → LP${rangePart}${residualSuffix}`;
    }
    return `$${usedBaseUsdRounded} ${lpBaseSym} + $${usedQuoteUsdRounded} ${lpQuoteSym} → LP${rangePart}${residualSuffix}`;
  }

  // Generic data handoff
  if (typeof simOut === "number" && simOut > 0) {
    const outStr = simOut.toLocaleString("en-US", { maximumFractionDigits: 3 });
    return isVi
      ? `~${outStr} ${simOutSym} → Bước ${nextDisplayNum}`
      : `~${outStr} ${simOutSym} → Step ${nextDisplayNum}`;
  }
  const handoffAmtText = currDisplay.isTokenNative
    ? currDisplay.ctaAmountText
    : `${currUsdStr} ${currStep.outputSymbol}`;
  return isVi
    ? `${handoffAmtText} → Bước ${nextDisplayNum}`
    : `${handoffAmtText} → Step ${nextDisplayNum}`;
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
  const tradingMode = useWorkbenchStore((s) => s.tradingMode);
  const paperWallet = useWorkbenchStore((s) => s.paperWallet);
  const allStorePools = useWorkbenchStore((s) => s.pools);
  const setPaperWallet = useWorkbenchStore((s) => s.setPaperWallet);
  const topUpPaperWalletUsdc = useWorkbenchStore((s) => s.topUpPaperWalletUsdc);
  const recordLiveTrade = useWorkbenchStore((s) => s.recordLiveTrade);
  const upsertStrategyRun = useWorkbenchStore((s) => s.upsertStrategyRun);
  const removeStrategyRun = useWorkbenchStore((s) => s.removeStrategyRun);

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
  const stepStatesRef = useRef<Record<string, StepRunState>>(stepStates);
  const batchInFlightRef = useRef<boolean>(false);
  const prevSourceNodeIdRef = useRef<string | undefined>(config.sourceGenUiNodeId);
  const initialBorrowedUsdc = useMemo(
    () => computeRemainingBorrowedUsdcCredit(initialMatchedRun, config.steps),
    [initialMatchedRun, config.steps]
  );
  const borrowedUsdcCreditRef = useRef<number>(initialBorrowedUsdc);

  useEffect(() => {
    stepStatesRef.current = stepStates;
  }, [stepStates]);

  // Only re-hydrate when switching to a DIFFERENT sourceGenUiNodeId (NEVER clobber activeRunRef on config.steps re-renders!)
  useEffect(() => {
    if (prevSourceNodeIdRef.current === config.sourceGenUiNodeId) return;
    prevSourceNodeIdRef.current = config.sourceGenUiNodeId;
    const freshMatch = findMatchingStrategyRun(
      useWorkbenchStore.getState().strategyRuns,
      config
    );
    activeRunRef.current = freshMatch;
    setActiveRunId(freshMatch?.id ?? null);
    const hydrated = buildHydratedStepStatesFromRun(freshMatch, config.steps);
    stepStatesRef.current = hydrated;
    setStepStates(hydrated);
    setBatchHaltedReason(null);
    borrowedUsdcCreditRef.current = computeRemainingBorrowedUsdcCredit(
      freshMatch,
      config.steps
    );
  }, [config]);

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
        borrowedUsdcCreditRef.current = 0;
        stepStatesRef.current = {};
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
      const syncedBorrowedCredit = computeRemainingBorrowedUsdcCredit(
        storeMatch,
        config.steps
      );
      if (!trackedId || syncedBorrowedCredit > borrowedUsdcCreditRef.current) {
        borrowedUsdcCreditRef.current = syncedBorrowedCredit;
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

  const cleanAvailableDemoUsdc = roundToCents(paperWallet.usdcBalance);
  const demoShortfallUsd = isDemoMode ? demoFundingCheck.shortfallUsd : 0;
  const hasDemoShortfall = isDemoMode && demoFundingCheck.hasShortfall;
  const suggestedTopUpTarget = useMemo(
    () => suggestDemoTopUpTarget(demoFundingCheck.totalRequiredUsd),
    [demoFundingCheck.totalRequiredUsd]
  );
  const scalableAvailableDemoUsd =
    demoFundingCheck.tokenShortfalls.length > 0
      ? demoFundingCheck.availableUsd
      : paperWallet.usdcBalance;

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
      scaleFactor = 1,
      runIdOverride?: string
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
          config: { ...config, steps: resolvedSteps.map((r) => r.step) },
          resolvedAmounts: resolvedMap,
          executionMode: modeForRun,
          tradingMode: isDemoMode ? "demo" : "real",
          entryPriceUsd: resolvedPool.priceUsd || 0,
          nowIso,
        });
      }

      const syncSteps = resolvedSteps.map((entry, idx) => ({
        stepId: entry.step.id,
        stepNumber: idx + 1,
        protocol: entry.step.protocol,
        titleVi: entry.step.titleVi,
        titleEn: entry.step.titleEn,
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

      activeRunRef.current = updatedRun;
      setActiveRunId(updatedRun.id);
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
      options?: {
        overrideAmountUsd?: number;
        overrideTokenAmountUi?: number;
        preserveExecutedStatus?: boolean;
      }
    ): Promise<{ status: StepRunStatus; response?: ProtocolSimulateResponse }> => {
      const preserveExecuted = options?.preserveExecutedStatus ?? false;
      const rawAmountUsd =
        Math.round((options?.overrideAmountUsd ?? live.amountUsd) * 100) / 100;
      const effectiveTokenQty =
        options?.overrideTokenAmountUi ?? live.tokenAmountUi ?? step.tokenAmountUi;
      const hasPositiveTokenQty =
        typeof effectiveTokenQty === "number" &&
        Number.isFinite(effectiveTokenQty) &&
        effectiveTokenQty > 0;
      if (rawAmountUsd < 1 && !hasPositiveTokenQty) {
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
      const effectiveAmountUsd = Math.max(1, rawAmountUsd);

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
        isDemoMode && !walletProvider ? undefined : (walletAddress ?? undefined);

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
        const targetOutputMint = simUsesUpstreamLst
          ? upstreamJitoForSim!.outputMint
          : step.protocol === "kamino"
            ? step.outputMint || undefined
            : step.outputMint || config.baseMint;
        const targetOutputSymbol = simUsesUpstreamLst
          ? `${upstreamJitoForSim!.outputSymbol}/${step.secondaryInputSymbol || "USDC"}`
          : step.outputSymbol || config.baseSymbol;
        const safeStepPoolAddress = resolveSafePoolAddressForMint(
          targetOutputMint,
          simUsesUpstreamLst ? undefined : step.poolAddress
        );
        const res = await fetch("/api/protocol-simulate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            protocol: step.protocol,
            actionKind: step.actionKind,
            inputMint: simUsesUpstreamLst
              ? upstreamJitoForSim!.outputMint
              : step.inputMint || USDC_MINT,
            ...(targetOutputMint ? { outputMint: targetOutputMint } : {}),
            outputSymbol: targetOutputSymbol,
            ...(safeStepPoolAddress ? { poolAddress: safeStepPoolAddress } : {}),
            amountUsd: effectiveAmountUsd,
            ...(hasPositiveTokenQty ? { inputAmountUi: effectiveTokenQty } : {}),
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
        const errMsg =
          err instanceof Error
            ? err.message
            : t(
                "Không thể gọi API mô phỏng Mainnet",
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
        return { status: "error" };
      }
    },
    [
      config.baseMint,
      config.baseSymbol,
      isDemoMode,
      resolvedSteps,
      resolveSafePoolAddressForMint,
      walletAddress,
      walletProvider,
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
          // Non-USDC input leg (e.g. Wallet Surgery or DCA Take-Profit SOL -> USDC sell):
          // Prefer explicit tokenAmountUi directly when provided, else priorSim.inAmountUi or live Jupiter quote.
          const inDecimals = KNOWN_MINT_DECIMALS[inputMint] ?? 6;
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
              )}&amountRaw=${encodeURIComponent(usdcRaw)}&slippageBps=50`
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
            riskOverrideConfirmed: allowDangerOverride,
          }),
        });
        const swapJson = (await res.json()) as {
          swapTransaction?: string;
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

        // Guard against adverse live quote drift between pre-flight simulation and signing
        const priorSimWithRaw = priorSim as
          | (ProtocolSimulateResponse & { outAmount?: string | null })
          | undefined;
        const knownOutDecimals = KNOWN_MINT_DECIMALS[outputMint];
        const simOutRawStr =
          typeof priorSimWithRaw?.outAmount === "string" &&
          /^\d+$/.test(priorSimWithRaw.outAmount)
            ? priorSimWithRaw.outAmount
            : typeof priorSim?.outAmountUi === "number" &&
                Number.isFinite(priorSim.outAmountUi) &&
                priorSim.outAmountUi > 0 &&
                knownOutDecimals !== undefined
              ? uiAmountToRawString(priorSim.outAmountUi, knownOutDecimals)
              : null;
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

        const binStr = atob(swapJson.swapTransaction);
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

        const priorRes = stepStatesRef.current[step.id]?.response;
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

          const fallbackOutUi =
            liveOutRawStr && knownOutDecimals !== undefined
              ? Number(liveOutRawStr) / 10 ** knownOutDecimals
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
      haltedDanger?: boolean;
      status: StepRunStatus;
      response?: ProtocolSimulateResponse;
      error?: string;
    }> => {
      const modeUsed = options?.modeForRun ?? execMode;
      const runScaleFactor = options?.scaleFactor ?? 1;
      const runIdOverride = options?.runIdOverride;
      const rawTargetUsd =
        Math.round((options?.overrideAmountUsd ?? live.amountUsd) * 100) / 100;
      const stepTokenQty =
        options?.overrideTokenAmountUi ?? live.tokenAmountUi ?? step.tokenAmountUi;
      const hasTokenQty =
        typeof stepTokenQty === "number" &&
        Number.isFinite(stepTokenQty) &&
        stepTokenQty > 0;

      // MANDATORY Step 1 Safety Gate Lock (runtime guard in addition to disabled CTA):
      // Downstream steps can NEVER execute before an active upstream solana-audit step passes!
      const isCurrentStepAudit =
        step.protocol === "solana-audit" || step.actionKind === "audit";
      if (!isCurrentStepAudit) {
        const currentIdx = resolvedSteps.findIndex((e) => e.step.id === step.id);
        const upstreamAuditIdx = resolvedSteps.findIndex(
          (e, idx) =>
            (currentIdx < 0 || idx < currentIdx) &&
            (e.step.protocol === "solana-audit" || e.step.actionKind === "audit")
        );
        if (upstreamAuditIdx >= 0) {
          const auditStepId = resolvedSteps[upstreamAuditIdx].step.id;
          const auditDone =
            Boolean(options?.auditPassedInBatch) ||
            stepStatesRef.current[auditStepId]?.status === "executed" ||
            activeRunRef.current?.steps.find((s) => s.stepId === auditStepId)
              ?.state === "executed";
          if (!auditDone) {
            const gateMsg =
              upstreamAuditIdx === 0
                ? t(
                    "Hoàn tất Bước 1 (Kiểm tra an toàn) trước",
                    "Complete Step 1 (Safety Audit) first"
                  )
                : t(
                    `Hoàn tất Bước ${upstreamAuditIdx + 1} (Kiểm tra an toàn) trước`,
                    `Complete Step ${upstreamAuditIdx + 1} (Safety Audit) first`
                  );
            toast.warning(gateMsg);
            return { ok: false, status: "blocked", error: gateMsg };
          }
        }
      }

      // Never fabricate a $1 order when slider allocation intentionally reduces a step to $0
      if (rawTargetUsd < 1 && !hasTokenQty) {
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
        stepStatesRef.current = { ...stepStatesRef.current, [step.id]: skippedState };
        setStepStates((prev) => ({
          ...prev,
          [step.id]: skippedState,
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
          runScaleFactor,
          runIdOverride
        );
        return { ok: true, status: "executed" };
      }

      const effectiveUsd = rawTargetUsd;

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
        stepStatesRef.current = { ...stepStatesRef.current, [step.id]: reserveState };
        setStepStates((prev) => ({
          ...prev,
          [step.id]: reserveState,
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
          runScaleFactor,
          runIdOverride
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
        overrideTokenAmountUi: hasTokenQty ? stepTokenQty : undefined,
        preserveExecutedStatus: false,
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
          runScaleFactor,
          runIdOverride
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

        const passed = sim.response.auditVerdict?.passedCount ?? 6;
        const total = sim.response.auditVerdict?.totalCount ?? 6;
        const summaryVi = isDanger
          ? `Đã ghi nhận cảnh báo rủi ro cao (bỏ qua thủ công) · ${passed}/${total} tiêu chí`
          : `Đạt cổng an toàn on-chain (${passed}/${total} tiêu chí)`;
        const summaryEn = isDanger
          ? `High risk acknowledged manually · ${passed}/${total} checks`
          : `Passed on-chain safety gate (${passed}/${total} checks)`;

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
        stepStatesRef.current = { ...stepStatesRef.current, [step.id]: auditOkState };
        setStepStates((prev) => ({
          ...prev,
          [step.id]: auditOkState,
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
          runScaleFactor,
          runIdOverride
        );
        return { ok: true, status: "executed", response: sim.response };
      }

      // Protocol B: Jupiter Swap (both Demo & Real native signing) or Jito Stake (Demo paper leg)
      if (step.protocol === "jupiter" || (step.protocol === "jito" && isDemoMode)) {
        const stepInputMint = step.inputMint || USDC_MINT;
        const stepOutputMint = step.outputMint || config.baseMint;
        const isSellLeg =
          step.actionKind === "sell" ||
          (isStableSymbol(step.outputSymbol) && !isStableSymbol(step.inputSymbol));

        if (isDemoMode) {
          const latestWallet = useWorkbenchStore.getState().paperWallet;

          // Native token staking / unstaking leg in Demo (e.g. 97 SOL -> jitoSOL):
          // Enforce HONEST Demo balance check against held position + USDC equity and settle on paperWallet!
          if (step.protocol === "jito" && stepInputMint !== USDC_MINT) {
            const isUnstake = step.actionKind === "unstake";
            const inputSymUpper = step.inputSymbol.trim().toUpperCase();
            const heldPos =
              latestWallet.positions[stepInputMint] ??
              Object.values(latestWallet.positions).find(
                (p) =>
                  p.symbol.trim().toUpperCase() === inputSymUpper ||
                  ((inputSymUpper === "SOL" || inputSymUpper === "WSOL") &&
                    p.mint === SOL_MINT)
              );
            const heldQty = heldPos?.amount ?? 0;

            let settledInQty: number | null = null;
            let settledOutQty: number | null = null;

            if (isUnstake) {
              if (!heldPos || heldQty <= 1e-8) {
                const msg = t(
                  `Chưa nắm giữ ${step.inputSymbol} trong Ví Demo để unstake.`,
                  `No ${step.inputSymbol} held in Demo wallet to unstake.`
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

              const inputUnitPx =
                heldPos.lastPriceUsd > 0
                  ? heldPos.lastPriceUsd
                  : heldPos.avgEntryPriceUsd > 0
                    ? heldPos.avgEntryPriceUsd
                    : resolvedPool.priceUsd > 0
                      ? resolvedPool.priceUsd
                      : 0;
              const requestedQty =
                hasTokenQty && stepTokenQty
                  ? stepTokenQty
                  : typeof sim.response.inAmountUi === "number" &&
                      sim.response.inAmountUi > 0
                    ? sim.response.inAmountUi
                    : effectiveUsd > 0 && inputUnitPx > 0
                      ? effectiveUsd / inputUnitPx
                      : 0;
              const actualUnstakeQty = Math.min(heldQty, requestedQty);
              const targetSolMint =
                stepOutputMint && stepOutputMint !== USDC_MINT
                  ? stepOutputMint
                  : SOL_MINT;
              const targetSolSymbol = step.outputSymbol?.trim() || "SOL";
              const targetSolDecimals = KNOWN_MINT_DECIMALS[targetSolMint] ?? 9;
              const safeSolPoolAddr =
                resolveSafePoolAddressForMint(targetSolMint, step.poolAddress) ??
                "";

              let outSolQty = 0;
              if (
                typeof sim.response.outAmountUi === "number" &&
                sim.response.outAmountUi > 0
              ) {
                if (
                  typeof sim.response.inAmountUi === "number" &&
                  sim.response.inAmountUi > 0
                ) {
                  outSolQty =
                    actualUnstakeQty *
                    (sim.response.outAmountUi / sim.response.inAmountUi);
                } else if (requestedQty > 0) {
                  outSolQty =
                    sim.response.outAmountUi * (actualUnstakeQty / requestedQty);
                } else {
                  outSolQty = sim.response.outAmountUi;
                }
              } else if (resolvedPool.priceUsd > 0 && inputUnitPx > 0) {
                outSolQty = actualUnstakeQty * (inputUnitPx / resolvedPool.priceUsd);
              } else if (resolvedPool.priceUsd > 0 && effectiveUsd > 0) {
                outSolQty = effectiveUsd / resolvedPool.priceUsd;
              }

              if (actualUnstakeQty <= 1e-8 || outSolQty <= 1e-8) {
                const msg = t(
                  `Số lượng unstake ${step.inputSymbol} không hợp lệ hoặc không lấy được tỷ giá quy đổi trực tiếp.`,
                  `Invalid ${step.inputSymbol} unstake quantity or live conversion quote unavailable.`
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

              const unstakeNotionalUsd =
                resolvedPool.baseMint === targetSolMint && resolvedPool.priceUsd > 0
                  ? roundToCents(outSolQty * resolvedPool.priceUsd)
                  : effectiveUsd > 0 && requestedQty > 0
                    ? roundToCents(effectiveUsd * (actualUnstakeQty / requestedQty))
                    : roundToCents(
                        heldPos.costBasisUsd *
                          (heldQty > 0 ? actualUnstakeQty / heldQty : 1)
                      );

              const unstakeFill = executePaperAssetSwap(latestWallet, {
                fromMint: heldPos.mint,
                fromSymbol: heldPos.symbol,
                fromAmount: actualUnstakeQty,
                toMint: targetSolMint,
                toSymbol: targetSolSymbol,
                toAmount: outSolQty,
                toDecimals: targetSolDecimals,
                toPoolAddress: safeSolPoolAddr,
                notionalUsd: unstakeNotionalUsd,
                side: "sell",
                priceImpactPct: sim.response.priceImpactPct ?? 0,
                routeLabels:
                  sim.response.programsInvoked.length > 0
                    ? sim.response.programsInvoked
                    : ["Jito Stake Pool"],
                mainnetSlot: sim.response.slot,
                unitsConsumed: sim.response.unitsConsumed,
              });
              if (!unstakeFill.ok) {
                setStepStates((prev) => ({
                  ...prev,
                  [step.id]: {
                    ...(prev[step.id] ?? { status: "error" }),
                    status: "error",
                    executing: false,
                    error: unstakeFill.error,
                  },
                }));
                return {
                  ok: false,
                  status: "error",
                  response: sim.response,
                  error: unstakeFill.error,
                };
              }
              setPaperWallet(unstakeFill.state);
              settledInQty = unstakeFill.trade.inAmountUi;
              settledOutQty = unstakeFill.trade.outAmountUi;
            } else {
              const unitPx =
                hasTokenQty && stepTokenQty && effectiveUsd > 0
                  ? effectiveUsd / stepTokenQty
                  : resolvedPool.priceUsd > 0 &&
                      (stepInputMint === resolvedPool.baseMint ||
                        inputSymUpper === "SOL")
                    ? resolvedPool.priceUsd
                    : heldPos?.lastPriceUsd || heldPos?.avgEntryPriceUsd || 0;
              const neededQty =
                hasTokenQty && stepTokenQty
                  ? stepTokenQty
                  : unitPx > 0
                    ? effectiveUsd / unitPx
                    : 0;
              const targetLstMint =
                stepOutputMint && stepOutputMint !== USDC_MINT
                  ? stepOutputMint
                  : JITOSOL_SOLANA_MINT;
              const totalOutLstQty =
                sim.response.outAmountUi !== null && sim.response.outAmountUi > 0
                  ? sim.response.outAmountUi
                  : neededQty > 0
                    ? neededQty
                    : unitPx > 0
                      ? effectiveUsd / unitPx
                      : 0;

              if (
                (effectiveUsd < 0.01 && neededQty <= 1e-8) ||
                totalOutLstQty <= 1e-8
              ) {
                const msg = t(
                  `Số lượng stake ${step.inputSymbol} không hợp lệ ($0) — không thể khớp lệnh trên Ví Demo.`,
                  `Invalid ${step.inputSymbol} stake amount ($0) — cannot settle on Demo wallet.`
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

              const heldUsd = roundToCents(heldQty * unitPx);
              const totalAvailForStakeUsd = roundToCents(
                latestWallet.usdcBalance + heldUsd
              );

              if (effectiveUsd > totalAvailForStakeUsd + 0.05) {
                const missingQty = Math.max(0, neededQty - heldQty);
                const missingUsd = computeUsdcShortfall(
                  effectiveUsd,
                  totalAvailForStakeUsd
                );
                const msg = t(
                  `Ví Demo không đủ số dư để stake ${formatAdaptiveQty(neededQty)} ${step.inputSymbol} (~$${Math.round(effectiveUsd).toLocaleString("en-US")}). Hiện có ${formatAdaptiveQty(heldQty)} ${step.inputSymbol} & $${formatExactUsdc(latestWallet.usdcBalance)} USDC (thiếu $${formatExactUsdc(missingUsd)} · cần thêm ${formatAdaptiveQty(missingQty)} ${step.inputSymbol}).`,
                  `Insufficient Demo balance to stake ${formatAdaptiveQty(neededQty)} ${step.inputSymbol} (~$${Math.round(effectiveUsd).toLocaleString("en-US")}). Available: ${formatAdaptiveQty(heldQty)} ${step.inputSymbol} & $${formatExactUsdc(latestWallet.usdcBalance)} USDC (short $${formatExactUsdc(missingUsd)}).`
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

              // Honestly settle stake in Demo wallet:
              // 1) Swap held SOL -> jitoSOL atomically via executePaperAssetSwap (zero fake realized PnL!)
              // 2) Cover any remaining portion from Demo USDC via executePaperBuy
              let workingWallet = latestWallet;
              let settledAny = false;
              let totalSettledLst = 0;
              const stakeDecimals = KNOWN_MINT_DECIMALS[targetLstMint] ?? 9;
              const safeStakePoolAddr =
                resolveSafePoolAddressForMint(targetLstMint, step.poolAddress) ??
                "";
              const routeLabels =
                sim.response.programsInvoked.length > 0
                  ? sim.response.programsInvoked
                  : ["Jito Stake Pool"];

              const usedHeldQty = Math.min(heldQty, neededQty);
              const heldFraction =
                neededQty > 0 ? Math.min(1, usedHeldQty / neededQty) : 0;
              const lstFromHeld = totalOutLstQty * heldFraction;
              const heldNotionalUsd =
                usedHeldQty > 1e-8
                  ? roundToCents(Math.min(effectiveUsd, usedHeldQty * unitPx))
                  : 0;

              if (usedHeldQty > 1e-8 && heldPos && lstFromHeld > 1e-8) {
                const swappedHeld = executePaperAssetSwap(workingWallet, {
                  fromMint: heldPos.mint,
                  fromSymbol: heldPos.symbol,
                  fromAmount: usedHeldQty,
                  toMint: targetLstMint,
                  toSymbol: step.outputSymbol || "jitoSOL",
                  toAmount: lstFromHeld,
                  toDecimals: stakeDecimals,
                  toPoolAddress: safeStakePoolAddr,
                  notionalUsd: heldNotionalUsd,
                  side: "buy",
                  priceImpactPct: sim.response.priceImpactPct ?? 0,
                  routeLabels,
                  mainnetSlot: sim.response.slot,
                  unitsConsumed: sim.response.unitsConsumed,
                });
                if (!swappedHeld.ok) {
                  setStepStates((prev) => ({
                    ...prev,
                    [step.id]: {
                      ...(prev[step.id] ?? { status: "error" }),
                      status: "error",
                      executing: false,
                      error: swappedHeld.error,
                    },
                  }));
                  return {
                    ok: false,
                    status: "error",
                    response: sim.response,
                    error: swappedHeld.error,
                  };
                }
                workingWallet = swappedHeld.state;
                settledAny = true;
                totalSettledLst += swappedHeld.trade.outAmountUi;
              }

              const remainingUsd = roundToCents(
                Math.max(0, effectiveUsd - heldNotionalUsd)
              );
              const lstFromUsdc = Math.max(0, totalOutLstQty - lstFromHeld);
              if (remainingUsd >= 0.01 && lstFromUsdc > 1e-8) {
                const spendUsd = Math.min(remainingUsd, workingWallet.usdcBalance);
                if (spendUsd < 0.01) {
                  const msg = t(
                    `Số dư USDC khả dụng ($${formatExactUsdc(workingWallet.usdcBalance)}) không đủ để hoàn tất phần stake còn lại ($${formatExactUsdc(remainingUsd)}).`,
                    `Available USDC ($${formatExactUsdc(workingWallet.usdcBalance)}) is insufficient for remaining stake leg ($${formatExactUsdc(remainingUsd)}).`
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
                const scaledLstFromUsdc =
                  remainingUsd > 0 ? lstFromUsdc * (spendUsd / remainingUsd) : lstFromUsdc;
                const stakedFill = executePaperBuy(workingWallet, {
                  mint: targetLstMint,
                  symbol: step.outputSymbol || "jitoSOL",
                  decimals: stakeDecimals,
                  poolAddress: safeStakePoolAddr,
                  usdcSpent: spendUsd,
                  tokenReceived: scaledLstFromUsdc,
                  priceImpactPct: sim.response.priceImpactPct ?? 0,
                  routeLabels,
                  mainnetSlot: sim.response.slot,
                  unitsConsumed: sim.response.unitsConsumed,
                });
                if (!stakedFill.ok) {
                  setStepStates((prev) => ({
                    ...prev,
                    [step.id]: {
                      ...(prev[step.id] ?? { status: "error" }),
                      status: "error",
                      executing: false,
                      error: stakedFill.error,
                    },
                  }));
                  return {
                    ok: false,
                    status: "error",
                    response: sim.response,
                    error: stakedFill.error,
                  };
                }
                workingWallet = stakedFill.state;
                settledAny = true;
                totalSettledLst += stakedFill.trade.outAmountUi;
              }

              if (!settledAny) {
                const msg = t(
                  `Số tiền stake không hợp lệ ($0) — không thể khớp lệnh trên Ví Demo.`,
                  `Invalid stake amount ($0) — nothing settled on Demo wallet.`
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
              setPaperWallet(workingWallet);
              settledOutQty = totalSettledLst;
            }

            const scaledLiveForDisp = {
              amountUsd: effectiveUsd,
              tokenAmountUi:
                settledInQty !== null
                  ? settledInQty
                  : hasTokenQty
                    ? stepTokenQty
                    : undefined,
              tokenAmountUnit: live.tokenAmountUnit ?? step.tokenAmountUnit,
            };
            const amtDisp = formatStepAmountDisplay(step, scaledLiveForDisp);
            const inLabel = amtDisp.isTokenNative
              ? amtDisp.ctaAmountText
              : `$${Math.round(effectiveUsd).toLocaleString("en-US")} ${step.inputSymbol || "SOL"}`;
            const displayOutQty =
              settledOutQty !== null && settledOutQty > 0
                ? settledOutQty
                : sim.response.outAmountUi;
            const outLabel =
              displayOutQty !== null && displayOutQty > 0
                ? `~${displayOutQty.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${sim.response.outSymbol ?? step.outputSymbol}`
                : step.outputSymbol || "jitoSOL";
            const summaryVi = isUnstake
              ? `Đã unstake ${inLabel} → ${outLabel}`
              : `Đã stake ${inLabel} → ${outLabel}`;
            const summaryEn = isUnstake
              ? `Unstaked ${inLabel} → ${outLabel}`
              : `Staked ${inLabel} → ${outLabel}`;

            const stakedState: StepRunState = {
              ...(stepStatesRef.current[step.id] ?? { status: "executed" }),
              status: "executed",
              executing: false,
              simulating: false,
              response: sim.response,
              error: undefined,
              executedAmountUsd: effectiveUsd,
              executedSummaryVi: summaryVi,
              executedSummaryEn: summaryEn,
            };
            stepStatesRef.current = { ...stepStatesRef.current, [step.id]: stakedState };
            setStepStates((prev) => ({
              ...prev,
              [step.id]: stakedState,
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
              runScaleFactor,
              runIdOverride
            );
            return { ok: true, status: "executed", response: sim.response };
          }

          // Sell leg in Demo (e.g. Wallet Surgery or DCA Take-Profit SOL -> USDC):
          // NEVER fake a "$0 executed" success when the Demo wallet does not hold the token!
          if (isSellLeg) {
            const heldPos = latestWallet.positions[stepInputMint];
            if (!heldPos || heldPos.amount <= 1e-8) {
              const noteVi = `Chưa nắm giữ ${step.inputSymbol} trong Ví Demo — hãy hoàn tất bước mua trước khi bán.`;
              const noteEn = `No ${step.inputSymbol} held in Demo wallet — complete the buy step before selling.`;
              setStepStates((prev) => ({
                ...prev,
                [step.id]: {
                  ...(prev[step.id] ?? { status: "warn" }),
                  status: "warn",
                  executing: false,
                  error: isVi ? noteVi : noteEn,
                },
              }));
              return {
                ok: false,
                status: "warn",
                response: sim.response,
                error: isVi ? noteVi : noteEn,
              };
            }

            const simInQty =
              hasTokenQty && stepTokenQty
                ? stepTokenQty
                : typeof sim.response.inAmountUi === "number" &&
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

            const soldState: StepRunState = {
              ...(stepStatesRef.current[step.id] ?? { status: "executed" }),
              status: "executed",
              executing: false,
              simulating: false,
              response: sim.response,
              error: undefined,
              executedAmountUsd: usdcProceeds,
              executedSummaryVi: summaryVi,
              executedSummaryEn: summaryEn,
            };
            stepStatesRef.current = { ...stepStatesRef.current, [step.id]: soldState };
            setStepStates((prev) => ({
              ...prev,
              [step.id]: soldState,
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
              runScaleFactor,
              runIdOverride
            );
            return { ok: true, status: "executed", response: sim.response };
          }

          // Chained swaps funded by Kamino borrowed USDC (e.g. Step 3 USDC -> SOL for Orca LP)
          // draw from verified executed Kamino borrow credit instead of double-charging Demo wallet USDC.
          const explicitBorrowDep = step.dependsOnStepId
            ? resolvedSteps.find(
                (e) =>
                  e.step.id === step.dependsOnStepId &&
                  isKaminoBorrowAction(e.step)
              )?.step
            : undefined;
          const kaminoBorrowStep =
            explicitBorrowDep ??
            resolvedSteps.find((e) => isKaminoBorrowAction(e.step))?.step;
          const isKaminoBorrowExecuted = Boolean(
            kaminoBorrowStep &&
              stepStatesRef.current[kaminoBorrowStep.id]?.status === "executed"
          );
          const isDeclaredBorrowFunded =
            step.fundingSource === "borrowed" ||
            (step.fundingSource === "lp-prep" && Boolean(explicitBorrowDep));

          // Reconstruct borrow credit cleanly from persisted run / executed states if a remount lost ref state
          if (
            isKaminoBorrowExecuted &&
            borrowedUsdcCreditRef.current < effectiveUsd - 0.01
          ) {
            const allPipelineSteps = resolvedSteps.map((e) => e.step);
            const reconstructedFromRun = computeRemainingBorrowedUsdcCredit(
              activeRunRef.current,
              allPipelineSteps,
              step.id
            );
            const stepByIdMap = new Map(allPipelineSteps.map((s) => [s.id, s]));
            let executedBorrowFromRef = 0;
            let otherSpentBorrowFromRef = 0;
            for (const entry of resolvedSteps) {
              const st = stepStatesRef.current[entry.step.id];
              if (st?.status !== "executed") continue;
              const amt =
                typeof st.executedAmountUsd === "number" &&
                Number.isFinite(st.executedAmountUsd)
                  ? st.executedAmountUsd
                  : entry.live.amountUsd;
              if (isKaminoBorrowAction(entry.step)) {
                executedBorrowFromRef += Math.max(0, amt);
              } else if (
                entry.step.id !== step.id &&
                isStepBorrowFundedSwap(entry.step, stepByIdMap)
              ) {
                otherSpentBorrowFromRef += Math.max(0, amt);
              }
            }
            const reconstructedFromRef = Math.max(
              0,
              Math.round((executedBorrowFromRef - otherSpentBorrowFromRef) * 100) /
                100
            );
            const reconstructed = Math.max(
              reconstructedFromRun,
              reconstructedFromRef
            );
            if (reconstructed > borrowedUsdcCreditRef.current) {
              borrowedUsdcCreditRef.current = reconstructed;
            }
          }

          if (isDeclaredBorrowFunded && !isKaminoBorrowExecuted) {
            const msg = t(
              "Cần hoàn tất bước vay Kamino Lend trước khi đổi từ vốn vay USDC.",
              "Complete the upstream Kamino Lend borrow step before swapping borrowed USDC."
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

          const isFundedByBorrowedLeg =
            isKaminoBorrowExecuted &&
            (isDeclaredBorrowFunded ||
              (step.fundingSource === "lp-prep" &&
                borrowedUsdcCreditRef.current >= effectiveUsd - 0.01));

          if (isFundedByBorrowedLeg) {
            if (borrowedUsdcCreditRef.current < effectiveUsd - 0.01) {
              const msg = t(
                `Hạn mức vốn vay Kamino còn lại ($${formatExactUsdc(borrowedUsdcCreditRef.current)} USDC) không đủ cho bước đổi $${formatExactUsdc(effectiveUsd)} USDC.`,
                `Remaining Kamino borrowed USDC credit ($${formatExactUsdc(borrowedUsdcCreditRef.current)}) is insufficient for this $${formatExactUsdc(effectiveUsd)} swap.`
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
            borrowedUsdcCreditRef.current = Math.max(
              0,
              Math.round((borrowedUsdcCreditRef.current - effectiveUsd) * 100) / 100
            );
            const outLabel =
              sim.response.outAmountUi !== null && sim.response.outAmountUi > 0
                ? `${sim.response.outAmountUi.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${sim.response.outSymbol ?? step.outputSymbol}`
                : step.outputSymbol || config.baseSymbol;
            const summaryVi = `Đã đổi từ vốn vay Kamino: $${Math.round(effectiveUsd).toLocaleString("en-US")} USDC → ~${outLabel}`;
            const summaryEn = `Swapped from Kamino borrowed USDC: $${Math.round(effectiveUsd).toLocaleString("en-US")} USDC → ~${outLabel}`;

            const borrowedSwapState: StepRunState = {
              ...(stepStatesRef.current[step.id] ?? { status: "executed" }),
              status: "executed",
              executing: false,
              simulating: false,
              response: sim.response,
              error: undefined,
              executedAmountUsd: effectiveUsd,
              executedSummaryVi: summaryVi,
              executedSummaryEn: summaryEn,
            };
            stepStatesRef.current = {
              ...stepStatesRef.current,
              [step.id]: borrowedSwapState,
            };
            setStepStates((prev) => ({
              ...prev,
              [step.id]: borrowedSwapState,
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
              runScaleFactor,
              runIdOverride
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
          // NEVER stamp SOL/USDC poolAddress onto non-SOL buys (prevents Demo balance flicker!)
          const safeBuyPoolAddress =
            resolveSafePoolAddressForMint(stepOutputMint, step.poolAddress) ?? "";
          const fill = executePaperBuy(latestWallet, {
            mint: stepOutputMint,
            symbol: step.outputSymbol || config.baseSymbol,
            decimals: resolvedDecimals,
            poolAddress: safeBuyPoolAddress,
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

          const filledBuyState: StepRunState = {
            ...(stepStatesRef.current[step.id] ?? { status: "executed" }),
            status: "executed",
            executing: false,
            simulating: false,
            response: sim.response,
            error: undefined,
            executedAmountUsd: effectiveUsd,
            executedSummaryVi: summaryVi,
            executedSummaryEn: summaryEn,
          };
          stepStatesRef.current = {
            ...stepStatesRef.current,
            [step.id]: filledBuyState,
          };
          setStepStates((prev) => ({
            ...prev,
            [step.id]: filledBuyState,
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
            runScaleFactor,
            runIdOverride
          );
          return { ok: true, status: "executed", response: sim.response };
        }

        // Real wallet mode -> sign actual Mainnet Jupiter transaction + poll /api/solana-confirm
        if (canSignSwap) {
          const signed = await signMainnetSwapStep(
            step,
            effectiveUsd,
            hasTokenQty ? stepTokenQty : undefined
          );
          const signedNextState: StepRunState = {
            ...(stepStatesRef.current[step.id] ?? {
              status: signed.ok ? "executed" : "error",
            }),
            status: signed.ok ? "executed" : "error",
            executing: false,
            simulating: false,
          };
          stepStatesRef.current = {
            ...stepStatesRef.current,
            [step.id]: signedNextState,
          };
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
              runScaleFactor,
              runIdOverride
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
            runScaleFactor,
            runIdOverride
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

      // Protocol C: External protocols — LP (Orca / Raydium / Meteora), Lending (Kamino Supply/Borrow/Repay), or Real-mode Jito Stake
      const protoLabel = PROTOCOL_DISPLAY_LABELS[step.protocol];
      const isKaminoSupplyStep = step.actionKind === "kamino-supply";
      const isKaminoRepayStep = step.actionKind === "kamino-repay";
      const isKaminoBorrowStep = isKaminoBorrowAction(step);
      const isLpWithdrawStep = step.actionKind === "lp-withdraw";

      // Kamino Supply spends wallet USDC cleanly (never credits borrowedUsdcCreditRef!)
      if (
        isDemoMode &&
        isKaminoSupplyStep &&
        (step.inputMint === USDC_MINT || isStableSymbol(step.inputSymbol))
      ) {
        const latestWallet = useWorkbenchStore.getState().paperWallet;
        if (effectiveUsd > latestWallet.usdcBalance + 0.01) {
          const msg = t(
            `Số dư hiện có $${latestWallet.usdcBalance.toFixed(2)} USDC (bước gửi Kamino cần $${effectiveUsd.toLocaleString("en-US")}). Hãy nạp lên đủ số dư trước.`,
            `Available balance is $${latestWallet.usdcBalance.toFixed(2)} USDC (Kamino supply requires $${effectiveUsd.toLocaleString("en-US")}). Top up first.`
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
      }

      // Guard root wallet-funded non-USDC Kamino collateral in Demo mode so a $1,000 wallet can never borrow against phantom collateral
      if (
        isDemoMode &&
        isKaminoBorrowStep &&
        step.fundingSource === "wallet" &&
        step.inputMint !== USDC_MINT &&
        !isStableSymbol(step.inputSymbol)
      ) {
        const latestWallet = useWorkbenchStore.getState().paperWallet;
        const reqCollatUsd =
          options?.overrideCollateralAmountUsd ??
          live.collateralAmountUsd ??
          step.collateralAmountUsd ??
          effectiveUsd;
        const inputSymUpper = step.inputSymbol.trim().toUpperCase();
        const heldPos =
          latestWallet.positions[step.inputMint] ??
          Object.values(latestWallet.positions).find(
            (p) =>
              p.symbol.trim().toUpperCase() === inputSymUpper ||
              ((inputSymUpper === "SOL" || inputSymUpper === "WSOL") &&
                p.mint === SOL_MINT)
          );
        const unitPx =
          hasTokenQty && stepTokenQty && reqCollatUsd > 0
            ? reqCollatUsd / stepTokenQty
            : resolvedPool.priceUsd > 0 && inputSymUpper === "SOL"
              ? resolvedPool.priceUsd
              : heldPos?.lastPriceUsd || heldPos?.avgEntryPriceUsd || 0;
        const heldUsd = roundToCents((heldPos?.amount ?? 0) * unitPx);
        const totalAvailUsd = roundToCents(latestWallet.usdcBalance + heldUsd);
        if (reqCollatUsd > totalAvailUsd + 0.05) {
          const shortUsd = computeUsdcShortfall(reqCollatUsd, totalAvailUsd);
          const msg = t(
            `Ví Demo không đủ tài sản thế chấp $${Math.round(reqCollatUsd).toLocaleString("en-US")} ${step.inputSymbol} (thiếu $${formatExactUsdc(shortUsd)}).`,
            `Insufficient Demo balance for $${Math.round(reqCollatUsd).toLocaleString("en-US")} ${step.inputSymbol} collateral (short $${formatExactUsdc(shortUsd)}).`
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
      }

      if (isDemoMode && isKaminoBorrowStep) {
        borrowedUsdcCreditRef.current =
          Math.round((borrowedUsdcCreditRef.current + effectiveUsd) * 100) / 100;
      }
      const kaminoCollateralUsd =
        options?.overrideCollateralAmountUsd ??
        live.collateralAmountUsd ??
        step.collateralAmountUsd;
      const kaminoCollateralSym =
        live.collateralSymbol ?? step.collateralSymbol ?? step.inputSymbol;
      const kaminoBorrowOutSym =
        step.outputSymbol.toUpperCase() === step.inputSymbol.toUpperCase()
          ? "USDC"
          : step.outputSymbol;
      const stepAmtDisp = formatStepAmountDisplay(step, live);

      const jitoRealSplit =
        step.protocol === "jito"
          ? (() => {
              const inLabel = stepAmtDisp.isTokenNative
                ? stepAmtDisp.ctaAmountText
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
        (isKaminoSupplyStep
          ? `${stepAmtDisp.ctaAmountText} ${step.inputSymbol}`
          : isKaminoRepayStep
            ? `trả nợ ${stepAmtDisp.ctaAmountText} ${step.inputSymbol}`
            : isLpWithdrawStep
              ? `rút ${stepAmtDisp.ctaAmountText} ${step.inputSymbol}`
              : isKaminoBorrowStep && kaminoCollateralUsd && kaminoCollateralUsd > 0
                ? `thế chấp ~$${Math.round(kaminoCollateralUsd).toLocaleString("en-US")} ${kaminoCollateralSym} → vay $${Math.round(effectiveUsd).toLocaleString("en-US")} ${kaminoBorrowOutSym}`
                : `$${Math.round(effectiveUsd).toLocaleString("en-US")} ${kaminoBorrowOutSym}`);
      const splitTextEn =
        splitTextBase ??
        (isKaminoSupplyStep
          ? `${stepAmtDisp.ctaAmountText} ${step.inputSymbol}`
          : isKaminoRepayStep
            ? `repay ${stepAmtDisp.ctaAmountText} ${step.inputSymbol}`
            : isLpWithdrawStep
              ? `withdraw ${stepAmtDisp.ctaAmountText} ${step.inputSymbol}`
              : isKaminoBorrowStep && kaminoCollateralUsd && kaminoCollateralUsd > 0
                ? `collateral ~$${Math.round(kaminoCollateralUsd).toLocaleString("en-US")} ${kaminoCollateralSym} → borrow $${Math.round(effectiveUsd).toLocaleString("en-US")} ${kaminoBorrowOutSym}`
                : `$${Math.round(effectiveUsd).toLocaleString("en-US")} ${kaminoBorrowOutSym}`);

      const shortProtoLabel = PROTOCOL_SHORT_BADGE_LABELS[step.protocol];
      const summaryVi = isDemoMode
        ? isKaminoSupplyStep
          ? `Đã gửi ${splitTextVi} sinh lời trên Kamino Lend (theo dõi trong Danh mục)`
          : isKaminoRepayStep
            ? `Đã ghi nhận ${splitTextVi} trên Kamino Lend`
            : isKaminoBorrowStep
              ? `Đã mở vị thế Kamino · ${splitTextVi} (ghi có cho bước kế tiếp)`
              : `Đã mở vị thế ${protoLabel} · ${splitTextVi} (theo dõi trong Danh mục)`
        : isKaminoSupplyStep
          ? `Đã xác minh RPC ${protoLabel} · Sẵn sàng gửi ${splitTextVi} trên ${shortProtoLabel}`
          : `Đã xác minh RPC ${protoLabel} · Sẵn sàng thực thi ${splitTextVi} trên ${shortProtoLabel}`;
      const summaryEn = isDemoMode
        ? isKaminoSupplyStep
          ? `Supplied ${splitTextEn} on Kamino Lend (tracked in Portfolio)`
          : isKaminoRepayStep
            ? `Recorded ${splitTextEn} on Kamino Lend`
            : isKaminoBorrowStep
              ? `Opened Kamino position · ${splitTextEn} (credited downstream)`
              : `Opened ${protoLabel} position · ${splitTextEn} (tracked in Portfolio)`
        : isKaminoSupplyStep
          ? `RPC verified ${protoLabel} · Ready to supply ${splitTextEn} on ${shortProtoLabel}`
          : `RPC verified ${protoLabel} · Ready to finalize ${splitTextEn} on ${shortProtoLabel}`;

      const protoDoneState: StepRunState = {
        ...(stepStatesRef.current[step.id] ?? { status: "executed" }),
        status: "executed",
        executing: false,
        simulating: false,
        response: sim.response,
        error: undefined,
        executedAmountUsd: effectiveUsd,
        executedSummaryVi: summaryVi,
        executedSummaryEn: summaryEn,
      };
      stepStatesRef.current = {
        ...stepStatesRef.current,
        [step.id]: protoDoneState,
      };
      setStepStates((prev) => ({
        ...prev,
        [step.id]: protoDoneState,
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
        runScaleFactor,
        runIdOverride
      );
      return { ok: true, status: "executed", response: sim.response };
    },
    [
      allowDangerOverride,
      canSignSwap,
      config.baseMint,
      config.baseSymbol,
      execMode,
      isDemoMode,
      isVi,
      persistStepUpdateToRun,
      resolvedPool.baseMint,
      resolvedPool.priceUsd,
      resolvedSteps,
      resolveSafePoolAddressForMint,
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
        const result = await simulateSingleStep(step, live, {
          preserveExecutedStatus: true,
        });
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

      const latestPaperWallet = useWorkbenchStore.getState().paperWallet;
      const freshFundingCheck = computePipelineDemoFundingCheck(
        resolvedSteps.map(({ step, live }) => ({
          step,
          live,
          alreadyExecuted: false,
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
        isDemoMode &&
        options?.scaleToAvailableDemo &&
        freshFundingCheck.totalRequiredUsd > 0
      ) {
        const useEquityPool = freshFundingCheck.tokenShortfalls.length > 0;
        const denom = useEquityPool
          ? freshFundingCheck.totalRequiredUsd
          : freshFundingCheck.requiredUsdc || freshFundingCheck.totalRequiredUsd;
        const avail = Math.max(
          0,
          (useEquityPool
            ? freshFundingCheck.availableUsd
            : latestPaperWallet.usdcBalance) - 0.05
        );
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

      // Cleanly supersede any older non-closed runs for this node so Danh mục & Stage 2 tab pill stay 100% synced
      const batchRunId = createStrategyRunId("wf");
      const nowIso = new Date().toISOString();
      const scaledResolvedMap: Record<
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
        scaledResolvedMap[entry.step.id] = {
          amountUsd: scaledAmt,
          rangePct: entry.live.rangePct,
          lowerRangePct: entry.live.lowerRangePct,
          upperRangePct: entry.live.upperRangePct,
        };
      }

      const freshBatchRun = buildInitialStrategyRun({
        id: batchRunId,
        config: { ...config, steps: resolvedSteps.map((r) => r.step) },
        resolvedAmounts: scaledResolvedMap,
        executionMode: "batch",
        tradingMode: isDemoMode ? "demo" : "real",
        entryPriceUsd: resolvedPool.priceUsd || 0,
        nowIso,
      });

      const oldIdsToRemove = new Set<string>();
      if (activeRunId && activeRunId !== batchRunId) oldIdsToRemove.add(activeRunId);
      if (activeRunRef.current?.id && activeRunRef.current.id !== batchRunId) {
        oldIdsToRemove.add(activeRunRef.current.id);
      }
      if (config.sourceGenUiNodeId) {
        for (const r of useWorkbenchStore.getState().strategyRuns) {
          if (
            r.sourceGenUiNodeId === config.sourceGenUiNodeId &&
            r.status !== "closed" &&
            r.id !== batchRunId
          ) {
            oldIdsToRemove.add(r.id);
          }
        }
      }
      for (const oldId of oldIdsToRemove) {
        removeStrategyRun(oldId);
      }

      activeRunRef.current = freshBatchRun;
      borrowedUsdcCreditRef.current = 0;
      stepStatesRef.current = {};
      setActiveRunId(batchRunId);
      setStepStates({});

      let executedCount = 0;
      let totalCu = 0;
      let auditPassedInBatch = false;

      try {
        for (const { step, live } of resolvedSteps) {
          const scaledUsd =
            live.amountUsd < 1
              ? 0
              : scaleFactor < 1
                ? Math.round(live.amountUsd * scaleFactor * 100) / 100
                : live.amountUsd;
          const rawTokenQty = live.tokenAmountUi ?? step.tokenAmountUi;
          const scaledTokenQty =
            typeof rawTokenQty === "number" &&
            Number.isFinite(rawTokenQty) &&
            rawTokenQty > 0
              ? scaleFactor < 1
                ? Math.round(rawTokenQty * scaleFactor * 10_000) / 10_000
                : rawTokenQty
              : undefined;
          const rawCollatUsd = live.collateralAmountUsd ?? step.collateralAmountUsd;
          const scaledCollatUsd =
            typeof rawCollatUsd === "number" &&
            Number.isFinite(rawCollatUsd) &&
            rawCollatUsd > 0
              ? scaleFactor < 1
                ? Math.round(rawCollatUsd * scaleFactor * 100) / 100
                : rawCollatUsd
              : undefined;

          const res = await executeSingleStep(step, live, {
            overrideAmountUsd: scaledUsd,
            overrideTokenAmountUi: scaledTokenQty,
            overrideCollateralAmountUsd: scaledCollatUsd,
            modeForRun: "batch",
            scaleFactor,
            runIdOverride: batchRunId,
            auditPassedInBatch,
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
        batchInFlightRef.current = false;
        setRunAllBusy(false);
      }
    },
    [
      activeRunId,
      config,
      executeSingleStep,
      isDemoMode,
      removeStrategyRun,
      resolvedPool.priceUsd,
      resolvedSteps,
      runAllBusy,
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

    stepStatesRef.current = {};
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
    const raw = localizeGenUiTitle(
      isVi ? config.titleVi || config.titleEn : config.titleEn || config.titleVi,
      locale
    );
    if (/^(?:Quy trình|Flow)\s*·/i.test(raw)) return raw;
    return `${isVi ? "Quy trình" : "Flow"} · ${raw}`;
  }, [config.titleEn, config.titleVi, isVi, locale]);

  return (
    <div
      data-testid="execution-flow-panel"
      className="@container flex h-full min-h-0 w-full flex-col overflow-hidden bg-surface-1 text-zinc-100"
    >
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
                className={`nodrag nopan inline-flex h-full cursor-pointer items-center gap-1.5 rounded-[3px] px-2.5 transition-colors ${
                  execMode === "step-by-step"
                    ? "bg-[#f4f4f5] font-semibold text-[#09090b]"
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
                    ? "bg-[#f4f4f5] font-semibold text-[#09090b]"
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
              className="nodrag nopan inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-[var(--radius-control)] border border-border bg-surface-0 px-2.5 text-[11px] font-medium text-zinc-200 transition-colors hover:border-zinc-600 hover:text-zinc-50 disabled:cursor-not-allowed disabled:opacity-45"
            >
              {runAllBusy ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-zinc-300" aria-hidden="true" />
              ) : (
                <FlaskConical className="h-3.5 w-3.5 text-zinc-400" aria-hidden="true" />
              )}
              <span>{t("Chạy thử", "Dry run")}</span>
            </button>

            {execMode === "batch" && (
              <button
                type="button"
                data-testid="exec-run-batch-btn"
                disabled={
                  runAllBusy ||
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
                    : "bg-[#f4f4f5] text-[#09090b] hover:bg-[#ffffff] disabled:border disabled:border-border/50 disabled:bg-surface-1/60 disabled:text-zinc-500 disabled:opacity-45 disabled:hover:bg-surface-1/60"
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

            {(completedStepsCount > 0 ||
              activeRunId !== null ||
              Object.keys(stepStates).length > 0) && (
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

      {/* Honest Balance Guard Banner (covers BOTH wallet USDC & wallet non-USDC token steps; never nags after completion!) */}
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
                  const heldPart =
                    primaryTs.heldQty > 1e-6
                      ? `${formatAdaptiveQty(primaryTs.heldQty)} ${primaryTs.symbol} & $${formatExactUsdc(demoFundingCheck.availableUsdc)} USDC`
                      : `$${formatExactUsdc(demoFundingCheck.availableUsdc)} USDC`;
                  return t(
                    `Cần ${needsPart} · Hiện có ${heldPart} (thiếu $${formatExactUsdc(demoShortfallUsd)})`,
                    `Needs ${needsPart} · Available ${heldPart} (short $${formatExactUsdc(demoShortfallUsd)})`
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
              className="nodrag nopan inline-flex h-6 cursor-pointer items-center gap-1 rounded-[var(--radius-control)] bg-[#f4f4f5] px-2 text-[11px] font-semibold text-[#09090b] transition-colors hover:bg-[#ffffff]"
            >
              <PlusCircle className="h-3 w-3" aria-hidden="true" />
              <span>
                {t(
                  `Nạp lên $${suggestedTopUpTarget.toLocaleString("en-US")} USDC`,
                  `Top up to $${suggestedTopUpTarget.toLocaleString("en-US")} USDC`
                )}
              </span>
            </button>
            {scalableAvailableDemoUsd >= 10 && (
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
      {allStepsExecuted && (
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
              className="nodrag nopan inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface-0 px-2.5 text-[11px] font-medium text-zinc-200 hover:border-zinc-600 hover:text-zinc-50"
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
            state.status === "running" ||
            Boolean(state.executing || state.signing || state.simulating);
          const isAuditStep =
            step.protocol === "solana-audit" || step.actionKind === "audit";
          const isReserveStep =
            step.protocol === "reserve" || step.actionKind === "hold";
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
          const tokenQty = amtDisplay.tokenQty;
          const tokenUnit = amtDisplay.tokenUnit;
          const collateralUsd =
            live.collateralAmountUsd ?? step.collateralAmountUsd;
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
          const kaminoSupplyTargetLabel =
            step.outputSymbol.trim() &&
            step.outputSymbol.trim().toUpperCase() !==
              step.inputSymbol.trim().toUpperCase()
              ? step.outputSymbol.trim()
              : "Kamino Lend";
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
          const lpPrimarySym = lpUsesUpstreamJitoLst
            ? cleanLpBaseSymbol(upstreamEntry!.step.outputSymbol, "jitoSOL")
            : step.inputSymbol.trim().toUpperCase() === "USDC" &&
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
            isKaminoBorrowStep &&
            upstreamEntry?.step.protocol === "jito" &&
            typeof upstreamState?.response?.outAmountUi === "number" &&
            upstreamState.response.outAmountUi > 0
              ? upstreamState.response.outAmountUi
              : null;
          const upstreamStakeQty =
            isKaminoBorrowStep && upstreamEntry?.step.protocol === "jito"
              ? (upstreamEntry.live.tokenAmountUi ?? upstreamEntry.step.tokenAmountUi)
              : undefined;
          const upstreamStakeUnit =
            isKaminoBorrowStep && upstreamEntry?.step.protocol === "jito"
              ? (upstreamEntry.live.tokenAmountUnit ?? upstreamEntry.step.tokenAmountUnit ?? "SOL")
              : undefined;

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

          const receiptIsCompactPositive =
            state.status === "executed" || state.status === "ok";
          const receiptPillClass =
            state.status === "warn"
              ? "rounded-[3px] border border-amber-400/35 bg-amber-400/10 px-1.5 py-0.5 text-amber-300"
              : "rounded-[3px] border border-down/35 bg-down/10 px-1.5 py-0.5 text-down";
          const receiptPillLabel =
            state.status === "executed"
              ? isReserveStep
                ? t("Đã giữ dự phòng", "Reserved")
                : t("Đã thực thi", "Executed")
              : state.status === "ok"
                ? step.protocol === "jupiter"
                  ? t("Tuyến Jupiter hợp lệ", "Jupiter Route Verified")
                  : isAuditStep && res?.auditVerdict
                    ? t(
                        `Đạt ${res.auditVerdict.passedCount}/${res.auditVerdict.totalCount} tiêu chí`,
                        `Passed ${res.auditVerdict.passedCount}/${res.auditVerdict.totalCount}`
                      )
                    : isReserveStep
                      ? t("Dự phòng USDC", "USDC Reserve")
                      : t("Đã xác thực Mainnet", "Mainnet Verified")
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

          // Borrow-funded lp-prep steps (e.g. Step 4 Jupiter prep depending on Kamino borrow)
          // draw from borrowed credit, NOT from wallet USDC!
          const isBorrowFundedStep =
            step.fundingSource === "borrowed" ||
            (step.fundingSource === "lp-prep" &&
              Boolean(
                step.dependsOnStepId &&
                  resolvedSteps.some(
                    (e) =>
                      e.step.id === step.dependsOnStepId &&
                      isKaminoBorrowAction(e.step)
                  )
              ));

          const executedPrepUsdForThisLp = isLpStep
            ? resolvedSteps.reduce((acc, entry) => {
                if (
                  entry.step.feedsLpStepId === step.id &&
                  stepStates[entry.step.id]?.status === "executed"
                ) {
                  return acc + Math.max(0, entry.live.amountUsd);
                }
                return acc;
              }, 0)
            : 0;
          const requiredWalletUsdcForStep = isLpStep
            ? Math.max(0, live.amountUsd - executedPrepUsdForThisLp)
            : live.amountUsd;

          const isWalletUsdcSpendStep =
            !isAuditStep &&
            !isReserveStep &&
            step.actionKind !== "sell" &&
            !isUnstakeStep &&
            !isLpWithdrawStep &&
            !step.fundedByPriorSell &&
            step.fundingSource !== "prior-step" &&
            !isBorrowFundedStep &&
            !(step.actionKind === "stake" && step.inputMint !== USDC_MINT) &&
            !isKaminoBorrowStep &&
            (isLpStep ||
              step.inputMint === USDC_MINT ||
              isStableSymbol(step.inputSymbol)) &&
            requiredWalletUsdcForStep >= 1;

          // Step-by-step mode uses per-step balance check for BOTH wallet USDC AND wallet non-USDC token steps
          const stepShortfallUsd =
            isDemoMode && state.status !== "executed" && isWalletUsdcSpendStep
              ? computeUsdcShortfall(
                  requiredWalletUsdcForStep,
                  cleanAvailableDemoUsdc
                )
              : 0;
          const stepTokenShortfall =
            isDemoMode && state.status !== "executed"
              ? (demoFundingCheck.tokenShortfalls.find(
                  (ts) => ts.stepId === step.id
                ) ?? null)
              : null;
          const stepTokenInsufficient = Boolean(
            stepTokenShortfall &&
              stepTokenShortfall.requiredUsd >
                stepTokenShortfall.heldUsd + cleanAvailableDemoUsdc + 0.01
          );
          const stepInsufficientBalance =
            stepShortfallUsd > 0.01 || stepTokenInsufficient;

          const upstreamIsIndependentWalletBranch =
            step.fundingSource === "wallet" &&
            upstreamEntry !== null &&
            upstreamEntry.step.feedsLpStepId !== step.id &&
            !step.fundedByPriorSell &&
            !(
              upstreamEntry.step.outputMint &&
              (step.inputMint === upstreamEntry.step.outputMint ||
                step.outputMint === upstreamEntry.step.outputMint)
            ) &&
            cleanLpBaseSymbol(upstreamEntry.step.outputSymbol, "").toUpperCase() !==
              cleanLpBaseSymbol(step.inputSymbol, "").toUpperCase();

          // Strict DAG Per-Step Dependency Gating
          const stepLockReason = ((): string | null => {
            if (state.status === "executed") return null;

            // 1. MANDATORY Step 1 Safety Gate Lock:
            // Whenever the pipeline has an active upstream solana-audit step that is NOT executed,
            // EVERY downstream step stays hard-disabled!
            if (!isAuditStep) {
              const upstreamAuditIdx = resolvedSteps.findIndex(
                (e, idx) =>
                  idx < stepIdx &&
                  (e.step.protocol === "solana-audit" || e.step.actionKind === "audit")
              );
              if (upstreamAuditIdx >= 0) {
                const auditStatus =
                  stepStates[resolvedSteps[upstreamAuditIdx].step.id]?.status;
                if (auditStatus === "blocked" && !allowDangerOverride) {
                  return t(
                    `Bước ${upstreamAuditIdx + 1} đã chặn an toàn — hãy mở khóa trước`,
                    `Step ${upstreamAuditIdx + 1} safety blocked — unlock first`
                  );
                }
                if (auditStatus !== "executed") {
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

            // 2. Explicit dependsOnStepId not yet executed (skip false locks on independent wallet branches)
            if (
              upstreamStepIdx >= 0 &&
              upstreamEntry &&
              !upstreamIsIndependentWalletBranch &&
              stepStates[upstreamEntry.step.id]?.status !== "executed"
            ) {
              return t(
                `Hoàn tất Bước ${upstreamStepIdx + 1} trước`,
                `Complete Step ${upstreamStepIdx + 1} first`
              );
            }

            // 3. Any active step with feedsLpStepId === step.id not yet executed
            const pendingPrepIdx = resolvedSteps.findIndex(
              (e) =>
                e.step.feedsLpStepId === step.id &&
                stepStates[e.step.id]?.status !== "executed"
            );
            if (pendingPrepIdx >= 0) {
              return t(
                `Hoàn tất Bước ${pendingPrepIdx + 1} trước`,
                `Complete Step ${pendingPrepIdx + 1} first`
              );
            }

            // 4. fundedByPriorSell and no prior sell is executed
            if (step.fundedByPriorSell) {
              const priorSells = resolvedSteps
                .map((e, idx) => ({ e, idx }))
                .filter(
                  ({ e, idx }) => idx < stepIdx && e.step.actionKind === "sell"
                );
              if (
                priorSells.length > 0 &&
                !priorSells.some(
                  ({ e }) => stepStates[e.step.id]?.status === "executed"
                )
              ) {
                return t(
                  `Hoàn tất Bước ${priorSells[0].idx + 1} trước`,
                  `Complete Step ${priorSells[0].idx + 1} first`
                );
              }
            }

            // 5. Borrow-funded step while Kamino borrow step is not yet executed
            if (isBorrowFundedStep) {
              const borrowIdx = resolvedSteps.findIndex((e) =>
                isKaminoBorrowAction(e.step)
              );
              if (
                borrowIdx >= 0 &&
                borrowIdx !== stepIdx &&
                stepStates[resolvedSteps[borrowIdx].step.id]?.status !== "executed"
              ) {
                return t(
                  `Hoàn tất Bước ${borrowIdx + 1} trước`,
                  `Complete Step ${borrowIdx + 1} first`
                );
              }
            }

            // 6. Demo mode sell step when Demo wallet does not hold the token
            if (isDemoMode && step.actionKind === "sell") {
              const heldPos = step.inputMint
                ? paperWallet.positions[step.inputMint]
                : undefined;
              if (!heldPos || heldPos.amount <= 1e-8) {
                const priorBuyIdx = resolvedSteps.findIndex(
                  (e, idx) =>
                    idx < stepIdx &&
                    e.step.actionKind === "buy" &&
                    e.step.outputMint === step.inputMint &&
                    stepStates[e.step.id]?.status !== "executed"
                );
                if (priorBuyIdx >= 0) {
                  return t(
                    `Hoàn tất Bước ${priorBuyIdx + 1} trước`,
                    `Complete Step ${priorBuyIdx + 1} first`
                  );
                }
                return t(
                  `Chưa có ${step.inputSymbol} trong Ví Demo`,
                  `No ${step.inputSymbol} held in Demo wallet`
                );
              }
            }

            return null;
          })();

          const stepShortfallReason = ((): string | null => {
            if (stepLockReason || !stepInsufficientBalance) return null;
            if (stepTokenInsufficient && stepTokenShortfall) {
              const missingQty = Math.max(
                0,
                stepTokenShortfall.requiredQty - stepTokenShortfall.heldQty
              );
              const missingUsdRounded = Math.round(
                stepTokenShortfall.shortfallUsd
              ).toLocaleString("en-US");
              return t(
                `Thiếu ${formatAdaptiveQty(missingQty)} ${stepTokenShortfall.symbol} (~$${missingUsdRounded})`,
                `Need ${formatAdaptiveQty(missingQty)} more ${stepTokenShortfall.symbol} (~$${missingUsdRounded})`
              );
            }
            return t(
              `Thiếu $${formatExactUsdc(stepShortfallUsd)} USDC`,
              `Need $${formatExactUsdc(stepShortfallUsd)} more USDC`
            );
          })();
          const effectiveLockReason = stepLockReason ?? stepShortfallReason;

          const amtRoundedStr = amtDisplay.usdRoundedStr;
          const stepExecButtonLabel = (() => {
            if (amtDisplay.isZero) {
              return t("Bỏ qua ($0)", "Skip ($0)");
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
              return t("Chạy lại", "Run again");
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
              : state.status === "blocked" || state.status === "error"
                ? "border-down/50 bg-down/12 text-down"
                : isRunning
                  ? "border-[#f4f4f5] bg-[#f4f4f5] text-[#09090b]"
                  : isActiveNext && !effectiveLockReason
                    ? "border-[#f4f4f5] bg-[#f4f4f5] text-[#09090b]"
                    : isActiveNext && stepShortfallReason
                      ? "border-amber-400/50 bg-amber-400/10 text-amber-300"
                      : "border-border bg-surface-2 text-zinc-500";

          // Executed card: clean neutral obsidian (NO green border/background wash!)
          const cardSurfaceClass =
            state.status === "executed"
              ? "border-border bg-surface-0/60"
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
                ? "bg-[#f4f4f5] font-semibold text-[#09090b] hover:bg-[#ffffff]"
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

          const subtitleText = isVi ? step.subtitleVi : step.subtitleEn;

          const showExternalLink =
            isExternalRealStep &&
            state.status === "executed" &&
            !state.signError &&
            !state.error;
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
                  label: isVi ? step.titleVi : step.titleEn,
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
                      title: isVi ? step.titleVi : step.titleEn,
                      inputSymbol: step.inputSymbol,
                      outputSymbol: step.outputSymbol,
                      amountUsd: live.amountUsd,
                    }
                  ).slice(0, 1100),
                }
              : null;

          const stepCardSection = (
            <section
              className={`min-w-0 flex-1 rounded-[var(--radius-panel)] border px-3 py-2.5 transition-all ${cardSurfaceClass}`}
            >
                  {/* Row 1: Action Title, Badges & Subtitle | Right Scan Metric */}
                  <div className="flex flex-col gap-1.5 @[600px]:flex-row @[600px]:items-start @[600px]:justify-between @[600px]:gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
                        <h3 className="text-[13px] font-semibold text-zinc-100">
                          {isVi ? step.titleVi : step.titleEn}
                        </h3>
                        <span className="text-xs font-normal text-zinc-500">
                          · {PROTOCOL_SHORT_BADGE_LABELS[step.protocol]}
                        </span>
                      </div>
                      {subtitleText && (
                        <p className="mt-0.5 text-[11px] leading-snug text-zinc-400">
                          {subtitleText}
                        </p>
                      )}
                    </div>

                    {/* Right Scan Metric: Audit / Supply / Dual-Leg Borrow / 2-Asset LP / Token-Native / Swap */}
                    <div className="min-w-0 max-w-full text-left font-mono tabular-nums @[600px]:shrink-0 @[600px]:text-right">
                      <div className="flex flex-wrap items-baseline justify-start gap-x-1.5 gap-y-0.5 text-xs font-semibold text-zinc-100 @[600px]:justify-end">
                        {isAuditStep ? (
                          <span className="text-zinc-200">
                            {t("Kiểm tra Mint & Pool", "Mint & Pool Audit")} ·{" "}
                            <span className="text-zinc-100">{step.outputSymbol}</span>
                          </span>
                        ) : isReserveStep ? (
                          <span>
                            ${amtRoundedStr}{" "}
                            <span className="text-zinc-400">
                              {step.outputSymbol || "USDC"}
                            </span>
                          </span>
                        ) : isKaminoSupplyStep ? (
                          <>
                            <span>{amtDisplay.metricPrimaryText}</span>
                            <span className="text-zinc-400">
                              {amtDisplay.metricUsdApproxText
                                ? `${amtDisplay.metricUsdApproxText} · `
                                : ""}
                              {step.inputSymbol} → {kaminoSupplyTargetLabel}
                            </span>
                          </>
                        ) : isKaminoBorrowStep &&
                          collateralUsd !== undefined &&
                          collateralUsd > 0 ? (
                          <>
                            <span className="text-zinc-300">
                              {t("Thế chấp", "Collateral")}{" "}
                              {upstreamJitoOutUi !== null
                                ? `~${upstreamJitoOutUi.toLocaleString("en-US", { maximumFractionDigits: 3 })} ${collateralSym} (~$${Math.round(collateralUsd).toLocaleString("en-US")})`
                                : upstreamStakeQty && upstreamStakeQty > 0
                                  ? `~$${Math.round(collateralUsd).toLocaleString("en-US")} ${collateralSym} (${isVi ? `từ ${upstreamStakeQty.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${upstreamStakeUnit}` : `from ${upstreamStakeQty.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${upstreamStakeUnit}`})`
                                  : tokenQty !== null && tokenQty > 0 && tokenUnit
                                    ? `${tokenQty.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${tokenUnit} (~$${Math.round(collateralUsd).toLocaleString("en-US")})`
                                    : `~$${Math.round(collateralUsd).toLocaleString("en-US")} ${collateralSym}`}
                            </span>
                            <span className="whitespace-nowrap text-zinc-100">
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
                        ) : amtDisplay.isTokenNative ? (
                          <>
                            <span>{amtDisplay.metricPrimaryText}</span>
                            <span className="text-zinc-400">
                              {amtDisplay.metricUsdApproxText
                                ? `${amtDisplay.metricUsdApproxText} · `
                                : "· "}
                              {step.inputSymbol} → {safeOutSymbol}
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
                        disabled={
                          isRunning ||
                          runAllBusy ||
                          stepInsufficientBalance ||
                          Boolean(stepLockReason)
                        }
                        title={
                          stepLockReason ??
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
                              <RotateCcw className="h-3 w-3" aria-hidden="true" />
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
                                      resolveSafePoolAddressForMint(
                                        step.actionKind === "sell"
                                          ? step.inputMint
                                          : step.outputMint,
                                        step.poolAddress
                                      ) ?? "",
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
                            className="inline-flex items-center gap-1 font-mono text-[10.5px] font-medium text-zinc-300"
                          >
                            <CheckCircle2
                              className="h-3 w-3 shrink-0 text-up"
                              aria-hidden="true"
                            />
                            <span>{receiptPillLabel}</span>
                          </span>
                        ) : (
                          <span
                            data-testid={`exec-step-status-${displayNum}`}
                            className={`inline-flex items-center font-mono text-[10.5px] font-semibold ${receiptPillClass}`}
                          >
                            {receiptPillLabel}
                          </span>
                        )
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
                                  className="rounded-[3px] border border-border bg-surface-2 px-1.5 py-0.5 font-mono text-zinc-300"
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
                      <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-zinc-400" aria-hidden="true" />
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

                  {/* Residual Idle Capital Note (accurately labels idle SOL vs idle USDC in wallet) */}
                  {lpResidualBorrowedUsd > 0 && (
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

                  {/* Actionable Error / Warning / Mainnet Tx Link Banner (zero redundant green slop on clean executed cards!) */}
                  {showExecutionBanner && (
                    <div
                      role={hasBannerAlertOrError ? "alert" : "status"}
                      className={`mt-1.5 flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border px-2.5 py-1 text-[11px] ${
                        state.signError || state.status === "blocked"
                          ? "border-down/30 bg-down/10 text-red-200"
                          : state.error || effectiveWarning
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
                      {showExternalLink && (
                        <a
                          href={res?.deepLinkUrl || step.deepLinkUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          data-testid={`exec-step-open-proto-${displayNum}`}
                          className="inline-flex shrink-0 items-center gap-1 rounded-[3px] border border-border bg-surface-2 px-2 py-0.5 font-medium text-zinc-100 transition-colors hover:bg-surface-3"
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
          );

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
