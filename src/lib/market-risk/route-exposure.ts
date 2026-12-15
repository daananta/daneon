import Decimal from "decimal.js";
import { positiveAtoms } from "../swap-intent";
import { USDC_MINT } from "../solana-assets";
import { isValidSolanaPubkey } from "@/lib/solana-wallet-client";
import type { JupiterRouteHop } from "@/lib/solana-onchain";
import type { RoutePoolEvidence } from "./liquidity-flow";
import { estimateFresh, fresh, MARKET } from "./policy";

export type Hop = Pick<JupiterRouteHop, "ammKey" | "inputMint" | "outputMint" | "dexLabel" | "inAmount" | "outAmount">;
export interface Legs {
  entry: { routePlan: readonly Hop[]; inputMint?: string; outputMint?: string; inAmount?: string; outAmount?: string } | null;
  exit: { routePlan: readonly Hop[]; returnedRaw?: string } | null;
}

export function routeKeys(rows: readonly Legs[], selected: string, mint: string) {
  const all = rows.flatMap(r => [...(r.exit?.routePlan ?? []), ...(r.entry?.routePlan ?? [])]);
  const touchesMint = (hop: Hop) => hop.inputMint === mint || hop.outputMint === mint;
  const keys = new Set([...all.filter(touchesMint), ...all.filter(h => !touchesMint(h))].map(h => h.ammKey));
  // One malformed AMM key must not invalidate the entire request. Its hop remains unverified.
  return [...keys].filter(k => k !== selected && isValidSolanaPubkey(k) && k.trim() === k)
    .slice(0, MARKET.maxPools).sort();
}

/** Jupiter AMM keys can be unindexed or represent different accounts. Never match by ticker or name. */
export function matchRoute(hops: readonly Hop[] | undefined, pools: readonly RoutePoolEvidence[], now: number) {
  return (hops ?? []).map(hop => {
    const pool = pools.find(p => p.address === hop.ammKey && fresh(p.observedAt, now) &&
      (!p.estimate || estimateFresh(p.estimate, now)) &&
      ((p.base === hop.inputMint && p.quote === hop.outputMint) ||
       (p.base === hop.outputMint && p.quote === hop.inputMint))) ?? null;
    return { hop, pool };
  });
}

type Matched = ReturnType<typeof matchRoute>;

function hasReserve(pool: RoutePoolEvidence | null): pool is RoutePoolEvidence & { reserve: number } {
  return pool?.reserve != null && Number.isFinite(pool.reserve) && pool.reserve > 0;
}

// Count hops, not unique venues. An inventory estimate never becomes provider TVL.
export function sellCoverage(hops: Matched) {
  let tvl = 0, estimates = 0;
  for (const { pool } of hops) {
    if (!hasReserve(pool)) continue;
    if (pool.estimate) estimates++;
    else tvl++;
  }
  return { total: hops.length, tvl, estimates };
}

type PoolShare = { address: string; venue: string; estimated?: true; tvl: number; notionalUsd: Decimal; pct: Decimal };
export type SellExposure = { complete: boolean; pools: PoolShare[]; peak: PoolShare | null };

/** Allocate the original USDC notional along the reverse quote. A junction
 * splits in proportion to actual input atoms, not Jupiter's rounded percent.
 * Never add sequential hops together as if they were independent orders. */
export function sellExposure({ entry, exit }: Legs, hops: Matched, allowEstimate = false, now?: number): SellExposure | null {
  if (!entry || entry.inputMint !== USDC_MINT || !entry.outputMint || !positiveAtoms(entry.inAmount) ||
      !positiveAtoms(entry.outAmount) || !positiveAtoms(exit?.returnedRaw) || !hops.length || hops.length > 64) return null;
  const pending = new Map<string, Matched>();
  const incoming = new Map<string, number>();
  for (const item of hops) {
    const h = item.hop;
    if (!positiveAtoms(h.inAmount) || !positiveAtoms(h.outAmount) || !h.inputMint || !h.outputMint ||
        h.inputMint === USDC_MINT || h.outputMint === entry.outputMint || h.inputMint === h.outputMint) return null;
    const group = pending.get(h.inputMint) ?? [];
    group.push(item);
    pending.set(h.inputMint, group);
    incoming.set(h.outputMint, (incoming.get(h.outputMint) ?? 0) + 1);
  }
  const flows = new Map([[entry.outputMint, {
    raw: BigInt(entry.outAmount), usd: new Decimal(entry.inAmount).div(1e6),
  }]]);
  const totals = new Map<string, PoolShare>();
  let complete = true;
  while (pending.size) {
    const mint = [...pending.keys()].find(k => !incoming.get(k) && flows.has(k));
    if (!mint) return null; // cycle or disconnected branch
    const group = pending.get(mint)!;
    pending.delete(mint);
    const source = flows.get(mint)!;
    if (group.reduce((sum, h) => sum + BigInt(h.hop.inAmount!), BigInt(0)) !== source.raw) return null;
    for (const { hop, pool } of group) {
      const usd = source.usd.mul(hop.inAmount!).div(source.raw.toString());
      const next = flows.get(hop.outputMint) ?? { raw: BigInt(0), usd: new Decimal(0) };
      next.raw += BigInt(hop.outAmount!);
      next.usd = next.usd.add(usd);
      flows.set(hop.outputMint, next);
      incoming.set(hop.outputMint, incoming.get(hop.outputMint)! - 1);
      if (!hasReserve(pool) || (pool.estimate && (!allowEstimate || (now !== undefined && !estimateFresh(pool.estimate, now))))) {
        complete = false;
        continue;
      }
      const notionalUsd = usd.add(totals.get(pool.address)?.notionalUsd ?? 0);
      totals.set(pool.address, { address: pool.address, venue: hop.dexLabel, tvl: pool.reserve,
        ...(pool.estimate ? { estimated: true as const } : {}), notionalUsd, pct: notionalUsd.mul(100).div(pool.reserve) });
    }
  }
  if (flows.get(USDC_MINT)?.raw !== BigInt(exit.returnedRaw) ||
      [...flows.keys()].some(mint => mint !== USDC_MINT && !hops.some(h => h.hop.inputMint === mint))) return null;
  const pools = [...totals.values()].sort((a, b) => b.pct.cmp(a.pct));
  return { pools, complete, peak: pools[0] ?? null };
}
