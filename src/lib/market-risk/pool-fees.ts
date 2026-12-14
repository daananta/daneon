import Decimal from "decimal.js";
import { z } from "zod";
import type { SolanaPool } from "../types";
import type { GenUiExecutionStepSpec } from "../genui-engine";

const observedAt = z.number().finite().positive();
const feeObservation = z.union([
  z.object({ source: z.enum(["pool-field", "pool-label"]), observedAt }),
  z.object({ source: z.literal("orca-rpc"), observedAt, slot: z.number().int().positive(),
    adaptive: z.boolean(), baseBps: z.number().finite().nonnegative() }),
]);
export type FeeObservation = z.infer<typeof feeObservation>;

export type PoolFee = { feeTierBps: number | null; feeObservation?: FeeObservation };

export function matchesLpVenue(dexId: string, venue: string) {
  const dex = dexId.toLowerCase();
  return dex === venue || dex.startsWith(venue + "-") || dex.startsWith(venue + "_");
}

export function clmmVenue(dexId: string) {
  if (/^orca(?:[-_]whirlpools?)?$/i.test(dexId)) return "orca" as const;
  if (dexId.toLowerCase() === "raydium-clmm") return "raydium" as const;
  if (/^meteora(?:[-_]dlmm)?$/i.test(dexId)) return "meteora" as const;
}

/** The RPC result is tied to the account and pair, independently of its published fee. */
export type ClmmObservation = {
  source: "solana-rpc";
  venue: "orca" | "raydium" | "meteora";
  address: string;
  baseMint: string;
  quoteMint: string;
  slot: number;
  observedAt: number;
};

export function verifiedClmm(pool: SolanaPool, baseMint?: string, quoteMint?: string) {
  const obs = pool.clmmObservation;
  return Boolean(obs && obs.source === "solana-rpc" && obs.address === pool.address &&
    pool.address && baseMint && quoteMint && baseMint !== quoteMint && !pool.suspiciousFlags?.length &&
    pool.baseMint === baseMint && pool.quoteMint === quoteMint && obs.baseMint === baseMint &&
    obs.quoteMint === quoteMint && obs.venue === clmmVenue(pool.dexId) &&
    Number.isSafeInteger(obs.slot) && obs.slot > 0 && Number.isFinite(obs.observedAt) && obs.observedAt > 0);
}

// Saved strategy markets are untyped. Resolve by LP step identity, never by
// the strategy's spot anchor or a display label.
const savedPool = z.object({
  address: z.string().min(1), baseMint: z.string().min(1), quoteMint: z.string().min(1), dexId: z.string(),
  volume24hUsd: z.number().nonnegative(), reserveUsd: z.number().nonnegative(),
  observation: z.object({ source: z.enum(["coingecko-pro", "geckoterminal-public"]), observedAt }),
  feeTierBps: z.number().nonnegative().nullable(), feeObservation: feeObservation.optional(),
});
export function lpFeeReference(step: Pick<GenUiExecutionStepSpec,
  "poolAddress" | "protocol" | "inputMint" | "secondaryInputMint">, snapshots: readonly unknown[]) {
  if (!step.poolAddress || !step.inputMint || !step.secondaryInputMint) return null;
  for (const raw of snapshots) {
    const pool = savedPool.safeParse(raw).data;
    if (!pool || pool.address !== step.poolAddress || pool.baseMint !== step.inputMint ||
        pool.quoteMint !== step.secondaryInputMint || !matchesLpVenue(pool.dexId, step.protocol)) continue;
    const rate = pool.feeObservation;
    if (rate?.source === "orca-rpc" && (step.protocol !== "orca" ||
        pool.feeTierBps !== (rate.adaptive ? null : rate.baseBps))) return null;
    return pool;
  }
  return null;
}

/** Percent to bps, including sub-bp tiers. Missing data and a published zero are distinct. */
export function observedFeeBps(name: string, field?: unknown): number | null {
  const fromLabel = field == null || (typeof field === "string" && !field.trim());
  const raw = fromLabel ? name.trim().match(/(?:^|\s)(\d+(?:\.\d+)?)%\s*$/)?.[1] : field;
  if (typeof raw !== "number" && typeof raw !== "string") return null;
  const value = String(raw).trim();
  if (!/^\d+(?:\.\d+)?$/.test(value) || value.length > 32 || Number(value) > 25) return null;
  return new Decimal(value).mul(100).toNumber();
}

export function marketFee(name: string, field: unknown, observedAt: number): PoolFee {
  const feeTierBps = observedFeeBps(name, field);
  if (feeTierBps === null) return { feeTierBps };
  const fromLabel = field == null || (typeof field === "string" && !field.trim());
  return { feeTierBps, feeObservation: { source: fromLabel ? "pool-label" : "pool-field", observedAt } };
}

export function effectiveFeeBps(pool: Pick<PoolFee, "feeTierBps" | "feeObservation">) {
  const fee = pool.feeObservation;
  if (fee?.source === "orca-rpc" && (fee.adaptive || fee.baseBps !== pool.feeTierBps)) return null;
  return pool.feeTierBps;
}

export function grossFeeApr(volume: number | null, tvl: number, bps: number | null) {
  if (bps == null || !Number.isFinite(bps) || bps < 0 || volume == null || !Number.isFinite(volume) || volume < 0 ||
      !Number.isFinite(tvl) || tvl <= 0) return null;
  const apr = volume / tvl * (bps / 10000) * 365 * 100;
  return Number.isFinite(apr) ? apr : null;
}

/** Bound the scenario input separately from the uncapped gross reference. */
export function modelFeeApr(volume: number | null, tvl: number, bps: number | null) {
  const gross = grossFeeApr(volume, tvl, bps);
  return gross === null ? null : Number(Math.min(450, gross).toFixed(1));
}

export function feePercent(bps: number | null | undefined) {
  return bps == null || !Number.isFinite(bps) ? "—" : new Decimal(bps).div(100).toString() + "%";
}
