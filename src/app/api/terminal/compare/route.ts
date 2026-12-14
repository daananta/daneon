import { sanitizeUpstreamError } from "@/lib/error-sanitize";
import { fetchWithCoinGeckoBudget } from "@/lib/coingecko-budget";
import { NextRequest, NextResponse } from "next/server";
import {
  comparePoolsActiveFirst,
  fetchSolanaPools,
  getCoinGeckoApiConfig,
} from "@/lib/coingecko";
import { checkRateLimit, getClientIp, setBoundedMap } from "@/lib/rate-limit";
import { fetchSolanaMintOnChainIntel } from "@/lib/solana-onchain";
import { USD_PEGGED_SYMBOLS } from "@/lib/solana-assets";
import type { SolanaPool } from "@/lib/types";
import type { TerminalCandle } from "@/terminal/types";

export const maxDuration = 60;

export interface MultiCompareItem {
  pool: SolanaPool;
  candles: TerminalCandle[];
  rsi14: number | null;
  volToTvl: number | null;
  top10HolderPct: number | null;
  holdersCount: number | null;
  tokenProgram: "spl-token" | "token-2022" | "unknown";
  gtScore: number | null;
  provenance: {
    coingeckoUrl: string;
    geckoTerminalUrl: string;
    solscanUrl: string;
  };
}

export interface MultiCompareResponse {
  title: string;
  preset?: string;
  items: MultiCompareItem[];
  source: "coingecko-pro" | "geckoterminal-public" | "fallback";
  fetchedAt: string;
}

interface CacheEntry {
  data: MultiCompareResponse;
  expiresAt: number;
}

const CACHE_TTL_MS = 30_000;
const OHLCV_TIMEOUT_MS = 5_500;
const ONCHAIN_BUDGET_MS = 3_000;
const CATEGORY_TIMEOUT_MS = 4_000;
const MAX_COMPARE_SYMBOLS = 8;
const MAX_INFLIGHT = 64;
const VALID_COMPARE_SYMBOL_RE = /^[A-Za-z0-9._-]{2,16}$/;

const compareCache = new Map<string, CacheEntry>();
const inFlightCompare = new Map<string, Promise<MultiCompareResponse>>();

const EXCLUDED_MEME_SYMBOLS = new Set([
  "SOL",
  "WSOL",
  ...USD_PEGGED_SYMBOLS,
  "WETH",
  "ETH",
  "CBBTC",
  "WBTC",
  "BTC",
  "JLP",
  "MSOL",
  "JITOSOL",
  "BSOL",
  "PAXG",
  "NVDAX",
]);

const SOLANA_SYMBOL_ALIASES: Record<string, string[]> = {
  ETH: ["WETH", "ETH"],
  WETH: ["WETH", "ETH"],
  BTC: ["CBBTC", "WBTC", "BTC"],
  SOL: ["SOL", "WSOL"],
  WSOL: ["SOL", "WSOL"],
};

const AI_MEME_KEYWORDS = [
  "AI",
  "FART",
  "GOAT",
  "ZEREBRO",
  "ACT",
  "GRIFFAIN",
  "PIPPIN",
  "ALCH",
  "ARC",
  "SWARMS",
  "AGENT",
  "ELIZA",
  "VIRTUAL",
  "BOT",
  "GPT",
  "GROK",
  "NEURAL",
];

function computeRsi14(closes: number[]): number | null {
  const valid = closes.filter((c) => Number.isFinite(c) && c > 0);
  if (valid.length < 15) return null;

  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= 14; i += 1) {
    const delta = valid[i] - valid[i - 1];
    if (delta > 0) gainSum += delta;
    else lossSum += Math.abs(delta);
  }

  let avgGain = gainSum / 14;
  let avgLoss = lossSum / 14;

  for (let i = 15; i < valid.length; i += 1) {
    const delta = valid[i] - valid[i - 1];
    const gain = delta > 0 ? delta : 0;
    const loss = delta < 0 ? Math.abs(delta) : 0;
    avgGain = (avgGain * 13 + gain) / 14;
    avgLoss = (avgLoss * 13 + loss) / 14;
  }

  if (avgLoss === 0) {
    return avgGain === 0 ? 50 : 100;
  }

  const rs = avgGain / avgLoss;
  const rsi = 100 - 100 / (1 + rs);
  return Number(Math.max(0, Math.min(100, rsi)).toFixed(1));
}

function getApiConfig() {
  const cfg = getCoinGeckoApiConfig();
  return {
    isPro: cfg.tierMode === "pro",
    tierMode: cfg.tierMode,
    onchainBaseUrl: cfg.onchainBaseUrl,
    onchainHeaders: cfg.onchainHeaders,
    coinsBaseUrl: cfg.coinsBaseUrl,
    coinsHeaders: cfg.coinsHeaders,
  };
}

async function fetchJsonTimed(
  url: string,
  headers: Record<string, string>,
  timeoutMs: number
): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchWithCoinGeckoBudget(url, {
      headers,
      signal: controller.signal,
      cache: "no-store",
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchOhlcv15m(
  poolAddress: string,
  limit = 36
): Promise<TerminalCandle[]> {
  const cfg = getApiConfig();
  const path = `/networks/solana/pools/${encodeURIComponent(
    poolAddress
  )}/ohlcv/minute?aggregate=15&limit=${limit}&currency=usd`;

  let json: unknown = null;
  try {
    if (cfg.isPro) {
      try {
        json = await fetchJsonTimed(
          `${cfg.onchainBaseUrl}${path}`,
          cfg.onchainHeaders,
          OHLCV_TIMEOUT_MS
        );
      } catch {
        json = await fetchJsonTimed(
          `https://api.geckoterminal.com/api/v2${path}`,
          { Accept: "application/json;version=20230302" },
          OHLCV_TIMEOUT_MS
        );
      }
    } else {
      json = await fetchJsonTimed(
        `${cfg.onchainBaseUrl}${path}`,
        cfg.onchainHeaders,
        OHLCV_TIMEOUT_MS
      );
    }
  } catch {
    return [];
  }

  const rawList = (
    json as { data?: { attributes?: { ohlcv_list?: unknown } } } | null
  )?.data?.attributes?.ohlcv_list;

  if (!Array.isArray(rawList)) return [];
  const byTime = new Map<number, TerminalCandle>();
  for (const row of rawList) {
    if (!Array.isArray(row) || row.length < 5) continue;
    const rawTs = Number(row[0]);
    const open = Number(row[1]);
    const high = Number(row[2]);
    const low = Number(row[3]);
    const close = Number(row[4]);
    const volume = row.length >= 6 ? Number(row[5]) : 0;

    if (
      !Number.isFinite(rawTs) ||
      rawTs <= 0 ||
      !Number.isFinite(open) ||
      open <= 0 ||
      !Number.isFinite(high) ||
      high <= 0 ||
      !Number.isFinite(low) ||
      low <= 0 ||
      !Number.isFinite(close) ||
      close <= 0
    ) {
      continue;
    }

    const time = Math.floor(rawTs > 1_000_000_000_000 ? rawTs / 1000 : rawTs);
    if (byTime.has(time)) continue;

    byTime.set(time, {
      time,
      open,
      high: Math.max(high, open, close),
      low: Math.min(low, open, close),
      close,
      volume: Number.isFinite(volume) && volume >= 0 ? volume : 0,
    });
  }
  return Array.from(byTime.values()).sort((a, b) => a.time - b.time);
}

async function fetchCategoryTopSymbols(category: string): Promise<string[]> {
  const cfg = getApiConfig();
  const path = `/coins/markets?vs_currency=usd&category=${encodeURIComponent(
    category
  )}&order=volume_desc&per_page=15&page=1`;
  try {
    let json: unknown;
    if (cfg.tierMode === "pro" || cfg.tierMode === "demo") {
      try {
        json = await fetchJsonTimed(
          `${cfg.coinsBaseUrl}${path}`,
          cfg.coinsHeaders,
          CATEGORY_TIMEOUT_MS
        );
      } catch {
        // Fall back cleanly to public CoinGecko v3 when Pro/Demo fails or rate-limits
        json = await fetchJsonTimed(
          `https://api.coingecko.com/api/v3${path}`,
          { Accept: "application/json" },
          CATEGORY_TIMEOUT_MS
        );
      }
    } else {
      json = await fetchJsonTimed(
        `https://api.coingecko.com/api/v3${path}`,
        { Accept: "application/json" },
        CATEGORY_TIMEOUT_MS
      );
    }
    if (!Array.isArray(json)) return [];
    return (json as Array<{ symbol?: string }>)
      .map((item) => (item?.symbol || "").trim().toUpperCase())
      .filter((sym) => sym.length >= 2 && !EXCLUDED_MEME_SYMBOLS.has(sym));
  } catch {
    return [];
  }
}

function normalizeSym(sym: string): string {
  return sym.replace(/^\$+/, "").trim().toUpperCase();
}

function dedupeDistinctTokens(pools: SolanaPool[], limit: number): SolanaPool[] {
  const seenMint = new Set<string>();
  const seenSym = new Set<string>();
  const result: SolanaPool[] = [];

  for (const p of pools) {
    const sym = normalizeSym(p.baseSymbol);
    if (seenMint.has(p.baseMint) || seenSym.has(sym)) continue;
    seenMint.add(p.baseMint);
    seenSym.add(sym);
    result.push(p);
    if (result.length >= limit) break;
  }

  return result;
}

async function resolvePoolForSymbol(rawSym: string): Promise<SolanaPool | null> {
  const clean = normalizeSym(rawSym);
  if (!VALID_COMPARE_SYMBOL_RE.test(clean)) return null;

  const aliases = SOLANA_SYMBOL_ALIASES[clean] || [clean];
  const primaryQuery = aliases[0];
  const { pools, source, stale } = await fetchSolanaPools(primaryQuery, "top-solana");
  if (source === "fallback" || stale) return null;

  const exactMatches = pools.filter((p) =>
    !p.suspiciousFlags?.length && aliases.includes(normalizeSym(p.baseSymbol))
  );

  if (exactMatches.length > 0) {
    // Prefer active liquid pools above $0-volume/0-trade pools, then USDC/SOL quote
    exactMatches.sort((a, b) => {
      const aActive =
        a.volume24hUsd != null && a.volume24hUsd > 0 && (a.buys24h || 0) + (a.sells24h || 0) > 0 ? 1 : 0;
      const bActive =
        b.volume24hUsd != null && b.volume24hUsd > 0 && (b.buys24h || 0) + (b.sells24h || 0) > 0 ? 1 : 0;
      if (aActive !== bActive) return bActive - aActive;
      const aPreferred =
        a.quoteSymbol.toUpperCase() === "USDC" ||
        a.quoteSymbol.toUpperCase() === "SOL"
          ? 1
          : 0;
      const bPreferred =
        b.quoteSymbol.toUpperCase() === "USDC" ||
        b.quoteSymbol.toUpperCase() === "SOL"
          ? 1
          : 0;
      if (aPreferred !== bPreferred) return bPreferred - aPreferred;
      return comparePoolsActiveFirst(a, b);
    });
    return exactMatches[0];
  }

  return null;
}

async function resolveAiMemePools(): Promise<SolanaPool[]> {
  const [aiCatRes, memePoolsRes] = await Promise.allSettled([
    fetchCategoryTopSymbols("ai-meme-coins"),
    fetchSolanaPools("", "meme"),
  ]);

  const aiSymbols =
    aiCatRes.status === "fulfilled" ? aiCatRes.value.slice(0, 6) : [];
  const trendingPools =
    memePoolsRes.status === "fulfilled" && memePoolsRes.value.source !== "fallback" && !memePoolsRes.value.stale
      ? memePoolsRes.value.pools : [];

  const filteredTrending = trendingPools.filter(
    (p) => !EXCLUDED_MEME_SYMBOLS.has(normalizeSym(p.baseSymbol))
  );

  // Prioritize trending pools that match live AI-meme symbols or AI keywords
  const aiSymbolSet = new Set(aiSymbols);
  const aiTrendingHits = filteredTrending.filter((p) => {
    const sym = normalizeSym(p.baseSymbol);
    return (
      aiSymbolSet.has(sym) ||
      AI_MEME_KEYWORDS.some((kw) => sym.includes(kw))
    );
  });

  // Also resolve top AI-meme symbols from CoinGecko's live ai-meme-coins category in parallel
  const candidateSymbolsToQuery = (
    aiSymbols.length > 0
      ? aiSymbols.slice(0, 4)
      : ["FARTCOIN", "PIPPIN", "AI16Z", "GOAT"]
  ).filter(
    (sym) => !aiTrendingHits.some((p) => normalizeSym(p.baseSymbol) === sym)
  );

  const searchedResults = await Promise.allSettled(
    candidateSymbolsToQuery.slice(0, 4).map((sym) => resolvePoolForSymbol(sym))
  );

  const aiSearchedPools: SolanaPool[] = [];
  for (const res of searchedResults) {
    if (res.status === "fulfilled" && res.value) {
      if (!EXCLUDED_MEME_SYMBOLS.has(normalizeSym(res.value.baseSymbol))) {
        aiSearchedPools.push(res.value);
      }
    }
  }

  const combinedAi = [...aiTrendingHits, ...aiSearchedPools].sort(
    (a, b) => (b.volume24hUsd ?? -1) - (a.volume24hUsd ?? -1)
  );
  const distinctAi = dedupeDistinctTokens(combinedAi, 3);
  if (distinctAi.length >= 3) {
    return distinctAi;
  }

  // Top up with highest-volume live trending Solana meme pools
  const combinedAll = [...distinctAi, ...filteredTrending].sort(
    (a, b) => (b.volume24hUsd ?? -1) - (a.volume24hUsd ?? -1)
  );
  return dedupeDistinctTokens(combinedAll, 3);
}

async function resolveRwaPools(): Promise<SolanaPool[]> {
  const [rwaRes, tslaRes, paxgRes] = await Promise.allSettled([
    fetchSolanaPools("", "rwa"),
    resolvePoolForSymbol("TSLAx"),
    resolvePoolForSymbol("PAXG"),
  ]);

  const basePools = rwaRes.status === "fulfilled" && rwaRes.value.source !== "fallback" && !rwaRes.value.stale
    ? rwaRes.value.pools : [];
  const extras: SolanaPool[] = [];
  if (paxgRes.status === "fulfilled" && paxgRes.value) extras.push(paxgRes.value);
  if (tslaRes.status === "fulfilled" && tslaRes.value) extras.push(tslaRes.value);
  const cleanQuotes = new Set([...USD_PEGGED_SYMBOLS, "SOL", "WSOL"]);
  const merged = [...basePools, ...extras]
    .filter((p) => cleanQuotes.has(p.quoteSymbol.trim().toUpperCase()))
    .sort(comparePoolsActiveFirst);

  // Ensure flagship tokenized gold (PAXG) is always represented alongside top tokenized equities
  const topPaxg = merged.find((p) => p.baseSymbol.toUpperCase() === "PAXG");
  const topEquities = dedupeDistinctTokens(
    merged.filter((p) => p.baseSymbol.toUpperCase() !== "PAXG"),
    topPaxg ? 2 : 3
  );
  const combined = topPaxg ? [...topEquities, topPaxg] : topEquities;
  return dedupeDistinctTokens(combined, 3);
}

async function resolveTopPools(): Promise<SolanaPool[]> {
  const { pools, source, stale } = await fetchSolanaPools("", "top-solana");
  if (source === "fallback" || stale) return [];
  const nonStable = pools.filter(
    (p) => !USD_PEGGED_SYMBOLS.has(p.baseSymbol.toUpperCase())
  );
  const sorted = nonStable.sort((a, b) => (b.volume24hUsd ?? -1) - (a.volume24hUsd ?? -1));
  return dedupeDistinctTokens(sorted, 3);
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    promise
      .then((val) => {
        clearTimeout(timer);
        resolve(val);
      })
      .catch(() => {
        clearTimeout(timer);
        resolve(null);
      });
  });
}

async function fetchTokenMetaLight(mint: string): Promise<{
  top10HolderPct: number | null;
  holdersCount: number | null;
  gtScore: number | null;
}> {
  const cfg = getApiConfig();
  const path = `/networks/solana/tokens/${encodeURIComponent(mint)}/info`;
  let json: unknown = null;
  try {
    if (cfg.isPro) {
      try {
        json = await fetchJsonTimed(
          `${cfg.onchainBaseUrl}${path}`,
          cfg.onchainHeaders,
          OHLCV_TIMEOUT_MS
        );
      } catch {
        json = await fetchJsonTimed(
          `https://api.geckoterminal.com/api/v2${path}`,
          { Accept: "application/json;version=20230302" },
          OHLCV_TIMEOUT_MS
        );
      }
    } else {
      json = await fetchJsonTimed(
        `${cfg.onchainBaseUrl}${path}`,
        cfg.onchainHeaders,
        OHLCV_TIMEOUT_MS
      );
    }
  } catch {
    return { top10HolderPct: null, holdersCount: null, gtScore: null };
  }

  const attr = (
    json as {
      data?: {
        attributes?: {
          address?: string;
          gt_score?: number | string | null;
          holders?: {
            count?: number | string | null;
            distribution_percentage?: { top_10?: number | string | null } | null;
          } | null;
        };
      };
    } | null
  )?.data?.attributes;

  if (attr?.address !== mint) return { top10HolderPct: null, holdersCount: null, gtScore: null };
  const parsedGt = attr?.gt_score != null ? Number(attr.gt_score) : NaN;
  const parsedTop10 =
    attr?.holders?.distribution_percentage?.top_10 != null
      ? Number(attr.holders.distribution_percentage.top_10)
      : NaN;
  const parsedHolders =
    attr?.holders?.count != null ? Number(attr.holders.count) : NaN;

  return {
    top10HolderPct: Number.isFinite(parsedTop10)
      ? Number(parsedTop10.toFixed(1))
      : null,
    holdersCount: Number.isFinite(parsedHolders)
      ? Math.round(parsedHolders)
      : null,
    gtScore: Number.isFinite(parsedGt) ? Number(parsedGt.toFixed(1)) : null,
  };
}

async function enrichPoolForCompare(pool: SolanaPool): Promise<MultiCompareItem> {
  const [candles, tokenMeta, onChainRes] = await Promise.all([
    fetchOhlcv15m(pool.address, 36),
    fetchTokenMetaLight(pool.baseMint),
    withTimeout(fetchSolanaMintOnChainIntel(pool.baseMint), ONCHAIN_BUDGET_MS),
  ]);

  const rsi14 = computeRsi14(candles.map((c) => c.close));
  const volToTvl =
    pool.reserveUsd > 0 && pool.volume24hUsd != null
      ? Number((pool.volume24hUsd / pool.reserveUsd).toFixed(2))
      : null;

  const top10HolderPct =
    onChainRes?.top10SupplyPct ?? tokenMeta.top10HolderPct ?? null;
  const holdersCount = tokenMeta.holdersCount;
  const tokenProgram = onChainRes?.tokenProgram ?? "unknown";
  const gtScore = tokenMeta.gtScore;

  const canonicalCoinId =
    pool.coingeckoCoinId === "wrapped-solana"
      ? "solana"
      : pool.coingeckoCoinId;

  return {
    pool,
    candles,
    rsi14,
    volToTvl,
    top10HolderPct,
    holdersCount,
    tokenProgram,
    gtScore,
    provenance: {
      coingeckoUrl: canonicalCoinId
        ? `https://www.coingecko.com/en/coins/${encodeURIComponent(canonicalCoinId)}`
        : pool.geckoTerminalUrl,
      geckoTerminalUrl: pool.geckoTerminalUrl,
      solscanUrl: `https://solscan.io/token/${encodeURIComponent(pool.baseMint)}`,
    },
  };
}

async function buildCompareResponse(params: {
  symbols: string[];
  preset?: string;
}): Promise<MultiCompareResponse> {
  const { symbols, preset } = params;
  let pools: SolanaPool[] = [];
  let title = "So sánh trực tiếp Solana";

  if (symbols.length > 0) {
    const resolved = await Promise.allSettled(
      symbols.slice(0, MAX_COMPARE_SYMBOLS).map((sym) => resolvePoolForSymbol(sym))
    );
    const hits: SolanaPool[] = [];
    for (const r of resolved) {
      if (r.status === "fulfilled" && r.value) {
        hits.push(r.value);
      }
    }
    pools = dedupeDistinctTokens(hits, MAX_COMPARE_SYMBOLS);
    title = `So sánh ${pools.map((p) => p.baseSymbol).join(" · ") || symbols.join(" · ")}`;
  } else if (preset === "ai-meme") {
    pools = await resolveAiMemePools();
    title = "Top 3 Memecoin AI Solana (Live)";
  } else if (preset === "rwa") {
    pools = await resolveRwaPools();
    title = "Top 3 RWA & Vàng Solana (Live)";
  } else {
    pools = await resolveTopPools();
    title = "Top 3 Pool Solana Thanh Khoản Cao";
  }

  const items = await Promise.all(pools.map((p) => enrichPoolForCompare(p)));

  return {
    title,
    ...(preset ? { preset } : {}),
    items,
    source: !items.length ? "fallback" :
      pools.every(pool => pool.observation?.source === "coingecko-pro") ? "coingecko-pro" : "geckoterminal-public",
    fetchedAt: new Date().toISOString(),
  };
}

export async function GET(request: NextRequest) {
  const clientIp = getClientIp(request);
  const rl = checkRateLimit(`terminal-compare:${clientIp}`, {
    limit: 60,
    windowMs: 60_000,
  });
  if (!rl.ok) {
    return NextResponse.json(
      { error: "Too many comparison requests. Please wait a moment." },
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
  const rawSymbols = (sp.get("symbols") || "").trim();
  const rawPreset = (sp.get("preset") || "").trim().toLowerCase();

  const symbols = [...new Set(rawSymbols.split(/[,\s]+/).filter(Boolean).map(normalizeSym))].sort();
  if (rawSymbols.length > 512 || (rawSymbols && !symbols.length) ||
      symbols.some(symbol => !VALID_COMPARE_SYMBOL_RE.test(symbol))) {
    return NextResponse.json(
      { error: "Invalid symbols query parameter" },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  const validPreset = symbols.length ? undefined :
    rawPreset === "ai-meme" || rawPreset === "rwa" ? rawPreset : "top";
  const selected = symbols.slice(0, MAX_COMPARE_SYMBOLS);
  const cacheKey =
    symbols.length > 0 ? `symbols:${selected.join(",")}` : `preset:${validPreset}`;

  const cached = compareCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return NextResponse.json(cached.data, {
      headers: { "Cache-Control": "public, s-maxage=15, stale-while-revalidate=30" },
    });
  }

  let promise = inFlightCompare.get(cacheKey);
  const isOwner = !promise;
  if (!promise) {
    if (inFlightCompare.size >= MAX_INFLIGHT) {
      return NextResponse.json({ error: "Comparisons at capacity" }, {
        status: 503, headers: { "Cache-Control": "no-store", "Retry-After": "3" },
      });
    }
    promise = buildCompareResponse({ symbols: selected, preset: validPreset });
    inFlightCompare.set(cacheKey, promise);
  }

  try {
    const data = await promise;
    if (!data.items.length || data.source === "fallback") {
      return NextResponse.json(data, { headers: { "Cache-Control": "no-store" } });
    }
    if (isOwner) {
      setBoundedMap(compareCache, cacheKey, {
        data,
        expiresAt: Date.now() + CACHE_TTL_MS,
      });
    }
    return NextResponse.json(data, {
      headers: { "Cache-Control": "public, s-maxage=15, stale-while-revalidate=30" },
    });
  } catch (err) {
    return NextResponse.json(
      { error: sanitizeUpstreamError(err, "Failed to build token comparison") },
      { status: 502, headers: { "Cache-Control": "no-store" } }
    );
  } finally {
    if (isOwner && inFlightCompare.get(cacheKey) === promise) {
      inFlightCompare.delete(cacheKey);
    }
  }
}
