import { modelFeeApr } from "@/lib/market-risk/pool-fees";
import { computePoolHealth } from "@/lib/market-risk/pool-metrics";
import { fresh } from "@/lib/market-risk/policy";
import { detectTokenImpersonation } from "@/lib/solana-assets";
import type { SolanaPool } from "@/lib/types";
import type { TerminalPoolDetail } from "./types";

export interface PoolResponse {
  poolDetail?: TerminalPoolDetail | null;
  stale?: boolean;
}

/** A missing measurement in a newer response cannot inherit an older observation time or value. */
export function marketSnapshot(data: PoolResponse | null, address: string, now = Date.now()): SolanaPool | null {
  const d = data?.poolDetail;
  if (!d || data?.stale || !address || d.address !== address || !d.observation ||
      !fresh(d.observation.observedAt, now) || !d.baseToken?.address || !d.quoteToken?.address ||
      d.baseToken.address === d.quoteToken.address || !Number.isFinite(d.priceUsd) || d.priceUsd <= 0 ||
      d.reserveUsd == null || !Number.isFinite(d.reserveUsd) || d.reserveUsd < 0) return null;
  for (const token of [d.baseToken, d.quoteToken]) {
    const identity = detectTokenImpersonation(token.symbol, token.address);
    if (identity.isHomograph || identity.isFakeCanonical) return null;
  }
  const buys = d.transactions?.h24?.buys ?? null;
  const sells = d.transactions?.h24?.sells ?? null;
  const vol = d.volumeUsd?.h24 ?? null;
  const health = vol != null && buys != null && sells != null && d.reserveUsd > 0
    ? computePoolHealth(d.reserveUsd, vol, buys, sells) : null;
  return {
    observation: d.observation, address, name: d.name,
    baseSymbol: d.baseToken.symbol, quoteSymbol: d.quoteToken.symbol,
    baseMint: d.baseToken.address, quoteMint: d.quoteToken.address,
    baseImageUrl: d.baseToken.imageUrl, coingeckoCoinId: d.baseToken.coingeckoCoinId,
    dexId: d.dexId, dexName: d.dexName, feeTierBps: d.feeTierBps ?? null,
    feeObservation: d.feeObservation, clmmObservation: d.clmmObservation,
    priceUsd: d.priceUsd, quotePriceUsd: d.quotePriceUsd,
    priceChange24h: d.priceChangePct?.h24 ?? null, volume24hUsd: vol,
    reserveUsd: d.reserveUsd, fdvUsd: d.fdvUsd ?? null, marketCapUsd: d.marketCapUsd ?? null,
    buys24h: buys, sells24h: sells, poolCreatedAt: d.poolCreatedAt,
    estimatedBaseApr: modelFeeApr(vol, d.reserveUsd, d.feeTierBps),
    healthScore: health?.score ?? null, healthLabel: health?.label ?? null,
    isSolPaired: /^(W?SOL)$/i.test(d.quoteToken.symbol),
    geckoTerminalUrl: d.geckoTerminalUrl, jupiterSwapUrl: d.jupiterSwapUrl,
  };
}

export function refreshMarket(pools: SolanaPool[], data: PoolResponse | undefined, now = Date.now()) {
  const address = data?.poolDetail?.address;
  if (!address) return pools;
  const prior = pools.find((p) => p.address === address);
  if (!prior) return pools;
  const next = marketSnapshot(data ?? null, address, now);
  if (!next || next.baseMint !== prior.baseMint || next.quoteMint !== prior.quoteMint ||
      next.dexId !== prior.dexId || (prior.observation?.observedAt ?? 0) >= next.observation!.observedAt) return pools;
  return pools.map((p) => p === prior ? { ...next, suspiciousFlags: p.suspiciousFlags } : p);
}
