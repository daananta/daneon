"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  ExternalLink,
  Flame,
  RefreshCw,
  TrendingDown,
  TrendingUp,
  Wallet,
} from "lucide-react";
import { toast } from "sonner";
import type {
  CandleSpikeItem,
  CrossTabIntelResponse,
  CrossTimelineEvent,
  WhaleBuyerItem,
} from "@/app/api/terminal/cross-intel/route";
import { PanelState } from "@/components/ui/PanelState";
import {
  ProvenancePopover,
  type ProvenancePopoverSource,
} from "@/components/ui/ProvenancePopover";
import { UiTooltip } from "@/components/ui/Tooltip";
import { parseServerClock, resolveServerTimestamp } from "@/lib/clock-skew";
import {
  formatSignedPct,
  formatSignedUsd,
  formatTokenPrice,
  formatUsdCompact,
} from "@/lib/format";
import { useLanguage } from "@/lib/i18n";
import { useLiveMintTick } from "@/lib/live-tick-hub";
import type { SolanaPool } from "@/lib/types";

export interface CrossIntelFetchParams {
  poolAddress?: string;
  mint?: string;
  symbol?: string;
}

interface CrossIntelCacheEntry {
  data: CrossTabIntelResponse;
  originAt: number;
  expiresAt: number;
}

const CROSS_INTEL_CACHE = new Map<string, CrossIntelCacheEntry>();
const CROSS_INTEL_INFLIGHT = new Map<
  string,
  { seq: number; promise: Promise<CrossTabIntelResponse> }
>();
const CROSS_INTEL_LATEST_SEQ = new Map<string, number>();
const CROSS_INTEL_APPLIED_SEQ = new Map<string, number>();
const CROSS_INTEL_APPLIED_DATA = new Map<string, CrossTabIntelResponse>();
const CROSS_INTEL_ORIGIN_AT = new WeakMap<CrossTabIntelResponse, number>();
const CROSS_INTEL_TTL_MS = 30_000;
const MAX_CROSS_INTEL_TRACKED = 64;

function rememberAppliedCrossIntel(
  cacheKey: string,
  data: CrossTabIntelResponse
): void {
  if (
    !CROSS_INTEL_APPLIED_DATA.has(cacheKey) &&
    CROSS_INTEL_APPLIED_DATA.size >= MAX_CROSS_INTEL_TRACKED
  ) {
    const oldest = CROSS_INTEL_APPLIED_DATA.keys().next().value;
    if (oldest !== undefined) CROSS_INTEL_APPLIED_DATA.delete(oldest);
  }
  CROSS_INTEL_APPLIED_DATA.set(cacheKey, data);
}

function resolveCrossIntelOriginAt(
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
  if (cached && cached.expiresAt > Date.now()) return cached.data;
  if (cached) CROSS_INTEL_CACHE.delete(cacheKey);
  return null;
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
    if (cached) CROSS_INTEL_CACHE.delete(cacheKey);
    const inFlight = CROSS_INTEL_INFLIGHT.get(cacheKey);
    if (inFlight) {
      return inFlight.promise;
    }
  }

  const seq = (CROSS_INTEL_LATEST_SEQ.get(cacheKey) ?? 0) + 1;
  CROSS_INTEL_LATEST_SEQ.set(cacheKey, seq);

  const req = (async () => {
    const res = await fetch(
      `/api/terminal/cross-intel?${queryParams}`,
      options?.force ? { cache: "no-store" } : undefined
    );
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const json = (await res.json()) as CrossTabIntelResponse;
    const clientReceivedAt = Date.now();
    const originAt = resolveCrossIntelOriginAt(
      json.fetchedAt,
      res,
      clientReceivedAt
    );
    if (originAt !== null) {
      CROSS_INTEL_ORIGIN_AT.set(json, originAt);
    }

    const appliedSeq = CROSS_INTEL_APPLIED_SEQ.get(cacheKey) ?? 0;
    if (seq < appliedSeq) {
      return CROSS_INTEL_APPLIED_DATA.get(cacheKey) ?? json;
    }

    CROSS_INTEL_APPLIED_SEQ.set(cacheKey, seq);
    rememberAppliedCrossIntel(cacheKey, json);
    const expiresAt = originAt !== null ? originAt + CROSS_INTEL_TTL_MS : 0;
    if (json.source !== "fallback" && expiresAt > clientReceivedAt) {
      CROSS_INTEL_CACHE.set(cacheKey, {
        data: json,
        originAt: originAt!,
        expiresAt,
      });
    } else {
      CROSS_INTEL_CACHE.delete(cacheKey);
    }
    return json;
  })();

  CROSS_INTEL_INFLIGHT.set(cacheKey, { seq, promise: req });
  try {
    return await req;
  } finally {
    if (CROSS_INTEL_INFLIGHT.get(cacheKey)?.promise === req) {
      CROSS_INTEL_INFLIGHT.delete(cacheKey);
    }
  }
}

export interface WhalePanelProps {
  poolAddress?: string;
  mint?: string;
  symbol?: string;
  fallbackPool?: SolanaPool | null;
  mode: "dock" | "board";
  onInspectWalletAddress?: (address: string) => void;
  /** Optional extra right-aligned header controls (e.g. Board minimize/branch/delete) */
  headerActions?: React.ReactNode;
}

function shortenAddress(addr: string): string {
  if (!addr || addr.length < 10) return addr || "—";
  return `${addr.slice(0, 4)}…${addr.slice(-4)}`;
}

function formatShortTime(ts: string | number, locale: "vi" | "en" = "en"): string {
  const date = typeof ts === "number" ? new Date(ts * 1000) : new Date(ts);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleTimeString(locale === "vi" ? "vi-VN" : "en-US", {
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
  const { locale, t } = useLanguage();
  const geom = useMemo(() => {
    const candles = data.candles.slice(-48);
    if (candles.length < 2) return null;

    const width = 412;
    const height = 248;
    const padX = 12;
    const padTop = 26;
    const padBottom = 38;
    const volHeight = 28;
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
    const bodyW = Math.max(2.5, Math.min(6.5, stepX * 0.62));
    const mapY = (p: number) =>
      chartBottom - ((p - minP) / span) * (chartHeight - volHeight - 6);

    const bars = candles.map((c, idx) => {
      const cx = padX + idx * stepX + stepX / 2;
      const up = c.close >= c.open;
      const yOpen = mapY(c.open);
      const yClose = mapY(c.close);
      const vH = maxV > 0 ? (c.volume / maxV) * volHeight : 0;
      return {
        key: `${c.time}_${idx}`,
        time: c.time,
        cx,
        up,
        wickTop: mapY(c.high),
        wickBot: mapY(c.low),
        bodyTop: Math.min(yOpen, yClose),
        bodyH: Math.max(1.5, Math.abs(yClose - yOpen)),
        bodyW,
        volY: chartBottom - vH,
        volH: vH,
      };
    });

    const barByTime = new Map(bars.map((b) => [b.time, b]));
    const spikePins = data.spikes
      .map((sp) => {
        const matched = barByTime.get(sp.time);
        if (!matched) return null;
        return {
          spike: sp,
          x: matched.cx,
          y: Math.max(14, matched.wickTop - 11),
          barY: matched.wickTop,
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    return {
      width,
      height,
      padX,
      chartBottom,
      minP,
      maxP,
      bars,
      spikePins,
    };
  }, [data]);

  return (
    <div className="flex flex-col rounded-[var(--radius-panel)] border border-border bg-surface-0 p-2.5">
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-zinc-300">
          <Flame className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
          <span>{t("Nến 15m & Đột biến", "15m Spikes")}</span>
        </div>
        <span className="font-mono text-[11px] tabular-nums text-zinc-400">
          {data.candles.length} {t("nến", "bars")}
        </span>
      </div>

      <div className="relative h-[240px] w-full shrink-0 overflow-hidden">
        {geom ? (
          <svg
            viewBox={`0 0 ${geom.width} ${geom.height}`}
            className="h-full w-full overflow-hidden"
            role="img"
            aria-label={t(
              `Biểu đồ nến 15m đột biến ${data.pairName}`,
              `${data.pairName} 15m spike candlestick chart`
            )}
          >
            {[0.25, 0.5, 0.75].map((r) => {
              const y = 26 + r * (geom.chartBottom - 26);
              return (
                <line
                  key={r}
                  x1={geom.padX}
                  x2={geom.width - geom.padX}
                  y1={y}
                  y2={y}
                  stroke="rgba(255,255,255,0.06)"
                  strokeDasharray="3 4"
                />
              );
            })}

            {geom.bars.map((b) => (
              <rect
                key={`v_${b.key}`}
                x={b.cx - b.bodyW / 2}
                y={b.volY}
                width={b.bodyW}
                height={b.volH}
                fill={b.up ? "#34d399" : "#f87171"}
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
                  stroke={b.up ? "#34d399" : "#f87171"}
                  strokeWidth="1.2"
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

            {geom.spikePins.map(({ spike, x, y, barY }) => {
              const active = selectedSpikeId === spike.id;
              const isUp = spike.direction === "up";
              const pinColor = isUp ? "#34d399" : "#f87171";
              return (
                <g
                  key={`pin_${spike.id}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelectSpike(spike.id);
                  }}
                  className="nodrag nopan cursor-pointer"
                >
                  <line
                    x1={x}
                    x2={x}
                    y1={y + 8}
                    y2={barY}
                    stroke={active ? "#e4e4e7" : pinColor}
                    strokeWidth={active ? 1.8 : 1.1}
                    strokeDasharray="2 2"
                  />
                  <circle
                    cx={x}
                    cy={y}
                    r={active ? 10 : 8.5}
                    fill={active ? "#27272a" : "#18181c"}
                    stroke={active ? "#f4f4f5" : pinColor}
                    strokeWidth={active ? 1.8 : 1.4}
                  />
                  <text
                    x={x}
                    y={y + 3.5}
                    textAnchor="middle"
                    fontSize="9.5"
                    fontWeight="700"
                    fill={active ? "#ffffff" : "#f5f4f7"}
                  >
                    {spike.id}
                  </text>
                </g>
              );
            })}

            <text
              x={geom.padX}
              y={geom.height - 8}
              textAnchor="start"
              fontSize="10"
              fill="#64748b"
              fontFamily="monospace"
            >
              {geom.bars.length > 0 ? formatShortTime(geom.bars[0].time, locale) : ""}
            </text>
            <text
              x={geom.width / 2}
              y={geom.height - 8}
              textAnchor="middle"
              fontSize="10"
              fill="#64748b"
              fontFamily="monospace"
            >
              {geom.bars.length > 2
                ? formatShortTime(geom.bars[Math.floor(geom.bars.length / 2)].time, locale)
                : ""}
            </text>
            <text
              x={geom.width - geom.padX}
              y={14}
              textAnchor="end"
              fontSize="10"
              fill="#94a3b8"
              fontFamily="monospace"
            >
              {t("Cao", "H")} {formatTokenPrice(geom.maxP)}
            </text>
            <text
              x={geom.width - geom.padX}
              y={geom.height - 8}
              textAnchor="end"
              fontSize="10"
              fill="#94a3b8"
              fontFamily="monospace"
            >
              {t("Thấp", "L")} {formatTokenPrice(geom.minP)}
            </text>
          </svg>
        ) : (
          <PanelState status="empty" compact title={t("Chưa có nến 15m", "No 15m candles")} />
        )}
      </div>
    </div>
  );
}

function safeExternalHttpUrl(raw?: string | null): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return trimmed;
    }
    return null;
  } catch {
    return null;
  }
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
  const { locale, t } = useLanguage();
  const isSpikeEvent = ev.kind === "spike" && ev.spikeId !== undefined;
  const displayTitle = locale === "en" && ev.titleEn ? ev.titleEn : ev.title;
  const displayDetail = locale === "en" && ev.detailEn ? ev.detailEn : ev.detail;
  const safeHref = safeExternalHttpUrl(ev.href);
  const sentimentLabel =
    ev.sentiment === "bullish"
      ? "text-up"
      : ev.sentiment === "bearish"
        ? "text-down"
        : "text-zinc-300";

  return (
    <div
      onClick={(e) => {
        if (isSpikeEvent && ev.spikeId !== undefined) {
          e.stopPropagation();
          onSelectSpike(ev.spikeId);
        }
      }}
      className={`nodrag nopan flex flex-col justify-between rounded-[var(--radius-panel)] border px-3 py-2 transition-colors ${
        highlighted && isSpikeEvent
          ? "border-border-focus bg-surface-2"
          : "border-border bg-surface-0 hover:bg-surface-2/60"
      } ${isSpikeEvent ? "cursor-pointer" : ""}`}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          {isSpikeEvent && ev.spikeId !== undefined && (
            <span className="inline-flex h-5 shrink-0 items-center rounded-[var(--radius-control)] border border-border-focus bg-surface-2 px-1.5 font-mono text-[11px] font-semibold text-accent">
              #{ev.spikeId}
            </span>
          )}
          <span className={`truncate text-xs font-semibold ${sentimentLabel}`}>
            {displayTitle}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <span className="font-mono text-[11px] tabular-nums text-zinc-400">
            {isSpikeEvent
              ? formatShortTime(ev.timestamp, locale)
              : t("Trực tiếp", "Live")}
          </span>
          {safeHref && (
            <a
              href={safeHref}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => e.stopPropagation()}
              aria-label={t(`Mở nguồn ${ev.source}`, `Open ${ev.source}`)}
              className="inline-flex h-5 w-5 items-center justify-center rounded-[var(--radius-control)] text-zinc-400 transition-colors hover:bg-surface-3 hover:text-accent"
            >
              <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </a>
          )}
        </div>
      </div>
      <p className="mt-1 line-clamp-2 text-[11px] leading-snug text-zinc-400">
        {displayDetail}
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
  const { locale, t } = useLanguage();
  const shareClamped = Math.min(100, Math.max(4, whale.shareOfBuyFlowPct));

  return (
    <div className="flex flex-col justify-between rounded-[var(--radius-panel)] border border-border bg-surface-0 p-3">
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex h-6 w-7 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-border bg-surface-2 font-mono text-[11px] font-semibold text-zinc-200">
            #{whale.rank}
          </span>
          <div className="min-w-0">
            <div
              title={whale.address}
              className="truncate font-mono text-xs font-semibold text-zinc-100"
            >
              {shortenAddress(whale.address)}
            </div>
            <div className="mt-0.5 font-mono text-[11px] tabular-nums text-zinc-400">
              {whale.buyCount} {t("mua", "B")} · {whale.sellCount} {t("bán", "S")} ·{" "}
              {formatShortTime(whale.lastTradeAt, locale)}
            </div>
          </div>
        </div>

        <div className="text-right font-mono tabular-nums">
          <div
            className={`text-sm font-bold ${
              whale.netUsd >= 0 ? "text-up" : "text-down"
            }`}
          >
            {formatSignedUsd(whale.netUsd)}
          </div>
          <div className="text-[11px] text-zinc-400">
            {t("TB", "Avg")} {formatTokenPrice(whale.avgPriceUsd)}
          </div>
        </div>
      </div>

      <div className="mt-2.5">
        <div className="mb-1 flex items-center justify-between font-mono text-[11px] tabular-nums">
          <span className="text-zinc-400">
            {t("Mua", "Buy")} {formatUsdCompact(whale.buyUsd)} ·{" "}
            {t("Bán", "Sell")} {formatUsdCompact(whale.sellUsd)}
          </span>
          <span className="font-semibold text-zinc-200">
            {whale.shareOfBuyFlowPct.toFixed(1)}%
          </span>
        </div>
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-3">
          <div
            className="h-full rounded-full bg-up"
            style={{ width: `${shareClamped}%` }}
          />
        </div>
      </div>

      <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-border pt-2">
        <a
          href={whale.solscanUrl}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => e.stopPropagation()}
          className="nodrag nopan inline-flex items-center gap-1 text-[11px] font-medium text-accent hover:underline"
        >
          <span>Solscan</span>
          <ExternalLink className="h-3 w-3" aria-hidden="true" />
        </a>
        {onInspect && (
          <button
            type="button"
            aria-label={t("Soi ví này", "Inspect wallet")}
            onClick={(e) => {
              e.stopPropagation();
              onInspect(whale.address);
            }}
            className="nodrag nopan inline-flex h-6 items-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface-2 px-2 text-[11px] font-medium text-zinc-200 transition-colors hover:border-border-focus hover:bg-surface-3 hover:text-accent"
          >
            <Wallet className="h-3 w-3 shrink-0" aria-hidden="true" />
            <span>{t("Soi ví", "Inspect")}</span>
          </button>
        )}
      </div>
    </div>
  );
}

export function WhalePanel({
  poolAddress,
  mint,
  symbol,
  fallbackPool: candidate,
  mode,
  onInspectWalletAddress,
  headerActions,
}: WhalePanelProps) {
  const { locale, t, tk } = useLanguage();
  const queryClient = useQueryClient();
  const fallbackPool = candidate &&
    (!symbol || symbol.toUpperCase() === candidate.baseSymbol.toUpperCase()) &&
    (!poolAddress || poolAddress === candidate.address) &&
    (!mint || mint === candidate.baseMint) ? candidate : null;
  const effectivePool = poolAddress || fallbackPool?.address || "";
  const effectiveMint = mint || fallbackPool?.baseMint || "";
  const effectiveSym = symbol || fallbackPool?.baseSymbol || "";

  const cacheKey = useMemo(
    () =>
      buildCrossIntelQuery({
        poolAddress: effectivePool,
        mint: effectiveMint,
        symbol: effectiveSym,
      }),
    [effectivePool, effectiveMint, effectiveSym]
  );

  const [selectedSpikeState, setSelectedSpikeState] = useState<{
    key: string;
    spikeId: number;
  } | null>(null);
  const lastErrorRef = useRef<string | null>(null);

  const {
    data: queryData,
    isLoading,
    isFetching,
    isError,
    error,
    dataUpdatedAt,
  } = useQuery<CrossTabIntelResponse | null, Error>({
    queryKey: ["cross-intel", cacheKey],
    queryFn: () =>
      fetchCrossIntelCached(
        {
          poolAddress: effectivePool,
          mint: effectiveMint,
          symbol: effectiveSym,
        },
        { force: false }
      ),
    enabled: Boolean(cacheKey),
    staleTime: (query) => {
      const d = query.state.data;
      if (!d || d.source === "fallback") return 0;
      const origin = CROSS_INTEL_ORIGIN_AT.get(d);
      const base = origin !== undefined ? origin : query.state.dataUpdatedAt;
      return Math.max(0, base + CROSS_INTEL_TTL_MS - query.state.dataUpdatedAt);
    },
    retry: 1,
    initialData: () => (cacheKey ? getCachedCrossIntel(cacheKey) ?? undefined : undefined),
    initialDataUpdatedAt: () => {
      const cached = cacheKey ? CROSS_INTEL_CACHE.get(cacheKey) : undefined;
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
    toast.error(`${tk("apiError")} (${effectiveSym || "Whale"}): ${error.message}`);
  }, [isError, error, cacheKey, effectiveSym, tk]);

  const data = queryData ?? null;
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
      : effectiveSym.toUpperCase() || "—");

  const liveTick = useLiveMintTick(
    data?.baseMint || effectiveMint || null,
    data?.poolAddress || effectivePool || null
  );
  const displayPrice =
    liveTick.priceUsd ?? data?.priceUsd ?? fallbackPool?.priceUsd ?? 0;
  const displayChange24h =
    data ? data.priceChange24h : fallbackPool?.priceChange24h ?? null;
  const displayAvatar = data?.imageUrl ?? fallbackPool?.baseImageUrl ?? null;

  const provenanceSources = useMemo<ProvenancePopoverSource[]>(() => {
    if (!data) return [];
    const list: ProvenancePopoverSource[] = [
      {
        label: "GeckoTerminal",
        href: data.links.geckoTerminalUrl,
        detail: t("Nến 15m & giao dịch DEX", "15m OHLCV & DEX trades"),
      },
      {
        label: "Solscan",
        href: data.links.solscanTokenUrl,
        detail: t("Top holders & ví cá voi", "Top holders & whale wallets"),
      },
      {
        label: "X Live",
        href: data.links.xLiveUrl,
        detail: t("Tin tức & chất xúc tác trực tiếp", "Live catalysts & mentions"),
      },
    ];
    if (data.links.coingeckoUrl) {
      list.push({
        label: "CoinGecko",
        href: data.links.coingeckoUrl,
        detail: t("Tổng quan thị trường", "Market overview"),
      });
    }
    return list;
  }, [data, t]);

  const fetchedAtParsed = data?.fetchedAt ? Date.parse(data.fetchedAt) : NaN;
  const updatedAtMs = Number.isFinite(fetchedAtParsed)
    ? fetchedAtParsed
    : dataUpdatedAt || null;

  const handleForceRefresh = async () => {
    if (!cacheKey) return;
    const targetKey = cacheKey;
    try {
      await queryClient.cancelQueries({ queryKey: ["cross-intel", targetKey] });
      const fresh = await fetchCrossIntelCached(
        {
          poolAddress: effectivePool,
          mint: effectiveMint,
          symbol: effectiveSym,
        },
        { force: true }
      );
      if (!fresh) return;
      const toPublish = CROSS_INTEL_APPLIED_DATA.get(targetKey) ?? fresh;
      const origin = CROSS_INTEL_ORIGIN_AT.get(toPublish);
      queryClient.setQueryData(
        ["cross-intel", targetKey],
        toPublish,
        origin !== undefined && origin > 0 ? { updatedAt: origin } : undefined
      );
    } catch (err) {
      toast.error(
        `${tk("apiError")}: ${err instanceof Error ? err.message : t("Tải lại thất bại", "Refresh failed")}`
      );
    }
  };

  return (
    <div
      data-cross-intel-node={cacheKey}
      data-panel-mode={mode}
      className="@container flex h-full w-full flex-col overflow-hidden bg-surface-1 text-zinc-100"
    >
      {/* Clean Compact Header Bar */}
      <div
        className={`flex h-9 shrink-0 items-center justify-between gap-2 border-b border-border bg-surface-2/80 px-3 ${
          mode === "board" ? "cursor-grab active:cursor-grabbing" : ""
        }`}
      >
        <div className="flex min-w-0 items-center gap-2">
          {displayAvatar ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={displayAvatar}
              alt={displayPair}
              referrerPolicy="no-referrer"
              className="h-6 w-6 shrink-0 rounded-full border border-border bg-surface-0 object-cover"
            />
          ) : (
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-border bg-surface-3 text-zinc-200">
              <Flame className="h-3.5 w-3.5" aria-hidden="true" />
            </span>
          )}
          <h3 className="truncate text-sm font-semibold tracking-tight text-zinc-100">
            {displayPair}
          </h3>
          <span className="hidden shrink-0 rounded-[var(--radius-control)] border border-border bg-surface-1 px-1.5 py-0.5 text-[11px] font-medium text-zinc-400 @md:inline-block">
            {t("Cá voi & Đột biến", "Whale & Spikes")}
          </span>
          {displayPrice > 0 && (
            <div className="flex shrink-0 items-center gap-1.5 font-mono text-xs tabular-nums">
              <span className="font-semibold text-zinc-100">
                {formatTokenPrice(displayPrice)}
              </span>
              <span
                className={`font-semibold ${
                  displayChange24h == null ? "text-zinc-400" : displayChange24h >= 0 ? "text-up" : "text-down"
                }`}
              >
                {formatSignedPct(displayChange24h)}
              </span>
            </div>
          )}
        </div>

        <div className="nodrag nopan flex shrink-0 items-center gap-1">
          <ProvenancePopover
            sources={provenanceSources}
            updatedAt={updatedAtMs}
            isStale={data?.source === "fallback"}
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

      {/* Body */}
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
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto p-3 daneon-scroll @2xl:overflow-hidden">
          <div className="grid grid-cols-1 gap-3 @2xl:h-full @2xl:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)] @2xl:overflow-hidden">
            {/* LEFT COLUMN: Pinned Spike Pills -> Candlestick Chart -> Live Tape Flow (independent scroll) */}
            <div className="daneon-scroll flex min-w-0 flex-col gap-2.5 @2xl:min-h-0 @2xl:overflow-y-auto @2xl:pr-0.5">
              {data.spikes.length > 0 && (
                <div className="grid grid-cols-3 gap-2">
                  {data.spikes.slice(0, 3).map((sp: CandleSpikeItem) => {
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
                        className={`nodrag nopan flex flex-col rounded-[var(--radius-control)] border px-2.5 py-2 text-left transition-colors ${
                          active
                            ? "border-border-focus bg-surface-2"
                            : "border-border bg-surface-0 hover:bg-surface-2/70"
                        }`}
                      >
                        <div className="flex items-center justify-between font-mono text-[11px]">
                          <span className="font-bold text-zinc-100">
                            #{sp.id}
                          </span>
                          <span className="text-zinc-400">
                            {formatShortTime(sp.time, locale)}
                          </span>
                        </div>
                        <div className="mt-1 flex items-center justify-between font-mono text-[11px] font-semibold tabular-nums">
                          <span className={isUp ? "text-up" : "text-down"}>
                            {formatSignedPct(sp.changePct)}
                          </span>
                          <span className="text-zinc-300">
                            {sp.volRatio.toFixed(1)}×
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}

              <SpikeCandlestickChart
                data={data}
                selectedSpikeId={selectedSpikeId}
                onSelectSpike={handleSelectSpike}
              />

              <div className="flex shrink-0 flex-col gap-2.5 rounded-[var(--radius-panel)] border border-border bg-surface-0 p-3">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="inline-flex items-center gap-1.5 font-semibold uppercase tracking-wider text-zinc-400">
                    <Activity
                      className="h-3.5 w-3.5 text-accent"
                      aria-hidden="true"
                    />
                    {t("Dòng tiền lệnh thật", "Live Tape Flow")}
                  </span>
                  <span className="font-mono tabular-nums text-zinc-400">
                    {data.tapeSummary.totalTrades.toLocaleString("en-US")}{" "}
                    {t("lệnh", "txns")}
                  </span>
                </div>

                <div>
                  <div className="mb-1.5 flex items-center justify-between font-mono text-[11px] tabular-nums">
                    <span className="inline-flex items-center gap-1 font-semibold text-up">
                      <TrendingUp className="h-3 w-3" aria-hidden="true" />
                      {data.tapeSummary.buySharePct.toFixed(1)}% (
                      {formatUsdCompact(data.tapeSummary.totalBuyUsd)})
                    </span>
                    <span className="inline-flex items-center gap-1 font-semibold text-down">
                      {formatUsdCompact(data.tapeSummary.totalSellUsd)}
                      <TrendingDown className="h-3 w-3" aria-hidden="true" />
                    </span>
                  </div>
                  <div className="flex h-2 w-full overflow-hidden rounded-full bg-down/30">
                    <div
                      className="h-full bg-up"
                      style={{
                        width: `${Math.min(100, Math.max(0, data.tapeSummary.buySharePct))}%`,
                      }}
                    />
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-2 border-t border-border pt-2.5 font-mono tabular-nums">
                  <div>
                    <div className="font-sans text-[11px] text-zinc-400">
                      {t("Dòng ròng", "Net Flow")}
                    </div>
                    <div
                      className={`text-xs font-semibold ${
                        data.tapeSummary.netFlowUsd >= 0
                          ? "text-up"
                          : "text-down"
                      }`}
                    >
                      {formatSignedUsd(data.tapeSummary.netFlowUsd)}
                    </div>
                  </div>
                  <div>
                    <div className="font-sans text-[11px] text-zinc-400">
                      GT Score
                    </div>
                    <div className="text-xs font-semibold text-zinc-100">
                      {data.tapeSummary.gtScore !== null
                        ? `${data.tapeSummary.gtScore.toFixed(1)}/100`
                        : "—"}
                    </div>
                  </div>
                  <div>
                    <div className="font-sans text-[11px] text-zinc-400">
                      Top 10
                    </div>
                    <div className="text-xs font-semibold text-zinc-100">
                      {data.tapeSummary.top10HolderPct !== null
                        ? `${data.tapeSummary.top10HolderPct.toFixed(1)}%`
                        : "—"}
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* RIGHT COLUMN: Independent scroll for Top 3 Whale Wallets + Catalyst Timeline */}
            <div className="daneon-scroll flex min-w-0 flex-col gap-2.5 @2xl:min-h-0 @2xl:overflow-y-auto @2xl:pr-0.5">
              <div className="flex flex-col gap-2.5 rounded-[var(--radius-panel)] border border-border bg-surface-2/40 p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-300">
                    {t("Top 3 Ví Gom Mạnh Nhất", "Top 3 Whale Buyers")}
                  </span>
                  <span className="font-mono text-[11px] tabular-nums text-zinc-400">
                    {data.tapeSummary.uniqueBuyers.toLocaleString("en-US")}{" "}
                    {t("ví mua", "buyers")} ·{" "}
                    {data.tapeSummary.uniqueSellers.toLocaleString("en-US")}{" "}
                    {t("ví bán", "sellers")}
                  </span>
                </div>

                <div className="flex flex-col gap-2">
                  {data.topWhaleBuyers.slice(0, 3).map((whale) => (
                    <WhaleRankCard
                      key={`${whale.rank}_${whale.address}`}
                      whale={whale}
                      onInspect={onInspectWalletAddress}
                    />
                  ))}
                  {data.topWhaleBuyers.length === 0 && (
                    <PanelState
                      status="empty"
                      compact
                      title={t(
                        "Chưa có giao dịch cá voi gần đây",
                        "No recent whale trades"
                      )}
                    />
                  )}
                </div>
              </div>

              <div className="flex flex-col gap-2.5 rounded-[var(--radius-panel)] border border-border bg-surface-2/40 p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-300">
                    {t(
                      "Dòng sự kiện đồng bộ nến",
                      "Catalyst & On-Chain Timeline"
                    )}
                  </span>
                  <span className="font-mono text-[11px] tabular-nums text-zinc-400">
                    {data.timeline.length}
                  </span>
                </div>

                <div className="flex flex-col gap-2">
                  {data.timeline.length > 0 ? (
                    data.timeline.slice(0, 6).map((ev) => (
                      <TimelineCard
                        key={ev.id}
                        ev={ev}
                        highlighted={
                          selectedSpikeId !== null &&
                          ev.spikeId === selectedSpikeId
                        }
                        onSelectSpike={handleSelectSpike}
                      />
                    ))
                  ) : (
                    <PanelState
                      status="empty"
                      compact
                      title={t(
                        "Chưa có sự kiện nổi bật",
                        "No notable timeline events"
                      )}
                    />
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default WhalePanel;
