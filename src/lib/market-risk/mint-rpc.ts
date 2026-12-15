import { DEFAULT_SOLANA_RPC_FALLBACKS } from "../jupiter-simulate";
import { setBoundedMap } from "../rate-limit";
import { recordRpcFailure, rpcBackoffStatus } from "../rpc-backoff";
import { isValidSolanaPubkey } from "../solana-wallet-client";

export interface RawParsedExtension {
  extension?: string;
  state?: Record<string, unknown>;
}

interface RawParsedMintAccount {
  owner?: string;
  data?: {
    program?: string;
    parsed?: {
      type?: string;
      info?: {
        decimals?: number;
        supply?: string;
        isInitialized?: boolean;
        mintAuthority?: string | null;
        freezeAuthority?: string | null;
        extensions?: RawParsedExtension[];
      };
    };
  };
}

type Method = "getAccountInfo" | "getTokenLargestAccounts";
type Reading<T> = {
  ok: boolean; status: number; value: T | null; slot: number | null;
  errorCode: number | null; errorMessage: string | null;
};

const MAX_PENDING_MINT_SNAPSHOTS = 128;
type SettledSnapshot = { until: number; result: Reading<RawParsedMintAccount> };
type PendingSnapshot = { deadline: number; response: Promise<Reading<RawParsedMintAccount>> };
const runtime = globalThis as typeof globalThis & {
  __daNeonMintCompletedSnapshots?: Map<string, SettledSnapshot>;
  __daNeonMintPendingSnapshots?: Map<string, PendingSnapshot>;
};
const completedSnapshots = runtime.__daNeonMintCompletedSnapshots ??= new Map<string, SettledSnapshot>();
const pendingSnapshots = runtime.__daNeonMintPendingSnapshots ??= new Map<string, PendingSnapshot>();

// The cluster endpoint disables getTokenLargestAccounts. The shared secondary
// also refuses indexed reads. Use a configured provider for this method only.
export function supportsLargestAccounts(url: string) {
  const host = new URL(url).hostname.replace(/\.$/, "");
  return !DEFAULT_SOLANA_RPC_FALLBACKS.some(endpoint => new URL(endpoint).hostname === host);
}

function error(status: number, code = status): Reading<never> {
  return { ok: false, value: null, slot: null, status, errorCode: code, errorMessage: "Solana RPC unavailable (" + code + ")" };
}

async function read<T>(url: string, method: Method, mint: string, timeoutMs: number): Promise<Reading<T>> {
  const paused = rpcBackoffStatus(url, method);
  if (paused !== undefined) return error(paused);
  const params = method === "getAccountInfo"
    ? [mint, { encoding: "jsonParsed", commitment: "finalized" }] : [mint, { commitment: "finalized" }];
  try {
    const res = await fetch(url, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store", redirect: "error",
    });
    const body = await res.json().catch(() => null);
    const code = res.ok ? (Number.isInteger(body?.error?.code) ? body.error.code : null) : res.status;
    if (code !== null) recordRpcFailure(url, method, code, res.headers?.get("retry-after"));
    if (!res.ok || body?.error || !body?.result || !("value" in body.result)) {
      return error(res.status, code ?? -1);
    }
    const slot = body.result.context?.slot;
    return { ok: true, status: res.status, value: body.result.value, errorCode: null, errorMessage: null,
      slot: Number.isSafeInteger(slot) && slot > 0 ? slot : null };
  } catch {
    return error(0);
  }
}

// A tick and a risk check for the same pair often start a few hundred ms
// apart. Share only identical, finalized mint reads on the same provider.
function finalizedMint(url: string, mint: string, timeoutMs: number) {
  const key = url + "\n" + mint;
  const now = Date.now();
  // 1. Always reuse an active in-flight read BEFORE checking pending capacity.
  const active = pendingSnapshots.get(key);
  if (active) {
    if (active.deadline <= now + timeoutMs) return active.response;
    // A fast price tick joining a slower risk check keeps its own deadline.
    let timer: ReturnType<typeof setTimeout>;
    const timeout = new Promise<Reading<never>>(resolve => {
      timer = setTimeout(() => resolve(error(0)), timeoutMs);
    });
    return Promise.race([active.response, timeout]).finally(() => clearTimeout(timer));
  }
  // 2. Reuse a fresh settled snapshot from completedSnapshots.
  const settled = completedSnapshots.get(key);
  if (settled && settled.until > now) {
    return Promise.resolve(settled.result);
  }
  // 3. Reject new keys when pending map is at capacity; NEVER evict a running read.
  if (pendingSnapshots.size >= MAX_PENDING_MINT_SNAPSHOTS) {
    return Promise.resolve(error(503, 503));
  }
  const response = read<RawParsedMintAccount>(url, "getAccountInfo", mint, timeoutMs)
    .then(result => {
      if (result.ok && result.value) {
        setBoundedMap(completedSnapshots, key, { until: Date.now() + 2_000, result }, 128);
      }
      return result;
    })
    .finally(() => {
      if (pendingSnapshots.get(key)?.response === response) pendingSnapshots.delete(key);
    });
  pendingSnapshots.set(key, { deadline: now + timeoutMs, response });
  return response;
}

export async function mintAccount(urls: readonly string[], mint: string, timeoutMs = 6500) {
  let last: Reading<RawParsedMintAccount> = error(0);
  let endpoint = "";
  for (const url of urls) {
    endpoint = url;
    last = await finalizedMint(url, mint, timeoutMs);
    if (last.ok || last.errorCode === -32602) break;
  }
  return { accountRes: last, endpoint };
}

export async function indexedAccounts(urls: readonly string[], mint: string) {
  const provider = urls.find(supportsLargestAccounts);
  if (!provider) return null;
  return read<unknown>(provider, "getTokenLargestAccounts", mint, 2500);
}

const atoms = (s: unknown): s is string =>
  typeof s === "string" && /^\d{1,20}$/.test(s) && BigInt(s) <= BigInt("18446744073709551615");

// RPC reports token accounts, which may be vaults. Do not substitute wallets,
// rounded UI amounts or a partial list for a top-N share.
export function supplyShares(raw: unknown, supply: string | null, decimals: number | null) {
  if (!Array.isArray(raw) || !raw.length || raw.length > 20 || !atoms(supply) ||
      !BigInt(supply) || decimals === null || !Number.isInteger(decimals) || decimals < 0 || decimals > 18) return null;
  const seen = new Set<string>();
  const total = BigInt(supply);
  const pct = (amount: bigint) => Number(amount) / Number(total) * 100;
  let sum = BigInt(0), previous = total;
  let top5: number | null = null, top10: number | null = null;
  const accounts = [];
  for (const row of raw) {
    if (typeof row?.address !== "string" || row.address !== row.address.trim() ||
        !isValidSolanaPubkey(row.address) || seen.has(row.address) ||
        row.decimals !== decimals || !atoms(row.amount)) return null;
    const units = BigInt(row.amount);
    sum += units;
    if (units > previous || sum > total) return null;
    previous = units;
    seen.add(row.address);
    accounts.push({ address: row.address, uiAmount: Number(units) / 10 ** decimals, sharePct: pct(units) });
    if (seen.size === 5) top5 = pct(sum);
    if (seen.size === 10) top10 = pct(sum);
  }
  // Fewer than N accounts can establish concentration only if they exhaust supply.
  if (sum === total) { top5 ??= 100; top10 ??= 100; }
  return { accounts, top5, top10 };
}
