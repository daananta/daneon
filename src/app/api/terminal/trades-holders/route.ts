import { includedById, solanaPoolIdentity } from "@/lib/market-risk/pool-identity";
import { measurement } from "@/lib/market-risk/pool-metrics";
import { fetchWithCoinGeckoBudget } from "@/lib/coingecko-budget";
import { NextRequest, NextResponse } from "next/server";
import { amount, fresh, MARKET, time } from "@/lib/market-risk/policy";
import { observedFeeBps } from "@/lib/market-risk/pool-fees";
import { classifyPoolHygiene, fetchRawPoolTrades, getCoinGeckoApiConfig } from "@/lib/coingecko";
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

const MAX_TAPE_AGE_MS = 2 * 60_000;
const tradesCache = new Map<string, CacheEntry<TerminalTradeItem[]> & { observedAt: number }>();
type HolderRows = {
  holders: TerminalTopHolder[];
  source: "coingecko-pro" | "solana-rpc" | "fallback";
  updatedAt: number | null;
  slot: number | null;
};
const holdersCache = new Map<string, HolderRows & { expiresAt: number }>();
const MAX_INFLIGHT = 64;
const pendingHolders = new Map<string, Promise<HolderRows>>();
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
    if (!a?.tx_hash || !a.block_timestamp || !["buy", "sell"].includes(a.kind?.toLowerCase() ?? "")) continue;

    const kind: "buy" | "sell" =
      a.kind?.toLowerCase() === "sell" ? "sell" : "buy";

    // In GeckoTerminal /trades:
    // - kind === "buy": user buys base token -> base token USD price is price_to_in_usd
    // - kind === "sell": user sells base token -> base token USD price is price_from_in_usd
    const priceUsd = toPositive(kind === "buy" ? a.price_to_in_usd : a.price_from_in_usd);
    if (priceUsd === null) continue;

    const fromTokenAmount = Math.max(0, toNum(a.from_token_amount));
    const toTokenAmount = Math.max(0, toNum(a.to_token_amount));
    const volumeUsd = Math.max(0, toNum(a.volume_in_usd));

    results.push({
      txHash: a.tx_hash,
      timestamp: a.block_timestamp,
      kind,
      priceUsd,
      fromTokenAmount,
      toTokenAmount,
      volumeUsd,
      makerAddress: a.tx_from_address || "",
      isWhale: volumeUsd >= 10_000,
      isAnomalous: a.is_anomalous === true,
    });

    if (results.length >= 60) break;
  }

  return results;
}

interface RawHolderEntry {
  id?: string;
  type?: string;
  last_updated_at?: unknown;
  rank?: number | string | null;
  address?: string | null;
  label?: string | null;
  amount?: number | string | null;
  percentage?: number | string | null;
  value?: number | string | null;
  value_usd?: number | string | null;
  attributes?: {
    last_updated_at?: unknown;
    holders?: RawHolderEntry[];
    top_holders?: RawHolderEntry[];
    rank?: number | string | null;
    address?: string | null;
    label?: string | null;
    amount?: number | string | null;
    percentage?: number | string | null;
    value?: number | string | null;
    value_usd?: number | string | null;
  };
}

function normalizeProHolders(payload: unknown, mint: string) {
  const data = (payload as { data?: RawHolderEntry | RawHolderEntry[] })?.data;
  const rawHolders: RawHolderEntry[] = [];
  let updatedAt: number | null = null;
  let fullyDated = true;
  for (const item of Array.isArray(data) ? data : [data]) {
    if (!item || typeof item !== "object") continue;
    const stamp = item.attributes?.last_updated_at ?? item.last_updated_at;
    const at = time(stamp);
    const matches = item.id === "solana_" + mint && item.type === "top_holder";
    if ((item.id != null && !matches) || (stamp != null && !fresh(at, Date.now(), MARKET.holderAgeMs))) {
      throw new Error("Stale or mismatched holder list");
    }
    if (matches && Number.isFinite(at)) updatedAt = Math.min(updatedAt ?? at, at);
    else fullyDated = false;
    const nested = item.attributes?.holders ?? item.attributes?.top_holders;
    if (Array.isArray(nested)) rawHolders.push(...nested);
    else rawHolders.push(item);
  }

  const results: TerminalTopHolder[] = [];
  for (const item of rawHolders) {
    if (!item || typeof item !== "object") continue;
    const entry = item.attributes ?? item;
    const address = typeof entry?.address === "string" ? entry.address.trim() : "";
    const percentage = amount(entry.percentage);
    const quantity = amount(entry.amount);
    const rankVal = amount(entry.rank) ?? NaN;
    if (!address || quantity === null) continue;
    const labelStr =
      typeof entry.label === "string" && entry.label.trim().length > 0
        ? entry.label.trim()
        : null;
    const rawValue = entry.value ?? entry.value_usd;
    const parsedValue = amount(rawValue);

    results.push({
      rank: Number.isSafeInteger(rankVal) && rankVal > 0 ? rankVal : null,
      address,
      label: labelStr,
      amount: quantity,
      percentage: percentage !== null && percentage <= 100 ? percentage : null,
      valueUsd: parsedValue !== null ? Number(parsedValue.toFixed(2)) : null,
    });

    if (results.length >= 40) break;
  }

  return { holders: results, updatedAt: fullyDated ? updatedAt : null };
}

interface RawRelatedPoolItem {
  id?: string;
  attributes?: {
    address?: string;
    name?: string;
    pool_fee_percentage?: string | number | null;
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
  targetMint: string
): TerminalRelatedPool[] {
  const root = payload as {
    data?: RawRelatedPoolItem[];
    included?: RawIncludedItem[];
  };

  if (!Array.isArray(root?.data)) throw new Error("Missing related pools");
  const includedMap = includedById(Array.isArray(root.included) ? root.included : []);
  const seen = new Set<string>();
  const pools: TerminalRelatedPool[] = [];

  for (const item of root.data) {
    if (!item || typeof item !== "object") continue;
    const identity = solanaPoolIdentity(item, includedMap);
    if (!identity || identity.baseMint !== targetMint || seen.has(identity.address)) continue;
    const { address, baseMint: baseAddress, quoteMint: quoteAddress } = identity;
    const attr = item.attributes;
    seen.add(address);

    const baseId = item.relationships?.base_token?.data?.id || "";
    const quoteId = item.relationships?.quote_token?.data?.id || "";
    const dexId = item.relationships?.dex?.data?.id || "unknown";

    const baseMeta = includedMap.get(baseId);
    const quoteMeta = includedMap.get(quoteId);
    const dexMeta = includedMap.get(dexId);

    const rawName = attr?.name || "TOKEN / TOKEN";
    const cleanedPair = rawName.replace(/\s+\d+(\.\d+)?%$/, "").trim();
    const pairParts = cleanedPair.split("/").map((s) => s.trim());

    const baseSymbol = baseMeta?.attributes?.symbol || pairParts[0] || "TOKEN";
    const quoteSymbol = quoteMeta?.attributes?.symbol || pairParts[1] || "TOKEN";
    const priceUsd = measurement(attr?.base_token_price_usd);
    if (!priceUsd) continue;

    const buys24h = measurement(attr?.transactions?.h24?.buys, "count");
    const sells24h = measurement(attr?.transactions?.h24?.sells, "count");
    const volume24hUsd = measurement(attr?.volume_usd?.h24);
    const reserveUsd = measurement(attr?.reserve_in_usd);
    if (volume24hUsd == null || reserveUsd == null) continue;
    const priceChange24h = measurement(attr?.price_change_percentage?.h24, "signed");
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
      feeTierBps: observedFeeBps(rawName, attr?.pool_fee_percentage),
      priceUsd,
      priceChange24h,
      volume24hUsd,
      reserveUsd,
      fdvUsd: null,
      buys24h,
      sells24h,
      poolCreatedAt: null,
      estimatedBaseApr: null,
      healthScore: null,
      healthLabel: null,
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
      txns24h: buys24h == null || sells24h == null ? null : buys24h + sells24h,
      feeTierBps: observedFeeBps(rawName, attr?.pool_fee_percentage),
    });
  }

  // Prefer deeper legitimate pools first and deduplicate excessive spam duplicates per pair/DEX
  return pools
    .filter((p) => p.reserveUsd >= 10_000 && p.volume24hUsd >= 5_000)
    .sort((a, b) => b.volume24hUsd - a.volume24hUsd)
    .slice(0, 15);
}

async function getPoolTrades(pool: string) {
  const cached = tradesCache.get(pool);
  const tape = (entry: NonNullable<typeof cached>, stale: boolean) => ({
    trades: entry.data, source: entry.source, stale, fetchedAt: new Date(entry.observedAt).toISOString(),
  });
  if (cached && cached.expiresAt > Date.now()) return tape(cached, false);

  try {
    const { json, source, observedAt } = await fetchRawPoolTrades(pool);
    if (!Array.isArray((json as { data?: unknown })?.data)) throw new Error("Missing trade tape");
    const entry = { data: normalizeTrades(json), source, observedAt, expiresAt: observedAt + TRADES_TTL_MS };
    // A real empty tape invalidates the prior trades. Never mix a previous pool into this one.
    setBoundedMap(tradesCache, pool, entry);
    return tape(entry, false);
  } catch (error) {
    if (cached?.data.length && Date.now() - cached.observedAt < MAX_TAPE_AGE_MS) return tape(cached, true);
    throw error;
  }
}

function getTokenTopHolders(mint: string) {
  const cached = holdersCache.get(mint);
  if (cached && cached.expiresAt > Date.now()) return Promise.resolve<HolderRows>(cached);
  const pending = pendingHolders.get(mint);
  if (pending) return pending;
  const request = loadHolders(mint).then(rows => {
    if (rows.holders.length) {
      const expiresAt = Math.min(Date.now() + HOLDERS_TTL_MS, (rows.updatedAt ?? Infinity) + MARKET.holderAgeMs);
      setBoundedMap(holdersCache, mint, { ...rows, expiresAt });
    }
    return rows;
  }).finally(() => {
    if (pendingHolders.get(mint) === request) pendingHolders.delete(mint);
  });
  pendingHolders.set(mint, request);
  return request;
}

async function loadHolders(mint: string): Promise<HolderRows> {
  const cfg = getOnchainApiConfig();
  if (cfg.isPro) {
    try {
      const json = await fetchJson(
        `${cfg.baseUrl}/networks/solana/tokens/${encodeURIComponent(mint)}/top_holders?holders=40`,
        cfg.headers
      );
      const { holders, updatedAt } = normalizeProHolders(json, mint);
      if (holders.length) return { holders, source: "coingecko-pro", slot: null, updatedAt };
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
    return { holders: rpcHolders, source: "solana-rpc", slot: onChain.largestAccountsSlot ?? null,
      updatedAt: Date.parse(onChain.fetchedAt) };
  }

  return { holders: [], source: "fallback", slot: null, updatedAt: null };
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

  if (mint && pendingHolders.size >= MAX_INFLIGHT && !pendingHolders.has(mint) &&
      (holdersCache.get(mint)?.expiresAt ?? 0) <= Date.now()) {
    return NextResponse.json({ error: "Holder requests at capacity" }, {
      status: 503, headers: { "Cache-Control": "no-store", "Retry-After": "3" },
    });
  }

  const [tradesRes, holdersRes, poolsRes] = await Promise.allSettled([
    pool
      ? getPoolTrades(pool)
      : Promise.resolve({ trades: [] as TerminalTradeItem[], source: "fallback" as UpstreamSource, stale: false, fetchedAt: null }),
    mint
      ? getTokenTopHolders(mint)
      : Promise.resolve<HolderRows>({ holders: [], source: "fallback", slot: null, updatedAt: null }),
    mint
      ? getTokenRelatedPools(mint)
      : Promise.resolve({ relatedPools: [] as TerminalRelatedPool[], source: "fallback" as UpstreamSource }),
  ]);

  const tape = tradesRes.status === "fulfilled" ? tradesRes.value : null;
  const trades = tape?.trades ?? [];
  let holders =
    holdersRes.status === "fulfilled" ? holdersRes.value.holders : [];
  const relatedPools =
    poolsRes.status === "fulfilled" ? poolsRes.value.relatedPools : [];

  const unavailable = [];
  if (pool && tradesRes.status === "rejected") unavailable.push("transactions");
  if (mint && (holdersRes.status === "rejected" || holdersRes.value.source === "fallback")) {
    unavailable.push("holders");
  }
  if (mint && poolsRes.status === "rejected") unavailable.push("pools");

  // The trade tape is scoped to the requested pool, whose base may be a
  // different asset. Only mint-matched pool metadata can value these holders.
  const referencePriceUsd =
    relatedPools.find((p) => p.address === pool && p.priceUsd > 0)?.priceUsd ??
    relatedPools.find((p) => p.priceUsd > 0)?.priceUsd ??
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
      tradesFetchedAt: tape?.fetchedAt ?? null,
      tradesStale: tape?.stale ?? false,
      holders,
      holderSource: holdersRes.status === "fulfilled" ? holdersRes.value.source : "fallback",
      holderUpdatedAt: holdersRes.status === "fulfilled" ? holdersRes.value.updatedAt : null,
      holderSlot: holdersRes.status === "fulfilled" ? holdersRes.value.slot : null,
      relatedPools,
      unavailable,
      source,
      fetchedAt: new Date().toISOString(),
    },
    { headers: { "Cache-Control": unavailable.length || tape?.stale ? "no-store" : "public, s-maxage=10, stale-while-revalidate=20" } }
  );
}
