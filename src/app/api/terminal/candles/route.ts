import { NextRequest, NextResponse } from "next/server";
import { getCoinGeckoApiConfig } from "@/lib/coingecko";
import { checkRateLimit, getClientIp, setBoundedMap } from "@/lib/rate-limit";
import { isValidSolanaPubkey } from "@/lib/solana-wallet-client";
import type { ChartTimeframe, TerminalCandle } from "@/terminal/types";

type DataSource = "coingecko-pro" | "geckoterminal-public" | "fallback";

interface CacheEntry<T> {
  data: T;
  source: DataSource;
  expiresAt: number;
}

const candlesCache = new Map<string, CacheEntry<TerminalCandle[]>>();

const VALID_TIMEFRAMES: ReadonlySet<ChartTimeframe> = new Set([
  "1m",
  "5m",
  "15m",
  "1h",
  "4h",
  "1d",
]);

function getOnchainApiConfig() {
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

async function fetchOnchainJson(path: string): Promise<{
  json: unknown;
  source: "coingecko-pro" | "geckoterminal-public";
}> {
  const cfg = getOnchainApiConfig();

  const tryFetch = async (
    baseUrl: string,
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
      return await tryFetch(cfg.baseUrl, cfg.headers, "coingecko-pro");
    } catch {
      return await tryFetch(
        "https://api.geckoterminal.com/api/v2",
        { Accept: "application/json;version=20230302" },
        "geckoterminal-public"
      );
    }
  }

  return await tryFetch(cfg.baseUrl, cfg.headers, "geckoterminal-public");
}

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

const CANDLES_CACHE_CONTROL = "public, s-maxage=15, stale-while-revalidate=30";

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

  const rawTf = (sp.get("tf") || "15m").trim().toLowerCase() as ChartTimeframe;
  const tf: ChartTimeframe = VALID_TIMEFRAMES.has(rawTf) ? rawTf : "15m";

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
        fetchedAt: new Date().toISOString(),
      },
      { headers: { "Cache-Control": CANDLES_CACHE_CONTROL } }
    );
  }

  try {
    const { json, source } = await fetchOnchainJson(path);
    const rawList = (
      json as { data?: { attributes?: { ohlcv_list?: unknown[] } } }
    )?.data?.attributes?.ohlcv_list;

    const normalized = normalizeOhlcvList(rawList);
    const candles =
      beforeTimestamp !== undefined
        ? normalized.filter((c) => c.time < beforeTimestamp)
        : normalized;

    if (candles.length > 0) {
      setBoundedMap(candlesCache, cacheKey, {
        data: candles,
        source,
        expiresAt: Date.now() + ttlMs,
      });
    }

    return NextResponse.json(
      {
        pool,
        tf,
        candles,
        source,
        fetchedAt: new Date().toISOString(),
      },
      { headers: { "Cache-Control": CANDLES_CACHE_CONTROL } }
    );
  } catch (err) {
    if (cached && cached.data.length > 0) {
      return NextResponse.json(
        {
          pool,
          tf,
          candles: cached.data,
          source: cached.source,
          fetchedAt: new Date().toISOString(),
        },
        { headers: { "Cache-Control": CANDLES_CACHE_CONTROL } }
      );
    }
    return NextResponse.json(
      {
        pool,
        tf,
        candles: [] as TerminalCandle[],
        source: "fallback" as DataSource,
        error:
          err instanceof Error ? err.message : "Failed to fetch pool candles",
        fetchedAt: new Date().toISOString(),
      },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  }
}
