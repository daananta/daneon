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
import { formatSignedPct, formatUsdCompact } from "@/lib/format";
import { useLanguage } from "@/lib/i18n";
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
 * with ZERO synthetic/random noise — then live 1-second Jupiter ticks paint real bars forward.
 */
function buildOneSecondBaseline(
  minuteCandles: TerminalCandle[],
  fallbackSpot?: number
): TerminalCandle[] {
  const nowSec = Math.floor(Date.now() / 1000);
  const recent = minuteCandles.slice(-2);
  const latest = recent[recent.length - 1];
  const anchorClose = latest?.close ?? (fallbackSpot && fallbackSpot > 0 ? fallbackSpot : 0);
  if (anchorClose <= 0) return [];

  const baseline: TerminalCandle[] = [];
  const startSec = nowSec - 29;
  const prevClose = recent.length >= 2 ? recent[0].close : latest?.open ?? anchorClose;
  const totalVolPerSec = latest && latest.volume > 0 ? latest.volume / 60 : 0;

  for (let i = 0; i < 30; i += 1) {
    const t = startSec + i;
    // Linear anchor from previous real 1m close to latest real 1m close (zero random noise)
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
  const [hasError, setHasError] = useState(false);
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
    const first = baseSymbolProp?.trim() || symbolLabel.split("/")[0]?.trim() || "";
    return first.toUpperCase();
  }, [baseSymbolProp, symbolLabel]);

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

  // Keep series precision anchored on loaded candles / spotPrice (NEVER liveLatestBar)
  // so 1-second live ticks update in place via series.update() without recreating series.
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
      setHasError(false);
      lastBarRef.current = null;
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
          throw new Error(`Candles HTTP ${res.status}`);
        }
        const json = (await res.json()) as {
          candles?: TerminalCandle[];
          source?: string;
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
        setHoveredCandle(null);
      } catch (err) {
        if ((err as { name?: string })?.name === "AbortError") return;
        setHasError(true);
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    };

    void load();
    return () => controller.abort();
  }, [poolAddress, timeframe, refreshTick]);

  // Initialize TradingView lightweight-charts v5.3.0 instance once on mount
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const chart = createChart(container, {
      width: Math.max(container.clientWidth, 240),
      height: Math.max(container.clientHeight, 220),
      layout: {
        background: { type: ColorType.Solid, color: "#090a0f" },
        textColor: "#94a3b8",
        fontSize: 11,
        fontFamily:
          "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
        attributionLogo: false,
      },
      grid: {
        vertLines: { color: "rgba(255, 255, 255, 0.035)" },
        horzLines: { color: "rgba(255, 255, 255, 0.045)" },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: {
          color: "rgba(148, 163, 184, 0.35)",
          labelBackgroundColor: "#1b2030",
        },
        horzLine: {
          color: "rgba(148, 163, 184, 0.35)",
          labelBackgroundColor: "#1b2030",
        },
      },
      rightPriceScale: {
        borderColor: "rgba(255, 255, 255, 0.07)",
        scaleMargins: { top: 0.1, bottom: 0.24 },
      },
      timeScale: {
        borderColor: "rgba(255, 255, 255, 0.07)",
        timeVisible: true,
        secondsVisible: false,
        rightOffset: 6,
        barSpacing: 7,
      },
      // Do NOT hijack mouse wheel — allow wheel events to bubble to React Flow
      // so the entire Whiteboard + Full Terminal scales smoothly & proportionally!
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
        upColor: "#10b981",
        downColor: "#f43f5e",
        borderUpColor: "#10b981",
        borderDownColor: "#f43f5e",
        wickUpColor: "#10b981",
        wickDownColor: "#f43f5e",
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
        lineColor: "#38bdf8",
        topColor: "rgba(56, 189, 248, 0.24)",
        bottomColor: "rgba(56, 189, 248, 0.01)",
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
          c.close >= c.open
            ? "rgba(52, 211, 153, 0.28)"
            : "rgba(251, 113, 133, 0.28)",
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
        color: "#f59e0b",
      });
      s7.setData(indicators.ma7);
      newOverlays.push(s7);

      if (indicators.ma25.length > 0) {
        const s25 = chart.addSeries(LineSeries, {
          ...baseLineOpts,
          color: "#a78bfa",
        });
        s25.setData(indicators.ma25);
        newOverlays.push(s25);
      }
    }

    if (showEma && indicators.ema20.length > 0) {
      const sEma = chart.addSeries(LineSeries, {
        ...baseLineOpts,
        color: "#38bdf8",
      });
      sEma.setData(indicators.ema20);
      newOverlays.push(sEma);
    }

    if (showBb && indicators.bbUpper.length > 0) {
      const sUpper = chart.addSeries(LineSeries, {
        ...baseLineOpts,
        color: "rgba(148, 163, 184, 0.5)",
        lineStyle: LineStyle.Dashed,
      });
      const sMid = chart.addSeries(LineSeries, {
        ...baseLineOpts,
        color: "rgba(148, 163, 184, 0.25)",
        lineStyle: LineStyle.Dotted,
      });
      const sLower = chart.addSeries(LineSeries, {
        ...baseLineOpts,
        color: "rgba(148, 163, 184, 0.5)",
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
  }, [candles, chartStyle, showMa, showEma, showBb, indicators, pricePrecision, priceMinMove]);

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

  // Real-Time 1-Second Live Candlestick Tick Engine (ALL timeframes: 1s, 1m, 5m, 15m, 1H, 4H, 1D)
  useEffect(() => {
    if (!liveEnabled || !poolAddress) return;

    let cancelled = false;
    let inFlight = false;
    let activeController: AbortController | null = null;
    const bucketSec = BUCKET_SECONDS[timeframe];

    const pollTick = async () => {
      if (cancelled || inFlight) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        return;
      }

      inFlight = true;
      activeController = new AbortController();

      try {
        const qs = new URLSearchParams({ pool: poolAddress });
        if (baseMint) qs.set("mint", baseMint);
        if (baseSymbol) qs.set("symbol", baseSymbol);

        const res = await fetch(`/api/terminal/tick?${qs.toString()}`, {
          signal: activeController.signal,
          cache: "no-store",
        });
        if (!res.ok || cancelled) return;

        const tick = (await res.json()) as {
          priceUsd?: number;
          direction?: "up" | "down" | "flat";
          timestampMs?: number;
          source?: string;
        };

        const priceUsd = Number(tick.priceUsd);
        if (!Number.isFinite(priceUsd) || priceUsd <= 0 || cancelled) return;

        const timestampMs =
          typeof tick.timestampMs === "number" && Number.isFinite(tick.timestampMs)
            ? tick.timestampMs
            : Date.now();
        const direction =
          tick.direction === "up" || tick.direction === "down"
            ? tick.direction
            : "flat";
        const tickSource = tick.source || "Jupiter · Solana";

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
          // Roll over cleanly to a new live candlestick bar
          nextBar = {
            time: barTime,
            open: last.close,
            high: Math.max(last.close, priceUsd),
            low: Math.min(last.close, priceUsd),
            close: priceUsd,
            volume: 0,
          };
        } else {
          // Update the active right-most candlestick in place (guard clock skew with last.time)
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
            // Ignore transient chart update errors during timeframe transitions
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
                  ? "rgba(52, 211, 153, 0.28)"
                  : "rgba(251, 113, 133, 0.28)",
            });
          } catch {
            // Ignore transient volume update errors
          }
        }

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
      } catch (err) {
        if ((err as { name?: string })?.name === "AbortError") return;
      } finally {
        inFlight = false;
      }
    };

    // Kick off immediately then repeat cleanly every 1,000ms
    const initialTimer = window.setTimeout(() => {
      void pollTick();
    }, 250);
    const intervalId = window.setInterval(() => {
      void pollTick();
    }, 1000);

    return () => {
      cancelled = true;
      window.clearTimeout(initialTimer);
      window.clearInterval(intervalId);
      activeController?.abort();
    };
  }, [liveEnabled, poolAddress, baseMint, baseSymbol, timeframe]);

  const handleAutoFit = useCallback(() => {
    chartRef.current?.timeScale().fitContent();
  }, []);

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

  return (
    <div className="relative flex h-full w-full flex-col overflow-hidden bg-[#090a0f]">
      {/* Top Chart Toolbar */}
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 overflow-x-auto border-b border-white/[0.06] bg-[#0d1017] px-3">
        <div className="nodrag nopan flex items-center gap-1">
          {/* Timeframe Selector (1s | 1m | 5m | 15m | 1H | 4H | 1D) */}
          <div className="flex items-center gap-0.5">
            {TIMEFRAMES.map((tf) => {
              const active = timeframe === tf.value;
              const is1s = tf.value === "1s";
              return (
                <button
                  key={tf.value}
                  type="button"
                  onClick={() => setTimeframe(tf.value)}
                  className={`rounded px-1.5 py-0.5 text-[11px] font-medium transition-colors ${
                    active
                      ? is1s
                        ? "bg-emerald-500/20 text-emerald-300"
                        : "bg-sky-500/15 text-sky-300"
                      : is1s
                        ? "text-emerald-400/80 hover:bg-emerald-500/10 hover:text-emerald-300"
                        : "text-zinc-400 hover:bg-white/[0.05] hover:text-zinc-200"
                  }`}
                >
                  {tf.label}
                </button>
              );
            })}
          </div>

          <span className="mx-1 h-3.5 w-px bg-white/[0.08]" />

          {/* Chart Style Toggle (icon-only) */}
          <div className="flex items-center rounded-md border border-white/[0.07] bg-[#090a0f] p-0.5">
            <button
              type="button"
              onClick={() => setChartStyle("candles")}
              title={t("Biểu đồ nến", "Candles")}
              aria-label={t("Biểu đồ nến", "Candles")}
              className={`flex h-5 w-6 items-center justify-center rounded transition-colors ${
                chartStyle === "candles"
                  ? "bg-white/[0.09] text-zinc-100"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <CandlestickChart className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setChartStyle("area")}
              title={t("Biểu đồ vùng", "Area")}
              aria-label={t("Biểu đồ vùng", "Area")}
              className={`flex h-5 w-6 items-center justify-center rounded transition-colors ${
                chartStyle === "area"
                  ? "bg-white/[0.09] text-zinc-100"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <TrendingUp className="h-3.5 w-3.5" />
            </button>
          </div>

          <span className="mx-1 h-3.5 w-px bg-white/[0.08]" />

          {/* Indicators */}
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setShowMa((v) => !v)}
              className={`rounded px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                showMa
                  ? "border border-amber-400/30 bg-amber-500/10 text-amber-300"
                  : "border border-transparent text-zinc-400 hover:bg-white/[0.05] hover:text-zinc-200"
              }`}
            >
              MA 7/25
            </button>
            <button
              type="button"
              onClick={() => setShowEma((v) => !v)}
              className={`rounded px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                showEma
                  ? "border border-sky-400/30 bg-sky-500/10 text-sky-300"
                  : "border border-transparent text-zinc-400 hover:bg-white/[0.05] hover:text-zinc-200"
              }`}
            >
              EMA 20
            </button>
            <button
              type="button"
              onClick={() => setShowBb((v) => !v)}
              className={`rounded px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
                showBb
                  ? "border border-zinc-400/30 bg-white/[0.08] text-zinc-200"
                  : "border border-transparent text-zinc-400 hover:bg-white/[0.05] hover:text-zinc-200"
              }`}
            >
              BB 20
            </button>
          </div>
        </div>

        {/* Right Controls: ● LIVE Pill + Candle Countdown (>=1m) + Log + Auto Fit + Refresh */}
        <div className="nodrag nopan flex shrink-0 items-center gap-1.5">
          {loading && (
            <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" />
          )}
          <button
            type="button"
            onClick={() => setLiveEnabled((v) => !v)}
            title={
              liveEnabled
                ? t(
                    "Đang cập nhật nến trực tiếp mỗi 1 giây — bấm để tạm dừng",
                    "Live 1-second candle updates active — click to pause"
                  )
                : t(
                    "Đã tạm dừng cập nhật 1s — bấm để bật lại",
                    "Live 1-second updates paused — click to resume"
                  )
            }
            className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold tabular-nums transition-colors ${
              liveEnabled
                ? "border-emerald-400/35 bg-emerald-500/12 text-emerald-300 hover:bg-emerald-500/20"
                : "border-white/[0.09] bg-white/[0.03] text-zinc-500 hover:text-zinc-300"
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                liveEnabled
                  ? liveDirection === "down"
                    ? "animate-pulse bg-rose-400"
                    : "animate-pulse bg-emerald-400"
                  : "bg-zinc-500"
              }`}
            />
            <span>{liveEnabled ? "LIVE" : t("Tạm dừng", "Paused")}</span>
            {liveEnabled && timeframe !== "1s" && countdownLabel && (
              <span className="border-l border-emerald-400/25 pl-1.5 text-[9.5px] font-normal text-emerald-200/80">
                {countdownLabel}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setLogScale((v) => !v)}
            className={`rounded px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
              logScale
                ? "bg-sky-500/15 text-sky-300"
                : "text-zinc-400 hover:bg-white/[0.05] hover:text-zinc-200"
            }`}
          >
            Log
          </button>
          <button
            type="button"
            onClick={handleAutoFit}
            title={t("Tự căn khung biểu đồ", "Auto Fit")}
            aria-label={t("Tự căn khung biểu đồ", "Auto Fit")}
            className="flex h-6 w-6 items-center justify-center rounded text-zinc-400 transition-colors hover:bg-white/[0.05] hover:text-zinc-200"
          >
            <Maximize2 className="h-3 w-3" />
          </button>
          <button
            type="button"
            onClick={() => setRefreshTick((tVal) => tVal + 1)}
            title={t("Tải lại dữ liệu nến", "Refresh candles")}
            aria-label={t("Tải lại dữ liệu nến", "Refresh candles")}
            className="flex h-6 w-6 items-center justify-center rounded text-zinc-400 transition-colors hover:bg-white/[0.05] hover:text-zinc-200"
          >
            <RefreshCw className="h-3 w-3" />
          </button>
        </div>
      </div>

      {/* Live Floating OHLCV Legend Overlay */}
      <div className="pointer-events-none absolute top-11 left-3 z-10 flex flex-wrap items-center gap-x-2.5 gap-y-1 font-mono text-[11px] tabular-nums">
        <span className="font-sans font-semibold text-zinc-200">
          {symbolLabel}
        </span>
        {dexLabel && (
          <span className="rounded border border-white/[0.07] bg-[#12151f]/90 px-1.5 py-0.5 font-sans text-[10px] text-zinc-400">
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
                className={
                  candleDeltaPct >= 0 ? "text-emerald-400" : "text-rose-400"
                }
              >
                {formatAdaptivePrice(displayedCandle.close, pricePrecision)}
              </span>
            </span>
            <span
              className={
                candleDeltaPct >= 0 ? "text-emerald-400" : "text-rose-400"
              }
            >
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
              <span className="text-violet-400/90">
                MA25 {formatAdaptivePrice(activeMa25, pricePrecision)}
              </span>
            )}
            {showEma && activeEma20 !== undefined && (
              <span className="text-sky-400/90">
                EMA20 {formatAdaptivePrice(activeEma20, pricePrecision)}
              </span>
            )}
          </>
        ) : (
          <span className="text-zinc-500">
            {loading
              ? t("Đang đồng bộ nến...", "Syncing candles...")
              : hasError
                ? t("Không thể tải dữ liệu nến", "Unable to load live candles")
                : t("Chọn pool để xem", "Select a pool")}
          </span>
        )}
        {(liveTickSource || sourceLabel) && (
          <span className="text-[10px] text-zinc-600">
            ·{" "}
            {liveEnabled && liveTickSource
              ? liveTickSource
              : sourceLabel === "coingecko-pro"
                ? "CoinGecko Pro"
                : sourceLabel}
          </span>
        )}
      </div>

      {/* TradingView Lightweight-Charts Mount Container (nodrag only — NO nowheel so wheel zooms React Flow!) */}
      <div ref={containerRef} className="nodrag min-h-0 flex-1 w-full" />

      {/* Empty / Error fallback overlay */}
      {!loading && candles.length === 0 && !liveLatestBar && (
        <div className="pointer-events-none absolute inset-x-0 bottom-0 top-9 flex items-center justify-center">
          <div className="rounded-xl border border-white/[0.08] bg-[#11131b]/90 px-4 py-2.5 text-xs text-zinc-400">
            {hasError
              ? t("Không thể tải dữ liệu nến trực tiếp", "Unable to load live candles")
              : t(
                  "Không có dữ liệu nến cho pool/khung thời gian này",
                  "No candle data available for this pool/timeframe"
                )}
          </div>
        </div>
      )}
    </div>
  );
}

export default TradingViewChart;
