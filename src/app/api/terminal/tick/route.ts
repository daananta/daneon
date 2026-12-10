import { NextRequest, NextResponse } from "next/server";
import { getCoinGeckoApiConfig } from "@/lib/coingecko";
import { resolveSolanaRpcCandidates } from "@/lib/jupiter-simulate";
import { checkRateLimit, getClientIp, setBoundedMap } from "@/lib/rate-limit";
import { isValidSolanaPubkey } from "@/lib/solana-wallet-client";

const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const USDT_MINT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
const SOL_MINT = "So11111111111111111111111111111111111111112";

const JUPITER_QUOTE_URL = "https://lite-api.jup.ag/swap/v1/quote";
const TICK_CACHE_TTL_MS = 900;
const TICK_CACHE_CONTROL = "public, s-maxage=1, stale-while-revalidate=2";
const COINGECKO_FALLBACK_CACHE_TTL_MS = 15_000;
const COINGECKO_FALLBACK_CACHE_CONTROL =
  "public, s-maxage=15, stale-while-revalidate=30";
const JUPITER_TIMEOUT_MS = 2_800;
const RPC_DECIMALS_TIMEOUT_MS = 2_000;
const COINGECKO_TIMEOUT_MS = 3_500;

export interface TerminalTickPayload {
  priceUsd: number;
  prevPriceUsd: number | null;
  direction: "up" | "down" | "flat";
  timestampMs: number;
  source: "Jupiter · Solana" | "CoinGecko Pro" | "GeckoTerminal" | "USDC Peg";
  routeLabel?: string;
}

// Permanent in-memory decimals cache pre-populated with major Solana mints
const mintDecimalsCache = new Map<string, number>([
  [SOL_MINT, 9],
  [USDC_MINT, 6],
  [USDT_MINT, 6],
  ["cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij", 8], // cbBTC
  ["7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs", 8], // WETH
  ["JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", 6], // JUP
  ["DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", 5], // BONK
  ["EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm", 6], // WIF
  ["Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh", 8], // NVDAx
  ["5GgRAEmv8ZxF2PR5hY72Qs5x1bnQ6UK2RbTPoqJ3wSwW", 6], // PAXG (Token-2022)
  ["C6oFsE8nXRDThzrMEQ5SxaNFGKoyyfWDDVPw37JKvPTe", 8], // PAXG (Wormhole)
  ["2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo", 6], // PYUSD
  ["27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4", 6], // JLP
  ["mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So", 9], // mSOL
  ["J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn", 9], // jitoSOL
  ["4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R", 6], // RAY
  ["rndrizKT3MK1iimdxRdWabcF7Zg7AR5T4nud4EkHBof", 8], // RENDER
  ["HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3", 6], // PYTH
  ["orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE", 6], // ORCA
  ["jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL", 9], // JTO
]);

const KNOWN_SYMBOL_TO_MINT: Record<string, string> = {
  SOL: SOL_MINT,
  WSOL: SOL_MINT,
  USDC: USDC_MINT,
  USDT: USDT_MINT,
  CBBTC: "cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij",
  WETH: "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs",
  JUP: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
  BONK: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
  WIF: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm",
  NVDAX: "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh",
  PAXG: "C6oFsE8nXRDThzrMEQ5SxaNFGKoyyfWDDVPw37JKvPTe",
  PYUSD: "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo",
  JLP: "27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4",
  MSOL: "mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So",
  JITOSOL: "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn",
  RAY: "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R",
  RENDER: "rndrizKT3MK1iimdxRdWabcF7Zg7AR5T4nud4EkHBof",
  PYTH: "HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3",
  ORCA: "orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE",
  JTO: "jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL",
};

const poolToMintCache = new Map<string, string>();
const mintToPoolCache = new Map<string, string>();
const tickCache = new Map<
  string,
  { data: TerminalTickPayload; expiresAt: number }
>();
const inFlightTicks = new Map<string, Promise<TerminalTickPayload | null>>();
const prevPriceByKey = new Map<string, number>();

async function fetchJsonTimed(
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<unknown | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      ...init,
      signal: controller.signal,
      cache: "no-store",
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function resolveMintDecimals(mint: string): Promise<number | null> {
  const cached = mintDecimalsCache.get(mint);
  if (cached !== undefined) return cached;

  const rpcCandidates = resolveSolanaRpcCandidates(process.env.SOLANA_RPC_URL);
  for (const rpcUrl of rpcCandidates) {
    const json = (await fetchJsonTimed(
      rpcUrl,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "getAccountInfo",
          params: [mint, { encoding: "jsonParsed" }],
        }),
      },
      RPC_DECIMALS_TIMEOUT_MS
    )) as {
      result?: {
        value?: {
          data?: {
            parsed?: {
              info?: { decimals?: number };
            };
          };
        } | null;
      };
      error?: { code?: number; message?: string };
    } | null;

    if (!json || json.error) {
      continue;
    }

    const dec = json.result?.value?.data?.parsed?.info?.decimals;
    if (
      typeof dec === "number" &&
      Number.isInteger(dec) &&
      dec >= 0 &&
      dec <= 18
    ) {
      setBoundedMap(mintDecimalsCache, mint, dec);
      return dec;
    }

    // Definitive non-error RPC answer with null account means mint does not exist on-chain
    if (json.result && json.result.value === null) {
      return null;
    }
  }

  return null;
}

function isExcessiveJupiterImpact(
  rawImpact: string | number | null | undefined
): boolean {
  if (rawImpact === null || rawImpact === undefined || rawImpact === "") {
    return false;
  }
  const n = Number(rawImpact);
  if (!Number.isFinite(n)) return false;
  const abs = Math.abs(n);
  // Jupiter swap/v1/quote always returns fractional priceImpactPct (e.g. "0.35" = 35%, "1.05" = 105%);
  // reject any impact above 25%.
  return abs * 100 > 25;
}

async function fetchJupiterSlotPrice(
  mint: string
): Promise<{ priceUsd: number; routeLabel?: string } | null> {
  if (!mint) return null;

  // For USDT, quote 100 USDT -> USDC directly
  if (mint === USDT_MINT) {
    const url = `${JUPITER_QUOTE_URL}?inputMint=${USDT_MINT}&outputMint=${USDC_MINT}&amount=100000000&slippageBps=50`;
    const quote = (await fetchJsonTimed(
      url,
      { headers: { Accept: "application/json" } },
      JUPITER_TIMEOUT_MS
    )) as {
      outAmount?: string;
      priceImpactPct?: string | number | null;
      routePlan?: Array<{ swapInfo?: { label?: string } }>;
    } | null;

    if (isExcessiveJupiterImpact(quote?.priceImpactPct)) return null;
    const outRaw = Number(quote?.outAmount);
    if (!Number.isFinite(outRaw) || outRaw <= 0) return null;
    const priceUsd = outRaw / 1e6 / 100;
    if (!Number.isFinite(priceUsd) || priceUsd <= 0) return null;
    const routeLabel = quote?.routePlan?.[0]?.swapInfo?.label?.trim();
    return { priceUsd, ...(routeLabel ? { routeLabel } : {}) };
  }

  // For USDC itself, fall back cleanly to pool quote or 1.0
  if (mint === USDC_MINT) {
    return null;
  }

  const decimals = await resolveMintDecimals(mint);
  if (decimals === null) return null;

  // Quote $100 USDC (100_000_000 atoms) -> target mint
  const url = `${JUPITER_QUOTE_URL}?inputMint=${USDC_MINT}&outputMint=${encodeURIComponent(
    mint
  )}&amount=100000000&slippageBps=50`;

  const quote = (await fetchJsonTimed(
    url,
    { headers: { Accept: "application/json" } },
    JUPITER_TIMEOUT_MS
  )) as {
    outAmount?: string;
    priceImpactPct?: string | number | null;
    routePlan?: Array<{ swapInfo?: { label?: string } }>;
  } | null;

  if (isExcessiveJupiterImpact(quote?.priceImpactPct)) return null;

  const outRaw = Number(quote?.outAmount);
  if (!Number.isFinite(outRaw) || outRaw <= 0) return null;

  const outUi = outRaw / 10 ** decimals;
  if (!Number.isFinite(outUi) || outUi <= 0) return null;

  const priceUsd = 100 / outUi;
  if (!Number.isFinite(priceUsd) || priceUsd <= 0) return null;

  const routeLabel = quote?.routePlan?.[0]?.swapInfo?.label?.trim();
  return { priceUsd, ...(routeLabel ? { routeLabel } : {}) };
}

interface RawPoolPricePayload {
  data?: {
    attributes?: { base_token_price_usd?: string | number | null };
    relationships?: { base_token?: { data?: { id?: string } } };
  };
  included?: Array<{
    id?: string;
    attributes?: { address?: string; decimals?: number };
  }>;
}

async function fetchCoinGeckoPoolPrice(pool: string): Promise<{
  priceUsd: number;
  baseMint?: string;
  source: "CoinGecko Pro" | "GeckoTerminal";
} | null> {
  if (!pool) return null;
  const cgCfg = getCoinGeckoApiConfig();
  const hasProKey = cgCfg.tierMode === "pro";
  const path = `/networks/solana/pools/${encodeURIComponent(pool)}?include=base_token`;

  let json: RawPoolPricePayload | null = null;
  let resolvedSource: "CoinGecko Pro" | "GeckoTerminal" = "GeckoTerminal";

  if (hasProKey) {
    const proJson = (await fetchJsonTimed(
      `${cgCfg.onchainBaseUrl}${path}`,
      { headers: cgCfg.onchainHeaders },
      COINGECKO_TIMEOUT_MS
    )) as RawPoolPricePayload | null;
    if (proJson?.data?.attributes) {
      json = proJson;
      resolvedSource = "CoinGecko Pro";
    }
  }

  if (!json) {
    json = (await fetchJsonTimed(
      `https://api.geckoterminal.com/api/v2${path}`,
      { headers: { Accept: "application/json;version=20230302" } },
      COINGECKO_TIMEOUT_MS
    )) as RawPoolPricePayload | null;
    resolvedSource = "GeckoTerminal";
  }

  const rawPrice = Number(json?.data?.attributes?.base_token_price_usd);
  const baseRelId = json?.data?.relationships?.base_token?.data?.id;
  const baseInc = json?.included?.find((item) => item.id === baseRelId);
  const baseMint =
    baseInc?.attributes?.address ||
    (baseRelId ? baseRelId.replace(/^solana_/, "") : undefined);
  const baseDec = baseInc?.attributes?.decimals;

  if (baseMint) {
    setBoundedMap(poolToMintCache, pool, baseMint);
    setBoundedMap(mintToPoolCache, baseMint, pool);
    if (
      typeof baseDec === "number" &&
      Number.isInteger(baseDec) &&
      baseDec >= 0 &&
      baseDec <= 18
    ) {
      setBoundedMap(mintDecimalsCache, baseMint, baseDec);
    }
  }

  if (!Number.isFinite(rawPrice) || rawPrice <= 0) return null;
  return { priceUsd: rawPrice, baseMint, source: resolvedSource };
}

function normalizePrice(priceUsd: number): number {
  if (priceUsd >= 1) return Number(priceUsd.toFixed(4));
  if (priceUsd >= 0.01) return Number(priceUsd.toFixed(6));
  return Number(priceUsd.toPrecision(6));
}

function buildTickPayload(
  cacheKey: string,
  rawPriceUsd: number,
  source: TerminalTickPayload["source"],
  routeLabel?: string
): TerminalTickPayload {
  const priceUsd = normalizePrice(rawPriceUsd);
  const prevPriceUsd = prevPriceByKey.get(cacheKey) ?? null;
  const eps = Math.max(priceUsd * 1e-9, 1e-12);
  let direction: TerminalTickPayload["direction"] = "flat";
  if (prevPriceUsd !== null) {
    if (priceUsd - prevPriceUsd > eps) direction = "up";
    else if (prevPriceUsd - priceUsd > eps) direction = "down";
  }
  setBoundedMap(prevPriceByKey, cacheKey, priceUsd);

  return {
    priceUsd,
    prevPriceUsd,
    direction,
    timestampMs: Date.now(),
    source,
    ...(routeLabel ? { routeLabel } : {}),
  };
}

export async function GET(request: NextRequest) {
  const clientIp = getClientIp(request);
  const rl = checkRateLimit(`terminal-tick:${clientIp}`, {
    limit: 240,
    windowMs: 60_000,
  });
  if (!rl.ok) {
    return NextResponse.json(
      { error: "Too many live tick requests. Please wait a moment." },
      {
        status: 429,
        headers: {
          "Cache-Control": "no-store",
          "Retry-After": String(rl.retryAfterSec),
          "X-RateLimit-Remaining": "0",
        },
      }
    );
  }

  const sp = request.nextUrl.searchParams;
  const pool = (sp.get("pool") || "").trim();
  const rawMint = (sp.get("mint") || "").trim();
  const symbol = (sp.get("symbol") || "").trim().toUpperCase();

  if (!pool && !rawMint && !symbol) {
    return NextResponse.json(
      { error: "At least one of pool, mint, or symbol is required" },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }
  if (pool && !isValidSolanaPubkey(pool)) {
    return NextResponse.json(
      { error: "pool query parameter must be a valid Solana address" },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }
  if (rawMint && !isValidSolanaPubkey(rawMint)) {
    return NextResponse.json(
      { error: "mint query parameter must be a valid Solana address" },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }
  if (symbol.length > 24) {
    return NextResponse.json(
      { error: "symbol query parameter must be at most 24 characters" },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  const resolvedMint =
    rawMint ||
    (pool ? poolToMintCache.get(pool) : undefined) ||
    (symbol ? KNOWN_SYMBOL_TO_MINT[symbol] : undefined) ||
    "";

  // Never trust client-supplied (pool, mint) pairs blindly into global caches;
  // only verified on-chain CoinGecko/GeckoTerminal pool metadata populates poolToMintCache/mintToPoolCache.
  const effectivePool =
    pool || (resolvedMint ? mintToPoolCache.get(resolvedMint) : undefined) || "";

  const cacheKey = resolvedMint || effectivePool || symbol;
  const cached = tickCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    const cacheControl =
      cached.data.source !== "Jupiter · Solana"
        ? COINGECKO_FALLBACK_CACHE_CONTROL
        : TICK_CACHE_CONTROL;
    return NextResponse.json(cached.data, {
      headers: { "Cache-Control": cacheControl },
    });
  }

  let pending = inFlightTicks.get(cacheKey);
  const isOwner = !pending;
  if (!pending) {
    pending = (async (): Promise<TerminalTickPayload | null> => {
      let result: TerminalTickPayload | null = null;

      // Primary: ~180ms real-time Solana DEX slot quote via Jupiter
      if (resolvedMint) {
        const jup = await fetchJupiterSlotPrice(resolvedMint);
        if (jup) {
          result = buildTickPayload(
            cacheKey,
            jup.priceUsd,
            "Jupiter · Solana",
            jup.routeLabel
          );
        }
      }

      // Fallback / pool-to-mint discovery via CoinGecko Pro Onchain or public GeckoTerminal
      if (!result && effectivePool) {
        const cg = await fetchCoinGeckoPoolPrice(effectivePool);
        const mintMatches =
          !resolvedMint ||
          (Boolean(cg?.baseMint) && cg!.baseMint === resolvedMint);
        if (cg && mintMatches) {
          result = buildTickPayload(cacheKey, cg.priceUsd, cg.source);
        }
      }

      // USDC identity safeguard if baseMint is USDC without pool
      if (!result && resolvedMint === USDC_MINT) {
        result = buildTickPayload(cacheKey, 1.0, "USDC Peg");
      }

      if (result) {
        const ttlMs =
          result.source !== "Jupiter · Solana"
            ? COINGECKO_FALLBACK_CACHE_TTL_MS
            : TICK_CACHE_TTL_MS;
        setBoundedMap(tickCache, cacheKey, {
          data: result,
          expiresAt: Date.now() + ttlMs,
        });
      }

      return result;
    })();

    inFlightTicks.set(cacheKey, pending);
  }

  let payload: TerminalTickPayload | null = null;
  try {
    payload = await pending;
  } finally {
    if (isOwner && inFlightTicks.get(cacheKey) === pending) {
      inFlightTicks.delete(cacheKey);
    }
  }
  if (!payload) {
    return NextResponse.json(
      { error: "Unable to fetch live Solana price tick" },
      { status: 502, headers: { "Cache-Control": "no-store" } }
    );
  }

  const responseCacheControl =
    payload.source !== "Jupiter · Solana"
      ? COINGECKO_FALLBACK_CACHE_CONTROL
      : TICK_CACHE_CONTROL;

  return NextResponse.json(payload, {
    headers: { "Cache-Control": responseCacheControl },
  });
}
