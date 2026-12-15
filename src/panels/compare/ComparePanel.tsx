"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, BarChart3, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import type {
  MultiCompareItem,
  MultiCompareResponse,
} from "@/app/api/terminal/compare/route";
import { PanelState } from "@/components/ui/PanelState";
import {
  ProvenancePopover,
  type ProvenancePopoverSource,
} from "@/components/ui/ProvenancePopover";
import { UiTooltip } from "@/components/ui/Tooltip";
import { parseServerClock, resolveServerTimestamp } from "@/lib/clock-skew";
import {
  formatSignedPct,
  formatTokenPrice,
  formatUsdCompact,
} from "@/lib/format";
import { useLanguage } from "@/lib/i18n";
import { useLiveMintTick } from "@/lib/live-tick-hub";

export interface MultiCompareFetchParams {
  symbols?: string[];
  preset?: "ai-meme" | "rwa" | "top";
}

interface MultiCompareCacheEntry {
  data: MultiCompareResponse;
  originAt: number;
  expiresAt: number;
}

const MULTI_COMPARE_CACHE = new Map<string, MultiCompareCacheEntry>();
const MULTI_COMPARE_INFLIGHT = new Map<
  string,
  { seq: number; promise: Promise<MultiCompareResponse> }
>();
const MULTI_COMPARE_LATEST_SEQ = new Map<string, number>();
const MULTI_COMPARE_APPLIED_SEQ = new Map<string, number>();
const MULTI_COMPARE_APPLIED_DATA = new Map<string, MultiCompareResponse>();
const MULTI_COMPARE_ORIGIN_AT = new WeakMap<MultiCompareResponse, number>();
const MULTI_COMPARE_TTL_MS = 30_000;
const MAX_MULTI_COMPARE_TRACKED = 64;

function rememberAppliedMultiCompare(
  cacheKey: string,
  data: MultiCompareResponse
): void {
  if (
    !MULTI_COMPARE_APPLIED_DATA.has(cacheKey) &&
    MULTI_COMPARE_APPLIED_DATA.size >= MAX_MULTI_COMPARE_TRACKED
  ) {
    const oldest = MULTI_COMPARE_APPLIED_DATA.keys().next().value;
    if (oldest !== undefined) MULTI_COMPARE_APPLIED_DATA.delete(oldest);
  }
  MULTI_COMPARE_APPLIED_DATA.set(cacheKey, data);
}

function resolveCompareOriginAt(
  fetchedAt: string | undefined,
  res: Response,
  clientReceivedAt: number
): number | null {
  const clock = parseServerClock(res);
  if (clock.invalidAge) return null;
  if (!fetchedAt) {
    return clientReceivedAt - clock.proxyAgeMs;
  }
  const rawMs = Date.parse(fetchedAt);
  if (!Number.isFinite(rawMs) || rawMs <= 0) return null;
  const resolved = resolveServerTimestamp(rawMs, clock, clientReceivedAt, {
    allowFastClient: true,
  });
  return resolved.ok ? resolved.observedAt : null;
}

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
): MultiCompareResponse | undefined {
  const cached = MULTI_COMPARE_CACHE.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.data;
  if (cached) MULTI_COMPARE_CACHE.delete(cacheKey);
  return undefined;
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
    if (cached) MULTI_COMPARE_CACHE.delete(cacheKey);
    const inFlight = MULTI_COMPARE_INFLIGHT.get(cacheKey);
    if (inFlight) {
      return inFlight.promise;
    }
  }

  const seq = (MULTI_COMPARE_LATEST_SEQ.get(cacheKey) ?? 0) + 1;
  MULTI_COMPARE_LATEST_SEQ.set(cacheKey, seq);

  const req = (async () => {
    const res = await fetch(
      `/api/terminal/compare?${queryParams}`,
      options?.force ? { cache: "no-store" } : undefined
    );
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = (await res.json()) as MultiCompareResponse;
    const clientReceivedAt = Date.now();
    const originAt = resolveCompareOriginAt(
      json.fetchedAt,
      res,
      clientReceivedAt
    );
    if (originAt !== null) {
      MULTI_COMPARE_ORIGIN_AT.set(json, originAt);
    }

    const appliedSeq = MULTI_COMPARE_APPLIED_SEQ.get(cacheKey) ?? 0;
    if (seq < appliedSeq) {
      return MULTI_COMPARE_APPLIED_DATA.get(cacheKey) ?? json;
    }

    MULTI_COMPARE_APPLIED_SEQ.set(cacheKey, seq);
    rememberAppliedMultiCompare(cacheKey, json);
    const expiresAt = originAt !== null ? originAt + MULTI_COMPARE_TTL_MS : 0;
    if (json.source !== "fallback" && expiresAt > clientReceivedAt) {
      MULTI_COMPARE_CACHE.set(cacheKey, {
        data: json,
        originAt: originAt!,
        expiresAt,
      });
    } else {
      MULTI_COMPARE_CACHE.delete(cacheKey);
    }
    return json;
  })();

  MULTI_COMPARE_INFLIGHT.set(cacheKey, { seq, promise: req });
  try {
    return await req;
  } finally {
    if (MULTI_COMPARE_INFLIGHT.get(cacheKey)?.promise === req) {
      MULTI_COMPARE_INFLIGHT.delete(cacheKey);
    }
  }
}

export interface ComparePanelProps {
  symbols?: string[];
  preset?: "ai-meme" | "rwa" | "top";
  title?: string;
  mode: "dock" | "board";
  headerActions?: React.ReactNode;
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

function rsiBadgeClass(rsi: number | null): string {
  if (rsi === null) {
    return "border-border bg-surface-2 text-zinc-400";
  }
  if (rsi >= 70) {
    return "border-amber-400/35 bg-amber-400/10 text-amber-300";
  }
  if (rsi <= 30) {
    return "border-accent/35 bg-accent/10 text-accent";
  }
  return "border-border bg-surface-2 text-zinc-200";
}

function CompareMiniChartCard({
  item,
  livePriceUsd,
  liveDirection,
}: {
  item: MultiCompareItem;
  livePriceUsd: number | null;
  liveDirection?: "up" | "down" | "flat";
}) {
  const { t } = useLanguage();
  const { pool } = item;
  const livePrice = livePriceUsd ?? pool.priceUsd;
  const priceTone =
    liveDirection === "up"
      ? "text-up"
      : liveDirection === "down"
        ? "text-down"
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

    const width = 360;
    const height = 104;
    const padX = 8;
    const padY = 8;
    let minP = Infinity;
    let maxP = -Infinity;
    for (const c of candles) {
      if (c.low < minP) minP = c.low;
      if (c.high > maxP) maxP = c.high;
    }
    const span = maxP - minP || Math.abs(maxP) * 0.01 || 1;
    const stepX = (width - padX * 2) / candles.length;
    const bodyW = Math.max(2.5, Math.min(6, stepX * 0.62));
    const mapY = (p: number) =>
      height - padY - ((p - minP) / span) * (height - padY * 2);

    const bars = candles.map((c, idx) => {
      const cx = padX + idx * stepX + stepX / 2;
      const up = c.close >= c.open;
      const yOpen = mapY(c.open);
      const yClose = mapY(c.close);
      return {
        key: `${c.time}_${idx}`,
        cx,
        up,
        wickTop: mapY(c.high),
        wickBot: mapY(c.low),
        bodyTop: Math.min(yOpen, yClose),
        bodyH: Math.max(1.5, Math.abs(yClose - yOpen)),
        bodyW,
      };
    });

    const linePts = candles
      .map(
        (c, idx) =>
          `${(padX + idx * stepX + stepX / 2).toFixed(1)},${mapY(c.close).toFixed(1)}`
      )
      .join(" ");
    const firstX = (padX + stepX / 2).toFixed(1);
    const lastX = (padX + (candles.length - 1) * stepX + stepX / 2).toFixed(1);
    const baseY = (height - padY).toFixed(1);
    const areaPath = `M ${firstX},${baseY} L ${linePts} L ${lastX},${baseY} Z`;
    const isPositive = candles[candles.length - 1].close >= candles[0].open;

    return { width, height, bars, areaPath, isPositive };
  }, [item.candles, livePrice]);

  return (
    <div className="flex flex-col justify-between rounded-[var(--radius-panel)] border border-border bg-surface-0 p-2.5">
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          {pool.baseImageUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={pool.baseImageUrl}
              alt={pool.baseSymbol}
              referrerPolicy="no-referrer"
              className="h-6 w-6 shrink-0 rounded-full border border-white/15 bg-zinc-200/15 object-cover"
            />
          ) : (
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-border bg-surface-2 font-mono text-[11px] font-bold text-zinc-200">
              {pool.baseSymbol.slice(0, 2)}
            </span>
          )}
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="truncate text-xs font-semibold text-zinc-100">
                {pool.baseSymbol}/{pool.quoteSymbol}
              </span>
              <span className="shrink-0 rounded-[var(--radius-control)] border border-border bg-surface-2 px-1.5 py-0.5 text-[11px] text-zinc-400">
                {pool.dexName.split(" ")[0]}
              </span>
            </div>
            <div className="mt-0.5 flex items-center gap-1.5 font-mono text-[11px] tabular-nums">
              <span className={`font-semibold transition-colors ${priceTone}`}>
                {formatTokenPrice(livePrice)}
              </span>
              <span
                className={`font-semibold ${
                  pool.priceChange24h == null ? "text-zinc-400" : pool.priceChange24h >= 0 ? "text-up" : "text-down"
                }`}
              >
                {formatSignedPct(pool.priceChange24h)}
              </span>
            </div>
          </div>
        </div>

        <span
          className={`shrink-0 rounded-[var(--radius-control)] border px-1.5 py-0.5 font-mono text-[11px] font-semibold tabular-nums ${rsiBadgeClass(item.rsi14)}`}
        >
          RSI {item.rsi14 !== null ? item.rsi14.toFixed(1) : "—"}
        </span>
      </div>

      <div className="my-1.5 flex h-[96px] w-full items-center justify-center">
        {geom ? (
          <svg
            viewBox={`0 0 ${geom.width} ${geom.height}`}
            className="h-full w-full overflow-visible"
            role="img"
            aria-label={t(
              `Biểu đồ 15m ${pool.baseSymbol}`,
              `${pool.baseSymbol} 15m chart`
            )}
          >
            <path
              d={geom.areaPath}
              fill={geom.isPositive ? "#34d399" : "#f87171"}
              fillOpacity="0.1"
            />
            {geom.bars.map((b) => (
              <g key={b.key}>
                <line
                  x1={b.cx}
                  x2={b.cx}
                  y1={b.wickTop}
                  y2={b.wickBot}
                  stroke={b.up ? "#34d399" : "#f87171"}
                  strokeWidth="1.15"
                />
                <rect
                  x={b.cx - b.bodyW / 2}
                  y={b.bodyTop}
                  width={b.bodyW}
                  height={b.bodyH}
                  rx={1}
                  fill={b.up ? "#34d399" : "#f87171"}
                />
              </g>
            ))}
          </svg>
        ) : (
          <span className="text-[11px] text-zinc-400">15m OHLCV</span>
        )}
      </div>

      <div className="flex items-center justify-between gap-2 border-t border-border pt-1.5 font-mono text-[11px] tabular-nums text-zinc-400">
        <span>
          {t("KL 24h", "24h Vol")} {formatUsdCompact(pool.volume24hUsd)}
        </span>
        <span>TVL {formatUsdCompact(pool.reserveUsd)}</span>
      </div>
    </div>
  );
}

export function ComparePanel({
  symbols,
  preset,
  title,
  mode,
  headerActions,
}: ComparePanelProps) {
  const { t, tk } = useLanguage();
  void title;
  const symbolsKey = symbols && symbols.length > 0 ? symbols.join(",") : "";
  const hasCustomSymbols = Boolean(symbolsKey);
  const [selectedPreset, setSelectedPreset] = useState<
    "top" | "rwa" | "ai-meme" | null
  >(null);
  const activePreset = selectedPreset ?? preset ?? "top";
  const cacheKey = useMemo(() => {
    const list =
      !selectedPreset && symbolsKey ? symbolsKey.split(",") : undefined;
    return buildMultiCompareQuery({ symbols: list, preset: activePreset });
  }, [selectedPreset, symbolsKey, activePreset]);

  const queryClient = useQueryClient();
  const [sortKey, setSortKey] = useState<CompareSortKey>("volume24hUsd");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");
  const lastErrorRef = useRef<string | null>(null);

  const {
    data: queryData,
    isLoading,
    isFetching,
    isError,
    error,
    dataUpdatedAt,
  } = useQuery<MultiCompareResponse | null, Error>({
    queryKey: ["multi-compare", cacheKey],
    queryFn: () => {
      const list =
        !selectedPreset && symbolsKey ? symbolsKey.split(",") : undefined;
      return fetchMultiCompareCached(
        { symbols: list, preset: activePreset },
        { force: false }
      );
    },
    enabled: Boolean(cacheKey),
    staleTime: (query) => {
      const d = query.state.data;
      if (!d || d.source === "fallback") return 0;
      const origin = MULTI_COMPARE_ORIGIN_AT.get(d);
      const base = origin !== undefined ? origin : query.state.dataUpdatedAt;
      return Math.max(0, base + MULTI_COMPARE_TTL_MS - query.state.dataUpdatedAt);
    },
    retry: 1,
    initialData: () => (cacheKey ? getCachedMultiCompare(cacheKey) : undefined),
    initialDataUpdatedAt: () => {
      const cached = cacheKey ? MULTI_COMPARE_CACHE.get(cacheKey) : undefined;
      return cached && cached.expiresAt > Date.now()
        ? cached.originAt
        : undefined;
    },
  });

  useEffect(() => {
    if (!isError || !error) {
      lastErrorRef.current = null;
      return;
    }
    const sig = `${cacheKey}:${error.message}`;
    if (lastErrorRef.current === sig) return;
    lastErrorRef.current = sig;
    toast.error(`${tk("apiError")}: ${error.message}`);
  }, [isError, error, cacheKey, tk]);

  const data = queryData ?? null;
  const rawItems = useMemo(() => data?.items ?? [], [data]);
  const topThreeItems = useMemo(() => rawItems.slice(0, 3), [rawItems]);

  // Centralized ref-counted live tick subscriptions (zero standalone setInterval!)
  const tick0 = useLiveMintTick(rawItems[0]?.pool.baseMint ?? null);
  const tick1 = useLiveMintTick(rawItems[1]?.pool.baseMint ?? null);
  const tick2 = useLiveMintTick(rawItems[2]?.pool.baseMint ?? null);
  const tick3 = useLiveMintTick(rawItems[3]?.pool.baseMint ?? null);
  const tick4 = useLiveMintTick(rawItems[4]?.pool.baseMint ?? null);
  const tick5 = useLiveMintTick(rawItems[5]?.pool.baseMint ?? null);

  const liveTicksByMint = useMemo(() => {
    const map = new Map<
      string,
      { priceUsd: number | null; direction?: "up" | "down" | "flat" }
    >();
    const entries = [
      [rawItems[0]?.pool.baseMint, tick0],
      [rawItems[1]?.pool.baseMint, tick1],
      [rawItems[2]?.pool.baseMint, tick2],
      [rawItems[3]?.pool.baseMint, tick3],
      [rawItems[4]?.pool.baseMint, tick4],
      [rawItems[5]?.pool.baseMint, tick5],
    ] as const;
    for (const [mint, st] of entries) {
      if (mint && st.priceUsd !== null) {
        map.set(mint, { priceUsd: st.priceUsd, direction: st.direction });
      }
    }
    return map;
  }, [rawItems, tick0, tick1, tick2, tick3, tick4, tick5]);

  const sortedItems = useMemo(() => {
    const list = [...rawItems];
    const dir = sortDir === "asc" ? 1 : -1;
    list.sort((a, b) => {
      if (sortKey === "symbol") {
        return a.pool.baseSymbol.localeCompare(b.pool.baseSymbol) * dir;
      }
      const getVal = (it: MultiCompareItem): number | null => {
        switch (sortKey) {
          case "priceUsd":
            return (
              liveTicksByMint.get(it.pool.baseMint)?.priceUsd ??
              it.pool.priceUsd
            );
          case "priceChange24h":
            return it.pool.priceChange24h;
          case "volume24hUsd":
            return it.pool.volume24hUsd;
          case "reserveUsd":
            return it.pool.reserveUsd;
          case "volToTvl":
            return it.volToTvl;
          case "rsi14":
            return it.rsi14;
          case "top10HolderPct":
            return it.top10HolderPct;
        }
      };
      const va = getVal(a);
      const vb = getVal(b);
      if (va === null && vb === null) return 0;
      if (va === null) return 1;
      if (vb === null) return -1;
      return (va - vb) * dir;
    });
    return list;
  }, [rawItems, liveTicksByMint, sortKey, sortDir]);

  const leaders = useMemo(() => {
    if (rawItems.length < 2) {
      return {
        bestChange: null as string | null,
        bestVol: null as string | null,
        bestTvl: null as string | null,
        bestVolToTvl: null as string | null,
        bestTop10: null as string | null,
      };
    }
    const maxBy = (fn: (i: MultiCompareItem) => number | null) => {
      const valid = rawItems.filter((i) => fn(i) != null);
      return valid.length
        ? valid.reduce((best, cur) => fn(cur)! > fn(best)! ? cur : best).pool.address
        : null;
    };
    const validTop10 = rawItems.filter((i) => i.top10HolderPct !== null);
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
  }, [rawItems]);

  const isFallbackSource =
    (data as (MultiCompareResponse & { source?: string }) | undefined)
      ?.source === "fallback";

  const provenanceSources = useMemo<ProvenancePopoverSource[]>(() => {
    if (isFallbackSource) {
      const fallbackSources: ProvenancePopoverSource[] = [
        {
          label: t("Dữ liệu dự phòng", "Offline Snapshot"),
          href: "",
          detail: t(
            "Ảnh chụp dự phòng khi nguồn trực tiếp tạm gián đoạn",
            "Offline snapshot while live market feed is unavailable"
          ),
        },
      ];
      for (const item of rawItems.slice(0, 4)) {
        fallbackSources.push({
          label: `${item.pool.baseSymbol} · Solscan`,
          href: item.provenance.solscanUrl,
          detail: t("Ảnh chụp dự phòng", "Offline snapshot"),
        });
      }
      return fallbackSources;
    }

    const sources: ProvenancePopoverSource[] = [
      {
        label: "CoinGecko Solana",
        href: "https://www.coingecko.com/en/chains/solana",
        detail: t("Giá, thanh khoản & khối lượng 24h", "Spot, TVL & 24h volume"),
      },
    ];
    for (const item of rawItems.slice(0, 4)) {
      sources.push({
        label: `${item.pool.baseSymbol} · Solscan`,
        href: item.provenance.solscanUrl,
        detail: `GeckoTerminal & Solana RPC`,
      });
    }
    return sources;
  }, [isFallbackSource, rawItems, t]);

  const fetchedAtParsed = data?.fetchedAt ? Date.parse(data.fetchedAt) : NaN;
  const updatedAtMs = Number.isFinite(fetchedAtParsed)
    ? fetchedAtParsed
    : dataUpdatedAt || null;

  const handleSort = (key: CompareSortKey) => {
    if (sortKey === key) {
      setSortDir((d) => (d === "desc" ? "asc" : "desc"));
    } else {
      setSortKey(key);
      setSortDir(
        key === "symbol" || key === "top10HolderPct" ? "asc" : "desc"
      );
    }
  };

  const handleForceRefresh = async () => {
    if (!cacheKey) return;
    const targetKey = cacheKey;
    try {
      await queryClient.cancelQueries({ queryKey: ["multi-compare", targetKey] });
      const list =
        !selectedPreset && symbolsKey ? symbolsKey.split(",") : undefined;
      const fresh = await fetchMultiCompareCached(
        { symbols: list, preset: activePreset },
        { force: true }
      );
      if (!fresh) return;
      const toPublish = MULTI_COMPARE_APPLIED_DATA.get(targetKey) ?? fresh;
      const origin = MULTI_COMPARE_ORIGIN_AT.get(toPublish);
      queryClient.setQueryData(
        ["multi-compare", targetKey],
        toPublish,
        origin !== undefined && origin > 0 ? { updatedAt: origin } : undefined
      );
    } catch (err) {
      toast.error(
        `${tk("apiError")}: ${err instanceof Error ? err.message : "Refresh failed"}`
      );
    }
  };

  const isShowingCustom = hasCustomSymbols && selectedPreset === null;
  const headerTitle = isShowingCustom
    ? `${t("So sánh", "Compare")}: ${symbolsKey.split(",").join(" · ")}`
    : activePreset === "rwa"
      ? t("So sánh RWA & Vàng Solana", "Solana RWA & Gold Compare")
      : activePreset === "ai-meme"
        ? t("So sánh Top Memecoin AI", "Solana AI Memes Compare")
        : t("So sánh Top Solana", "Top Solana Compare");

  const presetOptions = useMemo(
    () => [
      ...(hasCustomSymbols
        ? [{ key: "custom" as const, label: t("Tùy chọn", "Custom") }]
        : []),
      { key: "top" as const, label: "Top" },
      { key: "rwa" as const, label: "RWA" },
      { key: "ai-meme" as const, label: "AI Meme" },
    ],
    [hasCustomSymbols, t]
  );

  const columns: ReadonlyArray<{
    key: CompareSortKey;
    label: string;
    align: "left" | "right";
  }> = [
    { key: "symbol", label: t("Mã", "Token"), align: "left" },
    { key: "priceUsd", label: t("Giá", "Price"), align: "right" },
    { key: "priceChange24h", label: "24h", align: "right" },
    { key: "volume24hUsd", label: t("KL 24h", "24h Vol"), align: "right" },
    { key: "reserveUsd", label: "TVL", align: "right" },
    { key: "volToTvl", label: t("KL/TVL", "Vol/TVL"), align: "right" },
    { key: "rsi14", label: "RSI-14", align: "right" },
    { key: "top10HolderPct", label: "Top 10", align: "right" },
  ];

  return (
    <div
      data-multi-compare-node={cacheKey}
      data-panel-mode={mode}
      className="@container flex h-full w-full flex-col overflow-hidden bg-surface-1 text-zinc-100"
    >
      {/* Clean Compact Header Bar (preset tabs wrap cleanly below 560px instead of disappearing) */}
      <div
        className={`flex min-h-9 shrink-0 flex-wrap items-center justify-between gap-x-2 gap-y-1.5 border-b border-border bg-surface-2/80 px-3 py-1 ${
          mode === "board" ? "cursor-grab active:cursor-grabbing" : ""
        }`}
      >
        <div className="flex min-w-0 flex-1 items-center gap-2 @[560px]:flex-initial">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-border bg-surface-3 text-zinc-200">
            <BarChart3 className="h-3.5 w-3.5" aria-hidden="true" />
          </span>
          <h3 className="truncate text-sm font-semibold tracking-tight text-zinc-100">
            {headerTitle}
          </h3>
        </div>

        <div
          role="tablist"
          aria-label={t("Chọn nhóm so sánh", "Select comparison preset")}
          className="nodrag nopan order-3 inline-flex w-fit max-w-full basis-auto items-center overflow-x-auto rounded-[var(--radius-control)] border border-border bg-surface-0 p-0.5 text-[11px] @[560px]:order-2"
        >
          {presetOptions.map((opt) => {
            const isAct =
              opt.key === "custom"
                ? isShowingCustom
                : !isShowingCustom && activePreset === opt.key;
            return (
              <button
                key={opt.key}
                type="button"
                role="tab"
                aria-selected={isAct}
                onClick={(e) => {
                  e.stopPropagation();
                  setSelectedPreset(opt.key === "custom" ? null : opt.key);
                }}
                className={`shrink-0 whitespace-nowrap rounded-[calc(var(--radius-control)-2px)] px-2 py-0.5 font-medium transition-colors ${
                  isAct
                    ? "bg-surface-3 text-accent"
                    : "text-zinc-400 hover:text-zinc-100"
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>

        <div className="nodrag nopan order-2 flex shrink-0 items-center gap-1 @[560px]:order-3 @[560px]:ml-auto">
          <ProvenancePopover
            sources={provenanceSources}
            updatedAt={updatedAtMs}
            isStale={isFallbackSource}
          />
          <UiTooltip content={t("Tải lại", "Refresh")}>
            <button
              type="button"
              aria-label={t("Tải lại", "Refresh")}
              onClick={(e) => {
                e.stopPropagation();
                void handleForceRefresh();
              }}
              className="flex h-6 w-6 items-center justify-center rounded-[var(--radius-control)] border border-border bg-surface-1 text-zinc-400 transition-colors hover:border-border-focus hover:bg-surface-3 hover:text-zinc-100"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${isFetching ? "animate-spin" : ""}`}
                aria-hidden="true"
              />
            </button>
          </UiTooltip>
          {headerActions}
        </div>
      </div>

      {/* Main Content */}
      {!data ? (
        <div className="flex min-h-0 flex-1 items-center justify-center p-4">
          {isError ? (
            <PanelState
              status="error"
              title={tk("apiError")}
              description={error?.message}
              onRetry={() => void handleForceRefresh()}
            />
          ) : isLoading ? (
            <PanelState status="loading" title={tk("loadingData")} />
          ) : (
            <PanelState status="empty" title={tk("noData")} />
          )}
        </div>
      ) : rawItems.length === 0 ? (
        <div className="flex min-h-0 flex-1 items-center justify-center p-4">
          <PanelState
            status="empty"
            title={tk("noData")}
            onRetry={() => void handleForceRefresh()}
          />
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3 daneon-scroll">
          {/* Top 3 Live Candlestick Cards (responsive @xl:grid-cols-3) */}
          <div className="grid shrink-0 grid-cols-1 gap-2.5 @xl:grid-cols-3">
            {topThreeItems.map((item) => {
              const live = liveTicksByMint.get(item.pool.baseMint);
              return (
                <CompareMiniChartCard
                  key={item.pool.address}
                  item={item}
                  livePriceUsd={live?.priceUsd ?? null}
                  liveDirection={live?.direction}
                />
              );
            })}
          </div>

          {/* Accessible Sortable Comparison Table */}
          <div className="min-h-0 flex-1 overflow-x-auto rounded-[var(--radius-panel)] border border-border bg-surface-0 daneon-scroll">
            <table className="w-full border-collapse text-left font-mono text-xs tabular-nums">
              <thead className="border-b border-border bg-surface-2 font-sans text-[11px] uppercase tracking-wider text-zinc-400">
                <tr>
                  {columns.map((col) => {
                    const isActive = sortKey === col.key;
                    const ariaSort = isActive
                      ? sortDir === "asc"
                        ? "ascending"
                        : "descending"
                      : undefined;
                    return (
                      <th
                        key={col.key}
                        scope="col"
                        aria-sort={ariaSort}
                        className={`px-3 py-2.5 font-medium ${
                          col.align === "right" ? "text-right" : "text-left"
                        }`}
                      >
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleSort(col.key);
                          }}
                          className={`nodrag nopan inline-flex items-center gap-1 rounded-[var(--radius-control)] transition-colors hover:text-zinc-100 ${
                            isActive ? "text-zinc-100" : "text-zinc-400"
                          }`}
                        >
                          <span>{col.label}</span>
                          {isActive &&
                            (sortDir === "desc" ? (
                              <ArrowDown
                                className="h-3 w-3 text-accent"
                                aria-hidden="true"
                              />
                            ) : (
                              <ArrowUp
                                className="h-3 w-3 text-accent"
                                aria-hidden="true"
                              />
                            ))}
                        </button>
                      </th>
                    );
                  })}
                  <th
                    scope="col"
                    className="px-3 py-2.5 text-center font-medium"
                  >
                    {t("Chuẩn", "Std")}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {sortedItems.slice(0, 6).map((item) => {
                  const addr = item.pool.address;
                  const live = liveTicksByMint.get(item.pool.baseMint);
                  const spot = live?.priceUsd ?? item.pool.priceUsd;
                  return (
                    <tr
                      key={addr}
                      className="transition-colors hover:bg-surface-2/60"
                    >
                      <td className="px-3 py-1.5">
                        <div className="flex items-center gap-2">
                          {item.pool.baseImageUrl ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={item.pool.baseImageUrl}
                              alt={item.pool.baseSymbol}
                              referrerPolicy="no-referrer"
                              className="h-5 w-5 shrink-0 rounded-full border border-border object-cover"
                            />
                          ) : (
                            <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-surface-2 text-[11px] font-bold text-zinc-300">
                              {item.pool.baseSymbol.slice(0, 2)}
                            </span>
                          )}
                          <span className="font-sans text-xs font-semibold text-zinc-100">
                            {item.pool.baseSymbol}/{item.pool.quoteSymbol}
                          </span>
                          <span className="rounded-[var(--radius-control)] border border-border bg-surface-2 px-1.5 py-0.5 font-sans text-[11px] text-zinc-400">
                            {item.pool.dexName.split(" ")[0]}
                          </span>
                        </div>
                      </td>
                      <td className="px-3 py-1.5 text-right font-semibold text-zinc-100">
                        {formatTokenPrice(spot)}
                      </td>
                      <td
                        className={`px-3 py-1.5 text-right font-semibold ${
                          item.pool.priceChange24h == null ? "text-zinc-400" : item.pool.priceChange24h >= 0
                            ? "text-up"
                            : "text-down"
                        } ${leaders.bestChange === addr ? "bg-surface-2/70" : ""}`}
                      >
                        {formatSignedPct(item.pool.priceChange24h)}
                      </td>
                      <td
                        className={`px-3 py-1.5 text-right ${
                          leaders.bestVol === addr
                            ? "bg-surface-2/70 font-semibold text-accent"
                            : "text-zinc-200"
                        }`}
                      >
                        {formatUsdCompact(item.pool.volume24hUsd)}
                      </td>
                      <td
                        className={`px-3 py-1.5 text-right ${
                          leaders.bestTvl === addr
                            ? "bg-surface-2/70 font-semibold text-accent"
                            : "text-zinc-200"
                        }`}
                      >
                        {formatUsdCompact(item.pool.reserveUsd)}
                      </td>
                      <td
                        className={`px-3 py-1.5 text-right ${
                          leaders.bestVolToTvl === addr
                            ? "bg-surface-2/70 font-semibold text-accent"
                            : "text-zinc-300"
                        }`}
                      >
                        {item.volToTvl == null ? "—" : `${item.volToTvl.toFixed(2)}x`}
                      </td>
                      <td className="px-3 py-1.5 text-right">
                        <span
                          className={`inline-block rounded-[var(--radius-control)] border px-1.5 py-0.5 text-[11px] font-semibold ${rsiBadgeClass(item.rsi14)}`}
                        >
                          {item.rsi14 !== null ? item.rsi14.toFixed(1) : "—"}
                        </span>
                      </td>
                      <td
                        className={`px-3 py-1.5 text-right ${
                          leaders.bestTop10 === addr
                            ? "bg-surface-2/70 font-semibold text-accent"
                            : "text-zinc-300"
                        }`}
                      >
                        {item.top10HolderPct !== null
                          ? `${item.top10HolderPct.toFixed(1)}%`
                          : "—"}
                      </td>
                      <td className="px-3 py-1.5 text-center">
                        <span className="rounded-[var(--radius-control)] border border-border bg-surface-2 px-1.5 py-0.5 font-sans text-[11px] font-medium text-zinc-300">
                          {item.tokenProgram === "token-2022"
                            ? "T-2022"
                            : item.tokenProgram === "spl-token"
                              ? "SPL"
                              : "—"}
                        </span>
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

export default ComparePanel;
