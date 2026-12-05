"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AreaSeries,
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  LineStyle,
  PriceScaleMode,
  createChart,
  type IChartApi,
  type ISeriesApi,
  type MouseEventParams,
  type Time,
  type UTCTimestamp,
} from "lightweight-charts";
import {
  CandlestickChart,
  Loader2,
  Maximize2,
  RefreshCw,
  TrendingUp,
} from "lucide-react";
import { toast } from "sonner";
import { PanelState } from "@/components/ui/PanelState";
import { UiTooltip } from "@/components/ui/Tooltip";
import { formatSignedPct, formatUsdCompact } from "@/lib/format";
import { useLanguage } from "@/lib/i18n";
import { useLiveMintTick } from "@/lib/live-tick-hub";
import type { ChartTimeframe, TerminalCandle } from "@/terminal/types";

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
  updatedAt?: number | null;
  isStale?: boolean;
  onRetry?: () => void;
  compact?: boolean;
  error?: string | null;
}

type LocalTimeframe = "1s" | ChartTimeframe;

const TIMEFRAMES: Array<{ value: LocalTimeframe; label: string }> = [
  { value: "1s", label: "1s" },
  { value: "1m", label: "1m" },
  { value: "5m", label: "5m" },
  { value: "15m", label: "15m" },
  { value: "1h", label: "1H" },
  { value: "4h", label: "4H" },
  { value: "1d", label: "1D" },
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

// Strictly aligned to globals.css design tokens
const CHART_TOKENS = {
  surface1: "#0f131c",
  surface2: "#151b27",
  border: "rgba(255, 255, 255, 0.08)",
  gridVert: "rgba(255, 255, 255, 0.035)",
  gridHorz: "rgba(255, 255, 255, 0.045)",
  accent: "#38bdf8",
  accentTop: "rgba(56, 189, 248, 0.22)",
  accentBottom: "rgba(56, 189, 248, 0.01)",
  up: "#22c55e",
  upVol: "rgba(34, 197, 94, 0.28)",
  down: "#ef4444",
  downVol: "rgba(239, 68, 68, 0.28)",
  textMuted: "#94a3b8",
  ma7: "#f59e0b",
  ma25: "#94a3b8",
  ema20: "#38bdf8",
  bbEdge: "rgba(148, 163, 184, 0.45)",
  bbMid: "rgba(148, 163, 184, 0.22)",
} as const;

type ChartStyle = "candles" | "area";

interface LinePoint {
  time: UTCTimestamp;
  value: number;
}

interface IndicatorBundle {
  ma7: LinePoint[];
  ma25: LinePoint[];
  ema20: LinePoint[];
  bbUpper: LinePoint[];
  bbMiddle: LinePoint[];
  bbLower: LinePoint[];
  ma7Map: Map<number, number>;
  ma25Map: Map<number, number>;
  ema20Map: Map<number, number>;
}

function getPricePrecision(price: number): { precision: number; minMove: number } {
  if (!Number.isFinite(price) || price <= 0) {
    return { precision: 4, minMove: 0.0001 };
  }
  if (price < 0.0001) return { precision: 8, minMove: 0.00000001 };
  if (price < 0.01) return { precision: 6, minMove: 0.000001 };
  if (price < 1) return { precision: 4, minMove: 0.0001 };
  return { precision: 2, minMove: 0.01 };
}

function formatAdaptivePrice(price: number, precision: number): string {
  if (!Number.isFinite(price)) return "—";
  return `$${price.toLocaleString("en-US", {
    minimumFractionDigits: Math.min(precision, 2),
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

function computeIndicators(candles: TerminalCandle[]): IndicatorBundle {
  const ma7: LinePoint[] = [];
  const ma25: LinePoint[] = [];
  const ema20: LinePoint[] = [];
  const bbUpper: LinePoint[] = [];
  const bbMiddle: LinePoint[] = [];
  const bbLower: LinePoint[] = [];
  const ma7Map = new Map<number, number>();
  const ma25Map = new Map<number, number>();
  const ema20Map = new Map<number, number>();

  const closes = candles.map((c) => c.close);
  let emaPrev: number | null = null;
  const k20 = 2 / (20 + 1);

  for (let i = 0; i < candles.length; i += 1) {
    const t = candles[i].time as UTCTimestamp;
    const c = closes[i];

    if (i >= 6) {
      let sum = 0;
      for (let j = i - 6; j <= i; j += 1) sum += closes[j];
      const v = sum / 7;
      ma7.push({ time: t, value: v });
      ma7Map.set(candles[i].time, v);
    }

    if (i >= 24) {
      let sum = 0;
      for (let j = i - 24; j <= i; j += 1) sum += closes[j];
      const v = sum / 25;
      ma25.push({ time: t, value: v });
      ma25Map.set(candles[i].time, v);
    }

    if (i === 19) {
      let sum = 0;
      for (let j = 0; j < 20; j += 1) sum += closes[j];
      emaPrev = sum / 20;
      ema20.push({ time: t, value: emaPrev });
      ema20Map.set(candles[i].time, emaPrev);
    } else if (i > 19 && emaPrev !== null) {
      emaPrev = c * k20 + emaPrev * (1 - k20);
      ema20.push({ time: t, value: emaPrev });
      ema20Map.set(candles[i].time, emaPrev);
    }

    if (i >= 19) {
      let sum = 0;
      for (let j = i - 19; j <= i; j += 1) sum += closes[j];
      const mean = sum / 20;
      let sq = 0;
      for (let j = i - 19; j <= i; j += 1) {
        const diff = closes[j] - mean;
        sq += diff * diff;
      }
      const std = Math.sqrt(sq / 20);
      bbMiddle.push({ time: t, value: mean });
      bbUpper.push({ time: t, value: mean + 2 * std });
      bbLower.push({ time: t, value: Math.max(mean - 2 * std, mean * 0.05) });
    }
  }

  return {
    ma7,
    ma25,
    ema20,
    bbUpper,
    bbMiddle,
    bbLower,
    ma7Map,
    ma25Map,
    ema20Map,
  };
}

export function TradingViewChart({
  poolAddress,
  baseMint,
  baseSymbol: baseSymbolProp,
  symbolLabel,
  dexLabel,
  spotPrice,
  onLivePriceTick,
  updatedAt,
  isStale = false,
  onRetry,
  compact = false,
  error: externalError = null,
}: TradingViewChartProps) {
  const { t } = useLanguage();
  const [timeframe, setTimeframe] = useState<LocalTimeframe>("15m");
  const [chartStyle, setChartStyle] = useState<ChartStyle>("candles");
  const [showMa, setShowMa] = useState(true);
  const [showEma, setShowEma] = useState(false);
  const [showBb, setShowBb] = useState(false);
  const [logScale, setLogScale] = useState(false);
  const [liveEnabled, setLiveEnabled] = useState(true);

  const [candles, setCandles] = useState<TerminalCandle[]>([]);
  const [liveLatestBar, setLiveLatestBar] = useState<TerminalCandle | null>(null);
  const [liveTickSource, setLiveTickSource] = useState<string>("");
  const [liveDirection, setLiveDirection] = useState<"up" | "down" | "flat">("flat");
  const [countdownLabel, setCountdownLabel] = useState<string | null>(null);

  const [sourceLabel, setSourceLabel] = useState<string>("");
  const [loading, setLoading] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [fetchedAtMs, setFetchedAtMs] = useState<number | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);
  const [hoveredCandle, setHoveredCandle] = useState<TerminalCandle | null>(null);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const mainSeriesRef = useRef<
    ISeriesApi<"Candlestick"> | ISeriesApi<"Area"> | null
  >(null);
  const volumeSeriesRef = useRef<ISeriesApi<"Histogram"> | null>(null);
  const overlaySeriesRef = useRef<ISeriesApi<"Line">[]>([]);

  const lastBarRef = useRef<TerminalCandle | null>(null);
  const chartStyleRef = useRef<ChartStyle>(chartStyle);
  const onLivePriceTickRef = useRef(onLivePriceTick);
  const spotPriceRef = useRef(spotPrice);
  const lastProcessedTickAtRef = useRef<number | null>(null);
  const manualRefreshRef = useRef(false);

  useEffect(() => {
    chartStyleRef.current = chartStyle;
  }, [chartStyle]);

  useEffect(() => {
    onLivePriceTickRef.current = onLivePriceTick;
  }, [onLivePriceTick]);

  useEffect(() => {
    spotPriceRef.current = spotPrice;
  }, [spotPrice]);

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

  // Centralized 1-second live tick subscription shared across all widgets on the page
  const liveTick = useLiveMintTick(
    liveEnabled && poolAddress && effectiveMint ? effectiveMint : null
  );

  const indicators = useMemo(() => computeIndicators(candles), [candles]);

  const candleByTime = useMemo(() => {
    const map = new Map<number, TerminalCandle>();
    for (const c of candles) map.set(c.time, c);
    return map;
  }, [candles]);

  const candleByTimeRef = useRef<Map<number, TerminalCandle>>(candleByTime);
  useEffect(() => {
    candleByTimeRef.current = candleByTime;
  }, [candleByTime]);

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
    const controller = new AbortController();

    const load = async () => {
      setLoading(true);
      setFetchError(null);
      lastBarRef.current = null;
      lastProcessedTickAtRef.current = null;
      setLiveLatestBar(null);
      setLiveTickSource("");
      setLiveDirection("flat");
      try {
        const apiTf: ChartTimeframe = timeframe === "1s" ? "1m" : timeframe;
        const apiLimit = timeframe === "1s" ? 30 : 300;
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
        const rawClean = normalizeCandles(json.candles ?? []);
        const finalCandles =
          timeframe === "1s"
            ? buildOneSecondBaseline(rawClean, spotPriceRef.current)
            : rawClean;

        setCandles(finalCandles);
        lastBarRef.current =
          finalCandles.length > 0 ? finalCandles[finalCandles.length - 1] : null;
        setSourceLabel(json.source ?? "");
        setFetchedAtMs(Date.now());
        setHoveredCandle(null);

        if (finalCandles.length === 0 && json.error) {
          setFetchError(json.error);
        }
      } catch (err) {
        if ((err as { name?: string })?.name === "AbortError") return;
        const msg =
          err instanceof Error ? err.message : "Failed to load live candles";
        setFetchError(msg);
        if (manualRefreshRef.current) {
          toast.error(
            t("Không thể tải lại dữ liệu nến", "Failed to refresh chart candles"),
            { description: msg }
          );
        }
      } finally {
        manualRefreshRef.current = false;
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    };

    void load();
    return () => controller.abort();
  }, [poolAddress, timeframe, refreshTick, t]);

  // Initialize TradingView lightweight-charts v5 instance once on mount
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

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
        scaleMargins: { top: 0.1, bottom: 0.24 },
      },
      timeScale: {
        borderColor: CHART_TOKENS.border,
        timeVisible: true,
        secondsVisible: false,
        rightOffset: 6,
        barSpacing: 7,
      },
      // Do NOT hijack mouse wheel — allow wheel events to bubble cleanly in Board View
      handleScroll: {
        mouseWheel: false,
        pressedMouseMove: true,
        horzTouchDrag: true,
        vertTouchDrag: false,
      },
      handleScale: {
        mouseWheel: false,
        pinch: false,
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
      scaleMargins: { top: 0.78, bottom: 0 },
    });

    const handleCrosshair = (param: MouseEventParams<Time>) => {
      if (!param.point || param.time === undefined) {
        setHoveredCandle(null);
        return;
      }
      if (typeof param.time === "number") {
        setHoveredCandle(candleByTimeRef.current.get(param.time) ?? null);
      } else {
        setHoveredCandle(null);
      }
    };

    chart.subscribeCrosshairMove(handleCrosshair);

    chartRef.current = chart;
    volumeSeriesRef.current = volSeries;

    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry || !chartRef.current) return;
      const w = Math.floor(entry.contentRect.width);
      const h = Math.floor(entry.contentRect.height);
      if (w > 0 && h > 0) {
        chartRef.current.applyOptions({ width: w, height: h });
      }
    });
    ro.observe(container);

    return () => {
      ro.disconnect();
      chart.unsubscribeCrosshairMove(handleCrosshair);
      chart.remove();
      chartRef.current = null;
      mainSeriesRef.current = null;
      volumeSeriesRef.current = null;
      overlaySeriesRef.current = [];
    };
  }, []);

  // Update price scale mode (Linear vs Log) & timeScale visibility
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    chart.priceScale("right").applyOptions({
      mode: logScale ? PriceScaleMode.Logarithmic : PriceScaleMode.Normal,
    });
  }, [logScale]);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    chart.timeScale().applyOptions({
      timeVisible: timeframe !== "1d",
      secondsVisible: timeframe === "1s",
    });
  }, [timeframe]);

  // Sync main price series (Candles vs Area) + volume + overlays
  useEffect(() => {
    const chart = chartRef.current;
    const volSeries = volumeSeriesRef.current;
    if (!chart || !volSeries) return;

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

    if (chartStyle === "candles") {
      const candleSeries = chart.addSeries(CandlestickSeries, {
        upColor: CHART_TOKENS.up,
        downColor: CHART_TOKENS.down,
        borderUpColor: CHART_TOKENS.up,
        borderDownColor: CHART_TOKENS.down,
        wickUpColor: CHART_TOKENS.up,
        wickDownColor: CHART_TOKENS.down,
        priceFormat: {
          type: "price",
          precision: pricePrecision,
          minMove: priceMinMove,
        },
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
      mainSeriesRef.current = candleSeries;
    } else {
      const areaSeries = chart.addSeries(AreaSeries, {
        lineColor: CHART_TOKENS.accent,
        topColor: CHART_TOKENS.accentTop,
        bottomColor: CHART_TOKENS.accentBottom,
        lineWidth: 2,
        priceFormat: {
          type: "price",
          precision: pricePrecision,
          minMove: priceMinMove,
        },
      });
      areaSeries.setData(
        candles.map((c) => ({
          time: c.time as UTCTimestamp,
          value: c.close,
        }))
      );
      mainSeriesRef.current = areaSeries;
    }

    volSeries.setData(
      candles.map((c) => ({
        time: c.time as UTCTimestamp,
        value: c.volume,
        color:
          c.close >= c.open ? CHART_TOKENS.upVol : CHART_TOKENS.downVol,
      }))
    );

    lastBarRef.current = candles.length > 0 ? candles[candles.length - 1] : null;

    const newOverlays: ISeriesApi<"Line">[] = [];
    const baseLineOpts = {
      lineWidth: 1 as const,
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: false,
    };

    if (showMa && indicators.ma7.length > 0) {
      const s7 = chart.addSeries(LineSeries, {
        ...baseLineOpts,
        color: CHART_TOKENS.ma7,
      });
      s7.setData(indicators.ma7);
      newOverlays.push(s7);

      if (indicators.ma25.length > 0) {
        const s25 = chart.addSeries(LineSeries, {
          ...baseLineOpts,
          color: CHART_TOKENS.ma25,
        });
        s25.setData(indicators.ma25);
        newOverlays.push(s25);
      }
    }

    if (showEma && indicators.ema20.length > 0) {
      const sEma = chart.addSeries(LineSeries, {
        ...baseLineOpts,
        color: CHART_TOKENS.ema20,
      });
      sEma.setData(indicators.ema20);
      newOverlays.push(sEma);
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

    if (candles.length > 0) {
      chart.timeScale().fitContent();
    }
  }, [
    candles,
    chartStyle,
    showMa,
    showEma,
    showBb,
    indicators,
    pricePrecision,
    priceMinMove,
  ]);

  // Client-only candle-close countdown ticker (zero hydration mismatch)
  useEffect(() => {
    const bucketSec = BUCKET_SECONDS[timeframe];
    const updateClock = () => {
      const nowSec = Math.floor(Date.now() / 1000);
      const remaining = bucketSec - (nowSec % bucketSec);
      setCountdownLabel(formatCountdown(remaining, timeframe));
    };
    updateClock();
    const id = window.setInterval(updateClock, 1000);
    return () => window.clearInterval(id);
  }, [timeframe]);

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
    const direction = liveTick.direction ?? "flat";
    const tickSource = liveTick.source || "Jupiter · Solana";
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
        if (chartStyleRef.current === "candles") {
          (mainSeries as ISeriesApi<"Candlestick">).update({
            time: nextBar.time as UTCTimestamp,
            open: nextBar.open,
            high: nextBar.high,
            low: nextBar.low,
            close: nextBar.close,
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
    if (volSeries) {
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
      setLiveLatestBar(nextBar);
      setHoveredCandle((cur) =>
        cur && cur.time === nextBar.time ? nextBar : cur
      );
      setLiveTickSource(tickSource);
      setLiveDirection(direction);
      onLivePriceTickRef.current?.({
        priceUsd,
        direction,
        timestampMs,
        source: tickSource,
      });
    });
  }, [liveEnabled, poolAddress, timeframe, liveTick]);

  const handleAutoFit = useCallback(() => {
    chartRef.current?.timeScale().fitContent();
  }, []);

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

  const activeError = externalError || fetchError;
  const effectiveUpdatedAt = updatedAt ?? liveTick.updatedAt ?? fetchedAtMs;

  return (
    <div className="relative flex h-full w-full flex-col overflow-hidden bg-surface-1">
      {/* Top Chart Toolbar */}
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 overflow-x-auto border-b border-border bg-surface-1 px-3">
        <div className="nodrag nopan flex items-center gap-1">
          {/* Timeframe Selector (1s | 1m | 5m | 15m | 1H | 4H | 1D) */}
          <div className="flex items-center gap-0.5">
            {TIMEFRAMES.map((tf) => {
              const active = timeframe === tf.value;
              return (
                <button
                  key={tf.value}
                  type="button"
                  onClick={() => setTimeframe(tf.value)}
                  className={`rounded-[var(--radius-control)] px-2 py-0.5 text-[11px] font-medium transition-colors ${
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

          <span className="mx-1 h-3.5 w-px bg-border" />

          {/* Chart Style Toggle (icon-only) */}
          <div className="flex items-center rounded-[var(--radius-control)] border border-border bg-surface-0 p-0.5">
            <UiTooltip content={t("Biểu đồ nến", "Candles")}>
              <button
                type="button"
                onClick={() => setChartStyle("candles")}
                aria-label={t("Biểu đồ nến", "Candles")}
                className={`flex h-5 w-6 items-center justify-center rounded transition-colors ${
                  chartStyle === "candles"
                    ? "bg-surface-3 text-accent"
                    : "text-zinc-400 hover:text-zinc-100"
                }`}
              >
                <CandlestickChart className="h-3.5 w-3.5" aria-hidden="true" />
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

          {!compact && (
            <>
              <span className="mx-1 h-3.5 w-px bg-border" />

              {/* Indicators */}
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setShowMa((v) => !v)}
                  className={`rounded-[var(--radius-control)] border px-1.5 py-0.5 text-[11px] font-medium transition-colors ${
                    showMa
                      ? "border-border-focus bg-accent/12 text-accent"
                      : "border-transparent text-zinc-400 hover:bg-surface-2 hover:text-zinc-100"
                  }`}
                >
                  MA 7/25
                </button>
                <button
                  type="button"
                  onClick={() => setShowEma((v) => !v)}
                  className={`rounded-[var(--radius-control)] border px-1.5 py-0.5 text-[11px] font-medium transition-colors ${
                    showEma
                      ? "border-border-focus bg-accent/12 text-accent"
                      : "border-transparent text-zinc-400 hover:bg-surface-2 hover:text-zinc-100"
                  }`}
                >
                  EMA 20
                </button>
                <button
                  type="button"
                  onClick={() => setShowBb((v) => !v)}
                  className={`rounded-[var(--radius-control)] border px-1.5 py-0.5 text-[11px] font-medium transition-colors ${
                    showBb
                      ? "border-border-focus bg-accent/12 text-accent"
                      : "border-transparent text-zinc-400 hover:bg-surface-2 hover:text-zinc-100"
                  }`}
                >
                  BB 20
                </button>
              </div>
            </>
          )}
        </div>

        {/* Right Controls: LIVE Pill + Countdown (>=1m) + Log + Auto Fit + Refresh */}
        <div className="nodrag nopan flex shrink-0 items-center gap-1.5">
          {loading && (
            <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" aria-hidden="true" />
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
              className={`inline-flex items-center gap-1.5 rounded-[var(--radius-control)] border px-2 py-0.5 font-mono text-[11px] font-medium tabular-nums transition-colors ${
                liveEnabled
                  ? "border-border-focus bg-accent/12 text-accent hover:bg-accent/20"
                  : "border-border bg-surface-2 text-zinc-400 hover:text-zinc-100"
              }`}
            >
              <span
                aria-hidden="true"
                className={`h-1.5 w-1.5 rounded-full ${
                  liveEnabled
                    ? liveDirection === "up"
                      ? "animate-pulse bg-up"
                      : liveDirection === "down"
                        ? "animate-pulse bg-down"
                        : "animate-pulse bg-accent"
                    : "bg-zinc-500"
                }`}
              />
              <span>{liveEnabled ? "LIVE" : t("Tạm dừng", "Paused")}</span>
              {liveEnabled && timeframe !== "1s" && countdownLabel && (
                <span className="border-l border-border pl-1.5 text-[11px] font-normal text-zinc-300">
                  {countdownLabel}
                </span>
              )}
            </button>
          </UiTooltip>

          <button
            type="button"
            onClick={() => setLogScale((v) => !v)}
            className={`rounded-[var(--radius-control)] px-1.5 py-0.5 text-[11px] font-medium transition-colors ${
              logScale
                ? "bg-accent/15 text-accent"
                : "text-zinc-400 hover:bg-surface-2 hover:text-zinc-100"
            }`}
          >
            Log
          </button>

          <UiTooltip content={t("Tự căn khung biểu đồ", "Auto Fit")}>
            <button
              type="button"
              onClick={handleAutoFit}
              aria-label={t("Tự căn khung biểu đồ", "Auto Fit")}
              className="flex h-6 w-6 items-center justify-center rounded-[var(--radius-control)] text-zinc-400 transition-colors hover:bg-surface-2 hover:text-zinc-100"
            >
              <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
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

      {/* Live Floating OHLCV Legend Overlay */}
      <div className="pointer-events-none absolute top-11 left-3 z-10 flex flex-wrap items-center gap-x-2.5 gap-y-1 font-mono text-[11px] tabular-nums">
        <span className="font-sans text-xs font-semibold text-zinc-100">
          {symbolLabel}
        </span>
        {dexLabel && (
          <span className="rounded-[var(--radius-control)] border border-border bg-surface-2/90 px-1.5 py-0.5 font-sans text-[11px] text-zinc-400">
            {dexLabel}
          </span>
        )}
        {displayedCandle ? (
          <>
            <span className="text-zinc-500">
              O{" "}
              <span className="text-zinc-200">
                {formatAdaptivePrice(displayedCandle.open, pricePrecision)}
              </span>
            </span>
            <span className="text-zinc-500">
              H{" "}
              <span className="text-zinc-200">
                {formatAdaptivePrice(displayedCandle.high, pricePrecision)}
              </span>
            </span>
            <span className="text-zinc-500">
              L{" "}
              <span className="text-zinc-200">
                {formatAdaptivePrice(displayedCandle.low, pricePrecision)}
              </span>
            </span>
            <span className="text-zinc-500">
              C{" "}
              <span
                className={candleDeltaPct >= 0 ? "text-up" : "text-down"}
              >
                {formatAdaptivePrice(displayedCandle.close, pricePrecision)}
              </span>
            </span>
            <span className={candleDeltaPct >= 0 ? "text-up" : "text-down"}>
              ({formatSignedPct(candleDeltaPct)})
            </span>
            <span className="text-zinc-500">
              Vol{" "}
              <span className="text-zinc-300">
                {formatUsdCompact(displayedCandle.volume)}
              </span>
            </span>
            {showMa && activeMa7 !== undefined && (
              <span className="text-amber-400/90">
                MA7 {formatAdaptivePrice(activeMa7, pricePrecision)}
              </span>
            )}
            {showMa && activeMa25 !== undefined && (
              <span className="text-zinc-400">
                MA25 {formatAdaptivePrice(activeMa25, pricePrecision)}
              </span>
            )}
            {showEma && activeEma20 !== undefined && (
              <span className="text-accent">
                EMA20 {formatAdaptivePrice(activeEma20, pricePrecision)}
              </span>
            )}
          </>
        ) : (
          <span className="font-sans text-[11px] text-zinc-500">
            {loading
              ? t("Đang đồng bộ nến...", "Syncing candles...")
              : activeError
                ? t("Không thể tải dữ liệu nến", "Unable to load live candles")
                : t("Chọn pool để xem", "Select a pool")}
          </span>
        )}
        {(liveTickSource || sourceLabel) && (
          <span className="font-sans text-[11px] text-zinc-500">
            ·{" "}
            {liveEnabled && liveTickSource
              ? liveTickSource
              : sourceLabel === "coingecko-pro"
                ? "CoinGecko Pro"
                : sourceLabel}
          </span>
        )}
      </div>

      {/* Stale / Live-Tick Error Banner */}
      {(isStale || liveTick.error) && candles.length > 0 && (
        <div className="pointer-events-auto absolute right-3 bottom-3 z-10 max-w-xs">
          <PanelState
            status="stale"
            compact
            description={liveTick.error ?? undefined}
            updatedAt={effectiveUpdatedAt}
            onRetry={handleManualRefresh}
          />
        </div>
      )}

      {/* TradingView Lightweight-Charts Mount Container (nodrag only — NO nowheel so wheel zooms Board View) */}
      <div ref={containerRef} className="nodrag min-h-0 flex-1 w-full" />

      {/* Loading / Empty / Error PanelState Overlay */}
      {candles.length === 0 && !liveLatestBar && (
        <div className="absolute inset-x-0 bottom-0 top-9 z-10 flex items-center justify-center bg-surface-1/85 p-4">
          <PanelState
            status={loading ? "loading" : activeError ? "error" : "empty"}
            description={
              activeError
                ? activeError
                : loading
                  ? undefined
                  : t(
                      "Không có dữ liệu nến cho pool/khung thời gian này",
                      "No candle data available for this pool/timeframe"
                    )
            }
            updatedAt={effectiveUpdatedAt}
            onRetry={loading ? undefined : handleManualRefresh}
            className="max-w-sm border-0 bg-transparent"
          />
        </div>
      )}
    </div>
  );
}

export default TradingViewChart;
