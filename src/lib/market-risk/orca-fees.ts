import {
  FEE_RATE_MUL_VALUE, ORCA_WHIRLPOOL_PROGRAM_ID, ParsableWhirlpool, PoolUtil,
} from "@orca-so/whirlpools-sdk";
import { PublicKey } from "@solana/web3.js";
import { z } from "zod";
import { resolveSolanaRpcCandidates } from "../jupiter-simulate";
import { setBoundedMap } from "../rate-limit";
import { isRpcBackedOff, recordRpcFailure } from "../rpc-backoff";
import { fresh } from "./policy";
import { clmmVenue, type ClmmObservation, type PoolFee } from "./pool-fees";

type Pool = { address: string; baseMint: string; quoteMint: string; dexId: string };
// Meteora DLMM zero-copy LbPair layout, including the Anchor discriminator.
const METEORA_DLMM_PROGRAM_ID = "LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo";
const METEORA_LB_PAIR_SIZE = 904;
const METEORA_LB_PAIR_DISCRIMINATOR = Buffer.from([33, 11, 49, 98, 181, 101, 177, 13]);
const RPC_CHUNK_SIZE = 10;
const rpcResult = z.object({ result: z.object({
  context: z.object({ slot: z.number().int().positive() }), value: z.array(z.unknown()).max(RPC_CHUNK_SIZE),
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
  if (venue === "meteora") {
    const result = account.extend({ owner: z.literal(METEORA_DLMM_PROGRAM_ID) }).safeParse(raw);
    if (!result.success) return null;
    const data = Buffer.from(result.data.data[0], "base64");
    if (data.length !== METEORA_LB_PAIR_SIZE || !data.subarray(0, 8).equals(METEORA_LB_PAIR_DISCRIMINATOR)) return null;
    const binStep = data.readUInt16LE(80);
    if (!binStep) return null;
    const x = new PublicKey(data.subarray(88, 120)).toBase58();
    const y = new PublicKey(data.subarray(120, 152)).toBase58();
    return x !== y && ((pool.baseMint === x && pool.quoteMint === y) || (pool.baseMint === y && pool.quoteMint === x))
      ? { clmmObservation } : null;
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

async function readChunk(pools: Pool[]) {
  const candidates = resolveSolanaRpcCandidates(process.env.SOLANA_RPC_URL)
    .filter(url => !isRpcBackedOff(url, "getMultipleAccounts"))
    .slice(0, 2);
  for (const url of candidates) {
    try {
      const res = await fetch(url, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getMultipleAccounts",
          params: [pools.map(p => p.address), { commitment: "confirmed", encoding: "base64" }] }),
        cache: "no-store", redirect: "error", signal: AbortSignal.timeout(3500),
      });
      if (!res.ok) {
        recordRpcFailure(url, "getMultipleAccounts", res.status, res.headers.get("retry-after"));
        continue;
      }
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

async function readBatch(pools: Pool[]) {
  const chunks = [];
  for (let i = 0; i < pools.length; i += RPC_CHUNK_SIZE) {
    chunks.push(readChunk(pools.slice(i, i + RPC_CHUNK_SIZE)));
  }
  return (await Promise.all(chunks)).flat();
}

const MAX_PENDING_CLMM = 128;
const completedCache = new Map<string, { at: number; value: PoolCheck }>();
const pendingReads = new Map<string, { at: number; promise: Promise<PoolCheck | null> }>();
const key = (p: Pool) => [p.address, p.baseMint, p.quoteMint, p.dexId].join("/");

/** Share a bounded RPC batch between discovery and pool detail. No per-slider calls. */
export async function clmmAccounts(pools: Pool[]) {
  const now = Date.now();
  const jobs = new Map<string, Promise<PoolCheck | null>>();
  const missing: Pool[] = [];
  const seenMissing = new Set<string>();
  for (const pool of pools.filter(p => clmmVenue(p.dexId)).slice(0, 18)) {
    const k = key(pool);
    // 1. Always reuse a fresh in-flight read BEFORE checking pending capacity.
    const inFlight = pendingReads.get(k);
    if (inFlight && fresh(inFlight.at, now, 60_000)) {
      jobs.set(k, inFlight.promise);
      continue;
    }
    // 2. Reuse a fresh settled result from completedCache.
    const settled = completedCache.get(k);
    if (settled && fresh(settled.at, now, 60_000)) {
      jobs.set(k, Promise.resolve(settled.value));
      continue;
    }
    // 3. Admit new in-flight keys only while strictly below capacity; NEVER evict active promises.
    const replacesExpiredSameKey = Boolean(inFlight && !fresh(inFlight.at, now, 60_000));
    if (!seenMissing.has(k) && (replacesExpiredSameKey || pendingReads.size + missing.length < MAX_PENDING_CLMM)) {
      seenMissing.add(k);
      missing.push(pool);
    }
  }
  if (missing.length) {
    const batch = readBatch(missing);
    missing.forEach((pool, index) => {
      const k = key(pool);
      const result = batch
        .then(values => {
          const val = values[index] ?? null;
          if (val !== null) {
            const existing = completedCache.get(k);
            if (!existing || val.clmmObservation.observedAt >= existing.at) {
              setBoundedMap(completedCache, k, { at: val.clmmObservation.observedAt, value: val }, 128);
            }
          }
          return val;
        })
        .finally(() => {
          if (pendingReads.get(k)?.promise === result) pendingReads.delete(k);
        });
      pendingReads.set(k, { at: now, promise: result });
      jobs.set(k, result);
    });
  }
  const checks = new Map(await Promise.all([...jobs].map(async ([id, result]) => [id, await result] as const)));
  return (pool: Pool) => checks.get(key(pool));
}
