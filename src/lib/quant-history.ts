import { CANONICAL_SOLANA_MINTS } from "./solana-assets";
import { boundary, DAY_SEC, seriesError } from "./market-risk/closed-candles";
import type { OhlcvCandle, SolanaPool } from "./types";

type SeriesSource = {
  network: "solana"; poolAddress: string; baseMint: string; quoteMint: string; currency: "usd";
  observedAt: number; source: "coingecko-pro" | "geckoterminal-public"; intervalSeconds: number;
  throughExclusive: number; closes: number;
};

type BasketHistory = {
  markets: { primary: SeriesSource; gold: SeriesSource | null };
  candles: OhlcvCandle[];
  goldCandles: OhlcvCandle[];
};

export function currentBasketHistory(
  history: BasketHistory | undefined, pool: SolanaPool, needGold: boolean, now = Date.now(),
) {
  const through = boundary(now, DAY_SEC);
  const valid = (source: SeriesSource | null, bars: OhlcvCandle[]) =>
    source?.network === "solana" && source.currency === "usd" &&
    (source.source === "coingecko-pro" || source.source === "geckoterminal-public") &&
    source.intervalSeconds === DAY_SEC && source.throughExclusive === through &&
    Number.isFinite(source.observedAt) && source.observedAt >= through * 1000 && source.observedAt <= now &&
    Array.isArray(bars) && bars.length >= 3 && source.closes === bars.length &&
    !seriesError(bars, through, DAY_SEC);
  const primary = history?.markets?.primary;
  if (!history || !primary || primary.poolAddress !== pool.address || primary.baseMint !== pool.baseMint ||
      primary.quoteMint !== pool.quoteMint || !valid(primary, history.candles)) return null;
  if (needGold) {
    const gold = history.markets.gold ?? primary;
    if (!CANONICAL_SOLANA_MINTS.PAXG.has(gold.baseMint) || !valid(gold, history.goldCandles)) return null;
  }
  return history;
}

export async function loadBasketHistory(pool: SolanaPool, needGold: boolean, signal: AbortSignal) {
  const res = await fetch("/api/quant", {
    method: "POST", headers: { "Content-Type": "application/json" }, signal,
    body: JSON.stringify({ mode: "history", poolAddress: pool.address, baseMint: pool.baseMint,
      quoteMint: pool.quoteMint, spotPrice: pool.priceUsd, goldWeightPct: needGold ? 100 : 0, usdcWeightPct: 0 }),
  });
  if (!res.ok) throw new Error("Basket history unavailable");
  const history = currentBasketHistory(await res.json(), pool, needGold);
  if (!history) throw new Error("Stale or mismatched basket history");
  return history;
}
