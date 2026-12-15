import { computePoolHealth, measurement } from "./market-risk/pool-metrics";
import { includedById, solanaPoolIdentity } from "./market-risk/pool-identity";
export { observedFeeBps } from "./market-risk/pool-fees";
import { clmmVenue, marketFee, modelFeeApr } from "./market-risk/pool-fees";
import { fetchWithCoinGeckoBudget } from "@/lib/coingecko-budget";
import { setBoundedMap } from "./rate-limit";
import { globalSingleton, raceWithSignal } from "./server-state";
import {
  boundary,
  closedCandles,
  DAY_SEC,
  FOUR_HOURS_SEC,
  poolReplayPath,
  ROLLOVER_GRACE_MS,
  seriesError,
  seriesErrorWithGrace,
  type CandleError,
} from "./market-risk/closed-candles";
import { amount, CONCENTRATION, fresh } from "./market-risk/policy";
import { holderShare, tokenQuality } from "./market-risk/observations";
import { activity } from "./market-risk/trading-activity";
import {
  CANONICAL_SOLANA_MINTS,
  detectTokenImpersonation,
  normalizeConfusableSymbol,
} from "./solana-onchain";
import type {
  OhlcvCandle,
  PoolPreset,
  RecentPoolTrade,
  SolanaPool,
  TokenSafetyIntel,
} from "./types";

type DataSource = "coingecko-pro" | "geckoterminal-public" | "fallback";

interface CacheEntry<T> {
  data: T;
  expiresAt: number;
  source: DataSource;
}

interface OhlcvCacheEntry extends CacheEntry<OhlcvCandle[]> {
  observedAt: number;
  timeframe: "day" | "hour";
}

const MAX_SNAPSHOT_MS = 5 * 60_000;
type TokenIntelEntry = CacheEntry<TokenSafetyIntel> & { verifiedSymbol: string | null };
type MarketBody = { json: unknown; observedAt: number };
type OnchainRead = MarketBody & { source: "coingecko-pro" | "geckoterminal-public" };
type CoinRead = MarketBody & { source: "coingecko-pro" | "coingecko-public" };
const { poolCache, ohlcvCache, tokenIntelCache, poolSnapshots, retryAfter, pendingMarketReads, recentReads } =
  globalSingleton("coingecko", () => ({
    poolCache: new Map<string, CacheEntry<SolanaPool[]> & { observedAt: number }>(),
    ohlcvCache: new Map<string, OhlcvCacheEntry>(),
    tokenIntelCache: new Map<string, TokenIntelEntry>(),
    poolSnapshots: new Map<string, CacheEntry<PoolSnapshot> & { fetchedAt: string }>(),
    retryAfter: new Map<string, number>(),
    pendingMarketReads: new Map<string, Promise<MarketBody>>(),
    recentReads: new Map<string, { expiresAt: number; data: OnchainRead }>(),
  }));

const POOLS_TTL_MS = 60_000; // 60s cache
const OHLCV_TTL_MS = 120_000; // 2m cache for 90d daily candles
const INTEL_TTL_MS = 120_000; // 2m cache for token safety + recent trades

export type CoinGeckoTierMode = "pro" | "demo" | "public";

export interface CoinGeckoApiConfig {
  tierMode: CoinGeckoTierMode;
  apiKey: string;
  coinsBaseUrl: string;
  coinsHeaders: Record<string, string>;
  onchainBaseUrl: string;
  onchainHeaders: Record<string, string>;
}

export function getCoinGeckoApiConfig(): CoinGeckoApiConfig {
  const apiKey = process.env.COINGECKO_API_KEY?.trim() || "";
  const tier = (process.env.COINGECKO_API_TIER || "auto").trim().toLowerCase();

  if (apiKey && tier === "demo") {
    return {
      tierMode: "demo",
      apiKey,
      coinsBaseUrl: "https://api.coingecko.com/api/v3",
      coinsHeaders: {
        Accept: "application/json",
        "x-cg-demo-api-key": apiKey,
      },
      onchainBaseUrl: "https://api.geckoterminal.com/api/v2",
      onchainHeaders: {
        Accept: "application/json;version=20230302",
      },
    };
  }

  if (apiKey && (tier === "pro" || tier === "auto")) {
    return {
      tierMode: "pro",
      apiKey,
      coinsBaseUrl: "https://pro-api.coingecko.com/api/v3",
      coinsHeaders: {
        Accept: "application/json",
        "x-cg-pro-api-key": apiKey,
      },
      onchainBaseUrl: "https://pro-api.coingecko.com/api/v3/onchain",
      onchainHeaders: {
        Accept: "application/json",
        "x-cg-pro-api-key": apiKey,
      },
    };
  }

  return {
    tierMode: "public",
    apiKey: "",
    coinsBaseUrl: "https://api.coingecko.com/api/v3",
    coinsHeaders: {
      Accept: "application/json",
    },
    onchainBaseUrl: "https://api.geckoterminal.com/api/v2",
    onchainHeaders: {
      Accept: "application/json;version=20230302",
    },
  };
}

export function getCoinGeckoModeLabel(): {
  tier: "Analyst Pro API" | "Demo API" | "Public Onchain API";
  hasKey: boolean;
} {
  const cfg = getCoinGeckoApiConfig();
  return {
    tier:
      cfg.tierMode === "pro"
        ? "Analyst Pro API"
        : cfg.tierMode === "demo"
          ? "Demo API"
          : "Public Onchain API",
    hasKey: cfg.tierMode === "pro",
  };
}

function cleanDexName(dexId: string, includedDexName?: string): string {
  if (includedDexName) return includedDexName;
  const d = dexId.toLowerCase();
  if (d.includes("raydium-clmm")) return "Raydium CLMM";
  if (d.includes("raydium")) return "Raydium";
  if (d.includes("meteora")) return "Meteora";
  if (d.includes("orca")) return "Orca";
  if (d.includes("pumpswap") || d.includes("pump")) return "PumpSwap";
  return dexId || "Solana DEX";
}

interface RawPoolItem {
  id?: string;
  attributes?: {
    address?: string;
    name?: string;
    base_token_price_usd?: string | null;
    quote_token_price_usd?: string | null;
    pool_fee_percentage?: string | number | null;
    price_change_percentage?: { h24?: string | null };
    volume_usd?: { h1?: string; h6?: string; h24?: string | null };
    reserve_in_usd?: string | null;
    fdv_usd?: string | null;
    market_cap_usd?: string | null;
    pool_created_at?: string | null;
    transactions?: Partial<Record<"h1" | "h6" | "h24", { buys?: number; sells?: number }>>;
  };
  relationships?: {
    base_token?: { data?: { id?: string } };
    quote_token?: { data?: { id?: string } };
    dex?: { data?: { id?: string } };
  };
}

interface RawIncludedItem {
  id?: string;
  type?: string;
  attributes?: {
    symbol?: string;
    address?: string;
    name?: string;
    image_url?: string | null;
    coingecko_coin_id?: string | null;
  };
}

type PoolSnapshot = { data: RawPoolItem; included: RawIncludedItem[] };

// The list response includes the same pool and relationship records used
// by the terminal. Reuse only a recent, exact case-sensitive address match.
export function freshPoolSnapshot(address: string) {
  const snapshot = poolSnapshots.get(address);
  if (!snapshot || snapshot.expiresAt <= Date.now()) return null;
  return { json: snapshot.data, source: snapshot.source, fetchedAt: snapshot.fetchedAt };
}

function normalizePools(payload: {
  data?: RawPoolItem[];
  included?: RawIncludedItem[];
}, source: DataSource, observedAt: number): SolanaPool[] {
  const includedMap = includedById(payload.included);

  const results: SolanaPool[] = [];
  const seen = new Set<string>();

  for (const item of payload.data || []) {
    const attr = item.attributes;
    if (!attr?.address || seen.has(attr.address)) continue;

    const priceUsd = measurement(attr.base_token_price_usd);
    const quotePriceUsd = measurement(attr.quote_token_price_usd);
    const reserveUsd = measurement(attr.reserve_in_usd);
    const volume24hUsd = measurement(attr.volume_usd?.h24);
    if (priceUsd == null || priceUsd <= 0 || reserveUsd == null || reserveUsd < 10_000) continue;

    const identity = solanaPoolIdentity(item, includedMap);
    if (!identity) continue;
    seen.add(attr.address);

    const baseTokenId = item.relationships?.base_token?.data?.id || "";
    const quoteTokenId = item.relationships?.quote_token?.data?.id || "";
    const dexId = item.relationships?.dex?.data?.id || "unknown";

    const baseMeta = includedMap.get(baseTokenId);
    const quoteMeta = includedMap.get(quoteTokenId);
    const dexMeta = includedMap.get(dexId);

    const rawName = attr.name || "TOKEN / TOKEN";
    const cleanedPair = rawName.replace(/\s+\d+(\.\d+)?%$/, "").trim();
    const pairParts = cleanedPair.split("/").map((s) => s.trim());

    const rawBaseSym = baseMeta?.attributes?.symbol || pairParts[0] || "TOKEN";
    const rawQuoteSym = quoteMeta?.attributes?.symbol || pairParts[1] || "TOKEN";
    // Normalize leading cashtag `$` returned by CoinGecko for memecoins (e.g. `$WIF` -> `WIF`)
    const baseSymbol = rawBaseSym.trim().replace(/^\$+/, "") || rawBaseSym.trim() || "TOKEN";
    const quoteSymbol = rawQuoteSym.trim().replace(/^\$+/, "") || rawQuoteSym.trim() || "TOKEN";
    const { baseMint, quoteMint } = identity;

    if (source && baseMeta && quoteMeta && dexMeta &&
        baseTokenId === "solana_" + baseMint && quoteTokenId === "solana_" + quoteMint &&
        item.id === "solana_" + attr.address) {
      setBoundedMap(poolSnapshots, attr.address, {
        data: { data: item, included: [baseMeta, quoteMeta, dexMeta] },
        source, fetchedAt: new Date(observedAt).toISOString(), expiresAt: observedAt + 15_000,
      }, 64);
    }
    const buys24h = measurement(attr.transactions?.h24?.buys, "count");
    const sells24h = measurement(attr.transactions?.h24?.sells, "count");
    const fee = marketFee(rawName, attr.pool_fee_percentage, observedAt);
    const estimatedBaseApr = modelFeeApr(volume24hUsd, reserveUsd, fee.feeTierBps);

    const health = volume24hUsd === null || buys24h === null || sells24h === null
      ? { score: null, label: null } : computePoolHealth(reserveUsd, volume24hUsd, buys24h, sells24h);
    const isSolPaired =
      quoteSymbol.toUpperCase() === "SOL" || quoteSymbol.toUpperCase() === "WSOL";

    results.push({
      ...(source !== "fallback" ? { observation: { source, observedAt } } : {}),
      address: attr.address,
      name: `${baseSymbol} / ${quoteSymbol}`,
      baseSymbol,
      quoteSymbol,
      baseMint,
      quoteMint,
      baseImageUrl: baseMeta?.attributes?.image_url || null,
      coingeckoCoinId: baseMeta?.attributes?.coingecko_coin_id || null,
      dexId,
      dexName: cleanDexName(dexId, dexMeta?.attributes?.name),
      priceUsd,
      ...(quotePriceUsd != null && quotePriceUsd > 0 ? { quotePriceUsd } : {}),
      priceChange24h: measurement(attr.price_change_percentage?.h24, "signed"),
      volume24hUsd,
      reserveUsd,
      activity1hPct: activity(attr, observedAt).changePct,
      fdvUsd: measurement(attr.fdv_usd),
      marketCapUsd: measurement(attr.market_cap_usd),
      buys24h,
      sells24h,
      poolCreatedAt: attr.pool_created_at || null,
      ...fee,
      estimatedBaseApr,
      healthScore: health.score,
      healthLabel: health.label,
      isSolPaired,
      geckoTerminalUrl: `https://www.geckoterminal.com/solana/pools/${encodeURIComponent(attr.address)}`,
      jupiterSwapUrl: `https://jup.ag/swap/USDC-${encodeURIComponent(baseMint)}`,
    });
  }

  return results;
}

// A URL has one outstanding transport, even when callers have different
// fallback policies. Its deadline is independent of every downstream request.
const MARKET_TIMEOUT_MS = 9_000;
const MAX_PENDING_MARKET_READS = 128;

async function readMarketJson(url: string, headers: Record<string, string>): Promise<MarketBody> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), MARKET_TIMEOUT_MS);
  try {
    const res = await fetchWithCoinGeckoBudget(url, {
      headers, signal: controller.signal, cache: "no-store",
    });
    if (!res.ok) {
      const hint = res.status === 429 && res.headers?.get("retry-after");
      if (hint) {
        const retryAt = /^\d+$/.test(hint) ? Date.now() + Number(hint) * 1000 : Date.parse(hint);
        if (Number.isFinite(retryAt) && retryAt > Date.now()) setBoundedMap(retryAfter, url, retryAt, 128);
      }
      throw new Error(`HTTP ${res.status}`);
    }
    const json: unknown = await res.json();
    return { json, observedAt: Date.now() };
  } finally {
    clearTimeout(timer);
  }
}

function marketRead(url: string, headers: Record<string, string>, timeoutMs: number) {
  let pending = pendingMarketReads.get(url);
  if (!pending) {
    if ((retryAfter.get(url) ?? 0) > Date.now()) return Promise.reject(new Error("HTTP 429"));
    if (pendingMarketReads.size >= MAX_PENDING_MARKET_READS) return Promise.reject(new Error("Market reads at capacity"));
    retryAfter.delete(url);
    pending = readMarketJson(url, headers).finally(() => {
      if (pendingMarketReads.get(url) === pending) pendingMarketReads.delete(url);
    });
    pendingMarketReads.set(url, pending);
  }
  return timeoutMs < MARKET_TIMEOUT_MS ? raceWithSignal(pending, AbortSignal.timeout(timeoutMs)) : pending;
}

type MarketOptions<Api extends "coins" | "onchain"> = { api: Api; accept?: (json: unknown) => boolean };
export function fetchJsonWithFallback(path: string, options: MarketOptions<"coins">, timeoutMs?: number): Promise<CoinRead>;
export function fetchJsonWithFallback(
  path: string, publicPath?: string | null | MarketOptions<"onchain">, timeoutMs?: number
): Promise<OnchainRead>;
export async function fetchJsonWithFallback(
  path: string, fallback: string | null | MarketOptions<"coins" | "onchain"> = path, timeoutMs = MARKET_TIMEOUT_MS
): Promise<CoinRead | OnchainRead> {
  const cfg = getCoinGeckoApiConfig();
  const options = typeof fallback === "object" ? fallback : null;
  const coins = options?.api === "coins";
  const publicPath = typeof fallback === "string" || fallback === null ? fallback : path;
  if (cfg.tierMode === "pro" || (coins && cfg.tierMode === "demo")) {
    try {
      const data = coins
        ? await marketRead(cfg.coinsBaseUrl + path, cfg.coinsHeaders, timeoutMs)
        : await marketRead(cfg.onchainBaseUrl + path, cfg.onchainHeaders, timeoutMs);
      if (!options?.accept || options.accept(data.json)) {
        return { ...data, source: cfg.tierMode === "pro" ? "coingecko-pro" : "coingecko-public" };
      }
    } catch (error) {
      if (!publicPath) throw error;
    }
  }
  if (!publicPath) throw new Error("CoinGecko Pro data unavailable");
  if (coins) {
    const data = await marketRead("https://api.coingecko.com/api/v3" + publicPath,
      { Accept: "application/json" }, timeoutMs);
    return { ...data, source: "coingecko-public" };
  }
  const data = await marketRead("https://api.geckoterminal.com/api/v2" + publicPath,
    { Accept: "application/json;version=20230302" }, timeoutMs);
  return { ...data, source: "geckoterminal-public" };
}

const SOLANA_PUBKEY_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

const NSFW_SPAM_TICKER_RE = /^(?:P[=3E]NIS|PENIS|DICK|COCK|PORN|FUCK|CUNT|NIGG|SHITCOIN|RUGPULL)$/i;

export function classifyPoolHygiene(pool: SolanaPool): {
  suspicious: boolean;
  flags: string[];
} {
  const flags: string[] = [];
  const baseImp = detectTokenImpersonation(pool.baseSymbol, pool.baseMint);
  const quoteImp = detectTokenImpersonation(pool.quoteSymbol, pool.quoteMint);

  if (baseImp.isHomograph || quoteImp.isHomograph) {
    flags.push("homograph-spoof");
  }
  if (baseImp.isFakeCanonical || quoteImp.isFakeCanonical) {
    flags.push("fake-canonical");
  }

  const normBase = normalizeConfusableSymbol(pool.baseSymbol);
  const normQuote = normalizeConfusableSymbol(pool.quoteSymbol);
  if (normBase.length > 0 && normBase === normQuote) {
    flags.push("self-pair");
  }

  if (
    NSFW_SPAM_TICKER_RE.test(pool.baseSymbol.trim()) ||
    NSFW_SPAM_TICKER_RE.test(normBase)
  ) {
    flags.push("spam-ticker");
  }

  const totalTx = pool.buys24h == null || pool.sells24h == null ? NaN : pool.buys24h + pool.sells24h;
  const reserveUsd = Number.isFinite(pool.reserveUsd) ? pool.reserveUsd : 0;
  const volume24hUsd = pool.volume24hUsd ?? NaN;
  const change24h = pool.priceChange24h ?? NaN;

  const isCanonical = isCanonicalMintMatch(pool);
  const isSpoofedTvl =
    reserveUsd > 20_000_000_000 ||
    (reserveUsd > 20_000_000 && volume24hUsd < 1_000) ||
    (reserveUsd >= 10_000_000 &&
      volume24hUsd / Math.max(reserveUsd, 1) < 0.002 &&
      !isCanonical) ||
    (reserveUsd >= 50_000_000 &&
      volume24hUsd / Math.max(reserveUsd, 1) < 0.01 &&
      !isCanonical) ||
    (reserveUsd > 1_000_000 &&
      totalTx <= 15 &&
      volume24hUsd < 500_000 &&
      normBase === "PAXG");
  if (isSpoofedTvl) {
    flags.push("spoofed-tvl");
  }

  const isDeadRug =
    change24h <= -98 || (pool.priceUsd > 0 && pool.priceUsd < 1e-7 && change24h <= -90);
  if (isDeadRug) {
    flags.push("dead-rug");
  }

  const isWashTrade =
    (totalTx <= 10 && volume24hUsd >= 500_000) ||
    (totalTx <= 30 && volume24hUsd / Math.max(totalTx, 1) >= 250_000) ||
    (totalTx < 5 && reserveUsd < 10_000_000 && (volume24hUsd >= 50_000 || reserveUsd < 100_000)) ||
    (reserveUsd > 0 &&
      reserveUsd < 350_000 &&
      volume24hUsd / reserveUsd > 50 &&
      !isCanonical) ||
    (reserveUsd >= 350_000 &&
      reserveUsd < 2_000_000 &&
      volume24hUsd / reserveUsd > 100 &&
      !isCanonical);
  if (isWashTrade) {
    flags.push("wash-trade");
  }

  return {
    suspicious: flags.length > 0,
    flags,
  };
}

function attachPoolHygiene(list: SolanaPool[]): SolanaPool[] {
  return list.map((pool) => {
    const hygiene = classifyPoolHygiene(pool);
    return hygiene.flags.length > 0
      ? { ...pool, suspiciousFlags: hygiene.flags }
      : pool;
  });
}

function deduplicateCuratedPairs(
  list: SolanaPool[],
  maxPerPair: number,
  maxTotal: number
): SolanaPool[] {
  const counts = new Map<string, number>();
  const kept: SolanaPool[] = [];
  for (const pool of list) {
    const pairKey = `${normalizeConfusableSymbol(pool.baseSymbol)}/${normalizeConfusableSymbol(pool.quoteSymbol)}`;
    const seen = counts.get(pairKey) ?? 0;
    if (seen >= maxPerPair) continue;
    counts.set(pairKey, seen + 1);
    kept.push(pool);
    if (kept.length >= maxTotal) break;
  }
  return kept;
}

function isCanonicalMintMatch(pool: SolanaPool): boolean {
  const norm = normalizeConfusableSymbol(pool.baseSymbol);
  const set = norm ? CANONICAL_SOLANA_MINTS[norm] : undefined;
  return Boolean(set && set.has(pool.baseMint.trim()));
}

/**
 * Ranks Solana DEX pools so active liquid pools with real 24h volume & trade counts
 * (e.g. Orca / Raydium / Meteora) ALWAYS outrank dead $0-volume / 0-trade pools (e.g. ZeroFi).
 */
export function comparePoolsActiveFirst(a: SolanaPool, b: SolanaPool): number {
  const aTx = Math.max(0, (a.buys24h || 0) + (a.sells24h || 0));
  const bTx = Math.max(0, (b.buys24h || 0) + (b.sells24h || 0));
  const aVol = (a.volume24hUsd ?? -1);
  const bVol = (b.volume24hUsd ?? -1);

  // Tier 2: genuine active pool (both volume > 0 AND trades > 0)
  // Tier 1: partial activity (only one of volume or trades > 0)
  // Tier 0: dead pool ($0 volume AND 0 trades)
  const aActivityTier = aVol > 0 && aTx > 0 ? 2 : aVol > 0 || aTx > 0 ? 1 : 0;
  const bActivityTier = bVol > 0 && bTx > 0 ? 2 : bVol > 0 || bTx > 0 ? 1 : 0;
  if (aActivityTier !== bActivityTier) return bActivityTier - aActivityTier;

  // Strongly prefer pools with meaningful real trading flow (>= 5 txns & >= $1K vol)
  const aMeaningful = aTx >= 5 && aVol >= 1_000 ? 1 : 0;
  const bMeaningful = bTx >= 5 && bVol >= 1_000 ? 1 : 0;
  if (aMeaningful !== bMeaningful) return bMeaningful - aMeaningful;

  if (bVol !== aVol) return bVol - aVol;
  if (bTx !== aTx) return bTx - aTx;
  return b.reserveUsd - a.reserveUsd;
}

function mergeUniquePools(lists: SolanaPool[][]): SolanaPool[] {
  const seen = new Set<string>();
  const merged: SolanaPool[] = [];
  for (const list of lists) {
    for (const p of list) {
      if (!seen.has(p.address)) {
        seen.add(p.address);
        merged.push(p);
      }
    }
  }
  return merged;
}

export async function fetchSolanaPools(query?: string, preset: PoolPreset = "top-solana", signal?: AbortSignal) {
  signal?.throwIfAborted();
  return raceWithSignal(loadSolanaPools(query, preset), signal);
}

async function loadSolanaPools(
  query?: string,
  preset: PoolPreset = "top-solana"
): Promise<{
  pools: SolanaPool[];
  source: DataSource;
  fetchedAt?: string;
  stale?: boolean;
  error?: string;
}> {
  const cleanQuery = (query || "").trim();
  const searchKey = SOLANA_PUBKEY_RE.test(cleanQuery) ? cleanQuery : cleanQuery.toLowerCase();
  const cacheKey = `${preset}::${searchKey || "__default__"}`;
  const cached = poolCache.get(cacheKey);
  const snapshot = (entry: NonNullable<typeof cached>, stale: boolean) => ({
    pools: entry.data, source: entry.source, fetchedAt: new Date(entry.observedAt).toISOString(), stale,
  });
  const hasFreshClmm = (entry: NonNullable<typeof cached>, nowMs: number) =>
    !entry.data.some(p => p.clmmObservation && nowMs - p.clmmObservation.observedAt >= 115_000);
  if (cached && cached.expiresAt > Date.now() && hasFreshClmm(cached, Date.now())) return snapshot(cached, false);

  let lastError: string | undefined;

  try {
    let pools: SolanaPool[] = [];
    let observedAt = Infinity;
    const fromResponse = (result: Awaited<ReturnType<typeof fetchJsonWithFallback>>) => {
      // A composite view is only as recent as its oldest observation.
      observedAt = Math.min(observedAt, result.observedAt);
      return normalizePools(result.json as { data?: RawPoolItem[]; included?: RawIncludedItem[] },
        result.source, result.observedAt);
    };
    let source: "coingecko-pro" | "geckoterminal-public" = "geckoterminal-public";

    if (cleanQuery.length >= 2) {
      const searchPath = `/search/pools?query=${encodeURIComponent(cleanQuery)}&network=solana&include=base_token,quote_token,dex`;
      const res = await sharedRead(searchPath);
      source = res.source;
      pools = fromResponse(res);
    } else if (preset === "rwa") {
      // Query real Solana tokenized stock & tokenized gold pools (NVDAx + PAXG)
      const [nvdaRes, paxgRes] = await Promise.allSettled([
        sharedRead(
          `/search/pools?query=NVDAx&network=solana&include=base_token,quote_token,dex`
        ),
        sharedRead(
          `/search/pools?query=PAXG&network=solana&include=base_token,quote_token,dex`
        ),
      ]);

      const lists: SolanaPool[][] = [];
      if (nvdaRes.status === "fulfilled") {
        source = nvdaRes.value.source;
        lists.push(fromResponse(nvdaRes.value));
      }
      if (paxgRes.status === "fulfilled") {
        source = paxgRes.value.source;
        lists.push(fromResponse(paxgRes.value));
      }
      pools = mergeUniquePools(lists);
    } else if (preset === "meme") {
      const memeProPath = `/networks/solana/trending_pools?include=base_token,quote_token,dex`;
      const res = await fetchJsonWithFallback(memeProPath);
      source = res.source;
      pools = fromResponse(res);
    } else {
      // Default top-solana: use Pro-exclusive /pools/megafilter with automatic fallback to /networks/solana/pools
      const proMegafilterPath = `/pools/megafilter?networks=solana&include=base_token,quote_token,dex&sort=h24_volume_usd_desc&reserve_in_usd_min=50000`;
      const publicPoolsPath = `/networks/solana/pools?include=base_token,quote_token,dex&sort=h24_volume_usd_desc&page=1`;
      const res = await fetchJsonWithFallback(proMegafilterPath, publicPoolsPath);
      source = res.source;
      pools = fromResponse(res);
    }

    // If non-RWA curated list returned too few clean pools, top up from trending pools
    if (cleanQuery.length < 2 && preset === "top-solana") {
      const cleanCount = pools.filter((p) => !classifyPoolHygiene(p).suspicious).length;
      if (cleanCount === 0) {
        const trending = await fetchJsonWithFallback(
          `/networks/solana/trending_pools?include=base_token,quote_token,dex`
        );
        const extra = fromResponse(trending);
        source = trending.source;
        pools = mergeUniquePools([pools, extra]);
      }
    }

    const taggedPools = attachPoolHygiene(pools);

    if (cleanQuery.length >= 2) {
      const isAddressSearch = SOLANA_PUBKEY_RE.test(cleanQuery);
      if (isAddressSearch) {
        // Explicit Solana mint/pool address paste: preserve all matching pools (tagged with suspiciousFlags) so judges can audit scam mints
        pools = taggedPools
          .sort(comparePoolsActiveFirst)
          .slice(0, 18);
      } else {
        const cleanPools = taggedPools.filter(
          (p) => !p.suspiciousFlags || p.suspiciousFlags.length === 0
        );
        const suspiciousPools = taggedPools.filter(
          (p) => p.suspiciousFlags && p.suspiciousFlags.length > 0
        );
        const sortCleanFirst = (a: SolanaPool, b: SolanaPool) => {
          const canonDiff =
            Number(isCanonicalMintMatch(b)) - Number(isCanonicalMintMatch(a));
          if (canonDiff !== 0) return canonDiff;
          return comparePoolsActiveFirst(a, b);
        };
        if (cleanPools.length >= 1) {
          pools = cleanPools.sort(sortCleanFirst).slice(0, 18);
        } else {
          pools = suspiciousPools
            .sort(comparePoolsActiveFirst)
            .slice(0, 18);
        }
      }
    } else {
      // Curated presets (top-solana, rwa, meme): strictly exclude suspicious pools & cap duplicate pairs
      const cleanRwaQuotes = new Set(["USDC", "USDT", "SOL", "WSOL", "USDG", "PYUSD"]);
      const cleanCurated = taggedPools
        .filter((p) => {
          if (p.suspiciousFlags && p.suspiciousFlags.length > 0) return false;
          if (preset === "rwa") {
            const q = p.quoteSymbol.trim().toUpperCase();
            if (!cleanRwaQuotes.has(q)) return false;
          }
          return true;
        })
        .sort(comparePoolsActiveFirst);
      const maxPerPair = preset === "rwa" ? 2 : preset === "meme" ? 1 : 2;
      pools = deduplicateCuratedPairs(cleanCurated, maxPerPair, 18);
    }

    if (pools.length > 0) {
      if (pools.some(p => clmmVenue(p.dexId))) {
        const { clmmAccounts } = await import("./market-risk/orca-fees");
        const checked = await clmmAccounts(pools);
        pools = pools.map(pool => {
          const match = checked(pool);
          if (!match) return pool;
          const { fee, clmmObservation } = match;
          return { ...pool, clmmObservation, ...fee,
            estimatedBaseApr: modelFeeApr(pool.volume24hUsd, pool.reserveUsd, fee ? fee.feeTierBps : pool.feeTierBps) };
        });
      }
      const nowMs = Date.now();
      const clmmTimes = pools
        .map(p => p.clmmObservation?.observedAt)
        .filter((t): t is number => typeof t === "number" && Number.isFinite(t) && t > 0);
      const oldestClmm = clmmTimes.length ? Math.min(...clmmTimes) : null;
      const hasMissingClmm = pools.some(p => clmmVenue(p.dexId) && !p.clmmObservation);
      let expiresAt = observedAt + POOLS_TTL_MS;
      if (oldestClmm !== null) {
        expiresAt = Math.min(expiresAt, oldestClmm + 115_000);
      }
      if (hasMissingClmm) {
        expiresAt = Math.min(expiresAt, nowMs + 5_000);
      }
      const entry = { data: pools, expiresAt, source, observedAt };
      if (expiresAt > nowMs) {
        setBoundedMap(poolCache, cacheKey, entry);
      }
      return snapshot(entry, false);
    }

    // A confirmed empty search supersedes the last match, even on a later outage.
    if (cleanQuery.length >= 2) {
      poolCache.delete(cacheKey);
      return { pools: [], source, stale: false };
    }
  } catch (err) {
    lastError = err instanceof Error && err.message ? err.message : "CoinGecko / GeckoTerminal upstream unavailable";
  }

  if (cached && Date.now() - cached.observedAt < MAX_SNAPSHOT_MS) {
    return {
      ...snapshot(cached, true),
      error: lastError ?? "CoinGecko / GeckoTerminal upstream unavailable",
    };
  }

  return {
    pools: [],
    source: "fallback",
    stale: false,
    error: lastError ?? "CoinGecko / GeckoTerminal upstream unavailable",
  };
}

type HistoryMarket = Pick<SolanaPool, "address" | "baseMint" | "quoteMint">;
type HistoryIssue = CandleError | "rate-limited" | "provider-error" | "short-history";

export async function fetchPoolOhlcv90d(
  poolAddress: string,
  market?: HistoryMarket,
  dailyOnly = false,
): Promise<{
  candles: OhlcvCandle[];
  source: DataSource;
  stale?: boolean;
  timeframe?: "day" | "hour";
  observedAt?: number;
  unavailableReason?: HistoryIssue;
}> {
  const unavailable = (unavailableReason: HistoryIssue) =>
    ({ candles: [], source: "fallback" as const, stale: false, unavailableReason });
  if (!market || !market.baseMint || !market.quoteMint || market.address !== poolAddress ||
      market.baseMint === market.quoteMint) return unavailable("pool-mismatch");
  const key = JSON.stringify([poolAddress, market.baseMint, market.quoteMint, dailyOnly]);
  const cached = ohlcvCache.get(key);
  const current = (entry: OhlcvCacheEntry) => {
    const now = Date.now();
    const step = entry.timeframe === "day" ? DAY_SEC : FOUR_HOURS_SEC;
    return !seriesErrorWithGrace(entry.data, boundary(now, step), step, now);
  };
  const snapshot = (entry: OhlcvCacheEntry, stale: boolean) => ({
    candles: entry.data, source: entry.source, observedAt: entry.observedAt,
    timeframe: entry.timeframe, stale,
  });
  if (cached && fresh(cached.observedAt, Date.now(), OHLCV_TTL_MS) && current(cached)) return snapshot(cached, false);

  for (const timeframe of ["day", "hour"] as const) {
    if (dailyOnly && timeframe === "hour") break;
    const step = timeframe === "day" ? DAY_SEC : FOUR_HOURS_SEC;
    const reqNow = Date.now();
    const through = boundary(reqNow, step);
    try {
      const { json, source, observedAt } = await fetchPoolReplayBars(poolAddress, timeframe, "usd", through - 1);
      let parsed = closedCandles(json, { ...market, step, through, rejectDuplicates: true });
      if (parsed.error) {
        ohlcvCache.delete(key);
        return unavailable(parsed.error);
      }
      if (
        reqNow >= through * 1000 &&
        reqNow - through * 1000 < ROLLOVER_GRACE_MS &&
        seriesError(parsed.candles, through, step) === "stale-history" &&
        parsed.candles.at(-1)?.timestamp === through - 2 * step
      ) {
        const graceParsed = closedCandles(json, { ...market, step, through: through - step, rejectDuplicates: true });
        if (!graceParsed.error) parsed = graceParsed;
      }
      const candles = parsed.candles;
      if (candles.length < 3) {
        ohlcvCache.delete(key);
        continue;
      }
      const issue = seriesErrorWithGrace(candles, through, step, reqNow);
      if (issue || !fresh(observedAt, Date.now(), OHLCV_TTL_MS)) {
        ohlcvCache.delete(key);
        return unavailable(issue ?? "stale-history");
      }
      const entry = { data: candles, expiresAt: observedAt + OHLCV_TTL_MS, observedAt, source, timeframe };
      setBoundedMap(ohlcvCache, key, entry);
      return snapshot(entry, false);
    } catch (error) {
      if (cached && ohlcvCache.get(key) === cached && fresh(cached.observedAt, Date.now(), MAX_SNAPSHOT_MS) &&
          current(cached)) return snapshot(cached, true);
      return unavailable(error instanceof Error && error.message === "HTTP 429" ? "rate-limited" : "provider-error");
    }
  }
  return unavailable("short-history");
}

// Keep alias for backwards compatibility
export const fetchPoolOhlcv30d = fetchPoolOhlcv90d;

interface RawTokenInfoPayload {
  data?: {
    attributes?: {
      address?: string;
      name?: string;
      symbol?: string;
      image_url?: string | null;
      gt_score?: number | string | null;
      gt_verified?: boolean | null;
      is_honeypot?: boolean | string | null;
      mint_authority?: string | null;
      freeze_authority?: string | null;
      categories?: string[] | null;
      holders?: {
        count?: number | string | null;
        distribution_percentage?: {
          top_10?: number | string | null;
        } | null;
      } | null;
    };
  };
}

interface RawTradeItem {
  attributes?: {
    tx_hash?: string;
    block_timestamp?: string;
    kind?: string;
    volume_in_usd?: string | number | null;
    price_to_in_usd?: string | number | null;
    price_from_in_usd?: string | number | null;
    tx_from_address?: string;
    is_anomalous?: boolean;
  };
}

function parseAuthorityFlag(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  const s = String(raw).trim();
  if (!s) return null;
  return s;
}

function isActiveAuthority(val: string | null): boolean {
  if (!val) return false;
  const lower = val.toLowerCase();
  if (lower === "no" || lower === "false" || lower === "none" || lower === "revoked" || lower === "disabled") {
    return false;
  }
  return true;
}

// Deduplicate simultaneous requests for the same public market data.
async function sharedRead(path: string, publicPath: string | null = path) {
  const key = JSON.stringify([path, publicPath]);
  const cached = recentReads.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.data;
  const data = await fetchJsonWithFallback(path, publicPath);
  setBoundedMap(recentReads, key, { expiresAt: data.observedAt + 10_000, data }, 64);
  return data;
}

export async function fetchPoolReplayBars(
  address: string,
  timeframe: "day" | "hour",
  currency: "usd" | "token",
  before: number,
  token: "base" | "quote" = "base",
) {
  const path = poolReplayPath(address, timeframe, currency, before, token);
  return { ...await sharedRead(path), path };
}

export function fetchRawPoolTrades(pool: string) {
  const path = `/networks/solana/pools/${encodeURIComponent(pool)}/trades`;
  return sharedRead(path + "?include_anomalous=true", path);
}

export function fetchRawTokenInfo(mint: string) {
  return sharedRead(`/networks/solana/tokens/${encodeURIComponent(mint)}/info`);
}

// A caller's display label must never become shared identity or risk evidence.
function displayTokenIntel(entry: TokenIntelEntry, fallbackSymbol: string): TokenSafetyIntel {
  return { ...entry.data, symbol: entry.verifiedSymbol || fallbackSymbol || "" };
}

export async function fetchTokenSafetyAndTrades(
  mint: string,
  poolAddress: string,
  fallbackSymbol = ""
): Promise<TokenSafetyIntel> {
  const cacheKey = `${mint}::${poolAddress}`;
  const cached = tokenIntelCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return displayTokenIntel(cached, fallbackSymbol);
  }

  const [infoRes, tradesRes] = await Promise.allSettled([
    fetchRawTokenInfo(mint),
    poolAddress ? fetchRawPoolTrades(poolAddress) : Promise.resolve(null),
  ]);

  let source: DataSource = "fallback";
  let verifiedAttrSymbol: string | null = null;
  let name = "";
  let imageUrl: string | null = null;
  let gtScore: number | null = null;
  let gtVerified = false;
  let isHoneypot: boolean | null = null;
  let mintAuthority: string | null = null;
  let freezeAuthority: string | null = null;
  let holdersCount: number | null = null;
  let top10HolderPct: number | null = null;
  let holderUpdatedAt: number | undefined;
  let categories: string[] = [];

  if (infoRes.status === "fulfilled") {
    source = infoRes.value.source;
    const attr = (infoRes.value.json as RawTokenInfoPayload)?.data?.attributes;
    if (attr?.address === mint) {
      verifiedAttrSymbol = typeof attr.symbol === "string" ? attr.symbol.trim() || null : null;
      name = attr.name || verifiedAttrSymbol || "";
      imageUrl = attr.image_url || null;
      const quality = tokenQuality(infoRes.value, mint);
      gtScore = quality?.score ?? null;
      gtVerified = Boolean(attr.gt_verified);
      isHoneypot = quality?.honeypot ?? null;

      mintAuthority = parseAuthorityFlag(attr.mint_authority);
      freezeAuthority = parseAuthorityFlag(attr.freeze_authority);

      const parsedHolders = amount(attr.holders?.count);
      holdersCount = Number.isSafeInteger(parsedHolders) ? parsedHolders : null;
      const ownership = holderShare(infoRes.value, mint);
      top10HolderPct = ownership?.top10 ?? null;
      holderUpdatedAt = ownership?.updatedAt;

      categories = Array.isArray(attr.categories) ? attr.categories.slice(0, 6) : [];
    }
  }

  const allTrades: RecentPoolTrade[] = [];
  if (tradesRes.status === "fulfilled" && tradesRes.value) {
    if (source === "fallback") source = tradesRes.value.source;
    const rawTrades = (tradesRes.value.json as { data?: RawTradeItem[] })?.data || [];
    for (const item of rawTrades) {
      const a = item.attributes;
      if (!a?.tx_hash || !a.block_timestamp || !["buy", "sell"].includes(a.kind?.toLowerCase() ?? "")) continue;
      const vol = Number(a.volume_in_usd || 0);
      const kind = a.kind?.toLowerCase() === "sell" ? "sell" : "buy";
      const price = Number(kind === "sell" ? a.price_from_in_usd : a.price_to_in_usd);
      if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(vol) || vol <= 0) continue;
      allTrades.push({
        txHash: a.tx_hash,
        blockTimestamp: a.block_timestamp,
        kind,
        volumeUsd: Number.isFinite(vol) ? vol : 0,
        priceUsd: Number.isFinite(price) ? price : 0,
        traderAddress: a.tx_from_address || "",
        isAnomalous: a.is_anomalous === true,
      });
    }
  }

  let buyVol = 0;
  let sellVol = 0;
  let whaleTradesCount = 0;
  let anomalousTradesCount = 0;
  for (const t of allTrades) {
    if (t.kind === "buy") buyVol += t.volumeUsd;
    else sellVol += t.volumeUsd;
    if (t.volumeUsd >= 10_000) whaleTradesCount += 1;
    if (t.isAnomalous) anomalousTradesCount += 1;
  }

  const totalTradeVol = buyVol + sellVol;
  const buyVolumeSharePct =
    totalTradeVol > 0 ? Number(((buyVol / totalTradeVol) * 100).toFixed(1)) : null;

  // Deterministic On-Chain Risk Verdict (zero LLM guessing)
  const verdictReasons: string[] = [];
  let riskPoints = 0;

  const impersonation = detectTokenImpersonation(verifiedAttrSymbol ?? "", mint);
  const hasImpersonation = impersonation.isHomograph || impersonation.isFakeCanonical;
  if (hasImpersonation) {
    verdictReasons.push(impersonation.reasonEn || "Token impersonation detected");
  }
  if (isHoneypot === true) {
    riskPoints += 5;
    verdictReasons.push("Honeypot flag triggered by CoinGecko on-chain scanner");
  }
  if (isActiveAuthority(mintAuthority)) {
    riskPoints += 2;
    verdictReasons.push(`Mint authority active (${mintAuthority}) — issuer can mint supply`);
  } else {
    verdictReasons.push(mintAuthority === null ? "Mint authority unverified" : "Mint authority inactive");
  }
  if (isActiveAuthority(freezeAuthority)) {
    riskPoints += 2;
    verdictReasons.push(`Freeze authority active (${freezeAuthority}) — accounts can be frozen`);
  } else {
    verdictReasons.push(freezeAuthority === null ? "Freeze authority unverified" : "Freeze authority inactive");
  }
  if (top10HolderPct !== null) {
    if (top10HolderPct >= CONCENTRATION.high) {
      riskPoints += 2;
      verdictReasons.push(`High concentration · Top 10 hold ${top10HolderPct}%`);
    } else if (top10HolderPct >= CONCENTRATION.elevated) {
      riskPoints += 1;
      verdictReasons.push(`Elevated concentration · Top 10 hold ${top10HolderPct}%`);
    } else {
      verdictReasons.push(`Top 10 hold ${top10HolderPct}%`);
    }
  }
  if (gtScore !== null) {
    if (gtScore < 45) {
      riskPoints += 2;
      verdictReasons.push(`Low GeckoTerminal trust score (${gtScore}/100)`);
    } else if (gtScore >= 75) {
      verdictReasons.push(`Strong GeckoTerminal trust score (${gtScore}/100)`);
    }
  }
  if (anomalousTradesCount > 0) {
    riskPoints += 1;
    verdictReasons.push(`${anomalousTradesCount} anomalous swaps flagged in recent pool tape`);
  }

  const needsReview = riskPoints >= 2 || top10HolderPct === null || top10HolderPct >= CONCENTRATION.elevated ||
    anomalousTradesCount > 0 || mintAuthority === null || freezeAuthority === null;
  const verdict: TokenSafetyIntel["verdict"] = hasImpersonation || riskPoints >= 4
    ? "High Risk" : needsReview ? "Caution" : "Clean";

  const intel: TokenSafetyIntel = {
    mint,
    poolAddress,
    symbol: verifiedAttrSymbol ?? "",
    name,
    imageUrl,
    gtScore,
    gtVerified,
    isHoneypot,
    mintAuthority,
    freezeAuthority,
    holdersCount,
    top10HolderPct,
    holderUpdatedAt,
    categories,
    recentTrades: allTrades.slice(0, 12),
    whaleTradesCount,
    anomalousTradesCount,
    buyVolumeSharePct,
    verdict,
    verdictReasons: verdictReasons.slice(0, 4),
    source,
  };

  const entry: TokenIntelEntry = {
    data: intel,
    verifiedSymbol: verifiedAttrSymbol,
    expiresAt: Date.now() + INTEL_TTL_MS,
    source,
  };
  if (source !== "fallback") setBoundedMap(tokenIntelCache, cacheKey, entry);
  return displayTokenIntel(entry, fallbackSymbol);
}

export function clearCoinGeckoCachesForTest(): void {
  retryAfter.clear();
  poolSnapshots.clear();
  recentReads.clear();
  poolCache.clear();
  ohlcvCache.clear();
  tokenIntelCache.clear();
}
