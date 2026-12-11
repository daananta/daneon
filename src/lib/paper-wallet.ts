import { KNOWN_MINT_DECIMALS, USDC_MINT } from "@/lib/solana-onchain";

export const PAPER_WALLET_STORAGE_KEY = "daneon_paper_wallet_v1";
export const INITIAL_PAPER_USDC = 1_000;

const DUST_AMOUNT_EPSILON = 1e-8;
const MAX_TRADE_HISTORY = 100;

export interface PaperPosition {
  mint: string;
  symbol: string;
  poolAddress: string;
  decimals: number;
  amount: number;
  avgEntryPriceUsd: number;
  costBasisUsd: number;
  lastPriceUsd: number;
  updatedAt: string;
}

export interface PaperTradeRecord {
  id: string;
  side: "buy" | "sell";
  mint: string;
  symbol: string;
  inAmountUi: number;
  inSymbol: string;
  outAmountUi: number;
  outSymbol: string;
  effectivePriceUsd: number;
  notionalUsd: number;
  priceImpactPct: number;
  routeLabels: string[];
  mainnetSlot: number | null;
  unitsConsumed: number | null;
  realizedPnlUsd?: number;
  timestamp: string;
}

export interface PaperWalletState {
  usdcBalance: number;
  positions: Record<string, PaperPosition>;
  trades: PaperTradeRecord[];
  cumulativeRealizedPnlUsd?: number;
  /** Total sandbox USDC deposited (defaults to INITIAL_PAPER_USDC so top-ups never inflate PnL). */
  depositedUsdc?: number;
  createdAt: string;
}

export interface ExecutePaperBuyParams {
  mint: string;
  symbol: string;
  poolAddress?: string;
  decimals?: number;
  usdcSpent: number;
  tokenReceived: number;
  priceImpactPct?: number;
  routeLabels?: string[];
  mainnetSlot?: number | null;
  unitsConsumed?: number | null;
  timestamp?: string;
}

export interface ExecutePaperSellParams {
  mint: string;
  symbol?: string;
  tokenSold: number;
  usdcReceived: number;
  priceImpactPct?: number;
  routeLabels?: string[];
  mainnetSlot?: number | null;
  unitsConsumed?: number | null;
  timestamp?: string;
}

export interface ExecutePaperAssetSwapParams {
  fromMint: string;
  fromSymbol?: string;
  fromAmount: number;
  toMint: string;
  toSymbol: string;
  toAmount: number;
  toPoolAddress?: string;
  toDecimals?: number;
  notionalUsd?: number;
  side?: "buy" | "sell";
  priceImpactPct?: number;
  routeLabels?: string[];
  mainnetSlot?: number | null;
  unitsConsumed?: number | null;
  timestamp?: string;
}

export type PaperExecutionResult =
  | { ok: true; state: PaperWalletState; trade: PaperTradeRecord }
  | { ok: false; error: string; state: PaperWalletState };

export interface PaperPositionWithLive extends PaperPosition {
  livePriceUsd: number;
  marketValueUsd: number;
  unrealizedPnlUsd: number;
  unrealizedPnlPct: number;
}

export interface PaperPortfolioStats {
  totalEquityUsd: number;
  usdcBalance: number;
  depositedUsdc: number;
  positionsValueUsd: number;
  totalPnlUsd: number;
  totalPnlPct: number;
  realizedPnlUsd: number;
  unrealizedPnlUsd: number;
  positions: PaperPositionWithLive[];
}

function roundUsd(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Number(value.toFixed(4));
}

function roundUsdc(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Number(value.toFixed(6));
}

function roundCostBasisUsd(value: number): number {
  if (!Number.isFinite(value) || value === 0) return 0;
  if (Math.abs(value) < 0.01) {
    return Number(value.toPrecision(6));
  }
  return roundUsd(value);
}

function roundQty(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Number(value.toFixed(8));
}

function makeTradeId(side: "buy" | "sell"): string {
  return `paper_${side}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export function createInitialPaperWallet(): PaperWalletState {
  return {
    usdcBalance: INITIAL_PAPER_USDC,
    positions: {},
    trades: [],
    cumulativeRealizedPnlUsd: 0,
    createdAt: new Date().toISOString(),
  };
}

function isValidPosition(candidate: unknown): candidate is PaperPosition {
  if (typeof candidate !== "object" || candidate === null) return false;
  const r = candidate as Record<string, unknown>;
  return (
    typeof r.mint === "string" &&
    r.mint.length > 0 &&
    typeof r.symbol === "string" &&
    typeof r.poolAddress === "string" &&
    typeof r.decimals === "number" &&
    Number.isFinite(r.decimals) &&
    typeof r.amount === "number" &&
    Number.isFinite(r.amount) &&
    r.amount > 0 &&
    typeof r.avgEntryPriceUsd === "number" &&
    Number.isFinite(r.avgEntryPriceUsd) &&
    typeof r.costBasisUsd === "number" &&
    Number.isFinite(r.costBasisUsd) &&
    typeof r.lastPriceUsd === "number" &&
    Number.isFinite(r.lastPriceUsd) &&
    typeof r.updatedAt === "string"
  );
}

function isValidTradeRecord(candidate: unknown): candidate is PaperTradeRecord {
  if (typeof candidate !== "object" || candidate === null) return false;
  const r = candidate as Record<string, unknown>;
  return (
    typeof r.id === "string" &&
    (r.side === "buy" || r.side === "sell") &&
    typeof r.mint === "string" &&
    typeof r.symbol === "string" &&
    typeof r.inAmountUi === "number" &&
    Number.isFinite(r.inAmountUi) &&
    typeof r.inSymbol === "string" &&
    typeof r.outAmountUi === "number" &&
    Number.isFinite(r.outAmountUi) &&
    typeof r.outSymbol === "string" &&
    typeof r.effectivePriceUsd === "number" &&
    Number.isFinite(r.effectivePriceUsd) &&
    typeof r.notionalUsd === "number" &&
    Number.isFinite(r.notionalUsd) &&
    typeof r.priceImpactPct === "number" &&
    Number.isFinite(r.priceImpactPct) &&
    Array.isArray(r.routeLabels) &&
    typeof r.timestamp === "string"
  );
}

export function loadPaperWallet(): PaperWalletState {
  if (typeof window === "undefined") {
    return createInitialPaperWallet();
  }
  try {
    const raw = window.localStorage.getItem(PAPER_WALLET_STORAGE_KEY);
    if (!raw) return createInitialPaperWallet();
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== "object") {
      return createInitialPaperWallet();
    }
    const usdcBalance =
      typeof parsed.usdcBalance === "number" &&
      Number.isFinite(parsed.usdcBalance) &&
      parsed.usdcBalance >= 0
        ? roundUsdc(parsed.usdcBalance)
        : INITIAL_PAPER_USDC;

    const positions: Record<string, PaperPosition> = {};
    if (parsed.positions && typeof parsed.positions === "object") {
      for (const [key, val] of Object.entries(
        parsed.positions as Record<string, unknown>
      )) {
        if (isValidPosition(val) && val.amount >= DUST_AMOUNT_EPSILON) {
          positions[key] = val;
        }
      }
    }

    const trades: PaperTradeRecord[] = Array.isArray(parsed.trades)
      ? parsed.trades
          .filter(isValidTradeRecord)
          .slice(0, MAX_TRADE_HISTORY)
      : [];

    const fallbackRealized = roundUsd(
      trades.reduce((sum, trade) => sum + (trade.realizedPnlUsd ?? 0), 0)
    );
    const cumulativeRealizedPnlUsd =
      typeof parsed.cumulativeRealizedPnlUsd === "number" &&
      Number.isFinite(parsed.cumulativeRealizedPnlUsd)
        ? roundUsd(parsed.cumulativeRealizedPnlUsd)
        : fallbackRealized;

    const depositedUsdc =
      typeof parsed.depositedUsdc === "number" &&
      Number.isFinite(parsed.depositedUsdc) &&
      parsed.depositedUsdc >= INITIAL_PAPER_USDC
        ? roundUsd(parsed.depositedUsdc)
        : INITIAL_PAPER_USDC;

    return {
      usdcBalance,
      positions,
      trades,
      cumulativeRealizedPnlUsd,
      ...(depositedUsdc !== INITIAL_PAPER_USDC ? { depositedUsdc } : {}),
      createdAt:
        typeof parsed.createdAt === "string"
          ? parsed.createdAt
          : new Date().toISOString(),
    };
  } catch {
    return createInitialPaperWallet();
  }
}

export function savePaperWallet(state: PaperWalletState): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(PAPER_WALLET_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota errors cleanly
  }
}

export function rawAmountToUi(rawAmount: string, decimals: number): number {
  const safeDec = Math.min(18, Math.max(0, Math.round(decimals)));
  if (!/^\d+$/.test(rawAmount)) {
    const parsed = Number(rawAmount);
    return Number.isFinite(parsed) ? parsed / 10 ** safeDec : 0;
  }
  if (safeDec === 0) return Number(rawAmount);
  const padded = rawAmount.padStart(safeDec + 1, "0");
  const intPart = padded.slice(0, padded.length - safeDec);
  const fracPart = padded.slice(padded.length - safeDec);
  const num = Number(`${intPart}.${fracPart}`);
  return Number.isFinite(num) ? num : 0;
}

export function formatInitialDemoUsdc(): string {
  return `$${INITIAL_PAPER_USDC.toLocaleString("en-US")}`;
}

export function resetPaperWallet(): PaperWalletState {
  const fresh = createInitialPaperWallet();
  savePaperWallet(fresh);
  return fresh;
}

export function executePaperBuy(
  state: PaperWalletState,
  params: ExecutePaperBuyParams
): PaperExecutionResult {
  const mint = params.mint?.trim();
  const symbol = params.symbol?.trim() || "TOKEN";
  if (!mint) {
    return { ok: false, error: "Invalid token mint", state };
  }
  if (mint === USDC_MINT) {
    return { ok: false, error: "Cannot buy USDC with USDC (self-swap)", state };
  }
  if (!Number.isFinite(params.usdcSpent) || params.usdcSpent <= 0) {
    return { ok: false, error: "USDC spend amount must be positive", state };
  }
  if (!Number.isFinite(params.tokenReceived) || params.tokenReceived <= 0) {
    return { ok: false, error: "Received token amount must be positive", state };
  }
  const buyTolerance = Math.min(1e-4, Math.max(0, state.usdcBalance) * 1e-4);
  if (params.usdcSpent > state.usdcBalance + buyTolerance) {
    return {
      ok: false,
      error: `Insufficient demo USDC balance ($${state.usdcBalance.toFixed(2)} available)`,
      state,
    };
  }

  const actualSpent = roundUsdc(Math.min(params.usdcSpent, state.usdcBalance));
  if (actualSpent <= 0) {
    return {
      ok: false,
      error: "USDC spend amount is below minimum precision ($0.000001)",
      state,
    };
  }
  const spendScale = params.usdcSpent > 0 ? actualSpent / params.usdcSpent : 1;
  const tokenQty = roundQty(params.tokenReceived * spendScale);
  if (tokenQty < DUST_AMOUNT_EPSILON) {
    return {
      ok: false,
      error: "Received token quantity is below minimum precision",
      state,
    };
  }
  const effectivePriceUsd = tokenQty > 0 ? actualSpent / tokenQty : 0;
  const timestamp = params.timestamp || new Date().toISOString();

  const existing = state.positions[mint];
  const nextAmount = roundQty((existing?.amount ?? 0) + tokenQty);
  const nextCostBasisUsd = roundCostBasisUsd(
    (existing?.costBasisUsd ?? 0) + actualSpent,
  );
  const nextAvgEntryPriceUsd =
    nextAmount > 0 ? nextCostBasisUsd / nextAmount : effectivePriceUsd;

  const knownDecimals = KNOWN_MINT_DECIMALS[mint];
  const resolvedDecimals =
    typeof params.decimals === "number" &&
    Number.isInteger(params.decimals) &&
    params.decimals >= 0 &&
    params.decimals <= 18
      ? params.decimals
      : knownDecimals ?? existing?.decimals ?? 6;

  const nextPosition: PaperPosition = {
    mint,
    symbol,
    poolAddress: params.poolAddress?.trim() || existing?.poolAddress || "",
    decimals: resolvedDecimals,
    amount: nextAmount,
    avgEntryPriceUsd: nextAvgEntryPriceUsd,
    costBasisUsd: nextCostBasisUsd,
    lastPriceUsd: effectivePriceUsd,
    updatedAt: timestamp,
  };

  const trade: PaperTradeRecord = {
    id: makeTradeId("buy"),
    side: "buy",
    mint,
    symbol,
    inAmountUi: actualSpent,
    inSymbol: "USDC",
    outAmountUi: tokenQty,
    outSymbol: symbol,
    effectivePriceUsd,
    notionalUsd: roundCostBasisUsd(actualSpent),
    priceImpactPct: Number.isFinite(params.priceImpactPct ?? NaN)
      ? Number(params.priceImpactPct)
      : 0,
    routeLabels: Array.isArray(params.routeLabels) ? params.routeLabels : [],
    mainnetSlot:
      typeof params.mainnetSlot === "number" ? params.mainnetSlot : null,
    unitsConsumed:
      typeof params.unitsConsumed === "number" ? params.unitsConsumed : null,
    timestamp,
  };

  const nextState: PaperWalletState = {
    ...state,
    usdcBalance: roundUsdc(Math.max(0, state.usdcBalance - actualSpent)),
    positions: {
      ...state.positions,
      [mint]: nextPosition,
    },
    trades: [trade, ...state.trades].slice(0, MAX_TRADE_HISTORY),
  };

  return { ok: true, state: nextState, trade };
}

export function executePaperSell(
  state: PaperWalletState,
  params: ExecutePaperSellParams
): PaperExecutionResult {
  const mint = params.mint?.trim();
  if (!mint) {
    return { ok: false, error: "Invalid token mint", state };
  }
  const existing = state.positions[mint];
  if (!existing || existing.amount < DUST_AMOUNT_EPSILON) {
    return { ok: false, error: "No demo position held for this token", state };
  }
  if (!Number.isFinite(params.tokenSold) || params.tokenSold <= 0) {
    return { ok: false, error: "Sell quantity must be positive", state };
  }
  if (!Number.isFinite(params.usdcReceived) || params.usdcReceived <= 0) {
    return { ok: false, error: "USDC proceeds must be positive", state };
  }
  const sellTolerance = Math.min(1e-6, existing.amount * 1e-5);
  if (params.tokenSold > existing.amount + sellTolerance) {
    return {
      ok: false,
      error: `Insufficient demo ${existing.symbol} balance (${existing.amount} held)`,
      state,
    };
  }

  const actualSold = Math.min(params.tokenSold, existing.amount);
  const sellScale = params.tokenSold > 0 ? actualSold / params.tokenSold : 1;
  const soldFraction = existing.amount > 0 ? actualSold / existing.amount : 1;
  const soldCostBasis = existing.costBasisUsd * soldFraction;
  const usdcReceived = roundUsdc(params.usdcReceived * sellScale);
  if (usdcReceived <= 0) {
    return {
      ok: false,
      error: "USDC proceeds below minimum precision ($0.000001)",
      state,
    };
  }
  const realizedPnlUsd = roundUsd(usdcReceived - soldCostBasis);
  const effectivePriceUsd = actualSold > 0 ? usdcReceived / actualSold : existing.lastPriceUsd;
  const timestamp = params.timestamp || new Date().toISOString();
  const symbol = params.symbol?.trim() || existing.symbol;

  const remainingAmount = roundQty(existing.amount - actualSold);
  const nextPositions: Record<string, PaperPosition> = { ...state.positions };
  if (remainingAmount < DUST_AMOUNT_EPSILON) {
    delete nextPositions[mint];
  } else {
    nextPositions[mint] = {
      ...existing,
      amount: remainingAmount,
      costBasisUsd: roundCostBasisUsd(
        Math.max(0, existing.costBasisUsd - soldCostBasis),
      ),
      lastPriceUsd: effectivePriceUsd,
      updatedAt: timestamp,
    };
  }

  const trade: PaperTradeRecord = {
    id: makeTradeId("sell"),
    side: "sell",
    mint,
    symbol,
    inAmountUi: roundQty(actualSold),
    inSymbol: symbol,
    outAmountUi: usdcReceived,
    outSymbol: "USDC",
    effectivePriceUsd,
    notionalUsd: usdcReceived,
    priceImpactPct: Number.isFinite(params.priceImpactPct ?? NaN)
      ? Number(params.priceImpactPct)
      : 0,
    routeLabels: Array.isArray(params.routeLabels) ? params.routeLabels : [],
    mainnetSlot:
      typeof params.mainnetSlot === "number" ? params.mainnetSlot : null,
    unitsConsumed:
      typeof params.unitsConsumed === "number" ? params.unitsConsumed : null,
    realizedPnlUsd,
    timestamp,
  };

  const priorCumulativeRealized =
    typeof state.cumulativeRealizedPnlUsd === "number" &&
    Number.isFinite(state.cumulativeRealizedPnlUsd)
      ? state.cumulativeRealizedPnlUsd
      : state.trades.reduce((sum, tr) => sum + (tr.realizedPnlUsd ?? 0), 0);

  const nextState: PaperWalletState = {
    ...state,
    usdcBalance: roundUsdc(state.usdcBalance + usdcReceived),
    positions: nextPositions,
    trades: [trade, ...state.trades].slice(0, MAX_TRADE_HISTORY),
    cumulativeRealizedPnlUsd: roundUsd(priorCumulativeRealized + realizedPnlUsd),
  };

  return { ok: true, state: nextState, trade };
}

/**
 * Atomically swaps one held non-USDC asset directly into another non-USDC asset
 * (e.g. SOL -> jitoSOL or jitoSOL -> SOL), transferring exact proportional cost basis
 * without fabricating spurious realized USDC sell/buy PnL.
 */
export function executePaperAssetSwap(
  state: PaperWalletState,
  params: ExecutePaperAssetSwapParams
): PaperExecutionResult {
  const fromMint = params.fromMint?.trim();
  const toMint = params.toMint?.trim();
  const toSymbol = params.toSymbol?.trim() || "TOKEN";
  if (!fromMint || !toMint) {
    return { ok: false, error: "Invalid token mint", state };
  }
  if (fromMint === toMint) {
    return { ok: false, error: "Cannot swap a token to itself (self-swap)", state };
  }
  if (fromMint === USDC_MINT || toMint === USDC_MINT) {
    return {
      ok: false,
      error: "Use executePaperBuy/executePaperSell for USDC legs",
      state,
    };
  }
  const existingIn = state.positions[fromMint];
  if (!existingIn || existingIn.amount < DUST_AMOUNT_EPSILON) {
    return { ok: false, error: "No demo position held for source token", state };
  }
  if (!Number.isFinite(params.fromAmount) || params.fromAmount <= 0) {
    return { ok: false, error: "Swap input amount must be positive", state };
  }
  if (!Number.isFinite(params.toAmount) || params.toAmount <= 0) {
    return { ok: false, error: "Swap output amount must be positive", state };
  }
  const swapTolerance = Math.min(1e-6, existingIn.amount * 1e-5);
  if (params.fromAmount > existingIn.amount + swapTolerance) {
    return {
      ok: false,
      error: `Insufficient demo ${existingIn.symbol} balance (${existingIn.amount} held)`,
      state,
    };
  }

  const actualIn = Math.min(params.fromAmount, existingIn.amount);
  const scale = params.fromAmount > 0 ? actualIn / params.fromAmount : 1;
  const actualOut = roundQty(params.toAmount * scale);
  if (actualOut < DUST_AMOUNT_EPSILON) {
    return {
      ok: false,
      error: "Received token quantity is below minimum precision",
      state,
    };
  }

  const remainingInAmount = roundQty(existingIn.amount - actualIn);
  const isFullSwap = remainingInAmount < DUST_AMOUNT_EPSILON;
  const swapFraction = isFullSwap
    ? 1
    : existingIn.amount > 0
      ? actualIn / existingIn.amount
      : 1;
  const transferredCostBasis = isFullSwap
    ? existingIn.costBasisUsd
    : existingIn.costBasisUsd * swapFraction;

  const notionalUsd =
    typeof params.notionalUsd === "number" &&
    Number.isFinite(params.notionalUsd) &&
    params.notionalUsd > 0
      ? roundUsd(params.notionalUsd * scale)
      : roundUsd(transferredCostBasis);
  const effectivePriceUsd = actualOut > 0 ? notionalUsd / actualOut : 0;
  const fromUnitPriceUsd =
    actualIn > 0 && notionalUsd > 0 ? notionalUsd / actualIn : existingIn.lastPriceUsd;
  const timestamp = params.timestamp || new Date().toISOString();
  const fromSymbol = params.fromSymbol?.trim() || existingIn.symbol;

  const nextPositions: Record<string, PaperPosition> = { ...state.positions };
  if (isFullSwap) {
    delete nextPositions[fromMint];
  } else {
    nextPositions[fromMint] = {
      ...existingIn,
      amount: remainingInAmount,
      costBasisUsd: roundCostBasisUsd(
        Math.max(0, existingIn.costBasisUsd - transferredCostBasis)
      ),
      lastPriceUsd: fromUnitPriceUsd > 0 ? fromUnitPriceUsd : existingIn.lastPriceUsd,
      updatedAt: timestamp,
    };
  }

  const existingOut = nextPositions[toMint];
  const nextOutAmount = roundQty((existingOut?.amount ?? 0) + actualOut);
  const nextOutCostBasis = roundCostBasisUsd(
    (existingOut?.costBasisUsd ?? 0) + transferredCostBasis
  );
  const nextOutAvgEntry =
    nextOutAmount > 0 ? nextOutCostBasis / nextOutAmount : effectivePriceUsd;

  const knownToDecimals = KNOWN_MINT_DECIMALS[toMint];
  const resolvedToDecimals =
    typeof params.toDecimals === "number" &&
    Number.isInteger(params.toDecimals) &&
    params.toDecimals >= 0 &&
    params.toDecimals <= 18
      ? params.toDecimals
      : knownToDecimals ?? existingOut?.decimals ?? 6;

  nextPositions[toMint] = {
    mint: toMint,
    symbol: toSymbol,
    poolAddress: params.toPoolAddress?.trim() || existingOut?.poolAddress || "",
    decimals: resolvedToDecimals,
    amount: nextOutAmount,
    avgEntryPriceUsd: nextOutAvgEntry,
    costBasisUsd: nextOutCostBasis,
    lastPriceUsd:
      effectivePriceUsd > 0
        ? effectivePriceUsd
        : existingOut?.lastPriceUsd ?? nextOutAvgEntry,
    updatedAt: timestamp,
  };

  const side: "buy" | "sell" = params.side === "sell" ? "sell" : "buy";
  const trade: PaperTradeRecord = {
    id: makeTradeId(side),
    side,
    mint: toMint,
    symbol: toSymbol,
    inAmountUi: roundQty(actualIn),
    inSymbol: fromSymbol,
    outAmountUi: actualOut,
    outSymbol: toSymbol,
    effectivePriceUsd,
    notionalUsd,
    priceImpactPct: Number.isFinite(params.priceImpactPct ?? NaN)
      ? Number(params.priceImpactPct)
      : 0,
    routeLabels: Array.isArray(params.routeLabels) ? params.routeLabels : [],
    mainnetSlot:
      typeof params.mainnetSlot === "number" ? params.mainnetSlot : null,
    unitsConsumed:
      typeof params.unitsConsumed === "number" ? params.unitsConsumed : null,
    timestamp,
  };

  const nextState: PaperWalletState = {
    ...state,
    positions: nextPositions,
    trades: [trade, ...state.trades].slice(0, MAX_TRADE_HISTORY),
  };

  return { ok: true, state: nextState, trade };
}

export function depositPaperUsdc(
  state: PaperWalletState,
  addAmountUsd: number
): PaperWalletState {
  if (!Number.isFinite(addAmountUsd) || addAmountUsd <= 0) return state;
  const clampedAdd = Math.min(1_000_000, roundUsd(addAmountUsd));
  const prevDeposited =
    typeof state.depositedUsdc === "number" &&
    Number.isFinite(state.depositedUsdc) &&
    state.depositedUsdc > 0
      ? state.depositedUsdc
      : INITIAL_PAPER_USDC;
  return {
    ...state,
    usdcBalance: roundUsdc(state.usdcBalance + clampedAdd),
    depositedUsdc: roundUsd(prevDeposited + clampedAdd),
  };
}

export function topUpPaperUsdcTo(
  state: PaperWalletState,
  targetUsdc: number
): PaperWalletState {
  if (!Number.isFinite(targetUsdc) || targetUsdc <= state.usdcBalance) {
    return state;
  }
  return depositPaperUsdc(state, targetUsdc - state.usdcBalance);
}

export function computePaperPortfolioStats(
  state: PaperWalletState,
  livePricesByMint: Record<string, number> = {}
): PaperPortfolioStats {
  let positionsValueUsd = 0;
  let unrealizedPnlUsd = 0;

  const positions: PaperPositionWithLive[] = Object.values(state.positions)
    .filter((pos) => pos.amount >= DUST_AMOUNT_EPSILON)
    .map((pos) => {
      const candidateLive = livePricesByMint[pos.mint];
      const livePriceUsd =
        typeof candidateLive === "number" &&
        Number.isFinite(candidateLive) &&
        candidateLive > 0
          ? candidateLive
          : pos.lastPriceUsd;
      const marketValueUsd = roundUsd(pos.amount * livePriceUsd);
      const posUnrealizedUsd = roundUsd(marketValueUsd - pos.costBasisUsd);
      const posUnrealizedPct =
        pos.costBasisUsd > 0
          ? Number(((posUnrealizedUsd / pos.costBasisUsd) * 100).toFixed(2))
          : 0;

      positionsValueUsd += marketValueUsd;
      unrealizedPnlUsd += posUnrealizedUsd;

      return {
        ...pos,
        livePriceUsd,
        marketValueUsd,
        unrealizedPnlUsd: posUnrealizedUsd,
        unrealizedPnlPct: posUnrealizedPct,
      };
    })
    .sort((a, b) => b.marketValueUsd - a.marketValueUsd);

  const realizedPnlUsd =
    typeof state.cumulativeRealizedPnlUsd === "number" &&
    Number.isFinite(state.cumulativeRealizedPnlUsd)
      ? roundUsd(state.cumulativeRealizedPnlUsd)
      : roundUsd(
          state.trades.reduce((sum, trade) => sum + (trade.realizedPnlUsd ?? 0), 0)
        );
  const baseDeposit =
    typeof state.depositedUsdc === "number" &&
    Number.isFinite(state.depositedUsdc) &&
    state.depositedUsdc > 0
      ? roundUsd(state.depositedUsdc)
      : INITIAL_PAPER_USDC;
  const usdcBalance = roundUsd(state.usdcBalance);
  const roundedPositionsValue = roundUsd(positionsValueUsd);
  const roundedUnrealized = roundUsd(unrealizedPnlUsd);
  const totalEquityUsd = roundUsd(usdcBalance + roundedPositionsValue);
  const totalPnlUsd = roundUsd(totalEquityUsd - baseDeposit);
  const totalPnlPct =
    baseDeposit > 0 ? Number(((totalPnlUsd / baseDeposit) * 100).toFixed(2)) : 0;

  return {
    totalEquityUsd,
    usdcBalance,
    depositedUsdc: baseDeposit,
    positionsValueUsd: roundedPositionsValue,
    totalPnlUsd,
    totalPnlPct,
    realizedPnlUsd,
    unrealizedPnlUsd: roundedUnrealized,
    positions,
  };
}

export interface PoolPriceCandidate {
  address: string;
  baseMint: string;
  priceUsd: number;
  reserveUsd?: number;
  suspiciousFlags?: string[];
}

/**
 * Picks the highest-TVL non-suspicious pool per `baseMint` for fallback spot valuation,
 * preventing thin/manipulated duplicate pools from flickering Demo equity.
 */
export function buildSafePoolPricesByMint(
  pools: ReadonlyArray<PoolPriceCandidate>
): Record<string, number> {
  const bestByMint = new Map<
    string,
    { priceUsd: number; reserveUsd: number; suspicious: boolean }
  >();
  for (const p of pools) {
    if (!p.baseMint || !Number.isFinite(p.priceUsd) || p.priceUsd <= 0) continue;
    const suspicious = Boolean(p.suspiciousFlags && p.suspiciousFlags.length > 0);
    const reserveUsd = Number.isFinite(p.reserveUsd ?? NaN) ? (p.reserveUsd ?? 0) : 0;
    const existing = bestByMint.get(p.baseMint);
    if (
      !existing ||
      (existing.suspicious && !suspicious) ||
      (existing.suspicious === suspicious && reserveUsd > existing.reserveUsd)
    ) {
      bestByMint.set(p.baseMint, { priceUsd: p.priceUsd, reserveUsd, suspicious });
    }
  }
  const map: Record<string, number> = {};
  for (const [mint, best] of bestByMint.entries()) {
    map[mint] = best.priceUsd;
  }
  return map;
}

/**
 * Sanitizes a stored `PaperPosition.poolAddress` against known pools so legacy
 * cross-mint poisoned addresses (e.g. SOL/USDC pool stamped on PAXG) are never
 * forwarded to `/api/terminal/tick`.
 */
export function sanitizePositionPoolAddress(
  mint: string,
  poolAddress: string | null | undefined,
  poolsByAddress: ReadonlyMap<string, Pick<PoolPriceCandidate, "baseMint">>
): string | undefined {
  const trimmed = poolAddress?.trim();
  if (!trimmed) return undefined;
  return poolsByAddress.get(trimmed)?.baseMint === mint ? trimmed : undefined;
}
