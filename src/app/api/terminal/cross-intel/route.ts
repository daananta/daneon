import { sanitizeUpstreamError } from "@/lib/error-sanitize";
import { fetchWithCoinGeckoBudget } from "@/lib/coingecko-budget";
import { NextRequest, NextResponse } from "next/server";
import {
  comparePoolsActiveFirst,
  fetchSolanaPools,
  getCoinGeckoApiConfig,
} from "@/lib/coingecko";
import { checkRateLimit, getClientIp, setBoundedMap } from "@/lib/rate-limit";
import { isValidSolanaPubkey } from "@/lib/solana-wallet-client";
import type { TerminalCandle } from "@/terminal/types";

export const maxDuration = 60;

export interface CandleSpikeItem {
  id: number;
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  changePct: number;
  volRatio: number;
  direction: "up" | "down";
}

export interface WhaleBuyerItem {
  rank: 1 | 2 | 3;
  address: string;
  netUsd: number;
  buyUsd: number;
  sellUsd: number;
  buyCount: number;
  sellCount: number;
  avgPriceUsd: number;
  shareOfBuyFlowPct: number;
  lastTradeAt: string;
  solscanUrl: string;
}

export interface CrossTimelineEvent {
  id: string;
  timestamp: string;
  spikeId?: number;
  kind: "spike" | "whale" | "sentiment" | "catalyst";
  sentiment: "bullish" | "bearish" | "neutral";
  title: string;
  detail: string;
  titleEn?: string;
  detailEn?: string;
  source: "coingecko" | "geckoterminal" | "solscan" | "x-live";
  href: string;
}

export interface CrossTabIntelResponse {
  poolAddress: string;
  pairName: string;
  baseSymbol: string;
  quoteSymbol: string;
  baseMint: string;
  dexName: string;
  imageUrl: string | null;
  priceUsd: number;
  priceChange24h: number | null;
  volume24hUsd: number | null;
  reserveUsd: number;
  candles: TerminalCandle[];
  spikes: CandleSpikeItem[];
  topWhaleBuyers: WhaleBuyerItem[];
  timeline: CrossTimelineEvent[];
  tapeSummary: {
    totalTrades: number;
    totalBuyUsd: number;
    totalSellUsd: number;
    netFlowUsd: number;
    buySharePct: number;
    uniqueBuyers: number;
    uniqueSellers: number;
    top10HolderPct: number | null;
    holdersCount: number | null;
    gtScore: number | null;
    sentimentUpPct: number | null;
    categories: string[];
  };
  links: {
    xLiveUrl: string;
    solscanTokenUrl: string;
    geckoTerminalUrl: string;
    coingeckoUrl: string;
  };
  source: "coingecko-pro" | "geckoterminal-public" | "fallback";
  fetchedAt: string;
}

interface CacheEntry {
  data: CrossTabIntelResponse;
  expiresAt: number;
}

const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;
const CACHE_TTL_MS = 30_000;
const FETCH_TIMEOUT_MS = 7_500;
const COIN_TIMEOUT_MS = 4_500;

const crossIntelCache = new Map<string, CacheEntry>();
const inFlightRequests = new Map<string, Promise<CrossTabIntelResponse>>();

const SOL_MINT = "So11111111111111111111111111111111111111112";
const SYMBOL_ALIAS_MAP: Record<string, string> = {
  ETH: "WETH",
  BTC: "cbBTC",
  WSOL: "SOL",
};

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
  timeoutMs = FETCH_TIMEOUT_MS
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

async function fetchOnchain(
  path: string,
  timeoutMs = FETCH_TIMEOUT_MS
): Promise<{
  json: unknown;
  source: "coingecko-pro" | "geckoterminal-public";
}> {
  const cfg = getApiConfig();
  if (cfg.isPro) {
    try {
      const json = await fetchJsonTimed(
        `${cfg.onchainBaseUrl}${path}`,
        cfg.onchainHeaders,
        timeoutMs
      );
      return { json, source: "coingecko-pro" };
    } catch {
      const json = await fetchJsonTimed(
        `https://api.geckoterminal.com/api/v2${path}`,
        { Accept: "application/json;version=20230302" },
        timeoutMs
      );
      return { json, source: "geckoterminal-public" };
    }
  }

  const json = await fetchJsonTimed(
    `${cfg.onchainBaseUrl}${path}`,
    cfg.onchainHeaders,
    timeoutMs
  );
  return { json, source: "geckoterminal-public" };
}

interface RawCoinDetail {
  id?: string;
  symbol?: string;
  name?: string;
  categories?: string[];
  sentiment_votes_up_percentage?: number | null;
  sentiment_votes_down_percentage?: number | null;
  links?: {
    twitter_screen_name?: string | null;
  };
  market_data?: {
    ath_change_percentage?: { usd?: number | null };
    price_change_percentage_24h?: number | null;
  };
}

async function fetchCoinDetail(coinId: string): Promise<RawCoinDetail | null> {
  const canonical = coinId === "wrapped-solana" ? "solana" : coinId;
  const cfg = getApiConfig();
  const path = `/coins/${encodeURIComponent(
    canonical
  )}?localization=false&tickers=false&community_data=false&developer_data=false`;

  try {
    if (cfg.tierMode === "pro" || cfg.tierMode === "demo") {
      try {
        return (await fetchJsonTimed(
          `${cfg.coinsBaseUrl}${path}`,
          cfg.coinsHeaders,
          COIN_TIMEOUT_MS
        )) as RawCoinDetail;
      } catch {
        return (await fetchJsonTimed(
          `https://api.coingecko.com/api/v3${path}`,
          { Accept: "application/json" },
          COIN_TIMEOUT_MS
        )) as RawCoinDetail;
      }
    }
    return (await fetchJsonTimed(
      `https://api.coingecko.com/api/v3${path}`,
      { Accept: "application/json" },
      COIN_TIMEOUT_MS
    )) as RawCoinDetail;
  } catch {
    return null;
  }
}

function normalizeOhlcv(rawList: unknown): TerminalCandle[] {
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

interface NormalizedTrade {
  txHash: string;
  timestamp: string;
  timestampSec: number;
  kind: "buy" | "sell";
  volumeUsd: number;
  priceUsd: number;
  maker: string;
}

interface RawTradeRecord {
  attributes?: {
    tx_hash?: string;
    block_timestamp?: string;
    kind?: string;
    volume_in_usd?: string | number | null;
    price_to_in_usd?: string | number | null;
    price_from_in_usd?: string | number | null;
    tx_from_address?: string;
  };
}

function normalizeTrades(payload: unknown): NormalizedTrade[] {
  const rawList = (payload as { data?: RawTradeRecord[] })?.data || [];
  const trades: NormalizedTrade[] = [];
  for (const item of rawList) {
    const a = item?.attributes;
    if (!a?.tx_hash) continue;
    const vol = Number(a.volume_in_usd || 0);
    if (!Number.isFinite(vol) || vol <= 0) continue;
    const kind = a.kind?.toLowerCase() === "sell" ? "sell" : "buy";
    const price = Number(
      kind === "buy"
        ? a.price_to_in_usd || a.price_from_in_usd || 0
        : a.price_from_in_usd || a.price_to_in_usd || 0
    );
    const tsIso = a.block_timestamp || new Date().toISOString();
    const parsedMs = Date.parse(tsIso);
    trades.push({
      txHash: a.tx_hash,
      timestamp: tsIso,
      timestampSec: Number.isFinite(parsedMs)
        ? Math.floor(parsedMs / 1000)
        : Math.floor(Date.now() / 1000),
      kind,
      volumeUsd: vol,
      priceUsd: Number.isFinite(price) && price > 0 ? price : 0,
      maker: (a.tx_from_address || "").trim(),
    });
  }
  return trades;
}

function detectTopSpikes(candles: TerminalCandle[]): CandleSpikeItem[] {
  if (candles.length === 0) return [];

  const nonZeroVols = candles
    .map((c) => c.volume)
    .filter((v) => Number.isFinite(v) && v > 0)
    .sort((a, b) => a - b);

  const medianVol =
    nonZeroVols.length > 0
      ? nonZeroVols[Math.floor(nonZeroVols.length / 2)]
      : 0;

  const scored = candles.map((c, index) => {
    const changePct = c.open > 0 ? ((c.close - c.open) / c.open) * 100 : 0;
    const rangePct = c.open > 0 ? ((c.high - c.low) / c.open) * 100 : 0;
    const volRatio = medianVol > 0 ? c.volume / medianVol : 1;
    const score =
      (Math.abs(changePct) * 1.45 + rangePct * 0.55) *
      (0.6 + Math.min(volRatio, 10) * 0.4);
    return {
      candle: c,
      index,
      changePct: Number(changePct.toFixed(2)),
      volRatio: Number(volRatio.toFixed(2)),
      score,
    };
  });

  scored.sort((a, b) => b.score - a.score);

  const minSpacingBars = candles.length >= 15 ? 3 : candles.length >= 6 ? 2 : 1;
  const chosen: typeof scored = [];

  for (const candidate of scored) {
    if (chosen.length >= 3) break;
    const tooClose = chosen.some(
      (item) => Math.abs(item.index - candidate.index) < minSpacingBars
    );
    if (!tooClose) {
      chosen.push(candidate);
    }
  }

  // If spacing constraint left fewer than 3, fill from top remaining
  if (chosen.length < Math.min(3, scored.length)) {
    for (const candidate of scored) {
      if (chosen.length >= Math.min(3, scored.length)) break;
      if (!chosen.some((item) => item.index === candidate.index)) {
        chosen.push(candidate);
      }
    }
  }

  // Order chronologically so Spike #1, #2, #3 read cleanly left-to-right on the chart
  chosen.sort((a, b) => a.candle.time - b.candle.time);

  return chosen.map((item, idx) => ({
    id: idx + 1,
    time: item.candle.time,
    open: item.candle.open,
    high: item.candle.high,
    low: item.candle.low,
    close: item.candle.close,
    volume: item.candle.volume,
    changePct: item.changePct,
    volRatio: item.volRatio,
    direction: item.changePct >= 0 ? "up" : "down",
  }));
}

function aggregateTopWhales(trades: NormalizedTrade[]): {
  topWhaleBuyers: WhaleBuyerItem[];
  totalBuyUsd: number;
  totalSellUsd: number;
  uniqueBuyers: number;
  uniqueSellers: number;
} {
  interface MakerAgg {
    address: string;
    buyUsd: number;
    sellUsd: number;
    buyCount: number;
    sellCount: number;
    buyPriceWeightedSum: number;
    buyPriceVol: number;
    fallbackPrice: number;
    lastTradeAt: string;
    lastTradeSec: number;
  }

  const byMaker = new Map<string, MakerAgg>();
  const buyerSet = new Set<string>();
  const sellerSet = new Set<string>();
  let totalBuyUsd = 0;
  let totalSellUsd = 0;

  for (const t of trades) {
    if (t.kind === "buy") {
      totalBuyUsd += t.volumeUsd;
      if (t.maker) buyerSet.add(t.maker);
    } else {
      totalSellUsd += t.volumeUsd;
      if (t.maker) sellerSet.add(t.maker);
    }

    if (!t.maker) continue;
    let agg = byMaker.get(t.maker);
    if (!agg) {
      agg = {
        address: t.maker,
        buyUsd: 0,
        sellUsd: 0,
        buyCount: 0,
        sellCount: 0,
        buyPriceWeightedSum: 0,
        buyPriceVol: 0,
        fallbackPrice: t.priceUsd,
        lastTradeAt: t.timestamp,
        lastTradeSec: t.timestampSec,
      };
      byMaker.set(t.maker, agg);
    }

    if (t.kind === "buy") {
      agg.buyUsd += t.volumeUsd;
      agg.buyCount += 1;
      if (t.priceUsd > 0) {
        agg.buyPriceWeightedSum += t.priceUsd * t.volumeUsd;
        agg.buyPriceVol += t.volumeUsd;
      }
    } else {
      agg.sellUsd += t.volumeUsd;
      agg.sellCount += 1;
    }

    if (t.priceUsd > 0 && agg.fallbackPrice <= 0) {
      agg.fallbackPrice = t.priceUsd;
    }
    if (t.timestampSec >= agg.lastTradeSec) {
      agg.lastTradeSec = t.timestampSec;
      agg.lastTradeAt = t.timestamp;
    }
  }

  // Strictly include true net accumulators (buyUsd > sellUsd).
  // Never backfill net sellers into "Top Whale Buyers" to avoid contradictory "net buy -$X" labels.
  const selected: MakerAgg[] = Array.from(byMaker.values())
    .filter((m) => m.buyUsd > 0 && m.buyUsd - m.sellUsd > 0)
    .sort((a, b) => b.buyUsd - b.sellUsd - (a.buyUsd - a.sellUsd))
    .slice(0, 3);

  const topWhaleBuyers: WhaleBuyerItem[] = selected.map((m, idx) => {
    const netUsd = Number((m.buyUsd - m.sellUsd).toFixed(2));
    const avgPriceUsd =
      m.buyPriceVol > 0
        ? m.buyPriceWeightedSum / m.buyPriceVol
        : m.fallbackPrice;
    const shareOfBuyFlowPct =
      totalBuyUsd > 0
        ? Number(((m.buyUsd / totalBuyUsd) * 100).toFixed(1))
        : 0;
    return {
      rank: (idx + 1) as 1 | 2 | 3,
      address: m.address,
      netUsd,
      buyUsd: Number(m.buyUsd.toFixed(2)),
      sellUsd: Number(m.sellUsd.toFixed(2)),
      buyCount: m.buyCount,
      sellCount: m.sellCount,
      avgPriceUsd: Number(avgPriceUsd.toPrecision(6)),
      shareOfBuyFlowPct,
      lastTradeAt: m.lastTradeAt,
      solscanUrl: `https://solscan.io/account/${encodeURIComponent(m.address)}`,
    };
  });

  return {
    topWhaleBuyers,
    totalBuyUsd: Number(totalBuyUsd.toFixed(2)),
    totalSellUsd: Number(totalSellUsd.toFixed(2)),
    uniqueBuyers: buyerSet.size,
    uniqueSellers: sellerSet.size,
  };
}

function shortAddr(addr: string): string {
  if (addr.length <= 10) return addr;
  return `${addr.slice(0, 4)}…${addr.slice(-4)}`;
}

function fmtUsdShort(val: number): string {
  const abs = Math.abs(val);
  const sign = val < 0 ? "-" : "";
  if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(2)}M`;
  if (abs >= 1_000) return `${sign}$${(abs / 1_000).toFixed(1)}K`;
  return `${sign}$${abs.toFixed(0)}`;
}

function fmtPriceShort(val: number): string {
  if (!Number.isFinite(val) || val <= 0) return "$0";
  if (val < 0.001) return `$${val.toFixed(6)}`;
  if (val < 1) return `$${val.toFixed(4)}`;
  return `$${val.toFixed(2)}`;
}

function cleanDexName(dexId: string, includedDexName?: string): string {
  if (includedDexName && includedDexName.trim().length > 0) {
    return includedDexName.trim();
  }
  const d = dexId.toLowerCase();
  if (d.includes("raydium-clmm")) return "Raydium CLMM";
  if (d.includes("raydium")) return "Raydium";
  if (d.includes("meteora")) return "Meteora";
  if (d.includes("orca") || d.includes("whirlpool")) return "Orca";
  if (d.includes("pump")) return "PumpSwap";
  return dexId || "Solana DEX";
}

function buildTimeline(params: {
  baseSymbol: string;
  spikes: CandleSpikeItem[];
  trades: NormalizedTrade[];
  topWhaleBuyers: WhaleBuyerItem[];
  sentimentUpPct: number | null;
  categories: string[];
  athChangePct: number | null;
  links: CrossTabIntelResponse["links"];
}): CrossTimelineEvent[] {
  const {
    baseSymbol,
    spikes,
    trades,
    topWhaleBuyers,
    sentimentUpPct,
    categories,
    athChangePct,
    links,
  } = params;

  const events: CrossTimelineEvent[] = [];

  for (const spike of spikes) {
    const windowTrades = trades.filter(
      (t) => t.timestampSec >= spike.time - 300 && t.timestampSec <= spike.time + 1200
    );
    let winBuy = 0;
    let winSell = 0;
    for (const wt of windowTrades) {
      if (wt.kind === "buy") winBuy += wt.volumeUsd;
      else winSell += wt.volumeUsd;
    }

    const signedPct = `${spike.changePct >= 0 ? "+" : ""}${spike.changePct.toFixed(2)}%`;
    const flowNote =
      windowTrades.length > 0
        ? ` · Tape ${windowTrades.length} lệnh (Mua ${fmtUsdShort(winBuy)} / Bán ${fmtUsdShort(winSell)})`
        : ` · ${fmtPriceShort(spike.open)} → ${fmtPriceShort(spike.close)}`;
    const flowNoteEn =
      windowTrades.length > 0
        ? ` · ${windowTrades.length} tape txns (Buy ${fmtUsdShort(winBuy)} / Sell ${fmtUsdShort(winSell)})`
        : ` · ${fmtPriceShort(spike.open)} → ${fmtPriceShort(spike.close)}`;

    events.push({
      id: `spike-${spike.id}`,
      timestamp: new Date(spike.time * 1000).toISOString(),
      spikeId: spike.id,
      kind: "spike",
      sentiment: spike.direction === "up" ? "bullish" : "bearish",
      title: `Nến #${spike.id} ${signedPct} · Vol ${spike.volRatio.toFixed(1)}× TB`,
      detail: `KL nến ${fmtUsdShort(spike.volume)}${flowNote}`,
      titleEn: `Candle #${spike.id} ${signedPct} · Vol ${spike.volRatio.toFixed(1)}× avg`,
      detailEn: `Candle Vol ${fmtUsdShort(spike.volume)}${flowNoteEn}`,
      source: "geckoterminal",
      href: links.geckoTerminalUrl,
    });
  }

  const whaleSlots = sentimentUpPct !== null || categories.length > 0 ? 1 : 2;
  for (const whale of topWhaleBuyers.slice(0, whaleSlots)) {
    const whaleSec = Math.floor(Date.parse(whale.lastTradeAt) / 1000);
    let matchedSpikeId: number | undefined;
    if (Number.isFinite(whaleSec) && spikes.length > 0) {
      let bestDist = Infinity;
      for (const sp of spikes) {
        const d = Math.abs(whaleSec - sp.time);
        if (d < bestDist && d <= 3600) {
          bestDist = d;
          matchedSpikeId = sp.id;
        }
      }
    }

    events.push({
      id: `whale-${whale.rank}`,
      timestamp: whale.lastTradeAt,
      ...(matchedSpikeId ? { spikeId: matchedSpikeId } : {}),
      kind: "whale",
      sentiment: whale.netUsd >= 0 ? "bullish" : "neutral",
      title: `Ví #${whale.rank} (${shortAddr(whale.address)}) gom ròng ${fmtUsdShort(whale.netUsd)}`,
      detail: `${whale.buyCount} lệnh mua (${whale.shareOfBuyFlowPct}% dòng tiền mua) · TB ${fmtPriceShort(whale.avgPriceUsd)}`,
      titleEn: `Whale #${whale.rank} (${shortAddr(whale.address)}) net buy ${fmtUsdShort(whale.netUsd)}`,
      detailEn: `${whale.buyCount} buys (${whale.shareOfBuyFlowPct}% of buy flow) · Avg ${fmtPriceShort(whale.avgPriceUsd)}`,
      source: "solscan",
      href: whale.solscanUrl,
    });
  }

  if (sentimentUpPct !== null || categories.length > 0) {
    const catStr = categories.slice(0, 3).join(" · ");
    const parts: string[] = [];
    const partsEn: string[] = [];
    if (sentimentUpPct !== null) {
      parts.push(`Tâm lý CoinGecko: ${sentimentUpPct.toFixed(0)}% tích cực`);
      partsEn.push(`CoinGecko Sentiment: ${sentimentUpPct.toFixed(0)}% bullish`);
    }
    if (athChangePct !== null && Number.isFinite(athChangePct)) {
      parts.push(`Cách ATH ${athChangePct.toFixed(1)}%`);
      partsEn.push(`From ATH ${athChangePct.toFixed(1)}%`);
    }
    if (catStr) {
      parts.push(catStr);
      partsEn.push(catStr);
    }

    events.push({
      id: "cg-sentiment",
      timestamp: new Date().toISOString(),
      kind: "sentiment",
      sentiment:
        sentimentUpPct !== null
          ? sentimentUpPct >= 60
            ? "bullish"
            : sentimentUpPct <= 40
              ? "bearish"
              : "neutral"
          : "neutral",
      title: `Tín hiệu CoinGecko · $${baseSymbol}`,
      detail: parts.join(" · "),
      titleEn: `CoinGecko Signal · $${baseSymbol}`,
      detailEn: partsEn.join(" · "),
      source: "coingecko",
      href: links.coingeckoUrl,
    });
  }

  events.push({
    id: "x-live-verify",
    timestamp: new Date().toISOString(),
    kind: "catalyst",
    sentiment: "neutral",
    title: `Kiểm chứng trực tiếp $${baseSymbol} trên X Live`,
    detail: `Mở luồng bài đăng thời gian thực cho $${baseSymbol} Solana để đối chiếu tin tức cùng nhịp nến & dòng tiền ví lớn.`,
    titleEn: `Verify $${baseSymbol} live on X`,
    detailEn: `Open real-time $${baseSymbol} Solana social feed to cross-check news catalysts against candle spikes & whale flow.`,
    source: "x-live",
    href: links.xLiveUrl,
  });

  return events.slice(0, 6);
}

async function resolvePoolFromSymbol(symbolInput: string): Promise<{
  poolAddress: string;
  baseMint: string;
  baseSymbol: string;
  quoteSymbol: string;
  dexName: string;
  imageUrl: string | null;
  coingeckoCoinId: string | null;
  priceUsd: number;
  priceChange24h: number | null;
  volume24hUsd: number | null;
  reserveUsd: number;
} | null> {
  const clean = symbolInput.replace(/^\$+/, "").trim().toUpperCase();
  const normalized = SYMBOL_ALIAS_MAP[clean] || clean;
  if (!normalized) return null;

  const { pools } = await fetchSolanaPools(normalized, "top-solana");
  const exact = pools.filter((p) => {
    const sym = p.baseSymbol.replace(/^\$+/, "").toUpperCase();
    return sym === normalized || sym === clean;
  });
  if (exact.length > 0) {
    // Prefer active liquid pools above dead $0-volume / 0-trade pools
    exact.sort(comparePoolsActiveFirst);
    const pick = exact[0];
    return {
      poolAddress: pick.address,
      baseMint: pick.baseMint,
      baseSymbol: pick.baseSymbol,
      quoteSymbol: pick.quoteSymbol,
      dexName: pick.dexName,
      imageUrl: pick.baseImageUrl ?? null,
      coingeckoCoinId: pick.coingeckoCoinId ?? null,
      priceUsd: pick.priceUsd,
      priceChange24h: pick.priceChange24h,
      volume24hUsd: pick.volume24hUsd,
      reserveUsd: pick.reserveUsd,
    };
  }

  if (pools.length > 0) {
    const pick = pools[0];
    return {
      poolAddress: pick.address,
      baseMint: pick.baseMint,
      baseSymbol: pick.baseSymbol,
      quoteSymbol: pick.quoteSymbol,
      dexName: pick.dexName,
      imageUrl: pick.baseImageUrl ?? null,
      coingeckoCoinId: pick.coingeckoCoinId ?? null,
      priceUsd: pick.priceUsd,
      priceChange24h: pick.priceChange24h,
      volume24hUsd: pick.volume24hUsd,
      reserveUsd: pick.reserveUsd,
    };
  }

  // Fallback to meme trending pool scan
  const memeRes = await fetchSolanaPools("", "meme");
  const memeMatch = memeRes.pools.find((p) => {
    const sym = p.baseSymbol.replace(/^\$+/, "").toUpperCase();
    return sym === normalized || sym === clean;
  });
  if (memeMatch) {
    return {
      poolAddress: memeMatch.address,
      baseMint: memeMatch.baseMint,
      baseSymbol: memeMatch.baseSymbol,
      quoteSymbol: memeMatch.quoteSymbol,
      dexName: memeMatch.dexName,
      imageUrl: memeMatch.baseImageUrl ?? null,
      coingeckoCoinId: memeMatch.coingeckoCoinId ?? null,
      priceUsd: memeMatch.priceUsd,
      priceChange24h: memeMatch.priceChange24h,
      volume24hUsd: memeMatch.volume24hUsd,
      reserveUsd: memeMatch.reserveUsd,
    };
  }

  return null;
}

async function computeCrossIntel(params: {
  poolParam: string;
  mintParam: string;
  symbolParam: string;
}): Promise<CrossTabIntelResponse> {
  let poolAddress = params.poolParam;
  let baseMint = params.mintParam;
  let baseSymbol = params.symbolParam.replace(/^\$+/, "").trim().toUpperCase();
  let quoteSymbol = "USDC";
  let dexName = "Solana DEX";
  let imageUrl: string | null = null;
  let coingeckoCoinId: string | null = null;
  let priceUsd = 0;
  let priceChange24h: number | null = null;
  let volume24hUsd: number | null = null;
  let reserveUsd = 0;

  if (!poolAddress) {
    const resolved = await resolvePoolFromSymbol(baseSymbol || "SOL");
    if (resolved) {
      poolAddress = resolved.poolAddress;
      baseMint = baseMint || resolved.baseMint;
      baseSymbol = resolved.baseSymbol;
      quoteSymbol = resolved.quoteSymbol;
      dexName = resolved.dexName;
      imageUrl = resolved.imageUrl;
      coingeckoCoinId = resolved.coingeckoCoinId;
      priceUsd = resolved.priceUsd;
      priceChange24h = resolved.priceChange24h;
      volume24hUsd = resolved.volume24hUsd;
      reserveUsd = resolved.reserveUsd;
    } else {
      // Ultimate safe default to SOL / USDC Orca pool
      poolAddress = "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE";
      baseMint = baseMint || SOL_MINT;
      baseSymbol = baseSymbol || "SOL";
    }
  }

  const encodedPool = encodeURIComponent(poolAddress);

  // Parallel live fetches: 15m OHLCV (48 bars), real trade tape, pool details, and token info (if mint already known)
  const [ohlcvRes, tradesRes, poolDetailRes, initialTokenInfoRes] =
    await Promise.allSettled([
      fetchOnchain(
        `/networks/solana/pools/${encodedPool}/ohlcv/minute?aggregate=15&limit=48&currency=usd`
      ),
      fetchOnchain(`/networks/solana/pools/${encodedPool}/trades`),
      fetchOnchain(
        `/networks/solana/pools/${encodedPool}?include=base_token,quote_token,dex`
      ),
      baseMint
        ? fetchOnchain(
            `/networks/solana/tokens/${encodeURIComponent(baseMint)}/info`
          )
        : Promise.resolve(null),
    ]);

  let source: "coingecko-pro" | "geckoterminal-public" | "fallback" = "fallback";

  // 1. Parse pool details
  if (poolDetailRes.status === "fulfilled" && poolDetailRes.value) {
    source = poolDetailRes.value.source;
    const payload = poolDetailRes.value.json as {
      data?: {
        attributes?: {
          name?: string;
          base_token_price_usd?: string | number | null;
          price_change_percentage?: { h24?: string | number | null };
          volume_usd?: { h24?: string | number | null };
          reserve_in_usd?: string | number | null;
        };
        relationships?: {
          base_token?: { data?: { id?: string } };
          quote_token?: { data?: { id?: string } };
          dex?: { data?: { id?: string } };
        };
      };
      included?: Array<{
        id?: string;
        attributes?: {
          address?: string;
          symbol?: string;
          name?: string;
          image_url?: string | null;
          coingecko_coin_id?: string | null;
        };
      }>;
    };

    const attr = payload?.data?.attributes;
    const rel = payload?.data?.relationships;
    const incMap = new Map(
      (payload?.included || []).filter((i) => i.id).map((i) => [i.id!, i])
    );

    const baseId = rel?.base_token?.data?.id || "";
    const quoteId = rel?.quote_token?.data?.id || "";
    const dexId = rel?.dex?.data?.id || "";

    const baseInc = incMap.get(baseId);
    const quoteInc = incMap.get(quoteId);
    const dexInc = incMap.get(dexId);

    if (baseInc?.attributes?.address) {
      baseMint = baseInc.attributes.address;
    } else if (!baseMint && baseId) {
      baseMint = baseId.replace(/^solana_/, "");
    }
    if (baseInc?.attributes?.symbol) {
      baseSymbol = baseInc.attributes.symbol;
    }
    if (quoteInc?.attributes?.symbol) {
      quoteSymbol = quoteInc.attributes.symbol;
    }
    if (baseInc?.attributes?.image_url) {
      imageUrl = baseInc.attributes.image_url;
    }
    if (baseInc?.attributes?.coingecko_coin_id) {
      coingeckoCoinId = baseInc.attributes.coingecko_coin_id;
    }
    dexName = cleanDexName(dexId, dexInc?.attributes?.name);

    const p = Number(attr?.base_token_price_usd);
    if (Number.isFinite(p) && p > 0) priceUsd = p;
    const pc = Number(attr?.price_change_percentage?.h24 ?? NaN);
    if (Number.isFinite(pc)) priceChange24h = pc;
    const vol = Number(attr?.volume_usd?.h24 ?? NaN);
    if (Number.isFinite(vol) && vol >= 0) volume24hUsd = vol;
    const res = Number(attr?.reserve_in_usd);
    if (Number.isFinite(res) && res > 0) reserveUsd = res;
  }

  // 2. Parse OHLCV candles
  let candles: TerminalCandle[] = [];
  if (ohlcvRes.status === "fulfilled" && ohlcvRes.value) {
    if (source === "fallback") source = ohlcvRes.value.source;
    const rawList = (
      ohlcvRes.value.json as {
        data?: { attributes?: { ohlcv_list?: unknown } };
      }
    )?.data?.attributes?.ohlcv_list;
    candles = normalizeOhlcv(rawList);
    if (priceUsd <= 0 && candles.length > 0) {
      priceUsd = candles[candles.length - 1].close;
    }
  }

  // 3. Parse trades tape
  let trades: NormalizedTrade[] = [];
  if (tradesRes.status === "fulfilled" && tradesRes.value) {
    if (source === "fallback") source = tradesRes.value.source;
    trades = normalizeTrades(tradesRes.value.json);
  }

  // 4. Token info & CoinGecko coin detail (parallel if mint was discovered from poolDetail)
  let tokenInfoJson: unknown =
    initialTokenInfoRes.status === "fulfilled" && initialTokenInfoRes.value
      ? initialTokenInfoRes.value.json
      : null;

  const [lateTokenInfoRes, coinDetailRes] = await Promise.allSettled([
    !tokenInfoJson && baseMint
      ? fetchOnchain(
          `/networks/solana/tokens/${encodeURIComponent(baseMint)}/info`,
          COIN_TIMEOUT_MS
        )
      : Promise.resolve(null),
    coingeckoCoinId ? fetchCoinDetail(coingeckoCoinId) : Promise.resolve(null),
  ]);

  if (
    !tokenInfoJson &&
    lateTokenInfoRes.status === "fulfilled" &&
    lateTokenInfoRes.value
  ) {
    tokenInfoJson = lateTokenInfoRes.value.json;
  }

  const tokenAttr = (
    tokenInfoJson as {
      data?: {
        attributes?: {
          gt_score?: number | string | null;
          categories?: string[] | null;
          coingecko_coin_id?: string | null;
          image_url?: string | null;
          holders?: {
            count?: number | string | null;
            distribution_percentage?: { top_10?: number | string | null } | null;
          } | null;
        };
      };
    } | null
  )?.data?.attributes;

  if (!coingeckoCoinId && tokenAttr?.coingecko_coin_id) {
    coingeckoCoinId = tokenAttr.coingecko_coin_id;
  }
  if (!imageUrl && tokenAttr?.image_url) {
    imageUrl = tokenAttr.image_url;
  }

  const parsedGtScore =
    tokenAttr?.gt_score != null ? Number(tokenAttr.gt_score) : NaN;
  const gtScore = Number.isFinite(parsedGtScore)
    ? Number(parsedGtScore.toFixed(1))
    : null;

  const parsedTop10 =
    tokenAttr?.holders?.distribution_percentage?.top_10 != null
      ? Number(tokenAttr.holders.distribution_percentage.top_10)
      : NaN;
  const top10HolderPct = Number.isFinite(parsedTop10)
    ? Number(parsedTop10.toFixed(1))
    : null;

  const parsedHolders =
    tokenAttr?.holders?.count != null ? Number(tokenAttr.holders.count) : NaN;
  const holdersCount = Number.isFinite(parsedHolders)
    ? Math.round(parsedHolders)
    : null;

  const coinDetail =
    coinDetailRes.status === "fulfilled" ? coinDetailRes.value : null;

  const rawSentUp = coinDetail?.sentiment_votes_up_percentage;
  const sentimentUpPct =
    typeof rawSentUp === "number" && Number.isFinite(rawSentUp)
      ? Number(rawSentUp.toFixed(1))
      : null;

  const categories = Array.from(
    new Set([
      ...(Array.isArray(tokenAttr?.categories) ? tokenAttr.categories : []),
      ...(Array.isArray(coinDetail?.categories) ? coinDetail.categories : []),
    ])
  )
    .filter((c) => typeof c === "string" && c.trim().length > 0)
    .slice(0, 4);

  const athChangeRaw = coinDetail?.market_data?.ath_change_percentage?.usd;
  const athChangePct =
    typeof athChangeRaw === "number" && Number.isFinite(athChangeRaw)
      ? athChangeRaw
      : null;

  // 5. Compute deterministic spikes + top 3 net-accumulating whales + synced timeline
  const spikes = detectTopSpikes(candles);
  const {
    topWhaleBuyers,
    totalBuyUsd,
    totalSellUsd,
    uniqueBuyers,
    uniqueSellers,
  } = aggregateTopWhales(trades);

  const totalFlow = totalBuyUsd + totalSellUsd;
  const buySharePct =
    totalFlow > 0 ? Number(((totalBuyUsd / totalFlow) * 100).toFixed(1)) : 50;

  const finalSymbol = (baseSymbol || "SOL").replace(/^\$+/, "") || "SOL";
  const finalMint = baseMint || SOL_MINT;
  const geckoTerminalUrl = `https://www.geckoterminal.com/solana/pools/${encodeURIComponent(poolAddress)}`;
  const canonicalCoinId =
    coingeckoCoinId === "wrapped-solana" ? "solana" : coingeckoCoinId;
  const links: CrossTabIntelResponse["links"] = {
    xLiveUrl: `https://x.com/search?q=${encodeURIComponent(
      `$${finalSymbol} solana`
    )}&f=live`,
    solscanTokenUrl: `https://solscan.io/token/${encodeURIComponent(finalMint)}`,
    geckoTerminalUrl,
    coingeckoUrl: canonicalCoinId
      ? `https://www.coingecko.com/en/coins/${encodeURIComponent(canonicalCoinId)}`
      : geckoTerminalUrl,
  };

  const timeline = buildTimeline({
    baseSymbol: finalSymbol,
    spikes,
    trades,
    topWhaleBuyers,
    sentimentUpPct,
    categories,
    athChangePct,
    links,
  });

  return {
    poolAddress,
    pairName: `${finalSymbol} / ${quoteSymbol}`,
    baseSymbol: finalSymbol,
    quoteSymbol,
    baseMint: finalMint,
    dexName,
    imageUrl,
    priceUsd,
    priceChange24h,
    volume24hUsd,
    reserveUsd,
    candles,
    spikes,
    topWhaleBuyers,
    timeline,
    tapeSummary: {
      totalTrades: trades.length,
      totalBuyUsd,
      totalSellUsd,
      netFlowUsd: Number((totalBuyUsd - totalSellUsd).toFixed(2)),
      buySharePct,
      uniqueBuyers,
      uniqueSellers,
      top10HolderPct,
      holdersCount,
      gtScore,
      sentimentUpPct,
      categories,
    },
    links,
    source,
    fetchedAt: new Date().toISOString(),
  };
}

export async function GET(request: NextRequest) {
  const clientIp = getClientIp(request);
  const rl = checkRateLimit(`terminal-cross-intel:${clientIp}`, {
    limit: 60,
    windowMs: 60_000,
  });
  if (!rl.ok) {
    return NextResponse.json(
      { error: "Too many cross-intel requests. Please wait a moment." },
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

  const sp = request.nextUrl.searchParams;
  const poolParam = (sp.get("pool") || "").trim();
  const mintParam = (sp.get("mint") || "").trim();
  const symbolParam = (sp.get("symbol") || "").trim();

  if (!poolParam && !mintParam && !symbolParam) {
    return NextResponse.json(
      { error: "At least one of pool, mint, or symbol is required" },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }
  if (poolParam && !isValidSolanaPubkey(poolParam)) {
    return NextResponse.json(
      { error: "pool query parameter must be a valid Solana address" },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }
  if (mintParam && !isValidSolanaPubkey(mintParam)) {
    return NextResponse.json(
      { error: "mint query parameter must be a valid Solana address" },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }
  if (symbolParam.length > 24) {
    return NextResponse.json(
      { error: "symbol query parameter must be at most 24 characters" },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const cacheKey = `${poolParam}::${mintParam}::${symbolParam.toUpperCase()}`;
  const cached = crossIntelCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return NextResponse.json(cached.data, {
      headers: { "Cache-Control": "public, s-maxage=20, stale-while-revalidate=40" },
    });
  }

  let promise = inFlightRequests.get(cacheKey);
  const isOwner = !promise;
  if (!promise) {
    promise = computeCrossIntel({ poolParam, mintParam, symbolParam });
    inFlightRequests.set(cacheKey, promise);
  }

  try {
    const data = await promise;
    if (isOwner) {
      setBoundedMap(crossIntelCache, cacheKey, {
        data,
        expiresAt: Date.now() + CACHE_TTL_MS,
      });
    }
    return NextResponse.json(data, {
      headers: { "Cache-Control": "public, s-maxage=20, stale-while-revalidate=40" },
    });
  } catch (err) {
    return NextResponse.json(
      { error: sanitizeUpstreamError(err, "Failed to compute cross-tab intel") },
      { status: 502, headers: NO_STORE_HEADERS }
    );
  } finally {
    if (isOwner && inFlightRequests.get(cacheKey) === promise) {
      inFlightRequests.delete(cacheKey);
    }
  }
}
