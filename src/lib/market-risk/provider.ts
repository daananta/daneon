import {
  fetchJsonWithFallback, fetchRawPoolTrades, fetchRawTokenInfo, freshPoolSnapshot, getCoinGeckoApiConfig,
} from "@/lib/coingecko";
import { setBoundedMap } from "@/lib/rate-limit";
import { BISON_SOL_USDC, estimateFresh, fresh } from "./policy";
import { holderShare, parsePool, poolsFrom, tokenQuality, type DataRead, type PoolIdentity, type PoolObservation } from "./observations";
import { liquidityPage, supportsEvents, type PoolEvidence, type RoutePoolEvidence } from "./liquidity-flow";
import { sampleTrades } from "./tape";
import { dailyWindow } from "./threshold-history";
import { holderTrend, largestHolder, priceStress } from "./historical-stress";

const base = "/networks/solana/";
const include = "?include=base_token,quote_token,dex";
const cache = new Map<string, DataRead>();

async function read(path: string, proOnly = false, ttl = 30_000) {
  const resource = base + path;
  const key = getCoinGeckoApiConfig().tierMode + ":" + resource;
  const cached = cache.get(key);
  if (cached && fresh(cached.observedAt, Date.now(), ttl)) return cached;
  const result = await fetchJsonWithFallback(resource, proOnly ? null : resource);
  setBoundedMap(cache, key, result, 96);
  return result;
}

// Keep failed inputs visible as unknown. A different successful source never fills them.
function available<T>(result: PromiseSettledResult<T>) {
  return result.status === "fulfilled" ? result.value : null;
}

async function optional<T>(request: Promise<T>) {
  const [result] = await Promise.allSettled([request]);
  return available(result);
}

async function enrich(pool: PoolObservation, requested: boolean): Promise<PoolEvidence> {
  if (!requested || !supportsEvents(pool.dex) || getCoinGeckoApiConfig().tierMode !== "pro") {
    return { ...pool, liquidity: null };
  }
  const events = await optional(read("pools/" + pool.address + "/liquidity_events?per_page=50", true, 60_000));
  return { ...pool, liquidity: events && liquidityPage(events, pool) };
}

async function selectedPool(id: PoolIdentity) {
  const snap = freshPoolSnapshot(id.address);
  const reading: DataRead = snap && snap.source !== "fallback"
    ? { json: snap.json, source: snap.source, observedAt: Date.parse(snap.fetchedAt) }
    : await read("pools/" + id.address + include);
  const pool = parsePool((reading.json as { data?: unknown })?.data, reading);
  if (!pool || pool.address !== id.address || pool.base !== id.base || pool.quote !== id.quote) {
    throw new Error("Pool identity unavailable");
  }
  return pool;
}

export async function selectedEvidence(id: PoolIdentity) {
  const pool = await selectedPool(id);
  const [selected, info, trades] = await Promise.all([
    enrich(pool, true),
    optional(fetchRawTokenInfo(id.base)),
    optional(fetchRawPoolTrades(id.address)),
  ]);
  return {
    pool: selected,
    holders: info && holderShare(info, id.base),
    ...(info ? { quality: tokenQuality(info, id.base) } : {}),
    tape: trades && sampleTrades(trades, id, selected.reserve),
  };
}

export async function routeEvidence(addresses: string[], mint: string, exits: readonly string[] = [], compare = false) {
  const response = await read("pools/multi/" + [...addresses].sort().join(",") + include);
  const pools = poolsFrom(response, addresses);
  // Bound extra event reads even when Jupiter splits a trade across many pools.
  const eventPools = pools.filter(p => supportsEvents(p.dex) && (p.base === mint || p.quote === mint)).slice(0, 2);
  // Cap additional trade samples per batch. Unobserved pools remain unknown.
  const sampled = pools.filter(p => exits.includes(p.address) && (p.base === mint || p.quote === mint)).slice(0, 2);
  const bison = pools.find(pool => pool.address === BISON_SOL_USDC);
  // A reported zero must not be replaced by a positive estimate.
  const missingBison = compare && addresses.includes(BISON_SOL_USDC) && bison?.reserve == null;
  const estimate = missingBison
    ? optional(import("./bison-reserves").then(m => m.bisonReserveEstimate())) : null;
  const evidence: RoutePoolEvidence[] = await Promise.all(pools.map(async p => {
    const [pool, trades] = await Promise.all([enrich(p, eventPools.includes(p)),
      sampled.includes(p) ? optional(fetchRawPoolTrades(p.address)) : null]);
    return { ...pool, tape: trades && sampleTrades(trades, p, p.reserve) };
  }));
  const extra = await estimate;
  const checkNow = Date.now();
  if (extra && fresh(extra.observedAt, checkNow) && estimateFresh(extra.estimate, checkNow)) {
    if (!bison) evidence.push(extra);
    else if ((bison.base === extra.base && bison.quote === extra.quote) ||
             (bison.base === extra.quote && bison.quote === extra.base)) {
      // Preserve any actual pool activity and sampled trades. Only the
      // missing reserve comes from the independently validated vaults.
      const index = evidence.findIndex(pool => pool.address === extra.address);
      evidence[index] = { ...evidence[index], source: extra.source, reserve: extra.reserve,
        observedAt: Math.min(bison.observedAt, extra.observedAt), estimate: extra.estimate };
    }
  }
  return evidence;
}

export async function thresholdEvidence(id: PoolIdentity) {
  const pool = await selectedPool(id);
  const readBars = await optional(read("pools/" + id.address +
    "/ohlcv/day?aggregate=1&limit=92&currency=usd&token=base&include_empty_intervals=false", false, 180_000));
  return { pool, history: readBars && dailyWindow(readBars, id) };
}

export type ThresholdEvidence = Awaited<ReturnType<typeof thresholdEvidence>>;

export async function historicalEvidence(id: PoolIdentity) {
  await selectedPool(id);
  const bars = (frame: "hour" | "day", n: number) => read("pools/" + id.address +
    "/ohlcv/" + frame + "?aggregate=1&limit=" + n + "&currency=usd&token=base&include_empty_intervals=false", false, 180_000);
  const token = "tokens/" + id.base;
  const results = await Promise.allSettled([
    bars("hour", 170), bars("day", 32),
    read(token + "/holders_chart?days=7", true, 300_000), read(token + "/top_holders", true, 300_000),
  ]);
  const [hours, days, trend, top] = results.map(available);
  return {
    hour: hours && priceStress(hours, id, "hour"), day: days && priceStress(days, id, "day"),
    trend: trend && holderTrend(trend, id.base), top: top && largestHolder(top, id.base),
  };
}

export type SelectedEvidence = Awaited<ReturnType<typeof selectedEvidence>>;
export type HistoryEvidence = Awaited<ReturnType<typeof historicalEvidence>>;
