"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  IChartApi,
  ISeriesApi,
  Logical,
  SeriesType,
  UTCTimestamp,
} from "lightweight-charts";
import {
  AlignJustify,
  ArrowUpRight,
  Eye,
  EyeOff,
  Magnet,
  Minus,
  MousePointer2,
  Ruler,
  Square,
  Trash2,
  TrendingUp,
  Undo2,
} from "lucide-react";
import { toast } from "sonner";
import { UiTooltip } from "@/components/ui/Tooltip";
import { useLanguage } from "@/lib/i18n";
import type { TerminalCandle } from "@/terminal/types";
import {
  FIB_RETRACEMENT_LEVELS,
  type ChartDrawingItem,
  type DrawingAnchor,
  type DrawingToolId,
} from "./drawing-types";

export interface ChartDrawingRailProps {
  activeTool: DrawingToolId;
  onSelectTool: (tool: DrawingToolId) => void;
  magnet: boolean;
  onToggleMagnet: () => void;
  hidden: boolean;
  onToggleHidden: () => void;
  drawingCount: number;
  onUndo: () => void;
  onClearAll: () => void;
}

export function ChartDrawingRail({
  activeTool,
  onSelectTool,
  magnet,
  onToggleMagnet,
  hidden,
  onToggleHidden,
  drawingCount,
  onUndo,
  onClearAll,
}: ChartDrawingRailProps): React.ReactNode {
  const { t } = useLanguage();

  const tools: Array<{
    id: DrawingToolId;
    label: string;
    Icon: React.ComponentType<{ className?: string }>;
  }> = [
    { id: "cursor", label: t("Con trỏ (Esc)", "Crosshair (Esc)"), Icon: MousePointer2 },
    { id: "trendline", label: t("Đường xu hướng", "Trendline"), Icon: TrendingUp },
    { id: "hline", label: t("Đường giá ngang", "Horizontal Line"), Icon: Minus },
    { id: "fib", label: t("Fibonacci thoái lui", "Fib Retracement"), Icon: AlignJustify },
    { id: "rect", label: t("Vùng hỗ trợ / kháng cự", "Rectangle Zone"), Icon: Square },
    { id: "measure", label: t("Đo khoảng giá & nến", "Measure Ruler"), Icon: Ruler },
    {
      id: "long-position",
      label: t("Vị thế Long R:R (2:1)", "Long Position R:R (2:1)"),
      Icon: ArrowUpRight,
    },
  ];

  const baseBtn =
    "nodrag nopan inline-flex h-7 w-7 items-center justify-center rounded-[var(--radius-control)] border transition-colors";

  return (
    <div
      role="toolbar"
      aria-label={t("Công cụ vẽ biểu đồ", "Chart drawing tools")}
      className="flex w-9 shrink-0 flex-col items-center gap-1 border-r border-border bg-surface-1 py-1.5 select-none"
    >
      {tools.map(({ id, label, Icon }) => {
        const isActive = activeTool === id;
        return (
          <UiTooltip key={id} content={label} side="right">
            <button
              type="button"
              aria-label={label}
              aria-pressed={isActive}
              onClick={() => onSelectTool(id)}
              className={`${baseBtn} ${
                isActive
                  ? "border-border-focus bg-accent/15 text-accent"
                  : "border-transparent bg-transparent text-zinc-400 hover:bg-surface-2 hover:text-zinc-100"
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
            </button>
          </UiTooltip>
        );
      })}

      <div className="my-0.5 h-px w-5 bg-border" />

      <UiTooltip
        content={t("Hút giá OHLC (Magnet)", "Magnet Snap (OHLC)")}
        side="right"
      >
        <button
          type="button"
          aria-label={t("Hút giá OHLC", "Magnet Snap")}
          aria-pressed={magnet}
          onClick={onToggleMagnet}
          className={`${baseBtn} ${
            magnet
              ? "border-border-focus bg-accent/15 text-accent"
              : "border-transparent bg-transparent text-zinc-400 hover:bg-surface-2 hover:text-zinc-100"
          }`}
        >
          <Magnet className="h-3.5 w-3.5" />
        </button>
      </UiTooltip>

      <UiTooltip
        content={
          hidden
            ? t("Hiện nét vẽ", "Show Drawings")
            : t("Ẩn nét vẽ", "Hide Drawings")
        }
        side="right"
      >
        <button
          type="button"
          aria-label={hidden ? t("Hiện nét vẽ", "Show Drawings") : t("Ẩn nét vẽ", "Hide Drawings")}
          aria-pressed={hidden}
          onClick={onToggleHidden}
          className={`${baseBtn} ${
            hidden
              ? "border-border-focus bg-surface-2 text-accent"
              : "border-transparent bg-transparent text-zinc-400 hover:bg-surface-2 hover:text-zinc-100"
          }`}
        >
          {hidden ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
        </button>
      </UiTooltip>

      <UiTooltip content={t("Hoàn tác nét vẽ", "Undo Drawing")} side="right">
        <button
          type="button"
          aria-label={t("Hoàn tác nét vẽ", "Undo Drawing")}
          disabled={drawingCount === 0}
          onClick={onUndo}
          className={`${baseBtn} border-transparent bg-transparent text-zinc-400 hover:bg-surface-2 hover:text-zinc-100 disabled:cursor-not-allowed disabled:opacity-35`}
        >
          <Undo2 className="h-3.5 w-3.5" />
        </button>
      </UiTooltip>

      <UiTooltip content={t("Xóa tất cả nét vẽ", "Clear All Drawings")} side="right">
        <button
          type="button"
          aria-label={t("Xóa tất cả nét vẽ", "Clear All Drawings")}
          disabled={drawingCount === 0}
          onClick={onClearAll}
          className={`${baseBtn} border-transparent bg-transparent text-zinc-400 hover:bg-surface-2 hover:text-down disabled:cursor-not-allowed disabled:opacity-35`}
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </UiTooltip>
    </div>
  );
}

export interface ChartDrawingLayerProps {
  poolAddress: string;
  chart: IChartApi | null;
  series: ISeriesApi<SeriesType> | null;
  candles: TerminalCandle[];
  activeTool: DrawingToolId;
  onToolComplete: () => void;
  magnet: boolean;
  hidden: boolean;
  version: number;
  undoSignal: number;
  clearSignal: number;
  onCountChange: (count: number) => void;
}

const DRAWINGS_STORAGE_PREFIX = "daneon_chart_drawings_v1:";
const VALID_PERSISTED_TOOLS = new Set<Exclude<DrawingToolId, "cursor">>([
  "trendline",
  "hline",
  "fib",
  "rect",
  "measure",
  "long-position",
]);

function formatPriceLabel(price: number): string {
  if (!Number.isFinite(price)) return "$0.00";
  const abs = Math.abs(price);
  const sign = price < 0 ? "-" : "";
  if (abs >= 1_000) {
    return `${sign}$${abs.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  if (abs >= 1) {
    return `${sign}$${abs.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 3 })}`;
  }
  if (abs >= 0.01) {
    return `${sign}$${abs.toLocaleString("en-US", { minimumFractionDigits: 4, maximumFractionDigits: 4 })}`;
  }
  if (abs >= 0.0001) {
    return `${sign}$${abs.toLocaleString("en-US", { minimumFractionDigits: 6, maximumFractionDigits: 6 })}`;
  }
  return `${sign}$${abs.toExponential(2)}`;
}

function formatDuration(seconds: number, isVi: boolean): string {
  const abs = Math.max(0, Math.round(Math.abs(seconds)));
  if (abs < 60) return `${abs}s`;
  const days = Math.floor(abs / 86_400);
  const hours = Math.floor((abs % 86_400) / 3_600);
  const mins = Math.floor((abs % 3_600) / 60);
  if (days > 0) return isVi ? `${days}n ${hours}g` : `${days}d ${hours}h`;
  if (hours > 0) return isVi ? `${hours}g ${mins}p` : `${hours}h ${mins}m`;
  return isVi ? `${mins}p` : `${mins}m`;
}

function estimateBarStep(candles: TerminalCandle[]): number {
  if (candles.length < 2) return 60;
  const diffs: number[] = [];
  for (let i = 1; i < Math.min(candles.length, 20); i += 1) {
    const d = candles[i].time - candles[i - 1].time;
    if (d > 0) diffs.push(d);
  }
  if (diffs.length === 0) return 60;
  diffs.sort((a, b) => a - b);
  return diffs[Math.floor(diffs.length / 2)];
}

function loadDrawingsForPool(poolAddress: string): ChartDrawingItem[] {
  if (!poolAddress || typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(`${DRAWINGS_STORAGE_PREFIX}${poolAddress}`);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is ChartDrawingItem => {
      if (typeof item !== "object" || item === null) return false;
      const r = item as Record<string, unknown>;
      return (
        typeof r.id === "string" &&
        typeof r.tool === "string" &&
        VALID_PERSISTED_TOOLS.has(r.tool as Exclude<DrawingToolId, "cursor">) &&
        Array.isArray(r.anchors) &&
        r.anchors.length >= 1 &&
        r.anchors.every(
          (a) =>
            typeof a === "object" &&
            a !== null &&
            typeof (a as DrawingAnchor).time === "number" &&
            Number.isFinite((a as DrawingAnchor).time) &&
            typeof (a as DrawingAnchor).price === "number" &&
            Number.isFinite((a as DrawingAnchor).price),
        )
      );
    });
  } catch {
    return [];
  }
}

function saveDrawingsForPool(poolAddress: string, items: ChartDrawingItem[]): void {
  if (!poolAddress || typeof window === "undefined") return;
  try {
    const persistent = items.filter((d) => d.tool !== "measure");
    if (persistent.length === 0) {
      window.localStorage.removeItem(`${DRAWINGS_STORAGE_PREFIX}${poolAddress}`);
    } else {
      window.localStorage.setItem(
        `${DRAWINGS_STORAGE_PREFIX}${poolAddress}`,
        JSON.stringify(persistent),
      );
    }
  } catch {
    // Ignore storage quota errors
  }
}

function findNearestCandle(candles: TerminalCandle[], targetTime: number): TerminalCandle | null {
  if (candles.length === 0) return null;
  let lo = 0;
  let hi = candles.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (candles[mid].time < targetTime) lo = mid + 1;
    else hi = mid;
  }
  if (lo > 0) {
    const prev = candles[lo - 1];
    const curr = candles[lo];
    return Math.abs(targetTime - prev.time) <= Math.abs(curr.time - targetTime) ? prev : curr;
  }
  return candles[lo];
}

export function ChartDrawingLayer({
  poolAddress,
  chart,
  series,
  candles,
  activeTool,
  onToolComplete,
  magnet,
  hidden,
  version,
  undoSignal,
  clearSignal,
  onCountChange,
}: ChartDrawingLayerProps): React.ReactNode {
  const { locale, t } = useLanguage();
  const isVi = locale === "vi";
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState<{ width: number; height: number }>({ width: 0, height: 0 });
  const [drawings, setDrawings] = useState<ChartDrawingItem[]>([]);
  const [loadedPool, setLoadedPool] = useState<string>("");
  const [draftStart, setDraftStart] = useState<DrawingAnchor | null>(null);
  const [draftCurrent, setDraftCurrent] = useState<DrawingAnchor | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const lastUndoRef = useRef(undoSignal);
  const lastClearRef = useRef(clearSignal);
  const barStepSec = useMemo(() => estimateBarStep(candles), [candles]);

  // Measure SVG overlay size cleanly
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const sync = () => {
      const rect = el.getBoundingClientRect();
      setSize((prev) =>
        prev.width === Math.round(rect.width) && prev.height === Math.round(rect.height)
          ? prev
          : { width: Math.round(rect.width), height: Math.round(rect.height) },
      );
    };
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // SSR-safe per-pool hydration
  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      const restored = loadDrawingsForPool(poolAddress);
      setDrawings(restored);
      setLoadedPool(poolAddress);
      setDraftStart(null);
      setDraftCurrent(null);
      setSelectedId(null);
    });
    return () => {
      active = false;
    };
  }, [poolAddress]);

  // Persist drawings & notify count
  useEffect(() => {
    onCountChange(drawings.length);
    if (loadedPool === poolAddress && poolAddress) {
      saveDrawingsForPool(poolAddress, drawings);
    }
  }, [drawings, loadedPool, poolAddress, onCountChange]);

  // Reset draft whenever switching back to cursor
  useEffect(() => {
    if (activeTool === "cursor") {
      queueMicrotask(() => {
        setDraftStart(null);
        setDraftCurrent(null);
      });
    }
  }, [activeTool]);

  // Handle undoSignal increments
  useEffect(() => {
    if (undoSignal === lastUndoRef.current) return;
    lastUndoRef.current = undoSignal;
    queueMicrotask(() => {
      setDrawings((prev) => prev.slice(0, -1));
      setSelectedId(null);
    });
  }, [undoSignal]);

  // Handle clearSignal increments
  useEffect(() => {
    if (clearSignal === lastClearRef.current) return;
    lastClearRef.current = clearSignal;
    queueMicrotask(() => {
      setDrawings((prev) => {
        if (prev.length > 0) {
          toast.success(t("Đã xóa tất cả nét vẽ", "Cleared all chart drawings"));
        }
        return [];
      });
      setDraftStart(null);
      setDraftCurrent(null);
      setSelectedId(null);
    });
  }, [clearSignal, t]);

  // Keyboard shortcuts: Esc cancels draft / tool / measure; Backspace/Delete deletes selected drawing
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inEditable =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable);
      if (inEditable) return;

      if (e.key === "Escape") {
        if (draftStart || activeTool !== "cursor") {
          setDraftStart(null);
          setDraftCurrent(null);
          onToolComplete();
          return;
        }
        if (selectedId) {
          setSelectedId(null);
          return;
        }
        setDrawings((prev) =>
          prev.some((d) => d.tool === "measure")
            ? prev.filter((d) => d.tool !== "measure")
            : prev,
        );
      } else if ((e.key === "Backspace" || e.key === "Delete") && selectedId) {
        e.preventDefault();
        setDrawings((prev) => prev.filter((d) => d.id !== selectedId));
        setSelectedId(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeTool, draftStart, onToolComplete, selectedId]);

  const timeToX = useCallback(
    (time: number): number | null => {
      if (!chart) return null;
      const ts = chart.timeScale();
      const direct = ts.timeToCoordinate(time as UTCTimestamp);
      if (direct !== null && Number.isFinite(direct)) return direct;

      if (candles.length === 0) return null;
      const first = candles[0];
      const last = candles[candles.length - 1];
      let logical: number;
      if (time <= first.time) {
        logical = (time - first.time) / barStepSec;
      } else if (time >= last.time) {
        logical = candles.length - 1 + (time - last.time) / barStepSec;
      } else {
        let lo = 0;
        let hi = candles.length - 1;
        while (lo + 1 < hi) {
          const mid = (lo + hi) >> 1;
          if (candles[mid].time <= time) lo = mid;
          else hi = mid;
        }
        const span = Math.max(1, candles[hi].time - candles[lo].time);
        logical = lo + (time - candles[lo].time) / span;
      }
      const coord = ts.logicalToCoordinate(logical as Logical);
      return coord !== null && Number.isFinite(coord) ? coord : null;
    },
    [barStepSec, candles, chart],
  );

  const priceToY = useCallback(
    (price: number): number | null => {
      if (!series) return null;
      const y = series.priceToCoordinate(price);
      return y !== null && Number.isFinite(y) ? y : null;
    },
    [series],
  );

  const pixelToAnchor = useCallback(
    (x: number, y: number): DrawingAnchor | null => {
      if (!chart || !series) return null;
      const rawPrice = series.coordinateToPrice(y);
      if (rawPrice === null || !Number.isFinite(rawPrice)) return null;

      const ts = chart.timeScale();
      const directTime = ts.coordinateToTime(x);
      let rawTime: number | null =
        typeof directTime === "number" && Number.isFinite(directTime) ? directTime : null;

      if (rawTime === null && candles.length > 0) {
        const logical = ts.coordinateToLogical(x);
        if (logical !== null && Number.isFinite(logical)) {
          const idx = Math.round(logical);
          if (idx <= 0) {
            rawTime = candles[0].time + logical * barStepSec;
          } else if (idx >= candles.length - 1) {
            rawTime = candles[candles.length - 1].time + (logical - (candles.length - 1)) * barStepSec;
          } else {
            const lo = Math.floor(logical);
            const hi = Math.min(candles.length - 1, lo + 1);
            const frac = logical - lo;
            rawTime = candles[lo].time + frac * (candles[hi].time - candles[lo].time);
          }
        }
      }

      if (rawTime === null) return null;

      let price = Number(rawPrice);
      let time = Math.round(rawTime);

      if (magnet && candles.length > 0) {
        const nearest = findNearestCandle(candles, time);
        if (nearest) {
          time = nearest.time;
          const ohlc = [nearest.open, nearest.high, nearest.low, nearest.close];
          let bestPrice = price;
          let bestDist = Infinity;
          for (const candidate of ohlc) {
            const cy = series.priceToCoordinate(candidate);
            if (cy !== null && Number.isFinite(cy)) {
              const dist = Math.abs(cy - y);
              if (dist < bestDist) {
                bestDist = dist;
                bestPrice = candidate;
              }
            }
          }
          if (bestDist <= 32) {
            price = bestPrice;
          }
        }
      }

      return { time, price };
    },
    [barStepSec, candles, chart, magnet, series],
  );

  const getLocalCoords = (e: React.MouseEvent<SVGSVGElement>): { x: number; y: number } => {
    const rect = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  const handleSvgClick = (e: React.MouseEvent<SVGSVGElement>) => {
    if (activeTool === "cursor") return;
    e.stopPropagation();
    const { x, y } = getLocalCoords(e);
    const anchor = pixelToAnchor(x, y);
    if (!anchor) return;

    if (activeTool === "hline") {
      const next: ChartDrawingItem = {
        id: `draw_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        tool: "hline",
        anchors: [anchor],
      };
      setDrawings((prev) => [...prev, next]);
      onToolComplete();
      return;
    }

    if (!draftStart) {
      setDraftStart(anchor);
      setDraftCurrent(anchor);
      return;
    }

    const next: ChartDrawingItem = {
      id: `draw_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      tool: activeTool,
      anchors: [draftStart, anchor],
    };
    setDrawings((prev) =>
      activeTool === "measure"
        ? [...prev.filter((d) => d.tool !== "measure"), next]
        : [...prev, next],
    );
    setDraftStart(null);
    setDraftCurrent(null);
    onToolComplete();
  };

  const handleSvgMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (activeTool === "cursor" || !draftStart) return;
    const { x, y } = getLocalCoords(e);
    const anchor = pixelToAnchor(x, y);
    if (anchor) setDraftCurrent(anchor);
  };

  // Combine persisted drawings + live draft preview; reference `version` so pan/zoom re-projects immediately
  const renderList: Array<{ item: ChartDrawingItem; isDraft: boolean }> = useMemo(() => {
    void version;
    const list: Array<{ item: ChartDrawingItem; isDraft: boolean }> = drawings.map((item) => ({
      item,
      isDraft: false,
    }));
    if (activeTool !== "cursor" && draftStart && draftCurrent) {
      list.push({
        item: {
          id: "__draft__",
          tool: activeTool,
          anchors: [draftStart, draftCurrent],
        },
        isDraft: true,
      });
    }
    return list;
  }, [activeTool, draftCurrent, draftStart, drawings, version]);

  const renderDrawing = (item: ChartDrawingItem, isDraft: boolean) => {
    const isSelected = !isDraft && selectedId === item.id;
    const a1 = item.anchors[0];
    const a2 = item.anchors[1] ?? a1;
    const y1 = priceToY(a1.price);
    if (y1 === null) return null;

    const hitClass =
      !isDraft && activeTool === "cursor" ? "pointer-events-auto cursor-pointer" : "pointer-events-none";
    const selectHandler = (e: React.MouseEvent) => {
      if (isDraft || activeTool !== "cursor") return;
      e.stopPropagation();
      setSelectedId((prev) => (prev === item.id ? null : item.id));
    };

    // 1. Horizontal Price Line
    if (item.tool === "hline") {
      const label = formatPriceLabel(a1.price);
      const pillW = Math.max(66, label.length * 7 + 14);
      const pillX = Math.max(4, size.width - pillW - 6);
      return (
        <g key={item.id} opacity={isDraft ? 0.75 : 1}>
          <line
            x1={0}
            y1={y1}
            x2={size.width}
            y2={y1}
            stroke="transparent"
            strokeWidth={10}
            className={hitClass}
            onClick={selectHandler}
          />
          <line
            x1={0}
            y1={y1}
            x2={size.width}
            y2={y1}
            stroke={isSelected ? "#7dd3fc" : "#38bdf8"}
            strokeWidth={isSelected ? 2 : 1.25}
            strokeDasharray="5 3"
          />
          <rect
            x={pillX}
            y={y1 - 10}
            width={pillW}
            height={20}
            rx={4}
            fill="#151b27"
            stroke="#38bdf8"
            strokeWidth={1}
          />
          <text
            x={pillX + pillW / 2}
            y={y1 + 4}
            textAnchor="middle"
            fill="#e0f2fe"
            fontSize={11}
            fontFamily="var(--font-mono)"
          >
            {label}
          </text>
        </g>
      );
    }

    const x1 = timeToX(a1.time);
    const x2 = timeToX(a2.time);
    const y2 = priceToY(a2.price);
    if (x1 === null || x2 === null || y2 === null) return null;

    // 2. Trendline
    if (item.tool === "trendline") {
      return (
        <g key={item.id} opacity={isDraft ? 0.8 : 1}>
          <line
            x1={x1}
            y1={y1}
            x2={x2}
            y2={y2}
            stroke="transparent"
            strokeWidth={12}
            className={hitClass}
            onClick={selectHandler}
          />
          <line
            x1={x1}
            y1={y1}
            x2={x2}
            y2={y2}
            stroke={isSelected ? "#7dd3fc" : "#38bdf8"}
            strokeWidth={isSelected ? 2.25 : 1.6}
          />
          <circle cx={x1} cy={y1} r={3.5} fill="#0f131c" stroke="#38bdf8" strokeWidth={1.5} />
          <circle cx={x2} cy={y2} r={3.5} fill="#0f131c" stroke="#38bdf8" strokeWidth={1.5} />
        </g>
      );
    }

    const leftX = Math.min(x1, x2);
    const rightX = Math.max(x1, x2);
    const boxW = Math.max(rightX - leftX, 2);
    const topY = Math.min(y1, y2);
    const boxH = Math.max(Math.abs(y2 - y1), 2);

    // 3. Rectangle Support/Resistance Zone
    if (item.tool === "rect") {
      return (
        <g key={item.id} opacity={isDraft ? 0.8 : 1}>
          <rect
            x={leftX}
            y={topY}
            width={boxW}
            height={boxH}
            fill="rgba(56, 189, 248, 0.10)"
            stroke={isSelected ? "#7dd3fc" : "#38bdf8"}
            strokeWidth={isSelected ? 1.75 : 1.15}
            className={hitClass}
            onClick={selectHandler}
          />
          <circle cx={x1} cy={y1} r={3} fill="#0f131c" stroke="#38bdf8" strokeWidth={1.25} />
          <circle cx={x2} cy={y2} r={3} fill="#0f131c" stroke="#38bdf8" strokeWidth={1.25} />
        </g>
      );
    }

    // 4. Fibonacci Retracement (0%, 23.6%, 38.2%, 50%, 61.8%, 78.6%, 100%)
    if (item.tool === "fib") {
      const spanX = Math.max(boxW, 120);
      const fibRight = leftX + spanX;
      const priceDiff = a2.price - a1.price;
      const levelCoords = FIB_RETRACEMENT_LEVELS.map((lvl) => {
        const price = a2.price - priceDiff * lvl.ratio;
        const y = priceToY(price);
        return { ...lvl, price, y };
      }).filter((l): l is (typeof l & { y: number }) => l.y !== null);

      return (
        <g key={item.id} opacity={isDraft ? 0.8 : 1}>
          {levelCoords.slice(0, -1).map((lvl, idx) => {
            const next = levelCoords[idx + 1];
            const bandTop = Math.min(lvl.y, next.y);
            const bandH = Math.abs(next.y - lvl.y);
            return (
              <rect
                key={`${item.id}_band_${lvl.label}`}
                x={leftX}
                y={bandTop}
                width={spanX}
                height={bandH}
                fill={lvl.color}
                fillOpacity={0.055}
              />
            );
          })}
          {levelCoords.map((lvl) => (
            <g key={`${item.id}_lvl_${lvl.label}`}>
              <line
                x1={leftX}
                y1={lvl.y}
                x2={fibRight}
                y2={lvl.y}
                stroke="transparent"
                strokeWidth={8}
                className={hitClass}
                onClick={selectHandler}
              />
              <line
                x1={leftX}
                y1={lvl.y}
                x2={fibRight}
                y2={lvl.y}
                stroke={lvl.color}
                strokeWidth={lvl.ratio === 0.5 || lvl.ratio === 0.618 ? 1.4 : 1}
                strokeOpacity={isSelected ? 1 : 0.82}
              />
              <text
                x={leftX + 5}
                y={lvl.y - 3}
                fill={lvl.color}
                fontSize={11}
                fontFamily="var(--font-mono)"
              >
                {`${lvl.label} (${formatPriceLabel(lvl.price)})`}
              </text>
            </g>
          ))}
        </g>
      );
    }

    // 5. Measure Ruler (Price delta $, %, bar count & duration)
    if (item.tool === "measure") {
      const deltaPrice = a2.price - a1.price;
      const pct = a1.price !== 0 ? (deltaPrice / a1.price) * 100 : 0;
      const isUp = deltaPrice >= 0;
      const toneColor = isUp ? "#22c55e" : "#ef4444";
      const fillTint = isUp ? "rgba(34, 197, 94, 0.14)" : "rgba(239, 68, 68, 0.14)";
      const bars = Math.max(1, Math.round(Math.abs(a2.time - a1.time) / Math.max(1, barStepSec)));
      const dur = formatDuration(a2.time - a1.time, isVi);
      const line1 = `${isUp ? "+" : ""}${formatPriceLabel(deltaPrice)} (${isUp ? "+" : ""}${pct.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%)`;
      const line2 = isVi ? `${bars} nến · ${dur}` : `${bars} bars · ${dur}`;
      const calloutW = Math.max(164, Math.max(line1.length, line2.length) * 6.8 + 18);
      const calloutH = 38;
      const calloutX = Math.min(
        Math.max(6, leftX + boxW / 2 - calloutW / 2),
        Math.max(6, size.width - calloutW - 6),
      );
      const calloutY = isUp ? Math.max(6, topY - calloutH - 6) : Math.min(size.height - calloutH - 6, topY + boxH + 6);

      return (
        <g key={item.id} opacity={isDraft ? 0.9 : 1}>
          <rect
            x={leftX}
            y={topY}
            width={boxW}
            height={boxH}
            fill={fillTint}
            stroke={toneColor}
            strokeWidth={1.15}
            strokeDasharray="3 2"
            className={hitClass}
            onClick={selectHandler}
          />
          <line
            x1={x1}
            y1={y1}
            x2={x2}
            y2={y2}
            stroke={toneColor}
            strokeWidth={1.25}
            strokeDasharray="3 3"
          />
          <rect
            x={calloutX}
            y={calloutY}
            width={calloutW}
            height={calloutH}
            rx={6}
            fill="#151b27"
            stroke={toneColor}
            strokeWidth={1}
          />
          <text
            x={calloutX + calloutW / 2}
            y={calloutY + 15}
            textAnchor="middle"
            fill="#f4f4f5"
            fontSize={11}
            fontWeight={600}
            fontFamily="var(--font-mono)"
          >
            {line1}
          </text>
          <text
            x={calloutX + calloutW / 2}
            y={calloutY + 30}
            textAnchor="middle"
            fill="#94a3b8"
            fontSize={11}
            fontFamily="var(--font-mono)"
          >
            {line2}
          </text>
        </g>
      );
    }

    // 6. Long Position R:R (+2R TP green box, -1R SL red box)
    if (item.tool === "long-position") {
      const entry = a1.price;
      const slPrice = a2.price < entry ? a2.price : entry * 0.98;
      const risk = Math.max(entry - slPrice, entry * 0.005);
      const tpPrice = entry + risk * 2;
      const entryY = priceToY(entry);
      const slY = priceToY(slPrice);
      const tpY = priceToY(tpPrice);
      if (entryY === null || slY === null || tpY === null) return null;

      const zoneW = Math.max(boxW, 130);
      const zoneLeft = leftX;
      const tpTop = Math.min(tpY, entryY);
      const tpH = Math.max(Math.abs(entryY - tpY), 2);
      const slTop = Math.min(entryY, slY);
      const slH = Math.max(Math.abs(slY - entryY), 2);
      const tpPct = ((tpPrice - entry) / Math.max(entry, 1e-9)) * 100;
      const slPct = ((entry - slPrice) / Math.max(entry, 1e-9)) * 100;
      const rrText = `R:R 2.00 · TP +${tpPct.toLocaleString("en-US", { maximumFractionDigits: 1 })}% · SL -${slPct.toLocaleString("en-US", { maximumFractionDigits: 1 })}%`;
      const badgeW = Math.max(176, rrText.length * 6.5 + 16);

      return (
        <g key={item.id} opacity={isDraft ? 0.85 : 1}>
          <rect
            x={zoneLeft}
            y={tpTop}
            width={zoneW}
            height={tpH}
            fill="rgba(34, 197, 94, 0.16)"
            stroke="#22c55e"
            strokeWidth={1}
            className={hitClass}
            onClick={selectHandler}
          />
          <rect
            x={zoneLeft}
            y={slTop}
            width={zoneW}
            height={slH}
            fill="rgba(239, 68, 68, 0.16)"
            stroke="#ef4444"
            strokeWidth={1}
            className={hitClass}
            onClick={selectHandler}
          />
          <line
            x1={zoneLeft}
            y1={entryY}
            x2={zoneLeft + zoneW}
            y2={entryY}
            stroke={isSelected ? "#7dd3fc" : "#e2e8f0"}
            strokeWidth={1.5}
          />
          <rect
            x={zoneLeft + 4}
            y={entryY - 10}
            width={badgeW}
            height={20}
            rx={4}
            fill="#151b27"
            stroke="#38bdf8"
            strokeWidth={1}
          />
          <text
            x={zoneLeft + 4 + badgeW / 2}
            y={entryY + 4}
            textAnchor="middle"
            fill="#f4f4f5"
            fontSize={11}
            fontFamily="var(--font-mono)"
          >
            {rrText}
          </text>
        </g>
      );
    }

    return null;
  };

  const isDrawingMode = activeTool !== "cursor";

  return (
    <div
      ref={containerRef}
      className="pointer-events-none absolute inset-0 z-10 overflow-hidden select-none"
    >
      {!hidden && size.width > 0 && size.height > 0 && (
        <svg
          width={size.width}
          height={size.height}
          viewBox={`0 0 ${size.width} ${size.height}`}
          onClick={handleSvgClick}
          onMouseMove={handleSvgMouseMove}
          className={`h-full w-full ${
            isDrawingMode ? "pointer-events-auto cursor-crosshair" : "pointer-events-none"
          }`}
        >
          {renderList.map(({ item, isDraft }) => renderDrawing(item, isDraft))}
        </svg>
      )}

      {selectedId && !hidden && activeTool === "cursor" && (
        <div className="pointer-events-auto absolute bottom-2 left-2 flex items-center gap-2 rounded-[var(--radius-control)] border border-border bg-surface-2 px-2 py-1 text-[11px] text-zinc-300 shadow-lg">
          <span>{t("Đã chọn nét vẽ", "Drawing selected")}</span>
          <button
            type="button"
            onClick={() => {
              setDrawings((prev) => prev.filter((d) => d.id !== selectedId));
              setSelectedId(null);
            }}
            className="rounded-[var(--radius-control)] border border-border bg-surface-1 px-1.5 py-0.5 text-[11px] font-medium text-down hover:bg-surface-3"
          >
            {t("Xóa (Del)", "Delete")}
          </button>
        </div>
      )}
    </div>
  );
}
