import { createRequire } from "module";
import {
  Keypair,
  PublicKey,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import {
  getAssociatedTokenAddressSync,
  TOKEN_2022_PROGRAM_ID,
} from "@solana/spl-token";
import { Percentage } from "@orca-so/common-sdk";
import * as orca from "@orca-so/whirlpools-sdk";
import {
  parseTokenAccountResp,
  PoolUtils,
  Raydium,
  TickUtil as RaydiumTickUtil,
  TxVersion,
} from "@raydium-io/raydium-sdk-v2";
import BN from "bn.js";
import Decimal from "decimal.js";
import { computeClmmBaseWeight } from "@/lib/harness/quant-calculator";
import {
  buildProtocolDeepLink,
  computeClmmDepositPreview,
  formatClmmPoolSymbol,
  JITOSOL_MINT,
  PROTOCOL_PROGRAM_IDS,
} from "@/lib/protocol-simulate";
import { SOL_MINT, USDC_MINT } from "@/lib/solana-onchain";
import {
  assertOnlyAllowedSigners,
  buildSolscanProgramOrAccountUrl,
  MSOL_MINT,
  PYUSD_MINT,
  resolveLiveSpotPriceUsd,
  resolveVerifiedDexPoolAddress,
  sanitizeProtocolTxError,
  simulateVersionedTxBase64,
  USD_PEGGED_MINTS,
  USDT_MINT,
  withFailoverConnection,
} from "./rpc";
import type {
  BuiltProtocolTransaction,
  OnChainDefiPosition,
  ProtocolSimulationEvidence,
  ProtocolTxRequest,
  ProtocolTxResponse,
} from "./types";

const nodeRequire = createRequire(import.meta.url);

// Lazy CJS loader for @meteora-ag/dlmm (avoids upstream ESM directory-import bug in index.mjs)
interface MeteoraDlmmModule {
  create: (
    conn: import("@solana/web3.js").Connection,
    pool: PublicKey
  ) => Promise<{
    lbPair: {
      binStep: number;
      tokenXMint: PublicKey;
      tokenYMint: PublicKey;
    };
    tokenX: { publicKey: PublicKey; decimal?: number; mint?: { decimals: number } };
    tokenY: { publicKey: PublicKey; decimal?: number; mint?: { decimals: number } };
    getActiveBin: () => Promise<{
      binId: number;
      price: string;
      pricePerToken: string;
      xAmount: BN;
      yAmount: BN;
    }>;
    initializePositionAndAddLiquidityByStrategy: (args: {
      positionPubKey: PublicKey;
      user: PublicKey;
      totalXAmount: BN;
      totalYAmount: BN;
      strategy: {
        maxBinId: number;
        minBinId: number;
        strategyType: number;
      };
      slippage?: number;
    }) => Promise<import("@solana/web3.js").Transaction>;
    removeLiquidity: (args: {
      position: PublicKey;
      user: PublicKey;
      fromBinId: number;
      toBinId: number;
      bps: BN;
      shouldClaimAndClose: boolean;
    }) => Promise<
      import("@solana/web3.js").Transaction | import("@solana/web3.js").Transaction[]
    >;
    getPositionsByUserAndLbPair: (
      user: PublicKey
    ) => Promise<{
      userPositions: Array<{
        publicKey: PublicKey;
        positionData: { lowerBinId: number; upperBinId: number };
      }>;
    }>;
  }>;
  StrategyType: { Spot: number };
  autoFillYByStrategy: (
    activeId: number,
    binStep: number,
    amountX: BN,
    amountXInActiveBin: BN,
    amountYInActiveBin: BN,
    minBinId: number,
    maxBinId: number,
    strategyType: number
  ) => BN;
  MAX_BINS_PER_POSITION: number;
}

function loadMeteoraDlmm(): MeteoraDlmmModule {
  return nodeRequire("@meteora-ag/dlmm") as MeteoraDlmmModule;
}

class ClmmCodedError extends Error {
  readonly code: string;
  readonly poolAddress: string | null;

  constructor(
    message: string,
    code: string,
    poolAddress: string | null = null
  ) {
    super(message);
    this.name = "ClmmCodedError";
    this.code = code;
    this.poolAddress = poolAddress;
  }
}

function makeClmmFailure(
  protocol: "orca" | "raydium" | "meteora",
  actionKind: "lp-deposit" | "lp-withdraw",
  req: ProtocolTxRequest,
  startedAt: number,
  error: string,
  code: string,
  poolAddress: string | null = null,
  sim?: ProtocolTxResponse["simulation"]
): ProtocolTxResponse {
  const programId = PROTOCOL_PROGRAM_IDS[protocol].programId;
  const protocolLabel = PROTOCOL_PROGRAM_IDS[protocol].label;
  const deepLink = buildProtocolDeepLink(protocol, {
    inputMint: req.inputMint,
    outputMint: req.outputMint,
    poolAddress,
    outputSymbol: req.outputSymbol,
  });
  return {
    ok: false,
    protocol,
    protocolLabel,
    actionKind,
    transactions: [],
    simulation: sim ?? {
      ok: false,
      rpcErr: error,
      errSummary: error,
      slot: null,
      unitsConsumed: null,
      programsInvoked: [],
      logs: [],
      targetProgramId: programId,
      targetProgramInvoked: false,
      rpcEndpointLabel: "solana-rpc",
    },
    inAmountUi: null,
    outAmountUi: null,
    outAmountRaw: null,
    outSymbol: req.outputSymbol || "LP",
    priceImpactPct: null,
    routeLabels: [],
    poolAddress,
    tickLower: null,
    tickUpper: null,
    lpDepositSplit: null,
    verifiedProgramId: programId,
    verifiedProgramName: protocolLabel,
    summaryVi: `Không thể build/mô phỏng lệnh ${protocolLabel}: ${error}`,
    summaryEn: `Failed to build/simulate ${protocolLabel} TX: ${error}`,
    warningVi: error,
    warningEn: error,
    solscanUrl: buildSolscanProgramOrAccountUrl(protocol, poolAddress),
    deepLinkUrl: deepLink.url,
    deepLinkLabel: deepLink.label,
    latencyMs: Math.max(1, Date.now() - startedAt),
    error,
    code,
  };
}

const KNOWN_CLMM_MINT_SYMBOLS: Readonly<Record<string, string>> = {
  [SOL_MINT]: "SOL",
  [USDC_MINT]: "USDC",
  [USDT_MINT]: "USDT",
  [JITOSOL_MINT]: "jitoSOL",
  [PYUSD_MINT]: "PYUSD",
  [MSOL_MINT]: "mSOL",
};

function cleanTokenSymbolPart(raw: string | undefined, fallback: string): string {
  if (!raw) return fallback;
  const cleaned = raw
    .trim()
    .replace(/\s+(?:LP|DLMM|CLMM)$/i, "")
    .trim();
  if (!cleaned) return fallback;
  return cleaned;
}

/**
 * Resolves the target CLMM pair (baseMint, quoteMint, baseSymbol, quoteSymbol, pairSymbol)
 * cleanly from request fields without ever duplicating `/${quoteSymbol}` (e.g. `SOL/USDC LP`,
 * NEVER `SOL/USDC/USDC LP`).
 */
function resolveClmmPairMints(req: ProtocolTxRequest): {
  baseMint: string;
  quoteMint: string;
  baseSymbol: string;
  quoteSymbol: string;
  pairSymbol: string;
} {
  const outMint = req.outputMint ?? SOL_MINT;
  const inMint = req.inputMint ?? USDC_MINT;
  const rawSymCleaned = cleanTokenSymbolPart(req.outputSymbol, "");

  let baseMint: string;
  let quoteMint: string;
  if (outMint === inMint) {
    baseMint = outMint === USDC_MINT ? SOL_MINT : outMint;
    quoteMint = USDC_MINT;
  } else {
    baseMint = USD_PEGGED_MINTS.has(outMint) ? inMint : outMint;
    quoteMint = baseMint === outMint ? inMint : outMint;
  }

  const slashParts = rawSymCleaned.includes("/")
    ? rawSymCleaned.split("/").map((p) => p.trim()).filter(Boolean)
    : [];
  const baseSymbol =
    slashParts[0] ||
    (rawSymCleaned && !rawSymCleaned.includes("/") ? rawSymCleaned : "") ||
    KNOWN_CLMM_MINT_SYMBOLS[baseMint] ||
    "SOL";
  const quoteSymbol =
    slashParts[1] || KNOWN_CLMM_MINT_SYMBOLS[quoteMint] || "USDC";
  const pairSymbol = formatClmmPoolSymbol(
    rawSymCleaned.includes("/") ? rawSymCleaned : baseSymbol,
    quoteSymbol
  );

  return { baseMint, quoteMint, baseSymbol, quoteSymbol, pairSymbol };
}

export function poolMatchesRequestedPair(
  poolMintA: string,
  poolMintB: string,
  reqMintA: string,
  reqMintB: string
): boolean {
  return (
    (poolMintA === reqMintA && poolMintB === reqMintB) ||
    (poolMintA === reqMintB && poolMintB === reqMintA)
  );
}

/**
 * Pure USD price resolver for CLMM/DLMM tokenA (or Meteora tokenX):
 * - If tokenA/X is USD-pegged, its spot price is $1.
 * - ONLY treat on-chain `poolSpotPrice` (tokenB per tokenA) as USD when tokenB/Y
 *   is USD-pegged (`USD_PEGGED_MINTS`). For non-USD pairs like `SOL/jitoSOL`
 *   (where `poolSpotPrice ≈ 0.80` jitoSOL/SOL), NEVER treat `poolSpotPrice` as USD —
 *   use `livePriceAUsd` instead so deposits are never ~176x over-sized!
 */
export function computeClmmDepositTokenASpotUsd(params: {
  mintA: string;
  mintB: string;
  poolSpotPrice: number;
  livePriceAUsd?: number | null;
}): number {
  const isAUsd = USD_PEGGED_MINTS.has(params.mintA);
  const isBUsd = USD_PEGGED_MINTS.has(params.mintB);
  if (isAUsd) return 1;
  if (
    isBUsd &&
    Number.isFinite(params.poolSpotPrice) &&
    params.poolSpotPrice > 0
  ) {
    return params.poolSpotPrice;
  }
  if (
    typeof params.livePriceAUsd === "number" &&
    Number.isFinite(params.livePriceAUsd) &&
    params.livePriceAUsd > 0
  ) {
    return params.livePriceAUsd;
  }
  return 0;
}

/**
 * Computes the deposit capital fraction allocated to pool tokenA/X.
 * For inverted stable-base pools (`isAUsd && !isBUsd`, e.g. `USDC/SOL`),
 * tokenA/X is the stable quote asset and tokenB/Y is the volatile base asset,
 * so tokenA/X receives the quote weight (`1 - baseWeight`) rather than `baseWeight`.
 */
export function computeClmmTokenADepositWeight(params: {
  mintA: string;
  mintB: string;
  lowerPct: number;
  upperPct: number;
}): {
  isInvertedStableBase: boolean;
  baseWeight: number;
  tokenAWeight: number;
} {
  const isAUsd = USD_PEGGED_MINTS.has(params.mintA);
  const isBUsd = USD_PEGGED_MINTS.has(params.mintB);
  const isInvertedStableBase = isAUsd && !isBUsd;
  const baseWeight = computeClmmBaseWeight(params.lowerPct, params.upperPct);
  const tokenAWeight = isInvertedStableBase ? 1 - baseWeight : baseWeight;
  return { isInvertedStableBase, baseWeight, tokenAWeight };
}

async function resolveClmmTokenASpotUsd(params: {
  mintA: string;
  mintB: string;
  poolSpotPrice: number;
}): Promise<number> {
  const direct = computeClmmDepositTokenASpotUsd(params);
  if (direct > 0) return direct;
  const livePriceAUsd = await resolveLiveSpotPriceUsd(params.mintA);
  return computeClmmDepositTokenASpotUsd({
    ...params,
    livePriceAUsd,
  });
}

/**
 * Normalizes CLMM/DLMM slippage tolerance in basis points, clamping safely to
 * `[10, 500]` bps so tight user tolerances like `20 bps` or `50 bps` are
 * respected instead of silently overridden to `100–200 bps`.
 */
export function normalizeClmmSlippageBps(rawBps?: number): number {
  const value =
    typeof rawBps === "number" && Number.isFinite(rawBps) ? rawBps : 100;
  return Math.max(10, Math.min(500, Math.round(value)));
}

/**
 * Resolves desired tokenA (or Meteora tokenX) deposit UI quantity without
 * silently doubling total 2-sided LP USD notional when both `amountUsd` and
 * `inputAmountUi` are passed together.
 */
export function resolveDesiredClmmTokenAUi(params: {
  reqAmountUsd?: number;
  reqInputAmountUi?: number;
  reqInputMint?: string;
  tokenAMint: string;
  tokenASpotUsd: number;
  tokenAWeight: number;
  poolAddress?: string | null;
}): number {
  const safeWeight = Math.min(0.99, Math.max(0.01, params.tokenAWeight));
  const hasExplicitAmountUsd =
    typeof params.reqAmountUsd === "number" &&
    Number.isFinite(params.reqAmountUsd) &&
    params.reqAmountUsd > 0;
  const hasExplicitTokenAUi =
    typeof params.reqInputAmountUi === "number" &&
    Number.isFinite(params.reqInputAmountUi) &&
    params.reqInputAmountUi > 0 &&
    params.reqInputMint === params.tokenAMint;
  const hasValidSpot =
    Number.isFinite(params.tokenASpotUsd) && params.tokenASpotUsd > 0;

  if (hasExplicitTokenAUi) {
    const explicitUi = params.reqInputAmountUi!;
    if (hasExplicitAmountUsd) {
      if (hasValidSpot) {
        const maxTokenAForBudgetUi =
          (params.reqAmountUsd! * safeWeight) / params.tokenASpotUsd;
        return Math.min(explicitUi, maxTokenAForBudgetUi);
      }
      return explicitUi * safeWeight;
    }
    return explicitUi;
  }

  if (!hasValidSpot) {
    throw new ClmmCodedError(
      "Live USD price unavailable for token sizing — refusing unsafe fallback",
      "PRICE_UNAVAILABLE",
      params.poolAddress ?? null
    );
  }
  const effectiveBudgetUsd = hasExplicitAmountUsd ? params.reqAmountUsd! : 500;
  return (effectiveBudgetUsd * safeWeight) / params.tokenASpotUsd;
}

export interface MeteoraDlmmBinRangeResult {
  rawLowerBins: number;
  rawUpperBins: number;
  lowerBins: number;
  upperBins: number;
  minBinId: number;
  maxBinId: number;
  maxSpan: number;
  wasClamped: boolean;
  requestedRangeLowPct: number;
  requestedRangeHighPct: number;
  actualRangeLowPct: number;
  actualRangeHighPct: number;
  warningVi: string | null;
  warningEn: string | null;
}

/**
 * Computes Meteora DLMM `minBinId..maxBinId` respecting the single-TX bin cap
 * (`maxSpan <= 60`) AND returns the **actual** on-chain lower/upper percentage
 * bounds so deposit splits and trader warnings reflect true on-chain range.
 */
export function computeMeteoraDlmmBinRange(params: {
  activeBinId: number;
  binStep: number;
  lowerPct: number;
  upperPct: number;
  isInvertedStableBase?: boolean;
  maxBinsPerPosition?: number;
}): MeteoraDlmmBinRangeResult {
  const binStep = Math.max(1, params.binStep);
  const baseRatio = 1 + binStep / 10_000;
  const stepFactor = Math.log(baseRatio);
  const isInverted = Boolean(params.isInvertedStableBase);

  const rawLowerBins = Math.max(
    2,
    Math.round(
      (isInverted
        ? Math.log(1 + params.upperPct / 100)
        : Math.abs(Math.log(Math.max(0.05, 1 - params.lowerPct / 100)))) /
        stepFactor
    )
  );
  const rawUpperBins = Math.max(
    2,
    Math.round(
      (isInverted
        ? Math.abs(Math.log(Math.max(0.05, 1 - params.lowerPct / 100)))
        : Math.log(1 + params.upperPct / 100)) / stepFactor
    )
  );
  const maxSpan = Math.min(60, (params.maxBinsPerPosition || 69) - 2);
  const totalSpan = rawLowerBins + rawUpperBins;
  const wasClamped = totalSpan > maxSpan;
  const scale = wasClamped ? maxSpan / totalSpan : 1;
  const lowerBins = Math.max(2, Math.floor(rawLowerBins * scale));
  const upperBins = Math.max(2, Math.floor(rawUpperBins * scale));
  const minBinId = params.activeBinId - lowerBins;
  const maxBinId = params.activeBinId + upperBins;

  const rawActualLowPct = isInverted
    ? (1 - Math.pow(baseRatio, -upperBins)) * 100
    : (1 - Math.pow(baseRatio, -lowerBins)) * 100;
  const rawActualHighPct = isInverted
    ? (Math.pow(baseRatio, lowerBins) - 1) * 100
    : (Math.pow(baseRatio, upperBins) - 1) * 100;

  const actualRangeLowPct = Math.min(
    99.99,
    Math.max(0.01, Math.round(rawActualLowPct * 100) / 100)
  );
  const actualRangeHighPct = Math.max(
    0.01,
    Math.round(rawActualHighPct * 100) / 100
  );

  const reqLowLabel = Number(params.lowerPct.toFixed(2));
  const reqHighLabel = Number(params.upperPct.toFixed(2));
  const warningVi = wasClamped
    ? `Giới hạn 1 giao dịch Meteora DLMM (tối đa ${maxSpan} bins, binStep=${binStep}) đã thu hẹp biên độ từ [-${reqLowLabel}%, +${reqHighLabel}%] xuống [-${actualRangeLowPct.toFixed(2)}%, +${actualRangeHighPct.toFixed(2)}%] (${lowerBins + upperBins + 1} bins thực tế).`
    : null;
  const warningEn = wasClamped
    ? `Meteora DLMM single-TX bin limit (max ${maxSpan} bins, binStep=${binStep}) clamped range from [-${reqLowLabel}%, +${reqHighLabel}%] to [-${actualRangeLowPct.toFixed(2)}%, +${actualRangeHighPct.toFixed(2)}%] (${lowerBins + upperBins + 1} on-chain bins).`
    : null;

  return {
    rawLowerBins,
    rawUpperBins,
    lowerBins,
    upperBins,
    minBinId,
    maxBinId,
    maxSpan,
    wasClamped,
    requestedRangeLowPct: reqLowLabel,
    requestedRangeHighPct: reqHighLabel,
    actualRangeLowPct,
    actualRangeHighPct,
    warningVi,
    warningEn,
  };
}

/**
 * Returns true ONLY when a subsequent multi-TX withdraw/close transaction
 * fails strictly because TX #0's liquidity removal has not confirmed on-chain yet.
 */
export function isWithdrawStateDependentSimError(
  sim: Pick<ProtocolSimulationEvidence, "ok" | "rpcErr" | "errSummary" | "logs">
): boolean {
  if (sim.ok) return false;
  const combined = `${sim.errSummary ?? ""}\n${(sim.logs ?? []).join("\n")}`;
  if (
    /InvalidInstructionData|InstructionFallbackNotFound|ConstraintSigner|InvalidProgramId|Slippage|InsufficientFunds|insufficient\s+lamports|AccountDidNotDeserialize/i.test(
      combined
    )
  ) {
    return false;
  }
  return /ClosePositionNotEmpty|PositionNotEmpty|NonEmptyPosition|NonZeroLiquidity|LiquidityNotZero|UnclaimedFee|UnclaimedReward|RewardNotCollected|FeeNotCollected|PositionHasLiquidity|NonNativeHasBalance|Custom:\s*(?:6005|6014|6015|6027|6028)\b|0x1775|0x177e|0x177f/i.test(
    combined
  );
}

/**
 * Simulates ALL transactions `compiledTxs[0..n-1]` in a multi-TX bundle,
 * aggregating compute units & invoked programs, failing closed on any
 * non-state-dependent failure, and clearly noting when a subsequent
 * close-position TX depends on TX #0 liquidity removal confirming first.
 */
export async function simulateMultiTxBundle(params: {
  compiledTxs: ReadonlyArray<BuiltProtocolTransaction>;
  targetProgramId: string;
  dryRunMode?: boolean;
  preferredRpcUrl?: string;
  protocolLabel: string;
  simulateFn?: typeof simulateVersionedTxBase64;
}): Promise<{
  simulation: ProtocolSimulationEvidence;
  warningVi: string | null;
  warningEn: string | null;
  dependentTxIndices: number[];
}> {
  const simulate = params.simulateFn ?? simulateVersionedTxBase64;
  if (params.compiledTxs.length === 0) {
    return {
      simulation: {
        ok: false,
        rpcErr: "No compiled transactions to simulate",
        errSummary: "No compiled transactions to simulate",
        slot: null,
        unitsConsumed: null,
        programsInvoked: [],
        programIdsInvoked: [],
        logs: [],
        targetProgramId: params.targetProgramId,
        targetProgramInvoked: false,
        rpcEndpointLabel: "solana-rpc",
      },
      warningVi: "Không có giao dịch nào để mô phỏng.",
      warningEn: "No compiled transactions to simulate.",
      dependentTxIndices: [],
    };
  }

  let totalUnits = 0;
  let hasUnits = false;
  let latestSlot: number | null = null;
  let lastRpcLabel = "solana-rpc";
  let anyTargetProgramInvoked = false;
  let anyBalanceLimited = false;
  const programsSet = new Set<string>();
  const programIdsSet = new Set<string>();
  const aggregatedLogs: string[] = [];
  const dependentTxIndices: number[] = [];
  const totalCount = params.compiledTxs.length;

  for (let i = 0; i < totalCount; i += 1) {
    const sim = await simulate({
      txBase64: params.compiledTxs[i].transactionBase64,
      targetProgramId: params.targetProgramId,
      dryRunMode: params.dryRunMode,
      preferredRpcUrl: params.preferredRpcUrl,
    });

    if (sim.slot !== null) latestSlot = sim.slot;
    if (sim.unitsConsumed !== null) {
      totalUnits += sim.unitsConsumed;
      hasUnits = true;
    }
    if (sim.rpcEndpointLabel) lastRpcLabel = sim.rpcEndpointLabel;
    for (const p of sim.programsInvoked) programsSet.add(p);
    for (const pid of sim.programIdsInvoked ?? []) programIdsSet.add(pid);
    if (sim.targetProgramInvoked) anyTargetProgramInvoked = true;
    if (sim.signerBalanceLimited) anyBalanceLimited = true;

    const prefix = totalCount > 1 ? `[TX #${i + 1}/${totalCount}] ` : "";
    for (const line of sim.logs) {
      if (aggregatedLogs.length < 64) {
        aggregatedLogs.push(`${prefix}${line}`);
      }
    }

    if (i === 0) {
      if (!sim.ok || !sim.targetProgramInvoked) {
        return {
          simulation: sim,
          warningVi: sim.errSummary,
          warningEn: sim.errSummary,
          dependentTxIndices: [],
        };
      }
      continue;
    }

    // Subsequent TXs (i > 0):
    // Pass cleanly if sim.ok OR if cleanup TX succeeded with rpcErr === null while TX #0 already invoked target program
    if (sim.ok || (sim.rpcErr === null && anyTargetProgramInvoked)) {
      continue;
    }

    // Allow ONLY expected close-position / non-empty liquidity state dependency on TX #0
    if (isWithdrawStateDependentSimError(sim)) {
      dependentTxIndices.push(i);
      const note = `[DaNeon] TX #${i + 1}/${totalCount} (${params.protocolLabel} close) depends on TX #1 liquidity removal confirming on-chain first.`;
      if (aggregatedLogs.length < 64) aggregatedLogs.push(note);
      continue;
    }

    // Fail closed for ANY non-state-dependent failure on TX #2..#n!
    const errSummary = `TX #${i + 1}/${totalCount} (${params.protocolLabel}) simulation failed: ${sim.errSummary ?? "Program error"}`;
    return {
      simulation: {
        ok: false,
        rpcErr: sim.rpcErr ?? errSummary,
        errSummary,
        slot: latestSlot,
        unitsConsumed: hasUnits ? totalUnits : null,
        programsInvoked: Array.from(programsSet),
        programIdsInvoked: Array.from(programIdsSet),
        logs: aggregatedLogs,
        targetProgramId: params.targetProgramId,
        targetProgramInvoked: anyTargetProgramInvoked,
        rpcEndpointLabel: lastRpcLabel,
      },
      warningVi: errSummary,
      warningEn: errSummary,
      dependentTxIndices,
    };
  }

  const depLabels = dependentTxIndices.map((idx) => `TX #${idx + 1}`).join(", ");
  const warningVi =
    dependentTxIndices.length > 0
      ? `${depLabels}/${totalCount} (${params.protocolLabel}) cần TX #1 rút thanh khoản xác nhận on-chain trước khi đóng tài khoản vị thế.`
      : null;
  const warningEn =
    dependentTxIndices.length > 0
      ? `${depLabels}/${totalCount} (${params.protocolLabel}) requires TX #1 liquidity removal to confirm on-chain before closing the position account.`
      : null;

  return {
    simulation: {
      ok: true,
      rpcErr: null,
      errSummary: null,
      slot: latestSlot,
      unitsConsumed: hasUnits ? totalUnits : null,
      programsInvoked: Array.from(programsSet),
      programIdsInvoked: Array.from(programIdsSet),
      logs: aggregatedLogs,
      targetProgramId: params.targetProgramId,
      targetProgramInvoked: anyTargetProgramInvoked,
      rpcEndpointLabel: lastRpcLabel,
      ...(anyBalanceLimited ? { signerBalanceLimited: true } : {}),
    },
    warningVi,
    warningEn,
    dependentTxIndices,
  };
}

/**
 * Builds & simulates a REAL Orca Whirlpool V0 `VersionedTransaction`
 * (`whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc`).
 */
export async function buildOrcaProtocolTx(
  req: ProtocolTxRequest
): Promise<ProtocolTxResponse> {
  const startedAt = Date.now();
  const actionKind: "lp-deposit" | "lp-withdraw" =
    req.actionKind === "lp-withdraw" ? "lp-withdraw" : "lp-deposit";
  const programId = PROTOCOL_PROGRAM_IDS.orca.programId;
  const { baseMint, quoteMint, baseSymbol, quoteSymbol, pairSymbol } =
    resolveClmmPairMints(req);

  try {
    const userPubkey = new PublicKey(req.userPublicKey);
    const lowerPct = req.lowerRangePct ?? req.rangePct ?? 15;
    const upperPct = req.upperRangePct ?? req.rangePct ?? 15;
    const slippageBps = normalizeClmmSlippageBps(req.slippageBps);

    const built = await withFailoverConnection(async ({ connection, rpcUrl }) => {
      let poolAddr = await resolveVerifiedDexPoolAddress({
        connection,
        protocol: "orca",
        tokenMintA: baseMint,
        tokenMintB: quoteMint,
        hintPoolAddress: req.poolAddress,
      });
      if (!poolAddr) {
        throw new Error(
          `No verified on-chain Orca Whirlpool pool found for ${pairSymbol}`
        );
      }

      const readonlyWallet = {
        publicKey: userPubkey,
        signTransaction: async <T,>(t: T) => t,
        signAllTransactions: async <T,>(ts: T[]) => ts,
      };
      // Use `withSeed` for native WSOL wrapping + idempotent ATA creation so native-SOL
      // pools NEVER allocate an unsigned server-side ephemeral WSOL temp Keypair!
      const ctx = orca.WhirlpoolContext.from(
        connection,
        readonlyWallet,
        undefined,
        undefined,
        {
          accountResolverOptions: {
            createWrappedSolAccountMethod: "withSeed",
            allowPDAOwnerAddress: false,
            createAtaMethod: "createIdempotent",
          },
        }
      );
      const client = orca.buildWhirlpoolClient(ctx);

      if (actionKind === "lp-withdraw") {
        if (!req.positionAddress && !req.positionMint) {
          throw new Error(
            "positionAddress or positionMint is required to withdraw an Orca Whirlpool position"
          );
        }
        const posPda = req.positionAddress
          ? new PublicKey(req.positionAddress)
          : orca.PDAUtil.getPosition(
              orca.ORCA_WHIRLPOOL_PROGRAM_ID,
              new PublicKey(req.positionMint!)
            ).publicKey;
        const pool = await client.getPool(new PublicKey(poolAddr));
        const closeBuilders = await pool.closePosition(
          posPda,
          Percentage.fromFraction(slippageBps, 10_000),
          userPubkey,
          userPubkey,
          userPubkey
        );
        if (!Array.isArray(closeBuilders) || closeBuilders.length === 0) {
          throw new Error(
            "Orca closePosition returned no withdraw/close instructions"
          );
        }

        const { blockhash, lastValidBlockHeight } =
          await connection.getLatestBlockhash("processed");
        const positionMintStr = req.positionMint ?? posPda.toBase58();
        const compiledTxs: BuiltProtocolTransaction[] = [];

        for (let i = 0; i < closeBuilders.length; i += 1) {
          const payload = await closeBuilders[i].compressIx(false);
          const v0 = new VersionedTransaction(
            new TransactionMessage({
              payerKey: userPubkey,
              recentBlockhash: blockhash,
              instructions: payload.instructions,
            }).compileToV0Message()
          );
          assertOnlyAllowedSigners(
            v0,
            [userPubkey],
            `orca:lp-withdraw:tx${i + 1}`
          );
          const txBase64 = Buffer.from(v0.serialize()).toString("base64");
          const stepSuffix =
            closeBuilders.length > 1
              ? ` (${i + 1}/${closeBuilders.length})`
              : "";
          compiledTxs.push({
            transactionBase64: txBase64,
            labelVi: `Rút & đóng vị thế LP Orca Whirlpool${stepSuffix}`,
            labelEn: `Withdraw & close Orca Whirlpool LP position${stepSuffix}`,
            lastValidBlockHeight,
            requiredClientSigners: [],
            positionMint: positionMintStr,
          });
        }

        const multiSim = await simulateMultiTxBundle({
          compiledTxs,
          targetProgramId: programId,
          dryRunMode: req.dryRunMode,
          preferredRpcUrl: rpcUrl,
          protocolLabel: PROTOCOL_PROGRAM_IDS.orca.label,
        });
        return {
          poolAddr,
          compiledTxs,
          simulation: multiSim.simulation,
          bundleWarningVi: multiSim.warningVi,
          bundleWarningEn: multiSim.warningEn,
          tickLower: null as number | null,
          tickUpper: null as number | null,
          baseAmountUi: 0,
          quoteUsd: 0,
          spotPrice: 0,
          previewSpotUsd: 0,
          positionMintStr,
          requiredClientSigners: [] as string[],
        };
      }

      // Open Position + Increase Liquidity (Token-2022 position NFT)
      let pool = await client.getPool(new PublicKey(poolAddr));
      let tokenA = pool.getTokenAInfo();
      let tokenB = pool.getTokenBInfo();
      let tokenAMintStr = tokenA.mint.toBase58();
      let tokenBMintStr = tokenB.mint.toBase58();
      if (!poolMatchesRequestedPair(tokenAMintStr, tokenBMintStr, baseMint, quoteMint)) {
        if (req.poolAddress) {
          const fallbackAddr = await resolveVerifiedDexPoolAddress({
            connection,
            protocol: "orca",
            tokenMintA: baseMint,
            tokenMintB: quoteMint,
          });
          if (fallbackAddr && fallbackAddr !== poolAddr) {
            poolAddr = fallbackAddr;
            pool = await client.getPool(new PublicKey(poolAddr));
            tokenA = pool.getTokenAInfo();
            tokenB = pool.getTokenBInfo();
            tokenAMintStr = tokenA.mint.toBase58();
            tokenBMintStr = tokenB.mint.toBase58();
          }
        }
        if (!poolMatchesRequestedPair(tokenAMintStr, tokenBMintStr, baseMint, quoteMint)) {
          throw new ClmmCodedError(
            `Orca Whirlpool ${poolAddr} mints do not match requested pair ${pairSymbol}`,
            "POOL_MINT_MISMATCH",
            poolAddr
          );
        }
      }
      const data = pool.getData();
      const { isInvertedStableBase, tokenAWeight } =
        computeClmmTokenADepositWeight({
          mintA: tokenAMintStr,
          mintB: tokenBMintStr,
          lowerPct,
          upperPct,
        });
      const spotPriceDec = orca.PriceMath.sqrtPriceX64ToPrice(
        data.sqrtPrice,
        tokenA.decimals,
        tokenB.decimals
      );
      const spotPrice = spotPriceDec.toNumber();
      const lowerPriceDec = isInvertedStableBase
        ? spotPriceDec.div(1 + upperPct / 100)
        : spotPriceDec.mul(Math.max(0.05, 1 - lowerPct / 100));
      const upperPriceDec = isInvertedStableBase
        ? spotPriceDec.div(Math.max(0.05, 1 - lowerPct / 100))
        : spotPriceDec.mul(1 + upperPct / 100);
      const tickLower = orca.TickUtil.getInitializableTickIndex(
        orca.PriceMath.priceToTickIndex(
          lowerPriceDec,
          tokenA.decimals,
          tokenB.decimals
        ),
        data.tickSpacing
      );
      const tickUpper = orca.TickUtil.getInitializableTickIndex(
        orca.PriceMath.priceToTickIndex(
          upperPriceDec,
          tokenA.decimals,
          tokenB.decimals
        ),
        data.tickSpacing
      );
      if (tickLower >= tickUpper) {
        throw new Error("Computed Orca tick range is invalid (tickLower >= tickUpper)");
      }

      // Verify tick arrays are initialized on-chain before building openPosition
      const taLower = orca.PDAUtil.getTickArrayFromTickIndex(
        tickLower,
        data.tickSpacing,
        pool.getAddress(),
        orca.ORCA_WHIRLPOOL_PROGRAM_ID
      ).publicKey;
      const taUpper = orca.PDAUtil.getTickArrayFromTickIndex(
        tickUpper,
        data.tickSpacing,
        pool.getAddress(),
        orca.ORCA_WHIRLPOOL_PROGRAM_ID
      ).publicKey;
      const [taLowerInfo, taUpperInfo] = await connection.getMultipleAccountsInfo(
        [taLower, taUpper],
        "processed"
      );
      if (!taLowerInfo || !taUpperInfo) {
        throw new Error(
          `Orca tick array not initialized for range [-${lowerPct}%, +${upperPct}%] (ticks ${tickLower}..${tickUpper})`
        );
      }

      const tokenASpotUsd = await resolveClmmTokenASpotUsd({
        mintA: tokenAMintStr,
        mintB: tokenBMintStr,
        poolSpotPrice: spotPrice,
      });
      const desiredTokenAUi = resolveDesiredClmmTokenAUi({
        reqAmountUsd: req.amountUsd,
        reqInputAmountUi: req.inputAmountUi,
        reqInputMint: req.inputMint,
        tokenAMint: tokenAMintStr,
        tokenASpotUsd,
        tokenAWeight,
        poolAddress: poolAddr,
      });

      // The public simulation must exercise the requested size, including
      // large positions and low-priced tokens. A balance error is evidence.
      const effectiveTokenAUi = req.dryRunMode ? desiredTokenAUi : Math.max(0.0001, desiredTokenAUi);
      const inputTokenAmount = new BN(
        Math.max(1, Math.round(effectiveTokenAUi * 10 ** tokenA.decimals)).toString()
      );

      const tokenExtensionCtx =
        await orca.TokenExtensionUtil.buildTokenExtensionContext(
          ctx.fetcher,
          data
        );
      const quote = orca.increaseLiquidityQuoteByInputTokenWithParams({
        tokenMintA: tokenA.mint,
        tokenMintB: tokenB.mint,
        sqrtPrice: data.sqrtPrice,
        tickCurrentIndex: data.tickCurrentIndex,
        tickLowerIndex: tickLower,
        tickUpperIndex: tickUpper,
        inputTokenMint: tokenA.mint,
        inputTokenAmount,
        slippageTolerance: Percentage.fromFraction(slippageBps, 10_000),
        tokenExtensionCtx,
      });

      const sqrtSlippageBps = Math.max(20, slippageBps);
      const liqInput = {
        liquidityAmount: quote.liquidityAmount,
        tokenMaxA: quote.tokenMaxA,
        tokenMaxB: quote.tokenMaxB,
        minSqrtPrice: data.sqrtPrice
          .muln(Math.max(5_000, 10_000 - sqrtSlippageBps))
          .divn(10_000),
        maxSqrtPrice: data.sqrtPrice
          .muln(10_000 + sqrtSlippageBps)
          .divn(10_000),
      };

      const clientPositionMint = req.positionMint
        ? new PublicKey(req.positionMint)
        : undefined;
      const { positionMint, tx: txBuilder } = await pool.openPosition(
        tickLower,
        tickUpper,
        liqInput,
        userPubkey,
        userPubkey,
        clientPositionMint,
        TOKEN_2022_PROGRAM_ID
      );

      const payload = await txBuilder.compressIx(false);
      const { blockhash, lastValidBlockHeight } =
        await connection.getLatestBlockhash("processed");
      const v0 = new VersionedTransaction(
        new TransactionMessage({
          payerKey: userPubkey,
          recentBlockhash: blockhash,
          instructions: payload.instructions,
        }).compileToV0Message()
      );
      const allowedSigners = clientPositionMint
        ? [userPubkey, clientPositionMint]
        : [userPubkey, positionMint];
      assertOnlyAllowedSigners(v0, allowedSigners, "orca:lp-deposit");

      // If server generated the disposable one-time positionMint (client didn't pass one), partial-sign ONLY with that disposable NFT mint
      const extraSigners = payload.signers.filter(
        (s) => !s.publicKey.equals(userPubkey)
      );
      if (!clientPositionMint && extraSigners.length > 0) {
        v0.sign(extraSigners);
      }

      const txBase64 = Buffer.from(v0.serialize()).toString("base64");
      const simulation = await simulateVersionedTxBase64({
        txBase64,
        targetProgramId: programId,
        dryRunMode: req.dryRunMode,
        preferredRpcUrl: rpcUrl,
      });

      const requiredClientSigners = clientPositionMint
        ? [clientPositionMint.toBase58()]
        : [];
      const positionMintStr = positionMint.toBase58();
      const compiledTxs: BuiltProtocolTransaction[] = [
        {
          transactionBase64: txBase64,
          labelVi: `Mở vị thế & nạp LP Orca Whirlpool (${pairSymbol}, ticks ${tickLower}..${tickUpper})`,
          labelEn: `Open & deposit Orca Whirlpool LP (${pairSymbol}, ticks ${tickLower}..${tickUpper})`,
          lastValidBlockHeight,
          requiredClientSigners,
          positionMint: positionMintStr,
        },
      ];

      const previewSpotUsd =
        isInvertedStableBase && spotPrice > 0
          ? 1 / spotPrice
          : tokenASpotUsd > 0
            ? tokenASpotUsd
            : spotPrice;

      return {
        poolAddr,
        compiledTxs,
        simulation,
        bundleWarningVi: null as string | null,
        bundleWarningEn: null as string | null,
        tickLower,
        tickUpper,
        baseDecimals: isInvertedStableBase ? tokenB.decimals : tokenA.decimals,
        baseAmountUi: isInvertedStableBase
          ? Number(quote.tokenEstB.toString()) / 10 ** tokenB.decimals
          : Number(quote.tokenEstA.toString()) / 10 ** tokenA.decimals,
        quoteUsd: isInvertedStableBase
          ? Number(quote.tokenEstA.toString()) / 10 ** tokenA.decimals
          : Number(quote.tokenEstB.toString()) / 10 ** tokenB.decimals,
        spotPrice,
        previewSpotUsd,
        positionMintStr,
        requiredClientSigners,
      };
    });

    const ok = built.simulation.ok;
    const lpDepositSplit =
      actionKind === "lp-deposit" && built.previewSpotUsd > 0
        ? computeClmmDepositPreview(
            req.amountUsd ?? 500,
            built.previewSpotUsd,
            req.rangePct ?? lowerPct,
            baseSymbol,
            {
              baseDecimals: built.baseDecimals,
              lowerRangePct: lowerPct,
              upperRangePct: upperPct,
              poolVerifiedOnChain: true,
              poolOwnerProgram: PROTOCOL_PROGRAM_IDS.orca.label,
            }
          )
        : null;
    const deepLink = buildProtocolDeepLink("orca", {
      inputMint: req.inputMint,
      outputMint: req.outputMint,
      poolAddress: built.poolAddr,
      outputSymbol: baseSymbol,
    });

    return {
      ok,
      protocol: "orca",
      protocolLabel: PROTOCOL_PROGRAM_IDS.orca.label,
      actionKind,
      transactions: ok ? built.compiledTxs : [],
      simulation: built.simulation,
      inAmountUi: Number(built.baseAmountUi.toFixed(6)),
      outAmountUi:
        lpDepositSplit?.baseTokenAmount ?? Number(built.baseAmountUi.toFixed(6)),
      outAmountRaw: null,
      outSymbol: formatClmmPoolSymbol(pairSymbol, quoteSymbol, "LP"),
      priceImpactPct: 0,
      routeLabels: [
        actionKind === "lp-withdraw"
          ? "Orca Whirlpool (closePosition)"
          : "Orca Whirlpool (openPosition + increaseLiquidityV2)",
      ],
      poolAddress: built.poolAddr,
      tickLower: built.tickLower,
      tickUpper: built.tickUpper,
      lpDepositSplit,
      verifiedProgramId: programId,
      verifiedProgramName: PROTOCOL_PROGRAM_IDS.orca.label,
      summaryVi: ok
        ? `✓ Đã build & mô phỏng CPI thật Orca Whirlpool (ticks ${built.tickLower}..${built.tickUpper} · ${built.simulation.unitsConsumed?.toLocaleString("en-US") ?? "—"} CU).`
        : `Mô phỏng CPI Orca Whirlpool thất bại: ${built.simulation.errSummary ?? "Lỗi RPC"}`,
      summaryEn: ok
        ? `✓ Built & simulated real Orca Whirlpool CPI (ticks ${built.tickLower}..${built.tickUpper} · ${built.simulation.unitsConsumed?.toLocaleString("en-US") ?? "—"} CU).`
        : `Orca Whirlpool CPI simulation failed: ${built.simulation.errSummary ?? "RPC error"}`,
      warningVi: ok ? built.bundleWarningVi : built.simulation.errSummary,
      warningEn: ok ? built.bundleWarningEn : built.simulation.errSummary,
      solscanUrl: buildSolscanProgramOrAccountUrl("orca", built.poolAddr),
      deepLinkUrl: deepLink.url,
      deepLinkLabel: deepLink.label,
      latencyMs: Math.max(1, Date.now() - startedAt),
      ...(ok
        ? {}
        : {
            error: built.simulation.errSummary ?? "Orca CPI simulation failed",
            code: "SIMULATION_FAILED",
          }),
    };
  } catch (err) {
    if (err instanceof ClmmCodedError) {
      return makeClmmFailure(
        "orca",
        actionKind,
        req,
        startedAt,
        err.message,
        err.code,
        err.poolAddress ?? req.poolAddress ?? null
      );
    }
    return makeClmmFailure(
      "orca",
      actionKind,
      req,
      startedAt,
      sanitizeProtocolTxError(err, "Orca Whirlpool transaction build failed"),
      "ORCA_TX_BUILD_FAILED",
      req.poolAddress ?? null
    );
  }
}

/**
 * Builds & simulates a REAL Raydium CLMM V0 `VersionedTransaction`
 * (`CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK`).
 */
export async function buildRaydiumProtocolTx(
  req: ProtocolTxRequest
): Promise<ProtocolTxResponse> {
  const startedAt = Date.now();
  const actionKind: "lp-deposit" | "lp-withdraw" =
    req.actionKind === "lp-withdraw" ? "lp-withdraw" : "lp-deposit";
  const programId = PROTOCOL_PROGRAM_IDS.raydium.programId;
  const { baseMint, quoteMint, baseSymbol, quoteSymbol, pairSymbol } =
    resolveClmmPairMints(req);

  try {
    const userPubkey = new PublicKey(req.userPublicKey);
    const lowerPct = req.lowerRangePct ?? req.rangePct ?? 15;
    const upperPct = req.upperRangePct ?? req.rangePct ?? 15;
    const slippageBps = normalizeClmmSlippageBps(req.slippageBps);

    const built = await withFailoverConnection(async ({ connection, rpcUrl }) => {
      let poolAddr = await resolveVerifiedDexPoolAddress({
        connection,
        protocol: "raydium",
        tokenMintA: baseMint,
        tokenMintB: quoteMint,
        hintPoolAddress: req.poolAddress,
      });
      if (!poolAddr) {
        throw new Error(
          `No verified on-chain Raydium CLMM pool found for ${pairSymbol}`
        );
      }

      const raydium = await Raydium.load({
        owner: userPubkey,
        connection,
        cluster: "mainnet",
        disableFeatureCheck: true,
        disableLoadToken: true,
        blockhashCommitment: "processed",
      });
      let poolData = await raydium.clmm.getPoolInfoFromRpc(poolAddr);
      let { poolInfo, poolKeys } = poolData;
      if (
        !poolMatchesRequestedPair(
          poolInfo.mintA.address,
          poolInfo.mintB.address,
          baseMint,
          quoteMint
        )
      ) {
        if (req.poolAddress) {
          const fallbackAddr = await resolveVerifiedDexPoolAddress({
            connection,
            protocol: "raydium",
            tokenMintA: baseMint,
            tokenMintB: quoteMint,
          });
          if (fallbackAddr && fallbackAddr !== poolAddr) {
            poolAddr = fallbackAddr;
            poolData = await raydium.clmm.getPoolInfoFromRpc(poolAddr);
            poolInfo = poolData.poolInfo;
            poolKeys = poolData.poolKeys;
          }
        }
        if (
          !poolMatchesRequestedPair(
            poolInfo.mintA.address,
            poolInfo.mintB.address,
            baseMint,
            quoteMint
          )
        ) {
          throw new ClmmCodedError(
            `Raydium CLMM pool ${poolAddr} mints do not match requested pair ${pairSymbol}`,
            "POOL_MINT_MISMATCH",
            poolAddr
          );
        }
      }

      // Pre-populate exact mintA & mintB ATAs via non-indexed `getMultipleAccountsInfo`
      // to avoid `getTokenAccountsByOwner` 403 restrictions AND prevent Raydium SDK from
      // opening leaked server-side `onAccountChange` WebSocket listeners.
      if (actionKind === "lp-deposit") {
        const mintAPk = new PublicKey(poolInfo.mintA.address);
        const mintBPk = new PublicKey(poolInfo.mintB.address);
        const progA = new PublicKey(poolInfo.mintA.programId);
        const progB = new PublicKey(poolInfo.mintB.programId);
        const ataA = getAssociatedTokenAddressSync(mintAPk, userPubkey, false, progA);
        const ataB = getAssociatedTokenAddressSync(mintBPk, userPubkey, false, progB);
        const [solInfo, ataAInfo, ataBInfo] = await connection.getMultipleAccountsInfo(
          [userPubkey, ataA, ataB],
          "processed"
        );
        const rawTokenList: Array<{
          pubkey: PublicKey;
          account: NonNullable<typeof ataAInfo>;
        }> = [];
        if (ataAInfo) rawTokenList.push({ pubkey: ataA, account: ataAInfo });
        if (ataBInfo) rawTokenList.push({ pubkey: ataB, account: ataBInfo });
        const parsedAccounts = parseTokenAccountResp({
          owner: userPubkey,
          solAccountResp: solInfo,
          tokenAccountResp: { context: { slot: 0 }, value: rawTokenList },
        });
        raydium.account.updateTokenAccount(parsedAccounts);
      }

      if (actionKind === "lp-withdraw") {
        const ownerPositions = await raydium.clmm.getOwnerPositionInfo({
          programId: new PublicKey(programId),
        });
        const targetPos = ownerPositions.find(
          (p) =>
            (req.positionMint && p.nftMint.toBase58() === req.positionMint) ||
            p.poolId.toBase58() === poolAddr
        );
        if (!targetPos) {
          throw new Error(
            "No open Raydium CLMM position found in connected wallet for this pool"
          );
        }
        const withdrawEpochInfo = await connection.getEpochInfo("processed");
        const withdrawAmounts = await PoolUtils.getAmountsFromLiquidity({
          epochInfo: withdrawEpochInfo,
          poolInfo,
          tickLower: targetPos.tickLower,
          tickUpper: targetPos.tickUpper,
          liquidity: targetPos.liquidity,
          slippage: slippageBps / 10_000,
          add: false,
        });
        const minFactorBps = new BN(Math.max(0, 10_000 - slippageBps));
        const amountMinA = withdrawAmounts.amountA.amount
          .mul(minFactorBps)
          .div(new BN(10_000));
        const amountMinB = withdrawAmounts.amountB.amount
          .mul(minFactorBps)
          .div(new BN(10_000));
        const buildData = await raydium.clmm.decreaseLiquidity({
          poolInfo,
          poolKeys,
          ownerPosition: targetPos,
          ownerInfo: { useSOLBalance: true, closePosition: true },
          liquidity: targetPos.liquidity,
          amountMinA,
          amountMinB,
          txVersion: TxVersion.V0,
        });
        const { transaction } = buildData;
        assertOnlyAllowedSigners(transaction, [userPubkey], "raydium:lp-withdraw");
        const maybeWithdrawLvh = (
          buildData as { lastValidBlockHeight?: unknown }
        ).lastValidBlockHeight;
        const lastValidBlockHeight =
          typeof maybeWithdrawLvh === "number" &&
          Number.isFinite(maybeWithdrawLvh) &&
          maybeWithdrawLvh > 0
            ? maybeWithdrawLvh
            : (await connection.getLatestBlockhash("confirmed"))
                .lastValidBlockHeight;
        const txBase64 = Buffer.from(transaction.serialize()).toString("base64");
        const simulation = await simulateVersionedTxBase64({
          txBase64,
          targetProgramId: programId,
          dryRunMode: req.dryRunMode,
          preferredRpcUrl: rpcUrl,
        });
        return {
          poolAddr,
          txBase64,
          lastValidBlockHeight,
          simulation,
          tickLower: targetPos.tickLower,
          tickUpper: targetPos.tickUpper,
          spotPrice: Number(poolInfo.price),
          previewSpotUsd: 0,
          baseAmountUi: 0,
          positionMintStr: targetPos.nftMint.toBase58(),
          requiredClientSigners: [] as string[],
        };
      }

      const mintAStr = poolInfo.mintA.address;
      const mintBStr = poolInfo.mintB.address;
      const { isInvertedStableBase, tokenAWeight } =
        computeClmmTokenADepositWeight({
          mintA: mintAStr,
          mintB: mintBStr,
          lowerPct,
          upperPct,
        });
      const currentPrice = new Decimal(poolInfo.price);
      const spotPrice = currentPrice.toNumber();
      const lowerPriceDec = isInvertedStableBase
        ? currentPrice.div(1 + upperPct / 100)
        : currentPrice.mul(Math.max(0.05, 1 - lowerPct / 100));
      const upperPriceDec = isInvertedStableBase
        ? currentPrice.div(Math.max(0.05, 1 - lowerPct / 100))
        : currentPrice.mul(1 + upperPct / 100);
      const { tick: rawLowerTick } = RaydiumTickUtil.getPriceAndTick({
        price: lowerPriceDec,
        mintADecimals: poolInfo.mintA.decimals,
        mintBDecimals: poolInfo.mintB.decimals,
        zeroForOne: true,
        tickSpacing: poolInfo.config.tickSpacing,
      });
      const { tick: rawUpperTick } = RaydiumTickUtil.getPriceAndTick({
        price: upperPriceDec,
        mintADecimals: poolInfo.mintA.decimals,
        mintBDecimals: poolInfo.mintB.decimals,
        zeroForOne: true,
        tickSpacing: poolInfo.config.tickSpacing,
      });
      const tickLower = Math.min(rawLowerTick, rawUpperTick);
      const tickUpper = Math.max(rawLowerTick, rawUpperTick);

      const mintASpotUsd = await resolveClmmTokenASpotUsd({
        mintA: mintAStr,
        mintB: mintBStr,
        poolSpotPrice: spotPrice,
      });
      const desiredMintAUi = resolveDesiredClmmTokenAUi({
        reqAmountUsd: req.amountUsd,
        reqInputAmountUi: req.inputAmountUi,
        reqInputMint: req.inputMint,
        tokenAMint: mintAStr,
        tokenASpotUsd: mintASpotUsd,
        tokenAWeight,
        poolAddress: poolAddr,
      });
      const effectiveMintAUi = req.dryRunMode ? desiredMintAUi : Math.max(0.0001, desiredMintAUi);

      const baseAmount = new BN(
        Math.max(1, Math.round(effectiveMintAUi * 10 ** poolInfo.mintA.decimals)).toString()
      );
      const epochInfo = await connection.getEpochInfo("processed");
      const liqQuote = await PoolUtils.getLiquidityAmountOutFromAmountIn({
        poolInfo,
        slippage: slippageBps / 10_000,
        inputA: true,
        tickUpper,
        tickLower,
        amount: baseAmount,
        add: true,
        amountHasFee: true,
        epochInfo,
      });
      // Raydium SDK's amountSlippageB applies (1 - slippage); compute exact upper bound with +(slippageBps + 200bps buffer)
      const upperSlippageMult = 10_000 + Math.max(20, slippageBps);
      const otherAmountMax = BN.max(
        liqQuote.amountB.amount,
        liqQuote.amountSlippageB.amount
      )
        .muln(upperSlippageMult)
        .divn(10_000);

      const clientPositionMint = req.positionMint
        ? new PublicKey(req.positionMint)
        : undefined;

      // Support client-generated ephemeral `positionMint` via `getEphemeralSigners`
      // so ZERO server-side keypair is generated or signed when client provides positionMint!
      const buildData = await raydium.clmm.openPositionFromBase({
        poolInfo,
        poolKeys,
        tickUpper,
        tickLower,
        base: "MintA",
        ownerInfo: { useSOLBalance: true },
        baseAmount,
        otherAmountMax,
        txVersion: TxVersion.V0,
        nft2022: true,
        ...(clientPositionMint
          ? { getEphemeralSigners: async () => [clientPositionMint] }
          : {}),
      });
      const { transaction, extInfo, signers } = buildData;
      const maybeDepositLvh = (buildData as { lastValidBlockHeight?: unknown })
        .lastValidBlockHeight;
      const lastValidBlockHeight =
        typeof maybeDepositLvh === "number" &&
        Number.isFinite(maybeDepositLvh) &&
        maybeDepositLvh > 0
          ? maybeDepositLvh
          : (await connection.getLatestBlockhash("confirmed"))
              .lastValidBlockHeight;

      const resolvedNftMint = clientPositionMint ?? extInfo?.nftMint ?? null;
      const allowedSigners = resolvedNftMint
        ? [userPubkey, resolvedNftMint]
        : [userPubkey];
      assertOnlyAllowedSigners(transaction, allowedSigners, "raydium:lp-deposit");

      // Sign ONLY disposable server-generated nftMint when client did NOT supply `positionMint`
      const ephemeralSigners = (signers ?? []).filter(
        (s) => !s.publicKey.equals(userPubkey)
      );
      if (!clientPositionMint && ephemeralSigners.length > 0) {
        transaction.sign(ephemeralSigners);
      }

      const txBase64 = Buffer.from(transaction.serialize()).toString("base64");
      const simulation = await simulateVersionedTxBase64({
        txBase64,
        targetProgramId: programId,
        dryRunMode: req.dryRunMode,
        preferredRpcUrl: rpcUrl,
      });

      const previewSpotUsd =
        isInvertedStableBase && spotPrice > 0
          ? 1 / spotPrice
          : mintASpotUsd > 0
            ? mintASpotUsd
            : spotPrice;

      return {
        poolAddr,
        txBase64,
        lastValidBlockHeight,
        simulation,
        tickLower,
        tickUpper,
        spotPrice,
        previewSpotUsd,
        baseDecimals: isInvertedStableBase ? poolInfo.mintB.decimals : poolInfo.mintA.decimals,
        baseAmountUi: isInvertedStableBase
          ? Number(liqQuote.amountB.amount.toString()) / 10 ** poolInfo.mintB.decimals
          : effectiveMintAUi,
        positionMintStr: resolvedNftMint?.toBase58() ?? null,
        requiredClientSigners: clientPositionMint
          ? [clientPositionMint.toBase58()]
          : [],
      };
    });

    const ok = built.simulation.ok;
    const lpDepositSplit =
      actionKind === "lp-deposit" && built.previewSpotUsd > 0
        ? computeClmmDepositPreview(
            req.amountUsd ?? 500,
            built.previewSpotUsd,
            req.rangePct ?? lowerPct,
            baseSymbol,
            {
              baseDecimals: built.baseDecimals,
              lowerRangePct: lowerPct,
              upperRangePct: upperPct,
              poolVerifiedOnChain: true,
              poolOwnerProgram: PROTOCOL_PROGRAM_IDS.raydium.label,
            }
          )
        : null;
    const deepLink = buildProtocolDeepLink("raydium", {
      inputMint: req.inputMint,
      outputMint: req.outputMint,
      poolAddress: built.poolAddr,
      outputSymbol: baseSymbol,
    });

    return {
      ok,
      protocol: "raydium",
      protocolLabel: PROTOCOL_PROGRAM_IDS.raydium.label,
      actionKind,
      transactions: ok
        ? [
            {
              transactionBase64: built.txBase64,
              labelVi:
                actionKind === "lp-withdraw"
                  ? `Rút & đóng vị thế LP Raydium CLMM`
                  : `Mở vị thế & nạp LP Raydium CLMM (${pairSymbol}, ticks ${built.tickLower}..${built.tickUpper})`,
              labelEn:
                actionKind === "lp-withdraw"
                  ? `Withdraw & close Raydium CLMM LP position`
                  : `Open & deposit Raydium CLMM LP (${pairSymbol}, ticks ${built.tickLower}..${built.tickUpper})`,
              lastValidBlockHeight: built.lastValidBlockHeight,
              requiredClientSigners: built.requiredClientSigners,
              positionMint: built.positionMintStr,
            },
          ]
        : [],
      simulation: built.simulation,
      inAmountUi: Number(built.baseAmountUi.toFixed(6)),
      outAmountUi:
        lpDepositSplit?.baseTokenAmount ?? Number(built.baseAmountUi.toFixed(6)),
      outAmountRaw: null,
      outSymbol: formatClmmPoolSymbol(pairSymbol, quoteSymbol, "LP"),
      priceImpactPct: 0,
      routeLabels: [
        actionKind === "lp-withdraw"
          ? "Raydium CLMM (decreaseLiquidity)"
          : "Raydium CLMM (openPositionFromBase)",
      ],
      poolAddress: built.poolAddr,
      tickLower: built.tickLower,
      tickUpper: built.tickUpper,
      lpDepositSplit,
      verifiedProgramId: programId,
      verifiedProgramName: PROTOCOL_PROGRAM_IDS.raydium.label,
      summaryVi: ok
        ? `✓ Đã build & mô phỏng CPI thật Raydium CLMM (ticks ${built.tickLower}..${built.tickUpper} · ${built.simulation.unitsConsumed?.toLocaleString("en-US") ?? "—"} CU).`
        : `Mô phỏng CPI Raydium CLMM thất bại: ${built.simulation.errSummary ?? "Lỗi RPC"}`,
      summaryEn: ok
        ? `✓ Built & simulated real Raydium CLMM CPI (ticks ${built.tickLower}..${built.tickUpper} · ${built.simulation.unitsConsumed?.toLocaleString("en-US") ?? "—"} CU).`
        : `Raydium CLMM CPI simulation failed: ${built.simulation.errSummary ?? "RPC error"}`,
      warningVi: ok ? null : built.simulation.errSummary,
      warningEn: ok ? null : built.simulation.errSummary,
      solscanUrl: buildSolscanProgramOrAccountUrl("raydium", built.poolAddr),
      deepLinkUrl: deepLink.url,
      deepLinkLabel: deepLink.label,
      latencyMs: Math.max(1, Date.now() - startedAt),
      ...(ok
        ? {}
        : {
            error:
              built.simulation.errSummary ?? "Raydium CLMM CPI simulation failed",
            code: "SIMULATION_FAILED",
          }),
    };
  } catch (err) {
    if (err instanceof ClmmCodedError) {
      return makeClmmFailure(
        "raydium",
        actionKind,
        req,
        startedAt,
        err.message,
        err.code,
        err.poolAddress ?? req.poolAddress ?? null
      );
    }
    return makeClmmFailure(
      "raydium",
      actionKind,
      req,
      startedAt,
      sanitizeProtocolTxError(err, "Raydium CLMM transaction build failed"),
      "RAYDIUM_TX_BUILD_FAILED",
      req.poolAddress ?? null
    );
  }
}

/**
 * Builds & simulates a REAL Meteora DLMM V0 `VersionedTransaction`
 * (`LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo`).
 */
export async function buildMeteoraProtocolTx(
  req: ProtocolTxRequest
): Promise<ProtocolTxResponse> {
  const startedAt = Date.now();
  const actionKind: "lp-deposit" | "lp-withdraw" =
    req.actionKind === "lp-withdraw" ? "lp-withdraw" : "lp-deposit";
  const programId = PROTOCOL_PROGRAM_IDS.meteora.programId;
  const { baseMint, quoteMint, baseSymbol, quoteSymbol, pairSymbol } =
    resolveClmmPairMints(req);

  try {
    const DLMM = loadMeteoraDlmm();
    const userPubkey = new PublicKey(req.userPublicKey);
    const lowerPct = req.lowerRangePct ?? req.rangePct ?? 15;
    const upperPct = req.upperRangePct ?? req.rangePct ?? 15;
    const slippageBps = normalizeClmmSlippageBps(req.slippageBps);
    const slippagePct = slippageBps / 100;

    const built = await withFailoverConnection(async ({ connection, rpcUrl }) => {
      let poolAddr = await resolveVerifiedDexPoolAddress({
        connection,
        protocol: "meteora",
        tokenMintA: baseMint,
        tokenMintB: quoteMint,
        hintPoolAddress: req.poolAddress,
      });
      if (!poolAddr) {
        throw new Error(
          `No verified on-chain Meteora DLMM pool found for ${pairSymbol}`
        );
      }

      let dlmmPool = await DLMM.create(connection, new PublicKey(poolAddr));
      if (
        !poolMatchesRequestedPair(
          dlmmPool.lbPair.tokenXMint.toBase58(),
          dlmmPool.lbPair.tokenYMint.toBase58(),
          baseMint,
          quoteMint
        )
      ) {
        if (req.poolAddress) {
          const fallbackAddr = await resolveVerifiedDexPoolAddress({
            connection,
            protocol: "meteora",
            tokenMintA: baseMint,
            tokenMintB: quoteMint,
          });
          if (fallbackAddr && fallbackAddr !== poolAddr) {
            poolAddr = fallbackAddr;
            dlmmPool = await DLMM.create(connection, new PublicKey(poolAddr));
          }
        }
        if (
          !poolMatchesRequestedPair(
            dlmmPool.lbPair.tokenXMint.toBase58(),
            dlmmPool.lbPair.tokenYMint.toBase58(),
            baseMint,
            quoteMint
          )
        ) {
          throw new ClmmCodedError(
            `Meteora DLMM pool ${poolAddr} mints do not match requested pair ${pairSymbol}`,
            "POOL_MINT_MISMATCH",
            poolAddr
          );
        }
      }
      const activeBin = await dlmmPool.getActiveBin();
      const spotPrice = Number(activeBin.pricePerToken) || Number(activeBin.price) || 0;

      if (actionKind === "lp-withdraw") {
        const { userPositions } = await dlmmPool.getPositionsByUserAndLbPair(
          userPubkey
        );
        const target =
          (req.positionAddress
            ? userPositions.find(
                (p) => p.publicKey.toBase58() === req.positionAddress
              )
            : userPositions[0]) ?? null;
        if (!target) {
          throw new Error(
            "No open Meteora DLMM position found in connected wallet for this pool"
          );
        }
        const removeResult = await dlmmPool.removeLiquidity({
          position: target.publicKey,
          user: userPubkey,
          fromBinId: target.positionData.lowerBinId,
          toBinId: target.positionData.upperBinId,
          bps: new BN(10_000),
          shouldClaimAndClose: true,
        });
        const removeTxs = Array.isArray(removeResult)
          ? removeResult
          : [removeResult];
        if (removeTxs.length === 0) {
          throw new Error(
            "Meteora removeLiquidity returned no withdraw/close transactions"
          );
        }

        const { blockhash, lastValidBlockHeight } =
          await connection.getLatestBlockhash("processed");
        const positionPubkeyStr = target.publicKey.toBase58();
        const compiledTxs: BuiltProtocolTransaction[] = [];

        for (let i = 0; i < removeTxs.length; i += 1) {
          const v0 = new VersionedTransaction(
            new TransactionMessage({
              payerKey: userPubkey,
              recentBlockhash: blockhash,
              instructions: removeTxs[i].instructions,
            }).compileToV0Message()
          );
          assertOnlyAllowedSigners(
            v0,
            [userPubkey],
            `meteora:lp-withdraw:tx${i + 1}`
          );
          const txBase64 = Buffer.from(v0.serialize()).toString("base64");
          const stepSuffix =
            removeTxs.length > 1 ? ` (${i + 1}/${removeTxs.length})` : "";
          compiledTxs.push({
            transactionBase64: txBase64,
            labelVi: `Rút & đóng vị thế Meteora DLMM${stepSuffix}`,
            labelEn: `Withdraw & close Meteora DLMM position${stepSuffix}`,
            lastValidBlockHeight,
            requiredClientSigners: [],
            positionMint: positionPubkeyStr,
          });
        }

        const multiSim = await simulateMultiTxBundle({
          compiledTxs,
          targetProgramId: programId,
          dryRunMode: req.dryRunMode,
          preferredRpcUrl: rpcUrl,
          protocolLabel: PROTOCOL_PROGRAM_IDS.meteora.label,
        });
        return {
          poolAddr,
          compiledTxs,
          simulation: multiSim.simulation,
          bundleWarningVi: multiSim.warningVi,
          bundleWarningEn: multiSim.warningEn,
          binRange: null as MeteoraDlmmBinRangeResult | null,
          minBinId: target.positionData.lowerBinId,
          maxBinId: target.positionData.upperBinId,
          spotPrice,
          previewSpotUsd: 0,
          baseAmountUi: 0,
          positionPubkeyStr,
          requiredClientSigners: [] as string[],
        };
      }

      const tokenXMintStr = dlmmPool.lbPair.tokenXMint.toBase58();
      const tokenYMintStr = dlmmPool.lbPair.tokenYMint.toBase58();
      const isInvertedStableBase =
        USD_PEGGED_MINTS.has(tokenXMintStr) && !USD_PEGGED_MINTS.has(tokenYMintStr);

      // Compute bin range from lowerPct/upperPct & binStep, capped to single-TX Meteora bin limit (<= 60 bins),
      // and derive ACTUAL on-chain lower/upper percentage bounds so splits & warnings are 100% honest.
      const binStep = Math.max(1, dlmmPool.lbPair.binStep);
      const binRange = computeMeteoraDlmmBinRange({
        activeBinId: activeBin.binId,
        binStep,
        lowerPct,
        upperPct,
        isInvertedStableBase,
        maxBinsPerPosition: DLMM.MAX_BINS_PER_POSITION || 69,
      });
      const { minBinId, maxBinId, actualRangeLowPct, actualRangeHighPct } = binRange;
      const { tokenAWeight: tokenXWeight } = computeClmmTokenADepositWeight({
        mintA: tokenXMintStr,
        mintB: tokenYMintStr,
        lowerPct: actualRangeLowPct,
        upperPct: actualRangeHighPct,
      });

      const tokenXDecimals =
        dlmmPool.tokenX.mint?.decimals ?? dlmmPool.tokenX.decimal ?? 9;
      const tokenYDecimals =
        dlmmPool.tokenY.mint?.decimals ?? dlmmPool.tokenY.decimal ?? 9;
      const tokenXSpotUsd = await resolveClmmTokenASpotUsd({
        mintA: tokenXMintStr,
        mintB: tokenYMintStr,
        poolSpotPrice: spotPrice,
      });
      const desiredXUi = resolveDesiredClmmTokenAUi({
        reqAmountUsd: req.amountUsd,
        reqInputAmountUi: req.inputAmountUi,
        reqInputMint: req.inputMint,
        tokenAMint: tokenXMintStr,
        tokenASpotUsd: tokenXSpotUsd,
        tokenAWeight: tokenXWeight,
        poolAddress: poolAddr,
      });
      const effectiveXUi = req.dryRunMode ? desiredXUi : Math.max(0.0001, desiredXUi);
      const totalXAmount = new BN(
        Math.max(1, Math.round(effectiveXUi * 10 ** tokenXDecimals)).toString()
      );
      const totalYAmount = DLMM.autoFillYByStrategy(
        activeBin.binId,
        binStep,
        totalXAmount,
        activeBin.xAmount,
        activeBin.yAmount,
        minBinId,
        maxBinId,
        DLMM.StrategyType.Spot
      );

      const clientPosPubkey = req.positionMint
        ? new PublicKey(req.positionMint)
        : null;
      const serverPosKp = clientPosPubkey ? null : Keypair.generate();
      const positionPubKey = clientPosPubkey ?? serverPosKp!.publicKey;

      const legacyTx =
        await dlmmPool.initializePositionAndAddLiquidityByStrategy({
          positionPubKey,
          user: userPubkey,
          totalXAmount,
          totalYAmount,
          strategy: {
            maxBinId,
            minBinId,
            strategyType: DLMM.StrategyType.Spot,
          },
          slippage: slippagePct,
        });

      const { blockhash, lastValidBlockHeight } =
        await connection.getLatestBlockhash("processed");
      const v0 = new VersionedTransaction(
        new TransactionMessage({
          payerKey: userPubkey,
          recentBlockhash: blockhash,
          instructions: legacyTx.instructions,
        }).compileToV0Message()
      );
      assertOnlyAllowedSigners(
        v0,
        [userPubkey, positionPubKey],
        "meteora:lp-deposit"
      );
      if (serverPosKp) {
        v0.sign([serverPosKp]);
      }

      const txBase64 = Buffer.from(v0.serialize()).toString("base64");
      const simulation = await simulateVersionedTxBase64({
        txBase64,
        targetProgramId: programId,
        dryRunMode: req.dryRunMode,
        preferredRpcUrl: rpcUrl,
      });

      const positionPubkeyStr = positionPubKey.toBase58();
      const requiredClientSigners = clientPosPubkey
        ? [clientPosPubkey.toBase58()]
        : [];
      const compiledTxs: BuiltProtocolTransaction[] = [
        {
          transactionBase64: txBase64,
          labelVi: `Mở vị thế & nạp LP Meteora DLMM (${pairSymbol}, bins ${minBinId}..${maxBinId})`,
          labelEn: `Open & deposit Meteora DLMM LP (${pairSymbol}, bins ${minBinId}..${maxBinId})`,
          lastValidBlockHeight,
          requiredClientSigners,
          positionMint: positionPubkeyStr,
        },
      ];

      const previewSpotUsd =
        isInvertedStableBase && spotPrice > 0
          ? 1 / spotPrice
          : tokenXSpotUsd > 0
            ? tokenXSpotUsd
            : spotPrice;

      return {
        poolAddr,
        compiledTxs,
        simulation,
        bundleWarningVi: binRange.warningVi,
        bundleWarningEn: binRange.warningEn,
        binRange: binRange as MeteoraDlmmBinRangeResult | null,
        minBinId,
        maxBinId,
        spotPrice,
        previewSpotUsd,
        baseDecimals: isInvertedStableBase ? tokenYDecimals : tokenXDecimals,
        baseAmountUi: isInvertedStableBase
          ? Number(totalYAmount.toString()) / 10 ** tokenYDecimals
          : effectiveXUi,
        positionPubkeyStr,
        requiredClientSigners,
      };
    });

    const ok = built.simulation.ok;
    const effectiveLowerPct = built.binRange?.actualRangeLowPct ?? lowerPct;
    const effectiveUpperPct = built.binRange?.actualRangeHighPct ?? upperPct;
    const effectiveMidRangePct = Number(
      ((effectiveLowerPct + effectiveUpperPct) / 2).toFixed(2)
    );
    const lpDepositSplit =
      actionKind === "lp-deposit" && built.previewSpotUsd > 0
        ? computeClmmDepositPreview(
            req.amountUsd ?? 500,
            built.previewSpotUsd,
            effectiveMidRangePct,
            baseSymbol,
            {
              baseDecimals: built.baseDecimals,
              lowerRangePct: effectiveLowerPct,
              upperRangePct: effectiveUpperPct,
              poolVerifiedOnChain: true,
              poolOwnerProgram: PROTOCOL_PROGRAM_IDS.meteora.label,
            }
          )
        : null;
    const deepLink = buildProtocolDeepLink("meteora", {
      inputMint: req.inputMint,
      outputMint: req.outputMint,
      poolAddress: built.poolAddr,
      outputSymbol: baseSymbol,
    });
    const clampedRange =
      built.binRange?.wasClamped
        ? {
            requestedLowPct: built.binRange.requestedRangeLowPct,
            requestedHighPct: built.binRange.requestedRangeHighPct,
            actualLowPct: built.binRange.actualRangeLowPct,
            actualHighPct: built.binRange.actualRangeHighPct,
            maxSpan: built.binRange.maxSpan,
            lowerBins: built.binRange.lowerBins,
            upperBins: built.binRange.upperBins,
          }
        : undefined;
    const rangeTagSummary = clampedRange
      ? ` · [-${clampedRange.actualLowPct.toFixed(2)}%, +${clampedRange.actualHighPct.toFixed(2)}%]`
      : "";

    const meteoraResponse: ProtocolTxResponse & {
      clampedRange?: typeof clampedRange;
    } = {
      ok,
      protocol: "meteora",
      protocolLabel: PROTOCOL_PROGRAM_IDS.meteora.label,
      actionKind,
      transactions: ok ? built.compiledTxs : [],
      simulation: built.simulation,
      inAmountUi: Number(built.baseAmountUi.toFixed(6)),
      outAmountUi:
        lpDepositSplit?.baseTokenAmount ?? Number(built.baseAmountUi.toFixed(6)),
      outAmountRaw: null,
      outSymbol: formatClmmPoolSymbol(pairSymbol, quoteSymbol, "DLMM"),
      priceImpactPct: 0,
      routeLabels: [
        actionKind === "lp-withdraw"
          ? "Meteora DLMM (removeLiquidity)"
          : "Meteora DLMM (initializePositionAndAddLiquidity)",
      ],
      poolAddress: built.poolAddr,
      tickLower: built.minBinId,
      tickUpper: built.maxBinId,
      lpDepositSplit,
      verifiedProgramId: programId,
      verifiedProgramName: PROTOCOL_PROGRAM_IDS.meteora.label,
      summaryVi: ok
        ? `✓ Đã build & mô phỏng CPI thật Meteora DLMM (bins ${built.minBinId}..${built.maxBinId}${rangeTagSummary} · ${built.simulation.unitsConsumed?.toLocaleString("en-US") ?? "—"} CU).`
        : `Mô phỏng CPI Meteora DLMM thất bại: ${built.simulation.errSummary ?? "Lỗi RPC"}`,
      summaryEn: ok
        ? `✓ Built & simulated real Meteora DLMM CPI (bins ${built.minBinId}..${built.maxBinId}${rangeTagSummary} · ${built.simulation.unitsConsumed?.toLocaleString("en-US") ?? "—"} CU).`
        : `Meteora DLMM CPI simulation failed: ${built.simulation.errSummary ?? "RPC error"}`,
      warningVi: ok ? built.bundleWarningVi : built.simulation.errSummary,
      warningEn: ok ? built.bundleWarningEn : built.simulation.errSummary,
      solscanUrl: buildSolscanProgramOrAccountUrl("meteora", built.poolAddr),
      deepLinkUrl: deepLink.url,
      deepLinkLabel: deepLink.label,
      latencyMs: Math.max(1, Date.now() - startedAt),
      ...(clampedRange ? { clampedRange } : {}),
      ...(ok
        ? {}
        : {
            error:
              built.simulation.errSummary ?? "Meteora DLMM CPI simulation failed",
            code: "SIMULATION_FAILED",
          }),
    };
    return meteoraResponse;
  } catch (err) {
    if (err instanceof ClmmCodedError) {
      return makeClmmFailure(
        "meteora",
        actionKind,
        req,
        startedAt,
        err.message,
        err.code,
        err.poolAddress ?? req.poolAddress ?? null
      );
    }
    return makeClmmFailure(
      "meteora",
      actionKind,
      req,
      startedAt,
      sanitizeProtocolTxError(err, "Meteora DLMM transaction build failed"),
      "METEORA_TX_BUILD_FAILED",
      req.poolAddress ?? null
    );
  }
}

/**
 * Lightweight on-chain CLMM LP NFT position scanner (1 batched `getMultipleAccountsInfo` RPC call):
 * inspects wallet NFT mints (amount === 1, decimals === 0) and checks Orca Whirlpool & Raydium CLMM
 * Position PDAs to surface REAL open LP positions in PortfolioPanel!
 */
export async function fetchWalletClmmPositions(
  nftMints: string[]
): Promise<OnChainDefiPosition[]> {
  if (nftMints.length === 0) return [];
  const candidateMints = nftMints.slice(0, 24);
  const raydiumProgram = new PublicKey(PROTOCOL_PROGRAM_IDS.raydium.programId);

  const checks: Array<{
    mint: string;
    protocol: "orca" | "raydium";
    pda: PublicKey;
  }> = [];

  for (const mintStr of candidateMints) {
    try {
      const mintPk = new PublicKey(mintStr);
      const orcaPda = orca.PDAUtil.getPosition(
        orca.ORCA_WHIRLPOOL_PROGRAM_ID,
        mintPk
      ).publicKey;
      checks.push({ mint: mintStr, protocol: "orca", pda: orcaPda });

      const [raydiumPda] = PublicKey.findProgramAddressSync(
        [Buffer.from("position"), mintPk.toBuffer()],
        raydiumProgram
      );
      checks.push({ mint: mintStr, protocol: "raydium", pda: raydiumPda });
    } catch {
      throw new Error("Invalid LP position mint");
    }
  }

  if (checks.length === 0) return [];

  const infos = await withFailoverConnection(({ connection }) =>
    connection.getMultipleAccountsInfo(
      checks.map((c) => c.pda),
      "processed"
    )
  );
  if (infos.length !== checks.length) throw new Error("Incomplete LP account response");
  const positions: OnChainDefiPosition[] = [];
  for (let i = 0; i < checks.length; i += 1) {
    const info = infos[i];
    if (!info) continue;
    const check = checks[i];
    const expectedOwner = PROTOCOL_PROGRAM_IDS[check.protocol].programId;
    if (info.owner.toBase58() !== expectedOwner) continue;

    let poolAddr: string | undefined;
    let metaText = "Active LP NFT";
    if (check.protocol === "orca" && info.data.length >= 96) {
      try {
        const parsed = orca.ParsablePosition.parse(check.pda, info);
        if (parsed) {
          poolAddr = parsed.whirlpool.toBase58();
          metaText = `Ticks ${parsed.tickLowerIndex}..${parsed.tickUpperIndex}`;
        }
      } catch {
        // Keep default metadata
      }
    } else if (check.protocol === "raydium" && info.data.length >= 73) {
      try {
        poolAddr = new PublicKey(info.data.subarray(41, 73)).toBase58();
      } catch {
        // Keep default metadata
      }
    }

    positions.push({
      id: `${check.protocol}-lp-${check.mint}`,
      protocol: check.protocol,
      protocolLabel: PROTOCOL_PROGRAM_IDS[check.protocol].label,
      kind: "clmm-lp",
      label: `${PROTOCOL_PROGRAM_IDS[check.protocol].label} Position`,
      mint: check.mint,
      positionAddress: check.pda.toBase58(),
      poolAddress: poolAddr,
      symbol: "LP NFT",
      valueUsd: 0,
      metaText,
      solscanUrl: `https://solscan.io/account/${encodeURIComponent(
        check.pda.toBase58()
      )}`,
    });
  }
  return positions;
}
