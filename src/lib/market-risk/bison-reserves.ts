import { getAssociatedTokenAddressSync, unpackAccount, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";
import Decimal from "decimal.js";
import { z } from "zod";
import { getCoinGeckoApiConfig } from "../coingecko";
import { fetchWithCoinGeckoBudget } from "../coingecko-budget";
import { resolveSolanaRpcCandidates } from "../jupiter-simulate";
import { SOL_MINT, USDC_MINT } from "../solana-onchain";
import { BISON_SOL_USDC, fresh, MARKET } from "./policy";
import { activity } from "./trading-activity";

// Only this observed BisonFi market. The account layout is not a published
// interface. A changed layout or vault must invalidate the estimate.
const program = "BiSoNHVpsVZW2F7rx2eQ59yQwKxzU5NvBcmKshCSUypi";
const market = new PublicKey(BISON_SOL_USDC);
const mints = [new PublicKey(SOL_MINT), new PublicKey(USDC_MINT)];
const vaults = mints.map(mint => getAssociatedTokenAddressSync(mint, market, true));
const addresses = [market, ...vaults].map(key => key.toBase58());
const account = z.object({
  owner: z.string(), executable: z.literal(false), lamports: z.number().int().nonnegative(),
  data: z.tuple([z.string().max(3000), z.literal("base64")]),
});
const batch = z.object({
  context: z.object({ slot: z.number().int().positive() }),
  value: z.tuple([account, account, account]),
});
const price = z.object({ usd: z.number().finite().positive(), last_updated_at: z.number().int().positive() });
const prices = z.object({ [SOL_MINT]: price, [USDC_MINT]: price });
const USDC_MAX_AGE_MS = 900_000;

export function bisonInventory(result: unknown) {
  const data = batch.safeParse(result).data;
  if (!data || data.value[0].owner !== program) return null;
  const state = Buffer.from(data.value[0].data[0], "base64");
  if (state.length !== 2048) return null;
  // Validate the two canonical ATAs and both mint bindings at their observed
  // positions, plus the SPL owners, rather than summing all accounts by owner.
  const quantities: string[] = [];
  for (const [i, key] of vaults.entries()) {
    const vault = data.value[i + 1];
    const bytes = Buffer.from(vault.data[0], "base64");
    if (bytes.length !== 165 || bytes[108] !== 1 || vault.owner !== TOKEN_PROGRAM_ID.toBase58() ||
        !state.subarray(120 + 32 * i, 152 + 32 * i).equals(key.toBuffer()) ||
        !state.subarray(184 + 32 * i, 216 + 32 * i).equals(mints[i].toBuffer())) return null;
    const info = unpackAccount(key, { ...vault, data: bytes, owner: TOKEN_PROGRAM_ID });
    if (!info.isInitialized || info.isFrozen || info.isNative !== (i === 0) || !info.owner.equals(market) ||
        !info.mint.equals(mints[i]) || info.amount <= BigInt(0) || info.delegate || info.closeAuthority) return null;
    quantities.push(new Decimal(info.amount.toString()).div(i === 0 ? 1e9 : 1e6).toFixed());
  }
  return { slot: data.context.slot, sol: quantities[0], usdc: quantities[1] };
}

export function valueBisonInventory(inventory: NonNullable<ReturnType<typeof bisonInventory>>, raw: unknown, at: number, receivedAt = at) {
  const data = prices.safeParse(raw).data;
  if (!data) return null;
  const sol = data[SOL_MINT], usdc = data[USDC_MINT];
  const solAt = sol.last_updated_at * 1000, usdcAt = usdc.last_updated_at * 1000;
  if (!fresh(at, receivedAt, MARKET.maxAgeMs) || !fresh(solAt, receivedAt, MARKET.maxAgeMs) ||
      !fresh(usdcAt, receivedAt, USDC_MAX_AGE_MS)) return null;
  const reserve = new Decimal(inventory.sol).mul(sol.usd).add(new Decimal(inventory.usdc).mul(usdc.usd)).toNumber();
  if (!Number.isFinite(reserve) || reserve <= 0) return null;
  return {
    address: BISON_SOL_USDC, dex: "bisonfi", base: SOL_MINT, quote: USDC_MINT,
    source: "solana-rpc+coingecko" as const, observedAt: Math.min(solAt, at),
    reserve, activity: activity({}, at), liquidity: null, tape: null,
    estimate: {
      ...inventory,
      solUsd: sol.usd,
      usdcUsd: usdc.usd,
      solAt,
      usdcAt,
      rpcAt: at,
      validUntil: Math.min(at + MARKET.maxAgeMs, solAt + MARKET.maxAgeMs, usdcAt + USDC_MAX_AGE_MS),
    },
  };
}

async function snapshot() {
  for (const url of resolveSolanaRpcCandidates(process.env.SOLANA_RPC_URL).slice(0, 2)) {
    try {
      const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" },
        cache: "no-store", redirect: "error", signal: AbortSignal.timeout(2000),
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getMultipleAccounts",
          params: [addresses, { encoding: "base64", commitment: "confirmed" }] }),
      });
      if (!response.ok) continue;
      const body = await response.json();
      if (!body.error) return bisonInventory(body.result);
    } catch {
      // Only the existing provider list is eligible for a transport retry.
    }
  }
  return null;
}

async function load() {
  const cfg = getCoinGeckoApiConfig();
  if (cfg.tierMode !== "pro") return null;
  const balances = await snapshot();
  if (!balances) return null;
  const rpcAt = Date.now();
  const query = new URLSearchParams({ contract_addresses: [SOL_MINT, USDC_MINT].join(","),
    vs_currencies: "usd", include_last_updated_at: "true" });
  const response = await fetchWithCoinGeckoBudget(cfg.coinsBaseUrl + "/simple/token_price/solana?" + query, {
    headers: cfg.coinsHeaders, cache: "no-store", signal: AbortSignal.timeout(2500), redirect: "error",
  });
  if (!response.ok) return null;
  return valueBisonInventory(balances, await response.json(), rpcAt, Date.now());
}

export type BisonEstimate = NonNullable<ReturnType<typeof valueBisonInventory>>;
let pending: ReturnType<typeof load> | undefined;
let cache: { until: number; value: BisonEstimate | null } | undefined;

// A single fixed pair across all sizes, viewers and quote routes per process.
export async function bisonReserveEstimate() {
  const now = Date.now();
  if (cache && now < cache.until) return cache.value;
  if (!pending) {
    pending = load().catch(() => null).then(value => {
      const until = value ? Math.min(value.estimate.rpcAt + 30_000, value.observedAt + MARKET.maxAgeMs,
        value.estimate.usdcAt + USDC_MAX_AGE_MS) : Date.now() + 5_000;
      cache = { value, until };
      return value;
    }).finally(() => { pending = undefined; });
  }
  return pending;
}
