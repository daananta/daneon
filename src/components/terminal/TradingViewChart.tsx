"use client";

import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import {
  AreaSeries,
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  LineStyle,
  PriceScaleMode,
  TickMarkType,
  createChart,
  type IChartApi,
  type ISeriesApi,
  type MouseEventParams,
  type SeriesType,
  type Time,
  type UTCTimestamp,
} from "lightweight-charts";
import {
  Activity,
  ArrowRightToLine,
  Camera,
  CandlestickChart,
  Check,
  Expand,
  Loader2,
  Maximize2,
  Minus,
  Plus,
  RefreshCw,
  Shrink,
  TrendingUp,
} from "lucide-react";
import { toast } from "sonner";
import { PanelState } from "@/components/ui/PanelState";
import { UiTooltip } from "@/components/ui/Tooltip";
import { formatSignedPct, formatUsdCompact } from "@/lib/format";
import { useLanguage } from "@/lib/i18n";
import { useLiveMintTick } from "@/lib/live-tick-hub";
import type { ChartTimeframe, TerminalCandle } from "@/terminal/types";
import {
  ChartDrawingLayer,
  ChartDrawingRail,
} from "./chart/ChartDrawingOverlay";
import type { DrawingToolId } from "./chart/drawing-types";
import { computeProIndicators } from "./chart/indicators";

export interface LivePriceTickEvent {
  priceUsd: number;
  direction: "up" | "down" | "flat";
  timestampMs: number;
  source: string;
}

export interface TradingViewChartProps {
  poolAddress: string;
  baseMint?: string;
  baseSymbol?: string;
  symbolLabel: string; // e.g. "SOL / USDC"
  dexLabel?: string;
  spotPrice?: number;
  onLivePriceTick?: (tick: LivePriceTickEvent) => void;
  enableWheelZoom?: boolean;
  updatedAt?: number | null;
  isStale?: boolean;
  onRetry?: () => void;
  compact?: boolean;
  error?: string | null;
}

type LocalTimeframe = "1s" | ChartTimeframe;
type ChartStyle = "candles" | "hollow" | "line" | "area";
type ScaleMode = "normal" | "log" | "percentage";
type QuickRangeId = "1d" | "5d" | "1m" | "3m" | "all";

const TIMEFRAMES: Array<{ value: LocalTimeframe; label: string }> = [
  { value: "1s", label: "1s" },
  { value: "1m", label: "1m" },
  { value: "5m", label: "5m" },
  { value: "15m", label: "15m" },
  { value: "1h", label: "1H" },
  { value: "4h", label: "4H" },
  { value: "1d", label: "1D" },
];

const QUICK_RANGES: Array<{
  id: QuickRangeId;
  labelVi: string;
  labelEn: string;
  tf: ChartTimeframe;
  visibleBars: number | null;
}> = [
  { id: "1d", labelVi: "1 ng", labelEn: "1D", tf: "5m", visibleBars: 288 },
  { id: "5d", labelVi: "5 ng", labelEn: "5D", tf: "15m", visibleBars: 260 },
  { id: "1m", labelVi: "1 thg", labelEn: "1M", tf: "1h", visibleBars: 260 },
  { id: "3m", labelVi: "3 thg", labelEn: "3M", tf: "4h", visibleBars: 240 },
  { id: "all", labelVi: "Tất cả", labelEn: "All", tf: "1d", visibleBars: null },
];

const BUCKET_SECONDS: Record<LocalTimeframe, number> = {
  "1s": 1,
  "1m": 60,
  "5m": 300,
  "15m": 900,
  "1h": 3600,
  "4h": 14400,
  "1d": 86400,
};

const KNOWN_SYMBOL_MINTS: Record<string, string> = {
  SOL: "So11111111111111111111111111111111111111112",
  WSOL: "So11111111111111111111111111111111111111112",
  USDC: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  USDT: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
  CBBTC: "cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij",
  WETH: "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs",
  JUP: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
  BONK: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
  WIF: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm",
  NVDAX: "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh",
  PAXG: "C6oFsE8nXRDThzrMEQ5SxaNFGKoyyfWDDVPw37JKvPTe",
  PYUSD: "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo",
  JLP: "27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4",
  MSOL: "mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So",
  JITOSOL: "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn",
  RAY: "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R",
  RENDER: "rndrizKT3MK1iimdxRdWabcF7Zg7AR5T4nud4EkHBof",
  PYTH: "HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3",
  ORCA: "orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE",
  JTO: "jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL",
};

// Strictly aligned to globals.css Decibel-inspired soft charcoal design tokens
const CHART_TOKENS = {
  surface1: "#181a1e",
  surface2: "#202227",
  border: "#2a2d34",
  gridVert: "rgba(210, 214, 224, 0.03)",
  gridHorz: "rgba(210, 214, 224, 0.04)",
  accent: "#7aa7e8",
  accentTop: "rgba(122, 167, 232, 0.16)",
  accentBottom: "rgba(122, 167, 232, 0.01)",
  up: "#89c26e",
  upVol: "rgba(137, 194, 110, 0.26)",
  down: "#de6a4f",
  downVol: "rgba(222, 106, 79, 0.26)",
  textMuted: "#7f8590",
  ma7: "#d8a45a",
  ma25: "#7f8590",
  ema20: "#7aa7e8",
  ema50: "#89c26e",
  vwap: "#d4b857",
  bbEdge: "rgba(154, 159, 168, 0.4)",
  bbMid: "rgba(154, 159, 168, 0.2)",
  rsi: "#7aa7e8",
  rsiUpper: "rgba(222, 106, 79, 0.48)",
  rsiLower: "rgba(137, 194, 110, 0.48)",
} as const;

function HollowCandlesIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M5 2v2M5 10v4" />
      <rect x="3.2" y="4" width="3.6" height="6" rx="0.6" />
      <path d="M11 3v3M11 12v2" />
      <rect x="9.2" y="6" width="3.6" height="6" rx="0.6" fill="currentColor" />
    </svg>
  );
}

function getPricePrecision(price: number): { precision: number; minMove: number } {
  if (!Number.isFinite(price) || price <= 0) {
    return { precision: 4, minMove: 0.0001 };
  }
  if (price < 0.0001) {
    const sigPrecision = Math.min(
      10,
      Math.max(2, Math.floor(-Math.log10(Math.abs(price))) + 4)
    );
    const minMove = Number((10 ** -sigPrecision).toFixed(sigPrecision));
    return { precision: sigPrecision, minMove };
  }
  if (price < 0.01) {
    const sigPrecision = Math.min(
      8,
      Math.max(6, Math.floor(-Math.log10(Math.abs(price))) + 4)
    );
    const minMove = Number((10 ** -sigPrecision).toFixed(sigPrecision));
    return { precision: sigPrecision, minMove };
  }
  if (price < 1) return { precision: 4, minMove: 0.0001 };
  return { precision: 2, minMove: 0.01 };
}

function formatAdaptivePrice(price: number, precision: number): string {
  if (!Number.isFinite(price)) return "—";
  if (price > 0 && price < 0.0001) {
    return `$${price.toFixed(precision)}`;
  }
  return `$${price.toLocaleString("en-US", {
    minimumFractionDigits: precision,
    maximumFractionDigits: precision,
  })}`;
}

function formatCountdown(remainingSec: number, tf: LocalTimeframe): string | null {
  if (tf === "1s") return null;
  const clamped = Math.max(0, Math.floor(remainingSec));
  const hrs = Math.floor(clamped / 3600);
  const mins = Math.floor((clamped % 3600) / 60);
  const secs = clamped % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  if (hrs > 0) return `${pad(hrs)}:${pad(mins)}:${pad(secs)}`;
  return `${pad(mins)}:${pad(secs)}`;
}

const EN_SHORT_MONTHS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
] as const;

function formatCompactTickMark(
  time: Time,
  tickMarkType: TickMarkType,
  locale: string
): string {
  const sec = typeof time === "number" ? time : 0;
  const d = new Date(sec * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  const isVi = locale === "vi";

  switch (tickMarkType) {
    case TickMarkType.Year:
      return String(d.getUTCFullYear());
    case TickMarkType.Month: {
      const m = d.getUTCMonth();
      // Short 3-4 char month label (e.g. "Th10", "Th11") prevents Vietnamese "Tháng 10 '26" collision
      return isVi ? `Th${m + 1}` : EN_SHORT_MONTHS[m];
    }
    case TickMarkType.DayOfMonth:
      return String(d.getUTCDate());
    case TickMarkType.TimeWithSeconds:
      return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
    case TickMarkType.Time:
    default:
      return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
  }
}

function formatUtcClock(nowMs: number): string {
  const d = new Date(nowMs);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())} UTC`;
}

interface ChartClockBarProps {
  mode: "countdown" | "utc";
  timeframe?: LocalTimeframe;
  fallbackLabel?: string;
}

/**
 * Isolated 1 Hz clock leaf component so candle-close countdown & UTC readout
 * never trigger full-tree reconciliation of TradingViewChart or ChartDrawingOverlay.
 */
const ChartClockBar = memo(function ChartClockBar({
  mode,
  timeframe = "15m",
  fallbackLabel = "Live",
}: ChartClockBarProps) {
  const [label, setLabel] = useState<string | null>(null);

  useEffect(() => {
    const bucketSec = BUCKET_SECONDS[timeframe];
    const updateClock = () => {
      const nowMs = Date.now();
      if (mode === "utc") {
        setLabel(formatUtcClock(nowMs));
      } else {
        const nowSec = Math.floor(nowMs / 1000);
        const remaining = bucketSec - (nowSec % bucketSec);
        setLabel(formatCountdown(remaining, timeframe));
      }
    };
    updateClock();
    const id = window.setInterval(updateClock, 1000);
    return () => window.clearInterval(id);
  }, [mode, timeframe]);

  if (mode === "utc") {
    if (!label) return null;
    return (
      <span className="font-mono text-[11px] tabular-nums text-zinc-400">
        {label}
      </span>
    );
  }

  return <span>{label || fallbackLabel}</span>;
});

function normalizeCandles(raw: TerminalCandle[]): TerminalCandle[] {
  const byTime = new Map<number, TerminalCandle>();
  for (const c of raw) {
    if (
      !Number.isFinite(c.time) ||
      !Number.isFinite(c.open) ||
      !Number.isFinite(c.high) ||
      !Number.isFinite(c.low) ||
      !Number.isFinite(c.close) ||
      c.open <= 0 ||
      c.high <= 0 ||
      c.low <= 0 ||
      c.close <= 0
    ) {
      continue;
    }
    const ts = Math.floor(c.time);
    byTime.set(ts, {
      time: ts,
      open: c.open,
      high: Math.max(c.high, c.open, c.close),
      low: Math.min(c.low, c.open, c.close),
      close: c.close,
      volume: Number.isFinite(c.volume) && c.volume >= 0 ? c.volume : 0,
    });
  }
  return Array.from(byTime.values()).sort((a, b) => a.time - b.time);
}

/**
 * Seeds a clean 30-second baseline for `1s` mode strictly from real latest 1m close(s)
 * with zero random noise — then live 1-second Jupiter ticks paint real bars forward.
 */
function buildOneSecondBaseline(
  minuteCandles: TerminalCandle[],
  fallbackSpot?: number
): TerminalCandle[] {
  const nowSec = Math.floor(Date.now() / 1000);
  const recent = minuteCandles.slice(-2);
  const latest = recent[recent.length - 1];
  const anchorClose =
    latest?.close ?? (fallbackSpot && fallbackSpot > 0 ? fallbackSpot : 0);
  if (anchorClose <= 0) return [];

  const baseline: TerminalCandle[] = [];
  const startSec = nowSec - 29;
  const prevClose =
    recent.length >= 2 ? recent[0].close : (latest?.open ?? anchorClose);
  const totalVolPerSec = latest && latest.volume > 0 ? latest.volume / 60 : 0;

  for (let i = 0; i < 30; i += 1) {
    const t = startSec + i;
    const frac0 = i / 30;
    const frac1 = (i + 1) / 30;
    const o = prevClose + (anchorClose - prevClose) * frac0;
    const c = prevClose + (anchorClose - prevClose) * frac1;
    baseline.push({
      time: t,
      open: o,
      high: Math.max(o, c),
      low: Math.min(o, c),
      close: c,
      volume: totalVolPerSec,
    });
  }
  return baseline;
}

export function TradingViewChart({
  poolAddress,
  baseMint,
  baseSymbol: baseSymbolProp,
  symbolLabel,
  spotPrice,
  onLivePriceTick,
  enableWheelZoom = true,
  updatedAt,
  isStale = false,
  onRetry,
  compact = false,
  error: externalError = null,
}: TradingViewChartProps) {
  const { locale, t } = useLanguage();

  // Chart display & indicator state
  const [timeframe, setTimeframe] = useState<LocalTimeframe>("15m");
  const [activeRange, setActiveRange] = useState<QuickRangeId | null>(null);
  const [chartStyle, setChartStyle] = useState<ChartStyle>("candles");
  const [scaleMode, setScaleMode] = useState<ScaleMode>("normal");
  const [autoScaleActive, setAutoScaleActive] = useState(true);
  const [liveEnabled, setLiveEnabled] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [indicatorsOpen, setIndicatorsOpen] = useState(false);

  // Pro indicator toggles
  const [showMa7, setShowMa7] = useState(true);
  const [showMa25, setShowMa25] = useState(true);
  const [showEma20, setShowEma20] = useState(false);
  const [showEma50, setShowEma50] = useState(false);
  const [showBb, setShowBb] = useState(false);
  const [showVwap, setShowVwap] = useState(false);
  const [showVolume, setShowVolume] = useState(true);
  const [showRsi, setShowRsi] = useState(false);

  // Drawing rail & layer state
  const [activeTool, setActiveTool] = useState<DrawingToolId>("cursor");
  const [magnet, setMagnet] = useState(false);
  const [drawingsHidden, setDrawingsHidden] = useState(false);
  const [drawingCount, setDrawingCount] = useState(0);
  const [drawingVersion, setDrawingVersion] = useState(0);
  const [undoSignal, setUndoSignal] = useState(0);
  const [clearSignal, setClearSignal] = useState(0);
  const [hasSelectedDrawing, setHasSelectedDrawing] = useState(false);

  // Chart API React mirrors (avoids reading refs during render for ChartDrawingLayer)
  const [chartInstance, setChartInstance] = useState<IChartApi | null>(null);
  const [mainSeriesInstance, setMainSeriesInstance] =
    useState<ISeriesApi<SeriesType> | null>(null);
  const [stageWidth, setStageWidth] = useState<number>(800);

  // Live candle & clock state (strictly scoped by poolAddress so switching coins NEVER flashes stale candles)
  const [candlePayload, setCandlePayload] = useState<{
    poolAddress: string;
    timeframe: LocalTimeframe;
    items: TerminalCandle[];
  }>({ poolAddress: "", timeframe: "15m", items: [] });
  const [liveLatestBarState, setLiveLatestBarState] = useState<{
    poolAddress: string;
    bar: TerminalCandle;
  } | null>(null);
  const [liveDirection, setLiveDirection] = useState<"up" | "down" | "flat">("flat");

  const [loading, setLoading] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [fetchErrorState, setFetchErrorState] = useState<{
    poolAddress: string;
    message: string;
  } | null>(null);
  const [fetchedAtMs, setFetchedAtMs] = useState<number | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);
  const [hoveredCandleState, setHoveredCandleState] = useState<{
    poolAddress: string;
    bar: TerminalCandle;
  } | null>(null);

  const isPoolSwitching =
    Boolean(poolAddress) && candlePayload.poolAddress !== poolAddress;
  const candles = useMemo(
    () => (isPoolSwitching ? [] : candlePayload.items),
    [isPoolSwitching, candlePayload.items]
  );
  const liveLatestBar =
    liveLatestBarState && liveLatestBarState.poolAddress === poolAddress
      ? liveLatestBarState.bar
      : null;
  const hoveredCandle =
    hoveredCandleState && hoveredCandleState.poolAddress === poolAddress
      ? hoveredCandleState.bar
      : null;
  const fetchError =
    fetchErrorState && fetchErrorState.poolAddress === poolAddress
      ? fetchErrorState.message
      : null;

  const rootRef = useRef<HTMLDivElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const mainSeriesRef = useRef<
    ISeriesApi<"Candlestick"> | ISeriesApi<"Area"> | ISeriesApi<"Line"> | null
  >(null);
  const volumeSeriesRef = useRef<ISeriesApi<"Histogram"> | null>(null);
  const overlaySeriesRef = useRef<ISeriesApi<"Line">[]>([]);
  const rsiSeriesRef = useRef<ISeriesApi<"Line"> | null>(null);

  const lastBarRef = useRef<TerminalCandle | null>(null);
  const candlesRef = useRef<TerminalCandle[]>(candles);
  const poolAddressRef = useRef(poolAddress);
  const timeframeRef = useRef<LocalTimeframe>(timeframe);
  const loadingOlderRef = useRef(false);
  const hasMoreHistoryRef = useRef(true);
  const shouldResetViewportRef = useRef(true);
  const allowScrollbackAfterMsRef = useRef(0);
  const scaleModeRef = useRef<ScaleMode>(scaleMode);
  const autoScaleActiveRef = useRef<boolean>(autoScaleActive);
  const prependRestoreRef = useRef<{
    addedCount: number;
    from: number;
    to: number;
  } | null>(null);
  const chartStyleRef = useRef<ChartStyle>(chartStyle);
  const showVolumeRef = useRef<boolean>(showVolume);
  const onLivePriceTickRef = useRef(onLivePriceTick);
  const spotPriceRef = useRef(spotPrice);
  const enableWheelZoomRef = useRef(enableWheelZoom || isFullscreen);
  const localeRef = useRef(locale);
  const pendingVisibleBarsRef = useRef<number | null>(null);
  const loadedCandlesScopeRef = useRef<string>("");
  const lastProcessedTickAtRef = useRef<number | null>(null);
  const manualRefreshRef = useRef(false);
  const candleRequestIdRef = useRef(0);
  const olderFetchAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    candlesRef.current = candles;
  }, [candles]);

  useEffect(() => {
    timeframeRef.current = timeframe;
  }, [timeframe]);

  useEffect(() => {
    chartStyleRef.current = chartStyle;
  }, [chartStyle]);

  useEffect(() => {
    showVolumeRef.current = showVolume;
  }, [showVolume]);

  useEffect(() => {
    onLivePriceTickRef.current = onLivePriceTick;
  }, [onLivePriceTick]);

  useEffect(() => {
    spotPriceRef.current = spotPrice;
  }, [spotPrice]);

  useEffect(() => {
    scaleModeRef.current = scaleMode;
  }, [scaleMode]);

  useEffect(() => {
    autoScaleActiveRef.current = autoScaleActive;
  }, [autoScaleActive]);

  // Escape exits fullscreen only when not drafting or editing a selected drawing
  useEffect(() => {
    if (!isFullscreen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.key === "Escape" &&
        activeTool === "cursor" &&
        !hasSelectedDrawing
      ) {
        setIsFullscreen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isFullscreen, activeTool, hasSelectedDrawing]);

  const baseSymbol = useMemo(() => {
    const first =
      baseSymbolProp?.trim() || symbolLabel.split("/")[0]?.trim() || "";
    return first.replace(/^\$+/, "").toUpperCase();
  }, [baseSymbolProp, symbolLabel]);

  const effectiveMint = useMemo(() => {
    const trimmed = baseMint?.trim() || "";
    if (trimmed) return trimmed;
    return KNOWN_SYMBOL_MINTS[baseSymbol] || "";
  }, [baseMint, baseSymbol]);

  const activeIndicatorCount = useMemo(() => {
    return [
      showMa7,
      showMa25,
      showEma20,
      showEma50,
      showBb,
      showVwap,
      showVolume,
      showRsi,
    ].filter(Boolean).length;
  }, [
    showMa7,
    showMa25,
    showEma20,
    showEma50,
    showBb,
    showVwap,
    showVolume,
    showRsi,
  ]);

  // Centralized 1-second live tick subscription shared across all widgets on the page
  const liveTick = useLiveMintTick(
    liveEnabled && poolAddress && effectiveMint ? effectiveMint : null,
    poolAddress
  );

  const indicators = useMemo(() => computeProIndicators(candles), [candles]);

  const candleByTime = useMemo(() => {
    const map = new Map<number, TerminalCandle>();
    for (const c of candles) map.set(c.time, c);
    return map;
  }, [candles]);

  const candleByTimeRef = useRef<Map<number, TerminalCandle>>(candleByTime);
  useEffect(() => {
    candleByTimeRef.current = candleByTime;
  }, [candleByTime]);

  // Clear stale crosshair hover & pool-scoped refs immediately whenever active poolAddress changes
  useEffect(() => {
    const prevPool = poolAddressRef.current;
    poolAddressRef.current = poolAddress;
    if (prevPool !== poolAddress) {
      candlesRef.current = [];
      candleByTimeRef.current = new Map();
      lastBarRef.current = null;
      loadedCandlesScopeRef.current = "";
      chartRef.current?.clearCrosshairPosition();
      queueMicrotask(() => {
        if (poolAddressRef.current !== poolAddress) return;
        setHoveredCandleState(null);
        setLiveLatestBarState(null);
      });
    }
  }, [poolAddress]);

  // Anchor series precision strictly on loaded candles / spotPrice (NEVER liveLatestBar)
  const referencePrice = useMemo(() => {
    if (candles.length > 0) return candles[candles.length - 1].close;
    return spotPrice ?? 1;
  }, [candles, spotPrice]);

  const { precision: pricePrecision, minMove: priceMinMove } =
    getPricePrecision(referencePrice);

  // Fetch multi-timeframe candles from CoinGecko Pro Terminal API
  useEffect(() => {
    if (!poolAddress) return;
    const reqId = ++candleRequestIdRef.current;
    olderFetchAbortRef.current?.abort();
    olderFetchAbortRef.current = null;
    const controller = new AbortController();

    const load = async () => {
      setLoading(true);
      setLoadingOlder(false);
      loadingOlderRef.current = false;
      hasMoreHistoryRef.current = timeframe !== "1s";
      prependRestoreRef.current = null;
      loadedCandlesScopeRef.current = "";
      shouldResetViewportRef.current = true;
      setFetchErrorState(null);
      lastBarRef.current = null;
      lastProcessedTickAtRef.current = null;
      setLiveLatestBarState(null);
      setHoveredCandleState(null);
      setLiveDirection("flat");
      chartRef.current?.clearCrosshairPosition();
      setCandlePayload((prev) =>
        prev.poolAddress === poolAddress
          ? prev
          : { poolAddress: "", timeframe, items: [] }
      );
      try {
        const apiTf: ChartTimeframe = timeframe === "1s" ? "1m" : timeframe;
        const apiLimit = timeframe === "1s" ? 30 : timeframe === "1d" ? 365 : 500;
        const res = await fetch(
          `/api/terminal/candles?pool=${encodeURIComponent(poolAddress)}&tf=${apiTf}&limit=${apiLimit}`,
          { signal: controller.signal }
        );
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const json = (await res.json()) as {
          candles?: TerminalCandle[];
          source?: string;
          error?: string;
        };
        if (
          controller.signal.aborted ||
          candleRequestIdRef.current !== reqId ||
          poolAddressRef.current !== poolAddress
        ) {
          return;
        }
        const rawClean = normalizeCandles(json.candles ?? []);
        const finalCandles =
          timeframe === "1s"
            ? buildOneSecondBaseline(rawClean, spotPriceRef.current)
            : rawClean;

        loadedCandlesScopeRef.current = `${poolAddress}:${timeframe}`;
        setCandlePayload({ poolAddress, timeframe, items: finalCandles });
        allowScrollbackAfterMsRef.current = Date.now() + 900;
        lastBarRef.current =
          finalCandles.length > 0 ? finalCandles[finalCandles.length - 1] : null;
        setFetchedAtMs(Date.now());
        setHoveredCandleState(null);

        if (finalCandles.length === 0 && json.error) {
          setFetchErrorState({ poolAddress, message: json.error });
        }
      } catch (err) {
        if (
          (err as { name?: string })?.name === "AbortError" ||
          controller.signal.aborted ||
          candleRequestIdRef.current !== reqId ||
          poolAddressRef.current !== poolAddress
        ) {
          return;
        }
        const msg =
          err instanceof Error ? err.message : "Failed to load live candles";
        setFetchErrorState({ poolAddress, message: msg });
        if (manualRefreshRef.current) {
          toast.error(
            t("Không thể tải lại dữ liệu nến", "Failed to refresh chart candles"),
            { description: msg }
          );
        }
      } finally {
        manualRefreshRef.current = false;
        if (
          !controller.signal.aborted &&
          candleRequestIdRef.current === reqId
        ) {
          setLoading(false);
        }
      }
    };

    void load();
    return () => {
      controller.abort();
      olderFetchAbortRef.current?.abort();
      olderFetchAbortRef.current = null;
    };
  }, [poolAddress, timeframe, refreshTick, t]);

  // Infinite historical scrollback: fetch older OHLCV pages when user pans near oldest loaded bar
  const loadOlderCandles = useCallback(async () => {
    const activePool = poolAddressRef.current;
    const activeTf = timeframeRef.current;
    const reqIdAtStart = candleRequestIdRef.current;
    const current = candlesRef.current;
    if (
      !activePool ||
      activeTf === "1s" ||
      loadingOlderRef.current ||
      !hasMoreHistoryRef.current ||
      current.length < 15
    ) {
      return;
    }

    const oldestTime = current[0]?.time;
    if (!oldestTime || !Number.isFinite(oldestTime)) return;

    const controller = new AbortController();
    olderFetchAbortRef.current?.abort();
    olderFetchAbortRef.current = controller;

    loadingOlderRef.current = true;
    setLoadingOlder(true);
    try {
      const apiTf: ChartTimeframe = activeTf;
      const limit = apiTf === "1d" ? 365 : 500;
      const res = await fetch(
        `/api/terminal/candles?pool=${encodeURIComponent(activePool)}&tf=${apiTf}&limit=${limit}&before=${oldestTime}`,
        { signal: controller.signal }
      );
      if (!res.ok) return;
      const json = (await res.json()) as { candles?: TerminalCandle[] };
      // Abort merge if user switched pool or timeframe while loading
      if (
        controller.signal.aborted ||
        candleRequestIdRef.current !== reqIdAtStart ||
        poolAddressRef.current !== activePool ||
        timeframeRef.current !== activeTf
      ) {
        return;
      }

      const incoming = normalizeCandles(json.candles ?? []).filter(
        (c) => c.time < oldestTime
      );
      if (incoming.length === 0) {
        hasMoreHistoryRef.current = false;
        return;
      }

      const curRange = chartRef.current?.timeScale().getVisibleLogicalRange();
      if (curRange) {
        prependRestoreRef.current = {
          addedCount: incoming.length,
          from: curRange.from,
          to: curRange.to,
        };
      }

      setCandlePayload((prev) => {
        if (prev.poolAddress !== activePool || prev.timeframe !== activeTf) {
          return prev;
        }
        const merged = normalizeCandles([
          ...incoming,
          ...prev.items,
          ...(lastBarRef.current ? [lastBarRef.current] : []),
        ]);
        return { ...prev, items: merged };
      });
    } catch {
      // Non-fatal: user can pan again to retry
    } finally {
      if (olderFetchAbortRef.current === controller) {
        olderFetchAbortRef.current = null;
        loadingOlderRef.current = false;
        setLoadingOlder(false);
      }
    }
  }, []);

  const loadOlderCandlesRef = useRef(loadOlderCandles);
  useEffect(() => {
    loadOlderCandlesRef.current = loadOlderCandles;
  }, [loadOlderCandles]);

  // Initialize TradingView lightweight-charts v5 instance once on mount
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let disposed = false;

    const chart = createChart(container, {
      width: Math.max(container.clientWidth, 240),
      height: Math.max(container.clientHeight, 200),
      layout: {
        background: { type: ColorType.Solid, color: CHART_TOKENS.surface1 },
        textColor: CHART_TOKENS.textMuted,
        fontSize: 11,
        fontFamily:
          "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
        attributionLogo: false,
      },
      localization: {
        locale: localeRef.current === "vi" ? "vi-VN" : "en-US",
      },
      grid: {
        vertLines: { color: CHART_TOKENS.gridVert },
        horzLines: { color: CHART_TOKENS.gridHorz },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: {
          color: "rgba(148, 163, 184, 0.35)",
          labelBackgroundColor: CHART_TOKENS.surface2,
        },
        horzLine: {
          color: "rgba(148, 163, 184, 0.35)",
          labelBackgroundColor: CHART_TOKENS.surface2,
        },
      },
      rightPriceScale: {
        borderColor: CHART_TOKENS.border,
        scaleMargins: { top: 0.21, bottom: 0.22 },
      },
      timeScale: {
        borderColor: CHART_TOKENS.border,
        timeVisible: true,
        secondsVisible: false,
        rightOffset: 6,
        barSpacing: 7,
        fixLeftEdge: false,
        tickMarkFormatter: (time: Time, tickMarkType: TickMarkType) =>
          formatCompactTickMark(time, tickMarkType, localeRef.current),
      },
      // Drag & 2-finger trackpad horizontal swipe pan smoothly; vertical wheel/pinch zoom when enabled
      handleScroll: {
        mouseWheel: enableWheelZoomRef.current,
        pressedMouseMove: true,
        horzTouchDrag: true,
        vertTouchDrag: false,
      },
      handleScale: {
        mouseWheel: enableWheelZoomRef.current,
        pinch: enableWheelZoomRef.current,
        axisPressedMouseMove: { time: true, price: true },
        axisDoubleClickReset: { time: true, price: true },
      },
    });

    const volSeries = chart.addSeries(HistogramSeries, {
      priceFormat: { type: "volume" },
      priceScaleId: "volume",
      lastValueVisible: false,
      priceLineVisible: false,
    });
    chart.priceScale("volume").applyOptions({
      scaleMargins: { top: 0.8, bottom: 0 },
    });

    const handleCrosshair = (param: MouseEventParams<Time>) => {
      if (!param.point || param.time === undefined) {
        setHoveredCandleState(null);
        return;
      }
      const expectedScope = `${poolAddressRef.current}:${timeframeRef.current}`;
      if (loadedCandlesScopeRef.current !== expectedScope) {
        setHoveredCandleState(null);
        return;
      }
      // Ignore synthetic crosshair notifications fired during setData/resize without active pointer movement
      if (!param.sourceEvent) {
        return;
      }
      if (typeof param.time === "number") {
        const matched = candleByTimeRef.current.get(param.time) ?? null;
        setHoveredCandleState(
          matched ? { poolAddress: poolAddressRef.current, bar: matched } : null
        );
      } else {
        setHoveredCandleState(null);
      }
    };

    let rafId: number | null = null;
    const handleVisibleLogicalRangeChange = (
      range: { from: number; to: number } | null
    ) => {
      if (
        !disposed &&
        range &&
        range.from < 20 &&
        !shouldResetViewportRef.current &&
        Date.now() >= allowScrollbackAfterMsRef.current &&
        !loadingOlderRef.current &&
        hasMoreHistoryRef.current &&
        candlesRef.current.length >= 15
      ) {
        void loadOlderCandlesRef.current();
      }
      if (rafId !== null || disposed) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        if (!disposed) {
          setDrawingVersion((v) => v + 1);
        }
      });
    };

    chart.subscribeCrosshairMove(handleCrosshair);
    chart
      .timeScale()
      .subscribeVisibleLogicalRangeChange(handleVisibleLogicalRangeChange);

    chartRef.current = chart;
    volumeSeriesRef.current = volSeries;
    queueMicrotask(() => {
      if (!disposed) {
        setChartInstance(chart);
        setStageWidth(container.clientWidth || 800);
      }
    });

    let resizeRafId: number | null = null;
    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const w = Math.floor(entry.contentRect.width);
      const h = Math.floor(entry.contentRect.height);
      if (w <= 0 || h <= 0) return;
      if (resizeRafId !== null) window.cancelAnimationFrame(resizeRafId);
      resizeRafId = window.requestAnimationFrame(() => {
        resizeRafId = null;
        if (disposed || !chartRef.current) return;
        chartRef.current.applyOptions({ width: w, height: h });
        setStageWidth(w);
        handleVisibleLogicalRangeChange(null);
      });
    });
    ro.observe(container);

    return () => {
      disposed = true;
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      if (resizeRafId !== null) window.cancelAnimationFrame(resizeRafId);
      ro.disconnect();
      chart.unsubscribeCrosshairMove(handleCrosshair);
      chart
        .timeScale()
        .unsubscribeVisibleLogicalRangeChange(handleVisibleLogicalRangeChange);
      chart.remove();
      chartRef.current = null;
      mainSeriesRef.current = null;
      volumeSeriesRef.current = null;
      overlaySeriesRef.current = [];
      rsiSeriesRef.current = null;
    };
  }, []);

  // Track root container width via rAF so drawing rail & toolbar adapt with 0 ResizeObserver loop warnings
  const [rootWidth, setRootWidth] = useState<number>(800);
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    let disposed = false;
    let rafId: number | null = null;
    const ro = new ResizeObserver((entries) => {
      const w = Math.floor(entries[0]?.contentRect.width ?? 0);
      if (w <= 0) return;
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        if (!disposed) setRootWidth(w);
      });
    });
    ro.observe(el);
    return () => {
      disposed = true;
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, []);

  // Reactively sync Lightweight Charts X-axis & date locale with VI | EN toggle
  useEffect(() => {
    localeRef.current = locale;
    chartRef.current?.applyOptions({
      localization: {
        locale: locale === "vi" ? "vi-VN" : "en-US",
      },
      timeScale: {
        tickMarkFormatter: (time: Time, tickMarkType: TickMarkType) =>
          formatCompactTickMark(time, tickMarkType, locale),
      },
    });
  }, [locale]);

  // Update wheel/pinch zoom & horizontal trackpad swipe options reactively
  const effectiveWheelZoom = enableWheelZoom || isFullscreen;
  useEffect(() => {
    enableWheelZoomRef.current = effectiveWheelZoom;
    chartRef.current?.applyOptions({
      handleScroll: {
        mouseWheel: effectiveWheelZoom,
      },
      handleScale: {
        mouseWheel: effectiveWheelZoom,
        pinch: effectiveWheelZoom,
      },
    });
  }, [effectiveWheelZoom]);

  // Update price scale mode (Normal / Logarithmic / Percentage) strictly on Pane 0; keep RSI Pane 1 isolated in Normal 0..100
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const mode =
      scaleMode === "log"
        ? PriceScaleMode.Logarithmic
        : scaleMode === "percentage"
          ? PriceScaleMode.Percentage
          : PriceScaleMode.Normal;
    chart.priceScale("right", 0).applyOptions({
      mode,
      autoScale: autoScaleActive,
    });
    if (rsiSeriesRef.current) {
      rsiSeriesRef.current.priceScale().applyOptions({
        mode: PriceScaleMode.Normal,
        autoScale: true,
        scaleMargins: { top: 0.14, bottom: 0.14 },
      });
    }
    queueMicrotask(() => setDrawingVersion((v) => v + 1));
  }, [scaleMode, autoScaleActive]);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    chart.timeScale().applyOptions({
      timeVisible: timeframe !== "1d",
      secondsVisible: timeframe === "1s",
    });
  }, [timeframe]);

  // Sync main price series (Candles | Hollow | Line | Area) + volume + overlays + RSI sub-pane
  useEffect(() => {
    const chart = chartRef.current;
    const volSeries = volumeSeriesRef.current;
    if (!chart || !volSeries) return;
    let cancelled = false;

    if (mainSeriesRef.current) {
      try {
        chart.removeSeries(mainSeriesRef.current);
      } catch {
        // Ignore if already removed
      }
      mainSeriesRef.current = null;
    }

    for (const s of overlaySeriesRef.current) {
      try {
        chart.removeSeries(s);
      } catch {
        // Ignore
      }
    }
    overlaySeriesRef.current = [];

    if (rsiSeriesRef.current) {
      try {
        chart.removeSeries(rsiSeriesRef.current);
      } catch {
        // Ignore
      }
      rsiSeriesRef.current = null;
    }
    if ((!showRsi || indicators.rsi14.length === 0) && chart.panes().length > 1) {
      try {
        chart.removePane(1);
      } catch {
        // Ignore
      }
    }

    const priceFormat = {
      type: "price" as const,
      precision: pricePrecision,
      minMove: priceMinMove,
    };

    let nextMain:
      | ISeriesApi<"Candlestick">
      | ISeriesApi<"Area">
      | ISeriesApi<"Line">;

    if (chartStyle === "candles" || chartStyle === "hollow") {
      const candleSeries = chart.addSeries(CandlestickSeries, {
        upColor: chartStyle === "hollow" ? "transparent" : CHART_TOKENS.up,
        downColor: CHART_TOKENS.down,
        borderUpColor: CHART_TOKENS.up,
        borderDownColor: CHART_TOKENS.down,
        wickUpColor: CHART_TOKENS.up,
        wickDownColor: CHART_TOKENS.down,
        priceFormat,
      });
      candleSeries.setData(
        candles.map((c) => ({
          time: c.time as UTCTimestamp,
          open: c.open,
          high: c.high,
          low: c.low,
          close: c.close,
        }))
      );
      nextMain = candleSeries;
    } else if (chartStyle === "line") {
      const lineSeries = chart.addSeries(LineSeries, {
        color: CHART_TOKENS.accent,
        lineWidth: 2,
        priceFormat,
      });
      lineSeries.setData(
        candles.map((c) => ({
          time: c.time as UTCTimestamp,
          value: c.close,
        }))
      );
      nextMain = lineSeries;
    } else {
      const areaSeries = chart.addSeries(AreaSeries, {
        lineColor: CHART_TOKENS.accent,
        topColor: CHART_TOKENS.accentTop,
        bottomColor: CHART_TOKENS.accentBottom,
        lineWidth: 2,
        priceFormat,
      });
      areaSeries.setData(
        candles.map((c) => ({
          time: c.time as UTCTimestamp,
          value: c.close,
        }))
      );
      nextMain = areaSeries;
    }

    mainSeriesRef.current = nextMain;

    if (showVolume) {
      volSeries.setData(
        candles.map((c) => ({
          time: c.time as UTCTimestamp,
          value: c.volume,
          color: c.close >= c.open ? CHART_TOKENS.upVol : CHART_TOKENS.downVol,
        }))
      );
    } else {
      volSeries.setData([]);
    }

    lastBarRef.current = candles.length > 0 ? candles[candles.length - 1] : null;

    const newOverlays: ISeriesApi<"Line">[] = [];
    const baseLineOpts = {
      lineWidth: 1 as const,
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: false,
      priceFormat,
    };

    if (showMa7 && indicators.ma7.length > 0) {
      const s7 = chart.addSeries(LineSeries, {
        ...baseLineOpts,
        color: CHART_TOKENS.ma7,
      });
      s7.setData(indicators.ma7);
      newOverlays.push(s7);
    }

    if (showMa25 && indicators.ma25.length > 0) {
      const s25 = chart.addSeries(LineSeries, {
        ...baseLineOpts,
        color: CHART_TOKENS.ma25,
      });
      s25.setData(indicators.ma25);
      newOverlays.push(s25);
    }

    if (showEma20 && indicators.ema20.length > 0) {
      const sEma20 = chart.addSeries(LineSeries, {
        ...baseLineOpts,
        color: CHART_TOKENS.ema20,
      });
      sEma20.setData(indicators.ema20);
      newOverlays.push(sEma20);
    }

    if (showEma50 && indicators.ema50.length > 0) {
      const sEma50 = chart.addSeries(LineSeries, {
        ...baseLineOpts,
        color: CHART_TOKENS.ema50,
      });
      sEma50.setData(indicators.ema50);
      newOverlays.push(sEma50);
    }

    if (showVwap && indicators.vwap.length > 0) {
      const sVwap = chart.addSeries(LineSeries, {
        ...baseLineOpts,
        color: CHART_TOKENS.vwap,
        lineStyle: LineStyle.Dashed,
      });
      sVwap.setData(indicators.vwap);
      newOverlays.push(sVwap);
    }

    if (showBb && indicators.bbUpper.length > 0) {
      const sUpper = chart.addSeries(LineSeries, {
        ...baseLineOpts,
        color: CHART_TOKENS.bbEdge,
        lineStyle: LineStyle.Dashed,
      });
      const sMid = chart.addSeries(LineSeries, {
        ...baseLineOpts,
        color: CHART_TOKENS.bbMid,
        lineStyle: LineStyle.Dotted,
      });
      const sLower = chart.addSeries(LineSeries, {
        ...baseLineOpts,
        color: CHART_TOKENS.bbEdge,
        lineStyle: LineStyle.Dashed,
      });
      sUpper.setData(indicators.bbUpper);
      sMid.setData(indicators.bbMiddle);
      sLower.setData(indicators.bbLower);
      newOverlays.push(sUpper, sMid, sLower);
    }

    overlaySeriesRef.current = newOverlays;

    // Native Lightweight Charts v5 Second Pane for RSI(14) — isolated strictly in Normal 0..100 mode
    if (showRsi && indicators.rsi14.length > 0) {
      const rsiSeries = chart.addSeries(
        LineSeries,
        {
          color: CHART_TOKENS.rsi,
          lineWidth: 2,
          priceScaleId: "right",
          lastValueVisible: true,
          priceLineVisible: false,
          priceFormat: { type: "price", precision: 1, minMove: 0.1 },
          autoscaleInfoProvider: () => ({
            priceRange: { minValue: 0, maxValue: 100 },
          }),
        },
        1
      );
      rsiSeries.setData(indicators.rsi14);
      rsiSeries.priceScale().applyOptions({
        mode: PriceScaleMode.Normal,
        autoScale: true,
        scaleMargins: { top: 0.14, bottom: 0.14 },
      });
      rsiSeries.createPriceLine({
        price: 70,
        color: CHART_TOKENS.rsiUpper,
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: false,
        title: "",
      });
      rsiSeries.createPriceLine({
        price: 30,
        color: CHART_TOKENS.rsiLower,
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: false,
        title: "",
      });
      const panes = chart.panes();
      const mainPane = panes[0];
      const rsiPane = panes[1];
      if (mainPane && rsiPane) {
        mainPane.setStretchFactor(3.4);
        rsiPane.setStretchFactor(1);
        const totalChartH = Math.max(containerRef.current?.clientHeight ?? 360, 220);
        const targetRsiH = Math.max(68, Math.min(110, Math.round(totalChartH * 0.22)));
        rsiPane.setHeight(targetRsiH);
      }
      rsiSeriesRef.current = rsiSeries;
    }

    // Re-apply active price scale mode on Pane 0 after series rebuild so % / log never resets silently
    const activeScaleMode =
      scaleModeRef.current === "log"
        ? PriceScaleMode.Logarithmic
        : scaleModeRef.current === "percentage"
          ? PriceScaleMode.Percentage
          : PriceScaleMode.Normal;
    chart.priceScale("right", 0).applyOptions({
      mode: activeScaleMode,
      autoScale: autoScaleActiveRef.current,
    });

    const candlesMatchActiveScope =
      loadedCandlesScopeRef.current === `${poolAddress}:${timeframe}`;

    if (candles.length > 0 && candlesMatchActiveScope) {
      const prependRestore = prependRestoreRef.current;
      const requestedBars = pendingVisibleBarsRef.current;
      prependRestoreRef.current = null;
      pendingVisibleBarsRef.current = null;

      if (prependRestore) {
        // Preserve exact candle position when prepending older history (zero viewport jump!)
        chart.timeScale().setVisibleLogicalRange({
          from: prependRestore.from + prependRestore.addedCount,
          to: prependRestore.to + prependRestore.addedCount,
        });
      } else if (requestedBars !== null && candles.length > requestedBars) {
        shouldResetViewportRef.current = false;
        chart.timeScale().setVisibleLogicalRange({
          from: Math.max(0, candles.length - requestedBars),
          to: candles.length + 6,
        });
      } else if (shouldResetViewportRef.current) {
        shouldResetViewportRef.current = false;
        chart.clearCrosshairPosition();
        const defaultWindow = timeframe === "1s" ? 30 : 140;
        if (candles.length > defaultWindow) {
          chart.timeScale().setVisibleLogicalRange({
            from: Math.max(0, candles.length - defaultWindow),
            to: candles.length + 6,
          });
        } else {
          chart.timeScale().fitContent();
        }
        queueMicrotask(() => {
          if (!cancelled) {
            setHoveredCandleState(null);
          }
        });
      }
    }

    queueMicrotask(() => {
      if (!cancelled) {
        setMainSeriesInstance(nextMain as ISeriesApi<SeriesType>);
        setDrawingVersion((v) => v + 1);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [
    poolAddress,
    candles,
    timeframe,
    chartStyle,
    showMa7,
    showMa25,
    showEma20,
    showEma50,
    showBb,
    showVwap,
    showVolume,
    showRsi,
    indicators,
    pricePrecision,
    priceMinMove,
  ]);

  // Apply ticks from centralized Live Tick Hub onto active candle in place
  useEffect(() => {
    if (!liveEnabled || !poolAddress) return;
    const priceUsd = liveTick.priceUsd;
    const timestampMs = liveTick.updatedAt;
    if (
      priceUsd === null ||
      timestampMs === null ||
      !Number.isFinite(priceUsd) ||
      priceUsd <= 0 ||
      timestampMs === lastProcessedTickAtRef.current
    ) {
      return;
    }

    lastProcessedTickAtRef.current = timestampMs;

    // Guard against corrupt/illiquid/mismatched-decimal outlier ticks (>4x or <0.25x ref price)
    const refPrice = lastBarRef.current?.close ?? spotPriceRef.current ?? 0;
    if (refPrice > 0) {
      const ratio = priceUsd / refPrice;
      if (ratio < 0.25 || ratio > 4) {
        return;
      }
    }

    const direction = liveTick.direction ?? "flat";
    const tickSource = liveTick.source || "Jupiter · Solana";
    const activeScope = `${poolAddress}:${timeframe}`;

    // Wait until this pool's historical candles finish loading before painting live ticks onto the canvas,
    // so switching coins never prematurely dismisses the skeleton or draws an isolated tick bar.
    if (loadedCandlesScopeRef.current !== activeScope) {
      queueMicrotask(() => {
        if (poolAddressRef.current !== poolAddress) return;
        setLiveDirection(direction);
        onLivePriceTickRef.current?.({
          priceUsd,
          direction,
          timestampMs,
          source: tickSource,
        });
      });
      return;
    }

    const bucketSec = BUCKET_SECONDS[timeframe];
    const tickSec = Math.floor(timestampMs / 1000);
    const barTime = Math.floor(tickSec / bucketSec) * bucketSec;

    const last = lastBarRef.current;
    let nextBar: TerminalCandle;
    if (!last) {
      nextBar = {
        time: barTime,
        open: priceUsd,
        high: priceUsd,
        low: priceUsd,
        close: priceUsd,
        volume: 0,
      };
    } else if (barTime > last.time) {
      nextBar = {
        time: barTime,
        open: last.close,
        high: Math.max(last.close, priceUsd),
        low: Math.min(last.close, priceUsd),
        close: priceUsd,
        volume: 0,
      };
    } else {
      nextBar = {
        time: last.time,
        open: last.open,
        high: Math.max(last.high, priceUsd),
        low: Math.min(last.low, priceUsd),
        close: priceUsd,
        volume: last.volume,
      };
    }

    lastBarRef.current = nextBar;
    candleByTimeRef.current.set(nextBar.time, nextBar);

    const mainSeries = mainSeriesRef.current;
    if (mainSeries) {
      try {
        if (
          chartStyleRef.current === "candles" ||
          chartStyleRef.current === "hollow"
        ) {
          (mainSeries as ISeriesApi<"Candlestick">).update({
            time: nextBar.time as UTCTimestamp,
            open: nextBar.open,
            high: nextBar.high,
            low: nextBar.low,
            close: nextBar.close,
          });
        } else if (chartStyleRef.current === "line") {
          (mainSeries as ISeriesApi<"Line">).update({
            time: nextBar.time as UTCTimestamp,
            value: nextBar.close,
          });
        } else {
          (mainSeries as ISeriesApi<"Area">).update({
            time: nextBar.time as UTCTimestamp,
            value: nextBar.close,
          });
        }
      } catch {
        // Ignore transient update errors during timeframe transitions
      }
    }

    const volSeries = volumeSeriesRef.current;
    if (volSeries && showVolumeRef.current) {
      try {
        volSeries.update({
          time: nextBar.time as UTCTimestamp,
          value: nextBar.volume,
          color:
            nextBar.close >= nextBar.open
              ? CHART_TOKENS.upVol
              : CHART_TOKENS.downVol,
        });
      } catch {
        // Ignore transient volume update errors
      }
    }

    queueMicrotask(() => {
      if (poolAddressRef.current !== poolAddress) return;
      setLiveLatestBarState({ poolAddress, bar: nextBar });
      setHoveredCandleState((cur) =>
        cur && cur.poolAddress === poolAddress && cur.bar.time === nextBar.time
          ? { poolAddress, bar: nextBar }
          : cur
      );
      setLiveDirection(direction);
      setDrawingVersion((v) => v + 1);
      onLivePriceTickRef.current?.({
        priceUsd,
        direction,
        timestampMs,
        source: tickSource,
      });
    });
  }, [liveEnabled, poolAddress, timeframe, liveTick]);

  // Interactive Zoom & Navigation Helpers
  const handleZoomBy = useCallback((factor: number) => {
    const chart = chartRef.current;
    if (!chart) return;
    const range = chart.timeScale().getVisibleLogicalRange();
    if (!range) return;
    const span = Math.max(8, range.to - range.from);
    const center = (range.from + range.to) / 2;
    const nextHalf = Math.max(6, (span * factor) / 2);
    chart.timeScale().setVisibleLogicalRange({
      from: center - nextHalf,
      to: center + nextHalf,
    });
  }, []);

  const handleAutoFit = useCallback(() => {
    const chart = chartRef.current;
    if (!chart) return;
    chart.priceScale("right", 0).applyOptions({ autoScale: true });
    if (rsiSeriesRef.current) {
      rsiSeriesRef.current.priceScale().applyOptions({
        mode: PriceScaleMode.Normal,
        autoScale: true,
        scaleMargins: { top: 0.14, bottom: 0.14 },
      });
    }
    chart.timeScale().fitContent();
    setAutoScaleActive(true);
    setDrawingVersion((v) => v + 1);
  }, []);

  const handleAutoReset = useCallback(() => {
    setScaleMode("normal");
    setAutoScaleActive(true);
    const chart = chartRef.current;
    if (!chart) return;
    chart.priceScale("right", 0).applyOptions({
      mode: PriceScaleMode.Normal,
      autoScale: true,
    });
    if (rsiSeriesRef.current) {
      rsiSeriesRef.current.priceScale().applyOptions({
        mode: PriceScaleMode.Normal,
        autoScale: true,
        scaleMargins: { top: 0.14, bottom: 0.14 },
      });
    }
    chart.timeScale().fitContent();
    setDrawingVersion((v) => v + 1);
  }, []);

  const handleJumpLatest = useCallback(() => {
    chartRef.current?.timeScale().scrollToRealTime();
  }, []);

  const handleQuickRange = useCallback(
    (preset: (typeof QUICK_RANGES)[number]) => {
      setActiveRange(preset.id);
      if (timeframe === preset.tf) {
        const chart = chartRef.current;
        if (!chart) return;
        if (preset.visibleBars !== null && candles.length > preset.visibleBars) {
          chart.timeScale().setVisibleLogicalRange({
            from: candles.length - preset.visibleBars,
            to: candles.length + 5,
          });
        } else {
          chart.timeScale().fitContent();
        }
      } else {
        pendingVisibleBarsRef.current = preset.visibleBars;
        setTimeframe(preset.tf);
      }
    },
    [timeframe, candles.length]
  );

  const handleScreenshot = useCallback(() => {
    const chart = chartRef.current;
    if (!chart) return;
    try {
      const canvas = chart.takeScreenshot();
      const dataUrl = canvas.toDataURL("image/png");
      const link = document.createElement("a");
      link.download = `${(baseSymbol || "solana").toLowerCase()}-chart.png`;
      link.href = dataUrl;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      toast.success(t("Đã lưu ảnh biểu đồ PNG", "Chart PNG downloaded"));
    } catch {
      toast.error(
        t("Không thể chụp ảnh biểu đồ", "Unable to capture chart screenshot")
      );
    }
  }, [baseSymbol, t]);

  const handleManualRefresh = useCallback(() => {
    manualRefreshRef.current = true;
    setRefreshTick((v) => v + 1);
    onRetry?.();
  }, [onRetry]);

  const displayedCandle = useMemo(() => {
    if (hoveredCandle) return hoveredCandle;
    if (liveLatestBar) return liveLatestBar;
    return candles.length > 0 ? candles[candles.length - 1] : null;
  }, [hoveredCandle, liveLatestBar, candles]);

  const candleDeltaPct = useMemo(() => {
    if (!displayedCandle || displayedCandle.open <= 0) return 0;
    return (
      ((displayedCandle.close - displayedCandle.open) / displayedCandle.open) *
      100
    );
  }, [displayedCandle]);

  const activeMa7 = displayedCandle
    ? indicators.ma7Map.get(displayedCandle.time)
    : undefined;
  const activeMa25 = displayedCandle
    ? indicators.ma25Map.get(displayedCandle.time)
    : undefined;
  const activeEma20 = displayedCandle
    ? indicators.ema20Map.get(displayedCandle.time)
    : undefined;
  const activeEma50 = displayedCandle
    ? indicators.ema50Map.get(displayedCandle.time)
    : undefined;
  const activeVwap = displayedCandle
    ? indicators.vwapMap.get(displayedCandle.time)
    : undefined;
  const activeRsi14 = displayedCandle
    ? indicators.rsi14Map.get(displayedCandle.time)
    : undefined;

  const activeError = externalError || fetchError;
  const effectiveUpdatedAt = updatedAt ?? liveTick.updatedAt ?? fetchedAtMs;
  const showDrawingRail = isFullscreen || (!compact && rootWidth >= 480);
  const isNarrowToolbar = !isFullscreen && rootWidth < 740;
  const isCompactStyleMenu = !isFullscreen && rootWidth < 640;
  const hideLiveCountdown = !isFullscreen && rootWidth < 680;
  const isNarrowLegend = !isFullscreen && stageWidth < 520;

  const cycleChartStyle = () => {
    const order: ChartStyle[] = ["candles", "hollow", "line", "area"];
    const nextIdx = (order.indexOf(chartStyle) + 1) % order.length;
    setChartStyle(order[nextIdx]);
  };

  const overlayToggles: Array<{
    key: string;
    label: string;
    dotColor: string;
    checked: boolean;
    onToggle: () => void;
  }> = [
    {
      key: "ma7",
      label: "MA 7",
      dotColor: CHART_TOKENS.ma7,
      checked: showMa7,
      onToggle: () => setShowMa7((v) => !v),
    },
    {
      key: "ma25",
      label: "MA 25",
      dotColor: CHART_TOKENS.ma25,
      checked: showMa25,
      onToggle: () => setShowMa25((v) => !v),
    },
    {
      key: "ema20",
      label: "EMA 20",
      dotColor: CHART_TOKENS.ema20,
      checked: showEma20,
      onToggle: () => setShowEma20((v) => !v),
    },
    {
      key: "ema50",
      label: "EMA 50",
      dotColor: CHART_TOKENS.ema50,
      checked: showEma50,
      onToggle: () => setShowEma50((v) => !v),
    },
    {
      key: "bb",
      label: "Bollinger Bands (20, 2)",
      dotColor: CHART_TOKENS.textMuted,
      checked: showBb,
      onToggle: () => setShowBb((v) => !v),
    },
    {
      key: "vwap",
      label: "VWAP",
      dotColor: CHART_TOKENS.vwap,
      checked: showVwap,
      onToggle: () => setShowVwap((v) => !v),
    },
    {
      key: "volume",
      label: t("Khối lượng (Volume)", "Volume"),
      dotColor: CHART_TOKENS.up,
      checked: showVolume,
      onToggle: () => setShowVolume((v) => !v),
    },
  ];

  return (
    <div
      ref={rootRef}
      data-chart-fullscreen={isFullscreen ? "true" : undefined}
      className={
        isFullscreen
          ? "fixed inset-0 z-[105] flex h-dvh w-dvw flex-col overflow-hidden bg-surface-1"
          : "relative flex h-full w-full flex-col overflow-hidden bg-surface-1"
      }
    >
      {/* Top Pro Chart Toolbar */}
      <div className="flex h-8 shrink-0 items-center justify-between gap-1 overflow-hidden border-b border-border bg-surface-1 px-2">
        <div className="nodrag nopan flex min-w-0 flex-1 items-center gap-1 overflow-hidden">
          {/* Timeframes: 1s | 1m | 5m | 15m | 1H | 4H | 1D */}
          <div className="flex shrink-0 items-center gap-0.5">
            {TIMEFRAMES.map((tf) => {
              const active = timeframe === tf.value;
              return (
                <button
                  key={tf.value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    setActiveRange(null);
                    setTimeframe(tf.value);
                  }}
                  className={`rounded-[var(--radius-control)] ${
                    isCompactStyleMenu ? "px-1" : "px-1.5"
                  } py-0.5 text-[11px] font-medium transition-colors ${
                    active
                      ? "bg-accent/15 text-accent"
                      : "text-zinc-400 hover:bg-surface-2 hover:text-zinc-100"
                  }`}
                >
                  {tf.label}
                </button>
              );
            })}
          </div>

          <span className="mx-0.5 h-3.5 w-px shrink-0 bg-border" />

          {/* Chart Style Switcher: Compact cycle button when narrow (<640px), full 4-mode toggle when wide */}
          {isCompactStyleMenu ? (
            <UiTooltip
              content={t(
                "Đổi kiểu biểu đồ (Nến / Rỗng / Đường / Vùng)",
                "Cycle chart style (Candles / Hollow / Line / Area)"
              )}
            >
              <button
                type="button"
                onClick={cycleChartStyle}
                aria-label={t("Đổi kiểu biểu đồ", "Cycle chart style")}
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-border bg-surface-0 text-accent transition-colors hover:border-border-focus hover:bg-surface-2"
              >
                {chartStyle === "candles" ? (
                  <CandlestickChart className="h-3.5 w-3.5" aria-hidden="true" />
                ) : chartStyle === "hollow" ? (
                  <HollowCandlesIcon className="h-3.5 w-3.5" />
                ) : chartStyle === "line" ? (
                  <Activity className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <TrendingUp className="h-3.5 w-3.5" aria-hidden="true" />
                )}
              </button>
            </UiTooltip>
          ) : (
            <div className="flex shrink-0 items-center rounded-[var(--radius-control)] border border-border bg-surface-0 p-0.5">
              <UiTooltip content={t("Nến đặc", "Candles")}>
                <button
                  type="button"
                  onClick={() => setChartStyle("candles")}
                  aria-label={t("Nến đặc", "Candles")}
                  className={`flex h-5 w-6 items-center justify-center rounded transition-colors ${
                    chartStyle === "candles"
                      ? "bg-surface-3 text-accent"
                      : "text-zinc-400 hover:text-zinc-100"
                  }`}
                >
                  <CandlestickChart className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </UiTooltip>
              <UiTooltip content={t("Nến rỗng", "Hollow Candles")}>
                <button
                  type="button"
                  onClick={() => setChartStyle("hollow")}
                  aria-label={t("Nến rỗng", "Hollow Candles")}
                  className={`flex h-5 w-6 items-center justify-center rounded transition-colors ${
                    chartStyle === "hollow"
                      ? "bg-surface-3 text-accent"
                      : "text-zinc-400 hover:text-zinc-100"
                  }`}
                >
                  <HollowCandlesIcon className="h-3.5 w-3.5" />
                </button>
              </UiTooltip>
              <UiTooltip content={t("Biểu đồ đường", "Line")}>
                <button
                  type="button"
                  onClick={() => setChartStyle("line")}
                  aria-label={t("Biểu đồ đường", "Line")}
                  className={`flex h-5 w-6 items-center justify-center rounded transition-colors ${
                    chartStyle === "line"
                      ? "bg-surface-3 text-accent"
                      : "text-zinc-400 hover:text-zinc-100"
                  }`}
                >
                  <Activity className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </UiTooltip>
              <UiTooltip content={t("Biểu đồ vùng", "Area")}>
                <button
                  type="button"
                  onClick={() => setChartStyle("area")}
                  aria-label={t("Biểu đồ vùng", "Area")}
                  className={`flex h-5 w-6 items-center justify-center rounded transition-colors ${
                    chartStyle === "area"
                      ? "bg-surface-3 text-accent"
                      : "text-zinc-400 hover:text-zinc-100"
                  }`}
                >
                  <TrendingUp className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </UiTooltip>
            </div>
          )}

          <span className="mx-0.5 h-3.5 w-px shrink-0 bg-border" />

          {/* fx Indicators Radix Popover */}
          <Popover.Root open={indicatorsOpen} onOpenChange={setIndicatorsOpen}>
            <Popover.Trigger asChild>
              <button
                type="button"
                title={t("Các chỉ báo", "Indicators")}
                aria-label={t("Các chỉ báo", "Indicators")}
                className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[var(--radius-control)] border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                  indicatorsOpen
                    ? "border-border-focus bg-accent/15 text-accent"
                    : "border-border bg-surface-2 text-zinc-300 hover:border-border-focus hover:text-zinc-100"
                }`}
              >
                <span className="font-mono italic text-accent">fx</span>
                {!isNarrowToolbar && (
                  <span>{t("Các chỉ báo", "Indicators")}</span>
                )}
                {activeIndicatorCount > 0 && (
                  <span className="rounded bg-surface-3 px-1 font-mono text-[11px] tabular-nums text-zinc-200">
                    {activeIndicatorCount}
                  </span>
                )}
              </button>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content
                side="bottom"
                align="start"
                sideOffset={6}
                collisionPadding={12}
                className="nodrag nopan z-[120] w-64 rounded-[var(--radius-panel)] border border-border bg-surface-2 p-2.5 text-xs text-zinc-200 shadow-2xl"
              >
                <div className="mb-1.5 px-1 text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                  {t("Lớp phủ biểu đồ", "Chart Overlays")}
                </div>
                <div className="space-y-0.5">
                  {overlayToggles.map((item) => (
                    <button
                      key={item.key}
                      type="button"
                      role="checkbox"
                      aria-checked={item.checked}
                      onClick={item.onToggle}
                      className="flex w-full items-center justify-between gap-2 rounded-[var(--radius-control)] px-2 py-1.5 text-left text-xs transition-colors hover:bg-surface-3"
                    >
                      <span className="flex items-center gap-2">
                        <span
                          aria-hidden="true"
                          className="h-2 w-2 rounded-full"
                          style={{ backgroundColor: item.dotColor }}
                        />
                        <span
                          className={
                            item.checked ? "text-zinc-100" : "text-zinc-400"
                          }
                        >
                          {item.label}
                        </span>
                      </span>
                      <span
                        className={`flex h-4 w-4 items-center justify-center rounded border ${
                          item.checked
                            ? "border-accent bg-accent/20 text-accent"
                            : "border-border bg-surface-1 text-transparent"
                        }`}
                      >
                        <Check className="h-3 w-3" aria-hidden="true" />
                      </span>
                    </button>
                  ))}
                </div>

                <div className="my-2 border-t border-border" />
                <div className="mb-1.5 px-1 text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                  {t("Khung dao động", "Oscillator Sub-Pane")}
                </div>
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={showRsi}
                  onClick={() => setShowRsi((v) => !v)}
                  className="flex w-full items-center justify-between gap-2 rounded-[var(--radius-control)] px-2 py-1.5 text-left text-xs transition-colors hover:bg-surface-3"
                >
                  <span className="flex items-center gap-2">
                    <span
                      aria-hidden="true"
                      className="h-2 w-2 rounded-full"
                      style={{ backgroundColor: CHART_TOKENS.rsi }}
                    />
                    <span className={showRsi ? "text-zinc-100" : "text-zinc-400"}>
                      RSI (14)
                    </span>
                  </span>
                  <span
                    className={`flex h-4 w-4 items-center justify-center rounded border ${
                      showRsi
                        ? "border-accent bg-accent/20 text-accent"
                        : "border-border bg-surface-1 text-transparent"
                    }`}
                  >
                    <Check className="h-3 w-3" aria-hidden="true" />
                  </span>
                </button>
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
        </div>

        {/* Right Controls: LIVE + Countdown + Screenshot PNG + Fullscreen + Refresh */}
        <div className="nodrag nopan flex shrink-0 items-center gap-1">
          {loading && (
            <Loader2
              className="h-3.5 w-3.5 animate-spin text-accent"
              aria-hidden="true"
            />
          )}

          <UiTooltip
            content={
              liveEnabled
                ? t(
                    "Đang cập nhật trực tiếp mỗi 1 giây — bấm để tạm dừng",
                    "Live 1-second updates active — click to pause"
                  )
                : t(
                    "Đã tạm dừng cập nhật 1s — bấm để bật lại",
                    "Live 1-second updates paused — click to resume"
                  )
            }
          >
            <button
              type="button"
              onClick={() => setLiveEnabled((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-[var(--radius-control)] px-1.5 py-0.5 font-mono text-[11px] font-medium tabular-nums transition-colors ${
                liveEnabled
                  ? "text-zinc-300 hover:bg-surface-2 hover:text-zinc-100"
                  : "text-zinc-500 hover:bg-surface-2 hover:text-zinc-200"
              }`}
            >
              <span
                aria-hidden="true"
                className={`h-1.5 w-1.5 rounded-full ${
                  liveEnabled
                    ? liveDirection === "down"
                      ? "bg-down"
                      : "bg-up"
                    : "bg-zinc-600"
                }`}
              />
              {liveEnabled ? (
                !hideLiveCountdown && timeframe !== "1s" ? (
                  <ChartClockBar
                    mode="countdown"
                    timeframe={timeframe}
                    fallbackLabel={t("Trực tiếp", "Live")}
                  />
                ) : (
                  <span>{t("Trực tiếp", "Live")}</span>
                )
              ) : (
                <span>{t("Tạm dừng", "Paused")}</span>
              )}
            </button>
          </UiTooltip>

          <UiTooltip content={t("Chụp ảnh biểu đồ PNG", "Save chart PNG")}>
            <button
              type="button"
              onClick={handleScreenshot}
              aria-label={t("Chụp ảnh biểu đồ PNG", "Save chart PNG")}
              className="flex h-6 w-6 items-center justify-center rounded-[var(--radius-control)] text-zinc-400 transition-colors hover:bg-surface-2 hover:text-zinc-100"
            >
              <Camera className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </UiTooltip>

          <UiTooltip
            content={
              isFullscreen
                ? t("Thoát toàn màn hình (Esc)", "Exit fullscreen (Esc)")
                : t("Phóng toàn màn hình", "Fullscreen chart")
            }
          >
            <button
              type="button"
              onClick={() => setIsFullscreen((v) => !v)}
              aria-label={
                isFullscreen
                  ? t("Thoát toàn màn hình", "Exit fullscreen")
                  : t("Phóng toàn màn hình", "Fullscreen chart")
              }
              className={`flex h-6 w-6 items-center justify-center rounded-[var(--radius-control)] transition-colors ${
                isFullscreen
                  ? "bg-accent/15 text-accent"
                  : "text-zinc-400 hover:bg-surface-2 hover:text-zinc-100"
              }`}
            >
              {isFullscreen ? (
                <Shrink className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <Expand className="h-3.5 w-3.5" aria-hidden="true" />
              )}
            </button>
          </UiTooltip>

          <UiTooltip content={t("Tải lại dữ liệu nến", "Refresh candles")}>
            <button
              type="button"
              onClick={handleManualRefresh}
              aria-label={t("Tải lại dữ liệu nến", "Refresh candles")}
              className="flex h-6 w-6 items-center justify-center rounded-[var(--radius-control)] text-zinc-400 transition-colors hover:bg-surface-2 hover:text-zinc-100"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </UiTooltip>
        </div>
      </div>

      {/* Main Chart Body: Left Drawing Rail + Synchronized Canvas & SVG Drawing Layer */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {showDrawingRail && (
          <ChartDrawingRail
            activeTool={activeTool}
            onSelectTool={setActiveTool}
            magnet={magnet}
            onToggleMagnet={() => setMagnet((v) => !v)}
            hidden={drawingsHidden}
            onToggleHidden={() => setDrawingsHidden((v) => !v)}
            drawingCount={drawingCount}
            onUndo={() => setUndoSignal((v) => v + 1)}
            onClearAll={() => setClearSignal((v) => v + 1)}
          />
        )}

        <div className="group relative flex min-w-0 flex-1 flex-col overflow-hidden">
          {/* Live Floating OHLCV & Active Indicator Legend — crisp 2-line translucent pill so candles & digits never collide */}
          <div className="pointer-events-none absolute top-1.5 left-2.5 right-[78px] z-10 flex w-fit max-w-[calc(100%-88px)] flex-col gap-0.5 rounded-[var(--radius-control)] bg-surface-1/80 px-1.5 py-0.5 font-mono text-[11px] tabular-nums backdrop-blur-[2px]">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              {displayedCandle ? (
                <>
                  {!isNarrowLegend && (
                    <>
                      <span className="shrink-0 text-zinc-500">
                        O{" "}
                        <span className="text-zinc-200">
                          {formatAdaptivePrice(displayedCandle.open, pricePrecision)}
                        </span>
                      </span>
                      <span className="shrink-0 text-zinc-500">
                        H{" "}
                        <span className="text-zinc-200">
                          {formatAdaptivePrice(displayedCandle.high, pricePrecision)}
                        </span>
                      </span>
                      <span className="shrink-0 text-zinc-500">
                        L{" "}
                        <span className="text-zinc-200">
                          {formatAdaptivePrice(displayedCandle.low, pricePrecision)}
                        </span>
                      </span>
                    </>
                  )}
                  <span className="shrink-0 text-zinc-500">
                    C{" "}
                    <span
                      className={candleDeltaPct >= 0 ? "text-up" : "text-down"}
                    >
                      {formatAdaptivePrice(displayedCandle.close, pricePrecision)}
                    </span>
                  </span>
                  <span
                    className={`shrink-0 ${candleDeltaPct >= 0 ? "text-up" : "text-down"}`}
                  >
                    ({formatSignedPct(candleDeltaPct)})
                  </span>
                  {displayedCandle.volume > 0 && (
                    <span className="shrink-0 text-zinc-500">
                      V{" "}
                      <span className="text-zinc-300">
                        {formatUsdCompact(displayedCandle.volume)}
                      </span>
                    </span>
                  )}
                </>
              ) : (
                <span className="truncate font-sans text-[11px] text-zinc-500">
                  {loading || isPoolSwitching
                    ? t("Đang đồng bộ nến...", "Syncing candles...")
                    : activeError
                      ? t("Không thể tải dữ liệu nến", "Unable to load live candles")
                      : t("Chọn pool để xem", "Select a pool")}
                </span>
              )}
            </div>

            {displayedCandle &&
              ((showMa7 && activeMa7 !== undefined) ||
                (showMa25 && activeMa25 !== undefined) ||
                (showEma20 && activeEma20 !== undefined) ||
                (showEma50 && activeEma50 !== undefined) ||
                (showVwap && activeVwap !== undefined) ||
                (showRsi && activeRsi14 !== undefined)) && (
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10.5px]">
                  {showMa7 && activeMa7 !== undefined && (
                    <span className="shrink-0 text-amber-400/90">
                      MA7 {formatAdaptivePrice(activeMa7, pricePrecision)}
                    </span>
                  )}
                  {showMa25 && activeMa25 !== undefined && (
                    <span className="shrink-0 text-zinc-400">
                      MA25 {formatAdaptivePrice(activeMa25, pricePrecision)}
                    </span>
                  )}
                  {showEma20 && activeEma20 !== undefined && (
                    <span className="shrink-0 text-accent">
                      EMA20 {formatAdaptivePrice(activeEma20, pricePrecision)}
                    </span>
                  )}
                  {showEma50 && activeEma50 !== undefined && (
                    <span className="shrink-0 text-teal-300">
                      EMA50 {formatAdaptivePrice(activeEma50, pricePrecision)}
                    </span>
                  )}
                  {showVwap && activeVwap !== undefined && (
                    <span className="shrink-0 text-yellow-300">
                      VWAP {formatAdaptivePrice(activeVwap, pricePrecision)}
                    </span>
                  )}
                  {showRsi && activeRsi14 !== undefined && (
                    <span className="shrink-0 text-sky-300">
                      RSI {activeRsi14.toFixed(1)}
                    </span>
                  )}
                </div>
              )}
          </div>

          {loadingOlder && (
            <div
              data-testid="chart-loading-older"
              className="pointer-events-none absolute bottom-8 left-3 z-10 inline-flex items-center gap-1.5 rounded-[var(--radius-control)] border border-border bg-surface-2/95 px-2 py-0.5 text-[11px] text-zinc-300 shadow"
            >
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent" />
              <span>{t("Đang tải lịch sử cũ hơn...", "Loading older history...")}</span>
            </div>
          )}

          {/* TradingView Lightweight-Charts Canvas Container */}
          <div
            ref={containerRef}
            onMouseLeave={() => setHoveredCandleState(null)}
            className={
              effectiveWheelZoom
                ? "nodrag nowheel overscroll-contain min-h-0 flex-1 w-full"
                : "nodrag min-h-0 flex-1 w-full"
            }
          />

          {/* Synchronized Interactive SVG Drawing Overlay */}
          {stageWidth > 0 && (
            <ChartDrawingLayer
              poolAddress={poolAddress}
              chart={chartInstance}
              series={mainSeriesInstance}
              candles={candles}
              activeTool={activeTool}
              onToolComplete={() => setActiveTool("cursor")}
              magnet={magnet}
              hidden={drawingsHidden}
              version={drawingVersion}
              undoSignal={undoSignal}
              clearSignal={clearSignal}
              onCountChange={setDrawingCount}
              onSelectionChange={setHasSelectedDrawing}
            />
          )}

          {/* Subtle Hover-Revealed On-Chart Zoom & Navigation Pill */}
          {candles.length > 0 && (
            <div className="nodrag nopan pointer-events-auto absolute bottom-8 left-1/2 z-20 flex -translate-x-1/2 items-center gap-0.5 rounded-[var(--radius-control)] border border-border bg-surface-2/95 p-0.5 opacity-0 shadow-lg backdrop-blur-sm transition-opacity duration-150 group-hover:opacity-100 focus-within:opacity-100">
              <UiTooltip content={t("Thu nhỏ", "Zoom out")}>
                <button
                  type="button"
                  onClick={() => handleZoomBy(1.3)}
                  aria-label={t("Thu nhỏ", "Zoom out")}
                  className="flex h-6 w-6 items-center justify-center rounded text-zinc-300 transition-colors hover:bg-surface-3 hover:text-white"
                >
                  <Minus className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </UiTooltip>
              <UiTooltip content={t("Phóng to", "Zoom in")}>
                <button
                  type="button"
                  onClick={() => handleZoomBy(0.75)}
                  aria-label={t("Phóng to", "Zoom in")}
                  className="flex h-6 w-6 items-center justify-center rounded text-zinc-300 transition-colors hover:bg-surface-3 hover:text-white"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </UiTooltip>
              <span className="mx-0.5 h-3.5 w-px bg-border" />
              <UiTooltip content={t("Căn vừa toàn bộ", "Fit all")}>
                <button
                  type="button"
                  onClick={handleAutoFit}
                  aria-label={t("Căn vừa toàn bộ", "Fit all")}
                  className="flex h-6 w-6 items-center justify-center rounded text-zinc-300 transition-colors hover:bg-surface-3 hover:text-white"
                >
                  <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </UiTooltip>
              <UiTooltip content={t("Về nến mới nhất", "Jump to latest")}>
                <button
                  type="button"
                  onClick={handleJumpLatest}
                  aria-label={t("Về nến mới nhất", "Jump to latest")}
                  className="flex h-6 w-6 items-center justify-center rounded text-zinc-300 transition-colors hover:bg-surface-3 hover:text-white"
                >
                  <ArrowRightToLine className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </UiTooltip>
            </div>
          )}

          {/* Stale / Live-Tick Error Banner */}
          {(isStale || liveTick.error) && candles.length > 0 && (
            <div className="pointer-events-auto absolute right-[76px] bottom-8 z-20 max-w-[calc(100%-96px)]">
              <PanelState
                status="stale"
                compact
                description={liveTick.error ?? undefined}
                updatedAt={effectiveUpdatedAt}
                onRetry={handleManualRefresh}
              />
            </div>
          )}

          {/* Loading Skeleton / Empty / Error PanelState Overlay */}
          {candles.length === 0 && !liveLatestBar && (
            <div
              data-testid={
                (loading || isPoolSwitching) && !activeError
                  ? "chart-loading-skeleton"
                  : undefined
              }
              className="absolute inset-0 z-20 flex items-center justify-center bg-surface-1/95 p-4 backdrop-blur-[1px]"
            >
              {(loading || isPoolSwitching) && !activeError ? (
                <div className="flex h-full w-full flex-col items-center justify-center gap-3">
                  <div
                    aria-hidden="true"
                    className="flex h-28 w-full max-w-md items-end justify-center gap-2 px-6 opacity-45"
                  >
                    {[38, 56, 48, 72, 62, 84, 54, 68, 78, 44, 60, 74, 52, 66].map(
                      (h, idx) => (
                        <div
                          key={idx}
                          className="flex flex-1 flex-col items-center justify-end gap-0.5"
                          style={{ height: "100%" }}
                        >
                          <div
                            className="w-px animate-pulse bg-zinc-600/70"
                            style={{ height: `${Math.max(8, Math.round(h * 0.22))}%` }}
                          />
                          <div
                            className={`w-full max-w-[14px] animate-pulse rounded-[2px] ${
                              idx % 3 === 0 ? "bg-down/35" : "bg-up/35"
                            }`}
                            style={{ height: `${Math.max(14, Math.round(h * 0.45))}%` }}
                          />
                          <div
                            className="w-px animate-pulse bg-zinc-600/70"
                            style={{ height: `${Math.max(6, Math.round(h * 0.16))}%` }}
                          />
                        </div>
                      )
                    )}
                  </div>
                  <div className="inline-flex items-center gap-2 rounded-[var(--radius-control)] border border-border bg-surface-2/95 px-3 py-1.5 text-xs text-zinc-200 shadow-lg">
                    <Loader2
                      className="h-3.5 w-3.5 animate-spin text-accent"
                      aria-hidden="true"
                    />
                    <span>
                      {t(
                        `Đang tải dữ liệu nến ${symbolLabel}…`,
                        `Loading ${symbolLabel} candles…`
                      )}
                    </span>
                  </div>
                </div>
              ) : (
                <PanelState
                  status={activeError ? "error" : "empty"}
                  description={
                    activeError
                      ? activeError
                      : t(
                          "Không có dữ liệu nến cho pool/khung thời gian này",
                          "No candle data available for this pool/timeframe"
                        )
                  }
                  updatedAt={effectiveUpdatedAt}
                  onRetry={handleManualRefresh}
                  className="max-w-sm border-0 bg-transparent"
                />
              )}
            </div>
          )}
        </div>
      </div>

      {/* Bottom Pro Footer Bar: Quick Ranges | Live UTC Clock + %, log, Auto */}
      <div className="flex h-[26px] shrink-0 items-center justify-between gap-2 overflow-x-auto border-t border-border bg-surface-1 px-2.5 text-[11px]">
        <div className="nodrag nopan flex items-center gap-0.5">
          {QUICK_RANGES.map((preset) => {
            const active = activeRange === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => handleQuickRange(preset)}
                className={`rounded-[var(--radius-control)] px-1.5 py-0.5 text-[11px] font-medium transition-colors ${
                  active
                    ? "bg-accent/15 text-accent"
                    : "text-zinc-400 hover:bg-surface-2 hover:text-zinc-100"
                }`}
              >
                {t(preset.labelVi, preset.labelEn)}
              </button>
            );
          })}
        </div>

        <div className="nodrag nopan flex shrink-0 items-center gap-1.5">
          <ChartClockBar mode="utc" />
          <span className="h-3 w-px bg-border" />
          <button
            type="button"
            data-testid="chart-scale-pct"
            onClick={(e) => {
              e.stopPropagation();
              setScaleMode((prev) =>
                prev === "percentage" ? "normal" : "percentage"
              );
            }}
            aria-pressed={scaleMode === "percentage"}
            title={t("Thang phần trăm (%)", "Percentage scale (%)")}
            className={`rounded-[var(--radius-control)] px-1.5 py-0.5 font-mono text-[11px] font-medium transition-colors ${
              scaleMode === "percentage"
                ? "bg-accent/15 text-accent"
                : "text-zinc-400 hover:bg-surface-2 hover:text-zinc-100"
            }`}
          >
            %
          </button>
          <button
            type="button"
            data-testid="chart-scale-log"
            onClick={(e) => {
              e.stopPropagation();
              setScaleMode((prev) => (prev === "log" ? "normal" : "log"));
            }}
            aria-pressed={scaleMode === "log"}
            title={t("Thang logarit", "Logarithmic scale")}
            className={`rounded-[var(--radius-control)] px-1.5 py-0.5 font-mono text-[11px] font-medium transition-colors ${
              scaleMode === "log"
                ? "bg-accent/15 text-accent"
                : "text-zinc-400 hover:bg-surface-2 hover:text-zinc-100"
            }`}
          >
            log
          </button>
          <button
            type="button"
            data-testid="chart-scale-auto"
            onClick={(e) => {
              e.stopPropagation();
              handleAutoReset();
            }}
            className={`rounded-[var(--radius-control)] px-1.5 py-0.5 text-[11px] font-medium transition-colors ${
              autoScaleActive && scaleMode === "normal"
                ? "text-accent hover:bg-surface-2"
                : "text-zinc-400 hover:bg-surface-2 hover:text-zinc-100"
            }`}
          >
            {t("Tự động", "Auto")}
          </button>
        </div>
      </div>
    </div>
  );
}

export default TradingViewChart;
