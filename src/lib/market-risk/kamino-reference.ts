import { Reserve } from "@kamino-finance/klend-sdk/dist/@codegen/klend/accounts/Reserve";
import { StakePoolLayout } from "@solana/spl-stake-pool";
import Decimal from "decimal.js";
import { z } from "zod";
import { SOL_MINT, USDC_MINT, TOKEN_PROGRAM_ID } from "../solana-onchain";
import { JITOSOL_MINT, PROTOCOL_PROGRAM_IDS } from "../protocol-simulate";
import { getPrimaryRpcCandidates, JITO_STAKE_POOL_ADDRESS, KAMINO_MAIN_MARKET_ADDRESS as market } from "../protocol-tx/rpc";
import { isRpcBackedOff, recordRpcFailure } from "../rpc-backoff";
import { amount } from "./policy";

// Fixed Main Market, never user-chosen addresses. This reference does not rewrite the plan.
const metric = z.object({
  reserve: z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/),
  liquidityTokenMint: z.string(),
  maxLtv: z.unknown(), borrowApy: z.unknown(),
});
const mintOf = { SOL: SOL_MINT, jitoSOL: JITOSOL_MINT };
type Collateral = keyof typeof mintOf;

type Metric = z.infer<typeof metric>;

// Metrics can list several term markets for one mint. Keep candidate ordering
// aligned with getMultipleAccounts, never pick whichever USDC appears first.
function candidates(raw: unknown, collateral: Collateral) {
  if (!Array.isArray(raw)) return null;
  const rows: Metric[] = [];
  for (const r of raw) {
    if (r?.liquidityTokenMint !== mintOf[collateral] && r?.liquidityTokenMint !== USDC_MINT) continue;
    const parsed = metric.safeParse(r);
    if (!parsed.success) return null;
    rows.push(parsed.data);
  }
  const deposits = rows.filter(r => r.liquidityTokenMint === mintOf[collateral]);
  const loans = rows.filter(r => r.liquidityTokenMint === USDC_MINT);
  const all = [...deposits, ...loans];
  if (!loans.length || !deposits.length || all.length > 12 ||
      new Set(all.map(r => r.reserve)).size !== all.length) return null;
  return all;
}

export function reservePair(raw: unknown, collateral: Collateral) {
  const rows = candidates(raw, collateral);
  if (!rows || rows.length !== 2) return null;
  const [deposit, loan] = rows;
  const maxLtv = amount(deposit.maxLtv);
  const apy = amount(loan.borrowApy);
  if (!maxLtv || maxLtv >= 1 || apy === null || !Number.isFinite(apy * 100)) return null;
  return { collateral, reserve: deposit.reserve, debtReserve: loan.reserve,
    maxLtvPct: maxLtv * 100, borrowApyPct: apy * 100 };
}

const encoded = z.tuple([z.string().max(32768), z.literal("base64")]);
const reserveAccount = z.object({ owner: z.literal(PROTOCOL_PROGRAM_IDS.kamino.programId), data: encoded });

function stakeRate(raw: unknown) {
  const account = z.object({ owner: z.literal(PROTOCOL_PROGRAM_IDS.jito.programId), data: encoded }).safeParse(raw);
  if (!account.success) return null;
  try {
    const pool = StakePoolLayout.decode(Buffer.from(account.data.data[0], "base64"));
    if (pool.accountType !== 1 || pool.poolMint.toBase58() !== JITOSOL_MINT ||
        pool.tokenProgramId.toBase58() !== TOKEN_PROGRAM_ID || pool.totalLamports.isZero() ||
        pool.poolTokenSupply.isZero()) return null;
    return { solPerToken: new Decimal(pool.totalLamports.toString()).div(pool.poolTokenSupply.toString()).toFixed(9),
      epoch: pool.lastUpdateEpoch.toString() };
  } catch {
    // The optional stake account cannot invalidate two verified lending accounts.
    return null;
  }
}

const RPC_CHUNK_SIZE = 10;
const rpcShape = z.object({ result: z.object({
  context: z.object({ slot: z.number().int().positive() }),
  value: z.array(z.unknown()).max(RPC_CHUNK_SIZE),
}) });

function resolveAccounts(rows: Metric[], collateral: Collateral, result: z.infer<typeof rpcShape>["result"]) {
  const active: { row: Metric; state: Reserve }[] = [];
  for (const [i, row] of rows.entries()) {
    const account = reserveAccount.parse(result.value[i]);
    const state = Reserve.decode(Buffer.from(account.data[0], "base64"));
    if (state.lendingMarket !== market || state.liquidity.mintPubkey !== row.liquidityTokenMint) {
      throw new Error("Reserve identity mismatch");
    }
    const config = state.config;
    // Same open-term predicate as klend-sdk FloatRateReserveKind.
    if (config.status === 0 && config.debtTermSeconds.isZero() && config.debtMaturityTimestamp.isZero()) {
      active.push({ row, state });
    }
  }
  const pair = reservePair(active.map(r => r.row), collateral);
  if (!pair) throw new Error("No unique active float-rate pair");
  const config = active[0].state.config;
  const thresholdPct = config.liquidationThresholdPct;
  if (thresholdPct <= pair.maxLtvPct || thresholdPct > 100 ||
      Math.abs(config.loanToValuePct - pair.maxLtvPct) > 1e-6) throw new Error("Conflicting LTV");
  return { ...pair, rpc: { thresholdPct, slot: result.context.slot,
    stake: collateral === "jitoSOL" ? stakeRate(result.value[rows.length]) : null } };
}

async function thresholds(rows: Metric[], collateral: Collateral) {
  const accounts = rows.map(row => row.reserve);
  if (collateral === "jitoSOL") accounts.push(JITO_STAKE_POOL_ADDRESS);
  const endpoints = getPrimaryRpcCandidates()
    .filter(url => !isRpcBackedOff(url, "getMultipleAccounts"))
    .slice(0, 2);
  for (const endpoint of endpoints) {
    try {
      // Discard all earlier chunks on failover. Never mix reserves from different endpoints.
      const value: unknown[] = [];
      const slots: number[] = [];
      for (let i = 0; i < accounts.length; i += RPC_CHUNK_SIZE) {
        const chunk = accounts.slice(i, i + RPC_CHUNK_SIZE);
        const response = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getMultipleAccounts",
            params: [chunk, { encoding: "base64", commitment: "confirmed" }] }),
          redirect: "error", cache: "no-store", signal: AbortSignal.timeout(2800) });
        if (!response.ok) {
          recordRpcFailure(endpoint, "getMultipleAccounts", response.status, response.headers.get("retry-after"));
          throw new Error("Kamino RPC unavailable");
        }
        const { result } = rpcShape.parse(await response.json());
        if (result.value.length !== chunk.length) throw new Error("Incomplete Kamino RPC batch");
        value.push(...result.value);
        slots.push(result.context.slot);
      }
      return resolveAccounts(rows, collateral, { value, context: { slot: Math.min(...slots) } });
    } catch {
      // Try the next configured RPC. Never infer which candidate was missing.
    }
  }
  return null;
}

async function load(collateral: Collateral) {
  const res = await fetch("https://api.kamino.finance/kamino-market/" + market + "/reserves/metrics", {
    cache: "no-store", redirect: "error", signal: AbortSignal.timeout(3500),
  });
  if (!res.ok) throw new Error("Kamino unavailable");
  const rows = candidates(await res.json(), collateral);
  if (!rows) throw new Error("Invalid reserve directory");
  const observedAt = Date.now();
  const resolved = await thresholds(rows, collateral);
  if (resolved) return { ...resolved, observedAt };
  // Retain a single unverified metrics pair for diagnostics only. Never apply
  // its rate to a scenario or choose between multiple unverified reserves.
  const pair = reservePair(rows, collateral);
  if (!pair) throw new Error("No verified reserve pair");
  return { ...pair, observedAt, rpc: null };
}
export type KaminoReference = Awaited<ReturnType<typeof load>>;
const cache = new Map<Collateral, { at: number; expiresAt: number; value: Promise<KaminoReference> }>();
export function kaminoReference(collateral: Collateral) {
  const now = Date.now();
  const cached = cache.get(collateral);
  if (cached && now >= cached.at && now < cached.expiresAt) return cached.value;
  const value = load(collateral);
  const entry = { at: now, expiresAt: now + 60_000, value };
  cache.set(collateral, entry);
  void value.then(result => {
    // Negative-cache backoff (5s) starts when the failure completes, without altering observedAt.
    if (result.rpc === null) {
      entry.expiresAt = Date.now() + 5_000;
    } else {
      entry.expiresAt = Math.min(entry.at + 60_000, result.observedAt + 60_000);
    }
  }, () => {
    if (cache.get(collateral)?.value === value) cache.delete(collateral);
  });
  return value;
}
