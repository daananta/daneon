import { sanitizeUpstreamError } from "@/lib/error-sanitize";
import { includedById, solanaPoolIdentity } from "@/lib/market-risk/pool-identity";
import { fetchWithCoinGeckoBudget } from "@/lib/coingecko-budget";
import { measurement } from "@/lib/market-risk/pool-metrics";
import { clmmVenue, marketFee } from "@/lib/market-risk/pool-fees";
import { NextRequest, NextResponse } from "next/server";
import { freshPoolSnapshot, fetchJsonWithFallback, getCoinGeckoApiConfig, fetchRawTokenInfo } from "@/lib/coingecko";
import { checkRateLimit, getClientIp, setBoundedMap } from "@/lib/rate-limit";
import { isValidSolanaPubkey } from "@/lib/solana-wallet-client";
import type {
  MultiWindowMetric,
  TerminalCoinOverview,
  TerminalPoolDetail,
  WindowTxStats,
} from "@/terminal/types";

type DataSource = "coingecko-pro" | "geckoterminal-public" | "fallback";

interface CacheEntry<T> {
  data: T;
  source: DataSource;
  expiresAt: number;
}

interface PoolFullPayload {
  poolDetail: TerminalPoolDetail;
  coinOverview: TerminalCoinOverview;
}

const poolFullCache = new Map<string, CacheEntry<PoolFullPayload> & { fetchedAt: string }>();
const coinDetailCache = new Map<string, CacheEntry<RawCoinGeckoCoin>>();

const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;
const POOL_FULL_TTL_MS = 30_000;
const MAX_STALE_MS = 5 * 60_000;
const COIN_DETAIL_TTL_MS = 60_000;
const POOL_FULL_CACHE_CONTROL = "public, s-maxage=15, stale-while-revalidate=30";

const SOL_MINT = "So11111111111111111111111111111111111111112";

function mintDecimals(value: unknown) {
  const n = toNullableNum(value);
  return n !== null && Number.isInteger(n) && n >= 0 && n <= 18 ? n : null;
}

function getOnchainApiConfig() {
  const cfg = getCoinGeckoApiConfig();
  return {
    mode: cfg.tierMode === "pro" ? ("coingecko-pro" as const) : ("geckoterminal-public" as const),
    tierMode: cfg.tierMode,
    onchainBaseUrl: cfg.onchainBaseUrl,
    onchainHeaders: cfg.onchainHeaders,
    coinsBaseUrl: cfg.coinsBaseUrl,
    coinsHeaders: cfg.coinsHeaders,
  };
}

async function fetchJsonTimeout(
  url: string,
  headers: Record<string, string>,
  timeoutMs = 9_000
): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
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

interface RawCoinGeckoCoin {
  id?: string;
  symbol?: string;
  name?: string;
  categories?: string[];
  description?: { en?: string };
  image?: { large?: string; small?: string; thumb?: string };
  market_cap_rank?: number | null;
  links?: {
    homepage?: string[];
    twitter_screen_name?: string | null;
    telegram_channel_identifier?: string | null;
    chat_url?: string[];
  };
  market_data?: {
    market_cap?: { usd?: number | null };
    fully_diluted_valuation?: { usd?: number | null };
    high_24h?: { usd?: number | null };
    low_24h?: { usd?: number | null };
    ath?: { usd?: number | null };
    ath_change_percentage?: { usd?: number | null };
    ath_date?: { usd?: string | null };
    atl?: { usd?: number | null };
    atl_change_percentage?: { usd?: number | null };
    atl_date?: { usd?: string | null };
    circulating_supply?: number | null;
    total_supply?: number | null;
    max_supply?: number | null;
    price_change_percentage_7d?: number | null;
    price_change_percentage_30d?: number | null;
  };
}

async function fetchCoinGeckoCoinOverview(
  coinId: string
): Promise<RawCoinGeckoCoin | null> {
  const canonicalId = coinId === "wrapped-solana" ? "solana" : coinId;
  const cached = coinDetailCache.get(canonicalId);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.data;
  }

  const cfg = getOnchainApiConfig();
  const queryPath = `/coins/${encodeURIComponent(
    canonicalId
  )}?localization=false&tickers=false&community_data=false&developer_data=false`;

  try {
    let json: unknown;
    let source: DataSource = "geckoterminal-public";
    if (cfg.tierMode === "pro" || cfg.tierMode === "demo") {
      try {
        json = await fetchJsonTimeout(
          `${cfg.coinsBaseUrl}${queryPath}`,
          cfg.coinsHeaders,
          8_000
        );
        source = cfg.tierMode === "pro" ? "coingecko-pro" : "geckoterminal-public";
      } catch {
        json = await fetchJsonTimeout(
          `https://api.coingecko.com/api/v3${queryPath}`,
          { Accept: "application/json" },
          7_000
        );
      }
    } else {
      json = await fetchJsonTimeout(
        `https://api.coingecko.com/api/v3${queryPath}`,
        { Accept: "application/json" },
        7_000
      );
    }

    const coin = json as RawCoinGeckoCoin;
    if (coin && (coin.id || coin.market_data)) {
      setBoundedMap(coinDetailCache, canonicalId, {
        data: coin,
        source,
        expiresAt: Date.now() + COIN_DETAIL_TTL_MS,
      });
      return coin;
    }
  } catch {
    // Non-fatal: token-info & pool detail still populate coinOverview
  }

  return null;
}

function toNullableNum(val: unknown): number | null {
  return measurement(val, "signed");
}

function toNonEmptyStr(val: unknown): string | null {
  if (typeof val !== "string") return null;
  const s = val.trim();
  return s.length > 0 ? s : null;
}

function cleanDescription(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const stripped = raw
    .replace(/<[^>]*>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\r\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return stripped.length > 0 ? stripped : null;
}

function safeHttpUrl(raw: unknown): string | null {
  const s = toNonEmptyStr(raw);
  if (!s) return null;
  try {
    const parsed = new URL(s);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

function normalizeSocialUrl(
  raw: string | null | undefined,
  prefix: string
): string | null {
  const s = toNonEmptyStr(raw);
  if (!s) return null;
  if (/^https?:\/\//i.test(s)) return safeHttpUrl(s);
  if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return null;
  const handle = s.replace(/^@+/, "").replace(/^\/+/, "");
  return handle ? safeHttpUrl(`${prefix}${handle}`) : null;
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

function parseMultiWindow(
  obj?: Record<string, string | number | null | undefined>, signed = false
): MultiWindowMetric {
  const read = (value: unknown) => measurement(value, signed ? "signed" : "unsigned");
  return {
    m5: read(obj?.m5),
    m15: read(obj?.m15),
    m30: read(obj?.m30),
    h1: read(obj?.h1),
    h6: read(obj?.h6),
    h24: read(obj?.h24),
  };
}

interface RawTxBucket {
  buys?: number | string | null;
  sells?: number | string | null;
  buyers?: number | string | null;
  sellers?: number | string | null;
  unique_traders?: number | string | null;
}

function parseTxBucket(raw?: RawTxBucket | null): WindowTxStats {
  const count = (value: unknown) => {
    const n = toNullableNum(value);
    return n != null && Number.isSafeInteger(n) && n >= 0 ? n : null;
  };
  // A trader may be on both sides. Summing buyers and sellers double counts them.
  return { buys: count(raw?.buys), sells: count(raw?.sells), buyers: count(raw?.buyers),
    sellers: count(raw?.sellers), uniqueTraders: count(raw?.unique_traders) };
}

interface RawPoolDetailResponse {
  data?: {
    id?: string;
    attributes?: {
      address?: string;
      name?: string;
      pool_name?: string;
      pool_fee_percentage?: string | number | null;
      pool_created_at?: string | null;
      base_token_price_usd?: string | number | null;
      quote_token_price_usd?: string | number | null;
      base_token_price_native_currency?: string | number | null;
      market_cap_usd?: string | number | null;
      fdv_usd?: string | number | null;
      reserve_in_usd?: string | number | null;
      price_change_percentage?: Record<string, string | number | null>;
      volume_usd?: Record<string, string | number | null>;
      transactions?: {
        m5?: RawTxBucket;
        h1?: RawTxBucket;
        h6?: RawTxBucket;
        h24?: RawTxBucket;
      };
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
    attributes?: {
      address?: string;
      symbol?: string;
      name?: string;
      decimals?: number | string | null;
      image_url?: string | null;
      coingecko_coin_id?: string | null;
    };
  }>;
}

interface RawTokenInfoResponse {
  data?: {
    attributes?: {
      address?: string;
      name?: string;
      symbol?: string;
      decimals?: number | string | null;
      image_url?: string | null;
      coingecko_coin_id?: string | null;
      description?: string | null;
      websites?: string[] | null;
      twitter_handle?: string | null;
      telegram_handle?: string | null;
      discord_url?: string | null;
      categories?: string[] | null;
      gt_score?: number | string | null;
      gt_verified?: boolean | null;
      is_honeypot?: boolean | string | null;
      mint_authority?: string | null;
      freeze_authority?: string | null;
    };
  };
}

function parseHoneypot(raw: unknown): boolean | null {
  if (typeof raw === "boolean") return raw;
  if (typeof raw === "string") {
    const lower = raw.trim().toLowerCase();
    if (lower === "yes" || lower === "true") return true;
    if (lower === "no" || lower === "false") return false;
  }
  return null;
}

export async function GET(request: NextRequest) {
  const clientIp = getClientIp(request);
  const rl = checkRateLimit(`terminal-pool-full:${clientIp}`, {
    limit: 120,
    windowMs: 60_000,
  });
  if (!rl.ok) {
    return NextResponse.json(
      { error: "Too many pool detail requests. Please wait a moment." },
      {
        status: 429,
        headers: {
          ...NO_STORE_HEADERS,
          "Retry-After": String(rl.retryAfterSec),
          "X-RateLimit-Remaining": "0",
        },
      }
    );
  }

  const pool = (request.nextUrl.searchParams.get("pool") || "").trim();
  if (!pool || !isValidSolanaPubkey(pool)) {
    return NextResponse.json(
      { error: "pool query parameter must be a valid Solana address" },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const cached = poolFullCache.get(pool);
  if (cached && cached.expiresAt > Date.now()) {
    return NextResponse.json(
      {
        poolDetail: cached.data.poolDetail,
        coinOverview: cached.data.coinOverview,
        source: cached.source,
        fetchedAt: cached.fetchedAt,
        stale: false,
      },
      { headers: { "Cache-Control": POOL_FULL_CACHE_CONTROL } }
    );
  }

  try {
    const snapshot = freshPoolSnapshot(pool);
    const poolRes = snapshot ?? await fetchJsonWithFallback(
      `/networks/solana/pools/${encodeURIComponent(
        pool
      )}?include=base_token,quote_token,dex`
    );

    const fetchedAt = "observedAt" in poolRes ? new Date(poolRes.observedAt).toISOString() : poolRes.fetchedAt;
    const raw = poolRes.json as RawPoolDetailResponse;
    const attr = raw?.data?.attributes;
    if (!attr?.address || attr.address !== pool) {
      return NextResponse.json(
        { error: "Pool not found on Solana" },
        { status: 404, headers: NO_STORE_HEADERS }
      );
    }

    const priceUsd = measurement(attr.base_token_price_usd);
    const quotePriceUsd = measurement(attr.quote_token_price_usd);
    if (priceUsd == null || priceUsd <= 0) return NextResponse.json({ error: "Missing base price" }, { status: 502, headers: NO_STORE_HEADERS });
    const includedMap = includedById(raw.included);
    const pair = raw.data && solanaPoolIdentity(raw.data, includedMap);
    if (!pair) return NextResponse.json({ error: "Pool identity conflict or missing mint" }, { status: 502, headers: NO_STORE_HEADERS });

    const baseRelId = raw.data?.relationships?.base_token?.data?.id || "";
    const quoteRelId = raw.data?.relationships?.quote_token?.data?.id || "";
    const dexId = raw.data?.relationships?.dex?.data?.id || "unknown";

    const baseInc = includedMap.get(baseRelId)?.attributes;
    const quoteInc = includedMap.get(quoteRelId)?.attributes;
    const dexInc = includedMap.get(dexId)?.attributes;

    const rawName = attr.name || attr.pool_name || "TOKEN / TOKEN";
    const cleanedPair = rawName.replace(/\s+\d+(\.\d+)?%$/, "").trim();
    const pairParts = cleanedPair.split("/").map((s) => s.trim());

    const { baseMint, quoteMint } = pair;
    const baseSymbol = baseInc?.symbol || pairParts[0] || "TOKEN";
    const quoteSymbol = quoteInc?.symbol || pairParts[1] || "TOKEN";
    const baseName = baseInc?.name || baseSymbol;
    const quoteName = quoteInc?.name || quoteSymbol;

    const initialCoinId = toNonEmptyStr(baseInc?.coingecko_coin_id);

    const conflictsWithSol = (id: string | null | undefined) =>
      baseMint !== SOL_MINT && (id === "solana" || id === "wrapped-solana");
    const conflictingId = () => NextResponse.json({ error: "Token identifier conflicts with SOL mint" }, {
      status: 502, headers: NO_STORE_HEADERS,
    });
    if (conflictsWithSol(initialCoinId)) return conflictingId();

    // Fetch token info & (if known already) CoinGecko coin overview in parallel
    const [tokenInfoSettled, earlyCoinSettled] = await Promise.allSettled([
      fetchRawTokenInfo(baseMint),
      initialCoinId
        ? fetchCoinGeckoCoinOverview(initialCoinId)
        : Promise.resolve(null),
    ]);

    const tokenInfoAttr =
      tokenInfoSettled.status === "fulfilled"
        ? (tokenInfoSettled.value.json as RawTokenInfoResponse)?.data?.attributes
        : undefined;

    if (tokenInfoAttr?.address && tokenInfoAttr.address !== baseMint) {
      return NextResponse.json({ error: "Token metadata mint mismatch" }, { status: 502, headers: NO_STORE_HEADERS });
    }
    const normalizeId = (id?: string | null) => baseMint === SOL_MINT && id === "wrapped-solana" ? "solana" : id;
    if (initialCoinId && tokenInfoAttr?.coingecko_coin_id && normalizeId(initialCoinId) !== normalizeId(tokenInfoAttr.coingecko_coin_id)) {
      return NextResponse.json({ error: "Conflicting token metadata" }, { status: 502, headers: NO_STORE_HEADERS });
    }
    const resolvedCoinId =
      initialCoinId || toNonEmptyStr(tokenInfoAttr?.coingecko_coin_id);

    if (conflictsWithSol(resolvedCoinId)) return conflictingId();
    let cgCoin: RawCoinGeckoCoin | null =
      earlyCoinSettled.status === "fulfilled" ? earlyCoinSettled.value : null;

    if (!cgCoin && resolvedCoinId && resolvedCoinId !== initialCoinId) {
      cgCoin = await fetchCoinGeckoCoinOverview(resolvedCoinId);
    }

    if (cgCoin?.id && resolvedCoinId && normalizeId(cgCoin.id) !== normalizeId(resolvedCoinId)) cgCoin = null;
    const isWrappedSol = baseMint === SOL_MINT;
    const displayCoinId = isWrappedSol ? "solana" : resolvedCoinId;

    const poolMcapUsd = measurement(attr.market_cap_usd);
    const poolFdvUsd = measurement(attr.fdv_usd);
    const cgMcapUsd = measurement(cgCoin?.market_data?.market_cap?.usd);
    const cgFdvUsd = measurement(
      cgCoin?.market_data?.fully_diluted_valuation?.usd
    );

    const effectiveMarketCapUsd = isWrappedSol
      ? cgMcapUsd ?? poolMcapUsd
      : poolMcapUsd ?? cgMcapUsd;
    const effectiveFdvUsd = isWrappedSol
      ? cgFdvUsd ?? poolFdvUsd
      : poolFdvUsd ?? cgFdvUsd;

    const identity = { address: attr.address, baseMint, quoteMint, dexId };
    const poolAccount = clmmVenue(dexId) ?
      (await (await import("@/lib/market-risk/orca-fees")).clmmAccounts([identity]))(identity) : null;
    const fee = poolAccount?.fee ?? marketFee(rawName, attr.pool_fee_percentage, Date.parse(fetchedAt));
    const baseImageUrl =
      toNonEmptyStr(baseInc?.image_url) ||
      toNonEmptyStr(tokenInfoAttr?.image_url) ||
      toNonEmptyStr(cgCoin?.image?.large) ||
      toNonEmptyStr(cgCoin?.image?.small);

    const poolDetail: TerminalPoolDetail = {
      address: attr.address,
      name: `${baseSymbol} / ${quoteSymbol}`,
      dexId,
      dexName: cleanDexName(dexId, dexInc?.name),
      ...fee,
      ...(poolAccount ? { clmmObservation: poolAccount.clmmObservation } : {}),
      ...(poolRes.source !== "fallback" ? { observation: { source: poolRes.source, observedAt: Date.parse(fetchedAt) } } : {}),
      poolCreatedAt: toNonEmptyStr(attr.pool_created_at),
      baseToken: {
        address: baseMint,
        symbol: baseSymbol,
        name: baseName,
        decimals: mintDecimals(baseInc?.decimals ?? tokenInfoAttr?.decimals),
        imageUrl: baseImageUrl,
        coingeckoCoinId: displayCoinId,
      },
      quoteToken: {
        address: quoteMint,
        symbol: quoteSymbol,
        name: quoteName,
        decimals: mintDecimals(quoteInc?.decimals),
        imageUrl: toNonEmptyStr(quoteInc?.image_url),
      },
      priceUsd,
      ...(quotePriceUsd && quotePriceUsd > 0 ? { quotePriceUsd } : {}),
      priceNative: measurement(attr.base_token_price_native_currency),
      marketCapUsd: effectiveMarketCapUsd,
      fdvUsd: effectiveFdvUsd,
      reserveUsd: measurement(attr.reserve_in_usd),
      priceChangePct: parseMultiWindow(attr.price_change_percentage, true),
      volumeUsd: parseMultiWindow(attr.volume_usd),
      transactions: {
        m5: parseTxBucket(attr.transactions?.m5),
        h1: parseTxBucket(attr.transactions?.h1),
        h6: parseTxBucket(attr.transactions?.h6),
        h24: parseTxBucket(attr.transactions?.h24),
      },
      geckoTerminalUrl: `https://www.geckoterminal.com/solana/pools/${encodeURIComponent(attr.address)}`,
      jupiterSwapUrl: `https://jup.ag/swap/USDC-${encodeURIComponent(baseMint)}`,
      solscanTokenUrl: `https://solscan.io/token/${encodeURIComponent(baseMint)}`,
    };

    const tokenCategories = Array.isArray(tokenInfoAttr?.categories)
      ? tokenInfoAttr.categories.filter(Boolean)
      : [];
    const cgCategories = Array.isArray(cgCoin?.categories)
      ? cgCoin.categories.filter(Boolean)
      : [];
    const categories = Array.from(
      new Set([...tokenCategories, ...cgCategories])
    ).slice(0, 8);

    const homepageFromToken = Array.isArray(tokenInfoAttr?.websites)
      ? tokenInfoAttr.websites.map((u) => safeHttpUrl(u)).find((u) => u !== null) ?? null
      : null;
    const homepageFromCg = Array.isArray(cgCoin?.links?.homepage)
      ? cgCoin.links.homepage.map((u) => safeHttpUrl(u)).find((u) => u !== null) ?? null
      : null;
    const discordFromCg = Array.isArray(cgCoin?.links?.chat_url)
      ? cgCoin.links.chat_url
          .map((u) => safeHttpUrl(u))
          .find((u) => u !== null && /discord/i.test(u)) ?? null
      : null;

    const gtScoreRaw = toNullableNum(tokenInfoAttr?.gt_score);

    const coinOverview: TerminalCoinOverview = {
      coingeckoCoinId: displayCoinId,
      name:
        (isWrappedSol ? toNonEmptyStr(cgCoin?.name) : null) ||
        toNonEmptyStr(tokenInfoAttr?.name) ||
        toNonEmptyStr(cgCoin?.name) ||
        baseName,
      symbol: (
        toNonEmptyStr(tokenInfoAttr?.symbol) ||
        baseSymbol
      ).toUpperCase(),
      imageUrl: baseImageUrl,
      description:
        cleanDescription(tokenInfoAttr?.description) ||
        cleanDescription(cgCoin?.description?.en),
      categories,
      marketCapRank: toNullableNum(cgCoin?.market_cap_rank),
      marketCapUsd: effectiveMarketCapUsd,
      fdvUsd: effectiveFdvUsd,
      high24hUsd: toNullableNum(cgCoin?.market_data?.high_24h?.usd),
      low24hUsd: toNullableNum(cgCoin?.market_data?.low_24h?.usd),
      athUsd: toNullableNum(cgCoin?.market_data?.ath?.usd),
      athChangePct: toNullableNum(
        cgCoin?.market_data?.ath_change_percentage?.usd
      ),
      athDate: toNonEmptyStr(cgCoin?.market_data?.ath_date?.usd),
      atlUsd: toNullableNum(cgCoin?.market_data?.atl?.usd),
      atlChangePct: toNullableNum(
        cgCoin?.market_data?.atl_change_percentage?.usd
      ),
      atlDate: toNonEmptyStr(cgCoin?.market_data?.atl_date?.usd),
      circulatingSupply: toNullableNum(cgCoin?.market_data?.circulating_supply),
      totalSupply: toNullableNum(cgCoin?.market_data?.total_supply),
      maxSupply: toNullableNum(cgCoin?.market_data?.max_supply),
      priceChange7dPct: toNullableNum(
        cgCoin?.market_data?.price_change_percentage_7d
      ),
      priceChange30dPct: toNullableNum(
        cgCoin?.market_data?.price_change_percentage_30d
      ),
      gtScore: gtScoreRaw !== null ? Number(gtScoreRaw.toFixed(1)) : null,
      gtVerified: Boolean(tokenInfoAttr?.gt_verified),
      isHoneypot: parseHoneypot(tokenInfoAttr?.is_honeypot),
      mintAuthority: toNonEmptyStr(tokenInfoAttr?.mint_authority),
      freezeAuthority: toNonEmptyStr(tokenInfoAttr?.freeze_authority),
      links: {
        homepage: homepageFromToken || homepageFromCg,
        twitter:
          normalizeSocialUrl(tokenInfoAttr?.twitter_handle, "https://x.com/") ||
          normalizeSocialUrl(
            cgCoin?.links?.twitter_screen_name,
            "https://x.com/"
          ),
        telegram:
          normalizeSocialUrl(
            tokenInfoAttr?.telegram_handle,
            "https://t.me/"
          ) ||
          normalizeSocialUrl(
            cgCoin?.links?.telegram_channel_identifier,
            "https://t.me/"
          ),
        discord:
          safeHttpUrl(tokenInfoAttr?.discord_url) ||
          discordFromCg,
      },
    };

    setBoundedMap(poolFullCache, pool, {
      data: { poolDetail, coinOverview },
      source: poolRes.source,
      fetchedAt,
      expiresAt: Date.now() + POOL_FULL_TTL_MS,
    });

    return NextResponse.json(
      {
        poolDetail,
        coinOverview,
        source: poolRes.source,
        fetchedAt,
        stale: false,
      },
      { headers: { "Cache-Control": POOL_FULL_CACHE_CONTROL } }
    );
  } catch (err) {
    if (cached && Date.now() - Date.parse(cached.fetchedAt) < MAX_STALE_MS) {
      return NextResponse.json(
        {
          poolDetail: cached.data.poolDetail,
          coinOverview: cached.data.coinOverview,
          source: cached.source,
          fetchedAt: cached.fetchedAt,
          stale: true,
        },
        { headers: NO_STORE_HEADERS }
      );
    }
    return NextResponse.json(
      {
        error: sanitizeUpstreamError(err, "Failed to fetch pool details"),
      },
      { status: 502, headers: NO_STORE_HEADERS }
    );
  }
}
