import type { TokenSafetyIntel } from "./types";

export const TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM_ID = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const SOL_MINT = "So11111111111111111111111111111111111111112";

const DEFAULT_SOLANA_RPC_URL = "https://api.mainnet-beta.solana.com";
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
  [SOL_MINT]: 9,
  J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn: 9, // JitoSOL
  mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So: 9, // mSOL
  cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij: 8, // cbBTC
  "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs": 8, // WETH
  JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN: 6, // JUP
  "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo": 6, // PYUSD
  EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm: 6, // WIF
  DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263: 5, // BONK
  Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh: 8, // NVDAx
  "5GgRAEmv8ZxF2PR5hY72Qs5x1bnQ6UK2RbTPoqJ3wSwW": 6, // PAXG (Token-2022, 6 decimals on-chain)
  C6oFsE8nXRDThzrMEQ5SxaNFGKoyyfWDDVPw37JKvPTe: 8, // PAXG Wormhole
  "27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4": 6, // JLP
};

function getSolanaRpcUrl(): string {
  const envUrl = process.env.SOLANA_RPC_URL?.trim();
  return envUrl || DEFAULT_SOLANA_RPC_URL;
}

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

export async function fetchSolanaMintOnChainIntel(
  mint: string
): Promise<SolanaMintOnChainIntel> {
  const cleanMint = mint.trim();
  const cached = onChainCache.get(cleanMint);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.data;
  }

  const rpcUrl = getSolanaRpcUrl();
  const rpcHost = getSanitizedHost(rpcUrl);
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

  const [accountRes, largestRes] = await Promise.all([
    solanaRpcCall<RawParsedMintAccount>(rpcUrl, "getAccountInfo", [
      cleanMint,
      { encoding: "jsonParsed" },
    ]),
    solanaRpcCall<RawLargestAccountEntry[]>(rpcUrl, "getTokenLargestAccounts", [
      cleanMint,
    ]),
  ]);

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
    onChainCache.set(cleanMint, {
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
  const effectiveDepth = Math.max(poolReserveUsd * 0.42, 2_500);
  const feePct = Math.max(0, feeBps) / 100;
  const priceImpactPct = (safeSize / (effectiveDepth + safeSize)) * 100;
  return Number(Math.min(65, priceImpactPct + feePct).toFixed(4));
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
    jupiterRawQuoteCache.set(cacheKey, {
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
  const inputDecimals =
    resolveKnownDecimals(inputMint, params.inputDecimals) ?? 6;
  const outputDecimals =
    resolveKnownDecimals(outputMint, params.outputDecimals) ?? 6;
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
  if (
    explicitDecimals !== undefined &&
    Number.isFinite(explicitDecimals) &&
    explicitDecimals >= 0 &&
    explicitDecimals <= 18
  ) {
    return Math.round(explicitDecimals);
  }
  const cachedOnChain = onChainCache.get(outputMint);
  if (cachedOnChain?.data.decimals !== null && cachedOnChain?.data.decimals !== undefined) {
    return cachedOnChain.data.decimals;
  }
  return KNOWN_MINT_DECIMALS[outputMint] ?? null;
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

    jupiterBundleCache.set(bundleKey, {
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

    jupiterBundleCache.set(bundleKey, {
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
};

export function normalizeConfusableSymbol(raw: string): string {
  if (typeof raw !== "string") return "";
  const nfkc = raw.normalize("NFKC");
  let mapped = "";
  for (const ch of nfkc) {
    mapped += HOMOGLYPH_MAP[ch] ?? ch;
  }
  return mapped.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export const CANONICAL_SOLANA_MINTS: Readonly<Record<string, ReadonlySet<string>>> = {
  SOL: new Set([SOL_MINT]),
  WSOL: new Set([SOL_MINT]),
  USDC: new Set([USDC_MINT]),
  USDT: new Set(["Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB"]),
  CBBTC: new Set(["cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij"]),
  WBTC: new Set([
    "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh",
    "9n4nbM75f5Ui33ZbPYXn59EwSgE8CGsHtAeTH5YFeJ9E",
  ]),
  WETH: new Set(["7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs"]),
  JUP: new Set(["JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN"]),
  PYUSD: new Set(["2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo"]),
  PAXG: new Set([
    "C6oFsE8nXRDThzrMEQ5SxaNFGKoyyfWDDVPw37JKvPTe",
    "5GgRAEmv8ZxF2PR5hY72Qs5x1bnQ6UK2RbTPoqJ3wSwW",
  ]),
  NVDAX: new Set(["Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh"]),
  BONK: new Set(["DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263"]),
  WIF: new Set(["EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm"]),
  RAY: new Set(["4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R"]),
  ORCA: new Set(["orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE"]),
  JTO: new Set(["jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL"]),
  PYTH: new Set(["HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3"]),
  JITOSOL: new Set(["J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn"]),
  MSOL: new Set(["mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So"]),
  JLP: new Set(["27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4"]),
};

export const REGULATED_RWA_MINTS: ReadonlySet<string> = new Set([
  "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh", // NVDAx
  "5GgRAEmv8ZxF2PR5hY72Qs5x1bnQ6UK2RbTPoqJ3wSwW", // PAXG (Token-2022)
  "C6oFsE8nXRDThzrMEQ5SxaNFGKoyyfWDDVPw37JKvPTe", // PAXG (Wormhole)
  "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo", // PYUSD
  "XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB", // TSLAx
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
  let hasConfusableChar = false;
  for (const ch of nfkc) {
    if (Object.prototype.hasOwnProperty.call(HOMOGLYPH_MAP, ch)) {
      hasConfusableChar = true;
      break;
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
  id: "mint" | "freeze" | "token2022" | "top10" | "slippage_tvl";
  status: "pass" | "warn" | "fail";
  critical?: boolean;
  labelVi: string;
  labelEn: string;
  detailVi: string;
  detailEn: string;
}

export interface PreTradeVerdictSummary {
  level: "safe" | "caution" | "danger";
  score: number; // 0..100
  passedCount: number;
  warnCount: number; // strictly status === "warn"
  failedCount: number; // strictly status === "fail"
  totalCount: number; // 5
  checks: PreTradeCheckItem[];
  effectiveSlippagePct: number;
  maxLossUsd: number; // reflects BOTH price drop AND real slippage!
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
  top10Pct?: number | null;
  tvlUsd?: number | null;
  jupiterImpactPct?: number | null;
  tradeAmountUsd?: number;
  stopLossPct?: number; // default 20
}): PreTradeVerdictSummary {
  const cleanMint = input.baseMint?.trim() ?? "";
  const isNativeSol = cleanMint === SOL_MINT;
  const isRegulatedRwa = cleanMint.length > 0 && REGULATED_RWA_MINTS.has(cleanMint);
  const impersonation = detectTokenImpersonation(input.baseSymbol, cleanMint);
  const hasImpersonation = impersonation.isHomograph || impersonation.isFakeCanonical;
  const checks: PreTradeCheckItem[] = [];
  let rawScore = 100;

  // 1. Mint Authority
  if (isNativeSol || input.mintAuthorityActive === false) {
    checks.push({
      id: "mint",
      status: "pass",
      labelVi: "Quyền phát hành (Mint)",
      labelEn: "Mint Authority",
      detailVi: isNativeSol ? "SOL gốc (Native Wrapped SOL)" : "Đã hủy vĩnh viễn",
      detailEn: isNativeSol ? "Native Wrapped SOL" : "Revoked on-chain",
    });
  } else if (input.mintAuthorityActive === true) {
    rawScore -= 15;
    checks.push({
      id: "mint",
      status: "fail",
      labelVi: "Quyền phát hành (Mint)",
      labelEn: "Mint Authority",
      detailVi: "Đang bật — có thể in thêm nguồn cung",
      detailEn: "Active — supply can be inflated",
    });
  } else {
    rawScore -= 6;
    checks.push({
      id: "mint",
      status: "warn",
      labelVi: "Quyền phát hành (Mint)",
      labelEn: "Mint Authority",
      detailVi: "Chưa xác minh được từ Solana RPC",
      detailEn: "Unverified via Solana RPC",
    });
  }

  // 2. Freeze Authority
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
    rawScore -= 15;
    checks.push({
      id: "freeze",
      status: "fail",
      labelVi: "Quyền đóng băng (Freeze)",
      labelEn: "Freeze Authority",
      detailVi: "Đang bật — có thể khóa lệnh bán/rút",
      detailEn: "Active — holder accounts can be frozen",
    });
  } else {
    rawScore -= 6;
    checks.push({
      id: "freeze",
      status: "warn",
      labelVi: "Quyền đóng băng (Freeze)",
      labelEn: "Freeze Authority",
      detailVi: "Chưa xác minh được từ Solana RPC",
      detailEn: "Unverified via Solana RPC",
    });
  }

  // 3. Token-2022 Extensions & Canonical Mint Authenticity
  const feeBps = Math.max(
    0,
    Number.isFinite(input.transferFeeBps ?? NaN) ? Number(input.transferFeeBps) : 0,
  );
  const feePctStr = (feeBps / 100).toFixed(2);
  if (hasImpersonation) {
    rawScore -= 60;
    checks.push({
      id: "token2022",
      status: "fail",
      critical: true,
      labelVi: "Xác thực hợp đồng & Mint",
      labelEn: "Contract & Mint Authenticity",
      detailVi:
        impersonation.reasonVi ??
        `Token giả mạo ký hiệu ${impersonation.normalizedSymbol} với mint không chính chủ`,
      detailEn:
        impersonation.reasonEn ??
        `Impersonates canonical ${impersonation.normalizedSymbol} with a non-canonical mint`,
    });
  } else if (input.hasPermanentDelegate || feeBps > 300) {
    rawScore -= 45;
    const reasonVi = input.hasPermanentDelegate
      ? isRegulatedRwa
        ? "Token-2022 RWA có PermanentDelegate (quyền thu hồi tuân thủ — rủi ro tập trung cao)"
        : "Token-2022 có PermanentDelegate (có thể thu hồi token)"
      : `Thuế chuyển Token-2022 rất cao (${feePctStr}%)`;
    const reasonEn = input.hasPermanentDelegate
      ? isRegulatedRwa
        ? "Regulated RWA Token-2022 PermanentDelegate (compliance clawback — high custody risk)"
        : "Token-2022 PermanentDelegate active (can claw back tokens)"
      : `Excessive Token-2022 transfer tax (${feePctStr}%)`;
    checks.push({
      id: "token2022",
      status: "fail",
      critical: true,
      labelVi: "Hợp đồng Token-2022",
      labelEn: "Token-2022 Contract",
      detailVi: reasonVi,
      detailEn: reasonEn,
    });
  } else if (feeBps > 100) {
    rawScore -= 12;
    checks.push({
      id: "token2022",
      status: "warn",
      labelVi: "Hợp đồng Token-2022",
      labelEn: "Token-2022 Contract",
      detailVi: `Phí chuyển Token-2022 ${feePctStr}%`,
      detailEn: `Token-2022 transfer fee ${feePctStr}%`,
    });
  } else {
    checks.push({
      id: "token2022",
      status: "pass",
      labelVi: "Hợp đồng Token-2022",
      labelEn: "Token-2022 Contract",
      detailVi: input.isToken2022
        ? feeBps > 0
          ? `Token-2022 phí thấp (${feePctStr}%), không PermanentDelegate`
          : "Token-2022 sạch, không thuế/delegate"
        : "SPL chuẩn — không extension rủi ro",
      detailEn: input.isToken2022
        ? feeBps > 0
          ? `Token-2022 low fee (${feePctStr}%), no PermanentDelegate`
          : "Clean Token-2022, no fee/delegate"
        : "Standard SPL — no risky extensions",
    });
  }

  // 4. Top-10 Holder Concentration (exempt Native wSOL whose SPL accounts are DeFi protocol vaults)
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
    rawScore -= 8;
    checks.push({
      id: "top10",
      status: "warn",
      labelVi: "Tập trung Top 10 ví",
      labelEn: "Top-10 Concentration",
      detailVi: "Chưa có dữ liệu phân bổ Top 10",
      detailEn: "Top-10 holder share unavailable",
    });
  } else if (top10 >= 80) {
    rawScore -= 45;
    checks.push({
      id: "top10",
      status: "fail",
      critical: true,
      labelVi: "Tập trung Top 10 ví",
      labelEn: "Top-10 Concentration",
      detailVi: `Rủi ro xả cực cao — Top 10 nắm ${top10.toFixed(1)}% nguồn cung`,
      detailEn: `Extreme concentration — Top 10 hold ${top10.toFixed(1)}% of supply`,
    });
  } else if (top10 >= 50) {
    rawScore -= 12;
    checks.push({
      id: "top10",
      status: "warn",
      labelVi: "Tập trung Top 10 ví",
      labelEn: "Top-10 Concentration",
      detailVi: `Tập trung cao (${top10.toFixed(1)}% nguồn cung)`,
      detailEn: `Elevated concentration (${top10.toFixed(1)}% of supply)`,
    });
  } else {
    checks.push({
      id: "top10",
      status: "pass",
      labelVi: "Tập trung Top 10 ví",
      labelEn: "Top-10 Concentration",
      detailVi: `Phân tán tốt (${top10.toFixed(1)}% < 50%)`,
      detailEn: `Well distributed (${top10.toFixed(1)}% < 50%)`,
    });
  }

  // 5. Slippage & Pool TVL
  const effectiveSlippagePct = Math.max(
    0,
    Math.min(
      99.99,
      Number.isFinite(input.jupiterImpactPct ?? NaN)
        ? Number(input.jupiterImpactPct)
        : 0,
    ),
  );
  const hasTvl =
    input.tvlUsd !== null &&
    input.tvlUsd !== undefined &&
    Number.isFinite(input.tvlUsd);
  const tvl = hasTvl ? Math.max(0, Number(input.tvlUsd)) : null;

  if (effectiveSlippagePct >= 10 || (tvl !== null && tvl < 25_000)) {
    rawScore -= 50;
    const slipText = `${effectiveSlippagePct.toFixed(2)}%`;
    const tvlText = tvl !== null ? formatCompactTvl(tvl) : "N/A";
    checks.push({
      id: "slippage_tvl",
      status: "fail",
      critical: true,
      labelVi: "Trượt giá & Thanh khoản",
      labelEn: "Slippage & Liquidity",
      detailVi:
        effectiveSlippagePct >= 10
          ? `Trượt giá Jupiter cực lớn (${slipText}) · TVL ${tvlText}`
          : `Thanh khoản quá mỏng (TVL ${tvlText}) · trượt giá ${slipText}`,
      detailEn:
        effectiveSlippagePct >= 10
          ? `Extreme Jupiter slippage (${slipText}) · TVL ${tvlText}`
          : `Critically thin liquidity (TVL ${tvlText}) · impact ${slipText}`,
    });
  } else if (effectiveSlippagePct >= 2 || tvl === null || tvl < 100_000) {
    rawScore -= 15;
    const slipText = `${effectiveSlippagePct.toFixed(2)}%`;
    const tvlText = tvl !== null ? formatCompactTvl(tvl) : "N/A";
    checks.push({
      id: "slippage_tvl",
      status: "warn",
      labelVi: "Trượt giá & Thanh khoản",
      labelEn: "Slippage & Liquidity",
      detailVi: `Trượt giá ${slipText} · TVL ${tvlText}`,
      detailEn: `Impact ${slipText} · TVL ${tvlText}`,
    });
  } else {
    checks.push({
      id: "slippage_tvl",
      status: "pass",
      labelVi: "Trượt giá & Thanh khoản",
      labelEn: "Slippage & Liquidity",
      detailVi: `Trượt giá ${effectiveSlippagePct.toFixed(2)}% · TVL ${formatCompactTvl(tvl)}`,
      detailEn: `Impact ${effectiveSlippagePct.toFixed(2)}% · TVL ${formatCompactTvl(tvl)}`,
    });
  }

  const hasCriticalFail =
    hasImpersonation || checks.some((c) => c.critical && c.status === "fail");
  let score = Math.max(0, Math.min(100, Math.round(rawScore)));
  if (hasImpersonation) {
    score = Math.min(score, 15);
  } else if (hasCriticalFail) {
    score = Math.min(score, 25);
  }

  const passedCount = checks.filter((c) => c.status === "pass").length;
  const warnCount = checks.filter((c) => c.status === "warn").length;
  const failedCount = checks.filter((c) => c.status === "fail").length;
  const level: PreTradeVerdictSummary["level"] =
    hasCriticalFail || score < 50
      ? "danger"
      : score >= 75 && failedCount === 0 && warnCount === 0
        ? "safe"
        : "caution";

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
  const slFrac = stopLossPct / 100;
  const maxLossUsd = Number(
    (tradeAmountUsd * Math.min(1, slipFrac + (1 - slipFrac) * slFrac)).toFixed(2),
  );

  return {
    level,
    score,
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
  let score = 100;
  const alerts: SolanaCriticalAlert[] = [];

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
      score -= 24;
      alerts.push({
        level: "danger",
        title: "Token-2022 Permanent Delegate Active",
        detail: `Delegate ${shortAddress(ext.permanentDelegate)} can transfer or burn tokens from any holder wallet without approval (common on regulated RWAs like NVDAx/PYUSD; high rug risk on untrusted tokens).`,
      });
    }

    if (ext.transferFeeConfig) {
      const feeBps = ext.transferFeeConfig.transferFeeBasisPoints;
      if (feeBps > 0) {
        const feePct = (feeBps / 100).toFixed(2);
        score -= feeBps >= 500 ? 25 : 12;
        alerts.push({
          level: feeBps >= 500 ? "danger" : "warn",
          title: `Token-2022 Transfer Fee (${feePct}%)`,
          detail: `Every on-chain transfer/swap withholds ${feeBps} bps (max fee raw ${ext.transferFeeConfig.maximumFee}), adding hidden slippage and draining LP fee yield.`,
        });
      } else if (ext.transferFeeConfig.configAuthority) {
        score -= 5;
        alerts.push({
          level: "warn",
          title: "Configurable Transfer Fee (0 bps currently)",
          detail: `Fee authority ${shortAddress(ext.transferFeeConfig.configAuthority)} can activate a protocol-level transfer tax in future epochs.`,
        });
      }
    }

    if (ext.transferHook) {
      if (ext.transferHook.programId) {
        score -= 18;
        alerts.push({
          level: "danger",
          title: "Active Token-2022 Transfer Hook",
          detail: `Custom hook program ${shortAddress(ext.transferHook.programId)} executes on every transfer — can enforce whitelists or block sells.`,
        });
      } else if (ext.transferHook.authority) {
        score -= 6;
        alerts.push({
          level: "warn",
          title: "Transfer Hook Authority Retained",
          detail: `No hook program is currently attached, but authority ${shortAddress(ext.transferHook.authority)} can set one later.`,
        });
      }
    }

    if (ext.defaultAccountState?.toLowerCase() === "frozen") {
      score -= 20;
      alerts.push({
        level: "danger",
        title: "Default Account State: Frozen",
        detail:
          "Newly created token accounts start frozen until explicitly thawed by the freeze authority.",
      });
    }

    if (ext.pausableConfig?.paused) {
      score -= 25;
      alerts.push({
        level: "danger",
        title: "Token-2022 Transfers Paused",
        detail: `Mint is currently paused via PausableConfig (${shortAddress(ext.pausableConfig.authority)}).`,
      });
    }

    if (ext.mintCloseAuthority) {
      score -= 3;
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
    score -= 45;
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

  if (effectiveMintAuth) {
    score -= 15;
    alerts.push({
      level: "warn",
      title: "Mint Authority Active",
      detail: `Authority ${shortAddress(effectiveMintAuth)} can mint new token supply and dilute existing holders.`,
    });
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

  if (effectiveFreezeAuth) {
    score -= 18;
    alerts.push({
      level: "danger",
      title: "Freeze Authority Active",
      detail: `Authority ${shortAddress(effectiveFreezeAuth)} can freeze holder accounts and block exits or LP withdrawals.`,
    });
  } else {
    alerts.push({
      level: "ok",
      title: "Freeze Authority Disabled",
      detail: "Holder wallets cannot be arbitrarily frozen at the mint level.",
    });
  }

  // 4. Top-10 Holder Concentration (prefer exact on-chain RPC, fallback to CoinGecko)
  const isNativeSolMint = onChain.mint?.trim() === SOL_MINT;
  const top10Pct =
    onChain.top10SupplyPct !== null
      ? onChain.top10SupplyPct
      : coingecko.top10HolderPct;
  const top10Source =
    onChain.top10SupplyPct !== null ? "Solana RPC" : "CoinGecko";

  let hardRiskCap = false;

  if (isNativeSolMint) {
    alerts.push({
      level: "ok",
      title: `Native wSOL DeFi Liquidity Vaults${top10Pct !== null ? ` (${top10Pct.toFixed(1)}%)` : ""}`,
      detail:
        "Largest wSOL token accounts represent Solana DeFi protocol pools and liquidity vaults, not single-holder concentration.",
    });
  } else if (top10Pct !== null) {
    if (top10Pct >= 80) {
      score -= 45;
      hardRiskCap = true;
      alerts.push({
        level: "danger",
        title: `Extreme Supply Concentration: Top-10 Hold ${top10Pct.toFixed(1)}%`,
        detail: `Top 10 accounts control ${top10Pct.toFixed(1)}% of circulating supply (${top10Source}) — severe rug/dump risk.`,
      });
    } else if (top10Pct > 50) {
      const severe = top10Pct >= 75;
      score -= severe ? 22 : 14;
      alerts.push({
        level: severe ? "danger" : "warn",
        title: `Concentrated Supply: Top-10 Hold ${top10Pct.toFixed(1)}%`,
        detail: `Top 10 accounts control ${top10Pct.toFixed(1)}% of circulating supply (${top10Source}), elevating whale dump & governance risk.`,
      });
    } else if (top10Pct >= 30) {
      score -= 5;
      alerts.push({
        level: "warn",
        title: `Moderate Concentration: Top-10 Hold ${top10Pct.toFixed(1)}%`,
        detail: `Top 10 accounts hold ${top10Pct.toFixed(1)}% of total supply (${top10Source}).`,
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
    score -= 50;
    hardRiskCap = true;
    alerts.push({
      level: "danger",
      title: `Extreme Jupiter Slippage (${jupImpact.toFixed(2)}%)`,
      detail: `Live Jupiter swap quote indicates ${jupImpact.toFixed(2)}% price impact — severe liquidity trap or unroutable market.`,
    });
  }

  // 5. Anomalous Trades & GeckoTerminal Score
  if (coingecko.anomalousTradesCount > 0) {
    score -= Math.min(15, coingecko.anomalousTradesCount * 5);
    alerts.push({
      level: "warn",
      title: `${coingecko.anomalousTradesCount} Anomalous Swap${coingecko.anomalousTradesCount === 1 ? "" : "s"} in Recent Tape`,
      detail:
        "Recent pool trades triggered anomaly flags (possible wash volume or MEV sandwich extraction).",
    });
  }

  if (coingecko.gtScore !== null) {
    if (coingecko.gtScore < 45) {
      score -= 12;
      alerts.push({
        level: "warn",
        title: `Low GeckoTerminal Score (${coingecko.gtScore}/100)`,
        detail:
          "Token liquidity, age, or metadata scored below institutional trust standards.",
      });
    } else if (coingecko.gtScore >= 75) {
      alerts.push({
        level: "ok",
        title: `Strong GeckoTerminal Trust Score (${coingecko.gtScore}/100)`,
        detail: "Verified pool activity, market depth, and metadata profile.",
      });
    }
  }

  const clampedScore = Math.max(0, Math.min(100, Math.round(score)));
  const riskScore = hardRiskCap ? Math.min(clampedScore, 25) : clampedScore;
  const severityRank: Record<SolanaCriticalAlert["level"], number> = {
    danger: 0,
    warn: 1,
    ok: 2,
  };
  alerts.sort((a, b) => severityRank[a.level] - severityRank[b.level]);

  const verdict: UnifiedSolanaRiskSummary["verdict"] =
    coingecko.isHoneypot === true || hardRiskCap || riskScore < 45
      ? "High Risk"
      : riskScore < 75
        ? "Caution"
        : "Clean";

  return {
    riskScore,
    verdict,
    criticalAlerts: alerts,
  };
}
