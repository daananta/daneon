import type { SolanaWalletPortfolio, SolanaWalletDefiPosition, SolanaWalletHolding } from "./solana-wallet-client";
import {
  RWA_MINTS, RWA_SYMBOLS, SOL_MINT, STABLE_PORTFOLIO_MINTS, STABLE_PORTFOLIO_SYMBOLS,
} from "./solana-assets";

export const STABLE_MINTS = STABLE_PORTFOLIO_MINTS;

export function classifyWalletAsset(symbol: string, mint?: string): "stable" | "rwa" | "crypto" {
  if (mint) {
    if (STABLE_MINTS.has(mint)) return "stable";
    return RWA_MINTS.has(mint) ? "rwa" : "crypto";
  }
  const upper = symbol.trim().toUpperCase();
  if (STABLE_PORTFOLIO_SYMBOLS.has(upper)) return "stable";
  return RWA_SYMBOLS.has(upper) ? "rwa" : "crypto";
}

export function clmmReceiptMints(positions: readonly SolanaWalletDefiPosition[] = []) {
  const receipts = new Set<string>();
  for (const p of positions) {
    if (p.kind === "clmm-lp" && p.positionAddress && p.mint) receipts.add(p.mint);
  }
  return receipts;
}

const rounded = (n: number) => Number(n.toFixed(6));

/** The RPC total is spot-only. Demo's total includes positions. Reconcile rows once, including negative debt. */
export function walletLedger(portfolio: SolanaWalletPortfolio) {
  const positions = portfolio.defiPositions ?? [];
  const ids = new Set<string>();
  let locked = 0, debt = 0, spot = 0;
  const receiptMints = clmmReceiptMints(positions);
  // RPC counts unpriced NFTs too. Their value is already in the LP position.
  const unpricedReceipts = portfolio.holdings.filter(h => receiptMints.has(h.mint) && h.priceUsd === 0).length;
  let partial = Boolean((portfolio.unpricedCount ?? 0) > unpricedReceipts || portfolio.defiIncomplete ||
    portfolio.tokenCount !== portfolio.holdings.length);
  const assets: SolanaWalletDefiPosition[] = [];
  const spotRows: SolanaWalletHolding[] = [];
  for (const p of positions) {
    if (!p.id || ids.has(p.id) || !Number.isFinite(p.valueUsd) || p.valueUsd === 0 ||
        (p.kind === "lending-borrow") !== (p.valueUsd < 0)) {
      partial = true;
      continue;
    }
    ids.add(p.id);
    if (p.kind === "lending-borrow") debt -= p.valueUsd;
    else {
      locked += p.valueUsd;
      assets.push(p);
    }
  }
  for (const h of portfolio.holdings) {
    const key = (h.tokenProgram === "native-sol" ? "native" : "token") + "/" + h.mint;
    if (receiptMints.has(h.mint)) continue;
    if (!h.mint || ids.has(key) || !Number.isFinite(h.amount) || h.amount <= 0 ||
        !(h.priceUsd > 0) || !Number.isFinite(h.amount * h.priceUsd) || !(h.valueUsd >= 0) ||
        !Number.isFinite(h.valueUsd) || (h.tokenProgram === "native-sol" && h.mint !== SOL_MINT)) {
      partial = true;
      continue;
    }
    ids.add(key);
    const valueUsd = h.amount * h.priceUsd;
    if (Math.abs(valueUsd - h.valueUsd) > 0.01) partial = true;
    spotRows.push({ ...h, valueUsd });
    spot += valueUsd;
  }
  const net = rounded(spot + locked - debt);
  const demo = portfolio.rpcSource === "demo-paper-wallet";
  if (!Number.isFinite(net) || !Number.isFinite(portfolio.totalValueUsd) ||
      Math.abs((demo ? net : rounded(spot)) - portfolio.totalValueUsd) > 0.01) partial = true;
  return { spot: rounded(spot), locked: rounded(locked), debt: rounded(debt), net, assets, spotRows, partial,
    readOnly: partial || positions.length > 0 };
}
