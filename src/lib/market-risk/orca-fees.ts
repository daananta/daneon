import {
  FEE_RATE_MUL_VALUE, ORCA_WHIRLPOOL_PROGRAM_ID, ParsableWhirlpool, PoolUtil,
} from "@orca-so/whirlpools-sdk";
import { PublicKey } from "@solana/web3.js";
import { z } from "zod";
import { resolveSolanaRpcCandidates } from "../jupiter-simulate";
import { setBoundedMap } from "../rate-limit";
import { fresh } from "./policy";
import { clmmVenue, type ClmmObservation, type PoolFee } from "./pool-fees";

type Pool = { address: string; baseMint: string; quoteMint: string; dexId: string };
const rpcResult = z.object({ result: z.object({
  context: z.object({ slot: z.number().int().positive() }), value: z.array(z.unknown()).max(18),
}) });
const account = z.object({
  owner: z.literal(ORCA_WHIRLPOOL_PROGRAM_ID.toBase58()),
  data: z.tuple([z.string().max(4096), z.literal("base64")]),
});

export function decodeOrcaFee(pool: Pool, raw: unknown, slot: number, observedAt: number): PoolFee | null {
  const parsed = account.safeParse(raw);
  if (!parsed.success) return null;
  try {
    const whirlpool = ParsableWhirlpool.parse(new PublicKey(pool.address),
      { data: Buffer.from(parsed.data.data[0], "base64"), owner: ORCA_WHIRLPOOL_PROGRAM_ID,
        executable: false, lamports: 0, rentEpoch: 0 });
    if (!whirlpool) return null;
    const a = whirlpool.tokenMintA.toBase58(), b = whirlpool.tokenMintB.toBase58();
    if (a === b || !((a === pool.baseMint && b === pool.quoteMint) ||
        (a === pool.quoteMint && b === pool.baseMint))) return null;
    const baseBps = whirlpool.feeRate * 10_000 / FEE_RATE_MUL_VALUE.toNumber();
    const adaptive = PoolUtil.isInitializedWithAdaptiveFee(whirlpool);
    return { feeTierBps: adaptive ? null : baseBps,
      feeObservation: { source: "orca-rpc", observedAt, slot, adaptive, baseBps } };
  } catch {
    return null; // Malformed Whirlpool state is never a zero-fee pool.
  }
}

type PoolCheck = { clmmObservation: ClmmObservation; fee?: PoolFee };

export async function checkClmm(pool: Pool, raw: unknown, slot: number, observedAt: number): Promise<PoolCheck | null> {
  const venue = clmmVenue(pool.dexId);
  if (!venue || pool.baseMint === pool.quoteMint || !Number.isSafeInteger(slot) || slot <= 0) return null;
  const clmmObservation: ClmmObservation = {
    source: "solana-rpc", venue, address: pool.address, baseMint: pool.baseMint, quoteMint: pool.quoteMint, slot, observedAt,
  };
  if (venue === "orca") {
    const fee = decodeOrcaFee(pool, raw, slot, observedAt);
    return fee ? { clmmObservation, fee } : null;
  }
  const { CLMM_PROGRAM_ID, getPdaPoolId, PoolInfoLayout } = await import("@raydium-io/raydium-sdk-v2");
  const result = account.extend({ owner: z.literal(CLMM_PROGRAM_ID.toBase58()) }).safeParse(raw);
  if (!result.success) return null;
  const data = Buffer.from(result.data.data[0], "base64");
  if (data.length !== PoolInfoLayout.span) return null;
  try {
    const state = PoolInfoLayout.decode(data);
    const a = state.mintA.toBase58(), b = state.mintB.toBase58();
    if (!((pool.baseMint === a && pool.quoteMint === b) || (pool.baseMint === b && pool.quoteMint === a))) return null;
    const pda = getPdaPoolId(CLMM_PROGRAM_ID, state.configId, state.mintA, state.mintB);
    if (pda.publicKey.toBase58() !== pool.address || pda.nonce !== state.bump ||
        !state.tickSpacing || state.sqrtPriceX64.isZero()) return null;
    return { clmmObservation };
  } catch {
    return null; // Unsupported or malformed pool account.
  }
}

async function readBatch(pools: Pool[]) {
  for (const url of resolveSolanaRpcCandidates(process.env.SOLANA_RPC_URL).slice(0, 2)) {
    try {
      const res = await fetch(url, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getMultipleAccounts",
          params: [pools.map(p => p.address), { commitment: "confirmed", encoding: "base64" }] }),
        cache: "no-store", redirect: "error", signal: AbortSignal.timeout(1800),
      });
      if (!res.ok) continue;
      const { result } = rpcResult.parse(await res.json());
      if (result.value.length !== pools.length) continue;
      const at = Date.now();
      return await Promise.all(pools.map((pool, i) => checkClmm(pool, result.value[i], result.context.slot, at)));
    } catch {
      // Only configured endpoints can be used for a retry.
    }
  }
  return pools.map(() => null);
}

const cache = new Map<string, { at: number; result: Promise<PoolCheck | null> }>();
const key = (p: Pool) => [p.address, p.baseMint, p.quoteMint, p.dexId].join("/");

/** Share a bounded RPC batch between discovery and pool detail. No per-slider calls. */
export async function clmmAccounts(pools: Pool[]) {
  const now = Date.now();
  const jobs = new Map<string, Promise<PoolCheck | null>>();
  const missing: Pool[] = [];
  for (const pool of pools.filter(p => clmmVenue(p.dexId)).slice(0, 18)) {
    const existing = cache.get(key(pool));
    if (existing && fresh(existing.at, now, 60_000)) jobs.set(key(pool), existing.result);
    else missing.push(pool);
  }
  if (missing.length) {
    const batch = readBatch(missing);
    missing.forEach((pool, index) => {
      const result = batch.then(values => values[index]);
      setBoundedMap(cache, key(pool), { at: now, result }, 128);
      jobs.set(key(pool), result);
    });
  }
  const checks = new Map(await Promise.all([...jobs].map(async ([id, result]) => [id, await result] as const)));
  return (pool: Pool) => checks.get(key(pool));
}
