import { sanitizeUpstreamError } from "@/lib/error-sanitize";
import { measurement } from "@/lib/market-risk/pool-metrics";
import { fetchWithCoinGeckoBudget } from "@/lib/coingecko-budget";
import { NextRequest, NextResponse } from "next/server";
import { fetchSolanaPools, getCoinGeckoApiConfig } from "@/lib/coingecko";
import { checkRateLimit, getClientIp } from "@/lib/rate-limit";
import type { PoolPreset, SolanaPool } from "@/lib/types";
import type { TerminalMarketCoin } from "@/terminal/types";

export const maxDuration = 30;

type MarketCategory = "solana-ecosystem" | "rwa" | "meme";
type MarketsSource = "coingecko-pro" | "coingecko-public" | "fallback";

interface CacheEntry<T> {
  data: T;
  source: MarketsSource;
  expiresAt: number;
}

const MARKETS_TTL_MS = 60_000; // 60s TTL cache for market screener
const FETCH_TIMEOUT_MS = 9_000;

const marketsCache = new Map<MarketCategory, CacheEntry<TerminalMarketCoin[]>>();

const CATEGORY_TO_CG_SLUG: Record<MarketCategory, string> = {
  "solana-ecosystem": "solana-ecosystem",
  meme: "solana-meme-coins",
  rwa: "real-world-assets-rwa",
};

const CATEGORY_TO_POOL_PRESET: Record<MarketCategory, PoolPreset> = {
  "solana-ecosystem": "top-solana",
  meme: "meme",
  rwa: "rwa",
};

function parseCategory(raw: string | null): MarketCategory {
  const val = (raw || "").trim().toLowerCase();
  if (val === "rwa") return "rwa";
  if (val === "meme" || val === "solana-meme-coins") return "meme";
  return "solana-ecosystem";
}

function toFinite(val: unknown): number | null {
  return measurement(val, "signed");
}

function toNum(val: unknown, fallback = 0): number {
  const parsed = toFinite(val);
  return parsed !== null ? parsed : fallback;
}

/**
 * Downsamples a 168-point 7d sparkline into ~42 points while preserving exact endpoints.
 */
function downsampleSparkline(raw: unknown, targetPoints = 42): number[] {
  if (!Array.isArray(raw)) return [];
  const valid = raw
    .map((v) => Number(v))
    .filter((v) => Number.isFinite(v) && v > 0);
  if (valid.length <= targetPoints) return valid;

  const sampled: number[] = [];
  const step = (valid.length - 1) / (targetPoints - 1);
  for (let i = 0; i < targetPoints; i++) {
    const idx = i === targetPoints - 1 ? valid.length - 1 : Math.round(i * step);
    sampled.push(Number(valid[idx].toPrecision(6)));
  }
  return sampled;
}

interface RawCoinGeckoMarketItem {
  id?: string;
  symbol?: string;
  name?: string;
  image?: string;
  current_price?: number | null;
  market_cap?: number | null;
  market_cap_rank?: number | null;
  fully_diluted_valuation?: number | null;
  total_volume?: number | null;
  high_24h?: number | null;
  low_24h?: number | null;
  price_change_percentage_1h_in_currency?: number | null;
  price_change_percentage_24h_in_currency?: number | null;
  price_change_percentage_24h?: number | null;
  price_change_percentage_7d_in_currency?: number | null;
  circulating_supply?: number | null;
  total_supply?: number | null;
  max_supply?: number | null;
  ath?: number | null;
  ath_change_percentage?: number | null;
  sparkline_in_7d?: {
    price?: number[];
  } | null;
}

function normalizeMarketCoins(payload: unknown): TerminalMarketCoin[] {
  if (!Array.isArray(payload)) return [];
  const coins: TerminalMarketCoin[] = [];

  for (const item of payload as RawCoinGeckoMarketItem[]) {
    if (!item?.id || !item?.symbol) continue;
    const currentPrice = toNum(item.current_price);
    if (currentPrice <= 0) continue;

    coins.push({
      id: item.id,
      symbol: item.symbol.toUpperCase(),
      name: item.name || item.symbol.toUpperCase(),
      image: item.image || "",
      solanaMint: null,
      currentPrice,
      marketCap: measurement(item.market_cap),
      marketCapRank: toFinite(item.market_cap_rank),
      fdv: toFinite(item.fully_diluted_valuation),
      totalVolume: toFinite(item.total_volume),
      high24h: toFinite(item.high_24h),
      low24h: toFinite(item.low_24h),
      priceChange1hPct: toFinite(item.price_change_percentage_1h_in_currency),
      priceChange24hPct: toFinite(item.price_change_percentage_24h_in_currency ?? item.price_change_percentage_24h),
      priceChange7dPct: toFinite(item.price_change_percentage_7d_in_currency),
      circulatingSupply: toFinite(item.circulating_supply),
      totalSupply: toFinite(item.total_supply),
      maxSupply: toFinite(item.max_supply),
      ath: toFinite(item.ath),
      athChangePct:
        toFinite(item.ath_change_percentage) !== null
          ? Number(Number(item.ath_change_percentage).toFixed(2))
          : null,
      sparkline7d: downsampleSparkline(item.sparkline_in_7d?.price, 42),
    });
  }

  return coins;
}

async function fetchMarketsJson(
  url: string,
  headers: Record<string, string>
): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetchWithCoinGeckoBudget(url, {
      headers,
      signal: controller.signal,
      cache: "no-store",
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchCategoryMarkets(category: MarketCategory): Promise<{
  coins: TerminalMarketCoin[];
  source: MarketsSource;
}> {
  const cached = marketsCache.get(category);
  if (cached && cached.expiresAt > Date.now()) {
    return { coins: cached.data, source: cached.source };
  }

  const cgCategory = CATEGORY_TO_CG_SLUG[category];
  const queryPath = `/coins/markets?vs_currency=usd&category=${encodeURIComponent(
    cgCategory
  )}&order=market_cap_desc&per_page=40&page=1&sparkline=true&price_change_percentage=1h,24h,7d`;

  const cgCfg = getCoinGeckoApiConfig();

  if (cgCfg.tierMode === "pro" || cgCfg.tierMode === "demo") {
    try {
      const json = await fetchMarketsJson(
        `${cgCfg.coinsBaseUrl}${queryPath}`,
        cgCfg.coinsHeaders
      );
      const coins = normalizeMarketCoins(json);
      if (coins.length > 0) {
        const source: MarketsSource =
          cgCfg.tierMode === "pro" ? "coingecko-pro" : "coingecko-public";
        marketsCache.set(category, {
          data: coins,
          source,
          expiresAt: Date.now() + MARKETS_TTL_MS,
        });
        return { coins, source };
      }
    } catch {
      // Automatic fallback to public CoinGecko markets API
    }
  }

  try {
    const json = await fetchMarketsJson(
      `https://api.coingecko.com/api/v3${queryPath}`,
      { Accept: "application/json" }
    );
    const coins = normalizeMarketCoins(json);
    if (coins.length > 0) {
      marketsCache.set(category, {
        data: coins,
        source: "coingecko-public",
        expiresAt: Date.now() + MARKETS_TTL_MS,
      });
      return { coins, source: "coingecko-public" };
    }
  } catch {
    // Fall back to mapping real Solana pools into TerminalMarketCoin rows
  }

  const { pools } = await fetchSolanaPools(undefined, CATEGORY_TO_POOL_PRESET[category]);
  const seenSymbols = new Set<string>();
  const fallbackCoins: TerminalMarketCoin[] = [];
  for (const p of pools) {
    const sym = p.baseSymbol.toUpperCase();
    if (seenSymbols.has(sym)) continue;
    seenSymbols.add(sym);
    fallbackCoins.push({
      id: p.coingeckoCoinId || `${sym.toLowerCase()}-solana`,
      symbol: sym,
      name: p.baseSymbol,
      image: p.baseImageUrl || "",
      solanaMint: p.baseMint,
      currentPrice: p.priceUsd,
      marketCap: p.marketCapUsd ?? null,
      marketCapRank: null,
      fdv: p.fdvUsd,
      totalVolume: p.volume24hUsd,
      high24h: null,
      low24h: null,
      priceChange1hPct: null,
      priceChange24hPct: p.priceChange24h,
      priceChange7dPct: null,
      circulatingSupply: null,
      totalSupply: null,
      maxSupply: null,
      ath: null,
      athChangePct: null,
      sparkline7d: [],
    });
  }

  return { coins: fallbackCoins, source: "fallback" };
}

function pickBestPoolForSymbol(
  pools: SolanaPool[],
  symbol: string
): SolanaPool | null {
  if (pools.length === 0) return null;
  const target = symbol.trim().toUpperCase();

  const exactMatches = pools.filter(p =>
    !p.suspiciousFlags?.length && p.baseSymbol.trim().toUpperCase() === target
  );
  const scored = exactMatches.sort((a, b) => {
    const aTx = Math.max(0, (a.buys24h || 0) + (a.sells24h || 0));
    const bTx = Math.max(0, (b.buys24h || 0) + (b.sells24h || 0));
    const aActive = (a.volume24hUsd ?? 0) > 0 && aTx > 0 ? 1 : 0;
    const bActive = (b.volume24hUsd ?? 0) > 0 && bTx > 0 ? 1 : 0;
    if (aActive !== bActive) return bActive - aActive;

    const aStable = ["USDC", "USDT"].includes(a.quoteSymbol.toUpperCase()) ? 1 : 0;
    const bStable = ["USDC", "USDT"].includes(b.quoteSymbol.toUpperCase()) ? 1 : 0;
    const aScore = (a.volume24hUsd ?? 0) + a.reserveUsd * 0.5 + aStable * 100_000;
    const bScore = (b.volume24hUsd ?? 0) + b.reserveUsd * 0.5 + bStable * 100_000;
    return bScore - aScore;
  });

  return scored[0] ?? null;
}

const MARKETS_CACHE_CONTROL = "public, s-maxage=20, stale-while-revalidate=40";

export async function GET(request: NextRequest) {
  try {
    return await getMarkets(request);
  } catch (err) {
    return NextResponse.json({ error: sanitizeUpstreamError(err, "Failed to load markets") }, {
      status: 502, headers: { "Cache-Control": "no-store" },
    });
  }
}

async function getMarkets(request: NextRequest) {
  const clientIp = getClientIp(request);
  const rl = checkRateLimit(`terminal-markets:${clientIp}`, {
    limit: 120,
    windowMs: 60_000,
  });
  if (!rl.ok) {
    return NextResponse.json(
      { error: "Too many market screener requests. Please wait a moment." },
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

  const resolveSymbol = request.nextUrl.searchParams.get("resolveSymbol")?.trim();
  if (resolveSymbol !== undefined) {
    if (resolveSymbol.length < 2 || resolveSymbol.length > 64) {
      return NextResponse.json({ error: "Invalid symbol" }, {
        status: 400, headers: { "Cache-Control": "no-store" },
      });
    }
    const { pools, source, stale } = await fetchSolanaPools(resolveSymbol, "top-solana");
    const resolvedPool = source === "fallback" || stale ? null : pickBestPoolForSymbol(pools, resolveSymbol);
    return NextResponse.json(
      {
        resolvedPool,
        source,
        fetchedAt: new Date().toISOString(),
      },
      { headers: { "Cache-Control": resolvedPool ? MARKETS_CACHE_CONTROL : "no-store" } }
    );
  }

  // Mode B: CoinGecko Category Market Screener (with 60s TTL cache + optional search filter)
  const category = parseCategory(request.nextUrl.searchParams.get("category"));
  const q = (request.nextUrl.searchParams.get("q")?.trim() || "")
    .slice(0, 64)
    .toLowerCase();

  const { coins, source } = await fetchCategoryMarkets(category);
  const filteredCoins = q
    ? coins.filter(
        (c) =>
          c.symbol.toLowerCase().includes(q) ||
          c.name.toLowerCase().includes(q)
      )
    : coins;

  return NextResponse.json(
    {
      coins: filteredCoins,
      category,
      source,
      fetchedAt: new Date().toISOString(),
    },
    { headers: { "Cache-Control": source === "fallback" ? "no-store" : MARKETS_CACHE_CONTROL } }
  );
}
