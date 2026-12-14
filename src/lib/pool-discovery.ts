import { SOL_MINT, USDC_MINT, detectTokenImpersonation } from "./solana-assets";
import { isValidSolanaPubkey } from "./solana-wallet-client";
import type { SolanaPool } from "./types";
import { poolTurnover } from "./order-size-comparison";

/** Only for estimated step amounts. A pool price is not a staking conversion or a fill. */
export function selectDisplayPool(
  result: { pools: SolanaPool[]; stale: boolean; source: string } | undefined,
  mint: string,
) {
  if (!result || result.stale || !["coingecko-pro", "geckoterminal-public"].includes(result.source)) return null;
  let best: SolanaPool | null = null;
  for (const pool of result.pools) {
    if (pool.baseMint !== mint || (pool.quoteMint !== SOL_MINT && pool.quoteMint !== USDC_MINT) ||
        pool.suspiciousFlags?.length || !Number.isFinite(pool.priceUsd) || pool.priceUsd <= 0 ||
        !Number.isFinite(pool.reserveUsd) || pool.reserveUsd <= 0) continue;
    if (!best || pool.reserveUsd > best.reserveUsd) best = pool;
  }
  return best;
}

export type PoolView = "trending" | "rising" | "fading" | "turnover";

/** Filter and rank the same feed before limiting the list. Never mutate its cached order. */
export function discoveryPools(pools: SolanaPool[], activeAddress: string, view: PoolView = "trending") {
  const mints = new Set<string>();
  const symbols = new Set(["SOL", "WSOL", "USDC", "USDT"]);
  const active = pools.find(pool => pool.address === activeAddress);
  if (active) {
    mints.add(active.baseMint);
    symbols.add(active.baseSymbol.trim().toUpperCase());
  }
  const rows: SolanaPool[] = [];
  const turnover = (p: SolanaPool) => poolTurnover(p.volume24hUsd, p.reserveUsd) ?? 0;
  const direction = view === "fading" ? -1 : 1;
  const ranked = view === "trending" ? pools : view === "turnover"
    ? pools.filter(p => turnover(p) > 0).sort((a, b) => turnover(b) - turnover(a))
    : pools.filter(p => p.activity1hPct != null && Number.isFinite(p.activity1hPct) && p.activity1hPct * direction > 0)
      .sort((a, b) => direction * (b.activity1hPct! - a.activity1hPct!));
  for (const pool of ranked) {
    const symbol = pool.baseSymbol?.trim().toUpperCase();
    if (!symbol || !pool.quoteSymbol || !isValidSolanaPubkey(pool.address) ||
        !isValidSolanaPubkey(pool.baseMint) || !isValidSolanaPubkey(pool.quoteMint) ||
        pool.baseMint === pool.quoteMint ||
        pool.address === activeAddress || pool.suspiciousFlags?.length ||
        mints.has(pool.baseMint) || symbols.has(symbol) ||
        !Number.isFinite(pool.reserveUsd) || pool.reserveUsd <= 0) continue;
    const base = detectTokenImpersonation(pool.baseSymbol, pool.baseMint);
    const quote = detectTokenImpersonation(pool.quoteSymbol, pool.quoteMint);
    if (base.isFakeCanonical || base.isHomograph || quote.isFakeCanonical || quote.isHomograph) continue;
    mints.add(pool.baseMint);
    symbols.add(symbol);
    rows.push(pool);
    if (rows.length === 4) break;
  }
  return rows;
}
