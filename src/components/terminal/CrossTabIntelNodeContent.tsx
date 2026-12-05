"use client";

import { useEffect, useMemo, useState } from "react";
import {
  Activity,
  Flame,
  Minimize2,
  RefreshCw,
  TrendingDown,
  TrendingUp,
  Wallet,
  X,
} from "lucide-react";
import type {
  CandleSpikeItem,
  CrossTabIntelResponse,
  CrossTimelineEvent,
  WhaleBuyerItem,
} from "@/app/api/terminal/cross-intel/route";
import { ProvenanceBadge } from "@/components/ui/ProvenanceBadge";
import {
  formatSignedPct,
  formatSignedUsd,
  formatTokenPrice,
  formatUsdCompact,
} from "@/lib/format";
import { useLanguage } from "@/lib/i18n";
import type { SolanaPool } from "@/lib/types";

export interface CrossTabIntelNodeContentProps {
  poolAddress?: string;
  mint?: string;
  symbol?: string;
  fallbackPool?: SolanaPool | null;
  onCollapseToCompact?: () => void;
  onDelete?: () => void;
  onInspectWalletAddress?: (address: string) => void;
}

interface CacheEntry {
  data: CrossTabIntelResponse;
  expiresAt: number;
}

export interface CrossIntelFetchParams {
  poolAddress?: string;
  mint?: string;
  symbol?: string;
}

const CROSS_INTEL_CACHE = new Map<string, CacheEntry>();
const CROSS_INTEL_INFLIGHT = new Map<string, Promise<CrossTabIntelResponse>>();
const CROSS_INTEL_TTL_MS = 30_000;

export function buildCrossIntelQuery(params: CrossIntelFetchParams): string {
  const qs = new URLSearchParams();
  if (params.poolAddress) qs.set("pool", params.poolAddress);
  if (params.mint) qs.set("mint", params.mint);
  if (params.symbol) qs.set("symbol", params.symbol);
  return qs.toString();
}

export function getCachedCrossIntel(
  cacheKey: string
): CrossTabIntelResponse | null {
  const cached = CROSS_INTEL_CACHE.get(cacheKey);
  return cached ? cached.data : null;
}

export function isCachedCrossIntelFresh(cacheKey: string): boolean {
  const cached = CROSS_INTEL_CACHE.get(cacheKey);
  return Boolean(cached && cached.expiresAt > Date.now());
}

export async function fetchCrossIntelCached(
  params: CrossIntelFetchParams,
  options?: { force?: boolean }
): Promise<CrossTabIntelResponse | null> {
  const queryParams = buildCrossIntelQuery(params);
  if (!queryParams) return null;

  const cacheKey = queryParams;
  if (!options?.force) {
    const cached = CROSS_INTEL_CACHE.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.data;
    }
    const inFlight = CROSS_INTEL_INFLIGHT.get(cacheKey);
    if (inFlight) {
      return inFlight;
    }
  }

  const req = (async () => {
    const res = await fetch(`/api/terminal/cross-intel?${queryParams}`);
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const json = (await res.json()) as CrossTabIntelResponse;
    CROSS_INTEL_CACHE.set(cacheKey, {
      data: json,
      expiresAt: Date.now() + CROSS_INTEL_TTL_MS,
    });
    return json;
  })();

  CROSS_INTEL_INFLIGHT.set(cacheKey, req);
  try {
    return await req;
  } finally {
    if (CROSS_INTEL_INFLIGHT.get(cacheKey) === req) {
      CROSS_INTEL_INFLIGHT.delete(cacheKey);
    }
  }
}

function shortenAddress(addr: string): string {
  if (!addr || addr.length < 10) return addr || "—";
  return `${addr.slice(0, 4)}…${addr.slice(-4)}`;
}

function formatShortTime(ts: string | number): string {
  const date =
    typeof ts === "number" ? new Date(ts * 1000) : new Date(ts);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleTimeString("en-US", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function SpikeCandlestickChart({
  data,
  selectedSpikeId,
  onSelectSpike,
}: {
  data: CrossTabIntelResponse;
  selectedSpikeId: number | null;
  onSelectSpike: (spikeId: number) => void;
}) {
  const { t } = useLanguage();
  const geom = useMemo(() => {
    const candles = data.candles.slice(-48);
    if (candles.length < 2) return null;

    const width = 412;
    const height = 278;
    const padX = 12;
    const padTop = 26;
    const padBottom = 42;
    const volHeight = 32;
    const chartBottom = height - padBottom;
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
    const bodyW = Math.max(3, Math.min(7, stepX * 0.62));
    const mapY = (p: number) =>
      chartBottom - ((p - minP) / span) * chartHeight;

    const spikeByTime = new Map<number, CandleSpikeItem>();
    for (const sp of data.spikes) {
      spikeByTime.set(sp.time, sp);
    }

    const bars = candles.map((c, idx) => {
      const cx = padX + idx * stepX + stepX / 2;
      const up = c.close >= c.open;
      const yOpen = mapY(c.open);
      const yClose = mapY(c.close);
      const volBarH = maxV > 0 ? Math.max(1.5, (c.volume / maxV) * volHeight) : 2;
      const spike = spikeByTime.get(c.time) ?? null;
      return {
        key: `${c.time}_${idx}`,
        cx,
        up,
        wickTop: mapY(c.high),
        wickBot: mapY(c.low),
        bodyTop: Math.min(yOpen, yClose),
        bodyH: Math.max(1.5, Math.abs(yClose - yOpen)),
        bodyW,
        volTop: height - 8 - volBarH,
        volH: volBarH,
        spike,
      };
    });

    const pins = bars
      .filter((b): b is typeof b & { spike: CandleSpikeItem } => b.spike !== null)
      .map((b) => ({
        spike: b.spike,
        cx: b.cx,
        pinY: Math.max(13, b.wickTop - 12),
        wickTop: b.wickTop,
      }));

    return { width, height, bars, pins, minP, maxP };
  }, [data.candles, data.spikes]);

  if (!geom) {
    return (
      <div className="flex h-[278px] items-center justify-center rounded-xl border border-white/[0.06] bg-[#090a0f] text-xs text-zinc-500">
        {t("Đang đồng bộ nến 15m...", "Syncing 15m candles...")}
      </div>
    );
  }

  return (
    <div className="relative rounded-xl border border-white/[0.08] bg-[#0b0e16] p-2">
      <div className="mb-1 flex items-center justify-between px-1 text-[10px] font-mono tabular-nums text-zinc-500">
        <span>15m · 48 {t("nến", "bars")}</span>
        <span>
          H {formatTokenPrice(geom.maxP)} · L {formatTokenPrice(geom.minP)}
        </span>
      </div>

      <svg
        viewBox={`0 0 ${geom.width} ${geom.height}`}
        className="h-[278px] w-full overflow-visible"
        aria-label={`${data.pairName} spike candlestick chart`}
      >
        {/* Subtle horizontal guide lines */}
        {[0.25, 0.5, 0.75].map((r) => {
          const y = 26 + r * (geom.height - 68);
          return (
            <line
              key={r}
              x1={8}
              x2={geom.width - 8}
              y1={y}
              y2={y}
              stroke="rgba(255,255,255,0.04)"
              strokeDasharray="3 3"
            />
          );
        })}

        {/* Highlight vertical guide for active spike */}
        {geom.pins
          .filter((p) => p.spike.id === selectedSpikeId)
          .map((p) => (
            <line
              key={`guide_${p.spike.id}`}
              x1={p.cx}
              x2={p.cx}
              y1={14}
              y2={geom.height - 8}
              stroke={p.spike.direction === "up" ? "#34d399" : "#fb7185"}
              strokeOpacity="0.35"
              strokeWidth="1.5"
              strokeDasharray="3 3"
            />
          ))}

        {/* Volume bars */}
        {geom.bars.map((b) => (
          <rect
            key={`vol_${b.key}`}
            x={b.cx - b.bodyW / 2}
            y={b.volTop}
            width={b.bodyW}
            height={b.volH}
            rx={1}
            fill={b.up ? "#34d399" : "#fb7185"}
            fillOpacity={b.spike ? 0.55 : 0.2}
          />
        ))}

        {/* Candlesticks */}
        {geom.bars.map((b) => (
          <g key={b.key}>
            <line
              x1={b.cx}
              x2={b.cx}
              y1={b.wickTop}
              y2={b.wickBot}
              stroke={b.up ? "#34d399" : "#fb7185"}
              strokeWidth={b.spike ? 1.8 : 1.1}
            />
            <rect
              x={b.cx - b.bodyW / 2}
              y={b.bodyTop}
              width={b.bodyW}
              height={b.bodyH}
              rx={1}
              fill={b.up ? "#34d399" : "#fb7185"}
              stroke={
                b.spike && b.spike.id === selectedSpikeId
                  ? "#ffffff"
                  : "none"
              }
              strokeWidth={1}
            />
          </g>
        ))}

        {/* Numbered Glowing Spike Pins (#1, #2, #3) */}
        {geom.pins.map((p) => {
          const isSelected = p.spike.id === selectedSpikeId;
          const isUp = p.spike.direction === "up";
          const fill = isUp ? "#10b981" : "#f43f5e";
          return (
            <g
              key={`pin_${p.spike.id}`}
              onClick={(e) => {
                e.stopPropagation();
                onSelectSpike(p.spike.id);
              }}
              className="nodrag nopan cursor-pointer"
            >
              <circle
                cx={p.cx}
                cy={p.pinY}
                r={isSelected ? 12 : 10}
                fill={fill}
                fillOpacity={isSelected ? 0.28 : 0.16}
              />
              <circle
                cx={p.cx}
                cy={p.pinY}
                r={8.5}
                fill={isSelected ? fill : "#111420"}
                stroke={fill}
                strokeWidth={isSelected ? 1.8 : 1.3}
              />
              <text
                x={p.cx}
                y={p.pinY + 3}
                textAnchor="middle"
                fontSize="8.5"
                fontWeight="700"
                fontFamily="ui-monospace, monospace"
                fill={isSelected ? "#05070c" : "#f4f4f5"}
              >
                #{p.spike.id}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

function TimelineCard({
  ev,
  highlighted,
  onSelectSpike,
}: {
  ev: CrossTimelineEvent;
  highlighted: boolean;
  onSelectSpike: (spikeId: number) => void;
}) {
  const dotTone =
    ev.sentiment === "bullish"
      ? "bg-emerald-400"
      : ev.sentiment === "bearish"
        ? "bg-rose-400"
        : "bg-sky-400";

  return (
    <div
      onClick={(e) => {
        if (ev.spikeId !== undefined) {
          e.stopPropagation();
          onSelectSpike(ev.spikeId);
        }
      }}
      className={`rounded-xl border px-3 py-2 transition-colors ${
        ev.spikeId !== undefined ? "cursor-pointer" : ""
      } ${
        highlighted
          ? "border-emerald-400/45 bg-emerald-500/[0.09] ring-1 ring-emerald-400/25"
          : "border-white/[0.08] bg-[#0b0e16] hover:border-white/[0.15]"
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dotTone}`} />
          {ev.spikeId !== undefined && (
            <span className="shrink-0 rounded border border-emerald-400/35 bg-emerald-500/15 px-1.5 py-0.2 font-mono text-[9.5px] font-semibold text-emerald-300">
              #{ev.spikeId}
            </span>
          )}
          <span className="truncate text-[11.5px] font-semibold text-zinc-100">
            {ev.title}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <span className="font-mono text-[9.5px] tabular-nums text-zinc-500">
            {formatShortTime(ev.timestamp)}
          </span>
          <ProvenanceBadge source={ev.source} href={ev.href} compact />
        </div>
      </div>
      <p className="mt-1 line-clamp-2 text-[10.5px] leading-snug text-zinc-400">
        {ev.detail}
      </p>
    </div>
  );
}

function WhaleRankCard({
  whale,
  onInspect,
}: {
  whale: WhaleBuyerItem;
  onInspect?: (address: string) => void;
}) {
  const { t } = useLanguage();
  const rankTone =
    whale.rank === 1
      ? "border-emerald-400/40 bg-emerald-500/15 text-emerald-300"
      : whale.rank === 2
        ? "border-sky-400/40 bg-sky-500/15 text-sky-300"
        : "border-violet-400/40 bg-violet-500/15 text-violet-300";

  const shareClamped = Math.min(100, Math.max(4, whale.shareOfBuyFlowPct));

  return (
    <div className="flex flex-col justify-between rounded-xl border border-white/[0.08] bg-[#0b0e16] p-3">
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border font-mono text-[11px] font-bold ${rankTone}`}
          >
            #{whale.rank}
          </span>
          <div className="min-w-0">
            <div
              title={whale.address}
              className="truncate font-mono text-[12px] font-semibold text-zinc-100"
            >
              {shortenAddress(whale.address)}
            </div>
            <div className="mt-0.5 font-mono text-[10px] tabular-nums text-zinc-500">
              {whale.buyCount} {t("mua", "B")} · {whale.sellCount} {t("bán", "S")} ·{" "}
              {formatShortTime(whale.lastTradeAt)}
            </div>
          </div>
        </div>

        <div className="text-right font-mono tabular-nums">
          <div
            className={`text-[14px] font-bold ${
              whale.netUsd >= 0 ? "text-emerald-400" : "text-rose-400"
            }`}
          >
            {formatSignedUsd(whale.netUsd)}
          </div>
          <div className="text-[9.5px] text-zinc-500">
            {t("TB", "Avg")} {formatTokenPrice(whale.avgPriceUsd)}
          </div>
        </div>
      </div>

      {/* Share of Buy Flow Bar */}
      <div className="mt-2.5">
        <div className="mb-1 flex items-center justify-between text-[10px] font-mono tabular-nums">
          <span className="text-zinc-400">
            {t("Mua", "Buy")} {formatUsdCompact(whale.buyUsd)} ·{" "}
            {t("Bán", "Sell")} {formatUsdCompact(whale.sellUsd)}
          </span>
          <span className="font-semibold text-emerald-300">
            {whale.shareOfBuyFlowPct.toFixed(1)}%
          </span>
        </div>
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.06]">
          <div
            className="h-full rounded-full bg-emerald-400/85"
            style={{ width: `${shareClamped}%` }}
          />
        </div>
      </div>

      {/* Bottom Provenance & Instant Wallet Inspect */}
      <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-white/[0.06] pt-2">
        <ProvenanceBadge
          source="solscan"
          href={whale.solscanUrl}
          compact
        />
        {onInspect && (
          <button
            type="button"
            title={t("Soi ví này", "Inspect wallet")}
            aria-label={t("Soi ví này", "Inspect wallet")}
            onClick={(e) => {
              e.stopPropagation();
              onInspect(whale.address);
            }}
            className="nodrag nopan flex h-6 w-6 items-center justify-center rounded-md border border-white/[0.08] bg-white/[0.03] text-zinc-300 transition-colors hover:border-sky-400/40 hover:bg-sky-500/15 hover:text-sky-200"
          >
            <Wallet className="h-3 w-3" />
          </button>
        )}
      </div>
    </div>
  );
}

export function CrossTabIntelNodeContent({
  poolAddress,
  mint,
  symbol,
  fallbackPool,
  onCollapseToCompact,
  onDelete,
  onInspectWalletAddress,
}: CrossTabIntelNodeContentProps) {
  const { t } = useLanguage();
  const effectivePool = poolAddress || fallbackPool?.address || "";
  const effectiveMint = mint || fallbackPool?.baseMint || "";
  const effectiveSym = symbol || fallbackPool?.baseSymbol || "";

  const queryParams = useMemo(
    () =>
      buildCrossIntelQuery({
        poolAddress: effectivePool,
        mint: effectiveMint,
        symbol: effectiveSym,
      }),
    [effectivePool, effectiveMint, effectiveSym]
  );

  const cacheKey = queryParams || "default";
  const [refreshTick, setRefreshTick] = useState(0);
  const [fetchedByKey, setFetchedByKey] = useState<
    Record<string, CrossTabIntelResponse>
  >({});
  const [loadingKey, setLoadingKey] = useState<string | null>(null);
  const [errorByKey, setErrorByKey] = useState<Record<string, string>>({});
  const [selectedSpikeState, setSelectedSpikeState] = useState<{
    key: string;
    spikeId: number;
  } | null>(null);

  useEffect(() => {
    if (!queryParams) return;
    if (refreshTick === 0 && isCachedCrossIntelFresh(cacheKey)) {
      return;
    }

    let cancelled = false;
    const load = async () => {
      setLoadingKey(cacheKey);
      try {
        const json = await fetchCrossIntelCached(
          {
            poolAddress: effectivePool,
            mint: effectiveMint,
            symbol: effectiveSym,
          },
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
  }, [queryParams, cacheKey, effectivePool, effectiveMint, effectiveSym, refreshTick]);

  const data = useMemo<CrossTabIntelResponse | null>(() => {
    if (fetchedByKey[cacheKey]) return fetchedByKey[cacheKey];
    return getCachedCrossIntel(cacheKey);
  }, [fetchedByKey, cacheKey]);

  const isLoading = loadingKey === cacheKey;
  const errorMsg = !data ? errorByKey[cacheKey] ?? null : null;

  const selectedSpikeId =
    selectedSpikeState && selectedSpikeState.key === cacheKey
      ? selectedSpikeState.spikeId
      : data?.spikes[0]?.id ?? null;

  const handleSelectSpike = (spikeId: number) => {
    setSelectedSpikeState({ key: cacheKey, spikeId });
  };

  const displayPair =
    data?.pairName ??
    (fallbackPool
      ? `${fallbackPool.baseSymbol} / ${fallbackPool.quoteSymbol}`
      : symbol
        ? `${symbol.toUpperCase()} / USDC`
        : "SOL / USDC");

  const displayPrice = data?.priceUsd ?? fallbackPool?.priceUsd ?? 0;
  const displayChange24h =
    data?.priceChange24h ?? fallbackPool?.priceChange24h ?? 0;
  const displayAvatar = data?.imageUrl ?? fallbackPool?.baseImageUrl ?? null;

  return (
    <div
      data-cross-intel-node={cacheKey}
      className="flex h-full w-full flex-col overflow-hidden bg-transparent text-zinc-100"
    >
      {/* Top Draggable Header Bar (Single crisp row, icon-only actions) */}
      <div className="flex h-[50px] shrink-0 cursor-grab items-center justify-between gap-3 border-b border-white/[0.08] bg-[#161b29] px-4 active:cursor-grabbing">
        <div className="flex min-w-0 items-center gap-2.5">
          {displayAvatar ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={displayAvatar}
              alt={displayPair}
              referrerPolicy="no-referrer"
              className="h-6 w-6 shrink-0 rounded-full border border-white/15 bg-[#090a0f] object-cover"
            />
          ) : (
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-emerald-400/30 bg-emerald-500/15 text-[10px] font-bold text-emerald-300">
              <Flame className="h-3.5 w-3.5" />
            </span>
          )}
          <h3 className="truncate text-sm font-semibold tracking-tight text-white">
            {displayPair}
          </h3>
          {displayPrice > 0 && (
            <div className="flex shrink-0 items-center gap-1.5 font-mono text-xs tabular-nums">
              <span className="font-semibold text-zinc-100">
                {formatTokenPrice(displayPrice)}
              </span>
              <span
                className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                  displayChange24h >= 0
                    ? "bg-emerald-500/15 text-emerald-400"
                    : "bg-rose-500/15 text-rose-400"
                }`}
              >
                {formatSignedPct(displayChange24h)}
              </span>
            </div>
          )}

          {data && (
            <div className="ml-1 flex shrink-0 items-center gap-1">
              <ProvenanceBadge
                source="geckoterminal"
                href={data.links.geckoTerminalUrl}
              />
              <ProvenanceBadge
                source="solscan"
                href={data.links.solscanTokenUrl}
              />
              <ProvenanceBadge
                source="x-live"
                href={data.links.xLiveUrl}
              />
            </div>
          )}
        </div>

        <div className="nodrag nopan flex shrink-0 items-center gap-1">
          <button
            type="button"
            title={t("Tải lại", "Refresh")}
            aria-label={t("Tải lại", "Refresh")}
            onClick={(e) => {
              e.stopPropagation();
              CROSS_INTEL_CACHE.delete(cacheKey);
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
              data-collapse-expanded-node="cross-intel"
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

      {/* 3-Column Dense Zero-Scroll Body */}
      {!data ? (
        <div className="grid min-h-0 flex-1 grid-cols-[440px_minmax(0,1fr)_360px] gap-3 overflow-hidden p-3">
          {errorMsg ? (
            <div className="col-span-3 flex flex-col items-center justify-center gap-2 text-xs text-rose-300">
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
              <div className="flex flex-col gap-2.5">
                <div className="h-[310px] animate-pulse rounded-xl border border-white/[0.06] bg-white/[0.03]" />
                <div className="grid grid-cols-3 gap-2">
                  {[1, 2, 3].map((k) => (
                    <div
                      key={k}
                      className="h-14 animate-pulse rounded-lg border border-white/[0.06] bg-white/[0.03]"
                    />
                  ))}
                </div>
                <div className="flex-1 animate-pulse rounded-xl border border-white/[0.06] bg-white/[0.03]" />
              </div>
              <div className="flex flex-col gap-2">
                {[1, 2, 3, 4, 5].map((k) => (
                  <div
                    key={k}
                    className="h-24 animate-pulse rounded-xl border border-white/[0.06] bg-white/[0.03]"
                  />
                ))}
              </div>
              <div className="flex flex-col gap-2.5">
                {[1, 2, 3].map((k) => (
                  <div
                    key={k}
                    className="flex-1 animate-pulse rounded-xl border border-white/[0.06] bg-white/[0.03]"
                  />
                ))}
              </div>
            </>
          )}
        </div>
      ) : (
        <div className="grid min-h-0 flex-1 grid-cols-[440px_minmax(0,1fr)_360px] gap-3 overflow-hidden p-3">
          {/* COL 1 (440px): Live SVG Candlestick Chart + Spike Pins + Tape Flow */}
          <div className="flex min-h-0 flex-col gap-2.5 overflow-hidden">
            <SpikeCandlestickChart
              data={data}
              selectedSpikeId={selectedSpikeId}
              onSelectSpike={handleSelectSpike}
            />

            {/* Clickable #1 / #2 / #3 Spike Selector Pills */}
            <div className="grid grid-cols-3 gap-1.5">
              {data.spikes.slice(0, 3).map((sp) => {
                const active = sp.id === selectedSpikeId;
                const isUp = sp.direction === "up";
                return (
                  <button
                    key={sp.id}
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleSelectSpike(sp.id);
                    }}
                    className={`nodrag nopan flex flex-col rounded-lg border px-2 py-1.5 text-left transition-colors ${
                      active
                        ? isUp
                          ? "border-emerald-400/50 bg-emerald-500/15"
                          : "border-rose-400/50 bg-rose-500/15"
                        : "border-white/[0.07] bg-[#0b0d14] hover:border-white/[0.15]"
                    }`}
                  >
                    <div className="flex items-center justify-between font-mono text-[10px]">
                      <span className="font-bold text-zinc-100">#{sp.id}</span>
                      <span className="text-zinc-500">
                        {formatShortTime(sp.time)}
                      </span>
                    </div>
                    <div className="mt-0.5 flex items-center justify-between font-mono text-[11px] font-semibold tabular-nums">
                      <span
                        className={
                          isUp ? "text-emerald-400" : "text-rose-400"
                        }
                      >
                        {formatSignedPct(sp.changePct)}
                      </span>
                      <span className="text-[10px] text-amber-300">
                        {sp.volRatio.toFixed(1)}×
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Compact Buy vs Sell On-Chain Flow Summary */}
            <div className="flex flex-1 flex-col justify-between rounded-xl border border-white/[0.08] bg-[#0b0e16] p-3">
              <div className="flex items-center justify-between text-[10.5px]">
                <span className="inline-flex items-center gap-1.5 font-semibold uppercase tracking-wider text-zinc-400">
                  <Activity className="h-3 w-3 text-emerald-400" />
                  {t("Dòng tiền lệnh thật", "Live Tape Flow")}
                </span>
                <span className="font-mono tabular-nums text-zinc-400">
                  {data.tapeSummary.totalTrades} {t("lệnh", "txns")}
                </span>
              </div>

              <div className="mt-2">
                <div className="mb-1 flex items-center justify-between font-mono text-[11px] tabular-nums">
                  <span className="inline-flex items-center gap-1 font-semibold text-emerald-400">
                    <TrendingUp className="h-3 w-3" />
                    {data.tapeSummary.buySharePct.toFixed(1)}% (
                    {formatUsdCompact(data.tapeSummary.totalBuyUsd)})
                  </span>
                  <span className="inline-flex items-center gap-1 font-semibold text-rose-400">
                    {formatUsdCompact(data.tapeSummary.totalSellUsd)}
                    <TrendingDown className="h-3 w-3" />
                  </span>
                </div>
                <div className="flex h-2 w-full overflow-hidden rounded-full bg-rose-500/30">
                  <div
                    className="h-full bg-emerald-400"
                    style={{
                      width: `${Math.min(100, Math.max(0, data.tapeSummary.buySharePct))}%`,
                    }}
                  />
                </div>
              </div>

              <div className="mt-2.5 grid grid-cols-3 gap-2 border-t border-white/[0.06] pt-2 font-mono tabular-nums">
                <div>
                  <div className="text-[9px] uppercase text-zinc-500">
                    {t("Dòng ròng", "Net Flow")}
                  </div>
                  <div
                    className={`text-[12px] font-semibold ${
                      data.tapeSummary.netFlowUsd >= 0
                        ? "text-emerald-400"
                        : "text-rose-400"
                    }`}
                  >
                    {formatSignedUsd(data.tapeSummary.netFlowUsd)}
                  </div>
                </div>
                <div>
                  <div className="text-[9px] uppercase text-zinc-500">
                    GT Score
                  </div>
                  <div className="text-[12px] font-semibold text-sky-300">
                    {data.tapeSummary.gtScore !== null
                      ? `${data.tapeSummary.gtScore.toFixed(1)}/100`
                      : "—"}
                  </div>
                </div>
                <div>
                  <div className="text-[9px] uppercase text-zinc-500">
                    Top 10
                  </div>
                  <div className="text-[12px] font-semibold text-zinc-200">
                    {data.tapeSummary.top10HolderPct !== null
                      ? `${data.tapeSummary.top10HolderPct.toFixed(1)}%`
                      : "—"}
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* COL 2 (flex-1): Synchronized Catalyst & On-Chain Timeline */}
          <div className="flex min-h-0 flex-col gap-2 overflow-hidden">
            <div className="flex shrink-0 items-center justify-between px-0.5">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-300">
                {t("Dòng sự kiện đồng bộ nến", "Catalyst & On-Chain Timeline")}
              </span>
              <ProvenanceBadge
                source="x-live"
                href={data.links.xLiveUrl}
                compact
              />
            </div>

            <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden">
              {data.timeline.slice(0, 5).map((ev) => (
                <TimelineCard
                  key={ev.id}
                  ev={ev}
                  highlighted={
                    selectedSpikeId !== null && ev.spikeId === selectedSpikeId
                  }
                  onSelectSpike={handleSelectSpike}
                />
              ))}
            </div>
          </div>

          {/* COL 3 (360px): Top 3 Net-Accumulating Whale Wallets */}
          <div className="flex min-h-0 flex-col gap-2 overflow-hidden">
            <div className="flex shrink-0 items-center justify-between px-0.5">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-300">
                {t("Top 3 Ví Gom Mạnh Nhất", "Top 3 Whale Buyers")}
              </span>
              <span className="font-mono text-[10px] tabular-nums text-zinc-500">
                {data.tapeSummary.uniqueBuyers} {t("mua", "buyers")} ·{" "}
                {data.tapeSummary.uniqueSellers} {t("bán", "sellers")}
              </span>
            </div>

            <div className="grid min-h-0 flex-1 grid-rows-3 gap-2.5 overflow-hidden">
              {data.topWhaleBuyers.slice(0, 3).map((whale) => (
                <WhaleRankCard
                  key={`${whale.rank}_${whale.address}`}
                  whale={whale}
                  onInspect={onInspectWalletAddress}
                />
              ))}
              {data.topWhaleBuyers.length === 0 && (
                <div className="row-span-3 flex items-center justify-center rounded-xl border border-white/[0.06] bg-[#0b0d14] text-xs text-zinc-500">
                  {t("Chưa có giao dịch cá voi gần đây", "No recent whale trades")}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default CrossTabIntelNodeContent;
