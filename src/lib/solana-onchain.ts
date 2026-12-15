import Decimal from "decimal.js";
import { fetchWithJupiterKey } from "@/lib/jupiter-gateway";
import { matchesExactIn } from "./swap-intent";
import { resolveSolanaRpcCandidates } from "@/lib/jupiter-simulate";
import { setBoundedMap } from "@/lib/rate-limit";
import { indexedAccounts, mintAccount, supplyShares } from "./market-risk/mint-rpc";
import type { RawParsedExtension } from "./market-risk/mint-rpc";
import { KNOWN_MINT_DECIMALS, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, USDC_MINT } from "./solana-assets";
import { computeSinglePoolImpactPct } from "./pretrade-risk";

// Preserve the existing server API. Client code imports the pure modules directly.
export * from "./solana-assets";
export * from "./pretrade-risk";

const JUPITER_QUOTE_BASE_URL = "https://api.jup.ag/swap/v1/quote";

const ONCHAIN_CACHE_TTL_MS = 90_000;
const JUPITER_CACHE_TTL_MS = 4_000;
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
  largestAccountsStatus: "ok" | "rate-limited" | "denied" | "not-configured" | "unavailable";
  largestAccountsSlot?: number | null;
  slot: number | null;
  rpcHost: string;
  error: string | null;
  fetchedAt: string;
}

export interface JupiterRouteHop {
  dexLabel: string;
  ammKey: string;
  inAmount?: string;
  outAmount?: string;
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
  /** Wall clock of the original Jupiter read and the consuming client, in milliseconds. */
  observedAt?: number;
  network?: "solana";
  receivedAt?: number;
  inputDecimals?: number;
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
  priceImpactPct: number | null;
  jupiterPriceImpactPct: number | null;
  singlePoolImpactPct: number | null;
  slippageSavingsPct: number | null;
  slippageSavingsUsd: number | null;
  slippageBps: number;
  routePlan: JupiterRouteHop[];
  dexLabels: string[];
  verdict:
    | "Direct Identity"
    | "Aggregator Advantage"
    | "Quote unavailable"
    | "Quoted route"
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

type MintReads = {
  cache: Map<string, CacheEntry<SolanaMintOnChainIntel>>;
  pending: Map<string, Promise<SolanaMintOnChainIntel>>;
};
const mintRuntime = globalThis as typeof globalThis & { __daNeonMintReads?: MintReads };
const { cache: onChainCache, pending: mintReads } = mintRuntime.__daNeonMintReads ??= {
  cache: new Map<string, CacheEntry<SolanaMintOnChainIntel>>(),
  pending: new Map<string, Promise<SolanaMintOnChainIntel>>(),
};
const pendingQuotes = new Map<string, Promise<RawJupiterQuoteResponse | null>>();
const jupiterRawQuoteCache = new Map<string, CacheEntry<RawJupiterQuoteResponse>>();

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

const PUBKEY_STR_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

function parseAuthorityField(
  info: Record<string, unknown> | undefined,
  key: "mintAuthority" | "freezeAuthority",
): { valid: boolean; value: string | null } {
  if (!info || !Object.hasOwn(info, key)) return { valid: false, value: null };
  const raw = info[key];
  if (raw === null) return { valid: true, value: null };
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (PUBKEY_STR_RE.test(trimmed)) return { valid: true, value: trimmed };
  }
  return { valid: false, value: null };
}

/** Fail-closed completeness check for SPL/Token-2022 mint on-chain intelligence. */
export function isCompleteMintOnChainIntel(
  oc: SolanaMintOnChainIntel | null | undefined,
): oc is SolanaMintOnChainIntel {
  if (!oc || oc.ok !== true || oc.isInitialized !== true) return false;
  if (typeof oc.decimals !== "number" || !Number.isInteger(oc.decimals) || oc.decimals < 0 || oc.decimals > 18) {
    return false;
  }
  if (oc.programOwner !== TOKEN_PROGRAM_ID && oc.programOwner !== TOKEN_2022_PROGRAM_ID) return false;
  if (!Object.hasOwn(oc, "mintAuthority") || (oc.mintAuthority !== null && (typeof oc.mintAuthority !== "string" || !PUBKEY_STR_RE.test(oc.mintAuthority)))) {
    return false;
  }
  if (!Object.hasOwn(oc, "freezeAuthority") || (oc.freezeAuthority !== null && (typeof oc.freezeAuthority !== "string" || !PUBKEY_STR_RE.test(oc.freezeAuthority)))) {
    return false;
  }
  return true;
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

const MAX_PENDING_MINT_READS = 128;

export function isMintIntelAtCapacity(mint: string): boolean {
  const cleanMint = mint.trim();
  const cached = onChainCache.get(cleanMint);
  if (cached && cached.expiresAt > Date.now()) return false;
  if (mintReads.has(cleanMint)) return false;
  return mintReads.size >= MAX_PENDING_MINT_READS;
}

export async function fetchSolanaMintOnChainIntel(
  mint: string
): Promise<SolanaMintOnChainIntel> {
  const cleanMint = mint.trim();
  const cached = onChainCache.get(cleanMint);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.data;
  }

  // Always reuse an in-flight read BEFORE checking pending capacity.
  const active = mintReads.get(cleanMint);
  if (active) return active;

  // Never evict a running in-flight promise when at capacity.
  if (mintReads.size >= MAX_PENDING_MINT_READS) {
    const rpcCandidates = resolveSolanaRpcCandidates(process.env.SOLANA_RPC_URL);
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
      rpcHost: getSanitizedHost(rpcCandidates[0]),
      error: "Mint verification at capacity (503)",
      fetchedAt: new Date().toISOString(),
    };
  }

  const pending = loadMintIntel(cleanMint).finally(() => {
    if (mintReads.get(cleanMint) === pending) mintReads.delete(cleanMint);
  });
  mintReads.set(cleanMint, pending);
  return pending;
}

async function loadMintIntel(cleanMint: string): Promise<SolanaMintOnChainIntel> {
  const rpcCandidates = resolveSolanaRpcCandidates(process.env.SOLANA_RPC_URL);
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
      rpcHost: getSanitizedHost(rpcCandidates[0]),
      error: "Invalid Solana mint address",
      fetchedAt,
    };
  }

  const [{ accountRes, endpoint }, indexed] = await Promise.all([
    mintAccount(rpcCandidates, cleanMint),
    indexedAccounts(rpcCandidates, cleanMint),
  ]);
  const rpcHost = getSanitizedHost(endpoint);
  const acc = accountRes.value;
  const parsedInfo = acc?.data?.parsed?.info;
  const owner = toNonEmptyString(acc?.owner);
  const tokenProgram = identifyTokenProgram(owner, acc?.data?.program);

  const decimals = typeof parsedInfo?.decimals === "number" && Number.isInteger(parsedInfo.decimals)
    && parsedInfo.decimals >= 0 && parsedInfo.decimals <= 18 ? parsedInfo.decimals : null;
  const rawSupply = toNonEmptyString(parsedInfo?.supply);
  const validRawSupply = rawSupply !== null && /^\d+$/.test(rawSupply);
  const supplyUi =
    validRawSupply && decimals !== null
      ? rawAmountToUi(rawSupply, decimals)
      : null;

  const extensions = parseToken2022Extensions(parsedInfo?.extensions);
  const infoRecord =
    parsedInfo && typeof parsedInfo === "object"
      ? (parsedInfo as Record<string, unknown>)
      : undefined;
  const mintAuth = parseAuthorityField(infoRecord, "mintAuthority");
  const freezeAuth = parseAuthorityField(infoRecord, "freezeAuthority");

  const ok = Boolean(
    accountRes.ok &&
    acc?.data?.parsed?.type === "mint" &&
    parsedInfo &&
    (owner === TOKEN_PROGRAM_ID || owner === TOKEN_2022_PROGRAM_ID) &&
    parsedInfo.isInitialized === true &&
    decimals !== null &&
    validRawSupply &&
    mintAuth.valid &&
    freezeAuth.valid
  );
  const shares = indexed?.ok && indexed.slot && ok
    ? supplyShares(indexed.value, rawSupply, decimals) : null;
  const code = indexed?.errorCode;
  const largestAccountsStatus: SolanaMintOnChainIntel["largestAccountsStatus"] = !indexed
    ? "not-configured" : shares ? "ok" : code === 429 ? "rate-limited"
      : code === 401 || code === 403 || code === -32601 ? "denied" : "unavailable";

  const transferFeeBps = extensions.transferFeeConfig?.transferFeeBasisPoints ?? null;
  const intel: SolanaMintOnChainIntel = {
    mint: cleanMint,
    ok,
    rpcStatus: ok ? "ok" : "error",
    tokenProgram,
    programOwner: owner,
    decimals,
    rawSupply: validRawSupply ? rawSupply : null,
    supplyUi,
    isInitialized: parsedInfo?.isInitialized === true,
    mintAuthority: mintAuth.value,
    freezeAuthority: freezeAuth.value,
    extensions,
    permanentDelegate: extensions.permanentDelegate,
    transferFeeBasisPoints: transferFeeBps,
    transferFeeBps,
    maximumFee: extensions.transferFeeConfig?.maximumFee ?? null,
    transferHook: extensions.transferHook?.programId ?? null,
    mintCloseAuthority: extensions.mintCloseAuthority,
    top5SupplyPct: shares?.top5 ?? null,
    top10SupplyPct: shares?.top10 ?? null,
    largestAccounts: shares?.accounts ?? [],
    largestAccountsStatus,
    largestAccountsSlot: shares ? indexed?.slot : null,
    slot: accountRes.slot,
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
  observedAt: number;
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
 * Normalizes Jupiter's priceImpactPct (returned as a decimal fraction string,
 * e.g. "0.00143" -> 0.143%) into clean percentage points.
 */
export function normalizeJupiterPriceImpactPct(raw: unknown): number | null {
  if (typeof raw !== "number" && typeof raw !== "string") return null;
  const value = String(raw).trim();
  if (value.length > 64 || !/^\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(value)) return null;
  const fraction = new Decimal(value);
  if (!fraction.isFinite() || fraction.gt(1)) return null;
  const pct = fraction.times(100).toNumber();
  if (pct === 0 && /[1-9]/.test(value.split(/[eE]/)[0])) return null;
  return pct;
}

function parseJupiterRoutePlan(raw: RawJupiterRoutePlanItem[] | undefined): JupiterRouteHop[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item): JupiterRouteHop | null => {
      const info = item?.swapInfo;
      if (!info) return null;
      const percent =
        toFiniteNumber(item.percent) ??
        (toFiniteNumber(item.bps) !== null ? Number(item.bps) / 100 : 100);
      return {
        dexLabel: toNonEmptyString(info.label) || "Solana AMM",
        ammKey: toNonEmptyString(info.ammKey) || "",
        inAmount: info.inAmount,
        outAmount: info.outAmount,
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
  if (cached && cached.data.observedAt <= Date.now() && cached.expiresAt > Date.now()) {
    return cached.data;
  }

  // Share only the pending public read. The signing route always refreshes.
  const pending = pendingQuotes.get(cacheKey);
  if (pending) return pending;
  const request = loadDirectQuote(inputMint, outputMint, amountRaw, safeSlip, cacheKey);
  if (pendingQuotes.size >= 256) return request;
  pendingQuotes.set(cacheKey, request);
  try {
    return await request;
  } finally {
    pendingQuotes.delete(cacheKey);
  }
}

async function loadDirectQuote(
  inputMint: string, outputMint: string, amountRaw: string, safeSlip: number, cacheKey: string
) {
  const url = `${JUPITER_QUOTE_BASE_URL}?inputMint=${encodeURIComponent(
    inputMint
  )}&outputMint=${encodeURIComponent(outputMint)}&amount=${encodeURIComponent(
    amountRaw
  )}&slippageBps=${safeSlip}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), JUPITER_TIMEOUT_MS);
  try {
    const res = await fetchWithJupiterKey(url, {
      headers: { Accept: "application/json" },
      signal: controller.signal,
      cache: "no-store",
    });
    if (!res.ok) return null;
    const json = (await res.json()) as RawJupiterQuoteResponse;
    if (normalizeJupiterPriceImpactPct(json?.priceImpactPct) === null ||
        !matchesExactIn(json, { inputMint, outputMint, amountRaw, slippageBps: safeSlip })) return null;
    const observed = { ...json, observedAt: Date.now() };
    setBoundedMap(jupiterRawQuoteCache, cacheKey, {
      data: observed,
      expiresAt: observed.observedAt + JUPITER_CACHE_TTL_MS,
    });
    return observed;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fast 1-shot Jupiter v1 quote supporting BOTH directions (USDC -> Token AND Token -> USDC)
 * with exact fractional raw amount and user-configured slippageBps.
 */
export class MissingMintDecimals extends Error {
  constructor(readonly reason: "unavailable" | "mismatch" = "unavailable") {
    super(reason === "mismatch" ? "Provided decimals do not match the verified mint." :
      "Mint decimals unavailable. Cannot verify token quantities.");
  }
}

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
      : 0
  );
  const comparisonImpact = (notional: number) => {
    const fee = params.feeBps;
    return fee != null && Number.isFinite(fee) && fee >= 0 && fee <= 10_000 &&
      poolReserveUsd > 0 && notional > 0 && Number.isFinite(notional)
      ? computeSinglePoolImpactPct(notional, poolReserveUsd, fee) : null;
  };
  const [inputDecimals, outputDecimals] = await Promise.all([
    verifiedDecimals(inputMint, params.inputDecimals), verifiedDecimals(outputMint, params.outputDecimals),
  ]);
  const fetchedAt = new Date().toISOString();

  const inAmountUiFallback = rawAmountToUi(amountRaw, inputDecimals) ?? 0;

  if (inputMint === outputMint) {
    const outUi = inAmountUiFallback;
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

  const jupiterImpact = normalizeJupiterPriceImpactPct(raw?.priceImpactPct);
  if (raw && jupiterImpact !== null) {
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
        ? thresholdUi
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

    const singlePoolImpact = comparisonImpact(notionalUsd);
    const routePlan = parseJupiterRoutePlan(raw.routePlan);
    const dexLabels = Array.from(new Set(routePlan.map((h) => h.dexLabel)));
    const slippageSavingsPct = singlePoolImpact === null ? null : singlePoolImpact - jupiterImpact;
    const slippageSavingsUsd = slippageSavingsPct === null ? null : Number(((notionalUsd * slippageSavingsPct) / 100).toFixed(2));

    const verdict: JupiterLiveQuote["verdict"] =
      jupiterImpact >= 1.5
        ? "Thin Global Liquidity"
        : slippageSavingsPct !== null && slippageSavingsPct >= 0.15
          ? "Aggregator Advantage"
          : "Quoted route";

    return {
      quote: {
        inputMint,
        outputMint,
        inAmount,
        outAmount,
        otherAmountThreshold,
        inputDecimals,
        observedAt: raw.observedAt,
        network: "solana",
        inAmountUi,
        outAmountUi,
        minOutAmountUi,
        outputDecimals,
        amountUsd: notionalUsd,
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
      fetchedAt: new Date(raw.observedAt).toISOString(),
    };
  }

  const singlePoolImpact = inputMint === USDC_MINT ? comparisonImpact(inAmountUiFallback) : null;

  return {
    quote: {
      network: "solana",
      observedAt: Date.parse(fetchedAt),
      inputMint,
      outputMint,
      inAmount: amountRaw,
      outAmount: "0",
      otherAmountThreshold: null,
      inputDecimals,
      inAmountUi: inAmountUiFallback,
      outAmountUi: null,
      minOutAmountUi: null,
      outputDecimals,
      amountUsd: inputMint === USDC_MINT ? inAmountUiFallback : 0,
      swapUsdValue: null,
      effectivePriceUsd: null,
      priceImpactPct: null,
      jupiterPriceImpactPct: null,
      singlePoolImpactPct: singlePoolImpact,
      slippageSavingsPct: null,
      slippageSavingsUsd: null,
      slippageBps: safeSlippageBps,
      routePlan: [],
      dexLabels: [],
      verdict: "Quote unavailable",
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
  const base = [1000, amountUsd, 10000, 25000];
  const unique = Array.from(new Set(base));
  const extras = [5000, 2500, 50000, 500];
  for (const extra of extras) {
    if (unique.length >= 4) break;
    if (!unique.includes(extra)) unique.push(extra);
  }
  return unique.sort((a, b) => a - b);
}

/** Client scales are assertions, never evidence. Reject disputed or unavailable units. */
async function verifiedDecimals(mint: string, hint?: number) {
  const registered = Object.hasOwn(KNOWN_MINT_DECIMALS, mint) ? KNOWN_MINT_DECIMALS[mint] : undefined;
  const cached = onChainCache.get(mint);
  const rpc = cached && cached.expiresAt > Date.now() ? cached.data :
    registered === undefined ? await fetchSolanaMintOnChainIntel(mint).catch(() => null) : null;
  const rpcValidMint = Boolean(
    rpc &&
    rpc.mint === mint &&
    rpc.isInitialized &&
    (rpc.programOwner === TOKEN_PROGRAM_ID || rpc.programOwner === TOKEN_2022_PROGRAM_ID)
  );
  const decimals = rpcValidMint ? rpc!.decimals : registered;
  if (decimals == null || !Number.isInteger(decimals) || decimals < 0 || decimals > 18 ||
      (registered !== undefined && registered !== decimals)) {
    throw new MissingMintDecimals();
  }
  if (hint !== undefined && hint !== decimals) throw new MissingMintDecimals("mismatch");
  return decimals;
}

/** The size comparison and the ticket share one ExactIn adapter and raw cache.
 * An unpriced comparison must not erase a usable Jupiter quote. */
export async function fetchJupiterLiveQuote(params: {
  outputMint: string;
  outputDecimals?: number;
  amountUsd: number;
  poolReserveUsd: number;
  feeBps?: number;
  slippageBps?: number;
}): Promise<JupiterLiveQuoteBundle> {
  const { outputMint, amountUsd, poolReserveUsd, feeBps, slippageBps } = params;
  if (!Number.isFinite(amountUsd) || amountUsd <= 0) throw new RangeError("Invalid USDC quantity");
  const normalizedUsd = new Decimal(amountUsd).toDecimalPlaces(6, Decimal.ROUND_HALF_UP).toNumber();
  const atoms = new Decimal(normalizedUsd).mul(1e6).toNumber();
  if (!Number.isSafeInteger(atoms) || atoms <= 0) throw new RangeError("Invalid USDC quantity");
  const sizes = feeBps != null && Number.isFinite(feeBps) && feeBps >= 0 && feeBps <= 10_000 &&
    Number.isFinite(poolReserveUsd) && poolReserveUsd > 0 && outputMint !== USDC_MINT
    ? buildComparisonSizes(normalizedUsd) : [normalizedUsd];
  const rows = await Promise.all(sizes.map(size => fetchJupiterDirectSwapQuote({
    inputMint: USDC_MINT, inputDecimals: 6, outputMint, outputDecimals: params.outputDecimals,
    amountRaw: String(size === normalizedUsd ? atoms : size * 1e6), poolReserveUsd, feeBps, slippageBps,
  })));
  const selected = rows[sizes.indexOf(normalizedUsd)];
  if (selected.quote.source !== "jupiter-live") return selected;
  const comparisonCurve: JupiterComparisonPoint[] = [];
  for (const [i, { quote }] of rows.entries()) {
    if (quote.source !== "jupiter-live" || quote.singlePoolImpactPct === null || quote.jupiterPriceImpactPct === null ||
        quote.slippageSavingsPct === null || quote.slippageSavingsUsd === null) continue;
    comparisonCurve.push({
      sizeUsd: sizes[i], orderSizeUsd: sizes[i], isSelectedSize: sizes[i] === normalizedUsd,
      jupiterPriceImpactPct: quote.jupiterPriceImpactPct, jupiterImpactPct: quote.jupiterPriceImpactPct,
      singlePoolImpactPct: quote.singlePoolImpactPct, savingsPct: quote.slippageSavingsPct,
      savingsUsd: quote.slippageSavingsUsd, jupiterHopCount: quote.routePlan.length,
    });
  }
  return { ...selected, comparisonCurve };
}
