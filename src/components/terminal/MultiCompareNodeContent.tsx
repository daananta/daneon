"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  BarChart3,
  Minimize2,
  RefreshCw,
  X,
} from "lucide-react";
import type {
  MultiCompareItem,
  MultiCompareResponse,
} from "@/app/api/terminal/compare/route";
import { ProvenanceBadge } from "@/components/ui/ProvenanceBadge";
import {
  formatSignedPct,
  formatTokenPrice,
  formatUsdCompact,
} from "@/lib/format";
import { useLanguage } from "@/lib/i18n";

export interface MultiCompareNodeContentProps {
  symbols?: string[];
  preset?: "ai-meme" | "rwa" | "top";
  title?: string;
  onCollapseToCompact?: () => void;
  onDelete?: () => void;
}

interface CacheEntry {
  data: MultiCompareResponse;
  expiresAt: number;
}

interface LiveTickEntry {
  priceUsd: number;
  direction: "up" | "down" | "flat";
}

type CompareSortKey =
  | "symbol"
  | "priceUsd"
  | "priceChange24h"
  | "volume24hUsd"
  | "reserveUsd"
  | "volToTvl"
  | "rsi14"
  | "top10HolderPct";

export interface MultiCompareFetchParams {
  symbols?: string[];
  preset?: "ai-meme" | "rwa" | "top";
}

const MULTI_COMPARE_CACHE = new Map<string, CacheEntry>();
const MULTI_COMPARE_INFLIGHT = new Map<string, Promise<MultiCompareResponse>>();
const MULTI_COMPARE_TTL_MS = 30_000;
const LIVE_TICK_INTERVAL_MS = 2_500;

export function buildMultiCompareQuery(
  params: MultiCompareFetchParams
): string {
  const qs = new URLSearchParams();
  if (params.symbols && params.symbols.length > 0) {
    qs.set("symbols", params.symbols.join(","));
  } else if (params.preset) {
    qs.set("preset", params.preset);
  } else {
    qs.set("preset", "top");
  }
  return qs.toString();
}

export function getCachedMultiCompare(
  cacheKey: string
): MultiCompareResponse | null {
  const cached = MULTI_COMPARE_CACHE.get(cacheKey);
  return cached ? cached.data : null;
}

export function isCachedMultiCompareFresh(cacheKey: string): boolean {
  const cached = MULTI_COMPARE_CACHE.get(cacheKey);
  return Boolean(cached && cached.expiresAt > Date.now());
}

export async function fetchMultiCompareCached(
  params: MultiCompareFetchParams,
  options?: { force?: boolean }
): Promise<MultiCompareResponse | null> {
  const queryParams = buildMultiCompareQuery(params);
  if (!queryParams) return null;

  const cacheKey = queryParams;
  if (!options?.force) {
    const cached = MULTI_COMPARE_CACHE.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.data;
    }
    const inFlight = MULTI_COMPARE_INFLIGHT.get(cacheKey);
    if (inFlight) {
      return inFlight;
    }
  }

  const req = (async () => {
    const res = await fetch(`/api/terminal/compare?${queryParams}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = (await res.json()) as MultiCompareResponse;
    MULTI_COMPARE_CACHE.set(cacheKey, {
      data: json,
      expiresAt: Date.now() + MULTI_COMPARE_TTL_MS,
    });
    return json;
  })();

  MULTI_COMPARE_INFLIGHT.set(cacheKey, req);
  try {
    return await req;
  } finally {
    if (MULTI_COMPARE_INFLIGHT.get(cacheKey) === req) {
      MULTI_COMPARE_INFLIGHT.delete(cacheKey);
    }
  }
}

function rsiBadgeClass(rsi: number | null): string {
  if (rsi === null) {
    return "border-white/[0.08] bg-white/[0.04] text-zinc-400";
  }
  if (rsi >= 70) {
    return "border-rose-400/35 bg-rose-500/15 text-rose-300";
  }
  if (rsi <= 30) {
    return "border-emerald-400/35 bg-emerald-500/15 text-emerald-300";
  }
  return "border-white/[0.08] bg-white/[0.04] text-zinc-300";
}

function CompareMiniChartCard({
  item,
  liveTick,
}: {
  item: MultiCompareItem;
  liveTick?: LiveTickEntry;
}) {
  const { pool } = item;
  const livePrice = liveTick?.priceUsd ?? pool.priceUsd;
  const priceTone =
    liveTick?.direction === "up"
      ? "text-emerald-300"
      : liveTick?.direction === "down"
        ? "text-rose-300"
        : "text-zinc-100";

  const geom = useMemo(() => {
    const raw = item.candles.slice(-36);
    if (raw.length < 2) return null;
    const candles = raw.map((c, idx) =>
      idx === raw.length - 1 && livePrice > 0
        ? {
            ...c,
            close: livePrice,
            high: Math.max(c.high, livePrice),
            low: Math.min(c.low, livePrice),
          }
        : c
    );

    const width = 376;
    const height = 148;
    const padX = 6;
    const padTop = 8;
    const volHeight = 24;
    const chartBottom = height - volHeight - 6;
    const chartHeight = chartBottom - padTop;

    let minP = Infinity;
    let maxP = -Infinity;
    let maxV = 0;
    for (const c of candles) {
      if (c.low < minP) minP = c.low;
      if (c.high > maxP) maxP = c.high;
      if (c.volume > maxV) maxV = c.volume;
    }
    const span = maxP - minP || Math.abs(maxP) * 0.01 || 1;
    const stepX = (width - padX * 2) / candles.length;
    const bodyW = Math.max(3, Math.min(7.5, stepX * 0.62));
    const mapY = (p: number) =>
      chartBottom - ((p - minP) / span) * chartHeight;

    const bars = candles.map((c, idx) => {
      const cx = padX + idx * stepX + stepX / 2;
      const up = c.close >= c.open;
      const yOpen = mapY(c.open);
      const yClose = mapY(c.close);
      const volH = maxV > 0 ? Math.max(1.5, (c.volume / maxV) * volHeight) : 2;
      return {
        key: `${c.time}_${idx}`,
        cx,
        up,
        wickTop: mapY(c.high),
        wickBot: mapY(c.low),
        bodyTop: Math.min(yOpen, yClose),
        bodyH: Math.max(1.5, Math.abs(yClose - yOpen)),
        bodyW,
        volTop: height - 2 - volH,
        volH,
      };
    });

    const lastY = mapY(candles[candles.length - 1].close);
    return { width, height, bars, lastY };
  }, [item.candles, livePrice]);

  return (
    <div className="flex h-full flex-col justify-between overflow-hidden rounded-xl border border-white/[0.08] bg-[#0b0e16] p-2.5">
      {/* Card Header */}
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          {pool.baseImageUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={pool.baseImageUrl}
              alt={pool.baseSymbol}
              referrerPolicy="no-referrer"
              className="h-6 w-6 shrink-0 rounded-full border border-white/15 bg-[#090a0f] object-cover"
            />
          ) : (
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-sky-400/30 bg-sky-500/15 text-[10px] font-bold text-sky-300">
              {pool.baseSymbol.slice(0, 2).toUpperCase()}
            </span>
          )}
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="truncate text-xs font-semibold text-white">
                {pool.baseSymbol}/{pool.quoteSymbol}
              </span>
              <span className="truncate rounded border border-white/[0.08] bg-white/[0.04] px-1 py-0.2 text-[9px] text-zinc-400">
                {pool.dexName.split(" ")[0]}
              </span>
            </div>
            <div className="mt-0.5 flex items-center gap-1.5 font-mono text-[11px] tabular-nums">
              <span className={`font-semibold transition-colors ${priceTone}`}>
                {formatTokenPrice(livePrice)}
              </span>
              <span
                className={`rounded px-1 py-0.2 text-[9.5px] font-medium ${
                  pool.priceChange24h >= 0
                    ? "bg-emerald-500/15 text-emerald-400"
                    : "bg-rose-500/15 text-rose-400"
                }`}
              >
                {formatSignedPct(pool.priceChange24h)}
              </span>
            </div>
          </div>
        </div>

        <span
          className={`shrink-0 rounded-md border px-1.5 py-0.5 font-mono text-[10px] font-semibold tabular-nums ${rsiBadgeClass(item.rsi14)}`}
        >
          RSI {item.rsi14 !== null ? item.rsi14.toFixed(1) : "—"}
        </span>
      </div>

      {/* Inline Live SVG Candlestick + Volume Bars */}
      <div className="my-1.5 flex h-[152px] items-center justify-center rounded-lg border border-white/[0.05] bg-[#090a0f] px-1.5">
        {geom ? (
          <svg
            viewBox={`0 0 ${geom.width} ${geom.height}`}
            className="h-full w-full overflow-visible"
            aria-label={`${pool.baseSymbol} 15m chart`}
          >
            <line
              x1={4}
              x2={geom.width - 4}
              y1={geom.lastY}
              y2={geom.lastY}
              stroke="rgba(56,189,248,0.35)"
              strokeDasharray="3 3"
              strokeWidth="1"
            />
            {geom.bars.map((b) => (
              <rect
                key={`v_${b.key}`}
                x={b.cx - b.bodyW / 2}
                y={b.volTop}
                width={b.bodyW}
                height={b.volH}
                rx={1}
                fill={b.up ? "#34d399" : "#fb7185"}
                fillOpacity="0.22"
              />
            ))}
            {geom.bars.map((b) => (
              <g key={b.key}>
                <line
                  x1={b.cx}
                  x2={b.cx}
                  y1={b.wickTop}
                  y2={b.wickBot}
                  stroke={b.up ? "#34d399" : "#fb7185"}
                  strokeWidth="1.15"
                />
                <rect
                  x={b.cx - b.bodyW / 2}
                  y={b.bodyTop}
                  width={b.bodyW}
                  height={b.bodyH}
                  rx={1}
                  fill={b.up ? "#34d399" : "#fb7185"}
                />
              </g>
            ))}
          </svg>
        ) : (
          <span className="text-[11px] text-zinc-500">15m OHLCV</span>
        )}
      </div>

      {/* Compact Provenance Footer */}
      <div className="flex items-center justify-between gap-2 text-[10px] font-mono tabular-nums text-zinc-500">
        <span>
          Vol {formatUsdCompact(pool.volume24hUsd)} · TVL{" "}
          {formatUsdCompact(pool.reserveUsd)}
        </span>
        <div className="flex items-center gap-1">
          <ProvenanceBadge
            source="geckoterminal"
            href={item.provenance.geckoTerminalUrl}
            compact
          />
          <ProvenanceBadge
            source="solscan"
            href={item.provenance.solscanUrl}
            compact
          />
        </div>
      </div>
    </div>
  );
}

export function MultiCompareNodeContent({
  symbols,
  preset,
  title,
  onCollapseToCompact,
  onDelete,
}: MultiCompareNodeContentProps) {
  const { t } = useLanguage();
  const queryParams = useMemo(
    () => buildMultiCompareQuery({ symbols, preset }),
    [symbols, preset]
  );

  const cacheKey = queryParams;
  const [refreshTick, setRefreshTick] = useState(0);
  const [fetchedByKey, setFetchedByKey] = useState<
    Record<string, MultiCompareResponse>
  >({});
  const [loadingKey, setLoadingKey] = useState<string | null>(null);
  const [errorByKey, setErrorByKey] = useState<Record<string, string>>({});
  const [liveTicks, setLiveTicks] = useState<Record<string, LiveTickEntry>>({});
  const [sortKey, setSortKey] = useState<CompareSortKey>("volume24hUsd");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");
  const tickInFlightRef = useRef(false);

  useEffect(() => {
    if (refreshTick === 0 && isCachedMultiCompareFresh(cacheKey)) {
      return;
    }

    let cancelled = false;
    const load = async () => {
      setLoadingKey(cacheKey);
      try {
        const json = await fetchMultiCompareCached(
          { symbols, preset },
          { force: refreshTick > 0 }
        );
        if (cancelled || !json) return;
        setFetchedByKey((prev) => ({ ...prev, [cacheKey]: json }));
        setErrorByKey((prev) => {
          if (!(cacheKey in prev)) return prev;
          const next = { ...prev };
          delete next[cacheKey];
          return next;
        });
      } catch (err) {
        if (cancelled) return;
        setErrorByKey((prev) => ({
          ...prev,
          [cacheKey]: err instanceof Error ? err.message : "Failed to load",
        }));
      } finally {
        if (!cancelled) {
          setLoadingKey((cur) => (cur === cacheKey ? null : cur));
        }
      }
    };

    void load();
    return () => {
      cancelled = true;
    };
  }, [symbols, preset, cacheKey, refreshTick]);

  const data = useMemo<MultiCompareResponse | null>(() => {
    if (fetchedByKey[cacheKey]) return fetchedByKey[cacheKey];
    return getCachedMultiCompare(cacheKey);
  }, [fetchedByKey, cacheKey]);

  const topThreeItems = useMemo(
    () => (data?.items ?? []).slice(0, 3),
    [data]
  );

  // Live 2.5s ticking prices across all 3 side-by-side mini charts
  useEffect(() => {
    if (topThreeItems.length === 0) return;
    let active = true;

    const poll = async () => {
      if (!active || tickInFlightRef.current) return;
      if (
        typeof document !== "undefined" &&
        document.visibilityState === "hidden"
      ) {
        return;
      }
      tickInFlightRef.current = true;
      try {
        const results = await Promise.all(
          topThreeItems.map(async (item) => {
            const qs = new URLSearchParams({
              pool: item.pool.address,
              mint: item.pool.baseMint,
              symbol: item.pool.baseSymbol,
            });
            try {
              const res = await fetch(`/api/terminal/tick?${qs.toString()}`);
              if (!res.ok) return null;
              const tick = (await res.json()) as {
                priceUsd?: number;
                direction?: "up" | "down" | "flat";
              };
              if (
                typeof tick.priceUsd === "number" &&
                Number.isFinite(tick.priceUsd) &&
                tick.priceUsd > 0
              ) {
                return {
                  addr: item.pool.address,
                  priceUsd: tick.priceUsd,
                  direction: tick.direction ?? "flat",
                };
              }
              return null;
            } catch {
              return null;
            }
          })
        );
        if (!active) return;
        setLiveTicks((prev) => {
          let changed = false;
          const next = { ...prev };
          for (const r of results) {
            if (!r) continue;
            const cur = prev[r.addr];
            if (
              !cur ||
              cur.priceUsd !== r.priceUsd ||
              cur.direction !== r.direction
            ) {
              next[r.addr] = {
                priceUsd: r.priceUsd,
                direction: r.direction,
              };
              changed = true;
            }
          }
          return changed ? next : prev;
        });
      } finally {
        tickInFlightRef.current = false;
      }
    };

    const timer = window.setInterval(() => {
      void poll();
    }, LIVE_TICK_INTERVAL_MS);

    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [topThreeItems]);

  const sortedItems = useMemo(() => {
    const list = [...(data?.items ?? [])];
    const dir = sortDir === "asc" ? 1 : -1;
    list.sort((a, b) => {
      if (sortKey === "symbol") {
        return a.pool.baseSymbol.localeCompare(b.pool.baseSymbol) * dir;
      }
      const getVal = (it: MultiCompareItem): number => {
        switch (sortKey) {
          case "priceUsd":
            return liveTicks[it.pool.address]?.priceUsd ?? it.pool.priceUsd;
          case "priceChange24h":
            return it.pool.priceChange24h;
          case "volume24hUsd":
            return it.pool.volume24hUsd;
          case "reserveUsd":
            return it.pool.reserveUsd;
          case "volToTvl":
            return it.volToTvl;
          case "rsi14":
            return it.rsi14 ?? -1;
          case "top10HolderPct":
            return it.top10HolderPct ?? 999;
        }
      };
      return (getVal(a) - getVal(b)) * dir;
    });
    return list;
  }, [data, liveTicks, sortKey, sortDir]);

  // Compute #1 leader per metric for subtle emerald highlight
  const leaders = useMemo(() => {
    const items = data?.items ?? [];
    if (items.length < 2) {
      return {
        bestChange: null as string | null,
        bestVol: null as string | null,
        bestTvl: null as string | null,
        bestVolToTvl: null as string | null,
        bestTop10: null as string | null,
      };
    }
    const maxBy = (fn: (i: MultiCompareItem) => number) =>
      items.reduce((best, cur) => (fn(cur) > fn(best) ? cur : best)).pool.address;
    const validTop10 = items.filter((i) => i.top10HolderPct !== null);
    const minTop10 =
      validTop10.length > 0
        ? validTop10.reduce((best, cur) =>
            (cur.top10HolderPct ?? 999) < (best.top10HolderPct ?? 999)
              ? cur
              : best
          ).pool.address
        : null;
    return {
      bestChange: maxBy((i) => i.pool.priceChange24h),
      bestVol: maxBy((i) => i.pool.volume24hUsd),
      bestTvl: maxBy((i) => i.pool.reserveUsd),
      bestVolToTvl: maxBy((i) => i.volToTvl),
      bestTop10: minTop10,
    };
  }, [data]);

  const handleSort = (key: CompareSortKey) => {
    if (sortKey === key) {
      setSortDir((d) => (d === "desc" ? "asc" : "desc"));
    } else {
      setSortKey(key);
      setSortDir(key === "symbol" || key === "top10HolderPct" ? "asc" : "desc");
    }
  };

  const isLoading = loadingKey === cacheKey;
  const errorMsg = !data ? errorByKey[cacheKey] ?? null : null;
  const headerTitle =
    title || data?.title || t("So sánh thị trường Solana", "Solana Multi-Token Compare");

  const renderSortIcon = (key: CompareSortKey) => {
    if (sortKey !== key) return null;
    return sortDir === "desc" ? (
      <ArrowDown className="ml-0.5 inline h-2.5 w-2.5 text-sky-400" />
    ) : (
      <ArrowUp className="ml-0.5 inline h-2.5 w-2.5 text-sky-400" />
    );
  };

  return (
    <div
      data-multi-compare-node={cacheKey}
      className="flex h-full w-full flex-col overflow-hidden bg-transparent text-zinc-100"
    >
      {/* Top Draggable Header Bar (Single crisp row, icon-only controls) */}
      <div className="flex h-[50px] shrink-0 cursor-grab items-center justify-between gap-3 border-b border-white/[0.08] bg-[#161b29] px-4 active:cursor-grabbing">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border border-amber-400/35 bg-amber-500/15 text-amber-300">
            <BarChart3 className="h-3.5 w-3.5" />
          </span>
          <h3 className="truncate text-sm font-semibold tracking-tight text-white">
            {headerTitle}
          </h3>
          <div className="flex shrink-0 items-center gap-1">
            <ProvenanceBadge
              source="coingecko"
              href="https://www.coingecko.com/en/chains/solana"
            />
            <ProvenanceBadge source="solana-rpc" />
          </div>
        </div>

        <div className="nodrag nopan flex shrink-0 items-center gap-1">
          <button
            type="button"
            title={t("Tải lại", "Refresh")}
            aria-label={t("Tải lại", "Refresh")}
            onClick={(e) => {
              e.stopPropagation();
              MULTI_COMPARE_CACHE.delete(cacheKey);
              setRefreshTick((v) => v + 1);
            }}
            className="flex h-7 w-7 items-center justify-center rounded-lg border border-white/[0.08] bg-white/[0.04] text-zinc-300 transition-colors hover:bg-white/[0.1] hover:text-white"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? "animate-spin" : ""}`} />
          </button>
          {onCollapseToCompact && (
            <button
              type="button"
              title={t("Thu gọn", "Collapse")}
              aria-label={t("Thu gọn", "Collapse")}
              data-collapse-expanded-node="multi-compare"
              onClick={(e) => {
                e.stopPropagation();
                onCollapseToCompact();
              }}
              className="flex h-7 w-7 items-center justify-center rounded-lg border border-white/[0.08] bg-white/[0.04] text-zinc-300 transition-colors hover:bg-white/[0.1] hover:text-white"
            >
              <Minimize2 className="h-3.5 w-3.5" />
            </button>
          )}
          {onDelete && (
            <button
              type="button"
              title={t("Xóa", "Remove")}
              aria-label={t("Xóa", "Remove")}
              onClick={(e) => {
                e.stopPropagation();
                onDelete();
              }}
              className="flex h-7 w-7 items-center justify-center rounded-lg border border-white/[0.06] text-zinc-500 transition-colors hover:border-rose-500/30 hover:bg-rose-500/10 hover:text-rose-300"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Main Zero-Scroll Body: Top 3 Live Candlestick Charts + Bottom Sortable Matrix */}
      {!data ? (
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden p-3">
          {errorMsg ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 text-xs text-rose-300">
              <span>{errorMsg}</span>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setRefreshTick((v) => v + 1);
                }}
                className="nodrag nopan rounded-lg border border-white/[0.1] bg-white/[0.05] px-3 py-1 text-zinc-200 hover:bg-white/[0.1]"
              >
                {t("Thử lại", "Retry")}
              </button>
            </div>
          ) : (
            <>
              <div className="grid h-[272px] shrink-0 grid-cols-3 gap-2.5">
                {[1, 2, 3].map((k) => (
                  <div
                    key={k}
                    className="animate-pulse rounded-xl border border-white/[0.06] bg-white/[0.03]"
                  />
                ))}
              </div>
              <div className="min-h-0 flex-1 animate-pulse rounded-xl border border-white/[0.06] bg-white/[0.03]" />
            </>
          )}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden p-3">
          {/* Top Half: 3 Side-by-Side Live Mini Candlestick Charts */}
          <div className="grid h-[272px] shrink-0 grid-cols-3 gap-2.5">
            {topThreeItems.map((item) => (
              <CompareMiniChartCard
                key={item.pool.address}
                item={item}
                liveTick={liveTicks[item.pool.address]}
              />
            ))}
          </div>

          {/* Bottom Half: Dense Sortable Comparison Grid with Per-Row Provenance */}
          <div className="min-h-0 flex-1 overflow-hidden rounded-xl border border-white/[0.08] bg-[#0b0e16]">
            <table className="w-full border-collapse text-left font-mono text-[11.5px] tabular-nums">
              <thead className="border-b border-white/[0.08] bg-[#121726] font-sans text-[10px] uppercase tracking-wider text-zinc-500">
                <tr>
                  <th className="px-3 py-2.5 font-medium">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleSort("symbol");
                      }}
                      className="nodrag nopan hover:text-zinc-200"
                    >
                      {t("Mã", "Token")}
                      {renderSortIcon("symbol")}
                    </button>
                  </th>
                  <th className="px-2.5 py-2.5 text-right font-medium">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleSort("priceUsd");
                      }}
                      className="nodrag nopan hover:text-zinc-200"
                    >
                      {t("Giá", "Price")}
                      {renderSortIcon("priceUsd")}
                    </button>
                  </th>
                  <th className="px-2.5 py-2.5 text-right font-medium">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleSort("priceChange24h");
                      }}
                      className="nodrag nopan hover:text-zinc-200"
                    >
                      24h
                      {renderSortIcon("priceChange24h")}
                    </button>
                  </th>
                  <th className="px-2.5 py-2.5 text-right font-medium">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleSort("volume24hUsd");
                      }}
                      className="nodrag nopan hover:text-zinc-200"
                    >
                      {t("KL 24h", "24h Vol")}
                      {renderSortIcon("volume24hUsd")}
                    </button>
                  </th>
                  <th className="px-2.5 py-2.5 text-right font-medium">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleSort("reserveUsd");
                      }}
                      className="nodrag nopan hover:text-zinc-200"
                    >
                      TVL
                      {renderSortIcon("reserveUsd")}
                    </button>
                  </th>
                  <th className="px-2.5 py-2.5 text-right font-medium">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleSort("volToTvl");
                      }}
                      className="nodrag nopan hover:text-zinc-200"
                    >
                      {t("KL/TVL", "Vol/TVL")}
                      {renderSortIcon("volToTvl")}
                    </button>
                  </th>
                  <th className="px-2.5 py-2.5 text-right font-medium">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleSort("rsi14");
                      }}
                      className="nodrag nopan hover:text-zinc-200"
                    >
                      RSI-14
                      {renderSortIcon("rsi14")}
                    </button>
                  </th>
                  <th className="px-2.5 py-2.5 text-right font-medium">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleSort("top10HolderPct");
                      }}
                      className="nodrag nopan hover:text-zinc-200"
                    >
                      Top 10
                      {renderSortIcon("top10HolderPct")}
                    </button>
                  </th>
                  <th className="px-2.5 py-2.5 text-center font-medium">
                    {t("Chuẩn", "Std")}
                  </th>
                  <th className="px-3 py-2.5 text-right font-medium">
                    {t("Nguồn", "Sources")}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.05]">
                {sortedItems.slice(0, 4).map((item) => {
                  const addr = item.pool.address;
                  const live = liveTicks[addr];
                  const spot = live?.priceUsd ?? item.pool.priceUsd;
                  return (
                    <tr
                      key={addr}
                      className="transition-colors hover:bg-white/[0.025]"
                    >
                      <td className="px-3 py-3">
                        <div className="flex items-center gap-2">
                          {item.pool.baseImageUrl ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={item.pool.baseImageUrl}
                              alt={item.pool.baseSymbol}
                              referrerPolicy="no-referrer"
                              className="h-5 w-5 shrink-0 rounded-full border border-white/10 object-cover"
                            />
                          ) : (
                            <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-white/[0.06] text-[9px] font-bold text-zinc-300">
                              {item.pool.baseSymbol.slice(0, 2)}
                            </span>
                          )}
                          <span className="font-sans text-xs font-semibold text-zinc-100">
                            {item.pool.baseSymbol}/{item.pool.quoteSymbol}
                          </span>
                          <span className="rounded border border-white/[0.07] bg-white/[0.03] px-1 py-0.2 font-sans text-[9px] text-zinc-500">
                            {item.pool.dexName.split(" ")[0]}
                          </span>
                        </div>
                      </td>
                      <td className="px-2.5 py-3 text-right font-semibold text-zinc-100">
                        {formatTokenPrice(spot)}
                      </td>
                      <td
                        className={`px-2.5 py-3 text-right font-semibold ${
                          leaders.bestChange === addr
                            ? "bg-emerald-500/[0.07] text-emerald-300"
                            : item.pool.priceChange24h >= 0
                              ? "text-emerald-400"
                              : "text-rose-400"
                        }`}
                      >
                        {formatSignedPct(item.pool.priceChange24h)}
                      </td>
                      <td
                        className={`px-2.5 py-3 text-right ${
                          leaders.bestVol === addr
                            ? "bg-emerald-500/[0.07] font-semibold text-emerald-300"
                            : "text-zinc-200"
                        }`}
                      >
                        {formatUsdCompact(item.pool.volume24hUsd)}
                      </td>
                      <td
                        className={`px-2.5 py-3 text-right ${
                          leaders.bestTvl === addr
                            ? "bg-emerald-500/[0.07] font-semibold text-emerald-300"
                            : "text-zinc-200"
                        }`}
                      >
                        {formatUsdCompact(item.pool.reserveUsd)}
                      </td>
                      <td
                        className={`px-2.5 py-3 text-right ${
                          leaders.bestVolToTvl === addr
                            ? "bg-emerald-500/[0.07] font-semibold text-emerald-300"
                            : "text-zinc-300"
                        }`}
                      >
                        {item.volToTvl.toFixed(2)}×
                      </td>
                      <td className="px-2.5 py-3 text-right">
                        <span
                          className={`inline-block rounded border px-1.5 py-0.5 text-[10px] font-semibold ${rsiBadgeClass(item.rsi14)}`}
                        >
                          {item.rsi14 !== null ? item.rsi14.toFixed(1) : "—"}
                        </span>
                      </td>
                      <td
                        className={`px-2.5 py-3 text-right ${
                          leaders.bestTop10 === addr
                            ? "bg-emerald-500/[0.07] font-semibold text-emerald-300"
                            : "text-zinc-300"
                        }`}
                      >
                        {item.top10HolderPct !== null
                          ? `${item.top10HolderPct.toFixed(1)}%`
                          : "—"}
                      </td>
                      <td className="px-2.5 py-3 text-center">
                        <span
                          className={`rounded border px-1.5 py-0.5 font-sans text-[9.5px] font-medium ${
                            item.tokenProgram === "token-2022"
                              ? "border-amber-400/35 bg-amber-500/12 text-amber-300"
                              : "border-white/[0.08] bg-white/[0.04] text-zinc-400"
                          }`}
                        >
                          {item.tokenProgram === "token-2022"
                            ? "T-2022"
                            : item.tokenProgram === "spl-token"
                              ? "SPL"
                              : "—"}
                        </span>
                      </td>
                      <td className="px-3 py-3 text-right">
                        <div className="flex items-center justify-end gap-1">
                          <ProvenanceBadge
                            source="coingecko"
                            href={item.provenance.coingeckoUrl}
                            compact
                          />
                          <ProvenanceBadge
                            source="geckoterminal"
                            href={item.provenance.geckoTerminalUrl}
                            compact
                          />
                          <ProvenanceBadge
                            source="solscan"
                            href={item.provenance.solscanUrl}
                            compact
                          />
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

export default MultiCompareNodeContent;
