import { NextRequest, NextResponse } from "next/server";
import { classifyPoolHygiene, getCoinGeckoApiConfig } from "@/lib/coingecko";
import { checkRateLimit, getClientIp, setBoundedMap } from "@/lib/rate-limit";
import { fetchSolanaMintOnChainIntel } from "@/lib/solana-onchain";
import { isValidSolanaPubkey } from "@/lib/solana-wallet-client";
import type {
  TerminalRelatedPool,
  TerminalTopHolder,
  TerminalTradeItem,
} from "@/terminal/types";

type UpstreamSource =
  | "coingecko-pro"
  | "geckoterminal-public"
  | "solana-rpc"
  | "fallback";

interface CacheEntry<T> {
  data: T;
  source: UpstreamSource;
  expiresAt: number;
}

const TRADES_TTL_MS = 30_000; // 30s TTL cache for live trades tape
const HOLDERS_TTL_MS = 90_000; // 90s TTL cache for top holders
const RELATED_POOLS_TTL_MS = 90_000; // 90s TTL cache for related pools
const FETCH_TIMEOUT_MS = 8_500;

const tradesCache = new Map<string, CacheEntry<TerminalTradeItem[]>>();
const holdersCache = new Map<string, CacheEntry<TerminalTopHolder[]>>();
const relatedPoolsCache = new Map<string, CacheEntry<TerminalRelatedPool[]>>();

function getOnchainApiConfig() {
  const cfg = getCoinGeckoApiConfig();
  return {
    isPro: cfg.tierMode === "pro",
    baseUrl: cfg.onchainBaseUrl,
    headers: cfg.onchainHeaders,
  };
}

async function fetchJson(
  url: string,
  headers: Record<string, string>
): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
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

async function fetchOnchainWithFallback(path: string): Promise<{
  json: unknown;
  source: "coingecko-pro" | "geckoterminal-public";
}> {
  const cfg = getOnchainApiConfig();
  if (cfg.isPro) {
    try {
      const json = await fetchJson(`${cfg.baseUrl}${path}`, cfg.headers);
      return { json, source: "coingecko-pro" };
    } catch {
      const json = await fetchJson(
        `https://api.geckoterminal.com/api/v2${path}`,
        { Accept: "application/json;version=20230302" }
      );
      return { json, source: "geckoterminal-public" };
    }
  }

  const json = await fetchJson(`${cfg.baseUrl}${path}`, cfg.headers);
  return { json, source: "geckoterminal-public" };
}

function toFinite(val: unknown): number | null {
  if (val === null || val === undefined || val === "") return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function toNum(val: unknown, fallback = 0): number {
  const parsed = toFinite(val);
  return parsed !== null ? parsed : fallback;
}

function toPositive(val: unknown): number | null {
  const parsed = toFinite(val);
  return parsed !== null && parsed > 0 ? parsed : null;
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
  if (includedDexName && includedDexName.trim().length > 0) {
    return includedDexName.trim();
  }
  const d = dexId.toLowerCase();
  if (d.includes("raydium-clmm")) return "Raydium CLMM";
  if (d.includes("raydium")) return "Raydium";
  if (d.includes("meteora")) return "Meteora";
  if (d.includes("orca")) return "Orca";
  if (d.includes("pumpswap") || d.includes("pump")) return "PumpSwap";
  if (d.includes("whirlpool")) return "Orca";
  return dexId || "Solana DEX";
}

interface RawTradeRecord {
  attributes?: {
    tx_hash?: string;
    block_timestamp?: string;
    kind?: string;
    from_token_amount?: string | number | null;
    to_token_amount?: string | number | null;
    price_from_in_usd?: string | number | null;
    price_to_in_usd?: string | number | null;
    volume_in_usd?: string | number | null;
    tx_from_address?: string;
    is_anomalous?: boolean;
  };
}

function normalizeTrades(payload: unknown): TerminalTradeItem[] {
  const rawList = (payload as { data?: RawTradeRecord[] })?.data || [];
  const results: TerminalTradeItem[] = [];

  for (const item of rawList) {
    const a = item?.attributes;
    if (!a?.tx_hash) continue;

    const kind: "buy" | "sell" =
      a.kind?.toLowerCase() === "sell" ? "sell" : "buy";

    // In GeckoTerminal /trades:
    // - kind === "buy": user buys base token -> base token USD price is price_to_in_usd
    // - kind === "sell": user sells base token -> base token USD price is price_from_in_usd
    const priceUsd =
      kind === "buy"
        ? (toPositive(a.price_to_in_usd) ?? toPositive(a.price_from_in_usd) ?? 0)
        : (toPositive(a.price_from_in_usd) ?? toPositive(a.price_to_in_usd) ?? 0);

    const fromTokenAmount = Math.max(0, toNum(a.from_token_amount));
    const toTokenAmount = Math.max(0, toNum(a.to_token_amount));
    const volumeUsd = Math.max(0, toNum(a.volume_in_usd));

    results.push({
      txHash: a.tx_hash,
      timestamp: a.block_timestamp || new Date().toISOString(),
      kind,
      priceUsd,
      fromTokenAmount,
      toTokenAmount,
      volumeUsd,
      makerAddress: a.tx_from_address || "",
      isWhale: volumeUsd >= 10_000,
      isAnomalous: Boolean(a.is_anomalous),
    });

    if (results.length >= 60) break;
  }

  return results;
}

interface RawHolderEntry {
  rank?: number | string | null;
  address?: string | null;
  label?: string | null;
  amount?: number | string | null;
  percentage?: number | string | null;
  value?: number | string | null;
  value_usd?: number | string | null;
  attributes?: {
    rank?: number | string | null;
    address?: string | null;
    label?: string | null;
    amount?: number | string | null;
    percentage?: number | string | null;
    value?: number | string | null;
    value_usd?: number | string | null;
  };
}

function normalizeProHolders(payload: unknown): TerminalTopHolder[] {
  const root = payload as {
    data?:
      | RawHolderEntry[]
      | {
          attributes?: {
            holders?: RawHolderEntry[];
            top_holders?: RawHolderEntry[];
          };
        };
  };

  let rawHolders: RawHolderEntry[] = [];
  if (Array.isArray(root?.data)) {
    rawHolders = root.data;
  } else if (Array.isArray(root?.data?.attributes?.holders)) {
    rawHolders = root.data.attributes.holders;
  } else if (Array.isArray(root?.data?.attributes?.top_holders)) {
    rawHolders = root.data.attributes.top_holders;
  }

  const results: TerminalTopHolder[] = [];
  for (let i = 0; i < rawHolders.length; i++) {
    const entry = rawHolders[i]?.attributes ?? rawHolders[i];
    const address = typeof entry?.address === "string" ? entry.address.trim() : "";
    if (!address) continue;

    const rankVal = toFinite(entry.rank);
    const labelStr =
      typeof entry.label === "string" && entry.label.trim().length > 0
        ? entry.label.trim()
        : null;
    const rawValue = entry.value ?? entry.value_usd;
    const parsedValue = toFinite(rawValue);

    results.push({
      rank: rankVal !== null && rankVal > 0 ? Math.round(rankVal) : results.length + 1,
      address,
      label: labelStr,
      amount: Math.max(0, toNum(entry.amount)),
      percentage: Math.max(0, toNum(entry.percentage)),
      valueUsd: parsedValue !== null ? Number(parsedValue.toFixed(2)) : null,
    });

    if (results.length >= 40) break;
  }

  return results;
}

interface RawRelatedPoolItem {
  id?: string;
  attributes?: {
    address?: string;
    name?: string;
    base_token_price_usd?: string | number | null;
    quote_token_price_usd?: string | number | null;
    price_change_percentage?: { h24?: string | number | null };
    volume_usd?: { h24?: string | number | null };
    reserve_in_usd?: string | number | null;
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
  };
}

function normalizeRelatedPools(
  payload: unknown,
  _targetMint: string
): TerminalRelatedPool[] {
  void _targetMint;
  const root = payload as {
    data?: RawRelatedPoolItem[];
    included?: RawIncludedItem[];
  };

  const includedMap = new Map<string, RawIncludedItem>();
  for (const inc of root?.included || []) {
    if (inc?.id) includedMap.set(inc.id, inc);
  }

  const seen = new Set<string>();
  const pools: TerminalRelatedPool[] = [];

  for (const item of root?.data || []) {
    const attr = item?.attributes;
    const address = attr?.address?.trim();
    if (!address || seen.has(address)) continue;
    seen.add(address);

    const baseId = item.relationships?.base_token?.data?.id || "";
    const quoteId = item.relationships?.quote_token?.data?.id || "";
    const dexId = item.relationships?.dex?.data?.id || "raydium";

    const baseMeta = includedMap.get(baseId);
    const quoteMeta = includedMap.get(quoteId);
    const dexMeta = includedMap.get(dexId);

    const rawName = attr?.name || "TOKEN / SOL";
    const cleanedPair = rawName.replace(/\s+\d+(\.\d+)?%$/, "").trim();
    const pairParts = cleanedPair.split("/").map((s) => s.trim());

    const baseSymbol = baseMeta?.attributes?.symbol || pairParts[0] || "TOKEN";
    const quoteSymbol = quoteMeta?.attributes?.symbol || pairParts[1] || "SOL";
    const baseAddress =
      baseMeta?.attributes?.address || baseId.replace(/^solana_/, "");
    const quoteAddress =
      quoteMeta?.attributes?.address || quoteId.replace(/^solana_/, "");

    const basePrice = toPositive(attr?.base_token_price_usd) ?? 0;
    const quotePrice = toPositive(attr?.quote_token_price_usd) ?? 0;
    // Always display the pool's own base token USD price (e.g. WETH/SOL shows WETH's USD price, not SOL's!)
    const priceUsd = basePrice > 0 ? basePrice : quotePrice;

    const buys24h = toNum(attr?.transactions?.h24?.buys);
    const sells24h = toNum(attr?.transactions?.h24?.sells);
    const volume24hUsd = Math.max(0, toNum(attr?.volume_usd?.h24));
    const reserveUsd = Math.max(0, toNum(attr?.reserve_in_usd));
    const priceChange24h = Number(
      toNum(attr?.price_change_percentage?.h24).toFixed(2)
    );
    const dexName = cleanDexName(dexId, dexMeta?.attributes?.name);

    const hygiene = classifyPoolHygiene({
      address,
      name: `${baseSymbol} / ${quoteSymbol}`,
      baseSymbol,
      quoteSymbol,
      baseMint: baseAddress,
      quoteMint: quoteAddress,
      dexId,
      dexName,
      feeTierBps: inferFeeBps(rawName, dexId),
      priceUsd,
      priceChange24h,
      volume24hUsd,
      reserveUsd,
      fdvUsd: 0,
      buys24h: Math.max(0, Math.round(buys24h)),
      sells24h: Math.max(0, Math.round(sells24h)),
      poolCreatedAt: null,
      estimatedBaseApr: 0,
      healthScore: 75,
      healthLabel: "Moderate",
      isSolPaired: quoteSymbol.toUpperCase() === "SOL",
      geckoTerminalUrl: "",
      jupiterSwapUrl: "",
    });
    if (hygiene.suspicious) continue;

    pools.push({
      address,
      name: `${baseSymbol} / ${quoteSymbol}`,
      dexName,
      priceUsd,
      priceChange24hPct: priceChange24h,
      volume24hUsd,
      reserveUsd,
      txns24h: Math.max(0, Math.round(buys24h + sells24h)),
      feeTierBps: inferFeeBps(rawName, dexId),
    });
  }

  // Prefer deeper legitimate pools first and deduplicate excessive spam duplicates per pair/DEX
  return pools
    .filter((p) => p.reserveUsd >= 10_000 && p.volume24hUsd >= 5_000)
    .sort((a, b) => b.volume24hUsd - a.volume24hUsd)
    .slice(0, 15);
}

async function getPoolTrades(pool: string): Promise<{
  trades: TerminalTradeItem[];
  source: UpstreamSource;
}> {
  const cached = tradesCache.get(pool);
  if (cached && cached.expiresAt > Date.now()) {
    return { trades: cached.data, source: cached.source };
  }

  const { json, source } = await fetchOnchainWithFallback(
    `/networks/solana/pools/${encodeURIComponent(pool)}/trades`
  );
  const trades = normalizeTrades(json);
  if (trades.length > 0) {
    setBoundedMap(tradesCache, pool, {
      data: trades,
      source,
      expiresAt: Date.now() + TRADES_TTL_MS,
    });
  }
  return { trades, source };
}

async function getTokenTopHolders(mint: string): Promise<{
  holders: TerminalTopHolder[];
  source: UpstreamSource;
}> {
  const cached = holdersCache.get(mint);
  if (cached && cached.expiresAt > Date.now()) {
    return { holders: cached.data, source: cached.source };
  }

  const cfg = getOnchainApiConfig();
  if (cfg.isPro) {
    try {
      const json = await fetchJson(
        `${cfg.baseUrl}/networks/solana/tokens/${encodeURIComponent(mint)}/top_holders?holders=40`,
        cfg.headers
      );
      const proHolders = normalizeProHolders(json);
      if (proHolders.length > 0) {
        setBoundedMap(holdersCache, mint, {
          data: proHolders,
          source: "coingecko-pro",
          expiresAt: Date.now() + HOLDERS_TTL_MS,
        });
        return { holders: proHolders, source: "coingecko-pro" };
      }
    } catch {
      // Fall through cleanly to Solana Mainnet RPC getTokenLargestAccounts
    }
  }

  // Graceful fallback to live Solana Mainnet RPC largest accounts
  const onChain = await fetchSolanaMintOnChainIntel(mint);
  const rpcHolders: TerminalTopHolder[] = onChain.largestAccounts.map((acc, idx) => ({
    rank: idx + 1,
    address: acc.address,
    label: null,
    amount: acc.uiAmount,
    percentage: acc.sharePct,
    valueUsd: null,
  }));

  if (rpcHolders.length > 0) {
    setBoundedMap(holdersCache, mint, {
      data: rpcHolders,
      source: "solana-rpc",
      expiresAt: Date.now() + HOLDERS_TTL_MS,
    });
    return { holders: rpcHolders, source: "solana-rpc" };
  }

  return { holders: [], source: "fallback" };
}

async function getTokenRelatedPools(mint: string): Promise<{
  relatedPools: TerminalRelatedPool[];
  source: UpstreamSource;
}> {
  const cached = relatedPoolsCache.get(mint);
  if (cached && cached.expiresAt > Date.now()) {
    return { relatedPools: cached.data, source: cached.source };
  }

  const { json, source } = await fetchOnchainWithFallback(
    `/networks/solana/tokens/${encodeURIComponent(mint)}/pools?include=base_token,quote_token,dex&page=1`
  );
  const relatedPools = normalizeRelatedPools(json, mint);
  if (relatedPools.length > 0) {
    setBoundedMap(relatedPoolsCache, mint, {
      data: relatedPools,
      source,
      expiresAt: Date.now() + RELATED_POOLS_TTL_MS,
    });
  }
  return { relatedPools, source };
}

export async function GET(request: NextRequest) {
  const clientIp = getClientIp(request);
  const rl = checkRateLimit(`terminal-trades-holders:${clientIp}`, {
    limit: 120,
    windowMs: 60_000,
  });
  if (!rl.ok) {
    return NextResponse.json(
      { error: "Too many trades/holders requests. Please wait a moment." },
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

  const pool = request.nextUrl.searchParams.get("pool")?.trim() || "";
  const mint = request.nextUrl.searchParams.get("mint")?.trim() || "";

  if (!pool && !mint) {
    return NextResponse.json(
      { error: "Missing required query parameter: pool or mint" },
      { status: 400 }
    );
  }
  if (pool && !isValidSolanaPubkey(pool)) {
    return NextResponse.json(
      { error: "pool query parameter must be a valid Solana address" },
      { status: 400 }
    );
  }
  if (mint && !isValidSolanaPubkey(mint)) {
    return NextResponse.json(
      { error: "mint query parameter must be a valid Solana address" },
      { status: 400 }
    );
  }

  const [tradesRes, holdersRes, poolsRes] = await Promise.allSettled([
    pool
      ? getPoolTrades(pool)
      : Promise.resolve({ trades: [] as TerminalTradeItem[], source: "fallback" as UpstreamSource }),
    mint
      ? getTokenTopHolders(mint)
      : Promise.resolve({ holders: [] as TerminalTopHolder[], source: "fallback" as UpstreamSource }),
    mint
      ? getTokenRelatedPools(mint)
      : Promise.resolve({ relatedPools: [] as TerminalRelatedPool[], source: "fallback" as UpstreamSource }),
  ]);

  const trades =
    tradesRes.status === "fulfilled" ? tradesRes.value.trades : [];
  let holders =
    holdersRes.status === "fulfilled" ? holdersRes.value.holders : [];
  const relatedPools =
    poolsRes.status === "fulfilled" ? poolsRes.value.relatedPools : [];

  // Enrich missing holder USD valuations (e.g. from RPC fallback) using live pool/trade price
  const referencePriceUsd =
    relatedPools.find((p) => p.address === pool && p.priceUsd > 0)?.priceUsd ??
    relatedPools.find((p) => p.priceUsd > 0)?.priceUsd ??
    trades.find((t) => t.priceUsd > 0)?.priceUsd ??
    0;

  if (referencePriceUsd > 0 && holders.some((h) => h.valueUsd === null && h.amount > 0)) {
    holders = holders.map((h) =>
      h.valueUsd === null && h.amount > 0
        ? { ...h, valueUsd: Number((h.amount * referencePriceUsd).toFixed(2)) }
        : h
    );
  }

  const sources: UpstreamSource[] = [
    tradesRes.status === "fulfilled" ? tradesRes.value.source : "fallback",
    holdersRes.status === "fulfilled" ? holdersRes.value.source : "fallback",
    poolsRes.status === "fulfilled" ? poolsRes.value.source : "fallback",
  ];

  const source: UpstreamSource = sources.includes("coingecko-pro")
    ? "coingecko-pro"
    : sources.includes("geckoterminal-public")
      ? "geckoterminal-public"
      : sources.includes("solana-rpc")
        ? "solana-rpc"
        : "fallback";

  return NextResponse.json(
    {
      trades,
      holders,
      relatedPools,
      source,
      fetchedAt: new Date().toISOString(),
    },
    { headers: { "Cache-Control": "public, s-maxage=10, stale-while-revalidate=20" } }
  );
}
