import { fetchWithJupiterKey } from "@/lib/jupiter-gateway";
import { NextRequest, NextResponse } from "next/server";
import { includedById, solanaPoolIdentity } from "@/lib/market-risk/pool-identity";
import { measurement } from "@/lib/market-risk/pool-metrics";
import { classifyPoolHygiene, getCoinGeckoApiConfig } from "@/lib/coingecko";
import { resolveSolanaRpcCandidates } from "@/lib/jupiter-simulate";
import { checkRateLimit, getClientIp, setBoundedMap } from "@/lib/rate-limit";
import { isValidSolanaPubkey } from "@/lib/solana-wallet-client";
import { mintAccount } from "@/lib/market-risk/mint-rpc";
import {
  KNOWN_MINT_DECIMALS,
  KNOWN_SYMBOL_MINTS,
  USDT_MINT,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  USDC_MINT,
} from "@/lib/solana-assets";

const MAX_INFLIGHT = 64;
const JUPITER_QUOTE_URL = "https://api.jup.ag/swap/v1/quote";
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

// Only RPC-verified unknown mints enter this bounded cache.
const mintDecimalsCache = new Map<string, number>();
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
    const res = await fetchWithJupiterKey(url, {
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
  const cached = KNOWN_MINT_DECIMALS[mint] ?? mintDecimalsCache.get(mint);
  if (cached !== undefined) return cached;

  const rpcCandidates = resolveSolanaRpcCandidates(process.env.SOLANA_RPC_URL);
  const { accountRes } = await mintAccount(rpcCandidates, mint, RPC_DECIMALS_TIMEOUT_MS);
  const account = accountRes.value;
  if (!accountRes.ok || !account || (account.owner !== TOKEN_PROGRAM_ID && account.owner !== TOKEN_2022_PROGRAM_ID)) return null;
  const parsed = account.data?.parsed;
  const dec = parsed?.info?.decimals;
  if (parsed?.type !== "mint" || !parsed.info?.isInitialized || typeof dec !== "number" ||
    !Number.isInteger(dec) || dec < 0 || dec > 18) return null;
  setBoundedMap(mintDecimalsCache, mint, dec);
  return dec;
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
    id?: string;
    attributes?: {
      address?: string;
      name?: string;
      base_token_price_usd?: unknown;
      reserve_in_usd?: unknown;
      volume_usd?: { h24?: unknown };
      price_change_percentage?: { h24?: unknown };
      transactions?: { h24?: { buys?: unknown; sells?: unknown } };
    };
    relationships?: {
      base_token?: { data?: { id?: string } };
      quote_token?: { data?: { id?: string } };
      dex?: { data?: { id?: string } };
    };
  };
  included?: Array<{
    id?: string;
    type?: string;
    attributes?: { address?: string; symbol?: string };
  }>;
}

async function fetchCoinGeckoPoolPrice(pool: string): Promise<{
  priceUsd: number;
  baseMint: string;
  eligibleForMint: boolean;
  source: "CoinGecko Pro" | "GeckoTerminal";
} | null> {
  if (!pool) return null;
  const cgCfg = getCoinGeckoApiConfig();
  const hasProKey = cgCfg.tierMode === "pro";
  const path = `/networks/solana/pools/${encodeURIComponent(pool)}?include=base_token,quote_token`;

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

  if (!json?.data || json.data.attributes?.address !== pool) return null;
  const included = includedById(Array.isArray(json.included) ? json.included : []);
  const identity = solanaPoolIdentity(json.data, included);
  if (!identity) return null;
  const { baseMint, quoteMint } = identity;
  const attr = json.data.attributes;
  const priceUsd = baseMint === USDC_MINT ? 1 : measurement(attr.base_token_price_usd);
  if (!priceUsd) return null;

  setBoundedMap(poolToMintCache, pool, baseMint);
  const reserveUsd = measurement(attr.reserve_in_usd);
  const baseSymbol = included.get("solana_" + baseMint)?.attributes?.symbol;
  const quoteSymbol = included.get("solana_" + quoteMint)?.attributes?.symbol;
  let eligibleForMint = false;
  if (baseMint !== USDC_MINT && reserveUsd !== null && reserveUsd >= 50_000 &&
      typeof baseSymbol === "string" && baseSymbol.trim() &&
      typeof quoteSymbol === "string" && quoteSymbol.trim()) {
    const hygiene = classifyPoolHygiene({
      ...identity, baseSymbol, quoteSymbol, priceUsd, reserveUsd,
      name: attr.name ?? "", dexId: json.data.relationships?.dex?.data?.id ?? "", dexName: "",
      volume24hUsd: measurement(attr.volume_usd?.h24),
      priceChange24h: measurement(attr.price_change_percentage?.h24, "signed"),
      buys24h: measurement(attr.transactions?.h24?.buys, "count"),
      sells24h: measurement(attr.transactions?.h24?.sells, "count"),
      fdvUsd: null, feeTierBps: null, poolCreatedAt: null, estimatedBaseApr: null,
      healthScore: null, healthLabel: null, isSolPaired: quoteSymbol.toUpperCase() === "SOL",
      geckoTerminalUrl: "", jupiterSwapUrl: "",
    });
    eligibleForMint = !hygiene.suspicious;
  }
  if (eligibleForMint) {
    setBoundedMap(mintToPoolCache, baseMint, pool);
  } else if (baseMint !== USDC_MINT && mintToPoolCache.get(baseMint) === pool) {
    // A previously healthy pool may have lost liquidity since discovery.
    mintToPoolCache.delete(baseMint);
  }
  return { priceUsd, baseMint, eligibleForMint, source: resolvedSource };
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

  const resolvedMint = rawMint || (pool ? poolToMintCache.get(pool) : KNOWN_SYMBOL_MINTS[symbol]);
  if (resolvedMint === USDC_MINT) {
    return NextResponse.json(buildTickPayload(USDC_MINT, 1, "USDC Peg"), {
      headers: { "Cache-Control": COINGECKO_FALLBACK_CACHE_CONTROL },
    });
  }
  const effectivePool = pool || (resolvedMint && mintToPoolCache.get(resolvedMint));
  // An explicit thin pool must not populate, or share work with, a mint-wide price.
  const cacheKey = pool ? `pool:${pool}:${resolvedMint ?? ""}` : `mint:${resolvedMint || symbol}`;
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
    if (inFlightTicks.size >= MAX_INFLIGHT) {
      return NextResponse.json({ error: "Tick requests at capacity" }, {
        status: 503, headers: { "Cache-Control": "no-store", "Retry-After": "3" },
      });
    }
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
        if (cg && (pool || cg.eligibleForMint) && (!resolvedMint || cg.baseMint === resolvedMint)) {
          result = cg.baseMint === USDC_MINT
            ? buildTickPayload(USDC_MINT, 1, "USDC Peg")
            : buildTickPayload(cacheKey, cg.priceUsd, cg.source);
        }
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
