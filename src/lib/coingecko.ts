import { setBoundedMap } from "./rate-limit";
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
  timeframe: "day" | "hour";
}

const poolCache = new Map<string, CacheEntry<SolanaPool[]>>();
const ohlcvCache = new Map<string, OhlcvCacheEntry>();
const tokenIntelCache = new Map<string, CacheEntry<TokenSafetyIntel>>();

const POOLS_TTL_MS = 60_000; // 60s cache
const OHLCV_TTL_MS = 120_000; // 2m cache for 90d daily candles
const INTEL_TTL_MS = 120_000; // 2m cache for token safety + recent trades

const SOL_MINT = "So11111111111111111111111111111111111111112";
const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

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

function getApiConfig() {
  const cfg = getCoinGeckoApiConfig();
  if (cfg.tierMode === "pro") {
    return {
      mode: "coingecko-pro" as const,
      baseUrl: cfg.onchainBaseUrl,
      headers: cfg.onchainHeaders,
    };
  }
  return {
    mode: "geckoterminal-public" as const,
    baseUrl: cfg.onchainBaseUrl,
    headers: cfg.onchainHeaders,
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

function inferFeeBps(name: string, dexId: string): number {
  const match = name.match(/(\d+(?:\.\d+)?)%/);
  if (match) {
    return Math.round(parseFloat(match[1]) * 100);
  }
  const lowerDex = dexId.toLowerCase();
  if (lowerDex.includes("meteora")) return 20;
  if (lowerDex.includes("orca")) return 30;
  return 25;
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

function computePoolHealth(
  reserveUsd: number,
  volume24hUsd: number,
  buys: number,
  sells: number
): {
  score: number;
  label: "Strong" | "Moderate" | "Thin";
} {
  let score = 40;
  if (reserveUsd >= 5_000_000) score += 35;
  else if (reserveUsd >= 1_000_000) score += 28;
  else if (reserveUsd >= 250_000) score += 18;
  else if (reserveUsd >= 75_000) score += 8;
  else score -= 12;

  const volToTvl = volume24hUsd / Math.max(reserveUsd, 1);
  if (volToTvl >= 0.15 && volToTvl <= 6) score += 15;
  else if (volToTvl > 15) score -= 10;

  const totalTx = buys + sells;
  if (totalTx >= 500) score += 10;
  else if (totalTx >= 100) score += 5;
  else if (totalTx === 0 || volume24hUsd <= 0) score -= 25;

  const clamped = Math.max(15, Math.min(99, Math.round(score)));
  const label: "Strong" | "Moderate" | "Thin" =
    clamped >= 75 ? "Strong" : clamped >= 50 ? "Moderate" : "Thin";
  return { score: clamped, label };
}

interface RawPoolItem {
  id?: string;
  attributes?: {
    address?: string;
    name?: string;
    base_token_price_usd?: string | null;
    price_change_percentage?: { h24?: string | null };
    volume_usd?: { h24?: string | null };
    reserve_in_usd?: string | null;
    fdv_usd?: string | null;
    pool_created_at?: string | null;
    transactions?: { h24?: { buys?: number; sells?: number } };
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

function normalizePools(payload: {
  data?: RawPoolItem[];
  included?: RawIncludedItem[];
}): SolanaPool[] {
  const includedMap = new Map<string, RawIncludedItem>();
  for (const inc of payload.included || []) {
    if (inc.id) includedMap.set(inc.id, inc);
  }

  const results: SolanaPool[] = [];
  const seen = new Set<string>();

  for (const item of payload.data || []) {
    const attr = item.attributes;
    if (!attr?.address || seen.has(attr.address)) continue;

    const priceUsd = Number(attr.base_token_price_usd || 0);
    const reserveUsd = Number(attr.reserve_in_usd || 0);
    const volume24hUsd = Number(attr.volume_usd?.h24 || 0);
    if (!Number.isFinite(priceUsd) || priceUsd <= 0 || reserveUsd < 10_000) continue;

    seen.add(attr.address);

    const baseTokenId = item.relationships?.base_token?.data?.id || "";
    const quoteTokenId = item.relationships?.quote_token?.data?.id || "";
    const dexId = item.relationships?.dex?.data?.id || "raydium";

    const baseMeta = includedMap.get(baseTokenId);
    const quoteMeta = includedMap.get(quoteTokenId);
    const dexMeta = includedMap.get(dexId);

    const rawName = attr.name || "TOKEN / SOL";
    const cleanedPair = rawName.replace(/\s+\d+(\.\d+)?%$/, "").trim();
    const pairParts = cleanedPair.split("/").map((s) => s.trim());

    const rawBaseSym = baseMeta?.attributes?.symbol || pairParts[0] || "TOKEN";
    const rawQuoteSym = quoteMeta?.attributes?.symbol || pairParts[1] || "SOL";
    // Normalize leading cashtag `$` returned by CoinGecko for memecoins (e.g. `$WIF` -> `WIF`)
    const baseSymbol = rawBaseSym.trim().replace(/^\$+/, "") || rawBaseSym.trim() || "TOKEN";
    const quoteSymbol = rawQuoteSym.trim().replace(/^\$+/, "") || rawQuoteSym.trim() || "SOL";
    const baseMint =
      baseMeta?.attributes?.address || baseTokenId.replace(/^solana_/, "") || SOL_MINT;
    const quoteMint =
      quoteMeta?.attributes?.address || quoteTokenId.replace(/^solana_/, "") || USDC_MINT;

    const buys24h = Number(attr.transactions?.h24?.buys || 0);
    const sells24h = Number(attr.transactions?.h24?.sells || 0);
    const feeTierBps = inferFeeBps(rawName, dexId);
    const estimatedBaseApr = Number(
      Math.min(
        ((volume24hUsd * (feeTierBps / 10_000)) / Math.max(reserveUsd, 1)) * 365 * 100,
        450
      ).toFixed(1)
    );

    const health = computePoolHealth(reserveUsd, volume24hUsd, buys24h, sells24h);
    const isSolPaired =
      quoteSymbol.toUpperCase() === "SOL" || quoteSymbol.toUpperCase() === "WSOL";

    results.push({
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
      priceChange24h: Number(attr.price_change_percentage?.h24 || 0),
      volume24hUsd,
      reserveUsd,
      fdvUsd: attr.fdv_usd ? Number(attr.fdv_usd) : null,
      buys24h,
      sells24h,
      poolCreatedAt: attr.pool_created_at || null,
      feeTierBps,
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

async function fetchJsonWithFallback(
  proPath: string,
  publicPath: string = proPath
): Promise<{
  json: unknown;
  source: "coingecko-pro" | "geckoterminal-public";
}> {
  const cfg = getApiConfig();
  const tryFetch = async (
    baseUrl: string,
    path: string,
    headers: Record<string, string>,
    source: "coingecko-pro" | "geckoterminal-public"
  ) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 9_000);
    try {
      const res = await fetch(`${baseUrl}${path}`, {
        headers,
        signal: controller.signal,
        cache: "no-store",
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const json = await res.json();
      return { json, source };
    } finally {
      clearTimeout(timer);
    }
  };

  if (cfg.mode === "coingecko-pro") {
    try {
      return await tryFetch(cfg.baseUrl, proPath, cfg.headers, "coingecko-pro");
    } catch {
      // Automatic fallback to public GeckoTerminal if Pro path fails or rate-limits
      return await tryFetch(
        "https://api.geckoterminal.com/api/v2",
        publicPath,
        { Accept: "application/json;version=20230302" },
        "geckoterminal-public"
      );
    }
  }

  return await tryFetch(cfg.baseUrl, publicPath, cfg.headers, "geckoterminal-public");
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

  const totalTx = Math.max(0, (pool.buys24h || 0) + (pool.sells24h || 0));
  const reserveUsd = Number.isFinite(pool.reserveUsd) ? pool.reserveUsd : 0;
  const volume24hUsd = Number.isFinite(pool.volume24hUsd) ? pool.volume24hUsd : 0;
  const change24h = Number.isFinite(pool.priceChange24h) ? pool.priceChange24h : 0;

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
  const aVol = Number.isFinite(a.volume24hUsd) ? Math.max(0, a.volume24hUsd) : 0;
  const bVol = Number.isFinite(b.volume24hUsd) ? Math.max(0, b.volume24hUsd) : 0;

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

export async function fetchSolanaPools(
  query?: string,
  preset: PoolPreset = "top-solana"
): Promise<{
  pools: SolanaPool[];
  source: DataSource;
  stale?: boolean;
  error?: string;
}> {
  const cleanQuery = (query || "").trim();
  const cacheKey = `${preset}::${(cleanQuery || "__default__").toLowerCase()}`;
  const cached = poolCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return { pools: cached.data, source: cached.source, stale: false };
  }

  let lastError: string | undefined;

  try {
    let pools: SolanaPool[] = [];
    let source: "coingecko-pro" | "geckoterminal-public" = "geckoterminal-public";

    if (cleanQuery.length >= 2) {
      const searchPath = `/search/pools?query=${encodeURIComponent(cleanQuery)}&network=solana&include=base_token,quote_token,dex`;
      const res = await fetchJsonWithFallback(searchPath);
      source = res.source;
      pools = normalizePools(res.json as { data?: RawPoolItem[]; included?: RawIncludedItem[] });
    } else if (preset === "rwa") {
      // Query real Solana tokenized stock & tokenized gold pools (NVDAx + PAXG)
      const [nvdaRes, paxgRes] = await Promise.allSettled([
        fetchJsonWithFallback(
          `/search/pools?query=NVDAx&network=solana&include=base_token,quote_token,dex`
        ),
        fetchJsonWithFallback(
          `/search/pools?query=PAXG&network=solana&include=base_token,quote_token,dex`
        ),
      ]);

      const lists: SolanaPool[][] = [];
      if (nvdaRes.status === "fulfilled") {
        source = nvdaRes.value.source;
        lists.push(
          normalizePools(
            nvdaRes.value.json as { data?: RawPoolItem[]; included?: RawIncludedItem[] }
          )
        );
      }
      if (paxgRes.status === "fulfilled") {
        source = paxgRes.value.source;
        lists.push(
          normalizePools(
            paxgRes.value.json as { data?: RawPoolItem[]; included?: RawIncludedItem[] }
          )
        );
      }
      pools = mergeUniquePools(lists);
    } else if (preset === "meme") {
      const memeProPath = `/networks/solana/trending_pools?include=base_token,quote_token,dex`;
      const res = await fetchJsonWithFallback(memeProPath);
      source = res.source;
      pools = normalizePools(res.json as { data?: RawPoolItem[]; included?: RawIncludedItem[] });
    } else {
      // Default top-solana: use Pro-exclusive /pools/megafilter with automatic fallback to /networks/solana/pools
      const proMegafilterPath = `/pools/megafilter?networks=solana&include=base_token,quote_token,dex&sort=h24_volume_usd_desc&reserve_in_usd_min=50000`;
      const publicPoolsPath = `/networks/solana/pools?include=base_token,quote_token,dex&sort=h24_volume_usd_desc&page=1`;
      const res = await fetchJsonWithFallback(proMegafilterPath, publicPoolsPath);
      source = res.source;
      pools = normalizePools(res.json as { data?: RawPoolItem[]; included?: RawIncludedItem[] });
    }

    // If non-RWA curated list returned too few clean pools, top up from trending pools
    if (cleanQuery.length < 2 && preset !== "rwa") {
      const cleanCount = pools.filter((p) => !classifyPoolHygiene(p).suspicious).length;
      if (cleanCount < 6) {
        const trending = await fetchJsonWithFallback(
          `/networks/solana/trending_pools?include=base_token,quote_token,dex`
        );
        const extra = normalizePools(
          trending.json as { data?: RawPoolItem[]; included?: RawIncludedItem[] }
        );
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
      setBoundedMap(poolCache, cacheKey, {
        data: pools,
        expiresAt: Date.now() + POOLS_TTL_MS,
        source,
      });
      return { pools, source, stale: false };
    }

    // Explicit search queries with 0 matches must return an authentic empty result,
    // NEVER unrelated cached or synthetic pools!
    if (cleanQuery.length >= 2) {
      return { pools: [], source, stale: false };
    }
  } catch (err) {
    lastError =
      err instanceof Error && err.message
        ? err.message
        : "CoinGecko / GeckoTerminal upstream unavailable";
    if (cleanQuery.length >= 2) {
      if (cached && cached.data.length > 0) {
        return {
          pools: cached.data,
          source: cached.source,
          stale: true,
          error: lastError,
        };
      }
      return { pools: [], source: "fallback", stale: false, error: lastError };
    }
  }

  // Zero-mock policy: return ONLY the latest real cached snapshot (stale-while-revalidate),
  // or an honest empty array with error status when cache is empty. NEVER return static fake prices.
  if (cached && cached.data.length > 0) {
    return {
      pools: cached.data,
      source: cached.source,
      stale: true,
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

function parseRawOhlcvList(
  list: number[][],
  includeHourLabel = false
): OhlcvCandle[] {
  return [...list]
    .reverse()
    .map((row) => {
      const [ts, open, high, low, close, volume] = row;
      const d = new Date(ts * 1000);
      const dateLabel = includeHourLabel
        ? `${d.toLocaleDateString("en-US", { month: "short", day: "numeric" })} ${String(d.getUTCHours()).padStart(2, "0")}h`
        : d.toLocaleDateString("en-US", {
            month: "short",
            day: "numeric",
          });
      return {
        timestamp: ts,
        dateLabel,
        open: Number(open),
        high: Number(high),
        low: Number(low),
        close: Number(close),
        volume: Number(volume || 0),
      };
    })
    .filter((c) => Number.isFinite(c.close) && c.close > 0);
}

export async function fetchPoolOhlcv90d(
  poolAddress: string,
  _fallbackSpotPrice?: number
): Promise<{
  candles: OhlcvCandle[];
  source: DataSource;
  stale?: boolean;
  timeframe?: "day" | "hour";
}> {
  void _fallbackSpotPrice;
  const cached = ohlcvCache.get(poolAddress);
  if (cached && cached.expiresAt > Date.now()) {
    return {
      candles: cached.data,
      source: cached.source,
      stale: false,
      timeframe: cached.timeframe,
    };
  }

  const encodedPool = encodeURIComponent(poolAddress);

  // 1. Primary: real 90-day daily candles from CoinGecko Pro / GeckoTerminal
  try {
    const dayPath = `/networks/solana/pools/${encodedPool}/ohlcv/day?aggregate=1&limit=90&currency=usd`;
    const { json, source } = await fetchJsonWithFallback(dayPath);
    const list: number[][] =
      (json as { data?: { attributes?: { ohlcv_list?: number[][] } } })?.data?.attributes
        ?.ohlcv_list || [];

    if (list.length >= 3) {
      const candles = parseRawOhlcvList(list, false);
      if (candles.length >= 3) {
        setBoundedMap(ohlcvCache, poolAddress, {
          data: candles,
          expiresAt: Date.now() + OHLCV_TTL_MS,
          source,
          timeframe: "day",
        });
        return { candles, source, stale: false, timeframe: "day" };
      }
    }
  } catch {
    // Proceed to 4h real candle lookup for newer long-tail pools
  }

  // 2. Real hourly (4h) candles fallback for newly launched long-tail pools with <3 daily candles
  try {
    const hourPath = `/networks/solana/pools/${encodedPool}/ohlcv/hour?aggregate=4&limit=90&currency=usd`;
    const { json, source } = await fetchJsonWithFallback(hourPath);
    const list: number[][] =
      (json as { data?: { attributes?: { ohlcv_list?: number[][] } } })?.data?.attributes
        ?.ohlcv_list || [];

    if (list.length >= 3) {
      const candles = parseRawOhlcvList(list, true);
      if (candles.length >= 3) {
        setBoundedMap(ohlcvCache, poolAddress, {
          data: candles,
          expiresAt: Date.now() + OHLCV_TTL_MS,
          source,
          timeframe: "hour",
        });
        return { candles, source, stale: false, timeframe: "hour" };
      }
    }
  } catch {
    // Proceed to stale real cache or honest empty array
  }

  // 3. Zero-mock policy: return ONLY stale real cached candles if available,
  // NEVER synthesize fake sine-wave candles.
  if (cached && cached.data.length >= 3) {
    return {
      candles: cached.data,
      source: cached.source,
      stale: true,
      timeframe: cached.timeframe,
    };
  }

  return { candles: [], source: "fallback", stale: false };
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

export async function fetchTokenSafetyAndTrades(
  mint: string,
  poolAddress: string,
  fallbackSymbol = "TOKEN"
): Promise<TokenSafetyIntel> {
  const cacheKey = `${mint}::${poolAddress}`;
  const cached = tokenIntelCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.data;
  }

  const [infoRes, tradesRes] = await Promise.allSettled([
    fetchJsonWithFallback(`/networks/solana/tokens/${encodeURIComponent(mint)}/info`),
    fetchJsonWithFallback(`/networks/solana/pools/${encodeURIComponent(poolAddress)}/trades`),
  ]);

  let source: DataSource = "fallback";
  let symbol = fallbackSymbol;
  let name = fallbackSymbol;
  let imageUrl: string | null = null;
  let gtScore: number | null = null;
  let gtVerified = false;
  let isHoneypot: boolean | null = null;
  let mintAuthority: string | null = null;
  let freezeAuthority: string | null = null;
  let holdersCount: number | null = null;
  let top10HolderPct: number | null = null;
  let categories: string[] = [];

  if (infoRes.status === "fulfilled") {
    source = infoRes.value.source;
    const attr = (infoRes.value.json as RawTokenInfoPayload)?.data?.attributes;
    if (attr) {
      symbol = attr.symbol || fallbackSymbol;
      name = attr.name || symbol;
      imageUrl = attr.image_url || null;
      const parsedScore = attr.gt_score != null ? Number(attr.gt_score) : NaN;
      gtScore = Number.isFinite(parsedScore) ? Number(parsedScore.toFixed(1)) : null;
      gtVerified = Boolean(attr.gt_verified);

      if (typeof attr.is_honeypot === "boolean") {
        isHoneypot = attr.is_honeypot;
      } else if (typeof attr.is_honeypot === "string") {
        const lower = attr.is_honeypot.toLowerCase();
        isHoneypot = lower === "yes" || lower === "true";
      }

      mintAuthority = parseAuthorityFlag(attr.mint_authority);
      freezeAuthority = parseAuthorityFlag(attr.freeze_authority);

      const parsedHolders = attr.holders?.count != null ? Number(attr.holders.count) : NaN;
      holdersCount = Number.isFinite(parsedHolders) ? Math.round(parsedHolders) : null;

      const parsedTop10 =
        attr.holders?.distribution_percentage?.top_10 != null
          ? Number(attr.holders.distribution_percentage.top_10)
          : NaN;
      top10HolderPct = Number.isFinite(parsedTop10) ? Number(parsedTop10.toFixed(1)) : null;

      categories = Array.isArray(attr.categories) ? attr.categories.slice(0, 6) : [];
    }
  }

  const allTrades: RecentPoolTrade[] = [];
  if (tradesRes.status === "fulfilled") {
    if (source === "fallback") source = tradesRes.value.source;
    const rawTrades = (tradesRes.value.json as { data?: RawTradeItem[] })?.data || [];
    for (const item of rawTrades) {
      const a = item.attributes;
      if (!a?.tx_hash) continue;
      const vol = Number(a.volume_in_usd || 0);
      const price = Number(a.price_to_in_usd || a.price_from_in_usd || 0);
      const kind = a.kind?.toLowerCase() === "sell" ? "sell" : "buy";
      allTrades.push({
        txHash: a.tx_hash,
        blockTimestamp: a.block_timestamp || new Date().toISOString(),
        kind,
        volumeUsd: Number.isFinite(vol) ? vol : 0,
        priceUsd: Number.isFinite(price) ? price : 0,
        traderAddress: a.tx_from_address || "",
        isAnomalous: Boolean(a.is_anomalous),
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
    totalTradeVol > 0 ? Number(((buyVol / totalTradeVol) * 100).toFixed(1)) : 50;

  // Deterministic On-Chain Risk Verdict (zero LLM guessing)
  const verdictReasons: string[] = [];
  let riskPoints = 0;

  if (isHoneypot === true) {
    riskPoints += 5;
    verdictReasons.push("Honeypot flag triggered by CoinGecko on-chain scanner");
  }
  if (isActiveAuthority(mintAuthority)) {
    riskPoints += 2;
    verdictReasons.push(`Mint authority active (${mintAuthority}) — issuer can mint supply`);
  } else {
    verdictReasons.push("Mint authority revoked or safe");
  }
  if (isActiveAuthority(freezeAuthority)) {
    riskPoints += 2;
    verdictReasons.push(`Freeze authority active (${freezeAuthority}) — accounts can be frozen`);
  } else {
    verdictReasons.push("Freeze authority disabled");
  }
  if (top10HolderPct !== null) {
    if (top10HolderPct >= 60) {
      riskPoints += 2;
      verdictReasons.push(`High whale concentration: Top-10 wallets hold ${top10HolderPct}%`);
    } else if (top10HolderPct >= 35) {
      riskPoints += 1;
      verdictReasons.push(`Moderate concentration: Top-10 wallets hold ${top10HolderPct}%`);
    } else {
      verdictReasons.push(`Well-distributed holders: Top-10 hold ${top10HolderPct}%`);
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

  const verdict: TokenSafetyIntel["verdict"] =
    riskPoints >= 4 ? "High Risk" : riskPoints >= 2 ? "Caution" : "Clean";

  const intel: TokenSafetyIntel = {
    mint,
    poolAddress,
    symbol,
    name,
    imageUrl,
    gtScore,
    gtVerified,
    isHoneypot,
    mintAuthority,
    freezeAuthority,
    holdersCount,
    top10HolderPct,
    categories,
    recentTrades: allTrades.slice(0, 12),
    whaleTradesCount,
    anomalousTradesCount,
    buyVolumeSharePct,
    verdict,
    verdictReasons: verdictReasons.slice(0, 4),
    source,
  };

  if (source !== "fallback") {
    setBoundedMap(tokenIntelCache, cacheKey, {
      data: intel,
      expiresAt: Date.now() + INTEL_TTL_MS,
      source,
    });
  }

  return intel;
}

export function clearCoinGeckoCachesForTest(): void {
  poolCache.clear();
  ohlcvCache.clear();
  tokenIntelCache.clear();
}
