import { NextRequest, NextResponse } from "next/server";
import { fetchJsonWithFallback } from "@/lib/coingecko";
import { isChartTimeframe } from "@/lib/live-candles/series";
import { checkRateLimit, getClientIp, setBoundedMap } from "@/lib/rate-limit";
import { isValidSolanaPubkey } from "@/lib/solana-wallet-client";
import type { ChartTimeframe, TerminalCandle } from "@/terminal/types";

type DataSource = "coingecko-pro" | "geckoterminal-public" | "fallback";

interface CacheEntry<T> {
  data: T;
  source: DataSource;
  fetchedAt: string;
  expiresAt: number;
}

const candlesCache = new Map<string, CacheEntry<TerminalCandle[]>>();

function buildOhlcvPath(
  pool: string,
  tf: ChartTimeframe,
  limit: number,
  beforeTimestamp?: number
): { path: string; ttlMs: number } {
  const encodedPool = encodeURIComponent(pool);
  const beforeQs =
    beforeTimestamp && Number.isFinite(beforeTimestamp) && beforeTimestamp > 0
      ? `&before_timestamp=${Math.floor(beforeTimestamp)}`
      : "";
  const historicalTtl = beforeQs ? 300_000 : null;
  switch (tf) {
    case "1m":
      return {
        path: `/networks/solana/pools/${encodedPool}/ohlcv/minute?aggregate=1&limit=${limit}&currency=usd${beforeQs}`,
        ttlMs: historicalTtl ?? 20_000,
      };
    case "5m":
      return {
        path: `/networks/solana/pools/${encodedPool}/ohlcv/minute?aggregate=5&limit=${limit}&currency=usd${beforeQs}`,
        ttlMs: historicalTtl ?? 20_000,
      };
    case "15m":
      return {
        path: `/networks/solana/pools/${encodedPool}/ohlcv/minute?aggregate=15&limit=${limit}&currency=usd${beforeQs}`,
        ttlMs: historicalTtl ?? 20_000,
      };
    case "1h":
      return {
        path: `/networks/solana/pools/${encodedPool}/ohlcv/hour?aggregate=1&limit=${limit}&currency=usd${beforeQs}`,
        ttlMs: historicalTtl ?? 60_000,
      };
    case "4h":
      return {
        path: `/networks/solana/pools/${encodedPool}/ohlcv/hour?aggregate=4&limit=${limit}&currency=usd${beforeQs}`,
        ttlMs: historicalTtl ?? 60_000,
      };
    case "1d":
      return {
        path: `/networks/solana/pools/${encodedPool}/ohlcv/day?aggregate=1&limit=${Math.min(limit, 365)}&currency=usd${beforeQs}`,
        ttlMs: historicalTtl ?? 60_000,
      };
  }
}

function normalizeOhlcvList(rawList: unknown): TerminalCandle[] {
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
    if (byTime.has(time)) continue; // GeckoTerminal returns newest first; keep newest entry

    const safeHigh = Math.max(high, open, close);
    const safeLow = Math.min(low, open, close);

    byTime.set(time, {
      time,
      open,
      high: safeHigh,
      low: safeLow,
      close,
      volume: Number.isFinite(volume) && volume >= 0 ? volume : 0,
    });
  }

  return Array.from(byTime.values()).sort((a, b) => a.time - b.time);
}

const CANDLES_CACHE_CONTROL = "public, s-maxage=15, must-revalidate";
const MAX_STALE_MS = 5 * 60_000;

export async function GET(request: NextRequest) {
  const clientIp = getClientIp(request);
  const rl = checkRateLimit(`terminal-candles:${clientIp}`, {
    limit: 120,
    windowMs: 60_000,
  });
  if (!rl.ok) {
    return NextResponse.json(
      { error: "Too many candle requests. Please wait a moment." },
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
  if (!pool || !isValidSolanaPubkey(pool)) {
    return NextResponse.json(
      { error: "pool query parameter must be a valid Solana address" },
      { status: 400 }
    );
  }

  const rawTf = (sp.get("tf") || "15m").trim().toLowerCase();
  if (!isChartTimeframe(rawTf)) {
    return NextResponse.json({ error: "Unsupported candle timeframe" }, { status: 400 });
  }
  const tf = rawTf;

  const rawLimit = Number(sp.get("limit") || "300");
  const limit = Number.isFinite(rawLimit)
    ? Math.min(1000, Math.max(10, Math.round(rawLimit)))
    : 300;

  const rawBefore = sp.get("before") || sp.get("before_timestamp");
  const parsedBefore = rawBefore ? Number(rawBefore) : NaN;
  const beforeTimestamp =
    Number.isFinite(parsedBefore) && parsedBefore > 1_000_000_000
      ? Math.floor(
          parsedBefore > 1_000_000_000_000 ? parsedBefore / 1000 : parsedBefore
        )
      : undefined;

  const { path, ttlMs } = buildOhlcvPath(pool, tf, limit, beforeTimestamp);
  const cacheKey = `${pool}::${tf}::${limit}::${beforeTimestamp ?? "latest"}`;
  const cached = candlesCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return NextResponse.json(
      {
        pool,
        tf,
        candles: cached.data,
        source: cached.source,
        fetchedAt: cached.fetchedAt,
        stale: false,
      },
      { headers: { "Cache-Control": CANDLES_CACHE_CONTROL } }
    );
  }

  try {
    const { json, source } = await fetchJsonWithFallback(path);
    const rawList = (
      json as { data?: { attributes?: { ohlcv_list?: unknown[] } } }
    )?.data?.attributes?.ohlcv_list;

    if (!Array.isArray(rawList)) throw new Error("Missing OHLCV");
    const normalized = normalizeOhlcvList(rawList);
    if (rawList.length > 0 && normalized.length === 0) throw new Error("Invalid OHLCV");
    const candles =
      beforeTimestamp !== undefined
        ? normalized.filter((c) => c.time < beforeTimestamp)
        : normalized;

    const fetchedAt = new Date().toISOString();
    if (candles.length > 0) {
      setBoundedMap(candlesCache, cacheKey, {
        data: candles,
        source,
        fetchedAt,
        expiresAt: Date.now() + ttlMs,
      });
    } else {
      candlesCache.delete(cacheKey);
    }

    return NextResponse.json(
      {
        pool,
        tf,
        candles,
        source,
        fetchedAt,
        stale: false,
      },
      { headers: { "Cache-Control": CANDLES_CACHE_CONTROL } }
    );
  } catch (err) {
    if (cached && cached.data.length > 0 && Date.now() - Date.parse(cached.fetchedAt) < MAX_STALE_MS) {
      return NextResponse.json(
        {
          pool,
          tf,
          candles: cached.data,
          source: cached.source,
          fetchedAt: cached.fetchedAt,
          stale: true,
        },
        { headers: { "Cache-Control": "no-store" } }
      );
    }
    return NextResponse.json(
      { pool, tf, code: err instanceof Error && err.message === "HTTP 429"
          ? "HISTORY_RATE_LIMITED" : "HISTORY_UNAVAILABLE", error: "Pool history unavailable" },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }
}
