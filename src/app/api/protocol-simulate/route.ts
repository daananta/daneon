import { sanitizeUpstreamError } from "@/lib/error-sanitize";
import { fetchWithJupiterKey } from "@/lib/jupiter-gateway";
import { plannerBuyQuote } from "@/lib/ticket-quote";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { fetchJsonWithFallback, fetchTokenSafetyAndTrades, freshPoolSnapshot, observedFeeBps } from "@/lib/coingecko";
import { includedById, solanaPoolIdentity } from "@/lib/market-risk/pool-identity";
import { acquireConcurrencySlot } from "@/lib/concurrency-limit";
import { isRpcBackedOff, recordRpcFailure } from "@/lib/rpc-backoff";
import { raceWithSignal } from "@/lib/server-state";
import {
  extractInvokedProgramIdsFromLogs,
  extractInvokedProgramsFromLogs,
  MAX_SIMULATION_LOG_LINES,
  PUBLIC_DRY_RUN_SIGNER,
  resolveSolanaRpcCandidates,
  sanitizeRpcEndpointLabel,
  simulationEvidenceError,
  summarizeSimulationError,
} from "@/lib/jupiter-simulate";
import {
  buildProtocolDeepLink,
  isPublicDryRunQuoteVerified,
  JITOSOL_MINT,
  KNOWN_PROTOCOL_OWNER_LABELS,
  PROTOCOL_LABELS,
  PROTOCOL_PROGRAM_IDS,
  ProtocolSimulateRequestSchema,
  resolveEffectiveMints,
  type ProtocolSimulateResponse,
} from "@/lib/protocol-simulate";
import {
  buildProtocolTransaction,
  type ProtocolTxActionKind,
} from "@/lib/protocol-tx";
import {
  checkRateLimit,
  getClientIp,
  readJsonBodyWithLimit,
  setBoundedMap,
} from "@/lib/rate-limit";
import { USD_PEGGED_MINTS } from "@/lib/solana-assets";
import { matchesExactIn } from "@/lib/swap-intent";
import { exactAmountUi, uiAmountToRawString } from "@/lib/swap-utils";
import {
  evaluatePreTradeVerdict,
  fetchJupiterLiveQuote,
  fetchSolanaMintOnChainIntel,
  isCompleteMintOnChainIntel,
  formatPreTradeVerdictHeadline,
  KNOWN_MINT_DECIMALS,
  normalizeJupiterPriceImpactPct,
  SOL_MINT,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  USDC_MINT,
} from "@/lib/solana-onchain";

export type { ProtocolSimulateResponse };
export const maxDuration = 60;

const JUPITER_QUOTE_URL = "https://api.jup.ag/swap/v1/quote";
const JUPITER_SWAP_URL = "https://api.jup.ag/swap/v1/swap";
const JUPITER_TIMEOUT_MS = 8_000;
const RPC_TIMEOUT_MS = 7_500;
const POOL_META_TIMEOUT_MS = 4_500;

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store",
} as const;

const ProtocolSimulateRouteRequestSchema = ProtocolSimulateRequestSchema.extend({
  amountUsd: z.coerce.number().finite().min(0).max(10_000_000).optional().default(1000),
  actionKind: z.string().optional(),
  inputAmountUi: z.number().finite().positive().max(1_000_000_000).optional(),
  collateralAmountUi: z.number().finite().positive().max(1_000_000_000).optional(),
  borrowAmountUsd: z.number().finite().positive().max(100_000_000).optional(),
  borrowOnly: z.boolean().optional(),
  collateralAmountUsd: z
    .union([
      z.coerce.number().finite().positive().max(100_000_000),
      z.null(),
      z.undefined(),
    ])
    .transform((value) => (typeof value === "number" ? value : undefined))
    .optional(),
}).refine(p => (p.protocol === "solana-audit" && p.amountUsd >= 0) || p.amountUsd >= 1 ||
  (p.inputMint === USDC_MINT && p.inputAmountUi !== undefined && p.inputAmountUi >= 1) || (
  p.amountUsd > 0 && p.protocol === "kamino" && p.actionKind === "kamino-repay" && !p.userPublicKey &&
  p.inputMint === USDC_MINT && (p.inputAmountUi === undefined || p.inputAmountUi === p.amountUsd) &&
  exactAmountUi(uiAmountToRawString(p.amountUsd, 6), 6) === p.amountUsd
), "Sub-dollar simulations require an audit or an exact public dry-run USDC repayment");

const CORE_IMMUTABLE_DECIMALS: Readonly<Record<string, number>> = {
  [USDC_MINT]: 6,
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: 6, // USDT
  [SOL_MINT]: 9,
  [JITOSOL_MINT]: 9,
  mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So: 9, // mSOL
};

const liveDecimalsCache = new Map<string, number>();

const KNOWN_MINT_SYMBOLS: Readonly<Record<string, string>> = {
  [USDC_MINT]: "USDC",
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: "USDT",
  [SOL_MINT]: "SOL",
  [JITOSOL_MINT]: "JitoSOL",
  mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So: "mSOL",
  cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij: "cbBTC",
  "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs": "WETH",
  JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN: "JUP",
  DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263: "BONK",
  EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm: "WIF",
  Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh: "NVDAx",
  "5GgRAEmv8ZxF2PR5hY72Qs5x1bnQ6UK2RbTPoqJ3wSwW": "PAXG",
  "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo": "PYUSD",
};

interface RawJupiterQuote {
  outAmount?: string;
  priceImpactPct?: string | number;
  routePlan?: Array<{
    swapInfo?: {
      label?: string;
    };
  }>;
  error?: string;
}

interface RawJupiterSwapResponse {
  swapTransaction?: string;
  error?: string;
}

interface RawRpcSimulateResponse {
  result?: {
    context?: {
      slot?: number;
    };
    value?: {
      err?: unknown;
      logs?: string[] | null;
      unitsConsumed?: number | null;
    };
  };
  error?: {
    code?: number;
    message?: string;
  };
}

interface JupiterMainnetSimResult {
  ok: boolean;
  inputDecimals?: number;
  outputDecimals?: number;
  rpcErr?: unknown;
  slot: number | null;
  unitsConsumed: number | null;
  inAmountUi: number | null;
  outAmountUi: number | null;
  priceImpactPct: number | null;
  routeLabels: string[];
  programsInvoked: string[];
  programIdsInvoked: string[];
  logs: string[];
  errSummary: string | null;
  rpcEndpointLabel: string;
  impliedSpotPriceUsd: number | null;
}

function sanitizeRpcErrorMessage(raw: unknown, fallback: string): string {
  return sanitizeUpstreamError(raw, fallback, "Solana RPC request timed out");
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchWithJupiterKey(url, {
      ...init,
      signal: controller.signal,
      cache: "no-store",
    });
  } finally {
    clearTimeout(timer);
  }
}

async function resolveMintDecimals(mint: string): Promise<number | null> {
  const immutable = CORE_IMMUTABLE_DECIMALS[mint];
  if (typeof immutable === "number") return immutable;
  const cached = liveDecimalsCache.get(mint);
  if (typeof cached === "number") return cached;
  try {
    const intel = await fetchSolanaMintOnChainIntel(mint);
    if (
      intel.ok &&
      typeof intel.decimals === "number" && Number.isInteger(intel.decimals) &&
      intel.decimals >= 0 &&
      intel.decimals <= 18
    ) {
      setBoundedMap(liveDecimalsCache, mint, intel.decimals);
      return intel.decimals;
    }
  } catch {
    // Fall back only to verified static registry below; never guess 6 decimals!
  }
  const fallback = KNOWN_MINT_DECIMALS[mint];
  return typeof fallback === "number" ? fallback : null;
}

async function fetchPoolLiveMeta(
  poolAddress?: string,
  expectedMint?: string,
): Promise<{
  identityMismatch: boolean;
  tvlUsd: number | null;
  feeBps?: number | null;
  priceUsd: number | null;
  volume24hUsd: number | null;
  txns24h: number | null;
}> {
  if (!poolAddress) {
    return { identityMismatch: false, tvlUsd: null, priceUsd: null, volume24hUsd: null, txns24h: null };
  }
  const path = `/networks/solana/pools/${encodeURIComponent(poolAddress)}?include=base_token,quote_token,dex`;
  try {
    const reading = freshPoolSnapshot(poolAddress) ?? await fetchJsonWithFallback(path, path, POOL_META_TIMEOUT_MS);
    const json = reading.json as {
      data?: {
        id?: string;
        attributes?: {
          address?: string;
          name?: string;
          pool_fee_percentage?: string | number | null;
          reserve_in_usd?: string | number | null;
          base_token_price_usd?: string | number | null;
          quote_token_price_usd?: string | number | null;
          volume_usd?: { h24?: string | number | null } | null;
          transactions?: {
            h24?: { buys?: number | null; sells?: number | null } | null;
          } | null;
        };
        relationships?: {
          base_token?: { data?: { id?: string } };
          quote_token?: { data?: { id?: string } };
        };
      };
      included?: Array<{ id?: string; type?: string; attributes?: { address?: string } }>;
    };
    const identity = json.data ? solanaPoolIdentity(json.data, includedById(json.included)) : null;
    if (
      !identity ||
      identity.address !== poolAddress ||
      (expectedMint && identity.baseMint !== expectedMint && identity.quoteMint !== expectedMint)
    ) {
      return { identityMismatch: true, tvlUsd: null, priceUsd: null, volume24hUsd: null, txns24h: null };
    }
    const attrs = json.data?.attributes;
    const tvl = Number(attrs?.reserve_in_usd);
    const rawPrice =
      expectedMint && identity.quoteMint === expectedMint
        ? attrs?.quote_token_price_usd
        : attrs?.base_token_price_usd;
    const price = Number(rawPrice);
    const vol24h = Number(attrs?.volume_usd?.h24);
    const buys24h = Number(attrs?.transactions?.h24?.buys ?? NaN);
    const sells24h = Number(attrs?.transactions?.h24?.sells ?? NaN);
    const txns24h =
      Number.isFinite(buys24h) || Number.isFinite(sells24h)
        ? Math.max(0, (Number.isFinite(buys24h) ? buys24h : 0) + (Number.isFinite(sells24h) ? sells24h : 0))
        : null;
    return {
      identityMismatch: false,
      feeBps: observedFeeBps(attrs?.name ?? "", attrs?.pool_fee_percentage),
      tvlUsd: Number.isFinite(tvl) && tvl > 0 ? tvl : null,
      priceUsd: Number.isFinite(price) && price > 0 ? price : null,
      volume24hUsd: Number.isFinite(vol24h) && vol24h > 0 ? vol24h : null,
      txns24h,
    };
  } catch {
    return { identityMismatch: false, tvlUsd: null, priceUsd: null, volume24hUsd: null, txns24h: null };
  }
}

/**
 * Converts a USD notional (or explicit `inputAmountUi` token quantity) into exact raw
 * integer atoms for ANY Solana `inputMint` (using direct token scaling when `inputAmountUi`
 * is provided, 1:1 USD for stablecoins, and a live USDC -> inputMint Jupiter quote otherwise).
 */
async function resolveInputRawAmountForUsd(
  inputMint: string,
  amountUsd: number,
  slippageBps: number,
  inputAmountUi?: number
): Promise<{ amountRaw: string; inDecimals: number; error: string | null }> {
  const inDecimals = await resolveMintDecimals(inputMint);
  if (inDecimals === null) {
    return {
      amountRaw: "0",
      inDecimals: 0,
      error: `Unable to verify on-chain decimals for unlisted input mint (${inputMint.slice(0, 8)}…) — refusing unsafe fallback`,
    };
  }
  if (inputAmountUi !== undefined || USD_PEGGED_MINTS.has(inputMint)) {
    const requested = inputAmountUi ?? amountUsd;
    const amountRaw = uiAmountToRawString(requested, inDecimals);
    return {
      amountRaw,
      inDecimals,
      error: exactAmountUi(amountRaw, inDecimals) === requested
        ? null : "Input amount cannot be represented in whole token units",
    };
  }

  // Non-stablecoin inputMint: convert USD notional to inputMint raw atoms via Jupiter quote (USDC -> inputMint)
  try {
    const usdcAtoms = uiAmountToRawString(amountUsd, 6);
    if (exactAmountUi(usdcAtoms, 6) !== amountUsd) {
      return { amountRaw: "0", inDecimals, error: "Invalid USDC precision" };
    }
    const priceQuoteRes = await fetchWithTimeout(
      `${JUPITER_QUOTE_URL}?inputMint=${encodeURIComponent(
        USDC_MINT
      )}&outputMint=${encodeURIComponent(inputMint)}&amount=${encodeURIComponent(
        usdcAtoms
      )}&slippageBps=${slippageBps}`,
      { method: "GET", headers: { Accept: "application/json" } },
      JUPITER_TIMEOUT_MS
    );
    const priceQuoteJson = (await priceQuoteRes.json()) as RawJupiterQuote;
    if (
      priceQuoteRes.ok &&
      typeof priceQuoteJson?.outAmount === "string" &&
      matchesExactIn(priceQuoteJson, {
        inputMint: USDC_MINT, outputMint: inputMint, amountRaw: usdcAtoms, slippageBps,
      }) && exactAmountUi(priceQuoteJson.outAmount, inDecimals) !== null
    ) {
      return {
        amountRaw: priceQuoteJson.outAmount,
        inDecimals,
        error: null,
      };
    }
    return {
      amountRaw: "0",
      inDecimals,
      error: sanitizeRpcErrorMessage(
        priceQuoteJson?.error,
        `Unable to price non-USDC inputMint (${inputMint.slice(0, 6)}…) via Jupiter`
      ),
    };
  } catch (err) {
    return {
      amountRaw: "0",
      inDecimals,
      error: sanitizeRpcErrorMessage(
        err,
        "Failed to convert USD notional to non-USDC inputMint raw amount"
      ),
    };
  }
}

async function runRealJupiterMainnetSimulation(params: {
  inputMint: string;
  outputMint: string;
  amountUsd: number;
  slippageBps: number;
  simulatedSigner: string;
  inputAmountUi?: number;
}): Promise<JupiterMainnetSimResult> {
  const {
    inputMint,
    outputMint,
    amountUsd,
    slippageBps,
    simulatedSigner,
    inputAmountUi,
  } = params;

  const [resolvedInput, outDecimals] = await Promise.all([
    resolveInputRawAmountForUsd(inputMint, amountUsd, slippageBps, inputAmountUi),
    resolveMintDecimals(outputMint),
  ]);

  if (outDecimals === null) {
    return {
      ok: false,
      slot: null,
      unitsConsumed: null,
      inAmountUi: null,
      outAmountUi: null,
      priceImpactPct: null,
      routeLabels: [],
      programsInvoked: [],
      programIdsInvoked: [],
      logs: [],
      errSummary: `Unable to verify on-chain decimals for unlisted output mint (${outputMint.slice(0, 8)}…) — refusing unsafe fallback`,
      rpcEndpointLabel: "solana-rpc",
      impliedSpotPriceUsd: null,
    };
  }

  if (resolvedInput.error || resolvedInput.amountRaw === "0") {
    return {
      ok: false,
      slot: null,
      unitsConsumed: null,
      inAmountUi: null,
      outAmountUi: null,
      priceImpactPct: null,
      routeLabels: [],
      programsInvoked: [],
      programIdsInvoked: [],
      logs: [],
      errSummary:
        resolvedInput.error || "Unable to compute valid raw input amount for swap",
      rpcEndpointLabel: "api.jup.ag",
      impliedSpotPriceUsd: null,
    };
  }

  const inAmountUi = exactAmountUi(resolvedInput.amountRaw, resolvedInput.inDecimals);

  // Always quote & simulate the FULL requested order size (no silent $50 downscaling!)
  const quoteRes = await fetchWithTimeout(
    `${JUPITER_QUOTE_URL}?inputMint=${encodeURIComponent(
      inputMint
    )}&outputMint=${encodeURIComponent(outputMint)}&amount=${encodeURIComponent(
      resolvedInput.amountRaw
    )}&slippageBps=${slippageBps}`,
    { method: "GET", headers: { Accept: "application/json" } },
    JUPITER_TIMEOUT_MS
  );

  const quoteJson = (await quoteRes.json()) as RawJupiterQuote;
  const outAmountUi = exactAmountUi(quoteJson?.outAmount, outDecimals);
  const priceImpactPct = normalizeJupiterPriceImpactPct(quoteJson?.priceImpactPct);
  if (!quoteRes.ok || priceImpactPct === null || inAmountUi === null || outAmountUi === null || !matchesExactIn(quoteJson, {
    inputMint, outputMint, amountRaw: resolvedInput.amountRaw, slippageBps,
  })) {
    return {
      ok: false,
      slot: null,
      unitsConsumed: null,
      inAmountUi,
      outAmountUi: null,
      priceImpactPct: null,
      routeLabels: [],
      programsInvoked: [],
      programIdsInvoked: [],
      logs: [],
      errSummary: sanitizeRpcErrorMessage(
        quoteJson?.error,
        quoteRes.ok ? "Jupiter quote does not match the requested swap or token precision" :
          `Jupiter quote unavailable (HTTP ${quoteRes.status})`
      ),
      rpcEndpointLabel: "api.jup.ag",
      impliedSpotPriceUsd: null,
    };
  }

  const routeLabels = Array.from(
    new Set(
      (quoteJson.routePlan ?? [])
        .map((hop) => hop?.swapInfo?.label?.trim())
        .filter((label): label is string => Boolean(label))
    )
  );
  const impliedSpotPriceUsd =
    USD_PEGGED_MINTS.has(inputMint)
      ? inAmountUi / outAmountUi
      : null;

  // Build real unsigned VersionedTransaction via Jupiter Swap v1 for the exact full quote
  const swapBody = JSON.stringify({
    quoteResponse: quoteJson,
    userPublicKey: simulatedSigner,
    wrapAndUnwrapSol: true,
    dynamicComputeUnitLimit: true,
    prioritizationFeeLamports: "auto",
  });
  let swapRes = await fetchWithTimeout(
    JUPITER_SWAP_URL,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: swapBody,
    },
    JUPITER_TIMEOUT_MS
  );
  if (swapRes.status === 429 || swapRes.status >= 500) {
    await new Promise((resolve) => setTimeout(resolve, 350));
    swapRes = await fetchWithTimeout(
      JUPITER_SWAP_URL,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: swapBody,
      },
      JUPITER_TIMEOUT_MS
    );
  }

  const swapJson = (await swapRes.json()) as RawJupiterSwapResponse;
  if (!swapRes.ok || typeof swapJson?.swapTransaction !== "string") {
    return {
      ok: false,
      slot: null,
      unitsConsumed: null,
      inAmountUi,
      outAmountUi,
      priceImpactPct,
      routeLabels,
      programsInvoked: [],
      programIdsInvoked: [],
      logs: [],
      errSummary: sanitizeRpcErrorMessage(
        swapJson?.error,
        `Jupiter swap transaction build failed (HTTP ${swapRes.status})`
      ),
      rpcEndpointLabel: "api.jup.ag",
      impliedSpotPriceUsd,
    };
  }

  // Simulate unsigned VersionedTransaction on live Solana Mainnet RPC (with 1 quick 350ms retry pass on transient burst failure)
  const rpcCandidates = resolveSolanaRpcCandidates(process.env.SOLANA_RPC_URL);
  let lastRpcError = "All Solana Mainnet RPC endpoints failed to simulate";
  let lastRpcLabel =
    rpcCandidates.length > 0
      ? sanitizeRpcEndpointLabel(rpcCandidates[0])
      : "solana-rpc";

  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (attempt > 0) {
      await new Promise((resolve) => setTimeout(resolve, 350));
    }

    for (const rpcUrl of rpcCandidates) {
      if (isRpcBackedOff(rpcUrl, "simulateTransaction")) continue;
      const rpcLabel = sanitizeRpcEndpointLabel(rpcUrl);
      lastRpcLabel = rpcLabel;

      try {
        const rpcRes = await fetchWithTimeout(
          rpcUrl,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Accept: "application/json",
            },
            body: JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              method: "simulateTransaction",
              params: [
                swapJson.swapTransaction,
                {
                  encoding: "base64",
                  sigVerify: false,
                  replaceRecentBlockhash: true,
                  commitment: "processed",
                },
              ],
            }),
          },
          RPC_TIMEOUT_MS
        );

        if (!rpcRes.ok) {
          recordRpcFailure(rpcUrl, "simulateTransaction", rpcRes.status, rpcRes.headers?.get("retry-after"));
          lastRpcError = `${rpcLabel} returned HTTP ${rpcRes.status}`;
          continue;
        }

        const rpcJson = (await rpcRes.json()) as RawRpcSimulateResponse;
        if (rpcJson.error) {
          if (typeof rpcJson.error.code === "number") {
            recordRpcFailure(rpcUrl, "simulateTransaction", rpcJson.error.code, rpcRes.headers?.get("retry-after"));
          }
          lastRpcError = sanitizeRpcErrorMessage(
            rpcJson.error.message,
            `${rpcLabel} RPC error (${rpcJson.error.code ?? "unknown"})`
          );
          continue;
        }

        const value = rpcJson.result?.value;
        if (!value) {
          lastRpcError = `${rpcLabel} returned an empty simulation payload`;
          continue;
        }

        const fullLogs = Array.isArray(value.logs)
          ? value.logs.filter((line): line is string => typeof line === "string")
          : [];
        const logs = fullLogs.slice(0, MAX_SIMULATION_LOG_LINES);
        const programsInvoked = extractInvokedProgramsFromLogs(fullLogs);
        const programIdsInvoked = extractInvokedProgramIdsFromLogs(fullLogs);
        const rpcErr = value.err;
        const slot =
          typeof rpcJson.result?.context?.slot === "number"
            ? rpcJson.result.context.slot
            : null;
        const unitsConsumed =
          typeof value.unitsConsumed === "number" ? value.unitsConsumed : null;

        const evidenceError = simulationEvidenceError(slot, rpcErr,
          programIdsInvoked.includes(PROTOCOL_PROGRAM_IDS.jupiter.programId));
        return {
          ok: rpcErr === null && !evidenceError,
          rpcErr,
          inputDecimals: resolvedInput.inDecimals,
          outputDecimals: outDecimals,
          slot,
          unitsConsumed,
          inAmountUi,
          outAmountUi,
          priceImpactPct,
          routeLabels,
          programsInvoked,
          programIdsInvoked,
          logs,
          errSummary: evidenceError ?? summarizeSimulationError(rpcErr, fullLogs),
          rpcEndpointLabel: rpcLabel,
          impliedSpotPriceUsd,
        };
      } catch (err) {
        lastRpcError = `${rpcLabel}: ${sanitizeRpcErrorMessage(
          err,
          "RPC request failed"
        )}`;
      }
    }
  }

  return {
    ok: false,
    slot: null,
    unitsConsumed: null,
    inAmountUi,
    outAmountUi,
    priceImpactPct,
    routeLabels,
    programsInvoked: [],
    programIdsInvoked: [],
    logs: [],
    errSummary: lastRpcError,
    rpcEndpointLabel: lastRpcLabel,
    impliedSpotPriceUsd,
  };
}

function buildHighImpactWarning(
  priceImpactPct: number | null
): { warningVi: string | null; warningEn: string | null } {
  if (priceImpactPct !== null && priceImpactPct >= 10) {
    const pct = priceImpactPct.toFixed(2);
    return {
      warningVi: `Cảnh báo trượt giá cực lớn (${pct}%): lệnh thực thi trên Mainnet nhưng mất ~${pct}% giá trị do thanh khoản mỏng.`,
      warningEn: `Extreme slippage warning (${pct}%): transaction executes on Mainnet but loses ~${pct}% of value due to thin liquidity.`,
    };
  }
  return { warningVi: null, warningEn: null };
}

function formatSimulatedInputText(params: {
  inputMint: string;
  inSymbol: string;
  amountUsd: number;
  simInAmountUi: number | null;
  inputAmountUi?: number;
}): string {
  const { inputMint, inSymbol, amountUsd, simInAmountUi, inputAmountUi } = params;
  if (USD_PEGGED_MINTS.has(inputMint)) {
    if (typeof inputAmountUi === "number" && Number.isFinite(inputAmountUi) && inputAmountUi > 0) {
      return `${inputAmountUi.toLocaleString("en-US", { maximumFractionDigits: 6 })} ${inSymbol}`;
    }
    return `$${Math.round(amountUsd).toLocaleString("en-US")} ${inSymbol}`;
  }
  const qty =
    typeof inputAmountUi === "number" &&
    Number.isFinite(inputAmountUi) &&
    inputAmountUi > 0
      ? inputAmountUi
      : typeof simInAmountUi === "number" &&
          Number.isFinite(simInAmountUi) &&
          simInAmountUi > 0
        ? simInAmountUi
        : null;
  if (qty !== null) {
    return `${qty.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${inSymbol}`;
  }
  return `~$${Math.round(amountUsd).toLocaleString("en-US")} ${inSymbol}`;
}

export async function POST(request: NextRequest) {
  const startedAt = Date.now();

  const clientIp = getClientIp(request);
  const rl = checkRateLimit(`protocol-simulate:${clientIp}`, {
    limit: 30,
    windowMs: 60_000,
  });
  if (!rl.ok) {
    return NextResponse.json(
      { error: "Too many simulation requests. Please wait a moment." },
      {
        status: 429,
        headers: {
          ...NO_STORE_HEADERS,
          "Retry-After": String(rl.retryAfterSec),
        },
      }
    );
  }

  if (request.signal.aborted) return new Response(null, { status: 499, headers: NO_STORE_HEADERS });
  const work = handleSimulation(request, startedAt);
  try {
    return await raceWithSignal(work, request.signal);
  } catch (err) {
    if (request.signal.aborted) return new Response(null, { status: 499, headers: NO_STORE_HEADERS });
    throw err;
  }
}

async function handleSimulation(request: NextRequest, startedAt: number) {
  const bodyRes = await readJsonBodyWithLimit(request, 65_536);
  if (!bodyRes.ok) {
    return NextResponse.json(
      { error: bodyRes.error },
      { status: bodyRes.status, headers: NO_STORE_HEADERS }
    );
  }
  const rawBody = bodyRes.data;

  const parsed = ProtocolSimulateRouteRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "Invalid protocol simulation parameters",
        details: parsed.error.issues.map((issue) => issue.message),
      },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  if (request.signal.aborted) return new Response(null, { status: 499, headers: NO_STORE_HEADERS });
  const release = acquireConcurrencySlot("protocol-simulate", 10);
  if (!release) {
    return NextResponse.json({ error: "Simulations at capacity" }, {
      status: 503, headers: { ...NO_STORE_HEADERS, "Retry-After": "5" },
    });
  }
  // Disconnecting a waiter must not free capacity still used by RPC work.
  return simulate(parsed.data, startedAt).finally(release);
}

async function simulate(data: z.infer<typeof ProtocolSimulateRouteRequestSchema>, startedAt: number) {
  const rawActionKind = data.actionKind?.trim() ?? "";
  const {
    inputAmountUi,
    collateralAmountUi,
    borrowOnly,
    borrowAmountUsd,
    protocol,
    amountUsd,
    rangePct,
    lowerRangePct,
    upperRangePct,
    slippageBps,
    poolAddress,
    userPublicKey,
  } = data;
  const { inputMint, outputMint } = resolveEffectiveMints(data);
  const rawOutSymbol =
    data.outputSymbol ||
    KNOWN_MINT_SYMBOLS[outputMint] ||
    (protocol === "jito" ? "JitoSOL" : "TOKEN");
  const outSymbol =
    protocol === "orca" || protocol === "raydium" || protocol === "meteora"
      ? rawOutSymbol.includes("/")
        ? rawOutSymbol.split("/")[0].trim() || KNOWN_MINT_SYMBOLS[outputMint] || "SOL"
        : /\blp\b/i.test(rawOutSymbol)
          ? KNOWN_MINT_SYMBOLS[outputMint] || "SOL"
          : rawOutSymbol
      : rawOutSymbol;
  const protocolLabel = PROTOCOL_LABELS[protocol];
  const deepLink = buildProtocolDeepLink(protocol, {
    inputMint,
    outputMint,
    poolAddress,
    outputSymbol: outSymbol,
  });

  const simulationMode: ProtocolSimulateResponse["simulationMode"] =
    protocol === "solana-audit"
      ? "rpc-verify"
      : userPublicKey
        ? "connected-wallet"
        : "public-dry-run";
  const simulatedSigner = userPublicKey ?? PUBLIC_DRY_RUN_SIGNER;

  function failureResponse(status: 200 | 502, warning: string | null, rpcEndpointLabel = "solana-rpc") {
    const isAudit = protocol === "solana-audit";
    const failure: ProtocolSimulateResponse = {
      ok: false,
      protocol,
      protocolLabel,
      slot: null,
      unitsConsumed: null,
      priceImpactPct: null,
      outAmountUi: null,
      outSymbol,
      routeLabels: [],
      programsInvoked: [],
      logs: [],
      verifiedProgramId: isAudit || protocol === "reserve" ? null : PROTOCOL_PROGRAM_IDS[protocol].programId,
      verifiedProgramName: isAudit ? null : protocolLabel,
      ...(isAudit ? { verifiedAccounts: [], verificationScope: "onchain-audit" as const } : {}),
      summaryVi: isAudit
        ? "Không thể xác minh mint trên chuỗi. Hãy thử kiểm tra lại."
        : `Mô phỏng ${protocolLabel} thất bại trên RPC.`,
      summaryEn: isAudit
        ? "On-chain mint verification failed. Retry the audit."
        : `${protocolLabel} RPC simulation failed.`,
      warningVi: warning,
      warningEn: warning,
      deepLinkUrl: deepLink.url,
      deepLinkLabel: deepLink.label,
      solscanUrl: isAudit
        ? `https://solscan.io/token/${encodeURIComponent(outputMint)}`
        : `https://solscan.io/account/${encodeURIComponent(simulatedSigner)}`,
      latencyMs: Math.max(1, Date.now() - startedAt),
      simulationMode,
      simulatedSigner,
      rpcEndpointLabel,
      auditVerdict: null,
      lpDepositSplit: null,
    };
    return NextResponse.json(failure, { status, headers: NO_STORE_HEADERS });
  }

  try {
    // 1. SOLANA RPC PRE-TRADE AUDIT
    if (protocol === "solana-audit") {
      const [onChain, cgSafety, poolMeta] = await Promise.all([
        fetchSolanaMintOnChainIntel(outputMint),
        fetchTokenSafetyAndTrades(outputMint, poolAddress || "", outSymbol),
        fetchPoolLiveMeta(poolAddress, outputMint),
      ]);
      if (!isCompleteMintOnChainIntel(onChain)) {
        const rpcHost = (onChain as { rpcHost?: string } | null)?.rpcHost;
        return failureResponse(200, null, rpcHost || "solana-rpc");
      }
      if (poolAddress && poolMeta.identityMismatch) {
        return failureResponse(
          200,
          "Pool metadata does not match the audited token mint.",
          onChain.rpcHost || "solana-rpc",
        );
      }
      const auditInputUsdc =
        inputMint === USDC_MINT &&
        typeof inputAmountUi === "number" &&
        Number.isFinite(inputAmountUi) &&
        inputAmountUi > 0
          ? inputAmountUi
          : amountUsd;
      const jupRes =
        auditInputUsdc > 0 && outputMint !== USDC_MINT
          ? await fetchJupiterLiveQuote({
              outputMint,
              amountUsd: auditInputUsdc,
              poolReserveUsd: poolMeta.tvlUsd ?? 0,
              feeBps: poolMeta.feeBps ?? undefined,
            }).catch(() => null)
          : null;

      const mintAuthorityActive = Boolean(onChain.mintAuthority);
      const freezeAuthorityActive = Boolean(onChain.freezeAuthority);
      const isToken2022 = onChain.tokenProgram === "token-2022";
      const hasPermanentDelegate = Boolean(
        onChain.extensions.permanentDelegate ?? onChain.permanentDelegate
      );
      const transferFeeBps =
        onChain.transferFeeBps ??
        onChain.transferFeeBasisPoints ??
        onChain.extensions.transferFeeConfig?.transferFeeBasisPoints ??
        0;
      const hasTransferHook = Boolean(onChain.extensions.transferHook?.programId);
      const hasTransferHookAuthority = Boolean(
        !hasTransferHook && onChain.extensions.transferHook?.authority
      );
      const isPaused = Boolean(onChain.extensions.pausableConfig?.paused);
      const defaultAccountStateFrozen =
        onChain.extensions.defaultAccountState?.toLowerCase() === "frozen";
      const hasMintCloseAuthority = Boolean(
        onChain.extensions.mintCloseAuthority ?? onChain.mintCloseAuthority
      );
      const hasConfigurableTransferFeeAuthority = Boolean(
        transferFeeBps === 0 && onChain.extensions.transferFeeConfig?.configAuthority
      );
      const top10Pct = onChain.top10SupplyPct ?? cgSafety.top10HolderPct ?? null;
      const jupiterImpactPct = plannerBuyQuote(jupRes, outputMint, auditInputUsdc)?.priceImpactPct ?? null;

      const auditVerdict = evaluatePreTradeVerdict({
        baseMint: outputMint,
        baseSymbol: outSymbol,
        mintAuthorityActive,
        freezeAuthorityActive,
        isToken2022,
        hasPermanentDelegate,
        transferFeeBps,
        hasTransferHook,
        hasTransferHookAuthority,
        isPaused,
        defaultAccountStateFrozen,
        hasMintCloseAuthority,
        hasConfigurableTransferFeeAuthority,
        top10Pct,
        tvlUsd: poolMeta.tvlUsd,
        volume24hUsd: poolMeta.volume24hUsd,
        txns24h: poolMeta.txns24h,
        jupiterImpactPct,
        isHoneypot: cgSafety.isHoneypot,
        tradeAmountUsd: amountUsd,
        stopLossPct: 20,
      });

      const verifiedProgramId =
        onChain.programOwner ||
        (isToken2022 ? TOKEN_2022_PROGRAM_ID : TOKEN_PROGRAM_ID);
      const verifiedProgramName =
        KNOWN_PROTOCOL_OWNER_LABELS[verifiedProgramId] ??
        (isToken2022 ? "Token-2022" : "SPL Token");

      const ok = auditVerdict.level !== "danger";
      const headlineVi = formatPreTradeVerdictHeadline(auditVerdict, true);
      const headlineEn = formatPreTradeVerdictHeadline(auditVerdict, false);
      const flaggedChecks = auditVerdict.checks.filter(
        (c) => c.status === "fail" || c.status === "warn"
      );
      const flaggedDetailVi = flaggedChecks
        .slice(0, 2)
        .map((c) => `${c.labelVi}: ${c.detailVi}`)
        .join(" · ");
      const flaggedDetailEn = flaggedChecks
        .slice(0, 2)
        .map((c) => `${c.labelEn}: ${c.detailEn}`)
        .join(" · ");
      const warningVi =
        auditVerdict.level === "danger"
          ? flaggedDetailVi
            ? `${headlineVi} · ${flaggedDetailVi}`
            : `${headlineVi}: Không đạt ${auditVerdict.failedCount}/${auditVerdict.totalCount} kiểm tra on-chain.`
          : auditVerdict.level === "caution"
            ? flaggedDetailVi
              ? `${headlineVi} · ${flaggedDetailVi}`
              : `${headlineVi}: Cần kiểm tra kỹ các cảnh báo trước khi thực thi.`
            : null;
      const warningEn =
        auditVerdict.level === "danger"
          ? flaggedDetailEn
            ? `${headlineEn} · ${flaggedDetailEn}`
            : `${headlineEn}: Failed ${auditVerdict.failedCount}/${auditVerdict.totalCount} on-chain checks.`
          : auditVerdict.level === "caution"
            ? flaggedDetailEn
              ? `${headlineEn} · ${flaggedDetailEn}`
              : `${headlineEn}: Review flagged warnings before execution.`
            : null;

      const payload: ProtocolSimulateResponse = {
        ok,
        protocol,
        protocolLabel,
        slot: onChain.slot,
        unitsConsumed: null,
        priceImpactPct: null,
        outAmountUi: null,
        outSymbol,
        routeLabels: jupRes?.quote?.dexLabels ?? [],
        programsInvoked: [],
        verifiedAccounts: [
          {
            address: outputMint,
            label: verifiedProgramName,
            executable: false,
            owner: verifiedProgramId,
          },
        ],
        verificationScope: "onchain-audit",
        logs: [],
        verifiedProgramId,
        verifiedProgramName,
        summaryVi: `Kiểm toán on-chain ${outSymbol}: ${headlineVi}.`,
        summaryEn: `On-chain audit for ${outSymbol}: ${headlineEn}.`,
        warningVi,
        warningEn,
        deepLinkUrl: deepLink.url,
        deepLinkLabel: deepLink.label,
        solscanUrl: `https://solscan.io/token/${encodeURIComponent(outputMint)}`,
        latencyMs: Math.max(1, Date.now() - startedAt),
        simulationMode: "rpc-verify",
        simulatedSigner,
        rpcEndpointLabel: onChain.rpcHost || "api.mainnet-beta.solana.com",
        auditVerdict,
        lpDepositSplit: null,
      };

      return NextResponse.json(payload, { status: 200, headers: NO_STORE_HEADERS });
    }

    // 0. USDC / CASH RESERVE LEG (No swap or on-chain execution needed)
    if (protocol === "reserve") {
      const payload: ProtocolSimulateResponse = {
        ok: true,
        protocol,
        protocolLabel,
        slot: null,
        unitsConsumed: 0,
        priceImpactPct: 0,
        inAmountUi: amountUsd,
        outAmountUi: amountUsd,
        outSymbol: "USDC",
        routeLabels: ["USDC Reserve"],
        programsInvoked: [],
        verificationScope: "account-verify-only",
        logs: [],
        verifiedProgramId: null,
        verifiedProgramName: "USDC Cash Reserve",
        summaryVi: `✓ Giữ dự phòng $${Math.round(amountUsd).toLocaleString("en-US")} USDC trong ví (không cần hoán đổi).`,
        summaryEn: `✓ Hold $${Math.round(amountUsd).toLocaleString("en-US")} USDC cash reserve in wallet (no swap required).`,
        warningVi: null,
        warningEn: null,
        deepLinkUrl: deepLink.url,
        deepLinkLabel: deepLink.label,
        solscanUrl: `https://solscan.io/token/${encodeURIComponent(USDC_MINT)}`,
        latencyMs: Math.max(1, Date.now() - startedAt),
        simulationMode: "rpc-verify",
        simulatedSigner,
        rpcEndpointLabel: "local-reserve",
        auditVerdict: null,
        lpDepositSplit: null,
      };
      return NextResponse.json(payload, { status: 200, headers: NO_STORE_HEADERS });
    }

    // 2. JUPITER V6 LIVE MAINNET SWAP SIMULATION
    if (protocol === "jupiter") {
      if (inputMint === outputMint) {
        return NextResponse.json(
          { error: "inputMint and outputMint must differ for Jupiter swap" },
          { status: 400, headers: NO_STORE_HEADERS }
        );
      }

      const sim = await runRealJupiterMainnetSimulation({
        inputMint,
        outputMint,
        amountUsd,
        slippageBps,
        simulatedSigner,
        inputAmountUi,
      });

      const jupiterProgramInvoked = sim.programIdsInvoked.includes(PROTOCOL_PROGRAM_IDS.jupiter.programId);
      const dryRunQuoteVerified = sim.rpcErr != null && Number.isSafeInteger(sim.slot) &&
        Number(sim.slot) > 0 && jupiterProgramInvoked && isPublicDryRunQuoteVerified({
          simulationMode, ok: sim.ok, hasValidQuote: sim.outAmountUi !== null,
          targetProgramInvoked: jupiterProgramInvoked, rpcErr: sim.rpcErr,
          errSummary: sim.errSummary, logs: sim.logs,
        });
      const effectiveOk = sim.ok || dryRunQuoteVerified;

      const impactWarn = buildHighImpactWarning(sim.priceImpactPct);
      const warningVi =
        impactWarn.warningVi ??
        (!effectiveOk && sim.errSummary
          ? `Lỗi mô phỏng on-chain: ${sim.errSummary}`
          : null);
      const warningEn =
        impactWarn.warningEn ??
        (!effectiveOk && sim.errSummary
          ? `On-chain simulation error: ${sim.errSummary}`
          : null);

      const outText =
        sim.outAmountUi !== null
          ? `${sim.outAmountUi.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${outSymbol}`
          : outSymbol;
      const inSymbol = KNOWN_MINT_SYMBOLS[inputMint] ?? "TOKEN";
      const inDisplayText = formatSimulatedInputText({
        inputMint,
        inSymbol,
        amountUsd,
        simInAmountUi: sim.inAmountUi,
        inputAmountUi,
      });
      const impactSuffix =
        sim.priceImpactPct !== null ? ` · trượt giá ${sim.priceImpactPct.toFixed(2)}%` : "";
      const impactSuffixEn =
        sim.priceImpactPct !== null ? ` · ${sim.priceImpactPct.toFixed(2)}% impact` : "";

      const payload: ProtocolSimulateResponse = {
        ok: effectiveOk,
        protocol,
        protocolLabel,
        slot: sim.slot,
        unitsConsumed: sim.unitsConsumed,
        priceImpactPct: sim.priceImpactPct,
        inputMint, outputMint,
        inputDecimals: sim.inputDecimals, outputDecimals: sim.outputDecimals,
        signerBalanceLimited: dryRunQuoteVerified,
        inAmountUi: sim.inAmountUi,
        outAmountUi: sim.outAmountUi,
        outSymbol,
        routeLabels: sim.routeLabels,
        programsInvoked: sim.programsInvoked,
        programIdsInvoked: sim.programIdsInvoked,
        verificationScope: "bpf-tx-simulation",
        logs: sim.logs,
        verifiedProgramId: jupiterProgramInvoked ? PROTOCOL_PROGRAM_IDS.jupiter.programId : null,
        verifiedProgramName: jupiterProgramInvoked ? PROTOCOL_PROGRAM_IDS.jupiter.label : null,
        summaryVi: effectiveOk
          ? `✓ Đã xác thực tuyến Jupiter (${inDisplayText} → ~${outText}${impactSuffix}).`
          : `Mô phỏng Jupiter gặp cảnh báo/lỗi trên Solana Mainnet.`,
        summaryEn: effectiveOk
          ? `✓ Jupiter route verified (${inDisplayText} → ~${outText}${impactSuffixEn}).`
          : `Jupiter simulation flagged an on-chain error or warning.`,
        warningVi: warningVi ?? (dryRunQuoteVerified ? "Ví mô phỏng thiếu số dư. Chỉ dùng báo giá cho Ví Demo." : null),
        warningEn: warningEn ?? (dryRunQuoteVerified ? "Unfunded simulator. Quote valid for Demo only." : null),
        deepLinkUrl: deepLink.url,
        deepLinkLabel: deepLink.label,
        solscanUrl: `https://solscan.io/account/${encodeURIComponent(simulatedSigner)}`,
        latencyMs: Math.max(1, Date.now() - startedAt),
        simulationMode,
        simulatedSigner,
        rpcEndpointLabel: sim.rpcEndpointLabel,
        auditVerdict: null,
        lpDepositSplit: null,
      };

      return NextResponse.json(payload, { status: 200, headers: NO_STORE_HEADERS });
    }

    // 3, 4, 5. REAL PROTOCOL CPI SIMULATION (ORCA / RAYDIUM / METEORA / JITO / KAMINO)
    // Strictly builds a REAL VersionedTransaction via the official protocol SDK and runs
    // Solana Mainnet `simulateTransaction` verifying the ACTUAL protocol program ID was invoked.
    // NEVER falls back to `getAccountInfo`-only symbolic success!
    const validActionKinds = new Set<string>([
      "swap",
      "buy",
      "sell",
      "stake",
      "unstake",
      "kamino-supply",
      "kamino-borrow",
      "kamino-repay",
      "kamino-withdraw",
      "lp-deposit",
      "lp-withdraw",
    ]);
    const normalizedRawActionKind =
      rawActionKind === "kamino-collateral" ? "kamino-borrow" : rawActionKind;
    let resolvedActionKind: ProtocolTxActionKind | undefined =
      validActionKinds.has(normalizedRawActionKind)
        ? (normalizedRawActionKind as ProtocolTxActionKind)
        : undefined;
    if (!resolvedActionKind) {
      if (protocol === "jito") {
        resolvedActionKind =
          inputMint === JITOSOL_MINT && outputMint === SOL_MINT
            ? "unstake"
            : "stake";
      } else if (protocol === "kamino") {
        const explicitOutSym = data.outputSymbol?.trim() ?? "";
        const isVault =
          /^k(?:usdc|usdt|sol|pyusd|jitosol|msol|usds)$/i.test(explicitOutSym) ||
          /\b(?:vault|earn|supply|lend)\b/i.test(explicitOutSym);
        resolvedActionKind =
          isVault || USD_PEGGED_MINTS.has(inputMint)
            ? "kamino-supply"
            : "kamino-borrow";
      } else {
        resolvedActionKind = "lp-deposit";
      }
    } else if (protocol === "kamino" && normalizedRawActionKind === "lp-withdraw") {
      resolvedActionKind = "kamino-withdraw";
    }

    const pair = {
      inputMint:
        protocol === "jito" && !data.inputMint
          ? resolvedActionKind === "unstake"
            ? JITOSOL_MINT
            : SOL_MINT
          : inputMint,
      outputMint:
        protocol === "jito"
          ? data.outputMint ??
            (resolvedActionKind === "unstake" ? SOL_MINT : JITOSOL_MINT)
          : protocol === "kamino"
            ? data.outputMint ?? USDC_MINT
            : outputMint,
    };
    const txBuildRes = await buildProtocolTransaction({
      protocol,
      actionKind: resolvedActionKind,
      userPublicKey: simulatedSigner,
      ...pair,
      outputSymbol:
        protocol === "orca" || protocol === "raydium" || protocol === "meteora"
          ? rawOutSymbol.includes("/")
            ? rawOutSymbol
            : outSymbol
          : data.outputSymbol ?? outSymbol,
      poolAddress,
      amountUsd,
      inputAmountUi,
      collateralAmountUi,
      collateralAmountUsd: data.collateralAmountUsd,
      borrowOnly,
      borrowAmountUsd,
      rangePct,
      lowerRangePct,
      upperRangePct,
      slippageBps: Math.max(10, Math.min(500, slippageBps)),
      priorityFeeTier: "auto",
      jitoMev: false,
      riskOverrideConfirmed: false,
      dryRunMode: simulationMode === "public-dry-run",
    });

    const sim = txBuildRes.simulation;
    const payload: ProtocolSimulateResponse = {
      ok: txBuildRes.ok && sim.targetProgramInvoked,
      protocol,
      protocolLabel: txBuildRes.protocolLabel,
      slot: sim.slot,
      unitsConsumed: sim.unitsConsumed,
      priceImpactPct: txBuildRes.priceImpactPct,
      ...pair,
      dryRunResized: txBuildRes.dryRunResized,
      signerBalanceLimited: sim.signerBalanceLimited,
      inAmountUi: txBuildRes.inAmountUi,
      outAmountUi: txBuildRes.outAmountUi,
      outSymbol: txBuildRes.outSymbol ?? outSymbol,
      routeLabels: txBuildRes.routeLabels,
      // Strictly report ONLY real BPF programs invoked inside simulateTransaction!
      programsInvoked: sim.programsInvoked,
      programIdsInvoked: sim.programIdsInvoked ?? [],
      verifiedAccounts: [
        {
          address: txBuildRes.poolAddress || txBuildRes.verifiedProgramId,
          label: txBuildRes.verifiedProgramName,
          executable: !txBuildRes.poolAddress,
          owner: txBuildRes.verifiedProgramId,
        },
      ],
      verificationScope: "bpf-tx-simulation",
      logs: sim.logs,
      verifiedProgramId: txBuildRes.verifiedProgramId,
      verifiedProgramName: txBuildRes.verifiedProgramName,
      summaryVi: txBuildRes.summaryVi,
      summaryEn: txBuildRes.summaryEn,
      warningVi: txBuildRes.warningVi,
      warningEn: txBuildRes.warningEn,
      deepLinkUrl: txBuildRes.deepLinkUrl,
      deepLinkLabel: txBuildRes.deepLinkLabel,
      solscanUrl: txBuildRes.solscanUrl,
      latencyMs: Math.max(1, Date.now() - startedAt),
      simulationMode,
      simulatedSigner,
      rpcEndpointLabel: sim.rpcEndpointLabel,
      auditVerdict: null,
      lpDepositSplit: txBuildRes.lpDepositSplit,
    };

    return NextResponse.json(payload, { status: 200, headers: NO_STORE_HEADERS });
  } catch (err) {
    const errMsg = sanitizeRpcErrorMessage(
      err,
      "Protocol simulation request failed"
    );
    return failureResponse(502, errMsg);
  }
}
