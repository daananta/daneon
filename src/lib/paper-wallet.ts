import Decimal from "decimal.js";
import {
  isValidDemoRun, MAX_STRATEGY_RUNS, readStoredRuns, realHistoryUpdate, STRATEGY_RUNS_STORAGE_KEY,
} from "@/lib/demo/stored-runs";
import { serializeDemoWrite } from "@/lib/demo/reconcile";
import { isDemoReceipt, type DemoReceipt } from "@/lib/demo/receipt";
import { DEMO_KAMINO_DEBT_PREFIX, demoUnderlyingMint } from "@/lib/demo/positions";
import type { StrategyRunRecord } from "@/lib/strategy-runs";
import { KNOWN_MINT_DECIMALS, SOL_MINT, USDC_MINT } from "@/lib/solana-assets";

export const PAPER_WALLET_STORAGE_KEY = "daneon_paper_wallet_v1";
export const INITIAL_PAPER_USDC = 1_000;

export const MAX_TRADE_HISTORY = 100;

export interface PaperPosition {
  mint: string;
  symbol: string;
  poolAddress: string;
  decimals: number;
  amount: number;
  /** Original USD notional for full redemption of a modeled LP basket. */
  lpPrincipalUsd?: number;
  avgEntryPriceUsd: number;
  costBasisUsd: number;
  lastPriceUsd: number;
  updatedAt: string;
}

export interface PaperTradeRecord {
  /** Inventory transfers are displayed as ledger entries, never exchange fills. */
  demoReceipt?: DemoReceipt;
  id: string;
  side: "buy" | "sell" | "transfer";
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
  /** A partially recoverable snapshot must never be written over by a resume or a new fill. */
  readOnly?: boolean;
  usdcBalance: number;
  positions: Record<string, PaperPosition>;
  trades: PaperTradeRecord[];
  cumulativeRealizedPnlUsd?: number;
  /** USD basis of Demo deposits (including SOL at deposit spot) (defaults to INITIAL_PAPER_USDC so top-ups never inflate PnL). */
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
  tradeId?: string;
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
  tradeId?: string;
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
  tradeId?: string;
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

// USD basis, realized PnL, and cash all use the same USDC micro-unit.
// Quantities have their own mint precision. Never discard a valid lamport.
function roundUsd(value: number): number {
  return Number.isFinite(value) ? Number(value.toFixed(6)) : 0;
}

function isValidDecimals(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 18;
}

function resolveOutputDecimals(mint: string, supplied?: number, position?: PaperPosition): number | null {
  const known = KNOWN_MINT_DECIMALS[mint];
  if (supplied !== undefined) {
    if (!isValidDecimals(supplied)) return null;
    if (known !== undefined && supplied !== known) return null;
    if (position && position.decimals !== supplied) return null;
    return supplied;
  }
  if (known !== undefined && position && position.decimals !== known) return null;
  return known ?? position?.decimals ?? 6;
}

function roundQty(value: Decimal.Value, decimals: number): number {
  return new Decimal(value).toDecimalPlaces(decimals).toNumber();
}

function preservesQuantity(before: number, delta: number, after: number, decimals: number) {
  const result = new Decimal(after);
  return result.times(10 ** decimals).lte(Number.MAX_SAFE_INTEGER) && result.minus(before).eq(delta);
}

function allocatedBasis(position: PaperPosition, quantity: number): number {
  if (quantity === position.amount) return position.costBasisUsd;
  return new Decimal(position.costBasisUsd).times(quantity).div(position.amount).toDecimalPlaces(6).toNumber();
}

/** Each balance mutation, including Reset, replaces the wallet snapshot.
 * An asynchronous simulation can only settle against the one it started on. */
export function isCurrentDemoWallet(
  expected: PaperWalletState, current: { tradingMode: string; paperWallet: PaperWalletState },
): boolean {
  return current.tradingMode === "demo" && current.paperWallet === expected && !expected.readOnly;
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
    Number.isInteger(r.decimals) && r.decimals >= 0 && r.decimals <= 18 &&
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
    ((r.side === "transfer" && isDemoReceipt(r.demoReceipt)) ||
      ((r.side === "buy" || r.side === "sell") && r.demoReceipt === undefined)) &&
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

// A later read in the same tab must not authorize a wallet built from older data.
const observedSnapshot = new WeakMap<PaperWalletState, {
  raw: string | null;
  combined: boolean;
  runsRaw?: string | null;
}>();
const unreadableWallet = (): PaperWalletState => ({ ...createInitialPaperWallet(), usdcBalance: 0, readOnly: true });

export function loadDemoSnapshot(source?: Storage | null): DemoSnapshot {
  if (typeof window === "undefined") return { paperWallet: createInitialPaperWallet(), strategyRuns: [] };
  let storage: Storage | null;
  try {
    storage = source === undefined ? window.localStorage : source;
  } catch {
    storage = null;
  }
  if (!storage) return { paperWallet: unreadableWallet(), strategyRuns: [] };

  let raw: string | null = null;
  let parsed: Record<string, unknown> | null | undefined;
  try {
    raw = storage.getItem(PAPER_WALLET_STORAGE_KEY);
    parsed = raw === null ? undefined : JSON.parse(raw);
  } catch {
    parsed = null;
  }
  const paperWallet = parsePaperWallet(parsed);
  const { strategyRuns, readOnly, combined, runsRaw } = readStoredRuns(storage, parsed);
  if (readOnly) paperWallet.readOnly = true;
  observedSnapshot.set(paperWallet, { raw, combined, runsRaw });
  return { paperWallet, strategyRuns };
}

export function loadPaperWallet(): PaperWalletState {
  return loadDemoSnapshot().paperWallet;
}

function parsePaperWallet(parsed: Record<string, unknown> | null | undefined): PaperWalletState {
  if (parsed === undefined) return createInitialPaperWallet();
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return unreadableWallet();
  let readOnly = (parsed.snapshotVersion !== undefined && parsed.snapshotVersion !== 2) ||
    (parsed.snapshotVersion === 2 && !Array.isArray(parsed.demoRuns)) ||
    !parsed.positions || typeof parsed.positions !== "object" || Array.isArray(parsed.positions) ||
    !Array.isArray(parsed.trades) || typeof parsed.usdcBalance !== "number" ||
    !Number.isFinite(parsed.usdcBalance) || parsed.usdcBalance < 0;
  const usdcBalance =
    typeof parsed.usdcBalance === "number" &&
    Number.isFinite(parsed.usdcBalance) &&
    parsed.usdcBalance >= 0
      ? roundUsd(parsed.usdcBalance)
      : 0;

  const positions: Record<string, PaperPosition> = {};
  if (parsed.positions && typeof parsed.positions === "object") {
    for (const [key, val] of Object.entries(
      parsed.positions as Record<string, unknown>
    )) {
      if (isValidPosition(val) && val.mint === key) {
        positions[key] = val;
      } else readOnly = true;
    }
  }

  const trades: PaperTradeRecord[] = Array.isArray(parsed.trades)
    ? parsed.trades
        .filter(isValidTradeRecord)
        .slice(0, MAX_TRADE_HISTORY)
    : [];

  if (Array.isArray(parsed.trades) && trades.length !== Math.min(parsed.trades.length, MAX_TRADE_HISTORY)) readOnly = true;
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
    ...(readOnly ? { readOnly: true } : {}),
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
}

export interface DemoSnapshot {
  paperWallet: PaperWalletState;
  strategyRuns: StrategyRunRecord[];
}

export type DemoSaveOutcome = "saved" | "noop" | "conflict";

/** Prepare, check, persist and publish synchronously while holding the same lock.
 * A stale tab, denied lock, storage error or rejected guard leaves both halves intact. */
export async function savePaperWallet(
  expected: PaperWalletState,
  prepare: () => DemoSnapshot | null,
  publish: (next: DemoSnapshot) => void,
  current?: () => boolean,
): Promise<DemoSaveOutcome> {
  let noop = false;
  const saved = await serializeDemoWrite(() => {
    const next = current?.() === false ? null : prepare();
    if (!next) {
      noop = true;
      return false;
    }
    if (typeof window === "undefined" || expected.readOnly || next.paperWallet.readOnly) return false;
    const storage = window.localStorage;
    const observed = observedSnapshot.get(expected);
    if (storage.getItem(PAPER_WALLET_STORAGE_KEY) !== (observed?.raw ?? null)) return false;
    // The first v2 write must still match both halves of the v1 snapshot.
    if (!observed?.combined && storage.getItem(STRATEGY_RUNS_STORAGE_KEY) !== (observed?.runsRaw ?? null)) return false;
    const demoRuns = next.strategyRuns.filter(r => r.tradingMode === "demo");
    if (demoRuns.length > MAX_STRATEGY_RUNS || !demoRuns.every(isValidDemoRun) ||
        new Set(demoRuns.map(r => r.id)).size !== demoRuns.length) return false;
    const serialized = JSON.stringify({ ...next.paperWallet, snapshotVersion: 2, demoRuns });
    storage.setItem(PAPER_WALLET_STORAGE_KEY, serialized);
    if (storage.getItem(PAPER_WALLET_STORAGE_KEY) !== serialized) return false;
    observedSnapshot.set(next.paperWallet, { raw: serialized, combined: true, runsRaw: observed ? observed.runsRaw : null });
    publish(next);
    return true;
  });
  return saved ? "saved" : noop ? "noop" : "conflict";
}

/** This updates local history only. It never writes the wallet or changes
 * any legacy Demo row. Keep the same tab's first v2 save bound to the new list. */
export async function saveRealRunHistory(
  wallet: PaperWalletState, runs: StrategyRunRecord[], current?: () => boolean,
): Promise<StrategyRunRecord[] | null> {
  const observed = observedSnapshot.get(wallet);
  if (typeof window === "undefined" || observed?.runsRaw === undefined) return null;
  const expectedRuns = observed.runsRaw;
  let saved: StrategyRunRecord[] | null = null;
  const write = () => {
    if (current?.() === false || observedSnapshot.get(wallet) !== observed) return false;
    const storage = window.localStorage;
    if (!observed.combined && storage.getItem(PAPER_WALLET_STORAGE_KEY) !== observed.raw) return false;
    if (storage.getItem(STRATEGY_RUNS_STORAGE_KEY) !== expectedRuns) return false;
    const update = realHistoryUpdate(runs, observed.combined, expectedRuns, !!wallet.readOnly);
    if (!update) return false;
    const raw = JSON.stringify(update.rows);
    storage.setItem(STRATEGY_RUNS_STORAGE_KEY, raw);
    if (storage.getItem(STRATEGY_RUNS_STORAGE_KEY) !== raw) return false;
    observed.runsRaw = raw;
    saved = update.runs;
    return true;
  };
  try {
    // Only v1 shares this key with Demo. Serialize against the first v2 migration.
    const ok = observed.combined ? write() : await serializeDemoWrite(write);
    return ok ? saved : null;
  } catch {
    return null;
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

/** Build a reset draft. The workbench persists it together with the cleared runs. */
export const resetPaperWallet = createInitialPaperWallet;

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

  const actualSpent = roundUsd(Math.min(params.usdcSpent, state.usdcBalance));
  if (actualSpent <= 0) {
    return {
      ok: false,
      error: "USDC spend amount is below minimum precision ($0.000001)",
      state,
    };
  }
  const spendScale = params.usdcSpent > 0 ? actualSpent / params.usdcSpent : 1;
  const existing = state.positions[mint];
  const resolvedDecimals = resolveOutputDecimals(mint, params.decimals, existing);
  if (resolvedDecimals === null) {
    return {
      ok: false,
      error: "Destination token precision mismatch",
      state,
    };
  }
  const tokenQty = roundQty(new Decimal(params.tokenReceived).times(spendScale), resolvedDecimals);
  if (tokenQty <= 0) {
    return {
      ok: false,
      error: "Received token quantity is below minimum precision",
      state,
    };
  }
  const effectivePriceUsd = tokenQty > 0 ? actualSpent / tokenQty : 0;
  const timestamp = params.timestamp || new Date().toISOString();

  const nextAmount = roundQty(new Decimal(existing?.amount ?? 0).plus(tokenQty), resolvedDecimals);
  if (!preservesQuantity(existing?.amount ?? 0, tokenQty, nextAmount, resolvedDecimals)) {
    return { ok: false, error: "Combined balance exceeds Demo wallet precision", state };
  }
  const nextCostBasisUsd = roundUsd(
    (existing?.costBasisUsd ?? 0) + actualSpent,
  );
  const nextAvgEntryPriceUsd =
    nextAmount > 0 ? nextCostBasisUsd / nextAmount : effectivePriceUsd;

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
    id: params.tradeId ?? makeTradeId("buy"),
    side: "buy",
    mint,
    symbol,
    inAmountUi: actualSpent,
    inSymbol: "USDC",
    outAmountUi: tokenQty,
    outSymbol: symbol,
    effectivePriceUsd,
    notionalUsd: roundUsd(actualSpent),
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
    usdcBalance: roundUsd(Math.max(0, state.usdcBalance - actualSpent)),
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
  if (!existing || existing.amount <= 0) {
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

  const actualSold = Math.min(roundQty(params.tokenSold, existing.decimals), existing.amount);
  if (actualSold <= 0) return { ok: false, error: "Sell amount below mint precision", state };
  const sellScale = params.tokenSold > 0 ? actualSold / params.tokenSold : 1;
  const soldCostBasis = allocatedBasis(existing, actualSold);
  const usdcReceived = roundUsd(params.usdcReceived * sellScale);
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

  const remainingAmount = roundQty(new Decimal(existing.amount).minus(actualSold), existing.decimals);
  if (!preservesQuantity(existing.amount, -actualSold, remainingAmount, existing.decimals)) {
    return { ok: false, error: "Remaining balance exceeds Demo wallet precision", state };
  }
  const nextPositions: Record<string, PaperPosition> = { ...state.positions };
  if (remainingAmount <= 0) {
    delete nextPositions[mint];
  } else {
    const remainingBasis = roundUsd(Math.max(0, existing.costBasisUsd - soldCostBasis));
    nextPositions[mint] = {
      ...existing,
      amount: remainingAmount,
      costBasisUsd: remainingBasis,
      avgEntryPriceUsd: remainingBasis / remainingAmount,
      lastPriceUsd: effectivePriceUsd,
      updatedAt: timestamp,
    };
  }

  const trade: PaperTradeRecord = {
    id: params.tradeId ?? makeTradeId("sell"),
    side: "sell",
    mint,
    symbol,
    inAmountUi: actualSold,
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
    usdcBalance: roundUsd(state.usdcBalance + usdcReceived),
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
  if (!existingIn || existingIn.amount <= 0) {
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

  const actualIn = Math.min(roundQty(params.fromAmount, existingIn.decimals), existingIn.amount);
  if (actualIn <= 0) return { ok: false, error: "Swap amount below mint precision", state };
  const scale = params.fromAmount > 0 ? actualIn / params.fromAmount : 1;
  const existingOut = state.positions[toMint];
  const resolvedToDecimals = resolveOutputDecimals(toMint, params.toDecimals, existingOut);
  if (resolvedToDecimals === null) {
    return {
      ok: false,
      error: "Destination token precision mismatch",
      state,
    };
  }
  const actualOut = roundQty(new Decimal(params.toAmount).times(scale), resolvedToDecimals);
  if (actualOut <= 0) {
    return {
      ok: false,
      error: "Received token quantity is below minimum precision",
      state,
    };
  }

  const remainingInAmount = roundQty(new Decimal(existingIn.amount).minus(actualIn), existingIn.decimals);
  const isFullSwap = remainingInAmount <= 0;
  const transferredCostBasis = allocatedBasis(existingIn, actualIn);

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
    const remainingBasis = roundUsd(Math.max(0, existingIn.costBasisUsd - transferredCostBasis));
    nextPositions[fromMint] = {
      ...existingIn,
      amount: remainingInAmount,
      costBasisUsd: remainingBasis,
      avgEntryPriceUsd: remainingBasis / remainingInAmount,
      lastPriceUsd: fromUnitPriceUsd > 0 ? fromUnitPriceUsd : existingIn.lastPriceUsd,
      updatedAt: timestamp,
    };
  }

  const nextOutAmount = roundQty(new Decimal(existingOut?.amount ?? 0).plus(actualOut), resolvedToDecimals);
  if (!preservesQuantity(existingIn.amount, -actualIn, remainingInAmount, existingIn.decimals) ||
      !preservesQuantity(existingOut?.amount ?? 0, actualOut, nextOutAmount, resolvedToDecimals)) {
    return { ok: false, error: "Swap balances exceed Demo wallet precision", state };
  }
  const nextOutCostBasis = roundUsd(
    (existingOut?.costBasisUsd ?? 0) + transferredCostBasis
  );
  const nextOutAvgEntry =
    nextOutAmount > 0 ? nextOutCostBasis / nextOutAmount : effectivePriceUsd;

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
    id: params.tradeId ?? makeTradeId(side),
    side,
    mint: toMint,
    symbol: toSymbol,
    inAmountUi: actualIn,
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
    usdcBalance: roundUsd(state.usdcBalance + clampedAdd),
    depositedUsdc: roundUsd(prevDeposited + clampedAdd),
  };
}

/** Explicit virtual SOL deposit. Never record a swap, cash flow from a
 * protocol, or trading profit when the trader funds the sandbox. */
export function depositDemoSol(
  state: PaperWalletState, qty: number,
  pool: { baseMint: string; priceUsd: number; address: string; suspiciousFlags?: string[] },
  mark?: { priceUsd: number | null; updatedAt: number | null; error: string | null },
): PaperWalletState {
  if (pool.baseMint !== SOL_MINT || !pool.address || pool.suspiciousFlags?.length ||
      !Number.isFinite(pool.priceUsd) || pool.priceUsd <= 0 || !Number.isFinite(qty) || qty <= 0) return state;
  const added = new Decimal(qty).toDecimalPlaces(9, Decimal.ROUND_UP).toNumber();
  // Use the same mark as the wallet header, not the locked strategy snapshot.
  const age = mark?.updatedAt ? Date.now() - mark.updatedAt : Infinity;
  const price = mark?.priceUsd && Number.isFinite(mark.priceUsd) && mark.priceUsd > 0 &&
    !mark.error && age >= 0 && age <= 15_000 ? mark.priceUsd : pool.priceUsd;
  const usd = roundUsd(added * price);
  if (!Number.isFinite(usd) || usd <= 0 || usd > 100_000_000) return state;
  const prev = state.positions[SOL_MINT];
  const amount = roundQty(new Decimal(prev?.amount ?? 0).plus(added), 9);
  if (!preservesQuantity(prev?.amount ?? 0, added, amount, 9)) return state;
  const costBasisUsd = roundUsd((prev?.costBasisUsd ?? 0) + usd);
  return {
    ...state,
    depositedUsdc: roundUsd((state.depositedUsdc ?? INITIAL_PAPER_USDC) + usd),
    positions: { ...state.positions, [SOL_MINT]: {
      mint: SOL_MINT, symbol: "SOL", decimals: 9, poolAddress: pool.address,
      amount, costBasisUsd, avgEntryPriceUsd: costBasisUsd / amount,
      lastPriceUsd: price, updatedAt: new Date().toISOString(),
    } },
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
    .filter((pos) => pos.amount > 0)
    .map((pos) => {
      const underlying = demoUnderlyingMint(pos.mint);
      const candidateLive = underlying === USDC_MINT ? 1 : livePricesByMint[underlying];
      const livePriceUsd = pos.mint.startsWith(DEMO_KAMINO_DEBT_PREFIX) ? -1 :
        typeof candidateLive === "number" &&
        Number.isFinite(candidateLive) &&
        candidateLive > 0
          ? candidateLive
          : pos.lastPriceUsd;
      const marketValueUsd = roundUsd(pos.amount * livePriceUsd);
      const posUnrealizedUsd = roundUsd(marketValueUsd - pos.costBasisUsd);
      const posUnrealizedPct =
        pos.costBasisUsd > 0
          ? (posUnrealizedUsd / pos.costBasisUsd) * 100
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
    baseDeposit > 0 ? (totalPnlUsd / baseDeposit) * 100 : 0;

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
    { priceUsd: number; reserveUsd: number }
  >();
  for (const p of pools) {
    if (!p.baseMint || !Number.isFinite(p.priceUsd) || p.priceUsd <= 0) continue;
    if (p.suspiciousFlags?.length) continue;
    const reserveUsd = Number.isFinite(p.reserveUsd ?? NaN) ? (p.reserveUsd ?? 0) : 0;
    const existing = bestByMint.get(p.baseMint);
    if (!existing || reserveUsd > existing.reserveUsd) {
      bestByMint.set(p.baseMint, { priceUsd: p.priceUsd, reserveUsd });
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
  poolsByAddress: ReadonlyMap<string, Pick<PoolPriceCandidate, "baseMint" | "suspiciousFlags">>
): string | undefined {
  const trimmed = poolAddress?.trim();
  if (!trimmed) return undefined;
  const pool = poolsByAddress.get(trimmed);
  return pool?.baseMint === mint && !pool.suspiciousFlags?.length ? trimmed : undefined;
}
