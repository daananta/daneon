import { resolveSolanaRpcCandidates } from "@/lib/jupiter-simulate";
import { setBoundedMap } from "@/lib/rate-limit";
import type { TokenSafetyIntel } from "./types";

export const TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM_ID = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const SOL_MINT = "So11111111111111111111111111111111111111112";

const JUPITER_QUOTE_BASE_URL = "https://lite-api.jup.ag/swap/v1/quote";

const ONCHAIN_CACHE_TTL_MS = 90_000;
const ONCHAIN_RPC_TIMEOUT_MS = 6_500;
const JUPITER_CACHE_TTL_MS = 60_000;
const JUPITER_TIMEOUT_MS = 6_500;

export type SolanaTokenProgramKind = "spl-token" | "token-2022" | "unknown";

export interface Token2022TransferFeeConfig {
  transferFeeBasisPoints: number;
  maximumFee: number;
  epoch: number | null;
  configAuthority: string | null;
  withdrawWithheldAuthority: string | null;
}

export interface Token2022TransferHook {
  programId: string | null;
  authority: string | null;
}

export interface Token2022ConfidentialTransferMint {
  authority: string | null;
  autoApproveNewAccounts: boolean;
}

export interface Token2022PausableConfig {
  authority: string | null;
  paused: boolean;
}

export interface Token2022ExtensionsIntel {
  permanentDelegate: string | null;
  transferFeeConfig: Token2022TransferFeeConfig | null;
  transferHook: Token2022TransferHook | null;
  mintCloseAuthority: string | null;
  confidentialTransferMint: Token2022ConfidentialTransferMint | null;
  defaultAccountState: string | null;
  pausableConfig: Token2022PausableConfig | null;
  scaledUiAmountMultiplier: number | null;
  extensionNames: string[];
}

export interface LargestTokenAccount {
  address: string;
  uiAmount: number;
  sharePct: number;
}

export interface SolanaMintOnChainIntel {
  mint: string;
  ok: boolean;
  rpcStatus: "ok" | "error";
  tokenProgram: SolanaTokenProgramKind;
  programOwner: string | null;
  decimals: number | null;
  rawSupply: string | null;
  supplyUi: number | null;
  isInitialized: boolean;
  mintAuthority: string | null;
  freezeAuthority: string | null;
  extensions: Token2022ExtensionsIntel;
  permanentDelegate: string | null;
  transferFeeBasisPoints: number | null;
  transferFeeBps: number | null;
  maximumFee: number | null;
  transferHook: string | null;
  mintCloseAuthority: string | null;
  top5SupplyPct: number | null;
  top10SupplyPct: number | null;
  largestAccounts: LargestTokenAccount[];
  largestAccountsStatus: "ok" | "rate-limited" | "unavailable";
  slot: number | null;
  rpcHost: string;
  error: string | null;
  fetchedAt: string;
}

export interface JupiterRouteHop {
  dexLabel: string;
  ammKey: string;
  percent: number;
  inputMint: string;
  outputMint: string;
}

export interface JupiterComparisonPoint {
  orderSizeUsd: number;
  sizeUsd: number;
  jupiterPriceImpactPct: number;
  jupiterImpactPct: number;
  singlePoolImpactPct: number;
  savingsPct: number;
  savingsUsd: number;
  jupiterHopCount: number;
  isSelectedSize: boolean;
}

export interface JupiterLiveQuote {
  inputMint: string;
  outputMint: string;
  inAmount: string;
  outAmount: string;
  otherAmountThreshold?: string | null;
  inAmountUi: number;
  outAmountUi: number | null;
  minOutAmountUi?: number | null;
  outputDecimals: number | null;
  amountUsd: number;
  swapUsdValue: number | null;
  effectivePriceUsd: number | null;
  priceImpactPct: number;
  jupiterPriceImpactPct: number;
  singlePoolImpactPct: number;
  slippageSavingsPct: number;
  slippageSavingsUsd: number;
  slippageBps: number;
  routePlan: JupiterRouteHop[];
  dexLabels: string[];
  verdict:
    | "Direct Identity"
    | "Aggregator Advantage"
    | "Clean Direct Fill"
    | "Thin Global Liquidity";
  verdictDetail: string;
  source: "jupiter-live" | "identity" | "amm-fallback";
  contextSlot: number | null;
  timeTakenMs: number | null;
}

export interface JupiterLiveQuoteBundle {
  quote: JupiterLiveQuote;
  comparisonCurve: JupiterComparisonPoint[];
  fetchedAt: string;
}

interface CacheEntry<T> {
  data: T;
  expiresAt: number;
}

const onChainCache = new Map<string, CacheEntry<SolanaMintOnChainIntel>>();
const jupiterRawQuoteCache = new Map<string, CacheEntry<RawJupiterQuoteResponse>>();
const jupiterBundleCache = new Map<string, CacheEntry<JupiterLiveQuoteBundle>>();

export const KNOWN_MINT_DECIMALS: Readonly<Record<string, number>> = {
  [USDC_MINT]: 6,
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: 6, // USDT
  USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA: 6, // USDS
  "2u1tszSeqZ3qBWF3uNGPFc8TzMk2tdiwknnRMWGWjGWH": 6, // USDG
  HzwqbKZw8HxMN6bF2yFZNrht3c2iXXzpKcFu7uBEDKtr: 6, // EURC
  "9zNQRsGLjNKwCUU5Gq5LR8beUCPzQMVMqKAi3SSZh54u": 6, // FDUSD
  A1KLoBrKBde8Ty9qtNQUtq3C2ortoC3u7twggz7sEto6: 6, // USDY (Ondo)
  [SOL_MINT]: 9,
  J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn: 9, // JitoSOL
  mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So: 9, // mSOL
  bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1: 9, // bSOL
  "5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm": 9, // INF (Sanctum Infinity)
  jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v: 9, // jupSOL (Jupiter Staked SOL)
  Dso1bDeDjCQxTrWHqUUi63oBvV7Mdm6WaobLbQ7gnPQ: 9, // dSOL (Drift Staked SOL)
  cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij: 8, // cbBTC
  "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh": 8, // WBTC (Wormhole)
  "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs": 8, // WETH
  JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN: 6, // JUP
  "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R": 6, // RAY
  orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE: 6, // ORCA
  jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL: 9, // JTO
  HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3: 6, // PYTH
  KMNo3nJsBXfcpJTVhZcXLW7RmTwTt4GVFE7suUBo9sS: 6, // KMNO
  DriFtupJYLTosbwoN8koMbEYSx54aFAVLddWsbksjwg7: 6, // DRIFT
  rndrizKT3MK1iimdxRdWabcF7Zg7AR5T4nud4EkHBof: 8, // RENDER
  "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo": 6, // PYUSD
  EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm: 6, // WIF
  DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263: 5, // BONK
  "7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr": 9, // POPCAT
  MEW1gQWJ3nEXg2qgERiKu7FAFj79PHvQVREQUzScPP5: 5, // MEW
  Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh: 8, // NVDAx
  XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB: 8, // TSLAx
  XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp: 8, // AAPLx
  XspzcW1PRtgf6Wj92HCiZdjzKCyFekVD8P5Ueh3dRMX: 8, // MSFTx
  XsCPL9dNWBMvFtTmwcCA5v3xWPSMEBCszbQdiLLq6aN: 8, // GOOGLx
  XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W: 8, // SPYx
  Xs8S1uUs1zvS2p7iwtsG3b6fkhpvmwz4GYU3gWAmWHZ: 8, // QQQx
  XsP7xzNPvEHS1m6qfanPUGjNmdnmsLKEoNAnHjdxxyZ: 8, // MSTRx
  "5GgRAEmv8ZxF2PR5hY72Qs5x1bnQ6UK2RbTPoqJ3wSwW": 6, // PAXG (Token-2022, 6 decimals on-chain)
  C6oFsE8nXRDThzrMEQ5SxaNFGKoyyfWDDVPw37JKvPTe: 8, // PAXG Wormhole
  "27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4": 6, // JLP
  A7bdiYdS5GjqGFtxf17ppRHtDKPkkRqbKtR27dxvQXaS: 8, // ZEC (OmniBridge wrapped Zcash)
};

function getSanitizedHost(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return "solana-mainnet-rpc";
  }
}

function emptyExtensions(): Token2022ExtensionsIntel {
  return {
    permanentDelegate: null,
    transferFeeConfig: null,
    transferHook: null,
    mintCloseAuthority: null,
    confidentialTransferMint: null,
    defaultAccountState: null,
    pausableConfig: null,
    scaledUiAmountMultiplier: null,
    extensionNames: [],
  };
}

function toFiniteNumber(val: unknown): number | null {
  if (val === null || val === undefined || val === "") return null;
  const num = Number(val);
  return Number.isFinite(num) ? num : null;
}

function toNonEmptyString(val: unknown): string | null {
  if (typeof val !== "string") return null;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function rawAmountToUi(rawAmount: string, decimals: number): number | null {
  if (!/^\d+$/.test(rawAmount) || decimals < 0 || decimals > 18) {
    const fallback = Number(rawAmount) / 10 ** Math.max(0, decimals);
    return Number.isFinite(fallback) ? fallback : null;
  }
  if (decimals === 0) {
    const n = Number(rawAmount);
    return Number.isFinite(n) ? n : null;
  }
  const padded = rawAmount.padStart(decimals + 1, "0");
  const intPart = padded.slice(0, padded.length - decimals);
  const fracPart = padded.slice(padded.length - decimals);
  const parsed = Number(`${intPart}.${fracPart}`);
  return Number.isFinite(parsed) ? parsed : null;
}

interface JsonRpcResponse<T> {
  jsonrpc?: string;
  id?: number;
  result?: {
    context?: { slot?: number };
    value?: T;
  };
  error?: {
    code?: number;
    message?: string;
  };
}

async function solanaRpcCall<T>(
  rpcUrl: string,
  method: string,
  params: unknown[],
  timeoutMs = ONCHAIN_RPC_TIMEOUT_MS
): Promise<{
  ok: boolean;
  status: number;
  value: T | null;
  slot: number | null;
  errorCode: number | null;
  errorMessage: string | null;
}> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(rpcUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method,
        params,
      }),
      signal: controller.signal,
      cache: "no-store",
    });

    const text = await res.text();
    let json: JsonRpcResponse<T> | null = null;
    try {
      json = JSON.parse(text) as JsonRpcResponse<T>;
    } catch {
      return {
        ok: false,
        status: res.status,
        value: null,
        slot: null,
        errorCode: res.status,
        errorMessage: `Non-JSON RPC response (HTTP ${res.status})`,
      };
    }

    if (json?.error) {
      return {
        ok: false,
        status: res.status,
        value: null,
        slot: null,
        errorCode: json.error.code ?? res.status,
        errorMessage: json.error.message || `RPC error ${json.error.code ?? res.status}`,
      };
    }

    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        value: null,
        slot: null,
        errorCode: res.status,
        errorMessage: `HTTP ${res.status}`,
      };
    }

    return {
      ok: true,
      status: res.status,
      value: (json?.result?.value ?? null) as T | null,
      slot: toFiniteNumber(json?.result?.context?.slot),
      errorCode: null,
      errorMessage: null,
    };
  } catch (err) {
    const isAbort = err instanceof Error && err.name === "AbortError";
    return {
      ok: false,
      status: 0,
      value: null,
      slot: null,
      errorCode: isAbort ? 408 : null,
      errorMessage: isAbort
        ? `Solana RPC timeout after ${timeoutMs}ms`
        : err instanceof Error
          ? err.message
          : "Solana RPC request failed",
    };
  } finally {
    clearTimeout(timer);
  }
}

interface RawParsedExtension {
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

interface RawLargestAccountEntry {
  address?: string;
  amount?: string;
  decimals?: number;
  uiAmount?: number | null;
  uiAmountString?: string;
}

export function parseToken2022Extensions(
  rawExtensions: RawParsedExtension[] | undefined | null
): Token2022ExtensionsIntel {
  const result = emptyExtensions();
  if (!Array.isArray(rawExtensions)) return result;

  for (const ext of rawExtensions) {
    const name = toNonEmptyString(ext?.extension);
    if (!name) continue;
    result.extensionNames.push(name);
    const state = (ext?.state && typeof ext.state === "object"
      ? ext.state
      : {}) as Record<string, unknown>;

    switch (name) {
      case "permanentDelegate": {
        result.permanentDelegate = toNonEmptyString(state.delegate);
        break;
      }
      case "transferFeeConfig": {
        const newer =
          state.newerTransferFee && typeof state.newerTransferFee === "object"
            ? (state.newerTransferFee as Record<string, unknown>)
            : null;
        const older =
          state.olderTransferFee && typeof state.olderTransferFee === "object"
            ? (state.olderTransferFee as Record<string, unknown>)
            : null;

        const newerBps = toFiniteNumber(newer?.transferFeeBasisPoints);
        const olderBps = toFiniteNumber(older?.transferFeeBasisPoints);
        const directBps = toFiniteNumber(state.transferFeeBasisPoints);
        const bps = newerBps ?? olderBps ?? directBps ?? 0;

        const newerMax = toFiniteNumber(newer?.maximumFee);
        const olderMax = toFiniteNumber(older?.maximumFee);
        const directMax = toFiniteNumber(state.maximumFee);
        const maxFee = newerMax ?? olderMax ?? directMax ?? 0;

        result.transferFeeConfig = {
          transferFeeBasisPoints: Math.max(0, Math.round(bps)),
          maximumFee: Math.max(0, maxFee),
          epoch: toFiniteNumber(newer?.epoch ?? older?.epoch),
          configAuthority: toNonEmptyString(state.transferFeeConfigAuthority),
          withdrawWithheldAuthority: toNonEmptyString(state.withdrawWithheldAuthority),
        };
        break;
      }
      case "transferHook": {
        result.transferHook = {
          programId: toNonEmptyString(state.programId),
          authority: toNonEmptyString(state.authority),
        };
        break;
      }
      case "mintCloseAuthority": {
        result.mintCloseAuthority = toNonEmptyString(state.closeAuthority);
        break;
      }
      case "confidentialTransferMint": {
        result.confidentialTransferMint = {
          authority: toNonEmptyString(state.authority),
          autoApproveNewAccounts: Boolean(state.autoApproveNewAccounts),
        };
        break;
      }
      case "defaultAccountState": {
        result.defaultAccountState = toNonEmptyString(
          state.accountState ?? state.state
        );
        break;
      }
      case "pausableConfig": {
        result.pausableConfig = {
          authority: toNonEmptyString(state.authority),
          paused: Boolean(state.paused),
        };
        break;
      }
      case "scaledUiAmountConfig": {
        result.scaledUiAmountMultiplier = toFiniteNumber(state.multiplier);
        break;
      }
      default:
        break;
    }
  }

  return result;
}

export function identifyTokenProgram(
  owner: string | null | undefined,
  programLabel?: string | null
): SolanaTokenProgramKind {
  if (owner === TOKEN_PROGRAM_ID) return "spl-token";
  if (owner === TOKEN_2022_PROGRAM_ID) return "token-2022";
  const label = (programLabel || "").toLowerCase();
  if (label === "spl-token-2022") return "token-2022";
  if (label === "spl-token") return "spl-token";
  return "unknown";
}

function isRetryableRpcFailure(res: {
  ok: boolean;
  status: number;
  errorCode: number | null;
  errorMessage: string | null;
}): boolean {
  if (res.ok) return false;
  if (
    res.status === 0 ||
    res.status === 429 ||
    res.status >= 500 ||
    res.errorCode === 429 ||
    res.errorCode === 408
  ) {
    return true;
  }
  const msg = (res.errorMessage || "").toLowerCase();
  return (
    msg.includes("too many requests") ||
    msg.includes("rate limit") ||
    msg.includes("timeout") ||
    msg.includes("fetch failed") ||
    msg.includes("network")
  );
}

export async function fetchSolanaMintOnChainIntel(
  mint: string
): Promise<SolanaMintOnChainIntel> {
  const cleanMint = mint.trim();
  const cached = onChainCache.get(cleanMint);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.data;
  }

  const rpcCandidates = resolveSolanaRpcCandidates(process.env.SOLANA_RPC_URL);
  let rpcHost =
    rpcCandidates.length > 0
      ? getSanitizedHost(rpcCandidates[0])
      : "solana-mainnet-rpc";
  const fetchedAt = new Date().toISOString();

  if (!cleanMint || cleanMint.length < 32 || cleanMint.length > 48) {
    return {
      mint: cleanMint,
      ok: false,
      rpcStatus: "error",
      tokenProgram: "unknown",
      programOwner: null,
      decimals: null,
      rawSupply: null,
      supplyUi: null,
      isInitialized: false,
      mintAuthority: null,
      freezeAuthority: null,
      extensions: emptyExtensions(),
      permanentDelegate: null,
      transferFeeBasisPoints: null,
      transferFeeBps: null,
      maximumFee: null,
      transferHook: null,
      mintCloseAuthority: null,
      top5SupplyPct: null,
      top10SupplyPct: null,
      largestAccounts: [],
      largestAccountsStatus: "unavailable",
      slot: null,
      rpcHost,
      error: "Invalid Solana mint address",
      fetchedAt,
    };
  }

  let accountRes: Awaited<ReturnType<typeof solanaRpcCall<RawParsedMintAccount>>> = {
    ok: false,
    status: 0,
    value: null,
    slot: null,
    errorCode: null,
    errorMessage: "No Solana RPC endpoints available",
  };
  let largestRes: Awaited<ReturnType<typeof solanaRpcCall<RawLargestAccountEntry[]>>> = {
    ok: false,
    status: 0,
    value: null,
    slot: null,
    errorCode: null,
    errorMessage: "No Solana RPC endpoints available",
  };
  let accountResolved = false;
  let largestResolved = false;

  for (const rpcUrl of rpcCandidates) {
    const needAccount = !accountResolved;
    const needLargest = !largestResolved;
    if (!needAccount && !needLargest) break;

    const [nextAccountRes, nextLargestRes] = await Promise.all([
      needAccount
        ? solanaRpcCall<RawParsedMintAccount>(rpcUrl, "getAccountInfo", [
            cleanMint,
            { encoding: "jsonParsed" },
          ])
        : Promise.resolve(null),
      needLargest
        ? solanaRpcCall<RawLargestAccountEntry[]>(rpcUrl, "getTokenLargestAccounts", [
            cleanMint,
          ])
        : Promise.resolve(null),
    ]);

    if (nextAccountRes) {
      accountRes = nextAccountRes;
      if (nextAccountRes.ok || !isRetryableRpcFailure(nextAccountRes)) {
        accountResolved = true;
        rpcHost = getSanitizedHost(rpcUrl);
      }
    }

    if (nextLargestRes) {
      if (nextLargestRes.ok && Array.isArray(nextLargestRes.value)) {
        largestRes = nextLargestRes;
        largestResolved = true;
      } else {
        largestRes = nextLargestRes;
        if (!isRetryableRpcFailure(nextLargestRes)) {
          largestResolved = true;
        }
      }
    }

    if (accountResolved && largestResolved) break;
  }

  const acc = accountRes.value;
  const parsedInfo = acc?.data?.parsed?.info;
  const owner = toNonEmptyString(acc?.owner);
  const tokenProgram = identifyTokenProgram(owner, acc?.data?.program);

  const decimals = toFiniteNumber(parsedInfo?.decimals);
  const rawSupply = toNonEmptyString(parsedInfo?.supply);
  const supplyUi =
    rawSupply !== null && decimals !== null
      ? rawAmountToUi(rawSupply, decimals)
      : null;

  const extensions = parseToken2022Extensions(parsedInfo?.extensions);

  let largestAccountsStatus: SolanaMintOnChainIntel["largestAccountsStatus"] =
    "unavailable";
  let largestAccounts: LargestTokenAccount[] = [];
  let top5SupplyPct: number | null = null;
  let top10SupplyPct: number | null = null;

  if (largestRes.ok && Array.isArray(largestRes.value)) {
    largestAccountsStatus = "ok";
    const normalizedAccounts = largestRes.value
      .map((entry) => {
        const address = toNonEmptyString(entry.address);
        if (!address) return null;
        const entryDecimals = toFiniteNumber(entry.decimals) ?? decimals ?? 0;
        const uiAmount =
          toFiniteNumber(entry.uiAmount) ??
          toFiniteNumber(entry.uiAmountString) ??
          (entry.amount ? rawAmountToUi(entry.amount, entryDecimals) : null) ??
          0;
        const sharePct =
          supplyUi && supplyUi > 0
            ? Number(Math.min(100, (uiAmount / supplyUi) * 100).toFixed(2))
            : 0;
        return {
          address,
          uiAmount: Number(uiAmount.toFixed(Math.min(entryDecimals, 6))),
          sharePct,
        };
      })
      .filter((x): x is LargestTokenAccount => x !== null);

    if (supplyUi && supplyUi > 0 && normalizedAccounts.length > 0) {
      const top5Sum = normalizedAccounts
        .slice(0, 5)
        .reduce((accSum, item) => accSum + item.uiAmount, 0);
      const top10Sum = normalizedAccounts
        .slice(0, 10)
        .reduce((accSum, item) => accSum + item.uiAmount, 0);

      top5SupplyPct = Number(Math.min(100, (top5Sum / supplyUi) * 100).toFixed(2));
      top10SupplyPct = Number(Math.min(100, (top10Sum / supplyUi) * 100).toFixed(2));
    }

    largestAccounts = normalizedAccounts.slice(0, 6);
  } else if (
    largestRes.errorCode === 429 ||
    largestRes.status === 429 ||
    (largestRes.errorMessage || "").toLowerCase().includes("too many requests")
  ) {
    largestAccountsStatus = "rate-limited";
  }

  const ok = Boolean(accountRes.ok && acc && parsedInfo);
  const transferFeeBps = extensions.transferFeeConfig?.transferFeeBasisPoints ?? null;
  const intel: SolanaMintOnChainIntel = {
    mint: cleanMint,
    ok,
    rpcStatus: ok ? "ok" : "error",
    tokenProgram,
    programOwner: owner,
    decimals,
    rawSupply,
    supplyUi,
    isInitialized: Boolean(parsedInfo?.isInitialized),
    mintAuthority: toNonEmptyString(parsedInfo?.mintAuthority),
    freezeAuthority: toNonEmptyString(parsedInfo?.freezeAuthority),
    extensions,
    permanentDelegate: extensions.permanentDelegate,
    transferFeeBasisPoints: transferFeeBps,
    transferFeeBps,
    maximumFee: extensions.transferFeeConfig?.maximumFee ?? null,
    transferHook: extensions.transferHook?.programId ?? null,
    mintCloseAuthority: extensions.mintCloseAuthority,
    top5SupplyPct,
    top10SupplyPct,
    largestAccounts,
    largestAccountsStatus,
    slot: accountRes.slot ?? largestRes.slot,
    rpcHost,
    error: ok
      ? null
      : accountRes.errorMessage ||
        (acc ? "Account is not a parsed SPL/Token-2022 mint" : "Mint account not found on Solana mainnet"),
    fetchedAt,
  };

  if (ok) {
    setBoundedMap(onChainCache, cleanMint, {
      data: intel,
      expiresAt: Date.now() + ONCHAIN_CACHE_TTL_MS,
    });
  }

  return intel;
}

interface RawJupiterRoutePlanItem {
  swapInfo?: {
    ammKey?: string;
    label?: string;
    inputMint?: string;
    outputMint?: string;
    inAmount?: string;
    outAmount?: string;
  };
  percent?: number;
  bps?: number | null;
}

interface RawJupiterQuoteResponse {
  inputMint?: string;
  inAmount?: string;
  outputMint?: string;
  outAmount?: string;
  otherAmountThreshold?: string;
  slippageBps?: number;
  priceImpactPct?: string | number;
  swapUsdValue?: string | number;
  contextSlot?: number;
  timeTaken?: number;
  routePlan?: RawJupiterRoutePlanItem[];
}

/**
 * Single-pool constant-product AMM slippage estimate:
 * size / (0.42 * poolReserveUsd + size) * 100 + feeBps / 100
 */
export function computeSinglePoolImpactPct(
  orderSizeUsd: number,
  poolReserveUsd: number,
  feeBps: number
): number {
  const safeSize = Math.max(0, orderSizeUsd);
  if (safeSize <= 0) return 0;
  // Dead / zero-liquidity pool has no executable depth -> extreme impact
  if (!Number.isFinite(poolReserveUsd) || poolReserveUsd <= 0) {
    return 99.99;
  }
  const effectiveDepth = poolReserveUsd * 0.42;
  const feePct = Math.max(0, feeBps) / 100;
  const priceImpactPct = (safeSize / (effectiveDepth + safeSize)) * 100;
  return Number(Math.min(99.99, priceImpactPct + feePct).toFixed(4));
}

/**
 * Normalizes Jupiter's priceImpactPct (returned as a decimal fraction string,
 * e.g. "0.00143" -> 0.143%) into clean percentage points.
 */
export function normalizeJupiterPriceImpactPct(raw: string | number | undefined): number {
  const parsed = toFiniteNumber(raw);
  if (parsed === null) return 0;
  // Jupiter swap/v1/quote returns fractional ratio (e.g. 0.0014 = 0.14%).
  const pct = Math.max(0, parsed * 100);
  return Number(Math.min(99.99, pct).toFixed(4));
}

function parseJupiterRoutePlan(raw: RawJupiterRoutePlanItem[] | undefined): JupiterRouteHop[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => {
      const info = item?.swapInfo;
      if (!info) return null;
      const percent =
        toFiniteNumber(item.percent) ??
        (toFiniteNumber(item.bps) !== null ? Number(item.bps) / 100 : 100);
      return {
        dexLabel: toNonEmptyString(info.label) || "Solana AMM",
        ammKey: toNonEmptyString(info.ammKey) || "",
        percent: Number(Math.max(0, Math.min(100, percent)).toFixed(1)),
        inputMint: toNonEmptyString(info.inputMint) || "",
        outputMint: toNonEmptyString(info.outputMint) || "",
      };
    })
    .filter((hop): hop is JupiterRouteHop => hop !== null);
}

async function fetchRawJupiterDirectQuote(
  inputMint: string,
  outputMint: string,
  amountRaw: string,
  slippageBps = 50
): Promise<RawJupiterQuoteResponse | null> {
  const safeSlip = Math.min(5000, Math.max(1, Math.round(slippageBps)));
  const cacheKey = `${inputMint}::${outputMint}::${amountRaw}::${safeSlip}`;
  const cached = jupiterRawQuoteCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.data;
  }

  const url = `${JUPITER_QUOTE_BASE_URL}?inputMint=${encodeURIComponent(
    inputMint
  )}&outputMint=${encodeURIComponent(outputMint)}&amount=${encodeURIComponent(
    amountRaw
  )}&slippageBps=${safeSlip}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), JUPITER_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      headers: { Accept: "application/json" },
      signal: controller.signal,
      cache: "no-store",
    });
    if (!res.ok) return null;
    const json = (await res.json()) as RawJupiterQuoteResponse;
    if (!json || !json.outAmount) return null;
    setBoundedMap(jupiterRawQuoteCache, cacheKey, {
      data: json,
      expiresAt: Date.now() + JUPITER_CACHE_TTL_MS,
    });
    return json;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchRawJupiterQuote(
  outputMint: string,
  amountUsd: number,
  slippageBps = 50
): Promise<RawJupiterQuoteResponse | null> {
  const amountAtoms = String(Math.max(1_000, Math.round(amountUsd * 1_000_000)));
  return fetchRawJupiterDirectQuote(USDC_MINT, outputMint, amountAtoms, slippageBps);
}

/**
 * Fast 1-shot Jupiter v1 quote supporting BOTH directions (USDC -> Token AND Token -> USDC)
 * with exact fractional raw amount and user-configured slippageBps.
 */
export async function fetchJupiterDirectSwapQuote(params: {
  inputMint: string;
  outputMint: string;
  amountRaw: string;
  inputDecimals?: number;
  outputDecimals?: number;
  slippageBps?: number;
  poolReserveUsd?: number;
  feeBps?: number;
}): Promise<JupiterLiveQuoteBundle> {
  const inputMint = params.inputMint.trim();
  const outputMint = params.outputMint.trim();
  const amountRaw = params.amountRaw.trim();
  const safeSlippageBps = Math.min(
    5000,
    Math.max(
      1,
      Number.isFinite(params.slippageBps ?? NaN)
        ? Math.round(Number(params.slippageBps))
        : 50
    )
  );
  const poolReserveUsd = Math.max(
    0,
    Number.isFinite(params.poolReserveUsd ?? NaN)
      ? Number(params.poolReserveUsd)
      : 500_000
  );
  const feeBps = Math.max(
    0,
    Number.isFinite(params.feeBps ?? NaN) ? Number(params.feeBps) : 25
  );
  let resolvedInDec = resolveKnownDecimals(inputMint, params.inputDecimals);
  let resolvedOutDec = resolveKnownDecimals(outputMint, params.outputDecimals);
  if (resolvedInDec === null && inputMint.length >= 32) {
    const intel = await fetchSolanaMintOnChainIntel(inputMint).catch(() => null);
    if (intel?.decimals !== null && intel?.decimals !== undefined) {
      resolvedInDec = intel.decimals;
    }
  }
  if (resolvedOutDec === null && outputMint.length >= 32) {
    const intel = await fetchSolanaMintOnChainIntel(outputMint).catch(() => null);
    if (intel?.decimals !== null && intel?.decimals !== undefined) {
      resolvedOutDec = intel.decimals;
    }
  }
  const inputDecimals = resolvedInDec ?? 6;
  const outputDecimals = resolvedOutDec ?? 6;
  const fetchedAt = new Date().toISOString();

  const inAmountUiFallback = rawAmountToUi(amountRaw, inputDecimals) ?? 0;

  if (inputMint === outputMint) {
    const outUi = Number(inAmountUiFallback.toPrecision(8));
    return {
      quote: {
        inputMint,
        outputMint,
        inAmount: amountRaw,
        outAmount: amountRaw,
        otherAmountThreshold: amountRaw,
        inAmountUi: outUi,
        outAmountUi: outUi,
        minOutAmountUi: outUi,
        outputDecimals,
        amountUsd: inputMint === USDC_MINT ? outUi : 0,
        swapUsdValue: inputMint === USDC_MINT ? outUi : null,
        effectivePriceUsd: 1,
        priceImpactPct: 0,
        jupiterPriceImpactPct: 0,
        singlePoolImpactPct: 0,
        slippageSavingsPct: 0,
        slippageSavingsUsd: 0,
        slippageBps: 0,
        routePlan: [
          {
            dexLabel: "Direct Identity",
            ammKey: inputMint,
            percent: 100,
            inputMint,
            outputMint,
          },
        ],
        dexLabels: ["Direct Identity"],
        verdict: "Direct Identity",
        verdictDetail: "Input and output mint are identical.",
        source: "identity",
        contextSlot: null,
        timeTakenMs: 0,
      },
      comparisonCurve: [],
      fetchedAt,
    };
  }

  const raw = await fetchRawJupiterDirectQuote(
    inputMint,
    outputMint,
    amountRaw,
    safeSlippageBps
  );

  if (raw) {
    const inAmount = String(raw.inAmount ?? amountRaw);
    const outAmount = String(raw.outAmount ?? "0");
    const otherAmountThreshold =
      typeof raw.otherAmountThreshold === "string" && /^\d+$/.test(raw.otherAmountThreshold)
        ? raw.otherAmountThreshold
        : null;
    const inAmountUi = rawAmountToUi(inAmount, inputDecimals) ?? inAmountUiFallback;
    const outAmountUi = rawAmountToUi(outAmount, outputDecimals);
    const thresholdUi = otherAmountThreshold
      ? rawAmountToUi(otherAmountThreshold, outputDecimals)
      : null;
    const appliedSlippageBps =
      toFiniteNumber(raw.slippageBps) !== null
        ? Math.round(Number(raw.slippageBps))
        : safeSlippageBps;
    const minOutAmountUi =
      thresholdUi !== null
        ? Number(thresholdUi.toPrecision(8))
        : outAmountUi !== null
          ? Number((outAmountUi * (1 - appliedSlippageBps / 10_000)).toPrecision(8))
          : null;

    const swapUsdValue = toFiniteNumber(raw.swapUsdValue);
    const isBuyFromUsdc = inputMint === USDC_MINT;
    const isSellToUsdc = outputMint === USDC_MINT;
    const effectivePriceUsd =
      isBuyFromUsdc && outAmountUi && outAmountUi > 0
        ? Number((inAmountUi / outAmountUi).toPrecision(6))
        : isSellToUsdc && inAmountUi > 0 && outAmountUi !== null && outAmountUi > 0
          ? Number((outAmountUi / inAmountUi).toPrecision(6))
          : null;
    const notionalUsd =
      isBuyFromUsdc
        ? inAmountUi
        : isSellToUsdc && outAmountUi !== null
          ? outAmountUi
          : (swapUsdValue ?? 0);

    const jupiterImpact = normalizeJupiterPriceImpactPct(raw.priceImpactPct);
    const singlePoolImpact = computeSinglePoolImpactPct(
      Math.max(1, notionalUsd),
      poolReserveUsd,
      feeBps
    );
    const routePlan = parseJupiterRoutePlan(raw.routePlan);
    const dexLabels = Array.from(new Set(routePlan.map((h) => h.dexLabel)));
    const slippageSavingsPct = Number(
      (singlePoolImpact - jupiterImpact).toFixed(4)
    );
    const slippageSavingsUsd = Number(
      ((notionalUsd * slippageSavingsPct) / 100).toFixed(2)
    );

    const verdict: JupiterLiveQuote["verdict"] =
      jupiterImpact >= 1.5
        ? "Thin Global Liquidity"
        : slippageSavingsPct >= 0.15
          ? "Aggregator Advantage"
          : "Clean Direct Fill";

    return {
      quote: {
        inputMint,
        outputMint,
        inAmount,
        outAmount,
        otherAmountThreshold,
        inAmountUi: Number(inAmountUi.toPrecision(8)),
        outAmountUi:
          outAmountUi !== null ? Number(outAmountUi.toPrecision(8)) : null,
        minOutAmountUi,
        outputDecimals,
        amountUsd: Number(notionalUsd.toFixed(2)),
        swapUsdValue:
          swapUsdValue !== null ? Number(swapUsdValue.toFixed(2)) : null,
        effectivePriceUsd,
        priceImpactPct: jupiterImpact,
        jupiterPriceImpactPct: jupiterImpact,
        singlePoolImpactPct: singlePoolImpact,
        slippageSavingsPct,
        slippageSavingsUsd,
        slippageBps: appliedSlippageBps,
        routePlan,
        dexLabels,
        verdict,
        verdictDetail: `Jupiter routes across ${routePlan.length || 1} hop(s) at ${jupiterImpact.toFixed(3)}% impact (${(appliedSlippageBps / 100).toFixed(2)}% max slippage).`,
        source: "jupiter-live",
        contextSlot: toFiniteNumber(raw.contextSlot),
        timeTakenMs:
          toFiniteNumber(raw.timeTaken) !== null
            ? Math.round(Number(raw.timeTaken) * 1000)
            : null,
      },
      comparisonCurve: [],
      fetchedAt,
    };
  }

  const singlePoolImpact = computeSinglePoolImpactPct(
    Math.max(1, inputMint === USDC_MINT ? inAmountUiFallback : 100),
    poolReserveUsd,
    feeBps
  );

  return {
    quote: {
      inputMint,
      outputMint,
      inAmount: amountRaw,
      outAmount: "0",
      otherAmountThreshold: null,
      inAmountUi: Number(inAmountUiFallback.toPrecision(8)),
      outAmountUi: null,
      minOutAmountUi: null,
      outputDecimals,
      amountUsd: inputMint === USDC_MINT ? inAmountUiFallback : 0,
      swapUsdValue: null,
      effectivePriceUsd: null,
      priceImpactPct: singlePoolImpact,
      jupiterPriceImpactPct: singlePoolImpact,
      singlePoolImpactPct: singlePoolImpact,
      slippageSavingsPct: 0,
      slippageSavingsUsd: 0,
      slippageBps: safeSlippageBps,
      routePlan: [],
      dexLabels: [],
      verdict:
        singlePoolImpact >= 1.5 ? "Thin Global Liquidity" : "Clean Direct Fill",
      verdictDetail: "Live Jupiter quote unavailable for this pair right now.",
      source: "amm-fallback",
      contextSlot: null,
      timeTakenMs: null,
    },
    comparisonCurve: [],
    fetchedAt,
  };
}

function buildComparisonSizes(amountUsd: number): number[] {
  const roundedAmount = Math.max(1, Math.round(amountUsd));
  const base = [1000, roundedAmount, 10000, 25000];
  const unique = Array.from(new Set(base));
  const extras = [5000, 2500, 50000, 500];
  for (const extra of extras) {
    if (unique.length >= 4) break;
    if (!unique.includes(extra)) unique.push(extra);
  }
  return unique.sort((a, b) => a - b);
}

function resolveKnownDecimals(
  outputMint: string,
  explicitDecimals?: number
): number | null {
  // Authoritative sources (cached Solana RPC mint account -> canonical registry)
  // take precedence over client-supplied fallback guesses so a stale 6 never overrides 9/8/5.
  const cachedOnChain = onChainCache.get(outputMint);
  if (cachedOnChain?.data.decimals !== null && cachedOnChain?.data.decimals !== undefined) {
    return cachedOnChain.data.decimals;
  }
  if (KNOWN_MINT_DECIMALS[outputMint] !== undefined) {
    return KNOWN_MINT_DECIMALS[outputMint];
  }
  if (
    explicitDecimals !== undefined &&
    Number.isFinite(explicitDecimals) &&
    explicitDecimals >= 0 &&
    explicitDecimals <= 18
  ) {
    return Math.round(explicitDecimals);
  }
  return null;
}

export async function fetchJupiterLiveQuote(params: {
  outputMint: string;
  outputDecimals?: number;
  amountUsd: number;
  poolReserveUsd: number;
  feeBps: number;
  slippageBps?: number;
}): Promise<JupiterLiveQuoteBundle> {
  const outputMint = params.outputMint.trim();
  const amountUsd = Math.max(
    0.01,
    Number.isFinite(params.amountUsd) ? params.amountUsd : 2000
  );
  const poolReserveUsd = Math.max(
    0,
    Number.isFinite(params.poolReserveUsd) ? params.poolReserveUsd : 500_000
  );
  const feeBps = Math.max(0, Number.isFinite(params.feeBps) ? params.feeBps : 25);
  const safeSlippageBps = Math.min(
    5000,
    Math.max(
      1,
      Number.isFinite(params.slippageBps ?? NaN)
        ? Math.round(Number(params.slippageBps))
        : 50
    )
  );

  const amountKey = Math.round(amountUsd * 100);
  const bundleKey = `${outputMint}::${amountKey}::${Math.round(
    poolReserveUsd
  )}::${Math.round(feeBps)}::${safeSlippageBps}::${params.outputDecimals ?? "auto"}`;
  const cachedBundle = jupiterBundleCache.get(bundleKey);
  if (cachedBundle && cachedBundle.expiresAt > Date.now()) {
    return cachedBundle.data;
  }

  const fetchedAt = new Date().toISOString();
  const comparisonSizes = buildComparisonSizes(amountUsd);
  const roundedSelected = Math.max(1, Math.round(amountUsd));

  // Direct identity path when outputMint is USDC
  if (outputMint === USDC_MINT) {
    const amountAtoms = String(Math.max(1_000_000, Math.round(amountUsd * 1_000_000)));
    const singlePoolAtSelected = computeSinglePoolImpactPct(
      amountUsd,
      poolReserveUsd,
      feeBps
    );
    const comparisonCurve: JupiterComparisonPoint[] = comparisonSizes.map((size) => {
      const singlePct = computeSinglePoolImpactPct(size, poolReserveUsd, feeBps);
      return {
        orderSizeUsd: size,
        sizeUsd: size,
        jupiterPriceImpactPct: 0,
        jupiterImpactPct: 0,
        singlePoolImpactPct: singlePct,
        savingsPct: singlePct,
        savingsUsd: Number(((size * singlePct) / 100).toFixed(2)),
        jupiterHopCount: 1,
        isSelectedSize: size === roundedSelected,
      };
    });

    const bundle: JupiterLiveQuoteBundle = {
      quote: {
        inputMint: USDC_MINT,
        outputMint: USDC_MINT,
        inAmount: amountAtoms,
        outAmount: amountAtoms,
        inAmountUi: Number(amountUsd.toFixed(6)),
        outAmountUi: Number(amountUsd.toFixed(6)),
        outputDecimals: 6,
        amountUsd,
        swapUsdValue: amountUsd,
        effectivePriceUsd: 1,
        priceImpactPct: 0,
        jupiterPriceImpactPct: 0,
        singlePoolImpactPct: singlePoolAtSelected,
        slippageSavingsPct: singlePoolAtSelected,
        slippageSavingsUsd: Number(((amountUsd * singlePoolAtSelected) / 100).toFixed(2)),
        slippageBps: 0,
        routePlan: [
          {
            dexLabel: "Direct USDC Identity",
            ammKey: USDC_MINT,
            percent: 100,
            inputMint: USDC_MINT,
            outputMint: USDC_MINT,
          },
        ],
        dexLabels: ["Direct USDC Identity"],
        verdict: "Direct Identity",
        verdictDetail: "Input and output mint are both USDC — zero swap slippage or routing needed.",
        source: "identity",
        contextSlot: null,
        timeTakenMs: 0,
      },
      comparisonCurve,
      fetchedAt,
    };

    setBoundedMap(jupiterBundleCache, bundleKey, {
      data: bundle,
      expiresAt: Date.now() + JUPITER_CACHE_TTL_MS,
    });
    return bundle;
  }

  // Fetch all 4 comparison sizes in parallel against Jupiter Lite API
  const rawResults = await Promise.all(
    comparisonSizes.map((size) => fetchRawJupiterQuote(outputMint, size, safeSlippageBps))
  );

  const isExactIntegerMatch = Math.abs(amountUsd - roundedSelected) < 1e-6;
  const selectedIdx = isExactIntegerMatch ? comparisonSizes.indexOf(roundedSelected) : -1;
  const primaryRaw =
    (selectedIdx >= 0 ? rawResults[selectedIdx] : null) ??
    (await fetchRawJupiterQuote(outputMint, amountUsd, safeSlippageBps));

  const outputDecimals = resolveKnownDecimals(outputMint, params.outputDecimals);
  const singlePoolAtSelected = computeSinglePoolImpactPct(
    amountUsd,
    poolReserveUsd,
    feeBps
  );

  if (primaryRaw) {
    const inAmount = String(
      primaryRaw.inAmount ?? Math.max(1_000_000, Math.round(amountUsd * 1_000_000))
    );
    const outAmount = String(primaryRaw.outAmount ?? "0");
    const inAmountUi = rawAmountToUi(inAmount, 6) ?? amountUsd;
    const outAmountUi =
      outputDecimals !== null ? rawAmountToUi(outAmount, outputDecimals) : null;
    const otherAmountThreshold =
      typeof primaryRaw.otherAmountThreshold === "string" &&
      /^\d+$/.test(primaryRaw.otherAmountThreshold)
        ? primaryRaw.otherAmountThreshold
        : null;
    const appliedSlippageBps =
      toFiniteNumber(primaryRaw.slippageBps) !== null
        ? Math.round(Number(primaryRaw.slippageBps))
        : safeSlippageBps;
    const thresholdUi =
      otherAmountThreshold && outputDecimals !== null
        ? rawAmountToUi(otherAmountThreshold, outputDecimals)
        : null;
    const minOutAmountUi =
      thresholdUi !== null
        ? Number(thresholdUi.toPrecision(8))
        : outAmountUi !== null
          ? Number((outAmountUi * (1 - appliedSlippageBps / 10_000)).toPrecision(8))
          : null;
    const swapUsdValue = toFiniteNumber(primaryRaw.swapUsdValue);
    const effectivePriceUsd =
      outAmountUi && outAmountUi > 0
        ? Number((inAmountUi / outAmountUi).toPrecision(6))
        : null;

    const jupiterImpact = normalizeJupiterPriceImpactPct(primaryRaw.priceImpactPct);
    const routePlan = parseJupiterRoutePlan(primaryRaw.routePlan);
    const dexLabels = Array.from(new Set(routePlan.map((h) => h.dexLabel)));

    const comparisonCurve: JupiterComparisonPoint[] = comparisonSizes.map((size, idx) => {
      const singlePct = computeSinglePoolImpactPct(size, poolReserveUsd, feeBps);
      const rawAtSize = rawResults[idx];
      const jupPct = rawAtSize
        ? normalizeJupiterPriceImpactPct(rawAtSize.priceImpactPct)
        : Number(
            Math.min(
              65,
              jupiterImpact * Math.max(0.25, size / Math.max(amountUsd, 1))
            ).toFixed(4)
          );
      const savingsPct = Number((singlePct - jupPct).toFixed(4));
      return {
        orderSizeUsd: size,
        sizeUsd: size,
        jupiterPriceImpactPct: jupPct,
        jupiterImpactPct: jupPct,
        singlePoolImpactPct: singlePct,
        savingsPct,
        savingsUsd: Number(((size * savingsPct) / 100).toFixed(2)),
        jupiterHopCount: rawAtSize?.routePlan?.length ?? routePlan.length,
        isSelectedSize: size === roundedSelected,
      };
    });

    const slippageSavingsPct = Number(
      (singlePoolAtSelected - jupiterImpact).toFixed(4)
    );
    const slippageSavingsUsd = Number(
      ((amountUsd * slippageSavingsPct) / 100).toFixed(2)
    );

    let verdict: JupiterLiveQuote["verdict"] = "Clean Direct Fill";
    let verdictDetail = `Jupiter executes $${Math.round(amountUsd).toLocaleString("en-US")} across ${
      routePlan.length || 1
    } route hop(s) at ${jupiterImpact.toFixed(3)}% impact.`;

    if (jupiterImpact >= 1.5) {
      verdict = "Thin Global Liquidity";
      verdictDetail = `Even with Jupiter multi-hop routing (${dexLabels.join(
        " → "
      )}), impact reaches ${jupiterImpact.toFixed(
        2
      )}% — global Solana liquidity is thin for $${Math.round(
        amountUsd
      ).toLocaleString("en-US")}; consider TWAP splitting.`;
    } else if (slippageSavingsPct >= 0.15) {
      verdict = "Aggregator Advantage";
      verdictDetail = `Jupiter splits across ${
        dexLabels.join(" + ") || "multiple pools"
      } at ${jupiterImpact.toFixed(
        3
      )}% impact vs ~${singlePoolAtSelected.toFixed(
        2
      )}% in a single pool (saving ~$${Math.max(0, slippageSavingsUsd).toFixed(2)}).`;
    }

    const bundle: JupiterLiveQuoteBundle = {
      quote: {
        inputMint: USDC_MINT,
        outputMint,
        inAmount,
        outAmount,
        otherAmountThreshold,
        inAmountUi: Number(inAmountUi.toFixed(6)),
        outAmountUi:
          outAmountUi !== null ? Number(outAmountUi.toPrecision(8)) : null,
        minOutAmountUi,
        outputDecimals,
        amountUsd,
        swapUsdValue:
          swapUsdValue !== null ? Number(swapUsdValue.toFixed(2)) : null,
        effectivePriceUsd,
        priceImpactPct: jupiterImpact,
        jupiterPriceImpactPct: jupiterImpact,
        singlePoolImpactPct: singlePoolAtSelected,
        slippageSavingsPct,
        slippageSavingsUsd,
        slippageBps: appliedSlippageBps,
        routePlan,
        dexLabels,
        verdict,
        verdictDetail,
        source: "jupiter-live",
        contextSlot: toFiniteNumber(primaryRaw.contextSlot),
        timeTakenMs:
          toFiniteNumber(primaryRaw.timeTaken) !== null
            ? Math.round(Number(primaryRaw.timeTaken) * 1000)
            : null,
      },
      comparisonCurve,
      fetchedAt,
    };

    setBoundedMap(jupiterBundleCache, bundleKey, {
      data: bundle,
      expiresAt: Date.now() + JUPITER_CACHE_TTL_MS,
    });
    return bundle;
  }

  // Graceful fallback if Jupiter API is momentarily unreachable or token unroutable
  const amountAtoms = String(Math.max(1_000_000, Math.round(amountUsd * 1_000_000)));
  const comparisonCurve: JupiterComparisonPoint[] = comparisonSizes.map((size) => {
    const singlePct = computeSinglePoolImpactPct(size, poolReserveUsd, feeBps);
    return {
      orderSizeUsd: size,
      sizeUsd: size,
      jupiterPriceImpactPct: singlePct,
      jupiterImpactPct: singlePct,
      singlePoolImpactPct: singlePct,
      savingsPct: 0,
      savingsUsd: 0,
      jupiterHopCount: 0,
      isSelectedSize: size === roundedSelected,
    };
  });

  return {
    quote: {
      inputMint: USDC_MINT,
      outputMint,
      inAmount: amountAtoms,
      outAmount: "0",
      inAmountUi: Number(amountUsd.toFixed(6)),
      outAmountUi: null,
      outputDecimals,
      amountUsd,
      swapUsdValue: null,
      effectivePriceUsd: null,
      priceImpactPct: singlePoolAtSelected,
      jupiterPriceImpactPct: singlePoolAtSelected,
      singlePoolImpactPct: singlePoolAtSelected,
      slippageSavingsPct: 0,
      slippageSavingsUsd: 0,
      slippageBps: safeSlippageBps,
      routePlan: [],
      dexLabels: [],
      verdict:
        singlePoolAtSelected >= 1.5 ? "Thin Global Liquidity" : "Clean Direct Fill",
      verdictDetail:
        "Live Jupiter quote unavailable for this mint right now; displaying single-pool constant-product AMM estimate.",
      source: "amm-fallback",
      contextSlot: null,
      timeTakenMs: null,
    },
    comparisonCurve,
    fetchedAt,
  };
}

export interface SolanaCriticalAlert {
  level: "danger" | "warn" | "ok";
  title: string;
  detail: string;
}

export interface UnifiedSolanaRiskSummary {
  riskScore: number;
  verdict: "Clean" | "Caution" | "High Risk";
  criticalAlerts: SolanaCriticalAlert[];
}

function shortAddress(addr: string | null | undefined): string {
  if (!addr) return "unknown";
  return addr.length > 12 ? `${addr.slice(0, 4)}…${addr.slice(-4)}` : addr;
}

export function parseCoinGeckoAuthorityFlag(
  val: string | null | undefined,
): boolean | null {
  if (val === null || val === undefined) return null;
  const lower = val.trim().toLowerCase();
  if (!lower) return null;
  if (
    lower === "no" ||
    lower === "false" ||
    lower === "none" ||
    lower === "revoked" ||
    lower === "disabled" ||
    lower === "null"
  ) {
    return false;
  }
  return true;
}

function isCoinGeckoAuthorityActive(val: string | null | undefined): boolean {
  return parseCoinGeckoAuthorityFlag(val) === true;
}

const HOMOGLYPH_MAP: Readonly<Record<string, string>> = {
  // Armenian
  Ս: "U",
  ս: "U",
  Օ: "O",
  օ: "O",
  Տ: "S",
  տ: "S",
  Հ: "H",
  // Cyrillic
  Ѕ: "S",
  ѕ: "S",
  Т: "T",
  т: "T",
  А: "A",
  а: "A",
  В: "B",
  в: "B",
  Е: "E",
  е: "E",
  К: "K",
  к: "K",
  М: "M",
  м: "M",
  Н: "H",
  н: "H",
  О: "O",
  о: "O",
  Р: "P",
  р: "P",
  С: "C",
  с: "C",
  Х: "X",
  х: "X",
  І: "I",
  і: "I",
  Ј: "J",
  ј: "J",
  У: "Y",
  у: "Y",
  // Greek
  Α: "A",
  α: "A",
  Β: "B",
  β: "B",
  Ε: "E",
  ε: "E",
  Ζ: "Z",
  ζ: "Z",
  Η: "H",
  η: "H",
  Ι: "I",
  ι: "I",
  Κ: "K",
  κ: "K",
  Μ: "M",
  μ: "M",
  Ν: "N",
  ν: "N",
  Ο: "O",
  ο: "O",
  Ρ: "P",
  ρ: "P",
  Τ: "T",
  τ: "T",
  Υ: "Y",
  υ: "Y",
  Χ: "X",
  χ: "X",
  // Cherokee
  Ꭰ: "D",
  Ꭺ: "A",
  Ᏼ: "B",
  Ꮯ: "C",
  Ꭼ: "E",
  Ꮋ: "H",
  Ꮖ: "I",
  Ꭻ: "J",
  Ꮶ: "K",
  Ꮇ: "M",
  Ꮲ: "P",
  Ꮪ: "S",
  Ꭲ: "T",
  Ꮩ: "V",
  Ꮃ: "W",
  Ꮓ: "Z",
  // Additional Cyrillic / Latin lookalikes & small-caps
  ӏ: "I",
  Ӏ: "I",
  ı: "I",
  ſ: "S",
  г: "R",
  п: "N",
  ᴀ: "A",
  ᴄ: "C",
  ᴅ: "D",
  ᴇ: "E",
  ɢ: "G",
  ʜ: "H",
  ɪ: "I",
  ᴊ: "J",
  ᴋ: "K",
  ʟ: "L",
  ᴍ: "M",
  ɴ: "N",
  ᴏ: "O",
  ᴘ: "P",
  ʀ: "R",
  ꜱ: "S",
  ᴛ: "T",
  ᴜ: "U",
  ᴠ: "V",
  ᴡ: "W",
  ʏ: "Y",
  ᴢ: "Z",
  // Lisu lookalikes (e.g. ꓢOL / ꓴSDT)
  ꓐ: "B",
  ꓒ: "P",
  ꓓ: "D",
  ꓔ: "T",
  ꓖ: "G",
  ꓗ: "K",
  ꓙ: "J",
  ꓚ: "C",
  ꓜ: "Z",
  ꓝ: "F",
  ꓟ: "M",
  ꓠ: "N",
  ꓡ: "L",
  ꓢ: "S",
  ꓣ: "R",
  ꓤ: "R",
  ꓥ: "V",
  ꓦ: "H",
  ꓧ: "H",
  ꓨ: "G",
  ꓪ: "W",
  ꓫ: "X",
  ꓬ: "Y",
  ꓮ: "A",
  ꓰ: "E",
  ꓲ: "I",
  ꓳ: "O",
  ꓴ: "U",
};

const ZERO_WIDTH_RE = /[\u200B-\u200D\u2060\uFEFF]/g;
const COMBINING_DIACRITICS_RE = /[\u0300-\u036f]/g;
// Confusable non-Latin scripts commonly abused to spoof ASCII tickers (Greek, Cyrillic, Armenian, Cherokee, Lisu)
const CONFUSABLE_SCRIPT_RE = /[\u0370-\u058F\u13A0-\u13FF\uA4D0-\uA4FF]/;

export function normalizeConfusableSymbol(raw: string): string {
  if (typeof raw !== "string") return "";
  const stripped = raw.replace(ZERO_WIDTH_RE, "");
  // NFKC collapses fullwidth/compatibility forms; NFD decomposes accented Latin (e.g. Ú -> U + combining acute)
  const decomposed = stripped.normalize("NFKC").normalize("NFD").replace(COMBINING_DIACRITICS_RE, "");
  let mapped = "";
  for (const ch of decomposed) {
    mapped += HOMOGLYPH_MAP[ch] ?? ch;
  }
  return mapped.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export const CANONICAL_SOLANA_MINTS: Readonly<Record<string, ReadonlySet<string>>> = {
  SOL: new Set([SOL_MINT]),
  WSOL: new Set([SOL_MINT]),
  USDC: new Set([USDC_MINT]),
  USDT: new Set(["Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB"]),
  USDS: new Set(["USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA"]),
  CBBTC: new Set(["cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij"]),
  WBTC: new Set([
    "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh",
    "9n4nbM75f5Ui33ZbPYXn59EwSgE8CGsHtAeTH5YFeJ9E",
  ]),
  WETH: new Set(["7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs"]),
  ZEC: new Set(["A7bdiYdS5GjqGFtxf17ppRHtDKPkkRqbKtR27dxvQXaS"]),
  JUP: new Set(["JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN"]),
  PYUSD: new Set(["2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo"]),
  PAXG: new Set([
    "C6oFsE8nXRDThzrMEQ5SxaNFGKoyyfWDDVPw37JKvPTe",
    "5GgRAEmv8ZxF2PR5hY72Qs5x1bnQ6UK2RbTPoqJ3wSwW",
  ]),
  NVDAX: new Set(["Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh"]),
  TSLAX: new Set(["XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB"]),
  AAPLX: new Set(["XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp"]),
  MSFTX: new Set(["XspzcW1PRtgf6Wj92HCiZdjzKCyFekVD8P5Ueh3dRMX"]),
  SPYX: new Set(["XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W"]),
  QQQX: new Set(["Xs8S1uUs1zvS2p7iwtsG3b6fkhpvmwz4GYU3gWAmWHZ"]),
  BONK: new Set(["DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263"]),
  WIF: new Set(["EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm"]),
  RAY: new Set(["4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R"]),
  ORCA: new Set(["orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE"]),
  JTO: new Set(["jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL"]),
  PYTH: new Set(["HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3"]),
  JITOSOL: new Set(["J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn"]),
  MSOL: new Set(["mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So"]),
  BSOL: new Set(["bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1"]),
  INF: new Set(["5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm"]),
  JUPSOL: new Set(["jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v"]),
  DSOL: new Set(["Dso1bDeDjCQxTrWHqUUi63oBvV7Mdm6WaobLbQ7gnPQ"]),
  JLP: new Set(["27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4"]),
};

export const REGULATED_RWA_MINTS: ReadonlySet<string> = new Set([
  "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh", // NVDAx
  "5GgRAEmv8ZxF2PR5hY72Qs5x1bnQ6UK2RbTPoqJ3wSwW", // PAXG (Token-2022)
  "C6oFsE8nXRDThzrMEQ5SxaNFGKoyyfWDDVPw37JKvPTe", // PAXG (Wormhole)
  "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo", // PYUSD
  "A1KLoBrKBde8Ty9qtNQUtq3C2ortoC3u7twggz7sEto6", // USDY (Ondo Treasury RWA)
  "XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB", // TSLAx
  "XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp", // AAPLx
  "XspzcW1PRtgf6Wj92HCiZdjzKCyFekVD8P5Ueh3dRMX", // MSFTx
  "XsCPL9dNWBMvFtTmwcCA5v3xWPSMEBCszbQdiLLq6aN", // GOOGLx
  "XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W", // SPYx
  "Xs8S1uUs1zvS2p7iwtsG3b6fkhpvmwz4GYU3gWAmWHZ", // QQQx
  "XsP7xzNPvEHS1m6qfanPUGjNmdnmsLKEoNAnHjdxxyZ", // MSTRx
]);

export const REGULATED_STABLE_AND_RWA_MINTS: ReadonlySet<string> = new Set([
  USDC_MINT,
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", // USDT
  "USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA", // USDS
  "2u1tszSeqZ3qBWF3uNGPFc8TzMk2tdiwknnRMWGWjGWH", // USDG (Paxos)
  "HzwqbKZw8HxMN6bF2yFZNrht3c2iXXzpKcFu7uBEDKtr", // EURC (Circle)
  "9zNQRsGLjNKwCUU5Gq5LR8beUCPzQMVMqKAi3SSZh54u", // FDUSD (First Digital)
  ...REGULATED_RWA_MINTS,
]);

export const NATIVE_SOLANA_LST_MINTS: ReadonlySet<string> = new Set([
  "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn", // jitoSOL
  "mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So", // mSOL
  "bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1", // bSOL
  "5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm", // INF (Sanctum Infinity)
  "jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v", // jupSOL (Jupiter Staked SOL)
  "Dso1bDeDjCQxTrWHqUUi63oBvV7Mdm6WaobLbQ7gnPQ", // dSOL (Drift Staked SOL)
]);

export const TRUSTED_BRIDGED_AND_LST_MINTS: ReadonlySet<string> = new Set([
  "A7bdiYdS5GjqGFtxf17ppRHtDKPkkRqbKtR27dxvQXaS", // ZEC (OmniBridge)
  "cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij", // cbBTC
  "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh", // WBTC (Wormhole)
  "9n4nbM75f5Ui33ZbPYXn59EwSgE8CGsHtAeTH5YFeJ9E", // WBTC (Sollet)
  "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs", // WETH (Wormhole)
  ...NATIVE_SOLANA_LST_MINTS,
  "27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4", // JLP
]);

export const MAJOR_ECOSYSTEM_MINTS: ReadonlySet<string> = new Set([
  SOL_MINT,
  "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", // JUP
  "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R", // RAY
  "orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE", // ORCA
  "jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL", // JTO
  "HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3", // PYTH
  "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", // BONK
  "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm", // WIF
]);

export const REGULATED_CUSTODY_FREEZE_MINTS: ReadonlySet<string> = new Set([
  ...REGULATED_STABLE_AND_RWA_MINTS,
  "cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij", // cbBTC (Coinbase regulated institutional custody)
  "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh", // WBTC (BitGo / Wormhole institutional custody)
  "9n4nbM75f5Ui33ZbPYXn59EwSgE8CGsHtAeTH5YFeJ9E", // WBTC (Sollet)
  "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn", // jitoSOL
  "mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So", // mSOL
  "bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1", // bSOL
]);

export interface TokenImpersonationResult {
  isHomograph: boolean;
  isFakeCanonical: boolean;
  normalizedSymbol: string;
  reasonVi?: string;
  reasonEn?: string;
}

const BRIDGED_SPOOF_STABLE_RE =
  /^(?:(?:TRC20|ERC20|BEP20|TON|BSC|OMNI|POLYGON|ARB|BASE|OP|AVAX)[-_ ]?(USDT|USDC|SOL|BTC|ETH)|(USDT|USDC|SOL)[-_ ](?:TRC20|ERC20|BEP20|TON|BSC|OMNI|POLYGON|ARB|BASE|OP|AVAX))$/i;

export function detectTokenImpersonation(
  symbol: string | null | undefined,
  mint: string | null | undefined,
): TokenImpersonationResult {
  const raw = typeof symbol === "string" ? symbol.trim() : "";
  const cleanMint = typeof mint === "string" ? mint.trim() : "";
  const normalizedSymbol = normalizeConfusableSymbol(raw);

  const nfkc = raw.normalize("NFKC");
  const nfd = nfkc.normalize("NFD");
  let hasConfusableChar =
    ZERO_WIDTH_RE.test(raw) ||
    COMBINING_DIACRITICS_RE.test(nfd) ||
    nfkc !== raw ||
    CONFUSABLE_SCRIPT_RE.test(nfkc);
  // Reset stateful global regex lastIndex after .test()
  ZERO_WIDTH_RE.lastIndex = 0;
  COMBINING_DIACRITICS_RE.lastIndex = 0;
  if (!hasConfusableChar) {
    for (const ch of nfkc) {
      if (Object.prototype.hasOwnProperty.call(HOMOGLYPH_MAP, ch)) {
        hasConfusableChar = true;
        break;
      }
    }
  }
  const isHomograph = hasConfusableChar && normalizedSymbol.length > 0;

  const bridgedMatch = BRIDGED_SPOOF_STABLE_RE.exec(nfkc.trim());
  const bridgedTarget = bridgedMatch
    ? (bridgedMatch[1] || bridgedMatch[2] || "").toUpperCase()
    : "";

  const canonicalKey = bridgedTarget || normalizedSymbol;
  const canonicalMints = canonicalKey
    ? CANONICAL_SOLANA_MINTS[canonicalKey]
    : undefined;
  const looksLikeRealMint = cleanMint.length >= 32;
  const isFakeCanonical = Boolean(
    canonicalMints &&
      (bridgedTarget.length > 0
        ? !canonicalMints.has(cleanMint)
        : looksLikeRealMint && !canonicalMints.has(cleanMint)),
  );

  if (isHomograph && isFakeCanonical) {
    return {
      isHomograph,
      isFakeCanonical,
      normalizedSymbol,
      reasonVi: `Ký hiệu "${raw}" dùng ký tự giả mạo (homograph) ${normalizedSymbol} với mint không chính chủ`,
      reasonEn: `Symbol "${raw}" spoofs canonical ${normalizedSymbol} via Unicode homoglyphs with a non-canonical mint`,
    };
  }
  if (isHomograph) {
    return {
      isHomograph,
      isFakeCanonical,
      normalizedSymbol,
      reasonVi: `Ký hiệu "${raw}" chứa ký tự Unicode giả mạo (homograph -> ${normalizedSymbol})`,
      reasonEn: `Symbol "${raw}" contains Unicode homoglyph spoofing characters (-> ${normalizedSymbol})`,
    };
  }
  if (isFakeCanonical) {
    return {
      isHomograph,
      isFakeCanonical,
      normalizedSymbol,
      reasonVi: `Token giả mạo ký hiệu ${normalizedSymbol} — địa chỉ mint không khớp bản chính chủ Solana`,
      reasonEn: `Impersonates canonical ${normalizedSymbol} — mint address does not match official Solana mint`,
    };
  }

  return {
    isHomograph: false,
    isFakeCanonical: false,
    normalizedSymbol,
  };
}

export interface PreTradeCheckItem {
  id: "mint" | "freeze" | "token2022" | "top10" | "liquidity" | "slippage";
  status: "pass" | "warn" | "fail";
  critical?: boolean;
  labelVi: string;
  labelEn: string;
  detailVi: string;
  detailEn: string;
}

export interface PreTradeVerdictSummary {
  level: "safe" | "caution" | "danger";
  passedCount: number;
  warnCount: number; // strictly status === "warn"
  failedCount: number; // strictly status === "fail"
  totalCount: number; // 6
  checks: PreTradeCheckItem[];
  effectiveSlippagePct: number;
  maxLossUsd: number; // reflects BOTH price drop AND real slippage!
}

export function formatPreTradeVerdictBadge(
  level: PreTradeVerdictSummary["level"],
  isVi: boolean,
): string {
  if (level === "danger") return isVi ? "🔴 NGUY HIỂM" : "🔴 HIGH RISK";
  if (level === "caution") return isVi ? "🟡 CẨN TRỌNG" : "🟡 CAUTION";
  return isVi ? "🟢 AN TOÀN" : "🟢 SAFE";
}

export function formatPreTradeVerdictSummary(
  verdict: Pick<PreTradeVerdictSummary, "level" | "passedCount" | "warnCount" | "failedCount" | "totalCount">,
  isVi: boolean,
): string {
  if (verdict.level === "danger") {
    const n = Math.max(1, verdict.failedCount);
    return isVi
      ? `${n} rủi ro nghiêm trọng`
      : `${n} critical ${n === 1 ? "risk" : "risks"}`;
  }
  if (verdict.level === "caution") {
    const n = Math.max(1, verdict.warnCount);
    return isVi
      ? `${n} lưu ý cần biết`
      : `${n} ${n === 1 ? "warning" : "warnings"} to note`;
  }
  return isVi
    ? `Đạt ${verdict.passedCount}/${verdict.totalCount} kiểm tra`
    : `Passed ${verdict.passedCount}/${verdict.totalCount} checks`;
}

export function formatPreTradeVerdictHeadline(
  verdict: Pick<PreTradeVerdictSummary, "level" | "passedCount" | "warnCount" | "failedCount" | "totalCount">,
  isVi: boolean,
): string {
  return `${formatPreTradeVerdictBadge(verdict.level, isVi)} · ${formatPreTradeVerdictSummary(verdict, isVi)}`;
}

function formatCompactTvl(tvlUsd: number): string {
  if (tvlUsd >= 1_000_000_000) return `$${(tvlUsd / 1_000_000_000).toFixed(2)}B`;
  if (tvlUsd >= 1_000_000) return `$${(tvlUsd / 1_000_000).toFixed(2)}M`;
  if (tvlUsd >= 1_000) return `$${(tvlUsd / 1_000).toFixed(1)}K`;
  return `$${Math.round(tvlUsd).toLocaleString("en-US")}`;
}

export function evaluatePreTradeVerdict(input: {
  baseMint?: string | null;
  baseSymbol?: string | null;
  mintAuthorityActive?: boolean | null;
  freezeAuthorityActive?: boolean | null;
  isToken2022?: boolean;
  hasPermanentDelegate?: boolean;
  transferFeeBps?: number;
  hasTransferHook?: boolean;
  hasTransferHookAuthority?: boolean;
  isPaused?: boolean;
  defaultAccountStateFrozen?: boolean;
  hasMintCloseAuthority?: boolean;
  hasConfigurableTransferFeeAuthority?: boolean;
  top10Pct?: number | null;
  tvlUsd?: number | null;
  volume24hUsd?: number | null;
  txns24h?: number | null;
  jupiterImpactPct?: number | null;
  isHoneypot?: boolean | null;
  noSellLiquidity?: boolean;
  tradeAmountUsd?: number;
  stopLossPct?: number; // default 20
}): PreTradeVerdictSummary {
  const cleanMint = input.baseMint?.trim() ?? "";
  const looksLikeRealMint = cleanMint.length >= 32;
  const isNativeSol = cleanMint === SOL_MINT;
  const impersonation = detectTokenImpersonation(input.baseSymbol, cleanMint);
  const hasImpersonation = impersonation.isHomograph || impersonation.isFakeCanonical;

  const tvl =
    input.tvlUsd !== null &&
    input.tvlUsd !== undefined &&
    Number.isFinite(input.tvlUsd)
      ? Math.max(0, Number(input.tvlUsd))
      : null;
  const tradeAmountForSlippage = Math.max(
    1,
    Number.isFinite(input.tradeAmountUsd ?? NaN) ? Number(input.tradeAmountUsd) : 1_000,
  );
  const hasExplicitJupiterImpact =
    input.jupiterImpactPct !== null &&
    input.jupiterImpactPct !== undefined &&
    Number.isFinite(input.jupiterImpactPct);
  const estimatedImpactFromTvl =
    !hasExplicitJupiterImpact && tvl !== null
      ? computeSinglePoolImpactPct(tradeAmountForSlippage, tvl, 25)
      : null;
  const hasVerifiableImpact = hasExplicitJupiterImpact || estimatedImpactFromTvl !== null;
  const effectiveSlippagePct = Math.max(
    0,
    Math.min(
      99.99,
      hasExplicitJupiterImpact
        ? Number(input.jupiterImpactPct)
        : estimatedImpactFromTvl !== null
          ? estimatedImpactFromTvl
          : 0,
    ),
  );
  const txns24h =
    input.txns24h !== null &&
    input.txns24h !== undefined &&
    Number.isFinite(input.txns24h)
      ? Math.max(0, Math.round(Number(input.txns24h)))
      : null;

  // Strict mint-verified classification: never trust ticker string alone when mint is missing/invalid,
  // and NEVER downgrade active Mint Authority or >=80% Top-10 based on spoofable TVL/volume thresholds.
  const isRegulatedStableOrRwa =
    !hasImpersonation &&
    input.isHoneypot !== true &&
    looksLikeRealMint &&
    REGULATED_STABLE_AND_RWA_MINTS.has(cleanMint);

  const isRegulatedCustodyFreeze =
    !hasImpersonation &&
    input.isHoneypot !== true &&
    looksLikeRealMint &&
    REGULATED_CUSTODY_FREEZE_MINTS.has(cleanMint);

  const isNativeSolanaLst =
    !hasImpersonation &&
    input.isHoneypot !== true &&
    looksLikeRealMint &&
    NATIVE_SOLANA_LST_MINTS.has(cleanMint);

  const isTrustedBridgedOrLst =
    !hasImpersonation &&
    input.isHoneypot !== true &&
    looksLikeRealMint &&
    TRUSTED_BRIDGED_AND_LST_MINTS.has(cleanMint);

  const isInstitutionalOrBridged =
    isRegulatedStableOrRwa || isTrustedBridgedOrLst;

  const isMajorEcosystemOrInstitutional =
    !hasImpersonation &&
    input.isHoneypot !== true &&
    looksLikeRealMint &&
    (isNativeSol ||
      isInstitutionalOrBridged ||
      MAJOR_ECOSYSTEM_MINTS.has(cleanMint));

  const checks: PreTradeCheckItem[] = [];

  // 1. Mint Authority (Quyền phát hành)
  if (isNativeSol || input.mintAuthorityActive === false) {
    checks.push({
      id: "mint",
      status: "pass",
      labelVi: "Quyền phát hành (Mint)",
      labelEn: "Mint Authority",
      detailVi: isNativeSol ? "SOL gốc (Native Wrapped SOL)" : "Đã hủy vĩnh viễn (Revoked)",
      detailEn: isNativeSol ? "Native Wrapped SOL" : "Revoked on-chain",
    });
  } else if (input.mintAuthorityActive === true) {
    if (isNativeSolanaLst) {
      checks.push({
        id: "mint",
        status: "pass",
        labelVi: "Quyền phát hành (Mint)",
        labelEn: "Mint Authority",
        detailVi:
          "Đang bật — Stake Pool PDA gốc của Solana (tự động phát hành/đốt theo SOL stake on-chain, không phải lưu ký tập trung)",
        detailEn:
          "Enabled — native Solana Stake Pool PDA (programmatically mints/burns against staked SOL, non-custodial)",
      });
    } else if (isInstitutionalOrBridged) {
      checks.push({
        id: "mint",
        status: "warn",
        labelVi: "Quyền phát hành (Mint)",
        labelEn: "Mint Authority",
        detailVi:
          "Đang bật — đặc trưng của token cầu nối/bảo chứng tổ chức (lưu ý rủi ro cầu nối/lưu ký, không phải rug thanh khoản)",
        detailEn:
          "Active — standard for bridged/institutional/RWA assets (bridge/custody risk, not a liquidity rug)",
      });
    } else {
      checks.push({
        id: "mint",
        status: "fail",
        critical: true,
        labelVi: "Quyền phát hành (Mint)",
        labelEn: "Mint Authority",
        detailVi: "Đang bật trên token chưa xác minh — nguy cơ in vô hạn xả rug",
        detailEn: "Active on unverified token — unlimited supply mint & rug-pull risk",
      });
    }
  } else {
    checks.push({
      id: "mint",
      status: "warn",
      labelVi: "Quyền phát hành (Mint)",
      labelEn: "Mint Authority",
      detailVi: "Chưa xác minh được từ Solana RPC",
      detailEn: "Unverified via Solana RPC",
    });
  }

  // 2. Freeze Authority (Quyền đóng băng)
  if (isNativeSol || input.freezeAuthorityActive === false) {
    checks.push({
      id: "freeze",
      status: "pass",
      labelVi: "Quyền đóng băng (Freeze)",
      labelEn: "Freeze Authority",
      detailVi: isNativeSol ? "SOL gốc (không đóng băng)" : "Đã tắt — không thể khóa ví",
      detailEn: isNativeSol ? "Native SOL (non-freezable)" : "Disabled — wallets cannot be frozen",
    });
  } else if (input.freezeAuthorityActive === true) {
    if (isRegulatedCustodyFreeze) {
      checks.push({
        id: "freeze",
        status: "warn",
        labelVi: "Quyền đóng băng (Freeze)",
        labelEn: "Freeze Authority",
        detailVi: isRegulatedStableOrRwa
          ? "Đang bật — bắt buộc theo quy định pháp lý của Stablecoin/RWA (lưu ý rủi ro lưu ký tổ chức)"
          : "Đang bật — đặc trưng lưu ký tổ chức của tài sản bảo chứng (vd cbBTC/WBTC — lưu ý rủi ro lưu ký, không phải rug)",
        detailEn: isRegulatedStableOrRwa
          ? "Active — regulatory compliance requirement for Stablecoin/RWA (institutional freeze control)"
          : "Active — regulated institutional custody standard (e.g. cbBTC/WBTC — custody risk, not a rug)",
      });
    } else {
      checks.push({
        id: "freeze",
        status: "fail",
        critical: true,
        labelVi: "Quyền đóng băng (Freeze)",
        labelEn: "Freeze Authority",
        detailVi: "Đang bật trên token lạ/chưa xác minh — nguy cơ khóa ví không cho bán",
        detailEn: "Active on unverified token — wallets can be frozen to block sells",
      });
    }
  } else {
    checks.push({
      id: "freeze",
      status: "warn",
      labelVi: "Quyền đóng băng (Freeze)",
      labelEn: "Freeze Authority",
      detailVi: "Chưa xác minh được từ Solana RPC",
      detailEn: "Unverified via Solana RPC",
    });
  }

  // 3. Token-2022 Extensions (Paused / DefaultFrozen / TransferHook / PermanentDelegate / TransferFee / CloseAuth) & Canonical Authenticity
  const feeBps = Math.max(
    0,
    Number.isFinite(input.transferFeeBps ?? NaN) ? Number(input.transferFeeBps) : 0,
  );
  const feePctStr = (feeBps / 100).toFixed(2);
  if (hasImpersonation) {
    checks.push({
      id: "token2022",
      status: "fail",
      critical: true,
      labelVi: "Xác thực hợp đồng & Token-2022",
      labelEn: "Contract & Token-2022",
      detailVi:
        impersonation.reasonVi ??
        `Token giả mạo ký hiệu ${impersonation.normalizedSymbol} với mint không chính chủ`,
      detailEn:
        impersonation.reasonEn ??
        `Impersonates canonical ${impersonation.normalizedSymbol} with a non-canonical mint`,
    });
  } else if (input.isPaused === true) {
    checks.push({
      id: "token2022",
      status: "fail",
      critical: true,
      labelVi: "Hợp đồng Token-2022",
      labelEn: "Token-2022 Contract",
      detailVi: "Token-2022 đang bị tạm dừng giao dịch (PausableConfig paused) — không thể chuyển/bán",
      detailEn: "Token-2022 transfers are paused (PausableConfig.paused) — exits are blocked",
    });
  } else if (input.defaultAccountStateFrozen === true) {
    checks.push({
      id: "token2022",
      status: "fail",
      critical: true,
      labelVi: "Hợp đồng Token-2022",
      labelEn: "Token-2022 Contract",
      detailVi: "DefaultAccountState = Frozen — tài khoản mới tự động bị đóng băng",
      detailEn: "DefaultAccountState is Frozen — new holder accounts start frozen",
    });
  } else if (input.hasTransferHook === true && !isRegulatedStableOrRwa) {
    checks.push({
      id: "token2022",
      status: "fail",
      critical: true,
      labelVi: "Hợp đồng Token-2022",
      labelEn: "Token-2022 Contract",
      detailVi: "Token-2022 gắn TransferHook tùy biến — có thể chặn lệnh bán hoặc áp điều kiện ẩn",
      detailEn: "Active Token-2022 TransferHook program — can block sells or enforce hidden rules",
    });
  } else if (feeBps >= 500) {
    checks.push({
      id: "token2022",
      status: "fail",
      critical: true,
      labelVi: "Hợp đồng Token-2022",
      labelEn: "Token-2022 Contract",
      detailVi: `Thuế chuyển ẩn quá cao (${feePctStr}% ≥ 5%)`,
      detailEn: `Excessive hidden transfer tax (${feePctStr}% ≥ 5%)`,
    });
  } else if (input.hasPermanentDelegate) {
    if (isRegulatedStableOrRwa) {
      checks.push({
        id: "token2022",
        status: "warn",
        labelVi: "Hợp đồng Token-2022",
        labelEn: "Token-2022 Contract",
        detailVi:
          feeBps > 0
            ? `Token-2022 RWA có PermanentDelegate & phí chuyển ${feePctStr}% — cơ chế lưu ký tuân thủ pháp lý`
            : "Token-2022 RWA có PermanentDelegate — cơ chế lưu ký tuân thủ pháp lý (lưu ý rủi ro lưu ký tổ chức)",
        detailEn:
          feeBps > 0
            ? `Regulated RWA Token-2022 PermanentDelegate & ${feePctStr}% fee — legal compliance custody control`
            : "Regulated RWA Token-2022 PermanentDelegate — legal compliance custody control (institutional custody risk)",
      });
    } else {
      checks.push({
        id: "token2022",
        status: "fail",
        critical: true,
        labelVi: "Hợp đồng Token-2022",
        labelEn: "Token-2022 Contract",
        detailVi: "Token lạ bật PermanentDelegate — có thể tự ý thu hồi token khỏi ví",
        detailEn: "Unverified token has PermanentDelegate active — issuer can claw back tokens",
      });
    }
  } else if (input.hasTransferHook === true && isRegulatedStableOrRwa) {
    checks.push({
      id: "token2022",
      status: "warn",
      labelVi: "Hợp đồng Token-2022",
      labelEn: "Token-2022 Contract",
      detailVi: "Token-2022 RWA có TransferHook tuân thủ pháp lý — lưu ý kiểm soát chuyển khoản của tổ chức phát hành",
      detailEn: "Regulated RWA Token-2022 compliance TransferHook — issuer transfer rules apply",
    });
  } else if (feeBps > 0) {
    checks.push({
      id: "token2022",
      status: "warn",
      labelVi: "Hợp đồng Token-2022",
      labelEn: "Token-2022 Contract",
      detailVi: `Phí chuyển Token-2022 ${feePctStr}% (< 5% — tính thêm vào chi phí vào/ra lệnh)`,
      detailEn: `Token-2022 transfer fee ${feePctStr}% (< 5% — factor into entry/exit cost)`,
    });
  } else if (
    input.hasTransferHookAuthority ||
    input.hasMintCloseAuthority ||
    input.hasConfigurableTransferFeeAuthority
  ) {
    const extFlags: string[] = [];
    if (input.hasTransferHookAuthority) extFlags.push("TransferHookAuthority");
    if (input.hasMintCloseAuthority) extFlags.push("MintCloseAuthority");
    if (input.hasConfigurableTransferFeeAuthority) extFlags.push("TransferFeeConfigAuthority");
    checks.push({
      id: "token2022",
      status: "warn",
      labelVi: "Hợp đồng Token-2022",
      labelEn: "Token-2022 Contract",
      detailVi: `Token-2022 còn quyền mở rộng (${extFlags.join(", ")}) — tổ chức phát hành có thể thay đổi cấu hình sau này`,
      detailEn: `Token-2022 retains mutable authority (${extFlags.join(", ")}) — issuer can modify transfer rules later`,
    });
  } else {
    checks.push({
      id: "token2022",
      status: "pass",
      labelVi: "Hợp đồng Token-2022",
      labelEn: "Token-2022 Contract",
      detailVi: input.isToken2022
        ? "Token-2022 sạch — không PermanentDelegate, hook hay phí chuyển"
        : "SPL chuẩn — không extension rủi ro",
      detailEn: input.isToken2022
        ? "Clean Token-2022 — no PermanentDelegate, hook, or transfer fee"
        : "Standard SPL — no risky extensions",
    });
  }

  // 4. Top-10 Holder Concentration (Tập trung Top 10 ví)
  const top10 =
    input.top10Pct !== null &&
    input.top10Pct !== undefined &&
    Number.isFinite(input.top10Pct)
      ? Math.max(0, Math.min(100, input.top10Pct))
      : null;
  if (isNativeSol) {
    checks.push({
      id: "top10",
      status: "pass",
      labelVi: "Tập trung Top 10 ví",
      labelEn: "Top-10 Concentration",
      detailVi:
        top10 !== null
          ? `SOL gốc — Top 10 là pool/vault thanh khoản DeFi (${top10.toFixed(1)}%)`
          : "SOL gốc (Native Wrapped SOL)",
      detailEn:
        top10 !== null
          ? `Native wSOL — Top 10 are DeFi protocol vaults (${top10.toFixed(1)}%)`
          : "Native Wrapped SOL",
    });
  } else if (top10 === null) {
    checks.push({
      id: "top10",
      status: "warn",
      labelVi: "Tập trung Top 10 ví",
      labelEn: "Top-10 Concentration",
      detailVi: "Chưa có dữ liệu phân bổ Top 10",
      detailEn: "Top-10 holder share unavailable",
    });
  } else if (top10 >= 80) {
    if (isMajorEcosystemOrInstitutional) {
      checks.push({
        id: "top10",
        status: "warn",
        labelVi: "Tập trung Top 10 ví",
        labelEn: "Top-10 Concentration",
        detailVi: `Top 10 nắm ${top10.toFixed(1)}% — phần lớn là ví sàn/cầu nối/vault tổ chức`,
        detailEn: `Top 10 hold ${top10.toFixed(1)}% — primarily exchange/bridge/custody vaults`,
      });
    } else {
      checks.push({
        id: "top10",
        status: "fail",
        critical: true,
        labelVi: "Tập trung Top 10 ví",
        labelEn: "Top-10 Concentration",
        detailVi: `Rủi ro xả cực cao — Top 10 nắm ${top10.toFixed(1)}% nguồn cung trên token nhỏ/chưa xác minh`,
        detailEn: `Extreme dump risk — Top 10 hold ${top10.toFixed(1)}% of supply on unverified token`,
      });
    }
  } else if (top10 >= 40) {
    checks.push({
      id: "top10",
      status: "warn",
      labelVi: "Tập trung Top 10 ví",
      labelEn: "Top-10 Concentration",
      detailVi: isMajorEcosystemOrInstitutional
        ? `Top 10 nắm ${top10.toFixed(1)}% (bao gồm ví sàn/cầu nối/vault thanh khoản)`
        : `Tập trung trung bình–cao (${top10.toFixed(1)}% nguồn cung)`,
      detailEn: isMajorEcosystemOrInstitutional
        ? `Top 10 hold ${top10.toFixed(1)}% (includes exchange/bridge/liquidity vaults)`
        : `Moderate-to-high concentration (${top10.toFixed(1)}% of supply)`,
    });
  } else {
    checks.push({
      id: "top10",
      status: "pass",
      labelVi: "Tập trung Top 10 ví",
      labelEn: "Top-10 Concentration",
      detailVi: `Phân tán tốt (${top10.toFixed(1)}% < 40%)`,
      detailEn: `Well distributed (${top10.toFixed(1)}% < 40%)`,
    });
  }

  // 5. Pool Liquidity & Wash-Trade (Thanh khoản TVL & Giao dịch 24h)
  const hasLiveJupiterCleanRoute =
    hasExplicitJupiterImpact &&
    effectiveSlippagePct < 2.0 &&
    input.noSellLiquidity !== true &&
    input.isHoneypot !== true;
  const isLowSinglePoolActivity = txns24h !== null && txns24h < 30;
  const isInstitutionalQuietPoolWithCleanJupiter =
    isInstitutionalOrBridged &&
    isLowSinglePoolActivity &&
    hasLiveJupiterCleanRoute;
  const isThinTvlFail =
    tvl !== null &&
    tvl < 10_000 &&
    !(isInstitutionalOrBridged && hasLiveJupiterCleanRoute);
  const isWashTradeFail =
    isLowSinglePoolActivity && !isInstitutionalQuietPoolWithCleanJupiter;
  if (isThinTvlFail || isWashTradeFail) {
    const tvlText = tvl !== null ? formatCompactTvl(tvl) : "N/A";
    checks.push({
      id: "liquidity",
      status: "fail",
      critical: true,
      labelVi: "Thanh khoản & Wash-trade",
      labelEn: "Liquidity & Activity",
      detailVi: isThinTvlFail
        ? `Thanh khoản quá mỏng (TVL ${tvlText} < $10K)${txns24h !== null ? ` · ${txns24h.toLocaleString("en-US")} GD/24h` : ""}`
        : `Nghi vấn wash-trade / ít giao dịch thật (${txns24h} GD/24h < 30 · TVL ${tvlText})`,
      detailEn: isThinTvlFail
        ? `Critically thin liquidity (TVL ${tvlText} < $10K)${txns24h !== null ? ` · ${txns24h.toLocaleString("en-US")} txns/24h` : ""}`
        : `Possible wash-trade / thin activity (${txns24h} txns/24h < 30 · TVL ${tvlText})`,
    });
  } else if (
    isInstitutionalQuietPoolWithCleanJupiter ||
    (isInstitutionalOrBridged && hasLiveJupiterCleanRoute && tvl !== null && tvl < 10_000)
  ) {
    const tvlText = tvl !== null ? formatCompactTvl(tvl) : "N/A";
    checks.push({
      id: "liquidity",
      status: "warn",
      labelVi: "Thanh khoản & Wash-trade",
      labelEn: "Liquidity & Activity",
      detailVi: `Pool đơn lẻ ít giao dịch (${txns24h ?? 0} GD/24h · TVL ${tvlText}) — Jupiter định tuyến đa pool mượt (${effectiveSlippagePct.toFixed(2)}% trượt giá)`,
      detailEn: `Single pool has low 24h activity (${txns24h ?? 0} txns/24h · TVL ${tvlText}) — Jupiter routes cleanly across Solana liquidity (${effectiveSlippagePct.toFixed(2)}% impact)`,
    });
  } else if (
    isNativeSolanaLst &&
    tvl === null &&
    hasExplicitJupiterImpact &&
    effectiveSlippagePct < 0.5 &&
    input.noSellLiquidity !== true &&
    input.isHoneypot !== true
  ) {
    checks.push({
      id: "liquidity",
      status: "pass",
      labelVi: "Thanh khoản & Wash-trade",
      labelEn: "Liquidity & Activity",
      detailVi: `LST gốc Solana — thanh khoản đa pool & Stake Pool sâu qua Jupiter (trượt giá ${effectiveSlippagePct.toFixed(2)}%)`,
      detailEn: `Native Solana LST — deep multi-pool & Stake Pool liquidity via Jupiter (${effectiveSlippagePct.toFixed(2)}% impact)`,
    });
  } else if (tvl === null || tvl < 100_000) {
    const tvlText = tvl !== null ? formatCompactTvl(tvl) : "N/A";
    checks.push({
      id: "liquidity",
      status: "warn",
      labelVi: "Thanh khoản & Wash-trade",
      labelEn: "Liquidity & Activity",
      detailVi:
        tvl !== null
          ? `Thanh khoản trung bình (TVL ${tvlText} trong vùng $10K–$100K)${txns24h !== null ? ` · ${txns24h.toLocaleString("en-US")} GD/24h` : ""}`
          : isNativeSolanaLst
            ? "LST gốc Solana — chưa tải TVL pool đơn lẻ (kiểm tra báo giá Jupiter)"
            : "Chưa có dữ liệu thanh khoản (TVL) của pool",
      detailEn:
        tvl !== null
          ? `Moderate liquidity (TVL ${tvlText} in $10K–$100K range)${txns24h !== null ? ` · ${txns24h.toLocaleString("en-US")} txns/24h` : ""}`
          : isNativeSolanaLst
            ? "Native Solana LST — single-pool TVL unavailable (verify via Jupiter quote)"
            : "Pool TVL data unavailable",
    });
  } else {
    checks.push({
      id: "liquidity",
      status: "pass",
      labelVi: "Thanh khoản & Wash-trade",
      labelEn: "Liquidity & Activity",
      detailVi: `Thanh khoản sâu (TVL ${formatCompactTvl(tvl)}${txns24h !== null ? ` · ${txns24h.toLocaleString("en-US")} GD/24h` : ""})`,
      detailEn: `Deep liquidity (TVL ${formatCompactTvl(tvl)}${txns24h !== null ? ` · ${txns24h.toLocaleString("en-US")} txns/24h` : ""})`,
    });
  }

  // 6. Live Jupiter Slippage & Sellability (Trượt giá thật Jupiter)
  const slipText = `${effectiveSlippagePct.toFixed(2)}%`;
  const isEstimatedTvlFallback = !hasExplicitJupiterImpact && estimatedImpactFromTvl !== null;
  const slipLabelVi = isEstimatedTvlFallback
    ? "Ước tính trượt giá AMM"
    : "Trượt giá thật Jupiter";
  const slipLabelEn = isEstimatedTvlFallback
    ? "Estimated AMM Slippage"
    : "Live Jupiter Slippage";
  if (
    input.isHoneypot === true ||
    input.noSellLiquidity === true ||
    hasImpersonation ||
    effectiveSlippagePct >= 10
  ) {
    checks.push({
      id: "slippage",
      status: "fail",
      critical: true,
      labelVi: slipLabelVi,
      labelEn: slipLabelEn,
      detailVi:
        input.isHoneypot === true
          ? "Cảnh báo Honeypot — không thể bán thoát lệnh"
          : input.noSellLiquidity === true
            ? "Không có thanh khoản bán khả dụng trên Jupiter"
            : hasImpersonation
              ? `Token giả mạo (${slipText}) — từ chối định tuyến an toàn`
              : isEstimatedTvlFallback
                ? `Trượt giá ước tính theo TVL cực lớn (${slipText} ≥ 10% — chờ báo giá Jupiter)`
                : `Trượt giá Jupiter cực lớn (${slipText} ≥ 10%)`,
      detailEn:
        input.isHoneypot === true
          ? "Honeypot flagged — sell exits may fail"
          : input.noSellLiquidity === true
            ? "No executable sell liquidity on Jupiter"
            : hasImpersonation
              ? `Spoofed token (${slipText}) — unsafe execution route`
              : isEstimatedTvlFallback
                ? `Extreme AMM TVL-estimated impact (${slipText} ≥ 10% — awaiting Jupiter quote)`
                : `Extreme Jupiter price impact (${slipText} ≥ 10%)`,
    });
  } else if (!hasVerifiableImpact) {
    checks.push({
      id: "slippage",
      status: "warn",
      labelVi: "Trượt giá thật Jupiter",
      labelEn: "Live Jupiter Slippage",
      detailVi: "Chưa lấy được báo giá Jupiter — trượt giá thực chưa xác minh",
      detailEn: "Jupiter quote unavailable — live price impact unverified",
    });
  } else if (effectiveSlippagePct >= 1.5) {
    checks.push({
      id: "slippage",
      status: "warn",
      labelVi: slipLabelVi,
      labelEn: slipLabelEn,
      detailVi: isEstimatedTvlFallback
        ? `Ước tính theo TVL đáng kể (${slipText} trong vùng 1.5%–9.9% — chờ báo giá Jupiter)`
        : `Trượt giá đáng kể (${slipText} trong vùng 1.5%–9.9%)`,
      detailEn: isEstimatedTvlFallback
        ? `Elevated AMM TVL estimate (${slipText} in 1.5%–9.9% — awaiting Jupiter quote)`
        : `Elevated price impact (${slipText} in 1.5%–9.9% range)`,
    });
  } else {
    checks.push({
      id: "slippage",
      status: "pass",
      labelVi: slipLabelVi,
      labelEn: slipLabelEn,
      detailVi: isEstimatedTvlFallback
        ? `Ước tính theo TVL thấp (${slipText} < 1.5% — chờ báo giá Jupiter)`
        : `Trượt giá thấp (${slipText} < 1.5%)`,
      detailEn: isEstimatedTvlFallback
        ? `Low AMM TVL estimate (${slipText} < 1.5% — awaiting Jupiter quote)`
        : `Low price impact (${slipText} < 1.5%)`,
    });
  }

  // Pure 3-tier checklist derivation — 100% transparent, zero arbitrary /100 scoring
  const passedCount = checks.filter((c) => c.status === "pass").length;
  const warnCount = checks.filter((c) => c.status === "warn").length;
  const failedCount = checks.filter((c) => c.status === "fail").length;
  const level: PreTradeVerdictSummary["level"] =
    failedCount > 0 ? "danger" : warnCount > 0 ? "caution" : "safe";

  const tradeAmountUsd = Math.max(
    0,
    Number.isFinite(input.tradeAmountUsd ?? NaN) ? Number(input.tradeAmountUsd) : 1_000,
  );
  const stopLossPct = Math.max(
    0,
    Math.min(
      100,
      Number.isFinite(input.stopLossPct ?? NaN) ? Number(input.stopLossPct) : 20,
    ),
  );
  const slipFrac = Math.min(1, effectiveSlippagePct / 100);
  const transferFeeFrac = Math.min(1, feeBps / 10_000);
  const frictionFrac = Math.min(1, slipFrac + transferFeeFrac);
  const slFrac = stopLossPct / 100;
  const maxLossUsd = Number(
    (tradeAmountUsd * Math.min(1, frictionFrac + (1 - frictionFrac) * slFrac)).toFixed(2),
  );

  return {
    level,
    passedCount,
    warnCount,
    failedCount,
    totalCount: checks.length,
    checks,
    effectiveSlippagePct: Number(effectiveSlippagePct.toFixed(4)),
    maxLossUsd,
  };
}

export function evaluateUnifiedSolanaRisk(
  onChain: SolanaMintOnChainIntel,
  coingecko: TokenSafetyIntel,
  options?: { jupiterImpactPct?: number | null },
): UnifiedSolanaRiskSummary {
  const alerts: SolanaCriticalAlert[] = [];
  const cleanMint = (onChain.mint || coingecko.mint || "").trim();
  const looksLikeRealMint = cleanMint.length >= 32;
  const isNativeSolMint = cleanMint === SOL_MINT;
  const impersonation = detectTokenImpersonation(coingecko.symbol, cleanMint);
  const hasImpersonation = impersonation.isHomograph || impersonation.isFakeCanonical;

  const isRegulatedStableOrRwa =
    !hasImpersonation &&
    coingecko.isHoneypot !== true &&
    looksLikeRealMint &&
    REGULATED_STABLE_AND_RWA_MINTS.has(cleanMint);
  const isRegulatedCustodyFreeze =
    !hasImpersonation &&
    coingecko.isHoneypot !== true &&
    looksLikeRealMint &&
    REGULATED_CUSTODY_FREEZE_MINTS.has(cleanMint);
  const isNativeSolanaLst =
    !hasImpersonation &&
    coingecko.isHoneypot !== true &&
    looksLikeRealMint &&
    NATIVE_SOLANA_LST_MINTS.has(cleanMint);
  const isTrustedBridgedOrLst =
    !hasImpersonation &&
    coingecko.isHoneypot !== true &&
    looksLikeRealMint &&
    TRUSTED_BRIDGED_AND_LST_MINTS.has(cleanMint);
  const isInstitutionalOrBridged = isRegulatedStableOrRwa || isTrustedBridgedOrLst;
  const isMajorEcosystemOrInstitutional =
    !hasImpersonation &&
    coingecko.isHoneypot !== true &&
    looksLikeRealMint &&
    (isNativeSolMint ||
      isInstitutionalOrBridged ||
      MAJOR_ECOSYSTEM_MINTS.has(cleanMint));

  if (hasImpersonation) {
    alerts.push({
      level: "danger",
      title: "Token Impersonation Detected",
      detail:
        impersonation.reasonEn ||
        `Impersonates canonical ${impersonation.normalizedSymbol} with a non-canonical mint.`,
    });
  }

  // 1. Token program & Token-2022 extensions
  if (onChain.ok) {
    if (onChain.tokenProgram === "spl-token") {
      alerts.push({
        level: "ok",
        title: "Standard SPL Token Program",
        detail:
          "Classic SPL Token bytecode (Tokenkeg…) — no Token-2022 transfer fees, hooks, or permanent delegates.",
      });
    } else if (onChain.tokenProgram === "token-2022") {
      const extCount = onChain.extensions.extensionNames.length;
      alerts.push({
        level: extCount > 0 ? "warn" : "ok",
        title: `Token-2022 Program (${extCount} extension${extCount === 1 ? "" : "s"})`,
        detail:
          extCount > 0
            ? `Active mint extensions: ${onChain.extensions.extensionNames.join(", ")}.`
            : "Token-2022 mint with no active transfer extensions detected.",
      });
    }

    const ext = onChain.extensions;
    if (ext.permanentDelegate) {
      alerts.push({
        level: isRegulatedStableOrRwa ? "warn" : "danger",
        title: isRegulatedStableOrRwa
          ? "Regulated RWA Permanent Delegate"
          : "Token-2022 Permanent Delegate Active",
        detail: isRegulatedStableOrRwa
          ? `Delegate ${shortAddress(ext.permanentDelegate)} is enabled for regulated RWA compliance custody (custody risk, not an unverified rug pull).`
          : `Delegate ${shortAddress(ext.permanentDelegate)} can transfer or burn tokens from any holder wallet without approval.`,
      });
    }

    if (ext.transferFeeConfig) {
      const feeBps = ext.transferFeeConfig.transferFeeBasisPoints;
      if (feeBps > 0) {
        const feePct = (feeBps / 100).toFixed(2);
        alerts.push({
          level: feeBps >= 500 ? "danger" : "warn",
          title: `Token-2022 Transfer Fee (${feePct}%)`,
          detail: `Every on-chain transfer/swap withholds ${feeBps} bps (max fee raw ${ext.transferFeeConfig.maximumFee}), adding hidden slippage and draining LP fee yield.`,
        });
      } else if (ext.transferFeeConfig.configAuthority) {
        alerts.push({
          level: "warn",
          title: "Configurable Transfer Fee (0 bps currently)",
          detail: `Fee authority ${shortAddress(ext.transferFeeConfig.configAuthority)} can activate a protocol-level transfer tax in future epochs.`,
        });
      }
    }

    if (ext.transferHook) {
      if (ext.transferHook.programId) {
        alerts.push({
          level: isRegulatedStableOrRwa ? "warn" : "danger",
          title: isRegulatedStableOrRwa
            ? "Regulated RWA Transfer Hook"
            : "Active Token-2022 Transfer Hook",
          detail: isRegulatedStableOrRwa
            ? `Regulated issuer compliance hook ${shortAddress(ext.transferHook.programId)} executes on transfer (standard for regulated RWA/stablecoins).`
            : `Custom hook program ${shortAddress(ext.transferHook.programId)} executes on every transfer — can enforce whitelists or block sells.`,
        });
      } else if (ext.transferHook.authority) {
        alerts.push({
          level: "warn",
          title: "Transfer Hook Authority Retained",
          detail: `No hook program is currently attached, but authority ${shortAddress(ext.transferHook.authority)} can set one later.`,
        });
      }
    }

    if (ext.defaultAccountState?.toLowerCase() === "frozen") {
      alerts.push({
        level: "danger",
        title: "Default Account State: Frozen",
        detail:
          "Newly created token accounts start frozen until explicitly thawed by the freeze authority.",
      });
    }

    if (ext.pausableConfig?.paused) {
      alerts.push({
        level: "danger",
        title: "Token-2022 Transfers Paused",
        detail: `Mint is currently paused via PausableConfig (${shortAddress(ext.pausableConfig.authority)}).`,
      });
    }

    if (ext.mintCloseAuthority) {
      alerts.push({
        level: "warn",
        title: "Mint Close Authority Set",
        detail: `Authority ${shortAddress(ext.mintCloseAuthority)} can close the mint account if supply reaches zero.`,
      });
    }
  } else {
    alerts.push({
      level: "warn",
      title: "Solana Mainnet RPC Unavailable",
      detail:
        onChain.error ||
        "Could not parse live mint bytecode; relying on CoinGecko on-chain intelligence.",
    });
  }

  // 2. Honeypot check (CoinGecko scanner)
  if (coingecko.isHoneypot === true) {
    alerts.push({
      level: "danger",
      title: "Honeypot Warning Triggered",
      detail:
        "CoinGecko on-chain security scanner flagged this token as a potential honeypot (sells may fail).",
    });
  }

  // 3. Mint & Freeze Authorities (authoritative on-chain RPC first, fallback to CoinGecko)
  const effectiveMintAuth = onChain.ok
    ? onChain.mintAuthority
    : isCoinGeckoAuthorityActive(coingecko.mintAuthority)
      ? coingecko.mintAuthority
      : null;

  if (effectiveMintAuth && !isNativeSolMint) {
    if (isNativeSolanaLst) {
      alerts.push({
        level: "ok",
        title: "Mint Authority: Native Solana Stake Pool PDA",
        detail: `Programmatic Stake Pool PDA (${shortAddress(effectiveMintAuth)}) mints/burns strictly against staked SOL on-chain (non-custodial).`,
      });
    } else {
      alerts.push({
        level: isInstitutionalOrBridged ? "warn" : "danger",
        title: isInstitutionalOrBridged
          ? "Mint Authority Active (Bridged / Institutional)"
          : "Mint Authority Active",
        detail: isInstitutionalOrBridged
          ? `Authority ${shortAddress(effectiveMintAuth)} manages bridged/institutional mint & burn (custody/bridge risk, not a liquidity rug).`
          : `Authority ${shortAddress(effectiveMintAuth)} can mint unlimited token supply and dilute holders.`,
      });
    }
  } else {
    alerts.push({
      level: "ok",
      title: "Mint Authority Revoked",
      detail: "Token supply is fixed on-chain — no arbitrary minting possible.",
    });
  }

  const effectiveFreezeAuth = onChain.ok
    ? onChain.freezeAuthority
    : isCoinGeckoAuthorityActive(coingecko.freezeAuthority)
      ? coingecko.freezeAuthority
      : null;

  if (effectiveFreezeAuth && !isNativeSolMint) {
    alerts.push({
      level: isRegulatedCustodyFreeze ? "warn" : "danger",
      title: isRegulatedCustodyFreeze
        ? "Freeze Authority Active (Regulated Custody / Stablecoin / RWA)"
        : "Freeze Authority Active",
      detail: isRegulatedCustodyFreeze
        ? `Authority ${shortAddress(effectiveFreezeAuth)} is required for regulated institutional custody (Stablecoin/RWA/cbBTC).`
        : `Authority ${shortAddress(effectiveFreezeAuth)} can freeze holder accounts and block exits or LP withdrawals.`,
    });
  } else {
    alerts.push({
      level: "ok",
      title: "Freeze Authority Disabled",
      detail: "Holder wallets cannot be arbitrarily frozen at the mint level.",
    });
  }

  // 4. Top-10 Holder Concentration (prefer exact on-chain RPC, fallback to CoinGecko)
  const top10Pct =
    onChain.top10SupplyPct !== null
      ? onChain.top10SupplyPct
      : coingecko.top10HolderPct;
  const top10Source =
    onChain.top10SupplyPct !== null ? "Solana RPC" : "CoinGecko";

  if (isNativeSolMint) {
    alerts.push({
      level: "ok",
      title: `Native wSOL DeFi Liquidity Vaults${top10Pct !== null ? ` (${top10Pct.toFixed(1)}%)` : ""}`,
      detail:
        "Largest wSOL token accounts represent Solana DeFi protocol pools and liquidity vaults, not single-holder concentration.",
    });
  } else if (top10Pct !== null) {
    if (top10Pct >= 80) {
      alerts.push({
        level: isMajorEcosystemOrInstitutional ? "warn" : "danger",
        title: `Concentrated Supply: Top-10 Hold ${top10Pct.toFixed(1)}%`,
        detail: isMajorEcosystemOrInstitutional
          ? `Top 10 accounts hold ${top10Pct.toFixed(1)}% (${top10Source}) — primarily exchange, bridge, or custody vaults.`
          : `Top 10 accounts control ${top10Pct.toFixed(1)}% of circulating supply (${top10Source}) — severe rug/dump risk.`,
      });
    } else if (top10Pct >= 40) {
      alerts.push({
        level: "warn",
        title: `Elevated Concentration: Top-10 Hold ${top10Pct.toFixed(1)}%`,
        detail: `Top 10 accounts hold ${top10Pct.toFixed(1)}% of circulating supply (${top10Source}).`,
      });
    } else {
      alerts.push({
        level: "ok",
        title: `Well-Distributed Supply (Top-10: ${top10Pct.toFixed(1)}%)`,
        detail: `Healthy holder dispersion across wallets (${top10Source}).`,
      });
    }
  }

  const jupImpact = options?.jupiterImpactPct;
  if (jupImpact !== null && jupImpact !== undefined && Number.isFinite(jupImpact) && jupImpact >= 10) {
    alerts.push({
      level: "danger",
      title: `Extreme Jupiter Slippage (${jupImpact.toFixed(2)}%)`,
      detail: `Live Jupiter swap quote indicates ${jupImpact.toFixed(2)}% price impact — severe liquidity trap or unroutable market.`,
    });
  } else if (jupImpact !== null && jupImpact !== undefined && Number.isFinite(jupImpact) && jupImpact >= 1.5) {
    alerts.push({
      level: "warn",
      title: `Elevated Jupiter Slippage (${jupImpact.toFixed(2)}%)`,
      detail: `Live Jupiter swap quote indicates ${jupImpact.toFixed(2)}% price impact — consider splitting order size.`,
    });
  }

  // 5. Anomalous Trades
  if (coingecko.anomalousTradesCount > 0) {
    alerts.push({
      level: "warn",
      title: `${coingecko.anomalousTradesCount} Anomalous Swap${coingecko.anomalousTradesCount === 1 ? "" : "s"} in Recent Tape`,
      detail:
        "Recent pool trades triggered anomaly flags (possible wash volume or MEV sandwich extraction).",
    });
  }

  const severityRank: Record<SolanaCriticalAlert["level"], number> = {
    danger: 0,
    warn: 1,
    ok: 2,
  };
  alerts.sort((a, b) => severityRank[a.level] - severityRank[b.level]);

  const dangerCount = alerts.filter((a) => a.level === "danger").length;
  const warnCount = alerts.filter((a) => a.level === "warn").length;
  const verdict: UnifiedSolanaRiskSummary["verdict"] =
    coingecko.isHoneypot === true || hasImpersonation || dangerCount > 0
      ? "High Risk"
      : warnCount > 0
        ? "Caution"
        : "Clean";
  // Internal-only ordering hint derived strictly from verdict tier (never shown as /100 in UI)
  const riskScore = verdict === "High Risk" ? 20 : verdict === "Caution" ? 65 : 100;

  return {
    riskScore,
    verdict,
    criticalAlerts: alerts,
  };
}
