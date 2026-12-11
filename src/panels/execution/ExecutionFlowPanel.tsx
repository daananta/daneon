"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
  resolveLiveStepMetrics,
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
  executePaperAssetSwap,
  executePaperBuy,
  executePaperSell,
  type PaperPosition,
  type PaperTradeRecord,
  type PaperWalletState,
} from "@/lib/paper-wallet";
import {
  DEMO_KAMINO_COLLATERAL_PREFIX,
  DEMO_KAMINO_DEBT_PREFIX,
  DEMO_KAMINO_SUPPLY_PREFIX,
  DEMO_LP_PREFIX,
  isSyntheticDemoDefiMint,
} from "@/lib/portfolio-analytics";
import {
  computeClmmDepositPreview,
  PROTOCOL_PROGRAM_IDS,
  type ExecutionProtocol,
  type ProtocolSimulateResponse,
} from "@/lib/protocol-simulate";
import type {
  BuiltProtocolTransaction,
  ProtocolTxResponse,
} from "@/lib/protocol-tx/types";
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
  | "submitted"
  | "executed"
  | "blocked"
  | "error";

type ExtendedProtocolSimulateResponse = ProtocolSimulateResponse & {
  signerBalanceLimited?: boolean;
  targetProgramInvoked?: boolean;
  error?: string | null;
  errSummary?: string | null;
  rpcErr?: unknown;
  outAmountRaw?: string | null;
  outAmount?: string | null;
  inputDecimals?: number | null;
  outputDecimals?: number | null;
};

type SolanaInjectedProviderWithSign = SolanaInjectedProvider & {
  signTransaction?: (
    tx: VersionedTransaction
  ) => Promise<VersionedTransaction | Uint8Array>;
};

interface StepRunState {
  status: StepRunStatus;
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
const DEMO_BALANCE_TOLERANCE = 0.02;
const PAPER_DUST_EPSILON = 1e-8;
const MAX_PAPER_TRADES = 100;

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

function findDemoSpotPosition(
  wallet: PaperWalletState,
  mint: string | undefined,
  symbol: string | undefined
): PaperPosition | undefined {
  if (mint && !isSyntheticDemoDefiMint(mint) && wallet.positions[mint]) {
    const direct = wallet.positions[mint];
    if (direct && direct.amount > PAPER_DUST_EPSILON) return direct;
  }
  const symUpper = cleanLpBaseSymbol(symbol, "").toUpperCase();
  if (!symUpper) return undefined;
  return Object.values(wallet.positions).find((p) => {
    if (!p || p.amount <= PAPER_DUST_EPSILON || isSyntheticDemoDefiMint(p.mint)) {
      return false;
    }
    const pSym = p.symbol.trim().toUpperCase();
    if (pSym === symUpper) return true;
    if ((symUpper === "SOL" || symUpper === "WSOL") && p.mint === SOL_MINT) {
      return true;
    }
    if (symUpper === "JITOSOL" && p.mint === JITOSOL_SOLANA_MINT) {
      return true;
    }
    return false;
  });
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

function makePaperDefiTradeId(side: "buy" | "sell"): string {
  return `paper_${side}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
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
    if (
      (rec.protocol === "kamino" && isKaminoBorrowAction(specStep)) ||
      (isExternalManualExecutionStep(specStep) &&
        isStableSymbol(specStep.outputSymbol))
    ) {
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

/**
 * Detects when LLM-authored `rangeLowFormula`/`rangeHighFormula` emitted dollar
 * price bounds (`pa`, `pb`, e.g. `$51.23` / `$69.31` around SOL `$60.27`) instead
 * of percentage offsets, and converts them to true `%` offsets (`±15%`).
 */
export function normalizeLpRangePctBounds(params: {
  rangePct?: number;
  lowerRangePct?: number;
  upperRangePct?: number;
  lowerRangeFormula?: string;
  upperRangeFormula?: string;
  spotPriceUsd?: number;
  textHint?: string;
}): {
  rangePct?: number;
  lowerRangePct?: number;
  upperRangePct?: number;
} {
  let { rangePct, lowerRangePct, upperRangePct } = params;
  const spot = params.spotPriceUsd;

  if (
    lowerRangePct !== undefined &&
    upperRangePct !== undefined &&
    Number.isFinite(lowerRangePct) &&
    Number.isFinite(upperRangePct) &&
    lowerRangePct > 0 &&
    upperRangePct > 0
  ) {
    if (
      typeof spot === "number" &&
      Number.isFinite(spot) &&
      spot > 0 &&
      lowerRangePct < spot &&
      upperRangePct > spot
    ) {
      const formulaText = `${params.lowerRangeFormula ?? ""} ${params.upperRangeFormula ?? ""}`;
      const formulaExplicitlyPrice =
        /\b(?:pa|pb|priceLow|priceHigh|lowerPrice|upperPrice|minPrice|maxPrice|pLower|pUpper|pMin|pMax|rangeLowPrice|rangeHighPrice)\b|(?:spotPrice|entryPrice|currentPrice|price)\s*\*/i.test(
          formulaText
        );
      const formulaExplicitlyPct =
        !formulaExplicitlyPrice &&
        /\b(?:pct|percent|rangePct|rangeMinPct|rangeMaxPct|lowerRangePct|upperRangePct|rangeLowPct|rangeHighPct)\b/i.test(
          formulaText
        );
      const impossibleLowerPct = lowerRangePct >= 95;
      const convLow = ((spot - lowerRangePct) / spot) * 100;
      const convHigh = ((upperRangePct - spot) / spot) * 100;

      const textHint = params.textHint ?? "";
      const symPctMatch = textHint.match(/±\s*(\d+(?:\.\d+)?)\s*%/);
      const asymPctMatch = textHint.match(
        /-\s*(\d+(?:\.\d+)?)\s*%\s*(?:\/|to|đến|~|-)\s*\+?\s*(\d+(?:\.\d+)?)\s*%/i
      );
      const textHintMatchesConverted = Boolean(
        (symPctMatch &&
          Math.abs(Number(symPctMatch[1]) - convLow) <= 2.5 &&
          Math.abs(Number(symPctMatch[1]) - lowerRangePct) > 4) ||
          (asymPctMatch &&
            Math.abs(Number(asymPctMatch[1]) - convLow) <= 2.5 &&
            Math.abs(Number(asymPctMatch[2]) - convHigh) <= 2.5 &&
            Math.abs(Number(asymPctMatch[1]) - lowerRangePct) > 4)
      );
      const hasFractionalBound =
        Math.abs(lowerRangePct - Math.round(lowerRangePct)) > 0.01 ||
        Math.abs(upperRangePct - Math.round(upperRangePct)) > 0.01;
      const arithmeticMidMatchesSpot =
        !formulaExplicitlyPct &&
        lowerRangePct > 15 &&
        spot > 15 &&
        hasFractionalBound &&
        Math.abs((lowerRangePct + upperRangePct) / 2 - spot) / spot <= 0.015;
      const geometricMidMatchesSpot =
        !formulaExplicitlyPct &&
        lowerRangePct > 15 &&
        spot > 15 &&
        hasFractionalBound &&
        Math.abs(Math.sqrt(lowerRangePct * upperRangePct) - spot) / spot <= 0.015;

      if (
        formulaExplicitlyPrice ||
        impossibleLowerPct ||
        (!formulaExplicitlyPct &&
          (textHintMatchesConverted ||
            arithmeticMidMatchesSpot ||
            geometricMidMatchesSpot))
      ) {
        lowerRangePct = Math.max(0.5, Math.round(convLow * 10) / 10);
        upperRangePct = Math.max(0.5, Math.round(convHigh * 10) / 10);
        rangePct = Math.round(((lowerRangePct + upperRangePct) / 2) * 10) / 10;
      }
    } else if (
      lowerRangePct >= 100 &&
      typeof rangePct === "number" &&
      Number.isFinite(rangePct) &&
      rangePct > 0 &&
      rangePct < 95
    ) {
      lowerRangePct = rangePct;
      upperRangePct = rangePct;
    }
  }

  return { rangePct, lowerRangePct, upperRangePct };
}

/**
 * Separates USD collateral notional from token-quantity collateral values so UI
 * NEVER renders a dollar sign on a token quantity (e.g. NEVER `~$100 jitoSOL`
 * when collateral is `100 jitoSOL` worth `~$6,027`).
 */
export function normalizeCollateralAmount(params: {
  rawCollateralVal?: number;
  collateralAmountFormula?: string;
  collateralSymbol: string;
  borrowAmountUsd: number;
  spotPriceUsd: number;
  upstreamStakeQty?: number;
  upstreamStakeUsd?: number;
  stepTokenQty?: number | null;
}): {
  collateralUsd: number | undefined;
  collateralTokenQty: number | null;
} {
  const raw = params.rawCollateralVal;
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) {
    return { collateralUsd: undefined, collateralTokenQty: null };
  }
  const sym = cleanLpBaseSymbol(params.collateralSymbol, "SOL");
  if (isStableSymbol(sym)) {
    return { collateralUsd: raw, collateralTokenQty: null };
  }

  const formula = params.collateralAmountFormula ?? "";
  const formulaLooksTokenQty =
    Boolean(formula) &&
    !/usd|usdc|dollar|notional|value|capital|budget|price|\*/i.test(formula) &&
    /(?:qty|tokens?|units?|shares?|staked|collat(?:eral)?(?:Sol|Qty|Amount)?|\bsol\b|jitosol|msol|Sol$)/i.test(
      formula
    );
  const matchesUpstreamQty =
    typeof params.upstreamStakeQty === "number" &&
    params.upstreamStakeQty > 0 &&
    Math.abs(raw - params.upstreamStakeQty) / params.upstreamStakeQty <= 0.15 &&
    (params.spotPriceUsd > 2 ||
      (params.borrowAmountUsd > 0 && raw <= params.borrowAmountUsd));
  const matchesStepTokenQty =
    typeof params.stepTokenQty === "number" &&
    params.stepTokenQty > 0 &&
    Math.abs(raw - params.stepTokenQty) / params.stepTokenQty <= 0.15 &&
    (params.spotPriceUsd > 2 ||
      (params.borrowAmountUsd > 0 && raw <= params.borrowAmountUsd));
  const ltvImpossibleAsUsd =
    params.spotPriceUsd > 2 &&
    params.borrowAmountUsd > 0 &&
    raw < params.borrowAmountUsd &&
    raw * params.spotPriceUsd > params.borrowAmountUsd * 1.05;

  if (
    formulaLooksTokenQty ||
    matchesUpstreamQty ||
    matchesStepTokenQty ||
    ltvImpossibleAsUsd
  ) {
    const tokenQty = Math.round(raw * 10_000) / 10_000;
    let usdVal: number | undefined;
    if (
      matchesUpstreamQty &&
      typeof params.upstreamStakeUsd === "number" &&
      Number.isFinite(params.upstreamStakeUsd) &&
      params.upstreamStakeUsd > 0
    ) {
      usdVal = Math.round(params.upstreamStakeUsd * 100) / 100;
    } else if (
      Number.isFinite(params.spotPriceUsd) &&
      params.spotPriceUsd > 0
    ) {
      usdVal = Math.round(raw * params.spotPriceUsd * 100) / 100;
    }
    return { collateralUsd: usdVal, collateralTokenQty: tokenQty };
  }

  return { collateralUsd: raw, collateralTokenQty: null };
}

/**
 * Resolves the canonical LP pair symbols (e.g. `SOL` + `USDC`), preventing
 * degenerate `USDC/USDC` pairs when LLM-generated steps set both inputs to `USDC`.
 */
export function resolveLpDisplayPairSymbols(params: {
  inputSymbol?: string;
  secondaryInputSymbol?: string;
  outputSymbol?: string;
  fallbackBaseSymbol?: string;
  upstreamBaseSymbol?: string;
}): { primarySym: string; secondarySym: string } {
  const cleanPart = (raw?: string) =>
    (raw ?? "")
      .trim()
      .replace(/\s+(?:LP|DLMM|CLMM|WHIRLPOOL)$/i, "")
      .trim();

  const outRaw = cleanPart(params.outputSymbol);
  const slashParts = outRaw.includes("/")
    ? outRaw
        .split("/")
        .map((p) => cleanPart(p))
        .filter(Boolean)
    : [];

  const upBase = cleanPart(params.upstreamBaseSymbol);
  const inSym = cleanLpBaseSymbol(params.inputSymbol, "");
  const secSym = cleanLpBaseSymbol(params.secondaryInputSymbol, "");
  const fbBase = cleanLpBaseSymbol(params.fallbackBaseSymbol, "SOL");

  let primarySym = "";
  let secondarySym = "";

  if (
    slashParts.length >= 2 &&
    slashParts[0].toUpperCase() !== slashParts[1].toUpperCase()
  ) {
    primarySym =
      upBase && !isStableSymbol(upBase) && isStableSymbol(slashParts[0])
        ? upBase
        : slashParts[0];
    secondarySym = slashParts[1];
  } else {
    if (upBase && !isStableSymbol(upBase)) {
      primarySym = upBase;
    } else if (inSym && !isStableSymbol(inSym)) {
      primarySym = inSym;
    } else if (outRaw && !outRaw.includes("/") && !isStableSymbol(outRaw)) {
      primarySym = outRaw;
    } else if (fbBase && !isStableSymbol(fbBase)) {
      primarySym = fbBase;
    } else {
      primarySym = "SOL";
    }

    if (secSym && secSym.toUpperCase() !== primarySym.toUpperCase()) {
      secondarySym = secSym;
    } else if (
      inSym &&
      isStableSymbol(inSym) &&
      inSym.toUpperCase() !== primarySym.toUpperCase()
    ) {
      secondarySym = inSym;
    } else {
      secondarySym = primarySym.toUpperCase() === "USDC" ? "SOL" : "USDC";
    }
  }

  if (primarySym.toUpperCase() === secondarySym.toUpperCase()) {
    primarySym = !isStableSymbol(fbBase) ? fbBase : "SOL";
    secondarySym = primarySym.toUpperCase() === "USDC" ? "SOL" : "USDC";
  }

  return { primarySym, secondarySym };
}

/**
 * Replaces degenerate identical LP pair text (e.g. `Add USDC/USDC LP` or
 * `USDC + USDC`) with the resolved base/quote pair (e.g. `SOL/USDC` / `SOL + USDC`).
 */
export function sanitizeDuplicateLpPairText(
  text: string,
  primarySym: string,
  secondarySym: string
): string {
  if (!text || primarySym.toUpperCase() === secondarySym.toUpperCase()) {
    return text;
  }
  return text.replace(
    /\b([A-Za-z0-9]+)\s*([/+])\s*\1\b/gi,
    (_m, _dup: string, sep: string) =>
      sep === "+" ? `${primarySym} + ${secondarySym}` : `${primarySym}/${secondarySym}`
  );
}

/**
 * Formats a concise, informative summary for the `handleSimulateAll` toast
 * that surfaces exact step numbers, titles, and short reasons for every warned
 * or failed step without ever dropping `errCount` or `warnCount`.
 */
export function buildSimulateAllToastDescription(params: {
  totalSteps: number;
  okCount: number;
  warnCount: number;
  errCount: number;
  warnedDetails: ReadonlyArray<string>;
  errorDetails: ReadonlyArray<string>;
  latestSlot: number | null;
  totalCu: number;
  isVi: boolean;
}): string {
  const {
    totalSteps,
    okCount,
    warnCount,
    errCount,
    warnedDetails,
    errorDetails,
    latestSlot,
    totalCu,
    isVi,
  } = params;
  const passWord = isVi ? "đạt" : "PASS";
  const parts: string[] = [];

  if (errorDetails.length > 0) {
    parts.push(...errorDetails.slice(0, 2));
    if (errorDetails.length > 2) {
      parts.push(
        isVi
          ? `+${errorDetails.length - 2} lỗi khác`
          : `+${errorDetails.length - 2} more errors`
      );
    }
  }
  if (warnedDetails.length > 0) {
    parts.push(...warnedDetails.slice(0, 2));
    if (warnedDetails.length > 2) {
      parts.push(
        isVi
          ? `+${warnedDetails.length - 2} lưu ý khác`
          : `+${warnedDetails.length - 2} more notices`
      );
    }
  }
  if (errCount > 0) {
    parts.push(
      isVi ? `${errCount} lỗi` : `${errCount} error${errCount > 1 ? "s" : ""}`
    );
  }
  if (warnCount > 0) {
    parts.push(
      isVi
        ? `${warnCount} lưu ý`
        : `${warnCount} notice${warnCount > 1 ? "s" : ""}`
    );
  }
  parts.push(`${okCount}/${totalSteps} ${passWord}`);
  if (latestSlot !== null) {
    parts.push(`Slot #${latestSlot.toLocaleString("en-US")}`);
  }
  if (totalCu > 0) {
    parts.push(`${totalCu.toLocaleString("en-US")} CU`);
  }
  return parts.join(" · ");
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
    if (isExternalManualExecutionStep(nextStep)) {
      return isVi
        ? `Nhánh ngoài app · Thực thi trên ${nextStep.deepLinkLabel || "dApp"}`
        : `External dApp · Execute on ${nextStep.deepLinkLabel || "dApp"}`;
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

  // Edge 1: Safety Audit Gate -> Next Step
  if (edgeKind === "safety-gate" || currStep.protocol === "solana-audit") {
    const passed =
      currState.status === "executed" || currState.status === "ok";
    if (nextDisplay.isTokenNative && nextDisplay.tokenQty && nextDisplay.tokenUnit) {
      const qtyStr = nextDisplay.ctaAmountText;
      return passed
        ? isVi
          ? `Sẵn sàng · ${qtyStr}`
          : `Ready · ${qtyStr}`
        : isVi
          ? `Kiểm tra → ${qtyStr}`
          : `Check → ${qtyStr}`;
    }
    return passed
      ? isVi
        ? "Sẵn sàng"
        : "Ready"
      : isVi
        ? `Kiểm tra → Bước ${nextDisplayNum}`
        : `Check → Step ${nextDisplayNum}`;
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
  const requestWalletRefresh = useWorkbenchStore((s) => s.requestWalletRefresh);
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

  const bestPoolBySymbol = useMemo(() => {
    const map = new Map<string, SolanaPool>();
    const consider = (p: SolanaPool | null | undefined) => {
      if (!p || !p.baseSymbol || !(p.priceUsd > 0)) return;
      const key = p.baseSymbol.trim().toUpperCase();
      if (!key) return;
      const cur = map.get(key);
      const pSusp = Boolean(p.suspiciousFlags && p.suspiciousFlags.length > 0);
      const curSusp = Boolean(cur?.suspiciousFlags && cur.suspiciousFlags.length > 0);
      if (
        !cur ||
        (curSusp && !pSusp) ||
        (curSusp === pSusp && (p.reserveUsd ?? 0) > (cur.reserveUsd ?? 0))
      ) {
        map.set(key, p);
      }
    };
    for (const p of allStorePools) consider(p);
    const marketSnap = linkedGenUiNode?.genUiApp?.strategySource?.market;
    if (marketSnap?.primaryPool && typeof marketSnap.primaryPool === "object") {
      consider(marketSnap.primaryPool as SolanaPool);
    }
    if (Array.isArray(marketSnap?.pools)) {
      for (const raw of marketSnap.pools) {
        if (raw && typeof raw === "object") consider(raw as SolanaPool);
      }
    }
    consider(resolvedPool);
    return map;
  }, [allStorePools, linkedGenUiNode?.genUiApp?.strategySource?.market, resolvedPool]);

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

  const executionScopeKey = useMemo(
    () => buildExecutionScopeKey(config),
    [config]
  );

  const initialMatchedRun = useMemo(
    () =>
      findMatchingStrategyRun(useWorkbenchStore.getState().strategyRuns, config),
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
  const initialBorrowedUsdc = useMemo(
    () => computeRemainingBorrowedUsdcCredit(initialMatchedRun, config.steps),
    [initialMatchedRun, config.steps]
  );
  const borrowedUsdcCreditRef = useRef<number>(initialBorrowedUsdc);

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
      config
    );
    activeRunRef.current = freshMatch;
    setActiveRunId(freshMatch?.id ?? null);
    const hydrated = buildHydratedStepStatesFromRun(freshMatch, config.steps);
    stepStatesRef.current = hydrated;
    setStepStates(hydrated);
    setBatchHaltedReason(null);
    setGraphToggleOverride(null);
    setGraphExpanded(false);
    setHoveredStepId(null);
    setFocusedStepId(null);
    borrowedUsdcCreditRef.current = computeRemainingBorrowedUsdcCredit(
      freshMatch,
      config.steps
    );
  }, [config, executionScopeKey]);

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

  const allResolvedSteps = useMemo(() => {
    const rawEntries = config.steps.map((step) => ({
      step,
      live: resolveLiveStepMetrics(step, linkedGenUiNode, resolvedPool),
    }));

    const lookupSpotUsd = (mint?: string, sym?: string): number => {
      if (mint === USDC_MINT || isStableSymbol(sym)) return 1;
      if (mint && mint === resolvedPool.baseMint && resolvedPool.priceUsd > 0) {
        return resolvedPool.priceUsd;
      }
      if (mint) {
        const matched = bestPoolByMint.get(mint);
        if (matched && matched.priceUsd > 0) return matched.priceUsd;
      }
      const symUpper = cleanLpBaseSymbol(sym, "").toUpperCase();
      if (symUpper === "SOL" || symUpper === "WSOL") {
        const solPool = bestPoolByMint.get(SOL_MINT);
        if (solPool && solPool.priceUsd > 0) return solPool.priceUsd;
      }
      if (symUpper === "JITOSOL") {
        const jitoPool = bestPoolByMint.get(JITOSOL_SOLANA_MINT);
        if (jitoPool && jitoPool.priceUsd > 0) return jitoPool.priceUsd;
        const solPool = bestPoolByMint.get(SOL_MINT);
        if (solPool && solPool.priceUsd > 0) return solPool.priceUsd * 1.15;
      }
      return resolvedPool.priceUsd > 0 ? resolvedPool.priceUsd : 0;
    };

    const byId = new Map(rawEntries.map((e) => [e.step.id, e]));

    return rawEntries.map((entry) => {
      const { step, live } = entry;
      let nextLive = live;

      const isLp =
        step.actionKind === "lp-deposit" || step.actionKind === "lp-withdraw";
      if (isLp) {
        const upstream = step.dependsOnStepId
          ? byId.get(step.dependsOnStepId)
          : undefined;
        const prepSwap = rawEntries.find(
          (e) => e.step.feedsLpStepId === step.id && e.step.protocol === "jupiter"
        );
        const upstreamBase =
          upstream?.step.protocol === "jito" &&
          upstream.step.actionKind !== "unstake" &&
          !prepSwap
            ? upstream.step.outputSymbol
            : prepSwap?.step.outputSymbol;
        const { primarySym, secondarySym } = resolveLpDisplayPairSymbols({
          inputSymbol: step.inputSymbol,
          secondaryInputSymbol: step.secondaryInputSymbol,
          outputSymbol: step.outputSymbol,
          fallbackBaseSymbol: config.baseSymbol || resolvedPool.baseSymbol,
          upstreamBaseSymbol: upstreamBase,
        });
        const baseSpot = lookupSpotUsd(
          step.outputMint !== USDC_MINT ? step.outputMint : step.inputMint,
          primarySym
        );
        const normRange = normalizeLpRangePctBounds({
          rangePct: live.rangePct ?? step.rangePct,
          lowerRangePct: live.lowerRangePct ?? step.lowerRangePct,
          upperRangePct: live.upperRangePct ?? step.upperRangePct,
          lowerRangeFormula: step.lowerRangeFormula,
          upperRangeFormula: step.upperRangeFormula,
          spotPriceUsd: baseSpot,
          textHint: `${live.titleEn ?? step.titleEn} ${live.subtitleEn ?? step.subtitleEn} ${live.titleVi ?? step.titleVi} ${live.subtitleVi ?? step.subtitleVi}`,
        });
        const cleanTitleVi = sanitizeDuplicateLpPairText(
          live.titleVi ?? step.titleVi,
          primarySym,
          secondarySym
        );
        const cleanTitleEn = sanitizeDuplicateLpPairText(
          live.titleEn ?? step.titleEn,
          primarySym,
          secondarySym
        );
        const cleanSubVi = sanitizeDuplicateLpPairText(
          live.subtitleVi ?? step.subtitleVi,
          primarySym,
          secondarySym
        );
        const cleanSubEn = sanitizeDuplicateLpPairText(
          live.subtitleEn ?? step.subtitleEn,
          primarySym,
          secondarySym
        );
        nextLive = {
          ...nextLive,
          ...(normRange.rangePct !== undefined
            ? { rangePct: normRange.rangePct }
            : {}),
          ...(normRange.lowerRangePct !== undefined
            ? { lowerRangePct: normRange.lowerRangePct }
            : {}),
          ...(normRange.upperRangePct !== undefined
            ? { upperRangePct: normRange.upperRangePct }
            : {}),
          ...(cleanTitleVi !== step.titleVi ? { titleVi: cleanTitleVi } : {}),
          ...(cleanTitleEn !== step.titleEn ? { titleEn: cleanTitleEn } : {}),
          ...(cleanSubVi !== step.subtitleVi ? { subtitleVi: cleanSubVi } : {}),
          ...(cleanSubEn !== step.subtitleEn ? { subtitleEn: cleanSubEn } : {}),
        };
      }

      if (isKaminoBorrowAction(step) || isExternalManualExecutionStep(step)) {
        const rawCollat = live.collateralAmountUsd ?? step.collateralAmountUsd;
        if (rawCollat !== undefined && rawCollat > 0) {
          const upstream = step.dependsOnStepId
            ? byId.get(step.dependsOnStepId)
            : undefined;
          const collatSym =
            live.collateralSymbol ?? step.collateralSymbol ?? step.inputSymbol;
          const collatSpot = lookupSpotUsd(step.inputMint, collatSym);
          const normCollat = normalizeCollateralAmount({
            rawCollateralVal: rawCollat,
            collateralAmountFormula: step.collateralAmountFormula,
            collateralSymbol: collatSym,
            borrowAmountUsd: live.amountUsd,
            spotPriceUsd: collatSpot,
            upstreamStakeQty:
              upstream?.step.protocol === "jito"
                ? (upstream.live.tokenAmountUi ?? upstream.step.tokenAmountUi)
                : undefined,
            upstreamStakeUsd:
              upstream?.step.protocol === "jito"
                ? upstream.live.amountUsd
                : undefined,
            stepTokenQty: live.tokenAmountUi ?? step.tokenAmountUi ?? null,
          });
          if (normCollat.collateralTokenQty !== null) {
            nextLive = {
              ...nextLive,
              collateralAmountUsd: normCollat.collateralUsd ?? 0,
              ...(live.tokenAmountUi && live.tokenAmountUi > 0
                ? {}
                : {
                    tokenAmountUi: normCollat.collateralTokenQty,
                    tokenAmountUnit:
                      live.tokenAmountUnit ?? step.tokenAmountUnit ?? collatSym,
                  }),
            };
          } else if (
            normCollat.collateralUsd !== undefined &&
            normCollat.collateralUsd !== live.collateralAmountUsd
          ) {
            nextLive = {
              ...nextLive,
              collateralAmountUsd: normCollat.collateralUsd,
            };
          }
        }
      }

      return { step, live: nextLive };
    });
  }, [
    bestPoolByMint,
    config.baseSymbol,
    config.steps,
    linkedGenUiNode,
    resolvedPool,
  ]);

  const resolvedSteps = useMemo(
    () => allResolvedSteps.filter((entry) => entry.live.active),
    [allResolvedSteps]
  );
  const hiddenZeroStepsCount = allResolvedSteps.length - resolvedSteps.length;

  const anySyncedFromGenUi = resolvedSteps.some(
    (entry) => entry.live.syncedFromGenUi
  );

  const liveExecutionEdges = useMemo(
    () => resolveLiveExecutionEdges(config.edges, linkedGenUiNode, resolvedPool),
    [config.edges, linkedGenUiNode, resolvedPool]
  );

  const flowGraph = useMemo(
    () => buildExecutionFlowGraph(resolvedSteps, liveExecutionEdges, locale),
    [resolvedSteps, liveExecutionEdges, locale]
  );

  const canShowFlowGraph = flowGraph.nodes.length >= 2;
  const showFlowGraph =
    canShowFlowGraph && (graphToggleOverride ?? flowGraph.topology !== "linear");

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
  const isDemoMode = tradingMode === "demo";
  const mintDecimalsCacheRef = useRef<Map<string, number>>(new Map());

  const resolveSpotPriceUsd = useCallback(
    (
      mint: string | undefined,
      symbol: string | undefined,
      heldPos?: PaperPosition
    ): number => {
      if (mint === USDC_MINT || isStableSymbol(symbol)) return 1;
      if (mint && mint === resolvedPool.baseMint && resolvedPool.priceUsd > 0) {
        return resolvedPool.priceUsd;
      }
      if (mint) {
        const matched = bestPoolByMint.get(mint);
        if (matched && matched.priceUsd > 0) return matched.priceUsd;
      }
      const symUpper = cleanLpBaseSymbol(symbol, "").toUpperCase();
      if (symUpper === "SOL" || symUpper === "WSOL") {
        const solPool = bestPoolByMint.get(SOL_MINT);
        if (solPool && solPool.priceUsd > 0) return solPool.priceUsd;
        if (resolvedPool.baseMint === SOL_MINT && resolvedPool.priceUsd > 0) {
          return resolvedPool.priceUsd;
        }
      }
      if (symUpper === "JITOSOL") {
        const jitoPool = bestPoolByMint.get(JITOSOL_SOLANA_MINT);
        if (jitoPool && jitoPool.priceUsd > 0) return jitoPool.priceUsd;
      }
      if (symUpper) {
        const bySym = bestPoolBySymbol.get(symUpper);
        if (bySym && bySym.priceUsd > 0) return bySym.priceUsd;
      }
      if (heldPos && heldPos.lastPriceUsd > 0) return heldPos.lastPriceUsd;
      if (heldPos && heldPos.avgEntryPriceUsd > 0) return heldPos.avgEntryPriceUsd;
      return 0;
    },
    [bestPoolByMint, bestPoolBySymbol, resolvedPool.baseMint, resolvedPool.priceUsd]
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
        const heldPos = findDemoSpotPosition(
          walletSnap,
          step.inputMint,
          step.inputSymbol
        );
        if (!heldPos || heldPos.amount <= PAPER_DUST_EPSILON) {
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
        overrideCollateralAmountUsd?: number;
        preserveExecutedStatus?: boolean;
      }
    ): Promise<{
      status: StepRunStatus;
      response?: ExtendedProtocolSimulateResponse;
      error?: string;
    }> => {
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

      if (isExternalManualExecutionStep(step)) {
        const externalLabel =
          step.deepLinkLabel && step.deepLinkLabel !== "USDC"
            ? step.deepLinkLabel
            : /\bdrift\b/i.test(
                  `${step.titleVi} ${step.titleEn} ${step.subtitleVi} ${step.subtitleEn} ${step.deepLinkUrl}`
                )
              ? "Drift"
              : "Marginfi";
        const warnVi = `Mở trực tiếp trên ${externalLabel} để thực thi; DaNeon hiện hỗ trợ ký trực tiếp với Kamino Lend.`;
        const warnEn = `Open ${externalLabel} directly to execute; DaNeon currently supports direct signing with Kamino Lend.`;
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
      isDemoMode,
      resolvedPool.address,
      resolvedPool.baseMint,
      resolvedPool.quoteMint,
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
      submitted?: boolean;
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
          ? `Bước thủ công ngoài app trên ${externalLabel} (mô phỏng hướng dẫn) — Mở trực tiếp trên ${externalLabel} để thực thi; DaNeon hiện hỗ trợ ký trực tiếp với Kamino Lend.`
          : `Mở trực tiếp trên ${externalLabel} để thực thi; DaNeon hiện hỗ trợ ký trực tiếp với Kamino Lend.`;
        const msgEn = isDemoMode
          ? `External manual step on ${externalLabel} (advisory preview) — Open ${externalLabel} directly to execute; DaNeon currently supports direct signing with Kamino Lend.`
          : `Open ${externalLabel} directly to execute; DaNeon currently supports direct signing with Kamino Lend.`;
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
        stepStatesRef.current = { ...stepStatesRef.current, [step.id]: manualState };
        setStepStates((prev) => ({
          ...prev,
          [step.id]: manualState,
        }));
        persistStepUpdateToRun(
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
        );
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
        overrideCollateralAmountUsd: options?.overrideCollateralAmountUsd,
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
          error: t("Xác minh thất bại", "Verification failed"),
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
          simExt.ok === false ||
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
          persistStepUpdateToRun(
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
        const isDanger = sim.response.auditVerdict?.level === "danger";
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

        const auditLevel = sim.response.auditVerdict?.level ?? "safe";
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
            const heldPos = findDemoSpotPosition(
              latestWallet,
              stepInputMint,
              step.inputSymbol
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
          // NEVER fake a "$0 executed" or partial-fill success when Demo wallet holds less than 98% of required tokens!
          if (isSellLeg) {
            const sellSym = cleanLpBaseSymbol(step.inputSymbol, "SOL");
            const heldPos = findDemoSpotPosition(
              latestWallet,
              stepInputMint,
              step.inputSymbol
            );
            const availToken = heldPos?.amount ?? 0;
            const unitPx = resolveSpotPriceUsd(
              heldPos?.mint ?? stepInputMint,
              sellSym,
              heldPos
            );
            const requiredToken =
              hasTokenQty && stepTokenQty
                ? stepTokenQty
                : typeof sim.response.inAmountUi === "number" &&
                    sim.response.inAmountUi > 0
                  ? sim.response.inAmountUi
                  : unitPx > 0
                    ? effectiveUsd / unitPx
                    : heldPos && heldPos.avgEntryPriceUsd > 0
                      ? effectiveUsd / heldPos.avgEntryPriceUsd
                      : 0;

            if (!heldPos || availToken <= PAPER_DUST_EPSILON) {
              const noteVi = `Chưa nắm giữ ${sellSym} trong Ví Demo — hãy hoàn tất bước mua trước khi bán.`;
              const noteEn = `No ${sellSym} held in Demo Wallet — complete the buy step before selling.`;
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

            if (
              requiredToken > PAPER_DUST_EPSILON &&
              availToken < requiredToken * (1 - DEMO_BALANCE_TOLERANCE)
            ) {
              const missingToken = Math.max(0, requiredToken - availToken);
              const noteVi = `Thiếu ${formatAdaptiveQty(missingToken)} ${sellSym} trong Ví Demo (cần ${formatAdaptiveQty(requiredToken)}, hiện có ${formatAdaptiveQty(availToken)} ${sellSym}).`;
              const noteEn = `Need ${formatAdaptiveQty(missingToken)} more ${sellSym} in Demo Wallet (need ${formatAdaptiveQty(requiredToken)}, held ${formatAdaptiveQty(availToken)} ${sellSym}).`;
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

            const simInQty = requiredToken;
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
              mint: heldPos.mint,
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

          // Because Demo Kamino Borrow now honestly credits borrowed USDC directly into
          // `paperWallet.usdcBalance` (with an offsetting Kamino Debt entry), borrowed-funded
          // swaps execute real `executePaperBuy` on `paperWallet` so downstream CLMM LP steps
          // actually hold the swapped base token (SOL) + paired USDC in `paperWallet`!
          if (isFundedByBorrowedLeg) {
            if (latestWallet.usdcBalance + 0.01 < effectiveUsd) {
              const msg = t(
                `Số dư USDC khả dụng trong Ví Demo ($${formatExactUsdc(latestWallet.usdcBalance)} USDC) không đủ cho bước đổi $${formatExactUsdc(effectiveUsd)} USDC từ vốn vay Kamino.`,
                `Available Demo USDC ($${formatExactUsdc(latestWallet.usdcBalance)}) is insufficient for this $${formatExactUsdc(effectiveUsd)} swap from borrowed funds.`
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

      // Protocol C (Demo Mode — AFTER real BPF CPI simulation passed above):
      // Enforce STRICT Demo balance checks AND honest `paperWallet` ledger updates for
      // Kamino (borrow / supply / repay) and CLMM LP (Orca / Raydium / Meteora)!
      const protoLabel = PROTOCOL_DISPLAY_LABELS[step.protocol];
      const protoShort = PROTOCOL_SHORT_BADGE_LABELS[step.protocol];
      const isKaminoSupplyStep = step.actionKind === "kamino-supply";
      const isKaminoRepayStep = step.actionKind === "kamino-repay";
      const isKaminoBorrowStep = isKaminoBorrowAction(step);
      const isLpDepositStep =
        (step.protocol === "orca" ||
          step.protocol === "raydium" ||
          step.protocol === "meteora") &&
        step.actionKind !== "lp-withdraw";
      const isLpWithdrawStep = step.actionKind === "lp-withdraw";
      const nowIso = new Date().toISOString();

      const failDemoBalance = (msg: string) => {
        setStepStates((prev) => ({
          ...prev,
          [step.id]: {
            ...(prev[step.id] ?? { status: "warn" }),
            status: "warn",
            executing: false,
            simulating: false,
            response: sim.response,
            error: msg,
          },
        }));
        return { ok: false as const, status: "warn" as const, response: sim.response, error: msg };
      };

      // 1) Demo Kamino Supply: deduct USDC or spot token and record `defi:kamino-supply:<mint>`
      if (isDemoMode && isKaminoSupplyStep) {
        const latestWallet = useWorkbenchStore.getState().paperWallet;
        const supplyIsStable =
          step.inputMint === USDC_MINT || isStableSymbol(step.inputSymbol);
        if (supplyIsStable) {
          if (effectiveUsd > latestWallet.usdcBalance + 0.01) {
            const missingUsd = computeUsdcShortfall(effectiveUsd, latestWallet.usdcBalance);
            return failDemoBalance(
              t(
                `Thiếu $${formatExactUsdc(missingUsd)} USDC trong Ví Demo để gửi Kamino Lend (cần $${formatExactUsdc(effectiveUsd)}, hiện có $${formatExactUsdc(latestWallet.usdcBalance)} USDC).`,
                `Short $${formatExactUsdc(missingUsd)} USDC in Demo wallet for Kamino Supply (need $${formatExactUsdc(effectiveUsd)}, held $${formatExactUsdc(latestWallet.usdcBalance)} USDC).`
              )
            );
          }
          const actualSupplyUsd = roundToCents(
            Math.min(effectiveUsd, latestWallet.usdcBalance)
          );
          const supplyKey = `${DEMO_KAMINO_SUPPLY_PREFIX}${USDC_MINT}`;
          const existingSupply = latestWallet.positions[supplyKey];
          const nextAmount = Number(((existingSupply?.amount ?? 0) + actualSupplyUsd).toFixed(4));
          const nextCost = Number(((existingSupply?.costBasisUsd ?? 0) + actualSupplyUsd).toFixed(4));
          const supplyTrade: PaperTradeRecord = {
            id: makePaperDefiTradeId("buy"),
            side: "buy",
            mint: supplyKey,
            symbol: "kUSDC (Kamino)",
            inAmountUi: actualSupplyUsd,
            inSymbol: "USDC",
            outAmountUi: actualSupplyUsd,
            outSymbol: "kUSDC (Kamino)",
            effectivePriceUsd: 1,
            notionalUsd: actualSupplyUsd,
            priceImpactPct: 0,
            routeLabels: ["Kamino Lend"],
            mainnetSlot: sim.response.slot,
            unitsConsumed: sim.response.unitsConsumed,
            timestamp: nowIso,
          };
          setPaperWallet({
            ...latestWallet,
            usdcBalance: roundToCents(Math.max(0, latestWallet.usdcBalance - actualSupplyUsd)),
            positions: {
              ...latestWallet.positions,
              [supplyKey]: {
                mint: supplyKey,
                symbol: "kUSDC (Kamino)",
                poolAddress: "",
                decimals: 6,
                amount: nextAmount,
                avgEntryPriceUsd: 1,
                costBasisUsd: nextCost,
                lastPriceUsd: 1,
                updatedAt: nowIso,
              },
            },
            trades: [supplyTrade, ...latestWallet.trades].slice(0, MAX_PAPER_TRADES),
          });
        } else {
          const supplySym = cleanLpBaseSymbol(step.inputSymbol, "SOL");
          const heldPos = findDemoSpotPosition(latestWallet, step.inputMint, supplySym);
          const heldQty = heldPos?.amount ?? 0;
          const unitPx = resolveSpotPriceUsd(
            heldPos?.mint ?? step.inputMint,
            supplySym,
            heldPos
          );
          const requiredQty =
            hasTokenQty && stepTokenQty
              ? stepTokenQty
              : unitPx > 0
                ? effectiveUsd / unitPx
                : 0;
          if (
            !heldPos ||
            heldQty <= PAPER_DUST_EPSILON ||
            (requiredQty > PAPER_DUST_EPSILON &&
              heldQty < requiredQty * (1 - DEMO_BALANCE_TOLERANCE))
          ) {
            const missingQty = Math.max(0, requiredQty - heldQty);
            return failDemoBalance(
              t(
                `Thiếu ${formatAdaptiveQty(missingQty)} ${supplySym} trong Ví Demo để gửi Kamino Lend (cần ${formatAdaptiveQty(requiredQty)}, hiện có ${formatAdaptiveQty(heldQty)} ${supplySym}).`,
                `Short ${formatAdaptiveQty(missingQty)} ${supplySym} in Demo wallet for Kamino Supply (need ${formatAdaptiveQty(requiredQty)}, held ${formatAdaptiveQty(heldQty)} ${supplySym}).`
              )
            );
          }
          const actualQty = Math.min(
            heldQty,
            requiredQty > PAPER_DUST_EPSILON ? requiredQty : heldQty
          );
          const frac = heldQty > 0 ? actualQty / heldQty : 1;
          const movedCost = Number((heldPos.costBasisUsd * frac).toFixed(4));
          const remQty = Number((heldQty - actualQty).toFixed(8));
          const nextPositions: Record<string, PaperPosition> = {
            ...latestWallet.positions,
          };
          if (remQty < PAPER_DUST_EPSILON) {
            delete nextPositions[heldPos.mint];
          } else {
            nextPositions[heldPos.mint] = {
              ...heldPos,
              amount: remQty,
              costBasisUsd: Number(Math.max(0, heldPos.costBasisUsd - movedCost).toFixed(4)),
              updatedAt: nowIso,
            };
          }
          const supplyKey = `${DEMO_KAMINO_SUPPLY_PREFIX}${heldPos.mint}`;
          const existingSupply = nextPositions[supplyKey];
          const nextSupplyAmt = Number(((existingSupply?.amount ?? 0) + actualQty).toFixed(8));
          const nextSupplyCost = Number(((existingSupply?.costBasisUsd ?? 0) + movedCost).toFixed(4));
          const finalUnitPx = unitPx > 0 ? unitPx : heldPos.lastPriceUsd;
          const supplyLabel = `k${heldPos.symbol} (Kamino)`;
          nextPositions[supplyKey] = {
            mint: supplyKey,
            symbol: supplyLabel,
            poolAddress: "",
            decimals: heldPos.decimals,
            amount: nextSupplyAmt,
            avgEntryPriceUsd: nextSupplyAmt > 0 ? nextSupplyCost / nextSupplyAmt : finalUnitPx,
            costBasisUsd: nextSupplyCost,
            lastPriceUsd: finalUnitPx,
            updatedAt: nowIso,
          };
          const supplyTrade: PaperTradeRecord = {
            id: makePaperDefiTradeId("buy"),
            side: "buy",
            mint: supplyKey,
            symbol: supplyLabel,
            inAmountUi: Number(actualQty.toFixed(6)),
            inSymbol: heldPos.symbol,
            outAmountUi: Number(actualQty.toFixed(6)),
            outSymbol: supplyLabel,
            effectivePriceUsd: finalUnitPx,
            notionalUsd: roundToCents(actualQty * finalUnitPx) || effectiveUsd,
            priceImpactPct: 0,
            routeLabels: ["Kamino Lend"],
            mainnetSlot: sim.response.slot,
            unitsConsumed: sim.response.unitsConsumed,
            timestamp: nowIso,
          };
          setPaperWallet({
            ...latestWallet,
            positions: nextPositions,
            trades: [supplyTrade, ...latestWallet.trades].slice(0, MAX_PAPER_TRADES),
          });
        }
      }

      // 2) Demo Kamino Borrow: verify real held collateral in `paperWallet`, lock it into
      // `defi:kamino-collateral:<mint>`, credit borrowed USDC into `paperWallet.usdcBalance`,
      // and record `defi:kamino-debt:<USDC_MINT>` so total equity & PnL stay 100% honest!
      if (isDemoMode && isKaminoBorrowStep) {
        const latestWallet = useWorkbenchStore.getState().paperWallet;
        const collatSym = cleanLpBaseSymbol(
          live.collateralSymbol ?? step.collateralSymbol ?? step.inputSymbol,
          "jitoSOL"
        );
        const collatIsStable =
          step.inputMint === USDC_MINT || isStableSymbol(collatSym);
        const reqCollatUsd =
          options?.overrideCollateralAmountUsd ??
          live.collateralAmountUsd ??
          step.collateralAmountUsd ??
          (effectiveUsd > 0 ? effectiveUsd * 2 : 0);
        const nextPositions: Record<string, PaperPosition> = {
          ...latestWallet.positions,
        };
        let nextUsdcBalance = latestWallet.usdcBalance;
        let lockedInQtyForLog = 0;
        let lockedInSymForLog = collatSym;

        if (collatIsStable) {
          if (reqCollatUsd > latestWallet.usdcBalance * (1 + DEMO_BALANCE_TOLERANCE) + 0.01) {
            const missingUsd = computeUsdcShortfall(reqCollatUsd, latestWallet.usdcBalance);
            return failDemoBalance(
              t(
                `Thiếu $${formatExactUsdc(missingUsd)} USDC trong Ví Demo để thế chấp Kamino Lend.`,
                `Short $${formatExactUsdc(missingUsd)} USDC in Demo wallet for Kamino collateral.`
              )
            );
          }
          const actualLockUsd = roundToCents(Math.min(reqCollatUsd, latestWallet.usdcBalance));
          nextUsdcBalance = roundToCents(Math.max(0, nextUsdcBalance - actualLockUsd));
          const collatKey = `${DEMO_KAMINO_COLLATERAL_PREFIX}${USDC_MINT}`;
          const existingCollat = nextPositions[collatKey];
          const nextCollatAmt = Number(((existingCollat?.amount ?? 0) + actualLockUsd).toFixed(4));
          nextPositions[collatKey] = {
            mint: collatKey,
            symbol: "USDC (Kamino Collat)",
            poolAddress: "",
            decimals: 6,
            amount: nextCollatAmt,
            avgEntryPriceUsd: 1,
            costBasisUsd: nextCollatAmt,
            lastPriceUsd: 1,
            updatedAt: nowIso,
          };
          lockedInQtyForLog = actualLockUsd;
          lockedInSymForLog = "USDC";
        } else {
          const collatMint =
            step.inputMint && step.inputMint !== USDC_MINT
              ? step.inputMint
              : collatSym.toUpperCase() === "JITOSOL"
                ? JITOSOL_SOLANA_MINT
                : collatSym.toUpperCase() === "SOL" || collatSym.toUpperCase() === "WSOL"
                  ? SOL_MINT
                  : "";
          const heldPos = findDemoSpotPosition(latestWallet, collatMint, collatSym);
          const heldQty = heldPos?.amount ?? 0;
          const unitPx = resolveSpotPriceUsd(
            heldPos?.mint ?? collatMint,
            collatSym,
            heldPos
          );
          const tokenUnitMatchesCollat =
            Boolean(step.tokenAmountUnit) &&
            cleanLpBaseSymbol(step.tokenAmountUnit, "").toUpperCase() ===
              collatSym.toUpperCase();
          const requiredQty =
            hasTokenQty && stepTokenQty && tokenUnitMatchesCollat
              ? stepTokenQty
              : reqCollatUsd > 0 && unitPx > 0
                ? reqCollatUsd / unitPx
                : hasTokenQty && stepTokenQty
                  ? stepTokenQty
                  : 0;
          const heldUsd = roundToCents(heldQty * unitPx);
          const enoughByQty =
            requiredQty > PAPER_DUST_EPSILON
              ? heldQty >= requiredQty * (1 - DEMO_BALANCE_TOLERANCE)
              : heldQty > PAPER_DUST_EPSILON;
          const enoughByUsd =
            reqCollatUsd > 0.01 && unitPx > 0
              ? heldUsd >= reqCollatUsd * (1 - DEMO_BALANCE_TOLERANCE)
              : false;

          if (!heldPos || heldQty <= PAPER_DUST_EPSILON || (!enoughByQty && !enoughByUsd)) {
            const missingQty = Math.max(0, requiredQty - heldQty);
            const missingUsd = computeUsdcShortfall(reqCollatUsd, heldUsd);
            return failDemoBalance(
              missingQty > PAPER_DUST_EPSILON
                ? t(
                    `Thiếu ${formatAdaptiveQty(missingQty)} ${collatSym} (~$${formatExactUsdc(missingUsd)}) trong Ví Demo để thế chấp Kamino (cần ${formatAdaptiveQty(requiredQty)}, hiện có ${formatAdaptiveQty(heldQty)} ${collatSym}).`,
                    `Short ${formatAdaptiveQty(missingQty)} ${collatSym} (~$${formatExactUsdc(missingUsd)}) in Demo wallet for Kamino collateral (need ${formatAdaptiveQty(requiredQty)}, held ${formatAdaptiveQty(heldQty)} ${collatSym}).`
                  )
                : t(
                    `Thiếu $${formatExactUsdc(missingUsd)} ${collatSym} trong Ví Demo để thế chấp Kamino Lend.`,
                    `Short $${formatExactUsdc(missingUsd)} of ${collatSym} in Demo wallet for Kamino collateral.`
                  )
            );
          }

          const actualLockQty = Math.min(
            heldQty,
            requiredQty > PAPER_DUST_EPSILON ? requiredQty : heldQty
          );
          const lockFrac = heldQty > 0 ? actualLockQty / heldQty : 1;
          const lockedCostBasis = Number((heldPos.costBasisUsd * lockFrac).toFixed(4));
          const remSpotQty = Number((heldQty - actualLockQty).toFixed(8));
          if (remSpotQty < PAPER_DUST_EPSILON) {
            delete nextPositions[heldPos.mint];
          } else {
            nextPositions[heldPos.mint] = {
              ...heldPos,
              amount: remSpotQty,
              costBasisUsd: Number(
                Math.max(0, heldPos.costBasisUsd - lockedCostBasis).toFixed(4)
              ),
              updatedAt: nowIso,
            };
          }

          const collatKey = `${DEMO_KAMINO_COLLATERAL_PREFIX}${heldPos.mint}`;
          const existingCollat = nextPositions[collatKey];
          const nextCollatAmt = Number(
            ((existingCollat?.amount ?? 0) + actualLockQty).toFixed(8)
          );
          const nextCollatCost = Number(
            ((existingCollat?.costBasisUsd ?? 0) + lockedCostBasis).toFixed(4)
          );
          const lockedPx = unitPx > 0 ? unitPx : heldPos.lastPriceUsd;
          nextPositions[collatKey] = {
            mint: collatKey,
            symbol: `${heldPos.symbol} (Kamino Collat)`,
            poolAddress: "",
            decimals: heldPos.decimals,
            amount: nextCollatAmt,
            avgEntryPriceUsd: nextCollatAmt > 0 ? nextCollatCost / nextCollatAmt : lockedPx,
            costBasisUsd: nextCollatCost,
            lastPriceUsd: lockedPx,
            updatedAt: nowIso,
          };
          lockedInQtyForLog = actualLockQty;
          lockedInSymForLog = heldPos.symbol;
        }

        // Credit borrowed USDC to spendable Demo balance & record offsetting liability
        const borrowUsdc = roundToCents(effectiveUsd);
        nextUsdcBalance = roundToCents(nextUsdcBalance + borrowUsdc);
        const debtKey = `${DEMO_KAMINO_DEBT_PREFIX}${USDC_MINT}`;
        const existingDebt = nextPositions[debtKey];
        const nextDebtAmt = roundToCents((existingDebt?.amount ?? 0) + borrowUsdc);
        nextPositions[debtKey] = {
          mint: debtKey,
          symbol: "Kamino USDC Debt",
          poolAddress: "",
          decimals: 6,
          amount: nextDebtAmt,
          avgEntryPriceUsd: -1,
          costBasisUsd: -nextDebtAmt,
          lastPriceUsd: -1,
          updatedAt: nowIso,
        };
        const borrowTrade: PaperTradeRecord = {
          id: makePaperDefiTradeId("buy"),
          side: "buy",
          mint: USDC_MINT,
          symbol: "USDC",
          inAmountUi: Number(lockedInQtyForLog.toFixed(6)),
          inSymbol: lockedInSymForLog,
          outAmountUi: borrowUsdc,
          outSymbol: "USDC (Kamino Borrow)",
          effectivePriceUsd: 1,
          notionalUsd: borrowUsdc,
          priceImpactPct: 0,
          routeLabels: ["Kamino Lend"],
          mainnetSlot: sim.response.slot,
          unitsConsumed: sim.response.unitsConsumed,
          timestamp: nowIso,
        };
        setPaperWallet({
          ...latestWallet,
          usdcBalance: nextUsdcBalance,
          positions: nextPositions,
          trades: [borrowTrade, ...latestWallet.trades].slice(0, MAX_PAPER_TRADES),
        });
        borrowedUsdcCreditRef.current =
          Math.round((borrowedUsdcCreditRef.current + borrowUsdc) * 100) / 100;
      }

      // 3) Demo Kamino Repay: deduct USDC, reduce debt & proportionally release collateral to spot
      if (isDemoMode && isKaminoRepayStep) {
        const latestWallet = useWorkbenchStore.getState().paperWallet;
        if (effectiveUsd > latestWallet.usdcBalance + 0.01) {
          const missingUsd = computeUsdcShortfall(effectiveUsd, latestWallet.usdcBalance);
          return failDemoBalance(
            t(
              `Thiếu $${formatExactUsdc(missingUsd)} USDC trong Ví Demo để trả nợ Kamino Lend.`,
              `Short $${formatExactUsdc(missingUsd)} USDC in Demo wallet to repay Kamino Lend.`
            )
          );
        }
        const debtKey = `${DEMO_KAMINO_DEBT_PREFIX}${USDC_MINT}`;
        const existingDebt = latestWallet.positions[debtKey];
        const repayUsd = roundToCents(
          Math.min(
            effectiveUsd,
            latestWallet.usdcBalance,
            existingDebt?.amount ?? effectiveUsd
          )
        );
        const nextPositions: Record<string, PaperPosition> = {
          ...latestWallet.positions,
        };
        let releaseFraction = 0;
        if (existingDebt && existingDebt.amount > 0.01) {
          releaseFraction = Math.min(1, repayUsd / existingDebt.amount);
          const remDebt = roundToCents(existingDebt.amount - repayUsd);
          if (remDebt < 0.01) {
            delete nextPositions[debtKey];
          } else {
            nextPositions[debtKey] = {
              ...existingDebt,
              amount: remDebt,
              costBasisUsd: -remDebt,
              updatedAt: nowIso,
            };
          }
        }
        // Release proportional collateral back into spot holdings
        let releasedUsdcCollateral = 0;
        if (releaseFraction > 0) {
          for (const [k, pos] of Object.entries(latestWallet.positions)) {
            if (!k.startsWith(DEMO_KAMINO_COLLATERAL_PREFIX)) continue;
            const origMint = k.slice(DEMO_KAMINO_COLLATERAL_PREFIX.length);
            const relQty = Number((pos.amount * releaseFraction).toFixed(8));
            const relCost = Number((pos.costBasisUsd * releaseFraction).toFixed(4));
            const remCollatQty = Number((pos.amount - relQty).toFixed(8));
            if (remCollatQty < PAPER_DUST_EPSILON) {
              delete nextPositions[k];
            } else {
              nextPositions[k] = {
                ...pos,
                amount: remCollatQty,
                costBasisUsd: Number(Math.max(0, pos.costBasisUsd - relCost).toFixed(4)),
                updatedAt: nowIso,
              };
            }
            if (origMint === USDC_MINT) {
              releasedUsdcCollateral += relQty;
              continue;
            }
            const curSpot = nextPositions[origMint];
            const cleanSym = pos.symbol.replace(/\s*\(Kamino Collat\)\s*$/i, "").trim() || "TOKEN";
            const nextSpotAmt = Number(((curSpot?.amount ?? 0) + relQty).toFixed(8));
            const nextSpotCost = Number(((curSpot?.costBasisUsd ?? 0) + relCost).toFixed(4));
            nextPositions[origMint] = {
              mint: origMint,
              symbol: curSpot?.symbol || cleanSym,
              poolAddress:
                curSpot?.poolAddress || resolveSafePoolAddressForMint(origMint) || "",
              decimals: pos.decimals,
              amount: nextSpotAmt,
              avgEntryPriceUsd:
                nextSpotAmt > 0 ? nextSpotCost / nextSpotAmt : pos.lastPriceUsd,
              costBasisUsd: nextSpotCost,
              lastPriceUsd: pos.lastPriceUsd,
              updatedAt: nowIso,
            };
          }
        }
        setPaperWallet({
          ...latestWallet,
          usdcBalance: roundToCents(
            Math.max(0, latestWallet.usdcBalance - repayUsd + releasedUsdcCollateral)
          ),
          positions: nextPositions,
        });
      }

      // 4) Demo CLMM LP Deposit (Orca / Raydium / Meteora):
      // Verify Demo `paperWallet` ACTUALLY holds sufficient base token + USDC (2% quote tolerance),
      // deduct BOTH legs from `paperWallet`, and record an LP position entry so double-spending is impossible!
      if (isDemoMode && isLpDepositStep) {
        const latestWallet = useWorkbenchStore.getState().paperWallet;
        const prepStepForThisLp = resolvedSteps.find(
          (e) => e.step.feedsLpStepId === step.id && e.step.protocol === "jupiter"
        )?.step;
        const upstreamJitoForThisLp =
          step.fundingSource === "prior-step" &&
          step.dependsOnStepId &&
          !prepStepForThisLp
            ? resolvedSteps.find(
                (e) =>
                  e.step.id === step.dependsOnStepId &&
                  e.step.protocol === "jito" &&
                  e.step.actionKind !== "unstake"
              )?.step
            : undefined;
        const lpBaseMint = upstreamJitoForThisLp?.outputMint
          ? upstreamJitoForThisLp.outputMint
          : prepStepForThisLp?.outputMint && prepStepForThisLp.outputMint !== USDC_MINT
            ? prepStepForThisLp.outputMint
            : step.outputMint && step.outputMint !== USDC_MINT
              ? step.outputMint
              : step.inputMint && step.inputMint !== USDC_MINT
                ? step.inputMint
                : config.baseMint || SOL_MINT;
        const lpBaseSym = cleanLpBaseSymbol(
          sim.response.lpDepositSplit?.baseSymbol ??
            upstreamJitoForThisLp?.outputSymbol ??
            prepStepForThisLp?.outputSymbol ??
            (step.inputSymbol.trim().toUpperCase() === "USDC" &&
            step.outputSymbol.trim().toUpperCase() !== "USDC"
              ? step.outputSymbol
              : step.inputSymbol),
          "SOL"
        );
        const lpQuoteSym =
          step.secondaryInputSymbol ||
          (step.outputSymbol.includes("/")
            ? step.outputSymbol.split("/")[1]?.trim() || "USDC"
            : "USDC");

        const heldBasePos = findDemoSpotPosition(latestWallet, lpBaseMint, lpBaseSym);
        const heldBaseQty = heldBasePos?.amount ?? 0;
        const heldUsdc = latestWallet.usdcBalance;
        const basePriceUsd = resolveSpotPriceUsd(
          heldBasePos?.mint ?? lpBaseMint,
          lpBaseSym,
          heldBasePos
        );

        let requiredBaseQty = sim.response.lpDepositSplit?.baseTokenAmount ?? 0;
        let requiredQuoteUsdc = sim.response.lpDepositSplit?.quoteUsdAmount ?? 0;
        if (requiredBaseQty <= PAPER_DUST_EPSILON && requiredQuoteUsdc <= 0.01) {
          const fallbackPreview = computeClmmDepositPreview(
            effectiveUsd,
            basePriceUsd > 0 ? basePriceUsd : 1,
            live.rangePct ?? step.rangePct ?? 15,
            lpBaseSym,
            {
              lowerRangePct: live.lowerRangePct ?? step.lowerRangePct,
              upperRangePct: live.upperRangePct ?? step.upperRangePct,
            }
          );
          requiredBaseQty = basePriceUsd > 0 ? fallbackPreview.baseTokenAmount : 0;
          requiredQuoteUsdc = fallbackPreview.quoteUsdAmount;
        }

        const baseShort =
          requiredBaseQty > PAPER_DUST_EPSILON &&
          heldBaseQty < requiredBaseQty * (1 - DEMO_BALANCE_TOLERANCE);
        const quoteShort =
          requiredQuoteUsdc > 0.01 &&
          heldUsdc < requiredQuoteUsdc * (1 - DEMO_BALANCE_TOLERANCE);

        if (baseShort || quoteShort) {
          const missingBaseQty = Math.max(0, requiredBaseQty - heldBaseQty);
          const missingQuoteUsd = computeUsdcShortfall(requiredQuoteUsdc, heldUsdc);
          const partsVi: string[] = [];
          const partsEn: string[] = [];
          if (baseShort) {
            partsVi.push(
              `${formatAdaptiveQty(missingBaseQty)} ${lpBaseSym} (cần ${formatAdaptiveQty(requiredBaseQty)}, có ${formatAdaptiveQty(heldBaseQty)})`
            );
            partsEn.push(
              `${formatAdaptiveQty(missingBaseQty)} ${lpBaseSym} (need ${formatAdaptiveQty(requiredBaseQty)}, held ${formatAdaptiveQty(heldBaseQty)})`
            );
          }
          if (quoteShort) {
            partsVi.push(
              `$${formatExactUsdc(missingQuoteUsd)} ${lpQuoteSym} (cần $${formatExactUsdc(requiredQuoteUsdc)}, có $${formatExactUsdc(heldUsdc)})`
            );
            partsEn.push(
              `$${formatExactUsdc(missingQuoteUsd)} ${lpQuoteSym} (need $${formatExactUsdc(requiredQuoteUsdc)}, held $${formatExactUsdc(heldUsdc)})`
            );
          }
          return failDemoBalance(
            isVi
              ? `Ví Demo thiếu ${partsVi.join(" & ")} để nạp LP ${protoShort}.`
              : `Demo wallet is short ${partsEn.join(" & ")} for ${protoShort} LP deposit.`
          );
        }

        const actualBaseDepositQty =
          requiredBaseQty > PAPER_DUST_EPSILON && heldBasePos
            ? Math.min(heldBasePos.amount, requiredBaseQty)
            : 0;
        const actualQuoteDepositUsd =
          requiredQuoteUsdc > 0.01
            ? roundToCents(Math.min(latestWallet.usdcBalance, requiredQuoteUsdc))
            : 0;

        const nextPositions: Record<string, PaperPosition> = {
          ...latestWallet.positions,
        };
        let movedBaseCostUsd = 0;
        let baseDepositValUsd = 0;
        if (actualBaseDepositQty > PAPER_DUST_EPSILON && heldBasePos) {
          const depFrac = heldBasePos.amount > 0 ? actualBaseDepositQty / heldBasePos.amount : 1;
          movedBaseCostUsd = Number((heldBasePos.costBasisUsd * depFrac).toFixed(4));
          const effBasePx = basePriceUsd > 0 ? basePriceUsd : heldBasePos.lastPriceUsd;
          baseDepositValUsd = roundToCents(actualBaseDepositQty * effBasePx);
          const remBaseQty = Number((heldBasePos.amount - actualBaseDepositQty).toFixed(8));
          if (remBaseQty < PAPER_DUST_EPSILON) {
            delete nextPositions[heldBasePos.mint];
          } else {
            nextPositions[heldBasePos.mint] = {
              ...heldBasePos,
              amount: remBaseQty,
              costBasisUsd: Number(
                Math.max(0, heldBasePos.costBasisUsd - movedBaseCostUsd).toFixed(4)
              ),
              updatedAt: nowIso,
            };
          }
        }

        const lpCostBasisUsd = Number((movedBaseCostUsd + actualQuoteDepositUsd).toFixed(4));
        const lpValueUsd =
          roundToCents(baseDepositValUsd + actualQuoteDepositUsd) || effectiveUsd;
        const lpKey = `${DEMO_LP_PREFIX}${step.protocol}:${heldBasePos?.mint ?? lpBaseMint}`;
        const lpSymbol = `${lpBaseSym}/${lpQuoteSym} LP (${protoShort})`;
        const existingLp = nextPositions[lpKey];
        const prevLpVal = existingLp ? existingLp.amount * existingLp.lastPriceUsd : 0;
        const nextLpCount = (existingLp?.amount ?? 0) + 1;
        const nextLpTotalVal = roundToCents(prevLpVal + lpValueUsd);
        const nextLpTotalCost = Number(
          ((existingLp?.costBasisUsd ?? 0) + lpCostBasisUsd).toFixed(4)
        );
        nextPositions[lpKey] = {
          mint: lpKey,
          symbol: lpSymbol,
          poolAddress:
            resolveSafePoolAddressForMint(heldBasePos?.mint ?? lpBaseMint, step.poolAddress) ??
            "",
          decimals: 6,
          amount: nextLpCount,
          avgEntryPriceUsd: nextLpCount > 0 ? nextLpTotalCost / nextLpCount : lpValueUsd,
          costBasisUsd: nextLpTotalCost,
          lastPriceUsd: nextLpCount > 0 ? nextLpTotalVal / nextLpCount : lpValueUsd,
          updatedAt: nowIso,
        };
        const lpTrade: PaperTradeRecord = {
          id: makePaperDefiTradeId("buy"),
          side: "buy",
          mint: lpKey,
          symbol: lpSymbol,
          inAmountUi: lpValueUsd,
          inSymbol: `${lpBaseSym}+${lpQuoteSym}`,
          outAmountUi: 1,
          outSymbol: lpSymbol,
          effectivePriceUsd: lpValueUsd,
          notionalUsd: lpValueUsd,
          priceImpactPct: sim.response.priceImpactPct ?? 0,
          routeLabels: [protoLabel],
          mainnetSlot: sim.response.slot,
          unitsConsumed: sim.response.unitsConsumed,
          timestamp: nowIso,
        };
        setPaperWallet({
          ...latestWallet,
          usdcBalance: roundToCents(
            Math.max(0, latestWallet.usdcBalance - actualQuoteDepositUsd)
          ),
          positions: nextPositions,
          trades: [lpTrade, ...latestWallet.trades].slice(0, MAX_PAPER_TRADES),
        });
      }

      // 4b) Demo Kamino Supply Withdraw: release supplied `defi:kamino-supply:<mint>` back to wallet cash/spot
      if (isDemoMode && isLpWithdrawStep && step.protocol === "kamino") {
        const latestWallet = useWorkbenchStore.getState().paperWallet;
        const withdrawIsStable =
          step.outputMint === USDC_MINT ||
          step.inputMint === USDC_MINT ||
          isStableSymbol(step.outputSymbol || step.inputSymbol);
        const targetMint = withdrawIsStable
          ? USDC_MINT
          : step.inputMint || step.outputMint || SOL_MINT;
        const exactKey = `${DEMO_KAMINO_SUPPLY_PREFIX}${targetMint}`;
        const matchingKey = latestWallet.positions[exactKey]
          ? exactKey
          : Object.keys(latestWallet.positions).find((k) =>
              k.startsWith(DEMO_KAMINO_SUPPLY_PREFIX)
            );
        if (!matchingKey) {
          return failDemoBalance(
            t(
              `Chưa có vị thế gửi ${step.outputSymbol || step.inputSymbol} trên Kamino Lend trong Ví Demo để rút.`,
              `No active Kamino Lend ${step.outputSymbol || step.inputSymbol} supply position in Demo wallet to withdraw.`
            )
          );
        }
        const supPos = latestWallet.positions[matchingKey];
        const nextPositions = { ...latestWallet.positions };
        if (withdrawIsStable) {
          const withdrawUsd = roundToCents(Math.min(effectiveUsd, supPos.amount));
          const remAmt = Number(Math.max(0, supPos.amount - withdrawUsd).toFixed(4));
          if (remAmt < 0.01) delete nextPositions[matchingKey];
          else {
            nextPositions[matchingKey] = {
              ...supPos,
              amount: remAmt,
              costBasisUsd: remAmt,
              updatedAt: nowIso,
            };
          }
          const withdrawTrade: PaperTradeRecord = {
            id: makePaperDefiTradeId("sell"),
            side: "sell",
            mint: matchingKey,
            symbol: supPos.symbol,
            inAmountUi: withdrawUsd,
            inSymbol: supPos.symbol,
            outAmountUi: withdrawUsd,
            outSymbol: "USDC",
            effectivePriceUsd: 1,
            notionalUsd: withdrawUsd,
            priceImpactPct: 0,
            routeLabels: ["Kamino Lend"],
            mainnetSlot: sim.response.slot,
            unitsConsumed: sim.response.unitsConsumed,
            timestamp: nowIso,
          };
          setPaperWallet({
            ...latestWallet,
            usdcBalance: roundToCents(latestWallet.usdcBalance + withdrawUsd),
            positions: nextPositions,
            trades: [withdrawTrade, ...latestWallet.trades].slice(0, MAX_PAPER_TRADES),
          });
        } else {
          const origMint = matchingKey.slice(DEMO_KAMINO_SUPPLY_PREFIX.length);
          const unitPx = supPos.lastPriceUsd > 0 ? supPos.lastPriceUsd : 1;
          const reqQty = effectiveUsd > 0 && unitPx > 0 ? effectiveUsd / unitPx : supPos.amount;
          const releaseQty = Number(Math.min(supPos.amount, reqQty).toFixed(8));
          const frac = supPos.amount > 0 ? releaseQty / supPos.amount : 1;
          const releaseCost = Number((supPos.costBasisUsd * frac).toFixed(4));
          const remQty = Number(Math.max(0, supPos.amount - releaseQty).toFixed(8));
          if (remQty < PAPER_DUST_EPSILON) delete nextPositions[matchingKey];
          else {
            nextPositions[matchingKey] = {
              ...supPos,
              amount: remQty,
              costBasisUsd: Number(Math.max(0, supPos.costBasisUsd - releaseCost).toFixed(4)),
              updatedAt: nowIso,
            };
          }
          const curSpot = nextPositions[origMint];
          const cleanSym = cleanLpBaseSymbol(step.outputSymbol || step.inputSymbol, "SOL");
          const nextSpotAmt = Number(((curSpot?.amount ?? 0) + releaseQty).toFixed(8));
          const nextSpotCost = Number(((curSpot?.costBasisUsd ?? 0) + releaseCost).toFixed(4));
          nextPositions[origMint] = {
            mint: origMint,
            symbol: curSpot?.symbol || cleanSym,
            poolAddress: curSpot?.poolAddress || resolveSafePoolAddressForMint(origMint) || "",
            decimals: supPos.decimals,
            amount: nextSpotAmt,
            avgEntryPriceUsd: nextSpotAmt > 0 ? nextSpotCost / nextSpotAmt : unitPx,
            costBasisUsd: nextSpotCost,
            lastPriceUsd: unitPx,
            updatedAt: nowIso,
          };
          const withdrawTrade: PaperTradeRecord = {
            id: makePaperDefiTradeId("sell"),
            side: "sell",
            mint: matchingKey,
            symbol: supPos.symbol,
            inAmountUi: releaseQty,
            inSymbol: supPos.symbol,
            outAmountUi: releaseQty,
            outSymbol: cleanSym,
            effectivePriceUsd: unitPx,
            notionalUsd: roundToCents(releaseQty * unitPx) || effectiveUsd,
            priceImpactPct: 0,
            routeLabels: ["Kamino Lend"],
            mainnetSlot: sim.response.slot,
            unitsConsumed: sim.response.unitsConsumed,
            timestamp: nowIso,
          };
          setPaperWallet({
            ...latestWallet,
            positions: nextPositions,
            trades: [withdrawTrade, ...latestWallet.trades].slice(0, MAX_PAPER_TRADES),
          });
        }
      }

      // 5) Demo CLMM LP Withdraw: release matching LP position back into Demo USDC
      if (isDemoMode && isLpWithdrawStep && step.protocol !== "kamino") {
        const latestWallet = useWorkbenchStore.getState().paperWallet;
        const matchingLpKey = Object.keys(latestWallet.positions).find((k) =>
          k.startsWith(`${DEMO_LP_PREFIX}${step.protocol}:`)
        );
        if (!matchingLpKey) {
          return failDemoBalance(
            t(
              `Chưa có vị thế LP ${protoShort} trong Ví Demo để rút.`,
              `No active ${protoShort} LP position held in Demo wallet to withdraw.`
            )
          );
        }
        const lpPos = latestWallet.positions[matchingLpKey];
        const lpValUsd = roundToCents(lpPos.amount * lpPos.lastPriceUsd);
        const nextPositions = { ...latestWallet.positions };
        delete nextPositions[matchingLpKey];
        const rawWithdrawRealizedPnl = lpValUsd - lpPos.costBasisUsd;
        const withdrawRealizedPnlUsd = Number.isFinite(rawWithdrawRealizedPnl)
          ? Number(rawWithdrawRealizedPnl.toFixed(4))
          : 0;
        const withdrawTrade: PaperTradeRecord = {
          id: makePaperDefiTradeId("sell"),
          side: "sell",
          mint: matchingLpKey,
          symbol: lpPos.symbol,
          inAmountUi: lpPos.amount,
          inSymbol: lpPos.symbol,
          outAmountUi: lpValUsd,
          outSymbol: "USDC",
          effectivePriceUsd: lpPos.lastPriceUsd,
          notionalUsd: lpValUsd,
          priceImpactPct: 0,
          routeLabels: [protoLabel],
          mainnetSlot: sim.response.slot,
          unitsConsumed: sim.response.unitsConsumed,
          realizedPnlUsd: withdrawRealizedPnlUsd,
          timestamp: nowIso,
        };
        const priorCumulativeRealized =
          typeof latestWallet.cumulativeRealizedPnlUsd === "number" &&
          Number.isFinite(latestWallet.cumulativeRealizedPnlUsd)
            ? latestWallet.cumulativeRealizedPnlUsd
            : latestWallet.trades.reduce(
                (sum, tr) => sum + (tr.realizedPnlUsd ?? 0),
                0
              );
        setPaperWallet({
          ...latestWallet,
          usdcBalance: roundToCents(latestWallet.usdcBalance + lpValUsd),
          positions: nextPositions,
          trades: [withdrawTrade, ...latestWallet.trades].slice(0, MAX_PAPER_TRADES),
          cumulativeRealizedPnlUsd: Number(
            (priorCumulativeRealized + withdrawRealizedPnlUsd).toFixed(4)
          ),
        });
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

      const safeLpSplitSym = (() => {
        const rawSym = cleanLpBaseSymbol(
          sim.response.lpDepositSplit?.baseSymbol,
          step.inputSymbol
        );
        if (!rawSym || isStableSymbol(rawSym)) {
          return resolveLpDisplayPairSymbols({
            inputSymbol: step.inputSymbol,
            secondaryInputSymbol: step.secondaryInputSymbol,
            outputSymbol: step.outputSymbol,
            fallbackBaseSymbol: config.baseSymbol || resolvedPool.baseSymbol,
          }).primarySym;
        }
        return rawSym;
      })();
      const splitTextBase = sim.response.lpDepositSplit
        ? `${sim.response.lpDepositSplit.baseTokenAmount.toLocaleString("en-US", { maximumFractionDigits: 3 })} ${safeLpSplitSym} + ${formatUsdCompact(sim.response.lpDepositSplit.quoteUsdAmount)} USDC [${formatTokenPrice(sim.response.lpDepositSplit.lowerPriceUsd)} – ${formatTokenPrice(sim.response.lpDepositSplit.upperPriceUsd)}]`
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

      const cuLabel =
        typeof sim.response.unitsConsumed === "number" && sim.response.unitsConsumed > 0
          ? ` · ${sim.response.unitsConsumed.toLocaleString("en-US")} CU`
          : "";
      const summaryVi = isKaminoSupplyStep
        ? `Đã mô phỏng CPI thật & gửi ${splitTextVi} trên Kamino Lend${cuLabel}`
        : isKaminoRepayStep
          ? `Đã mô phỏng CPI thật & ghi nhận ${splitTextVi} trên Kamino Lend${cuLabel}`
          : isKaminoBorrowStep
            ? `Đã mô phỏng CPI thật & mở vị thế Kamino · ${splitTextVi}${cuLabel}`
            : `Đã mô phỏng CPI thật & mở vị thế ${protoLabel} · ${splitTextVi}${cuLabel}`;
      const summaryEn = isKaminoSupplyStep
        ? `Real CPI simulated & supplied ${splitTextEn} on Kamino Lend${cuLabel}`
        : isKaminoRepayStep
          ? `Real CPI simulated & recorded ${splitTextEn} on Kamino Lend${cuLabel}`
          : isKaminoBorrowStep
            ? `Real CPI simulated & opened Kamino position · ${splitTextEn}${cuLabel}`
            : `Real CPI simulated & opened ${protoLabel} position · ${splitTextEn}${cuLabel}`;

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
      resolvedPool.baseSymbol,
      resolvedPool.priceUsd,
      resolvedSteps,
      resolveSafePoolAddressForMint,
      resolveSpotPriceUsd,
      resolveStepDependencyLock,
      setPaperWallet,
      signMainnetProtocolStep,
      signMainnetSwapStep,
      simulateSingleStep,
      t,
      walletAddress,
    ]
  );

  const markExternalManualStepDone = useCallback(
    (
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
      stepStatesRef.current = {
        ...stepStatesRef.current,
        [step.id]: nextState,
      };
      setStepStates((prev) => ({
        ...prev,
        [step.id]: nextState,
      }));
      if (isDemoMode && isStableSymbol(step.outputSymbol) && effectiveUsd > 0) {
        borrowedUsdcCreditRef.current =
          Math.round((borrowedUsdcCreditRef.current + effectiveUsd) * 100) / 100;
      }
      persistStepUpdateToRun(
        step.id,
        {
          status: "executed",
          amountUsd: effectiveUsd,
          response: prevState?.response,
          summaryVi: doneVi,
          summaryEn: doneEn,
        },
        execMode
      );
      toast.success(
        t(`Đã đánh dấu hoàn tất ${externalLabel}`, `Marked ${externalLabel} done`),
        { description: isVi ? doneVi : doneEn }
      );
    },
    [execMode, isDemoMode, isVi, persistStepUpdateToRun, t]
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
        totalSteps: resolvedSteps.length,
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
            "Chạy thử toàn bộ luồng đạt yêu cầu",
            "Full dry-run passed"
          ),
          { description: desc }
        );
      }
    } finally {
      setRunAllBusy(false);
    }
  }, [isVi, runAllBusy, resolvedSteps, simulateSingleStep, t]);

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
        const cleanSpecId = config.specId?.trim();
        for (const r of useWorkbenchStore.getState().strategyRuns) {
          if (
            r.sourceGenUiNodeId === config.sourceGenUiNodeId &&
            (!cleanSpecId || r.specId === cleanSpecId) &&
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
      activeRunId,
      config,
      executeSingleStep,
      flowGraph.executionOrder,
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
      const cleanSpecId = config.specId?.trim();
      const currentRuns = useWorkbenchStore.getState().strategyRuns;
      for (const r of currentRuns) {
        if (
          r.sourceGenUiNodeId === config.sourceGenUiNodeId &&
          (!cleanSpecId || r.specId === cleanSpecId) &&
          r.status !== "closed"
        ) {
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
  }, [activeRunId, config.sourceGenUiNodeId, config.specId, removeStrategyRun]);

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
              className="nodrag nopan inline-flex h-6 cursor-pointer items-center gap-1 rounded-[var(--radius-control)] bg-btn-primary px-2 text-[11px] font-semibold text-btn-primary-fg transition-colors hover:bg-btn-primary-hover"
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

          // Strict DAG Per-Step Dependency Gating (shared with executeSingleStep runtime guard!)
          const stepLockReason = resolveStepDependencyLock(stepIdx, stepStates);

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
            !isExternalManualStep &&
            step.actionKind !== "sell" &&
            !isUnstakeStep &&
            !isLpWithdrawStep &&
            !step.fundedByPriorSell &&
            step.fundingSource !== "prior-step" &&
            !isBorrowFundedStep &&
            !(step.actionKind === "stake" && step.inputMint !== USDC_MINT) &&
            !isKaminoBorrowStep &&
            !isLpStep &&
            (step.inputMint === USDC_MINT || isStableSymbol(step.inputSymbol)) &&
            requiredWalletUsdcForStep >= 1;

          // Step-by-step mode uses per-step balance checks for wallet USDC, non-USDC tokens,
          // Kamino Borrow/Supply, AND CLMM LP (base token + quote USDC with 2% tolerance)!
          const stepShortfallUsd =
            isDemoMode && state.status !== "executed" && isWalletUsdcSpendStep
              ? computeUsdcShortfall(
                  requiredWalletUsdcForStep,
                  cleanAvailableDemoUsdc
                )
              : 0;
          const stepTokenShortfall =
            isDemoMode && state.status !== "executed" && !isKaminoBorrowStep && !isLpStep
              ? (demoFundingCheck.tokenShortfalls.find(
                  (ts) => ts.stepId === step.id
                ) ?? null)
              : null;
          const stepTokenInsufficient = Boolean(
            stepTokenShortfall &&
              stepTokenShortfall.requiredUsd >
                stepTokenShortfall.heldUsd + cleanAvailableDemoUsdc + 0.01
          );

          // Dedicated honest Demo balance check for Swap Sells (e.g. SOL -> USDC),
          // Kamino (Borrow/Supply) & CLMM LP (Orca/Raydium/Meteora)
          const isDemoSellSwapStep =
            step.protocol === "jupiter" &&
            !isAuditStep &&
            !isReserveStep &&
            (step.actionKind === "sell" ||
              (step.inputMint !== USDC_MINT &&
                !isStableSymbol(step.inputSymbol) &&
                (step.outputMint === USDC_MINT ||
                  isStableSymbol(step.outputSymbol))));
          const stepDefiDemoShortfallReason = ((): string | null => {
            if (!isDemoMode || state.status === "executed" || stepLockReason) {
              return null;
            }
            if (isDemoSellSwapStep && !amtDisplay.isZero) {
              const sellInputMint = step.inputMint || config.baseMint || SOL_MINT;
              const sellSym = cleanLpBaseSymbol(step.inputSymbol, "SOL");
              const heldPos = findDemoSpotPosition(
                paperWallet,
                sellInputMint,
                sellSym
              );
              const availToken = heldPos?.amount ?? 0;
              const unitPx = resolveSpotPriceUsd(
                heldPos?.mint ?? sellInputMint,
                sellSym,
                heldPos
              );
              const rawStepTokenQty =
                typeof live.tokenAmountUi === "number" &&
                Number.isFinite(live.tokenAmountUi) &&
                live.tokenAmountUi > 0
                  ? live.tokenAmountUi
                  : typeof step.tokenAmountUi === "number" &&
                      Number.isFinite(step.tokenAmountUi) &&
                      step.tokenAmountUi > 0
                    ? step.tokenAmountUi
                    : tokenQty !== null && tokenQty > 0
                      ? tokenQty
                      : null;
              const simInQty =
                typeof res?.inAmountUi === "number" &&
                Number.isFinite(res.inAmountUi) &&
                res.inAmountUi > 0
                  ? res.inAmountUi
                  : null;
              const requiredToken =
                rawStepTokenQty ??
                simInQty ??
                (live.amountUsd > 0 && unitPx > 0 ? live.amountUsd / unitPx : 0);

              if (
                !heldPos ||
                availToken <= PAPER_DUST_EPSILON ||
                (requiredToken > PAPER_DUST_EPSILON &&
                  availToken < requiredToken * (1 - DEMO_BALANCE_TOLERANCE))
              ) {
                const missingToken = Math.max(0, requiredToken - availToken);
                if (missingToken > PAPER_DUST_EPSILON) {
                  return t(
                    `Thiếu ${formatAdaptiveQty(missingToken)} ${sellSym} trong Ví Demo`,
                    `Need ${formatAdaptiveQty(missingToken)} more ${sellSym} in Demo Wallet`
                  );
                }
                if (live.amountUsd >= 1) {
                  return t(
                    `Thiếu $${formatExactUsdc(live.amountUsd)} ${sellSym} trong Ví Demo`,
                    `Need $${formatExactUsdc(live.amountUsd)} more ${sellSym} in Demo Wallet`
                  );
                }
                return t(
                  `Chưa có ${sellSym} trong Ví Demo`,
                  `No ${sellSym} held in Demo Wallet`
                );
              }
              return null;
            }
            if (isKaminoBorrowStep) {
              const collatSymClean = cleanLpBaseSymbol(collateralSym, "jitoSOL");
              const reqCollatUsd =
                collateralUsd ?? (live.amountUsd > 0 ? live.amountUsd * 2 : 0);
              if (step.inputMint === USDC_MINT || isStableSymbol(collatSymClean)) {
                if (reqCollatUsd > cleanAvailableDemoUsdc * (1 + DEMO_BALANCE_TOLERANCE) + 0.01) {
                  const missingUsd = computeUsdcShortfall(reqCollatUsd, cleanAvailableDemoUsdc);
                  return t(
                    `Thiếu $${formatExactUsdc(missingUsd)} USDC trong Ví Demo`,
                    `Need $${formatExactUsdc(missingUsd)} more USDC in Demo wallet`
                  );
                }
                return null;
              }
              const collatMint =
                step.inputMint && step.inputMint !== USDC_MINT
                  ? step.inputMint
                  : collatSymClean.toUpperCase() === "JITOSOL"
                    ? JITOSOL_SOLANA_MINT
                    : collatSymClean.toUpperCase() === "SOL" ||
                        collatSymClean.toUpperCase() === "WSOL"
                      ? SOL_MINT
                      : "";
              const heldPos = findDemoSpotPosition(paperWallet, collatMint, collatSymClean);
              const heldQty = heldPos?.amount ?? 0;
              const unitPx = resolveSpotPriceUsd(
                heldPos?.mint ?? collatMint,
                collatSymClean,
                heldPos
              );
              const tokenUnitMatches =
                Boolean(step.tokenAmountUnit) &&
                cleanLpBaseSymbol(step.tokenAmountUnit, "").toUpperCase() ===
                  collatSymClean.toUpperCase();
              const reqQty =
                tokenQty !== null && tokenQty > 0 && tokenUnitMatches
                  ? tokenQty
                  : reqCollatUsd > 0 && unitPx > 0
                    ? reqCollatUsd / unitPx
                    : tokenQty ?? 0;
              const heldUsd = roundToCents(heldQty * unitPx);
              const enoughByQty =
                reqQty > PAPER_DUST_EPSILON
                  ? heldQty >= reqQty * (1 - DEMO_BALANCE_TOLERANCE)
                  : heldQty > PAPER_DUST_EPSILON;
              const enoughByUsd =
                reqCollatUsd > 0.01 && unitPx > 0
                  ? heldUsd >= reqCollatUsd * (1 - DEMO_BALANCE_TOLERANCE)
                  : false;
              if (!heldPos || heldQty <= PAPER_DUST_EPSILON || (!enoughByQty && !enoughByUsd)) {
                const missingQty = Math.max(0, reqQty - heldQty);
                if (missingQty > PAPER_DUST_EPSILON) {
                  return t(
                    `Thiếu ${formatAdaptiveQty(missingQty)} ${collatSymClean} trong Ví Demo`,
                    `Need ${formatAdaptiveQty(missingQty)} more ${collatSymClean} in Demo wallet`
                  );
                }
                const missingUsd = computeUsdcShortfall(reqCollatUsd, heldUsd);
                return t(
                  `Thiếu $${formatExactUsdc(missingUsd)} ${collatSymClean} trong Ví Demo`,
                  `Need $${formatExactUsdc(missingUsd)} ${collatSymClean} in Demo wallet`
                );
              }
              return null;
            }

            if (isKaminoSupplyStep) {
              if (step.inputMint === USDC_MINT || isStableSymbol(step.inputSymbol)) {
                if (live.amountUsd > cleanAvailableDemoUsdc + 0.01) {
                  const missingUsd = computeUsdcShortfall(
                    live.amountUsd,
                    cleanAvailableDemoUsdc
                  );
                  return t(
                    `Thiếu $${formatExactUsdc(missingUsd)} USDC trong Ví Demo`,
                    `Need $${formatExactUsdc(missingUsd)} more USDC in Demo wallet`
                  );
                }
                return null;
              }
              const supSym = cleanLpBaseSymbol(step.inputSymbol, "SOL");
              const heldPos = findDemoSpotPosition(paperWallet, step.inputMint, supSym);
              const heldQty = heldPos?.amount ?? 0;
              const unitPx = resolveSpotPriceUsd(
                heldPos?.mint ?? step.inputMint,
                supSym,
                heldPos
              );
              const reqQty =
                tokenQty !== null && tokenQty > 0
                  ? tokenQty
                  : unitPx > 0
                    ? live.amountUsd / unitPx
                    : 0;
              if (
                !heldPos ||
                heldQty <= PAPER_DUST_EPSILON ||
                (reqQty > PAPER_DUST_EPSILON &&
                  heldQty < reqQty * (1 - DEMO_BALANCE_TOLERANCE))
              ) {
                const missingQty = Math.max(0, reqQty - heldQty);
                return t(
                  `Thiếu ${formatAdaptiveQty(missingQty)} ${supSym} trong Ví Demo`,
                  `Need ${formatAdaptiveQty(missingQty)} more ${supSym} in Demo wallet`
                );
              }
              return null;
            }

            if (isLpStep && live.amountUsd >= 1) {
              const lpBaseMintUi = lpUsesUpstreamJitoLst
                ? upstreamEntry!.step.outputMint || JITOSOL_SOLANA_MINT
                : prepEntryForLp?.step.outputMint &&
                    prepEntryForLp.step.outputMint !== USDC_MINT
                  ? prepEntryForLp.step.outputMint
                  : step.outputMint && step.outputMint !== USDC_MINT
                    ? step.outputMint
                    : step.inputMint && step.inputMint !== USDC_MINT
                      ? step.inputMint
                      : config.baseMint || SOL_MINT;
              const heldBasePos = findDemoSpotPosition(
                paperWallet,
                lpBaseMintUi,
                lpPrimarySym
              );
              const heldBaseQty = heldBasePos?.amount ?? 0;
              const basePriceUsd = resolveSpotPriceUsd(
                heldBasePos?.mint ?? lpBaseMintUi,
                lpPrimarySym,
                heldBasePos
              );
              let reqBaseQty = res?.lpDepositSplit?.baseTokenAmount ?? 0;
              let reqQuoteUsdc = res?.lpDepositSplit?.quoteUsdAmount ?? 0;
              if (reqBaseQty <= PAPER_DUST_EPSILON && reqQuoteUsdc <= 0.01) {
                const preview = computeClmmDepositPreview(
                  live.amountUsd,
                  basePriceUsd > 0 ? basePriceUsd : 1,
                  live.rangePct ?? step.rangePct ?? 15,
                  lpPrimarySym,
                  {
                    lowerRangePct: live.lowerRangePct ?? step.lowerRangePct,
                    upperRangePct: live.upperRangePct ?? step.upperRangePct,
                  }
                );
                reqBaseQty = basePriceUsd > 0 ? preview.baseTokenAmount : 0;
                reqQuoteUsdc = preview.quoteUsdAmount;
              }
              const baseShort =
                reqBaseQty > PAPER_DUST_EPSILON &&
                heldBaseQty < reqBaseQty * (1 - DEMO_BALANCE_TOLERANCE);
              const quoteShort =
                reqQuoteUsdc > 0.01 &&
                cleanAvailableDemoUsdc < reqQuoteUsdc * (1 - DEMO_BALANCE_TOLERANCE);
              if (baseShort && quoteShort) {
                const missBase = Math.max(0, reqBaseQty - heldBaseQty);
                const missUsdc = computeUsdcShortfall(reqQuoteUsdc, cleanAvailableDemoUsdc);
                return t(
                  `Thiếu ${formatAdaptiveQty(missBase)} ${lpPrimarySym} & $${formatExactUsdc(missUsdc)} ${lpSecondarySym} trong Ví Demo`,
                  `Need ${formatAdaptiveQty(missBase)} ${lpPrimarySym} & $${formatExactUsdc(missUsdc)} ${lpSecondarySym} in Demo wallet`
                );
              }
              if (baseShort) {
                const missBase = Math.max(0, reqBaseQty - heldBaseQty);
                return t(
                  `Thiếu ${formatAdaptiveQty(missBase)} ${lpPrimarySym} trong Ví Demo`,
                  `Need ${formatAdaptiveQty(missBase)} more ${lpPrimarySym} in Demo wallet`
                );
              }
              if (quoteShort) {
                const missUsdc = computeUsdcShortfall(reqQuoteUsdc, cleanAvailableDemoUsdc);
                return t(
                  `Thiếu $${formatExactUsdc(missUsdc)} ${lpSecondarySym} trong Ví Demo`,
                  `Need $${formatExactUsdc(missUsdc)} more ${lpSecondarySym} in Demo wallet`
                );
              }
            }

            return null;
          })();

          const stepInsufficientBalance =
            stepShortfallUsd > 0.01 ||
            stepTokenInsufficient ||
            Boolean(stepDefiDemoShortfallReason);

          const stepShortfallReason = ((): string | null => {
            if (stepLockReason || !stepInsufficientBalance) return null;
            if (stepDefiDemoShortfallReason) return stepDefiDemoShortfallReason;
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

          const expectedBalanceDelta = computeExpectedStepBalanceDelta({
            step,
            live,
            simResponse: res,
            inputPriceUsd: resolveSpotPriceUsd(step.inputMint, step.inputSymbol),
            outputPriceUsd: resolveSpotPriceUsd(step.outputMint, safeOutSymbol),
            collateralPriceUsd: resolveSpotPriceUsd(step.inputMint, collateralSym),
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
                        {!isAuditStep && (
                          <span className="shrink-0 whitespace-nowrap text-xs font-normal text-zinc-500">
                            · {externalProtocolBadge ?? PROTOCOL_SHORT_BADGE_LABELS[step.protocol]}
                          </span>
                        )}
                      </div>
                      {subtitleText && (
                        <p className="mt-0.5 break-words text-[11px] leading-snug text-zinc-400">
                          {subtitleText}
                        </p>
                      )}
                    </div>

                    {/* Right Scan Metric: Audit Verdict (when checked) / Supply / Dual-Leg Borrow / 2-Asset LP / Token-Native / Swap */}
                    {(!isAuditStep || Boolean(res?.auditVerdict)) && (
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
                                : t("An toàn", "Safe")}
                          </span>
                        ) : (
                          <>
                            <div className="flex flex-wrap items-baseline justify-start gap-x-1.5 gap-y-0.5 text-xs font-semibold text-zinc-100 @[680px]:justify-end">
                              {isReserveStep ? (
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
                              ) : (isKaminoBorrowStep || isExternalManualStep) &&
                                ((collateralUsd !== undefined && collateralUsd > 0) ||
                                  (tokenQty !== null && tokenQty > 0)) ? (
                                <>
                                  <span className="break-words text-zinc-300">
                                    {t("Thế chấp", "Collateral")}{" "}
                                    {upstreamJitoOutUi !== null ? (
                                      <>
                                        ~{upstreamJitoOutUi.toLocaleString("en-US", { maximumFractionDigits: 3 })} {collateralSym}
                                        {collateralUsd !== undefined && collateralUsd > 0 && (
                                          <>
                                            {" "}
                                            <span className="whitespace-nowrap">
                                              (~${Math.round(collateralUsd).toLocaleString("en-US")})
                                            </span>
                                          </>
                                        )}
                                      </>
                                    ) : tokenQty !== null && tokenQty > 0 ? (
                                      <>
                                        {tokenQty.toLocaleString("en-US", { maximumFractionDigits: 4 })}{" "}
                                        {tokenUnit || collateralSym}
                                        {collateralUsd !== undefined && collateralUsd > 0 && (
                                          <>
                                            {" "}
                                            <span className="whitespace-nowrap">
                                              (~${Math.round(collateralUsd).toLocaleString("en-US")})
                                            </span>
                                          </>
                                        )}
                                      </>
                                    ) : upstreamStakeQty && upstreamStakeQty > 0 && collateralUsd !== undefined && collateralUsd > 0 ? (
                                      <>
                                        ~${Math.round(collateralUsd).toLocaleString("en-US")} {collateralSym}{" "}
                                        <span className="whitespace-nowrap">
                                          ({isVi ? `từ ${upstreamStakeQty.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${upstreamStakeUnit}` : `from ${upstreamStakeQty.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${upstreamStakeUnit}`})
                                        </span>
                                      </>
                                    ) : collateralUsd !== undefined && collateralUsd > 0 ? (
                                      `~$${Math.round(collateralUsd).toLocaleString("en-US")} ${collateralSym}`
                                    ) : (
                                      collateralSym
                                    )}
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

                            {/* Sub-line: Live Simulated Telemetry ONLY */}
                            <div className="mt-0.5 text-[10.5px] text-zinc-400">
                              {isLpStep && res?.lpDepositSplit ? (
                                <span className="text-zinc-200">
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
                              ) : res?.outAmountUi !== null &&
                                res?.outAmountUi !== undefined &&
                                !isReserveStep &&
                                !isExternalManualStep &&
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
                              ) : isExternalManualStep ? (
                                <span className="font-sans text-amber-300/90">
                                  {t("Thực thi thủ công ngoài app", "Manual external dApp")}
                                </span>
                              ) : isReserveStep ? (
                                <span className="font-sans text-zinc-400">
                                  {t("Giữ tiền mặt · 0% trượt giá", "Cash reserve · 0% slippage")}
                                </span>
                              ) : null}
                            </div>
                          </>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Expected Post-TX Balance Delta Strip (-X asset / +Y asset) */}
                  <div
                    data-testid={`exec-step-delta-${displayNum}`}
                    className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[10.5px]"
                  >
                    <span className="shrink-0 font-sans text-zinc-500">
                      {expectedBalanceDelta.prefix}
                    </span>
                    {expectedBalanceDelta.chips.map((chip, chipIdx) => (
                      <span
                        key={`${step.id}-delta-${chipIdx}`}
                        className={`inline-flex items-center rounded-[3px] border px-1.5 py-0.5 font-mono font-medium tabular-nums ${deltaToneClass(
                          chip.tone
                        )}`}
                      >
                        {chip.text}
                      </span>
                    ))}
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
                              <RotateCcw className="h-3 w-3" aria-hidden="true" />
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

                  {/* Concise LP V3 Deposit Split Line (reconciled symbol + range) */}
                  {res?.lpDepositSplit && (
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
    return coupled.pool ?? basePool;
  }, [
    allPools,
    linkedGenUiNode?.genUiApp,
    node.executionFlowConfig?.poolAddress,
    node.poolAddress,
    pool,
  ]);

  const config = useMemo(
    () =>
      recompiledLinked.recompiled && linkedGenUiNode
        ? buildExecutionFlowFromGenUi({
            genUiNode: linkedGenUiNode,
            pool: resolvedPool,
            allPools,
            isVi,
          })
        : node.executionFlowConfig ??
          buildExecutionFlowFromGenUi({
            genUiNode: linkedGenUiNode,
            pool: resolvedPool,
            allPools,
            isVi,
          }),
    [recompiledLinked.recompiled, node.executionFlowConfig, linkedGenUiNode, resolvedPool, allPools, isVi]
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
