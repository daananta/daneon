import { NextRequest, NextResponse } from "next/server";
import { fetchTokenSafetyAndTrades, getCoinGeckoApiConfig } from "@/lib/coingecko";
import { computeClmmBaseWeight } from "@/lib/harness/quant-calculator";
import {
  extractInvokedProgramsFromLogs,
  MAX_SIMULATION_LOG_LINES,
  PUBLIC_DRY_RUN_SIGNER,
  resolveSolanaRpcCandidates,
  sanitizeRpcEndpointLabel,
  summarizeSimulationError,
} from "@/lib/jupiter-simulate";
import {
  buildProtocolDeepLink,
  computeClmmDepositPreview,
  isExpectedPublicDryRunQuoteVerified,
  JITOSOL_MINT,
  KNOWN_PROTOCOL_OWNER_LABELS,
  PROTOCOL_LABELS,
  PROTOCOL_PROGRAM_IDS,
  ProtocolSimulateRequestSchema,
  resolveEffectiveMints,
  type ProtocolSimulateResponse,
} from "@/lib/protocol-simulate";
import {
  checkRateLimit,
  getClientIp,
  readJsonBodyWithLimit,
  setBoundedMap,
} from "@/lib/rate-limit";
import { uiAmountToRawString } from "@/lib/swap-utils";
import {
  evaluatePreTradeVerdict,
  fetchJupiterLiveQuote,
  fetchSolanaMintOnChainIntel,
  formatPreTradeVerdictHeadline,
  KNOWN_MINT_DECIMALS,
  normalizeJupiterPriceImpactPct,
  parseCoinGeckoAuthorityFlag,
  SOL_MINT,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  USDC_MINT,
} from "@/lib/solana-onchain";

const USD_PEGGED_INPUT_MINTS = new Set<string>([
  USDC_MINT,
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", // USDT
  "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo", // PYUSD
  "USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA", // USDS
]);

export type { ProtocolSimulateResponse };
export const maxDuration = 60;

const JUPITER_QUOTE_URL = "https://lite-api.jup.ag/swap/v1/quote";
const JUPITER_SWAP_URL = "https://lite-api.jup.ag/swap/v1/swap";
const JUPITER_TIMEOUT_MS = 8_000;
const RPC_TIMEOUT_MS = 7_500;
const POOL_META_TIMEOUT_MS = 4_500;

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store",
} as const;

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

interface AccountVerifyResult {
  exists: boolean;
  executable: boolean;
  owner: string | null;
  ownerLabel: string | null;
  slot: number | null;
  rpcEndpointLabel: string;
  error: string | null;
}

interface JupiterMainnetSimResult {
  ok: boolean;
  slot: number | null;
  unitsConsumed: number | null;
  inAmountUi: number | null;
  outAmountUi: number | null;
  priceImpactPct: number | null;
  routeLabels: string[];
  programsInvoked: string[];
  logs: string[];
  errSummary: string | null;
  rpcEndpointLabel: string;
  impliedSpotPriceUsd: number | null;
}

function sanitizeRpcErrorMessage(raw: unknown, fallback: string): string {
  const msg =
    raw instanceof Error
      ? raw.message
      : typeof raw === "string"
        ? raw
        : "";
  if (!msg) return fallback;
  const firstLine = msg.split(/\r?\n/)[0]?.trim() ?? "";
  if (!firstLine) return fallback;
  if (
    /this operation was aborted|the operation was aborted|aborterror|timeout(?:error)?|timed?\s*out/i.test(
      firstLine
    )
  ) {
    return "Solana RPC request timed out";
  }
  const scrubbed = firstLine
    .replace(/https?:\/\/[^\s"'<>]+/gi, (match) => {
      try {
        return new URL(match).hostname;
      } catch {
        return "[rpc-endpoint]";
      }
    })
    .replace(/wss?:\/\/[^\s"'<>]+/gi, "[ws-endpoint]")
    .replace(
      /(api[-_]?key|token|secret|auth|password)\s*[=:]\s*[^\s&;,]+/gi,
      "$1=[redacted]"
    )
    .replace(/\bat\s+\S+\s+\([^)]+\)/g, "")
    .trim();
  if (!scrubbed) return fallback;
  return scrubbed.length > 200 ? `${scrubbed.slice(0, 197)}...` : scrubbed;
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
      cache: "no-store",
    });
  } finally {
    clearTimeout(timer);
  }
}

async function resolveMintDecimals(mint: string): Promise<number> {
  const immutable = CORE_IMMUTABLE_DECIMALS[mint];
  if (typeof immutable === "number") return immutable;
  const cached = liveDecimalsCache.get(mint);
  if (typeof cached === "number") return cached;
  try {
    const intel = await fetchSolanaMintOnChainIntel(mint);
    if (
      intel.ok &&
      typeof intel.decimals === "number" &&
      intel.decimals >= 0 &&
      intel.decimals <= 18
    ) {
      setBoundedMap(liveDecimalsCache, mint, intel.decimals);
      return intel.decimals;
    }
  } catch {
    // Fall back cleanly to static registry if RPC is unavailable
  }
  const fallback = KNOWN_MINT_DECIMALS[mint];
  return typeof fallback === "number" ? fallback : 6;
}

async function verifySolanaAccountOnChain(
  address: string
): Promise<AccountVerifyResult> {
  const candidates = resolveSolanaRpcCandidates(process.env.SOLANA_RPC_URL);
  let lastError = "Unable to verify account on Solana Mainnet RPC";
  let lastLabel =
    candidates.length > 0 ? sanitizeRpcEndpointLabel(candidates[0]) : "solana-rpc";

  for (const rpcUrl of candidates) {
    const rpcLabel = sanitizeRpcEndpointLabel(rpcUrl);
    lastLabel = rpcLabel;
    try {
      const res = await fetchWithTimeout(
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
            method: "getAccountInfo",
            params: [address, { encoding: "base64", commitment: "processed" }],
          }),
        },
        RPC_TIMEOUT_MS
      );
      if (res.status === 429 || res.status >= 500 || !res.ok) {
        lastError = `${rpcLabel} returned HTTP ${res.status}`;
        continue;
      }

      const json = (await res.json()) as {
        result?: {
          context?: { slot?: number };
          value?: {
            executable?: boolean;
            owner?: string;
            lamports?: number;
          } | null;
        };
        error?: { message?: string };
      };
      if (json.error && !json.result) {
        lastError = sanitizeRpcErrorMessage(
          json.error.message,
          `${rpcLabel} RPC error`
        );
        continue;
      }

      const slot =
        typeof json.result?.context?.slot === "number"
          ? json.result.context.slot
          : null;
      const val = json.result?.value ?? null;
      const owner = typeof val?.owner === "string" ? val.owner : null;
      const ownerLabel = owner
        ? KNOWN_PROTOCOL_OWNER_LABELS[owner] ??
          `${owner.slice(0, 4)}…${owner.slice(-4)}`
        : null;

      return {
        exists: val !== null,
        executable: Boolean(val?.executable),
        owner,
        ownerLabel,
        slot,
        rpcEndpointLabel: rpcLabel,
        error: val === null ? "Account not found on Solana Mainnet" : null,
      };
    } catch (err) {
      lastError = `${rpcLabel}: ${sanitizeRpcErrorMessage(
        err,
        "RPC request failed"
      )}`;
    }
  }

  return {
    exists: false,
    executable: false,
    owner: null,
    ownerLabel: null,
    slot: null,
    rpcEndpointLabel: lastLabel,
    error: lastError,
  };
}

async function fetchPoolLiveMeta(
  poolAddress?: string
): Promise<{
  tvlUsd: number | null;
  priceUsd: number | null;
  volume24hUsd: number | null;
  txns24h: number | null;
}> {
  if (!poolAddress) {
    return { tvlUsd: null, priceUsd: null, volume24hUsd: null, txns24h: null };
  }
  const cgCfg = getCoinGeckoApiConfig();
  const path = `/networks/solana/pools/${encodeURIComponent(poolAddress)}`;

  const urls: Array<{ url: string; headers: Record<string, string> }> = [];
  if (cgCfg.tierMode === "pro") {
    urls.push({
      url: `${cgCfg.onchainBaseUrl}${path}`,
      headers: cgCfg.onchainHeaders,
    });
  }
  urls.push({
    url: `https://api.geckoterminal.com/api/v2${path}`,
    headers: { Accept: "application/json;version=20230302" },
  });

  for (const target of urls) {
    try {
      const res = await fetchWithTimeout(
        target.url,
        { method: "GET", headers: target.headers },
        POOL_META_TIMEOUT_MS
      );
      if (!res.ok) continue;
      const json = (await res.json()) as {
        data?: {
          attributes?: {
            reserve_in_usd?: string | number | null;
            base_token_price_usd?: string | number | null;
            volume_usd?: { h24?: string | number | null } | null;
            transactions?: {
              h24?: { buys?: number | null; sells?: number | null } | null;
            } | null;
          };
        };
      };
      const attrs = json.data?.attributes;
      const tvl = Number(attrs?.reserve_in_usd);
      const price = Number(attrs?.base_token_price_usd);
      const vol24h = Number(attrs?.volume_usd?.h24);
      const buys24h = Number(attrs?.transactions?.h24?.buys ?? NaN);
      const sells24h = Number(attrs?.transactions?.h24?.sells ?? NaN);
      const txns24h =
        Number.isFinite(buys24h) || Number.isFinite(sells24h)
          ? Math.max(0, (Number.isFinite(buys24h) ? buys24h : 0) + (Number.isFinite(sells24h) ? sells24h : 0))
          : null;
      return {
        tvlUsd: Number.isFinite(tvl) && tvl > 0 ? tvl : null,
        priceUsd: Number.isFinite(price) && price > 0 ? price : null,
        volume24hUsd: Number.isFinite(vol24h) && vol24h > 0 ? vol24h : null,
        txns24h,
      };
    } catch {
      // Try next endpoint cleanly
    }
  }

  return { tvlUsd: null, priceUsd: null, volume24hUsd: null, txns24h: null };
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
  if (
    typeof inputAmountUi === "number" &&
    Number.isFinite(inputAmountUi) &&
    inputAmountUi > 0
  ) {
    const raw = uiAmountToRawString(inputAmountUi, inDecimals);
    return { amountRaw: raw === "0" ? "1" : raw, inDecimals, error: null };
  }
  if (USD_PEGGED_INPUT_MINTS.has(inputMint)) {
    const raw = uiAmountToRawString(Math.max(0.01, amountUsd), inDecimals);
    return { amountRaw: raw === "0" ? "1" : raw, inDecimals, error: null };
  }

  // Non-stablecoin inputMint: convert USD notional to inputMint raw atoms via Jupiter quote (USDC -> inputMint)
  try {
    const usdcAtoms = uiAmountToRawString(Math.max(1, amountUsd), 6);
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
      /^\d+$/.test(priceQuoteJson.outAmount) &&
      BigInt(priceQuoteJson.outAmount) > BigInt(0)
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
      logs: [],
      errSummary:
        resolvedInput.error || "Unable to compute valid raw input amount for swap",
      rpcEndpointLabel: "lite-api.jup.ag",
      impliedSpotPriceUsd: null,
    };
  }

  const inRawNum = Number(resolvedInput.amountRaw);
  const inAmountUi =
    Number.isFinite(inRawNum) && inRawNum > 0
      ? Number(
          (inRawNum / 10 ** resolvedInput.inDecimals).toFixed(
            resolvedInput.inDecimals >= 8 ? 6 : 4
          )
        )
      : null;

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
  if (!quoteRes.ok || !quoteJson?.outAmount) {
    return {
      ok: false,
      slot: null,
      unitsConsumed: null,
      inAmountUi,
      outAmountUi: null,
      priceImpactPct: null,
      routeLabels: [],
      programsInvoked: [],
      logs: [],
      errSummary: sanitizeRpcErrorMessage(
        quoteJson?.error,
        `Jupiter quote unavailable (HTTP ${quoteRes.status})`
      ),
      rpcEndpointLabel: "lite-api.jup.ag",
      impliedSpotPriceUsd: null,
    };
  }

  const outRawNum = Number(quoteJson.outAmount);
  const outAmountUi =
    Number.isFinite(outRawNum) && outRawNum > 0
      ? Number((outRawNum / 10 ** outDecimals).toFixed(outDecimals >= 8 ? 6 : 4))
      : null;
  const priceImpactPct = normalizeJupiterPriceImpactPct(
    quoteJson.priceImpactPct
  );
  const routeLabels = Array.from(
    new Set(
      (quoteJson.routePlan ?? [])
        .map((hop) => hop?.swapInfo?.label?.trim())
        .filter((label): label is string => Boolean(label))
    )
  );
  const impliedSpotPriceUsd =
    USD_PEGGED_INPUT_MINTS.has(inputMint) && outAmountUi !== null && outAmountUi > 0
      ? amountUsd / outAmountUi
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
      logs: [],
      errSummary: sanitizeRpcErrorMessage(
        swapJson?.error,
        `Jupiter swap transaction build failed (HTTP ${swapRes.status})`
      ),
      rpcEndpointLabel: "lite-api.jup.ag",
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

        if (rpcRes.status === 429 || rpcRes.status >= 500 || !rpcRes.ok) {
          lastRpcError = `${rpcLabel} returned HTTP ${rpcRes.status}`;
          continue;
        }

        const rpcJson = (await rpcRes.json()) as RawRpcSimulateResponse;
        if (rpcJson.error && !rpcJson.result?.value) {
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
        const rpcErr = value.err ?? null;
        const errSummary = summarizeSimulationError(rpcErr, fullLogs);
        const slot =
          typeof rpcJson.result?.context?.slot === "number"
            ? rpcJson.result.context.slot
            : null;
        const unitsConsumed =
          typeof value.unitsConsumed === "number" ? value.unitsConsumed : null;

        return {
          ok: rpcErr === null,
          slot,
          unitsConsumed,
          inAmountUi,
          outAmountUi,
          priceImpactPct,
          routeLabels,
          programsInvoked,
          logs,
          errSummary,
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
  if (USD_PEGGED_INPUT_MINTS.has(inputMint)) {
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

  const bodyRes = await readJsonBodyWithLimit(request, 65_536);
  if (!bodyRes.ok) {
    return NextResponse.json(
      { error: bodyRes.error },
      { status: bodyRes.status, headers: NO_STORE_HEADERS }
    );
  }
  const rawBody = bodyRes.data;

  const parsed = ProtocolSimulateRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "Invalid protocol simulation parameters",
        details: parsed.error.issues.map((issue) => issue.message),
      },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const rawInputAmountUi =
    typeof rawBody === "object" &&
    rawBody !== null &&
    "inputAmountUi" in rawBody
      ? Number((rawBody as Record<string, unknown>).inputAmountUi)
      : NaN;
  const inputAmountUi =
    Number.isFinite(rawInputAmountUi) &&
    rawInputAmountUi > 0 &&
    rawInputAmountUi <= 1_000_000_000
      ? rawInputAmountUi
      : undefined;
  const rawActionKind =
    typeof rawBody === "object" &&
    rawBody !== null &&
    "actionKind" in rawBody &&
    typeof (rawBody as Record<string, unknown>).actionKind === "string"
      ? ((rawBody as Record<string, unknown>).actionKind as string).trim()
      : "";

  const data = parsed.data;
  const {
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

  try {
    // 1. SOLANA RPC PRE-TRADE AUDIT
    if (protocol === "solana-audit") {
      const [onChain, cgSafety, poolMeta] = await Promise.all([
        fetchSolanaMintOnChainIntel(outputMint),
        fetchTokenSafetyAndTrades(outputMint, poolAddress || "", outSymbol),
        fetchPoolLiveMeta(poolAddress),
      ]);
      const jupRes =
        outputMint !== USDC_MINT
          ? await fetchJupiterLiveQuote({
              outputMint,
              amountUsd,
              poolReserveUsd: poolMeta.tvlUsd ?? 1_000_000,
              feeBps: 25,
            }).catch(() => null)
          : null;

      const mintAuthorityActive = onChain.ok
        ? Boolean(onChain.mintAuthority)
        : parseCoinGeckoAuthorityFlag(cgSafety.mintAuthority);
      const freezeAuthorityActive = onChain.ok
        ? Boolean(onChain.freezeAuthority)
        : parseCoinGeckoAuthorityFlag(cgSafety.freezeAuthority);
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
      const jupUnroutable =
        jupRes?.quote?.source === "amm-fallback" &&
        Number(jupRes.quote.outAmount ?? "0") <= 0;
      const jupiterImpactPct =
        !jupUnroutable &&
        jupRes?.quote?.source === "jupiter-live" &&
        typeof jupRes.quote.priceImpactPct === "number"
          ? jupRes.quote.priceImpactPct
          : null;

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
        noSellLiquidity: jupUnroutable,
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

      const dryRunQuoteVerified = isExpectedPublicDryRunQuoteVerified({
        simulationMode,
        ok: sim.ok,
        outAmountUi: sim.outAmountUi,
        errSummary: sim.errSummary,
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

      const dryRunLogs = dryRunQuoteVerified
        ? [
            "[DaNeon] Live Jupiter v6 quote verified; public dry-run signer has 0 balance (connect funded wallet for full BPF transfer).",
            ...sim.logs.filter(
              (line) => !/failed:\s*custom program error:\s*0x1788/i.test(line)
            ),
          ]
        : sim.logs;

      const payload: ProtocolSimulateResponse = {
        ok: effectiveOk,
        protocol,
        protocolLabel,
        slot: sim.slot,
        unitsConsumed: sim.unitsConsumed,
        priceImpactPct: sim.priceImpactPct,
        inAmountUi: sim.inAmountUi,
        outAmountUi: sim.outAmountUi,
        outSymbol,
        routeLabels: sim.routeLabels,
        programsInvoked: sim.programsInvoked,
        verificationScope: "bpf-tx-simulation",
        logs: dryRunLogs,
        verifiedProgramId: PROTOCOL_PROGRAM_IDS.jupiter.programId,
        verifiedProgramName: PROTOCOL_PROGRAM_IDS.jupiter.label,
        summaryVi: effectiveOk
          ? `✓ Đã xác thực tuyến Jupiter (${inDisplayText} → ~${outText}${impactSuffix}).`
          : `Mô phỏng Jupiter gặp cảnh báo/lỗi trên Solana Mainnet.`,
        summaryEn: effectiveOk
          ? `✓ Jupiter route verified (${inDisplayText} → ~${outText}${impactSuffixEn}).`
          : `Jupiter simulation flagged an on-chain error or warning.`,
        warningVi,
        warningEn,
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

    // 3. ORCA / RAYDIUM / METEORA CONCENTRATED LP (Pool Account Verify + Exact V3 Prep Leg Sim + V3 Split Math)
    if (protocol === "orca" || protocol === "raydium" || protocol === "meteora") {
      const targetAccount = poolAddress || PROTOCOL_PROGRAM_IDS[protocol].programId;
      const effectiveRangePct = rangePct ?? 15;
      const effectiveLowerPct = lowerRangePct ?? effectiveRangePct;
      const effectiveUpperPct = upperRangePct ?? effectiveRangePct;
      // Exact scale-invariant Uniswap V3 / Orca initial base-asset fraction (NOT hardcoded 50%!)
      const exactBaseWeight = computeClmmBaseWeight(
        effectiveLowerPct,
        effectiveUpperPct
      );
      const exactBaseLegUsd = Math.max(1, amountUsd * exactBaseWeight);

      const [accountCheck, poolMeta, baseLegSim] = await Promise.all([
        verifySolanaAccountOnChain(targetAccount),
        fetchPoolLiveMeta(poolAddress),
        outputMint !== USDC_MINT
          ? runRealJupiterMainnetSimulation({
              inputMint: USDC_MINT,
              outputMint,
              amountUsd: exactBaseLegUsd,
              slippageBps,
              simulatedSigner,
            })
          : Promise.resolve(null),
      ]);

      const liveSpotPrice =
        poolMeta.priceUsd ??
        baseLegSim?.impliedSpotPriceUsd ??
        (outputMint === USDC_MINT ? 1 : 0);

      const poolVerifiedOnChain = accountCheck.exists;
      const verifiedProgramId = poolAddress
        ? accountCheck.owner || PROTOCOL_PROGRAM_IDS[protocol].programId
        : PROTOCOL_PROGRAM_IDS[protocol].programId;
      const verifiedProgramName = poolAddress
        ? accountCheck.ownerLabel || PROTOCOL_PROGRAM_IDS[protocol].label
        : PROTOCOL_PROGRAM_IDS[protocol].label;

      const lpDepositSplit =
        liveSpotPrice > 0
          ? computeClmmDepositPreview(
              amountUsd,
              liveSpotPrice,
              effectiveRangePct,
              outSymbol,
              {
                lowerRangePct: effectiveLowerPct,
                upperRangePct: effectiveUpperPct,
                poolVerifiedOnChain,
                poolOwnerProgram: verifiedProgramName,
              }
            )
          : null;

      const impactWarn = buildHighImpactWarning(
        baseLegSim?.priceImpactPct ?? null
      );
      const baseLegSoftOk =
        baseLegSim === null ||
        baseLegSim.ok ||
        isExpectedPublicDryRunQuoteVerified({
          simulationMode,
          ok: baseLegSim.ok,
          outAmountUi: baseLegSim.outAmountUi,
          errSummary: baseLegSim.errSummary,
        });
      const ok = poolVerifiedOnChain && baseLegSoftOk;

      const warningVi =
        impactWarn.warningVi ??
        (!poolVerifiedOnChain
          ? `Không xác minh được tài khoản pool/program ${protocolLabel} trên Mainnet RPC.`
          : baseLegSim && !baseLegSoftOk && baseLegSim.errSummary
            ? `Nhánh mua ${outSymbol} chuẩn bị nạp LP gặp cảnh báo: ${baseLegSim.errSummary}`
            : null);
      const warningEn =
        impactWarn.warningEn ??
        (!poolVerifiedOnChain
          ? `Could not verify ${protocolLabel} pool/program account on Mainnet RPC.`
          : baseLegSim && !baseLegSoftOk && baseLegSim.errSummary
            ? `Base-leg ${outSymbol} prep swap warning: ${baseLegSim.errSummary}`
            : null);

      // Strictly report ONLY BPF CPI programs actually invoked by simulateTransaction (never inject unexecuted LP CPIs!)
      const actualProgramsInvoked = baseLegSim?.programsInvoked ?? [];

      const lpDryRunVerified =
        baseLegSim !== null &&
        !baseLegSim.ok &&
        isExpectedPublicDryRunQuoteVerified({
          simulationMode,
          ok: baseLegSim.ok,
          outAmountUi: baseLegSim.outAmountUi,
          errSummary: baseLegSim.errSummary,
        });
      const lpLogs = lpDryRunVerified
        ? [
            "[DaNeon] Live Jupiter v6 quote and on-chain pool verified; public dry-run signer has 0 balance for BPF transfer.",
            ...(baseLegSim?.logs ?? []).filter(
              (line) => !/failed:\s*custom program error:\s*0x1788/i.test(line)
            ),
          ]
        : (baseLegSim?.logs ?? []);

      const payload: ProtocolSimulateResponse = {
        ok,
        protocol,
        protocolLabel,
        slot: baseLegSim?.slot ?? accountCheck.slot,
        unitsConsumed: baseLegSim?.unitsConsumed ?? null,
        priceImpactPct: baseLegSim?.priceImpactPct ?? null,
        outAmountUi: lpDepositSplit
          ? lpDepositSplit.baseTokenAmount
          : (baseLegSim?.outAmountUi ?? null),
        outSymbol,
        routeLabels: baseLegSim?.routeLabels ?? [],
        programsInvoked: actualProgramsInvoked,
        verifiedAccounts: [
          {
            address: targetAccount,
            label: verifiedProgramName,
            executable: accountCheck.executable,
            owner: accountCheck.owner,
          },
        ],
        verificationScope:
          baseLegSim === null ? "account-verify-only" : "account-verify-plus-swap-sim",
        logs: lpLogs,
        verifiedProgramId,
        verifiedProgramName,
        summaryVi: lpDepositSplit
          ? `Xác minh tài khoản ${verifiedProgramName} (getAccountInfo) + mô phỏng swap nhánh cơ sở: tỷ lệ nạp V3 ${lpDepositSplit.baseTokenAmount.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${outSymbol} + $${lpDepositSplit.quoteUsdAmount.toLocaleString("en-US", { maximumFractionDigits: 2 })} USDC cho vùng ±${effectiveRangePct}% (không gọi CPI openPosition trực tiếp).`
          : `Đã xác minh tài khoản ${verifiedProgramName} (getAccountInfo) trên Solana Mainnet cho kế hoạch LP $${Math.round(amountUsd).toLocaleString("en-US")}.`,
        summaryEn: lpDepositSplit
          ? `Verified ${verifiedProgramName} account (getAccountInfo) + base-leg swap dry-run: V3 split ${lpDepositSplit.baseTokenAmount.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${outSymbol} + $${lpDepositSplit.quoteUsdAmount.toLocaleString("en-US", { maximumFractionDigits: 2 })} USDC for ±${effectiveRangePct}% (LP deposit CPI not executed).`
          : `Verified ${verifiedProgramName} account (getAccountInfo) on Solana Mainnet for $${Math.round(amountUsd).toLocaleString("en-US")} LP plan.`,
        warningVi,
        warningEn,
        deepLinkUrl: deepLink.url,
        deepLinkLabel: deepLink.label,
        solscanUrl: `https://solscan.io/account/${encodeURIComponent(
          poolAddress || PROTOCOL_PROGRAM_IDS[protocol].programId
        )}`,
        latencyMs: Math.max(1, Date.now() - startedAt),
        simulationMode: baseLegSim === null ? "rpc-verify" : simulationMode,
        simulatedSigner,
        rpcEndpointLabel:
          baseLegSim?.rpcEndpointLabel ?? accountCheck.rpcEndpointLabel,
        auditVerdict: null,
        lpDepositSplit,
      };

      return NextResponse.json(payload, { status: 200, headers: NO_STORE_HEADERS });
    }

    // 4. JITO LIQUID STAKING (Stake Pool Program Executable Verify + Live Jupiter Conversion Simulation)
    if (protocol === "jito") {
      const targetOutputMint = data.outputMint ?? JITOSOL_MINT;
      const targetSymbol = data.outputSymbol || "JitoSOL";

      const [programCheck, sim] = await Promise.all([
        verifySolanaAccountOnChain(PROTOCOL_PROGRAM_IDS.jito.programId),
        runRealJupiterMainnetSimulation({
          inputMint,
          outputMint: targetOutputMint,
          amountUsd,
          slippageBps,
          simulatedSigner,
          inputAmountUi,
        }),
      ]);

      const impactWarn = buildHighImpactWarning(sim.priceImpactPct);
      const jitoSoftOk =
        sim.ok ||
        isExpectedPublicDryRunQuoteVerified({
          simulationMode,
          ok: sim.ok,
          outAmountUi: sim.outAmountUi,
          errSummary: sim.errSummary,
        });
      const ok = programCheck.exists && programCheck.executable && jitoSoftOk;
      const warningVi =
        impactWarn.warningVi ??
        (!programCheck.executable
          ? "Không xác minh được Jito Stake Pool program trên Mainnet."
          : !jitoSoftOk && sim.errSummary
            ? `Lỗi mô phỏng đổi ${targetSymbol}: ${sim.errSummary}`
            : null);
      const warningEn =
        impactWarn.warningEn ??
        (!programCheck.executable
          ? "Could not verify Jito Stake Pool executable program on Mainnet."
          : !jitoSoftOk && sim.errSummary
            ? `${targetSymbol} swap simulation warning: ${sim.errSummary}`
            : null);

      const outText =
        sim.outAmountUi !== null
          ? `${sim.outAmountUi.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${targetSymbol}`
          : targetSymbol;
      const inSymbol = KNOWN_MINT_SYMBOLS[inputMint] ?? "USDC";
      const jitoInText = formatSimulatedInputText({
        inputMint,
        inSymbol,
        amountUsd,
        simInAmountUi: sim.inAmountUi,
        inputAmountUi,
      });

      const jitoDryRunNote =
        !sim.ok &&
        isExpectedPublicDryRunQuoteVerified({
          simulationMode,
          ok: sim.ok,
          outAmountUi: sim.outAmountUi,
          errSummary: sim.errSummary,
        });
      const jitoLogs = jitoDryRunNote
        ? [
            "[DaNeon] Live Jupiter v6 quote and Jito Stake Pool verified; public dry-run signer has 0 balance for BPF transfer.",
            ...sim.logs.filter(
              (line) => !/failed:\s*custom program error:\s*0x1788/i.test(line)
            ),
          ]
        : sim.logs;

      const payload: ProtocolSimulateResponse = {
        ok,
        protocol,
        protocolLabel,
        slot: sim.slot ?? programCheck.slot,
        unitsConsumed: sim.unitsConsumed,
        priceImpactPct: sim.priceImpactPct,
        inAmountUi: sim.inAmountUi,
        outAmountUi: sim.outAmountUi,
        outSymbol: targetSymbol,
        routeLabels: sim.routeLabels,
        // Strictly report ONLY BPF CPI programs actually invoked inside simulateTransaction
        programsInvoked: sim.programsInvoked,
        verifiedAccounts: [
          {
            address: PROTOCOL_PROGRAM_IDS.jito.programId,
            label: PROTOCOL_PROGRAM_IDS.jito.label,
            executable: programCheck.executable,
            owner: programCheck.owner,
          },
        ],
        verificationScope: "account-verify-plus-swap-sim",
        logs: jitoLogs,
        verifiedProgramId: PROTOCOL_PROGRAM_IDS.jito.programId,
        verifiedProgramName: PROTOCOL_PROGRAM_IDS.jito.label,
        summaryVi: `Xác minh program Jito Stake Pool (getAccountInfo) + mô phỏng swap Jupiter Mainnet: ${jitoInText} → ~${outText}.`,
        summaryEn: `Verified Jito Stake Pool program (getAccountInfo) + Jupiter swap dry-run: ${jitoInText} → ~${outText}.`,
        warningVi,
        warningEn,
        deepLinkUrl: deepLink.url,
        deepLinkLabel: deepLink.label,
        solscanUrl: `https://solscan.io/account/${encodeURIComponent(
          PROTOCOL_PROGRAM_IDS.jito.programId
        )}`,
        latencyMs: Math.max(1, Date.now() - startedAt),
        simulationMode,
        simulatedSigner,
        rpcEndpointLabel: sim.rpcEndpointLabel || programCheck.rpcEndpointLabel,
        auditVerdict: null,
        lpDepositSplit: null,
      };

      return NextResponse.json(payload, { status: 200, headers: NO_STORE_HEADERS });
    }

    // 5. KAMINO LEND (KLend Program Executable Verify + Optional Collateral Swap Sim only when swapping from USDC into a real collateral mint)
    const explicitOutSym = data.outputSymbol?.trim() ?? "";
    const isKaminoVaultSymbol =
      /^k(?:usdc|usdt|sol|pyusd|jitosol|msol|usds)$/i.test(explicitOutSym) ||
      /\b(?:vault|earn|supply|lend)\b/i.test(explicitOutSym);
    const isKaminoSupply =
      rawActionKind === "kamino-supply" ||
      (isKaminoVaultSymbol && USD_PEGGED_INPUT_MINTS.has(inputMint)) ||
      (Boolean(explicitOutSym) &&
        !data.outputMint &&
        USD_PEGGED_INPUT_MINTS.has(inputMint));
    const isKaminoRepay = rawActionKind === "kamino-repay";
    const isKaminoWithdraw = rawActionKind === "lp-withdraw";
    const shouldSimCollateralSwap =
      !isKaminoSupply &&
      !isKaminoRepay &&
      !isKaminoWithdraw &&
      !isKaminoVaultSymbol &&
      !USD_PEGGED_INPUT_MINTS.has(outputMint) &&
      inputMint === USDC_MINT &&
      outputMint !== USDC_MINT;
    const [kaminoCheck, collateralSim] = await Promise.all([
      verifySolanaAccountOnChain(PROTOCOL_PROGRAM_IDS.kamino.programId),
      shouldSimCollateralSwap
        ? runRealJupiterMainnetSimulation({
            inputMint: USDC_MINT,
            outputMint,
            amountUsd,
            slippageBps,
            simulatedSigner,
          })
        : Promise.resolve(null),
    ]);

    const impactWarn = buildHighImpactWarning(
      collateralSim?.priceImpactPct ?? null
    );
    const collateralSoftOk =
      collateralSim === null ||
      collateralSim.ok ||
      isExpectedPublicDryRunQuoteVerified({
        simulationMode,
        ok: collateralSim.ok,
        outAmountUi: collateralSim.outAmountUi,
        errSummary: collateralSim.errSummary,
      });
    const ok =
      kaminoCheck.exists && kaminoCheck.executable && collateralSoftOk;

    const warningVi =
      impactWarn.warningVi ??
      (!kaminoCheck.executable
        ? "Không xác minh được Kamino Lend program (KLend2…) trên Mainnet."
        : collateralSim && !collateralSoftOk && collateralSim.errSummary
          ? `Nhánh mua tài sản thế chấp ${outSymbol} báo cảnh báo: ${collateralSim.errSummary}`
          : null);
    const warningEn =
      impactWarn.warningEn ??
      (!kaminoCheck.executable
        ? "Could not verify Kamino Lend executable program (KLend2…) on Mainnet."
        : collateralSim && !collateralSoftOk && collateralSim.errSummary
          ? `Collateral leg ${outSymbol} simulation warning: ${collateralSim.errSummary}`
          : null);

    const isBorrowFromCollateral =
      !isKaminoSupply &&
      !isKaminoRepay &&
      !isKaminoWithdraw &&
      inputMint !== USDC_MINT &&
      outputMint === USDC_MINT;
    const collateralInSymbol = KNOWN_MINT_SYMBOLS[inputMint] ?? "SOL";
    const kaminoInDisplay = formatSimulatedInputText({
      inputMint,
      inSymbol: KNOWN_MINT_SYMBOLS[inputMint] ?? (USD_PEGGED_INPUT_MINTS.has(inputMint) ? "USDC" : "SOL"),
      amountUsd,
      simInAmountUi: null,
      inputAmountUi,
    });
    const outText =
      collateralSim?.outAmountUi !== null &&
      collateralSim?.outAmountUi !== undefined
        ? `${collateralSim.outAmountUi.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${outSymbol}`
        : `$${Math.round(amountUsd).toLocaleString("en-US")} ${outSymbol}`;

    const payload: ProtocolSimulateResponse = {
      ok,
      protocol: "kamino",
      protocolLabel,
      slot: collateralSim?.slot ?? kaminoCheck.slot,
      unitsConsumed: collateralSim?.unitsConsumed ?? null,
      priceImpactPct: collateralSim?.priceImpactPct ?? null,
      outAmountUi: collateralSim?.outAmountUi ?? null,
      outSymbol,
      routeLabels: collateralSim?.routeLabels ?? [],
      // Strictly report ONLY BPF CPI programs actually invoked inside simulateTransaction (never inject unexecuted KLend CPI!)
      programsInvoked: collateralSim?.programsInvoked ?? [],
      verifiedAccounts: [
        {
          address: PROTOCOL_PROGRAM_IDS.kamino.programId,
          label: PROTOCOL_PROGRAM_IDS.kamino.label,
          executable: kaminoCheck.executable,
          owner: kaminoCheck.owner,
        },
      ],
      verificationScope:
        collateralSim === null ? "account-verify-only" : "account-verify-plus-swap-sim",
      logs: collateralSim?.logs ?? [],
      verifiedProgramId: PROTOCOL_PROGRAM_IDS.kamino.programId,
      verifiedProgramName: PROTOCOL_PROGRAM_IDS.kamino.label,
      summaryVi: isKaminoSupply
        ? `Xác minh program Kamino Lend (getAccountInfo: KLend2… executable) cho lệnh gửi sinh lời ${kaminoInDisplay} (sẵn sàng mở Kamino Lend).`
        : isKaminoRepay
          ? `Xác minh program Kamino Lend (getAccountInfo: KLend2… executable) cho lệnh trả nợ ${kaminoInDisplay} (sẵn sàng mở Kamino Lend).`
          : isKaminoWithdraw
            ? `Xác minh program Kamino Lend (getAccountInfo: KLend2… executable) cho lệnh rút ${kaminoInDisplay} (sẵn sàng mở Kamino Lend).`
            : shouldSimCollateralSwap
              ? `Xác minh program Kamino Lend (getAccountInfo: KLend2… executable) + mô phỏng swap nhánh thế chấp ~${outText} (chưa gọi CPI deposit/borrow trực tiếp).`
              : isBorrowFromCollateral
                ? `Xác minh program Kamino Lend (getAccountInfo: KLend2… executable) cho lệnh thế chấp ${collateralInSymbol} & vay ~${outText} (sẵn sàng mở Kamino Lend).`
                : `Xác minh program Kamino Lend (getAccountInfo: KLend2… executable) cho nhánh nạp thế chấp ~${outText} (sẵn sàng mở Kamino Lend).`,
      summaryEn: isKaminoSupply
        ? `Verified Kamino Lend program (getAccountInfo: KLend2… executable) for ${kaminoInDisplay} supply deposit (ready on Kamino Lend).`
        : isKaminoRepay
          ? `Verified Kamino Lend program (getAccountInfo: KLend2… executable) for ${kaminoInDisplay} debt repayment (ready on Kamino Lend).`
          : isKaminoWithdraw
            ? `Verified Kamino Lend program (getAccountInfo: KLend2… executable) for ${kaminoInDisplay} withdrawal (ready on Kamino Lend).`
            : shouldSimCollateralSwap
              ? `Verified Kamino Lend program (getAccountInfo: KLend2… executable) + collateral swap dry-run ~${outText} (deposit/borrow CPI not executed).`
              : isBorrowFromCollateral
                ? `Verified Kamino Lend program (getAccountInfo: KLend2… executable) for ${collateralInSymbol} collateral & ~${outText} borrow leg (ready on Kamino Lend).`
                : `Verified Kamino Lend program (getAccountInfo: KLend2… executable) for ~${outText} collateral deposit leg (ready on Kamino Lend).`,
      warningVi,
      warningEn,
      deepLinkUrl: deepLink.url,
      deepLinkLabel: deepLink.label,
      solscanUrl: `https://solscan.io/account/${encodeURIComponent(
        PROTOCOL_PROGRAM_IDS.kamino.programId
      )}`,
      latencyMs: Math.max(1, Date.now() - startedAt),
      simulationMode: collateralSim === null ? "rpc-verify" : simulationMode,
      simulatedSigner,
      rpcEndpointLabel:
        collateralSim?.rpcEndpointLabel ?? kaminoCheck.rpcEndpointLabel,
      auditVerdict: null,
      lpDepositSplit: null,
    };

    return NextResponse.json(payload, { status: 200, headers: NO_STORE_HEADERS });
  } catch (err) {
    const errMsg = sanitizeRpcErrorMessage(
      err,
      "Protocol simulation request failed"
    );
    const failurePayload: ProtocolSimulateResponse = {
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
      verifiedProgramId:
        protocol === "solana-audit" || protocol === "reserve"
          ? null
          : PROTOCOL_PROGRAM_IDS[protocol].programId,
      verifiedProgramName: protocolLabel,
      summaryVi: `Mô phỏng ${protocolLabel} thất bại trên RPC.`,
      summaryEn: `${protocolLabel} RPC simulation failed.`,
      warningVi: errMsg,
      warningEn: errMsg,
      deepLinkUrl: deepLink.url,
      deepLinkLabel: deepLink.label,
      solscanUrl: `https://solscan.io/account/${encodeURIComponent(simulatedSigner)}`,
      latencyMs: Math.max(1, Date.now() - startedAt),
      simulationMode,
      simulatedSigner,
      rpcEndpointLabel: "solana-rpc",
      auditVerdict: null,
      lpDepositSplit: null,
    };
    return NextResponse.json(failurePayload, {
      status: 502,
      headers: NO_STORE_HEADERS,
    });
  }
}
