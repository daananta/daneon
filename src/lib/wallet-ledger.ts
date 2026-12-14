import type { SolanaWalletPortfolio, SolanaWalletDefiPosition, SolanaWalletHolding } from "./solana-wallet-client";
import { SOL_MINT, USDC_MINT } from "./solana-assets";

export const STABLE_MINTS = new Set([
  USDC_MINT,
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
  "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo",
  "USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA",
  "2u1tszSeqZ3qBWF3uNGPFc8TzMk2tdiwknnRMWGWjGWH",
  "HzwqbKZw8HxMN6bF2yFZNrht3c2iXXzpKcFu7uBEDKtr",
  "9zNQRsGLjNKwCUU5Gq5LR8beUCPzQMVMqKAi3SSZh54u",
  "A1KLoBrKBde8Ty9qtNQUtq3C2ortoC3u7twggz7sEto6",
]);

const rounded = (n: number) => Number(n.toFixed(6));

/** The RPC total is spot-only. Demo's total includes positions. Reconcile rows once, including negative debt. */
export function walletLedger(portfolio: SolanaWalletPortfolio) {
  const positions = portfolio.defiPositions ?? [];
  const ids = new Set<string>();
  let locked = 0, debt = 0, spot = 0;
  let partial = Boolean(portfolio.unpricedCount || portfolio.defiIncomplete ||
    portfolio.tokenCount !== portfolio.holdings.length);
  const assets: SolanaWalletDefiPosition[] = [];
  const spotRows: SolanaWalletHolding[] = [];
  const receiptMints = new Set(positions.filter(p => p.kind === "clmm-lp" && p.positionAddress && p.mint).map(p => p.mint));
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
