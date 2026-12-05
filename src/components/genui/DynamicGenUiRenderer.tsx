"use client";

import { useMemo, useState } from "react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  AlertTriangle,
  CheckCircle2,
  Code2,
  Info,
  Minus,
  Plus,
  RotateCcw,
  ShieldAlert,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { ProvenanceBadge } from "@/components/ui/ProvenanceBadge";
import {
  buildGenUiMarketContext,
  evaluateGenUiApp,
  formatGenUiValue,
  type EvaluatedAlertWidget,
  type EvaluatedBreakdownWidget,
  type EvaluatedChartWidget,
  type EvaluatedGaugeWidget,
  type EvaluatedScenarioTableWidget,
  type GenUiAppSpec,
  type GenUiColor,
  type GenUiInputSpec,
  type GenUiTone,
} from "@/lib/genui-engine";
import { useLanguage } from "@/lib/i18n";
import type { SolanaPool } from "@/lib/types";

export interface DynamicGenUiRendererProps {
  spec: GenUiAppSpec;
  values: Record<string, number>;
  pool: SolanaPool | null;
  mode: "compact" | "expanded";
  onChangeValue: (key: string, value: number) => void;
  onResetValues?: () => void;
  onExpand?: () => void;
}

const COLOR_HEX: Record<GenUiColor, string> = {
  sky: "#38bdf8",
  emerald: "#34d399",
  rose: "#fb7185",
  amber: "#fbbf24",
  violet: "#a78bfa",
};

const COLOR_BAR_CLASS: Record<GenUiColor, string> = {
  sky: "bg-sky-400",
  emerald: "bg-emerald-400",
  rose: "bg-rose-400",
  amber: "bg-amber-400",
  violet: "bg-violet-400",
};

function toneTextClass(tone: GenUiTone): string {
  switch (tone) {
    case "positive":
      return "text-emerald-400";
    case "negative":
      return "text-rose-400";
    case "warning":
      return "text-amber-300";
    case "info":
      return "text-sky-300";
    default:
      return "text-zinc-100";
  }
}

function gaugeFillClass(tone: GenUiTone): string {
  switch (tone) {
    case "positive":
      return "bg-emerald-400";
    case "warning":
      return "bg-amber-400";
    case "negative":
      return "bg-rose-400";
    default:
      return "bg-sky-400";
  }
}

function formatInputReadout(val: number, unit?: string): string {
  const numStr = val.toLocaleString("en-US", {
    minimumFractionDigits: 0,
    maximumFractionDigits: Math.abs(val) < 1 ? 4 : 2,
  });
  if (!unit) return numStr;
  if (unit === "$") return `$${numStr}`;
  if (unit === "%" || unit === "x" || unit === "d") return `${numStr}${unit}`;
  return `${numStr} ${unit}`;
}

function GenUiInputControl({
  input,
  value,
  compact,
  onChange,
}: {
  input: GenUiInputSpec;
  value: number;
  compact: boolean;
  onChange: (val: number) => void;
}) {
  if (input.kind === "toggle") {
    const isOn = value !== 0;
    return (
      <div
        onClick={(e) => e.stopPropagation()}
        className="nodrag nopan flex items-center justify-between gap-2 rounded-lg border border-white/[0.06] bg-[#0a0c12] px-2.5 py-1.5"
      >
        <span className="truncate text-[11px] text-zinc-300">{input.label}</span>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onChange(isOn ? 0 : 1);
          }}
          className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] font-medium transition-colors ${
            isOn
              ? "border-violet-400/40 bg-violet-500/20 text-violet-200"
              : "border-white/[0.08] bg-white/[0.04] text-zinc-400"
          }`}
        >
          <span
            className={`h-1.5 w-1.5 rounded-full ${
              isOn ? "bg-violet-400" : "bg-zinc-500"
            }`}
          />
          {isOn ? "ON" : "OFF"}
        </button>
      </div>
    );
  }

  if (input.kind === "number") {
    const clampVal = (next: number) => {
      const clamped = Math.min(input.max, Math.max(input.min, next));
      return Number(clamped.toFixed(6));
    };
    return (
      <div
        onClick={(e) => e.stopPropagation()}
        className="nodrag nopan flex items-center justify-between gap-2 rounded-lg border border-white/[0.06] bg-[#0a0c12] px-2.5 py-1.5"
      >
        <span className="truncate text-[11px] text-zinc-300">{input.label}</span>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onChange(clampVal(value - input.step));
            }}
            className="flex h-5 w-5 items-center justify-center rounded border border-white/[0.08] bg-white/[0.03] text-zinc-300 hover:bg-white/[0.08]"
            aria-label={`Decrease ${input.label}`}
          >
            <Minus className="h-2.5 w-2.5" />
          </button>
          <input
            type="number"
            min={input.min}
            max={input.max}
            step={input.step}
            value={value}
            onClick={(e) => e.stopPropagation()}
            onChange={(e) => {
              e.stopPropagation();
              const parsed = Number(e.target.value);
              if (Number.isFinite(parsed)) onChange(clampVal(parsed));
            }}
            className="h-5 w-20 rounded border border-white/[0.08] bg-[#12141c] px-1.5 text-right font-mono text-[11px] tabular-nums text-zinc-100 focus:border-violet-400/50 focus:outline-none"
          />
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onChange(clampVal(value + input.step));
            }}
            className="flex h-5 w-5 items-center justify-center rounded border border-white/[0.08] bg-white/[0.03] text-zinc-300 hover:bg-white/[0.08]"
            aria-label={`Increase ${input.label}`}
          >
            <Plus className="h-2.5 w-2.5" />
          </button>
          {input.unit && (
            <span className="text-[10px] text-zinc-500">{input.unit}</span>
          )}
        </div>
      </div>
    );
  }

  // Default: Slider
  return (
    <label
      onClick={(e) => e.stopPropagation()}
      className="nodrag nopan flex flex-col gap-0.5"
    >
      <div className="flex items-center justify-between gap-2 text-[10.5px]">
        <span className="truncate text-zinc-400">{input.label}</span>
        <span className="shrink-0 font-mono font-medium tabular-nums text-zinc-100">
          {formatInputReadout(value, input.unit)}
        </span>
      </div>
      <input
        type="range"
        min={input.min}
        max={input.max}
        step={input.step}
        value={value}
        onClick={(e) => e.stopPropagation()}
        onChange={(e) => {
          e.stopPropagation();
          onChange(Number(e.target.value));
        }}
        className={`${compact ? "h-1" : "h-1.5"} w-full cursor-pointer accent-violet-400`}
      />
      {!compact && (
        <div className="flex items-center justify-between font-mono text-[9px] tabular-nums text-zinc-600 @5xl:hidden">
          <span>{formatInputReadout(input.min, input.unit)}</span>
          <span>{formatInputReadout(input.max, input.unit)}</span>
        </div>
      )}
    </label>
  );
}

function AlertBanner({
  alert,
  compact,
}: {
  alert: EvaluatedAlertWidget;
  compact: boolean;
}) {
  if (!alert.active) return null;
  const styles =
    alert.severity === "danger"
      ? "border-rose-500/35 bg-rose-500/[0.1] text-rose-200"
      : alert.severity === "warning"
        ? "border-amber-500/35 bg-amber-500/[0.09] text-amber-200"
        : alert.severity === "ok"
          ? "border-emerald-500/30 bg-emerald-500/[0.08] text-emerald-200"
          : "border-sky-500/30 bg-sky-500/[0.08] text-sky-200";

  const Icon =
    alert.severity === "danger"
      ? ShieldAlert
      : alert.severity === "warning"
        ? AlertTriangle
        : alert.severity === "ok"
          ? CheckCircle2
          : Info;

  return (
    <div
      className={`flex items-start gap-2 rounded-lg border px-2.5 ${compact ? "py-1.5" : "py-2"} ${styles}`}
    >
      <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2">
          <span className="truncate text-[11px] font-semibold">
            {alert.title}
          </span>
          {alert.metricFormatted && (
            <span className="shrink-0 rounded bg-black/30 px-1.5 py-0.5 font-mono text-[10px] font-semibold tabular-nums">
              {alert.metricFormatted}
            </span>
          )}
        </div>
        <p
          className={`mt-0.5 leading-snug opacity-85 ${
            compact ? "line-clamp-1 text-[10px]" : "text-[11px]"
          }`}
        >
          {alert.message}
        </p>
      </div>
    </div>
  );
}

function GaugeWidgetView({
  gauge,
  compact,
}: {
  gauge: EvaluatedGaugeWidget;
  compact: boolean;
}) {
  const span = gauge.max > gauge.min ? gauge.max - gauge.min : 1;
  const warnPos =
    gauge.warnAt !== undefined
      ? Math.min(100, Math.max(0, ((gauge.warnAt - gauge.min) / span) * 100))
      : null;
  const dangerPos =
    gauge.dangerAt !== undefined
      ? Math.min(100, Math.max(0, ((gauge.dangerAt - gauge.min) / span) * 100))
      : null;

  return (
    <div
      className={`rounded-lg border border-white/[0.06] bg-[#0a0c12] ${
        compact ? "px-2.5 py-2" : "p-3"
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-[11px] font-medium text-zinc-300">
          {gauge.label}
        </span>
        <span
          className={`font-mono text-[12px] font-semibold tabular-nums ${toneTextClass(gauge.tone)}`}
        >
          {gauge.formatted}
        </span>
      </div>
      <div className="relative mt-2 h-2 w-full overflow-hidden rounded-full bg-white/[0.07]">
        <div
          className={`h-full rounded-full transition-[width] duration-150 ${gaugeFillClass(gauge.tone)}`}
          style={{ width: `${gauge.pct}%` }}
        />
        {warnPos !== null && (
          <span
            className="absolute inset-y-0 w-px bg-amber-300/80"
            style={{ left: `${warnPos}%` }}
          />
        )}
        {dangerPos !== null && (
          <span
            className="absolute inset-y-0 w-px bg-rose-400/90"
            style={{ left: `${dangerPos}%` }}
          />
        )}
      </div>
      {!compact && (
        <div className="mt-1.5 flex items-center justify-between gap-2 text-[10px] text-zinc-500">
          <span className="font-mono tabular-nums">
            {formatGenUiValue(gauge.min, gauge.format)}
          </span>
          {gauge.caption && (
            <span className="truncate text-center text-zinc-400">
              {gauge.caption}
            </span>
          )}
          <span className="font-mono tabular-nums">
            {formatGenUiValue(gauge.max, gauge.format)}
          </span>
        </div>
      )}
    </div>
  );
}

/**
 * Lightweight inline SVG preview of the first chart widget for compact 388px Whiteboard cards.
 */
function CompactChartPreview({
  chart,
  onExpand,
  expandTooltip,
}: {
  chart: EvaluatedChartWidget;
  onExpand?: () => void;
  expandTooltip: string;
}) {
  const firstSeries = chart.series[0];
  const geom = useMemo(() => {
    if (!firstSeries || chart.points.length < 2) return null;
    const width = 340;
    const height = 56;
    const padX = 4;
    const padY = 6;
    const vals = chart.points.map((pt) => Number(pt[firstSeries.key]) || 0);
    let minY = Math.min(...vals);
    let maxY = Math.max(...vals);
    if (chart.zeroLine) {
      minY = Math.min(minY, 0);
      maxY = Math.max(maxY, 0);
    }
    const spanY = maxY - minY || Math.abs(maxY) * 0.1 || 1;
    const mapX = (idx: number) =>
      padX + (idx / (chart.points.length - 1)) * (width - padX * 2);
    const mapY = (v: number) =>
      height - padY - ((v - minY) / spanY) * (height - padY * 2);

    const coords = vals.map((v, idx) => `${mapX(idx).toFixed(1)},${mapY(v).toFixed(1)}`);
    const areaPath = `M ${coords[0]} L ${coords.slice(1).join(" L ")} L ${mapX(vals.length - 1).toFixed(1)},${(height - padY).toFixed(1)} L ${mapX(0).toFixed(1)},${(height - padY).toFixed(1)} Z`;

    const zeroY = chart.zeroLine ? mapY(0) : null;
    let refX: number | null = null;
    if (
      chart.referenceX !== undefined &&
      chart.xMax > chart.xMin &&
      chart.referenceX >= chart.xMin &&
      chart.referenceX <= chart.xMax
    ) {
      refX =
        padX +
        ((chart.referenceX - chart.xMin) / (chart.xMax - chart.xMin)) *
          (width - padX * 2);
    }

    return {
      width,
      height,
      polyline: coords.join(" "),
      areaPath,
      zeroY,
      refX,
      color: COLOR_HEX[firstSeries.color] ?? "#38bdf8",
      lastFormatted: formatGenUiValue(vals[vals.length - 1], chart.yFormat),
    };
  }, [chart, firstSeries]);

  if (!geom || !firstSeries) return null;

  return (
    <div
      role={onExpand ? "button" : undefined}
      tabIndex={onExpand ? 0 : undefined}
      title={expandTooltip}
      onClick={(e) => {
        if (!onExpand) return;
        e.stopPropagation();
        onExpand();
      }}
      onKeyDown={(e) => {
        if (!onExpand) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          e.stopPropagation();
          onExpand();
        }
      }}
      className={`nodrag nopan rounded-lg border border-white/[0.06] bg-[#0a0c12] px-2.5 py-1.5 transition-colors ${
        onExpand
          ? "cursor-pointer hover:border-violet-400/35 hover:bg-[#0e111b]"
          : ""
      }`}
    >
      <div className="mb-1 flex items-center justify-between gap-2 text-[10px]">
        <span className="truncate font-medium text-zinc-400">{chart.title}</span>
        <span className="shrink-0 font-mono tabular-nums text-zinc-200">
          {firstSeries.label}: {geom.lastFormatted}
        </span>
      </div>
      <svg
        viewBox={`0 0 ${geom.width} ${geom.height}`}
        className="h-[56px] w-full overflow-visible"
        aria-label={chart.title}
      >
        {geom.zeroY !== null && (
          <line
            x1={4}
            x2={geom.width - 4}
            y1={geom.zeroY}
            y2={geom.zeroY}
            stroke="rgba(148,163,184,0.35)"
            strokeDasharray="3 3"
            strokeWidth="1"
          />
        )}
        {geom.refX !== null && (
          <line
            x1={geom.refX}
            x2={geom.refX}
            y1={3}
            y2={geom.height - 3}
            stroke="#fb7185"
            strokeDasharray="2 2"
            strokeWidth="1"
          />
        )}
        <path d={geom.areaPath} fill={geom.color} fillOpacity="0.14" />
        <polyline
          fill="none"
          stroke={geom.color}
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
          points={geom.polyline}
        />
      </svg>
    </div>
  );
}

function ExpandedChartWidgetView({ chart }: { chart: EvaluatedChartWidget }) {
  const safeId = chart.title.replace(/[^a-zA-Z0-9]/g, "_").slice(0, 24) || "g";
  const hasRef =
    chart.referenceX !== undefined &&
    Number.isFinite(chart.referenceX) &&
    chart.referenceX >= chart.xMin &&
    chart.referenceX <= chart.xMax;

  const tooltipFormatter = (
    value: unknown,
    name: unknown
  ): [string, string] => {
    const numVal = typeof value === "number" ? value : Number(value ?? 0);
    const labelStr =
      chart.series.find((s) => s.key === String(name))?.label ?? String(name);
    return [formatGenUiValue(numVal, chart.yFormat), labelStr];
  };

  const tooltipLabelFormatter = (label: unknown): string => {
    const numVal = typeof label === "number" ? label : Number(label ?? 0);
    const formatted = Number.isFinite(numVal)
      ? formatGenUiValue(numVal, chart.xFormat)
      : String(label ?? "");
    return chart.xLabel ? `${chart.xLabel}: ${formatted}` : formatted;
  };

  const commonAxisProps = {
    tick: { fill: "#71717a", fontSize: 10 },
    axisLine: { stroke: "rgba(255,255,255,0.08)" },
    tickLine: false,
  };

  return (
    <div className="rounded-xl border border-white/[0.07] bg-[#0a0c12] p-2.5">
      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
        <div className="text-[11.5px] font-semibold text-zinc-200">
          {chart.title}
        </div>
        <div className="flex flex-wrap items-center gap-2 text-[10px]">
          {chart.series.map((s) => (
            <span key={s.key} className="inline-flex items-center gap-1 text-zinc-300">
              <span
                className={`h-2 w-2 rounded-full ${COLOR_BAR_CLASS[s.color]}`}
              />
              {s.label}
            </span>
          ))}
          {hasRef && chart.referenceXLabel && (
            <span className="rounded border border-rose-500/30 bg-rose-500/10 px-1.5 py-0.5 font-mono text-[9.5px] text-rose-300">
              {chart.referenceXLabel}:{" "}
              {formatGenUiValue(chart.referenceX!, chart.xFormat)}
            </span>
          )}
        </div>
      </div>

      <div className="h-[180px] w-full min-w-0">
        <ResponsiveContainer width="100%" height={180} minWidth={1}>
          {chart.chartType === "bar" ? (
            <BarChart
              data={chart.points}
              margin={{ top: 8, right: 12, left: 4, bottom: 4 }}
            >
              <CartesianGrid stroke="rgba(255,255,255,0.05)" strokeDasharray="3 3" />
              <XAxis
                dataKey="xFormatted"
                {...commonAxisProps}
                minTickGap={18}
              />
              <YAxis
                {...commonAxisProps}
                width={64}
                tickFormatter={(v: number) => formatGenUiValue(v, chart.yFormat)}
              />
              <Tooltip
                contentStyle={{
                  backgroundColor: "#11131b",
                  border: "1px solid rgba(255,255,255,0.12)",
                  borderRadius: 10,
                  fontSize: 11,
                }}
                formatter={tooltipFormatter}
              />
              {chart.zeroLine && (
                <ReferenceLine y={0} stroke="#64748b" strokeDasharray="3 3" />
              )}
              {chart.series.map((s) => (
                <Bar
                  key={s.key}
                  dataKey={s.key}
                  name={s.key}
                  fill={COLOR_HEX[s.color]}
                  radius={[3, 3, 0, 0]}
                  isAnimationActive={false}
                />
              ))}
            </BarChart>
          ) : chart.chartType === "line" ? (
            <LineChart
              data={chart.points}
              margin={{ top: 8, right: 12, left: 4, bottom: 4 }}
            >
              <CartesianGrid stroke="rgba(255,255,255,0.05)" strokeDasharray="3 3" />
              <XAxis
                dataKey="x"
                type="number"
                domain={[chart.xMin, chart.xMax]}
                {...commonAxisProps}
                tickFormatter={(v: number) => formatGenUiValue(v, chart.xFormat)}
              />
              <YAxis
                {...commonAxisProps}
                width={64}
                tickFormatter={(v: number) => formatGenUiValue(v, chart.yFormat)}
              />
              <Tooltip
                contentStyle={{
                  backgroundColor: "#11131b",
                  border: "1px solid rgba(255,255,255,0.12)",
                  borderRadius: 10,
                  fontSize: 11,
                }}
                formatter={tooltipFormatter}
                labelFormatter={tooltipLabelFormatter}
              />
              {chart.zeroLine && (
                <ReferenceLine y={0} stroke="#64748b" strokeDasharray="3 3" />
              )}
              {hasRef && (
                <ReferenceLine
                  x={chart.referenceX}
                  stroke="#fb7185"
                  strokeDasharray="4 3"
                  label={
                    chart.referenceXLabel
                      ? {
                          value: chart.referenceXLabel,
                          fill: "#fda4af",
                          fontSize: 10,
                          position: "insideTopRight",
                        }
                      : undefined
                  }
                />
              )}
              {chart.series.map((s) => (
                <Line
                  key={s.key}
                  type="monotone"
                  dataKey={s.key}
                  name={s.key}
                  stroke={COLOR_HEX[s.color]}
                  strokeWidth={2}
                  dot={false}
                  isAnimationActive={false}
                />
              ))}
            </LineChart>
          ) : (
            <AreaChart
              data={chart.points}
              margin={{ top: 8, right: 12, left: 4, bottom: 4 }}
            >
              <defs>
                {chart.series.map((s) => (
                  <linearGradient
                    key={s.key}
                    id={`genui_grad_${safeId}_${s.key}`}
                    x1="0"
                    y1="0"
                    x2="0"
                    y2="1"
                  >
                    <stop
                      offset="5%"
                      stopColor={COLOR_HEX[s.color]}
                      stopOpacity={0.3}
                    />
                    <stop
                      offset="95%"
                      stopColor={COLOR_HEX[s.color]}
                      stopOpacity={0.02}
                    />
                  </linearGradient>
                ))}
              </defs>
              <CartesianGrid stroke="rgba(255,255,255,0.05)" strokeDasharray="3 3" />
              <XAxis
                dataKey="x"
                type="number"
                domain={[chart.xMin, chart.xMax]}
                {...commonAxisProps}
                tickFormatter={(v: number) => formatGenUiValue(v, chart.xFormat)}
              />
              <YAxis
                {...commonAxisProps}
                width={64}
                tickFormatter={(v: number) => formatGenUiValue(v, chart.yFormat)}
              />
              <Tooltip
                contentStyle={{
                  backgroundColor: "#11131b",
                  border: "1px solid rgba(255,255,255,0.12)",
                  borderRadius: 10,
                  fontSize: 11,
                }}
                formatter={tooltipFormatter}
                labelFormatter={tooltipLabelFormatter}
              />
              {chart.zeroLine && (
                <ReferenceLine y={0} stroke="#64748b" strokeDasharray="3 3" />
              )}
              {hasRef && (
                <ReferenceLine
                  x={chart.referenceX}
                  stroke="#fb7185"
                  strokeDasharray="4 3"
                  label={
                    chart.referenceXLabel
                      ? {
                          value: chart.referenceXLabel,
                          fill: "#fda4af",
                          fontSize: 10,
                          position: "insideTopRight",
                        }
                      : undefined
                  }
                />
              )}
              {chart.series.map((s) => (
                <Area
                  key={s.key}
                  type="monotone"
                  dataKey={s.key}
                  name={s.key}
                  stroke={COLOR_HEX[s.color]}
                  strokeWidth={2}
                  fill={`url(#genui_grad_${safeId}_${s.key})`}
                  isAnimationActive={false}
                />
              ))}
            </AreaChart>
          )}
        </ResponsiveContainer>
      </div>
    </div>
  );
}

function ScenarioTableView({
  table,
  compact,
}: {
  table: EvaluatedScenarioTableWidget;
  compact: boolean;
}) {
  const displayRows = compact ? table.rows.slice(0, 3) : table.rows.slice(0, 8);
  const isDenseCols = table.columns.length >= 4;
  const cellPad =
    table.columns.length >= 5 ? "px-1 py-1.5" : isDenseCols ? "px-1.5 py-1.5" : "px-2 py-1.5";

  return (
    <div
      className={`overflow-hidden rounded-xl border border-white/[0.07] bg-[#0a0c12] ${
        compact || isDenseCols ? "text-[10px]" : "text-[11px]"
      }`}
    >
      <div className="border-b border-white/[0.06] bg-[#0f121b] px-2.5 py-1.5 text-[11px] font-semibold text-zinc-200">
        {table.title}
      </div>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left font-mono tabular-nums">
          <thead
            className={`bg-[#0d1018] font-sans uppercase text-zinc-500 ${
              isDenseCols ? "text-[8.5px] tracking-tight" : "text-[9.5px] tracking-wider"
            }`}
          >
            <tr className="border-b border-white/[0.06]">
              <th className={`${cellPad} font-medium leading-tight`}>{table.rowLabel}</th>
              {table.columns.map((c) => (
                <th
                  key={c.label}
                  className={`${cellPad} text-right font-medium leading-tight`}
                >
                  {c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-white/[0.04]">
            {displayRows.map((row, idx) => (
              <tr
                key={`${row.rowValue}_${idx}`}
                className="transition-colors hover:bg-white/[0.025]"
              >
                <td className={`whitespace-nowrap ${cellPad} text-zinc-300`}>
                  {row.rowLabelFormatted}
                </td>
                {row.cells.map((cell, cIdx) => {
                  const isSigned =
                    cell.format === "usd_signed" ||
                    cell.format === "pct_signed";
                  const cellTone = cell.isNegativeHighlight
                    ? "text-rose-400 font-semibold"
                    : isSigned && cell.value > 0
                      ? "text-emerald-400"
                      : isSigned && cell.value < 0
                        ? "text-rose-400"
                        : "text-zinc-200";
                  return (
                    <td
                      key={cIdx}
                      className={`whitespace-nowrap ${cellPad} text-right ${cellTone}`}
                    >
                      {cell.formatted}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function BreakdownWidgetView({
  breakdown,
  compact,
}: {
  breakdown: EvaluatedBreakdownWidget;
  compact: boolean;
}) {
  return (
    <div
      className={`rounded-xl border border-white/[0.07] bg-[#0a0c12] ${
        compact ? "p-2.5" : "p-3"
      }`}
    >
      <div className="mb-2 text-[11px] font-semibold text-zinc-200">
        {breakdown.title}
      </div>
      <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-white/[0.06]">
        {breakdown.items.map((item, idx) => (
          <div
            key={`${item.label}_${idx}`}
            title={`${item.label}: ${item.formatted} (${item.sharePct.toFixed(1)}%)`}
            className={`h-full ${COLOR_BAR_CLASS[item.color]}`}
            style={{ width: `${Math.max(item.sharePct, 0)}%` }}
          />
        ))}
      </div>
      <div className="mt-2.5 flex flex-col gap-1.5">
        {breakdown.items.map((item, idx) => (
          <div
            key={`${item.label}_${idx}`}
            className="flex items-center justify-between gap-2 text-[11px]"
          >
            <div className="flex min-w-0 items-center gap-1.5">
              <span
                className={`h-2 w-2 shrink-0 rounded-full ${COLOR_BAR_CLASS[item.color]}`}
              />
              <span className="truncate text-zinc-300">{item.label}</span>
            </div>
            <div className="flex shrink-0 items-center gap-2 font-mono tabular-nums">
              <span className="text-zinc-100">{item.formatted}</span>
              <span className="w-10 text-right text-[10px] text-zinc-500">
                {item.sharePct.toFixed(1)}%
              </span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function DynamicGenUiRenderer({
  spec,
  values,
  pool,
  mode,
  onChangeValue,
  onResetValues,
  onExpand,
}: DynamicGenUiRendererProps) {
  const { t } = useLanguage();
  const [formulaAuditOpen, setFormulaAuditOpen] = useState(false);

  const marketCtx = useMemo(() => buildGenUiMarketContext(pool), [pool]);
  const evaluated = useMemo(
    () => evaluateGenUiApp(spec, values, marketCtx),
    [spec, values, marketCtx]
  );
  const solscanMintUrl = pool?.baseMint
    ? `https://solscan.io/token/${pool.baseMint}`
    : undefined;

  // =========================================================================
  // COMPACT MODE (Inside 388px Whiteboard Node Card)
  // =========================================================================
  if (mode === "compact") {
    const activeAlert = evaluated.widgets.find(
      (w): w is EvaluatedAlertWidget => w.type === "alert" && w.active
    );
    const chartWidget = evaluated.widgets.find(
      (w): w is EvaluatedChartWidget => w.type === "chart"
    );
    const gaugeWidget = evaluated.widgets.find(
      (w): w is EvaluatedGaugeWidget => w.type === "gauge"
    );
    const tableWidget = evaluated.widgets.find(
      (w): w is EvaluatedScenarioTableWidget => w.type === "scenario-table"
    );
    const breakdownWidget = evaluated.widgets.find(
      (w): w is EvaluatedBreakdownWidget => w.type === "breakdown"
    );

    const visibleInputs = spec.inputs.slice(0, 3);

    return (
      <div className="flex flex-col gap-2 px-3 py-2.5">
        {/* Triggered Risk / Liquidation Alert */}
        {activeAlert && <AlertBanner alert={activeAlert} compact />}

        {/* Top Live KPIs */}
        {evaluated.summaryKpis.length > 0 && (
          <div
            className={`grid gap-1.5 ${
              evaluated.summaryKpis.length === 1
                ? "grid-cols-1"
                : evaluated.summaryKpis.length === 2
                  ? "grid-cols-2"
                  : "grid-cols-3"
            }`}
          >
            {evaluated.summaryKpis.map((kpi) => (
              <div
                key={kpi.label}
                title={`${kpi.label}: ${kpi.formatted}`}
                className="min-w-0 rounded-lg border border-white/[0.05] bg-[#0a0c12] px-2 py-1.5"
              >
                <div className="line-clamp-1 text-[8.5px] uppercase tracking-wide leading-tight text-zinc-500">
                  {kpi.label}
                </div>
                <div
                  className={`mt-0.5 truncate font-mono text-[11px] font-semibold tabular-nums ${toneTextClass(kpi.tone)}`}
                >
                  {kpi.formatted}
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Primary Inline Interactive Controls */}
        {visibleInputs.length > 0 && (
          <div className="nodrag nopan flex flex-col gap-1.5">
            {visibleInputs.map((inp) => (
              <GenUiInputControl
                key={inp.key}
                input={inp}
                value={evaluated.values[inp.key] ?? inp.defaultValue}
                compact
                onChange={(val) => onChangeValue(inp.key, val)}
              />
            ))}
          </div>
        )}

        {/* 1 Rich Preview Widget */}
        {chartWidget ? (
          <CompactChartPreview
            chart={chartWidget}
            onExpand={onExpand}
            expandTooltip={t(
              "Nhấn để mở rộng toàn bộ ứng dụng AI",
              "Click to open full Micro-App"
            )}
          />
        ) : gaugeWidget ? (
          <GaugeWidgetView gauge={gaugeWidget} compact />
        ) : tableWidget ? (
          <ScenarioTableView table={tableWidget} compact />
        ) : breakdownWidget ? (
          <BreakdownWidgetView breakdown={breakdownWidget} compact />
        ) : null}
      </div>
    );
  }

  // =========================================================================
  // EXPANDED MODE (Dense 3-Col Widescreen Bento on @5xl 1280x680; 1-Col in Sidebar)
  // =========================================================================
  const alertWidgets = evaluated.widgets.filter(
    (w): w is EvaluatedAlertWidget => w.type === "alert"
  );
  const activeAlerts = alertWidgets.filter((a) => a.active);
  const inactiveAlerts = alertWidgets.filter((a) => !a.active);
  const nonAlertWidgets = evaluated.widgets.filter((w) => w.type !== "alert");

  const tableWidgets = nonAlertWidgets.filter((w) => w.type === "scenario-table");
  const breakdownWidgets = nonAlertWidgets.filter((w) => w.type === "breakdown");
  const primaryCenterWidgets = nonAlertWidgets.filter(
    (w) => w.type === "kpi-grid" || w.type === "gauge" || w.type === "chart"
  );

  // Keep 3 columns balanced: Scenario tables + breakdowns on right; if neither exists, promote extra chart/gauge
  const rightColumnWidgets: typeof nonAlertWidgets = [
    ...tableWidgets,
    ...breakdownWidgets,
  ];
  let centerColumnWidgets = primaryCenterWidgets;
  if (rightColumnWidgets.length === 0 && primaryCenterWidgets.length > 2) {
    const promoted = primaryCenterWidgets[primaryCenterWidgets.length - 1];
    rightColumnWidgets.push(promoted);
    centerColumnWidgets = primaryCenterWidgets.slice(0, -1);
  }

  const renderWidget = (
    widget: (typeof nonAlertWidgets)[number],
    keyPrefix: string,
    idx: number
  ) => {
    if (widget.type === "kpi-grid") {
      const count = widget.items.length;
      const kpiGridCols =
        count <= 1
          ? "grid-cols-1"
          : count === 2
            ? "grid-cols-2"
            : count === 3
              ? "grid-cols-1 @md:grid-cols-3"
              : count === 4
                ? "grid-cols-2 @2xl:grid-cols-4"
                : "grid-cols-2 @xl:grid-cols-3";
      return (
        <div key={`${keyPrefix}_kpi_${idx}`} className="flex flex-col gap-1.5">
          {widget.title && (
            <div className="text-[10.5px] font-semibold uppercase tracking-wider text-zinc-400">
              {widget.title}
            </div>
          )}
          <div className={`grid gap-2 ${kpiGridCols}`}>
            {widget.items.map((kpi) => (
              <div
                key={kpi.label}
                className="min-w-0 rounded-xl border border-white/[0.07] bg-[#0a0c12] px-2.5 py-2"
              >
                <div
                  title={kpi.label}
                  className="truncate text-[9.5px] uppercase tracking-wider text-zinc-500"
                >
                  {kpi.label}
                </div>
                <div
                  className={`mt-0.5 truncate font-mono text-[14px] font-semibold tabular-nums ${toneTextClass(kpi.tone)}`}
                >
                  {kpi.formatted}
                </div>
                {kpi.subtitle && (
                  <div className="mt-0.5 truncate text-[9.5px] text-zinc-500">
                    {kpi.subtitle}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      );
    }

    if (widget.type === "gauge") {
      return (
        <GaugeWidgetView
          key={`${keyPrefix}_gauge_${idx}`}
          gauge={widget}
          compact
        />
      );
    }

    if (widget.type === "chart") {
      return (
        <ExpandedChartWidgetView
          key={`${keyPrefix}_chart_${idx}`}
          chart={widget}
        />
      );
    }

    if (widget.type === "scenario-table") {
      return (
        <ScenarioTableView
          key={`${keyPrefix}_table_${idx}`}
          table={widget}
          compact={false}
        />
      );
    }

    if (widget.type === "breakdown") {
      return (
        <BreakdownWidgetView
          key={`${keyPrefix}_breakdown_${idx}`}
          breakdown={widget}
          compact
        />
      );
    }

    return null;
  };

  const formulaAuditContent = (
    <>
      <div className="flex items-center justify-between gap-2">
        <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
          {t("Biến thị trường CoinGecko trực tiếp", "Live CoinGecko Market Context")}
        </div>
        <div className="flex items-center gap-1">
          <ProvenanceBadge
            source="coingecko"
            href={pool?.geckoTerminalUrl}
            compact
          />
          {solscanMintUrl && (
            <ProvenanceBadge source="solscan" href={solscanMintUrl} compact />
          )}
        </div>
      </div>
      <div className="mt-1.5 flex flex-wrap gap-1.5 font-mono text-[10px] tabular-nums">
        {(
          [
            ["spotPrice", formatGenUiValue(marketCtx.spotPrice, "price")],
            ["tvl", formatGenUiValue(marketCtx.tvl, "usd")],
            ["vol24h", formatGenUiValue(marketCtx.vol24h, "usd")],
            ["baseApr", formatGenUiValue(marketCtx.baseApr, "pct")],
            ["feeBps", `${marketCtx.feeBps} bps`],
            ["usdToVnd", marketCtx.usdToVnd.toLocaleString("en-US")],
          ] as const
        ).map(([k, v]) => (
          <span
            key={k}
            className="rounded border border-white/[0.07] bg-[#121520] px-1.5 py-0.5 text-zinc-300"
          >
            <span className="text-sky-300">{k}</span>={v}
          </span>
        ))}
      </div>

      {spec.computed && spec.computed.length > 0 && (
        <div className="mt-3">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
            {t("Biến trung gian đã tính", "Computed Variables")} (
            {spec.computed.length})
          </div>
          <div className="mt-1.5 grid grid-cols-1 gap-1 font-mono text-[10px] @3xl:grid-cols-2">
            {spec.computed.map((c) => (
              <div
                key={c.key}
                className="flex items-baseline justify-between gap-2 rounded bg-[#121520] px-2 py-1"
              >
                <div className="min-w-0 truncate text-zinc-300">
                  <span className="text-violet-300">{c.key}</span>
                  <span className="text-zinc-500"> = </span>
                  <span className="text-zinc-400">{c.formula}</span>
                </div>
                <span className="shrink-0 tabular-nums text-emerald-400">
                  {(evaluated.computed[c.key] ?? 0).toLocaleString("en-US", {
                    maximumFractionDigits: 4,
                  })}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {evaluated.formulaErrors.length > 0 && (
        <div className="mt-3 rounded border border-amber-500/25 bg-amber-500/10 p-2 font-mono text-[10px] text-amber-200">
          {evaluated.formulaErrors.map((err, i) => (
            <div key={i}>{err}</div>
          ))}
        </div>
      )}
    </>
  );

  return (
    <div className="@container relative flex h-full w-full flex-col">
      <div className="grid grid-cols-1 gap-3 @5xl:h-full @5xl:grid-cols-[248px_minmax(0,1fr)_452px] @5xl:overflow-hidden">
        {/* LEFT COLUMN (248px): Compact Parameters + Guardrails + Formula Audit Trigger */}
        <div className="flex min-w-0 flex-col gap-2.5 @5xl:min-h-0 @5xl:overflow-hidden">
          <div className="rounded-xl border border-white/[0.08] bg-[#0d1018] p-2.5">
            <div className="flex items-center justify-between gap-2 border-b border-white/[0.06] pb-2">
              <div className="flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-zinc-300">
                <SlidersHorizontal className="h-3.5 w-3.5 text-violet-400" />
                {t("Thông số", "Parameters")} ({spec.inputs.length})
              </div>
              <div className="nodrag nopan flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setFormulaAuditOpen((v) => !v)}
                  title={t("Công thức toán", "Formulas")}
                  aria-label={t("Công thức toán", "Formulas")}
                  className={`relative flex h-6 w-6 items-center justify-center rounded-md border transition-colors ${
                    formulaAuditOpen
                      ? "border-sky-400/40 bg-sky-500/15 text-sky-300"
                      : "border-white/[0.08] bg-white/[0.03] text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-100"
                  }`}
                >
                  <Code2 className="h-3 w-3" />
                  {evaluated.formulaErrors.length > 0 && (
                    <span className="absolute -right-0.5 -top-0.5 h-1.5 w-1.5 rounded-full bg-rose-400" />
                  )}
                </button>
                {onResetValues && (
                  <button
                    type="button"
                    onClick={onResetValues}
                    title={t("Đặt lại", "Reset")}
                    aria-label={t("Đặt lại", "Reset")}
                    className="flex h-6 w-6 items-center justify-center rounded-md border border-white/[0.08] bg-white/[0.03] text-zinc-400 transition-colors hover:bg-white/[0.08] hover:text-zinc-100"
                  >
                    <RotateCcw className="h-3 w-3" />
                  </button>
                )}
              </div>
            </div>

            <div className="mt-2.5 space-y-2">
              {spec.inputs.map((inp) => (
                <GenUiInputControl
                  key={inp.key}
                  input={inp}
                  value={evaluated.values[inp.key] ?? inp.defaultValue}
                  compact={false}
                  onChange={(val) => onChangeValue(inp.key, val)}
                />
              ))}
            </div>

            <div className="mt-2.5 flex items-center justify-end gap-1 border-t border-white/[0.06] pt-2">
              <ProvenanceBadge
                source="coingecko"
                href={pool?.geckoTerminalUrl}
                compact
              />
              {solscanMintUrl && (
                <ProvenanceBadge
                  source="solscan"
                  href={solscanMintUrl}
                  compact
                />
              )}
            </div>
          </div>

          {/* Compact Live Guardrails */}
          {inactiveAlerts.length > 0 && (
            <div className="flex flex-col gap-1 rounded-xl border border-white/[0.06] bg-[#0a0c12] px-2.5 py-2">
              <div className="text-[9.5px] font-semibold uppercase tracking-wider text-zinc-500">
                {t("Cảnh báo", "Guardrails")}
              </div>
              {inactiveAlerts.slice(0, 3).map((a) => (
                <div
                  key={a.title}
                  className="flex items-center justify-between gap-2 text-[10.5px] text-zinc-400"
                >
                  <span className="inline-flex items-center gap-1.5 truncate">
                    <CheckCircle2 className="h-3 w-3 shrink-0 text-emerald-400/80" />
                    <span className="truncate">{a.title}</span>
                  </span>
                  <span className="shrink-0 font-mono text-[10px] text-emerald-400/90">
                    {a.metricFormatted ?? t("An toàn", "Clear")}
                  </span>
                </div>
              ))}
            </div>
          )}

          {/* Narrow-container inline formula fallback (< @5xl, e.g. RightInspectorSidebar) */}
          {formulaAuditOpen && (
            <div className="rounded-xl border border-white/[0.07] bg-[#0a0c12] px-2.5 py-2 text-[11px] @5xl:hidden">
              {formulaAuditContent}
            </div>
          )}
        </div>

        {/* CENTER COLUMN (flex-1, ~550px): Active Alerts + KPI Grid + Gauge + Recharts Payoff Chart */}
        <div className="flex min-w-0 flex-col gap-2.5 @5xl:min-h-0 @5xl:overflow-hidden">
          {activeAlerts.length > 0 && (
            <div className="flex flex-col gap-1.5">
              {activeAlerts.slice(0, 2).map((alert) => (
                <AlertBanner key={alert.title} alert={alert} compact />
              ))}
            </div>
          )}

          {centerColumnWidgets.map((widget, idx) =>
            renderWidget(widget, "center", idx)
          )}
        </div>

        {/* RIGHT COLUMN (416px): Full 8-Row Scenario Matrix Table + Breakdown + Notes */}
        <div className="flex min-w-0 flex-col gap-2.5 @5xl:min-h-0 @5xl:overflow-hidden">
          {rightColumnWidgets.map((widget, idx) =>
            renderWidget(widget, "right", idx)
          )}

          {spec.notes && (
            <div className="rounded-xl border border-white/[0.06] bg-[#0a0c12] px-3 py-2 text-[10.5px] leading-snug text-zinc-400">
              <p className="line-clamp-4">{spec.notes}</p>
            </div>
          )}
        </div>
      </div>

      {/* Widescreen @5xl Inline Formula Audit Overlay Popover (zero vertical layout shift!) */}
      {formulaAuditOpen && (
        <div
          onClick={() => setFormulaAuditOpen(false)}
          className="hidden @5xl:absolute @5xl:inset-0 @5xl:z-30 @5xl:flex @5xl:items-center @5xl:justify-center @5xl:rounded-xl @5xl:bg-[#07080d]/88 @5xl:p-5 @5xl:backdrop-blur-sm"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-2xl rounded-2xl border border-white/[0.12] bg-[#0e111b] p-4 shadow-2xl"
          >
            <div className="mb-3 flex items-center justify-between gap-2 border-b border-white/[0.08] pb-2.5">
              <div className="flex items-center gap-2 text-xs font-semibold text-zinc-100">
                <Code2 className="h-4 w-4 text-sky-400" />
                <span>
                  {t(
                    "Soi công thức toán & biến thị trường sống",
                    "Live Formula Audit & Market Context"
                  )}
                </span>
                <span
                  className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${
                    evaluated.formulaErrors.length === 0
                      ? "bg-emerald-500/12 text-emerald-400"
                      : "bg-amber-500/15 text-amber-300"
                  }`}
                >
                  {evaluated.formulaErrors.length === 0
                    ? t("0 lỗi · AST an toàn", "0 errors · Safe AST")
                    : `${evaluated.formulaErrors.length} ${t("cảnh báo", "warnings")}`}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setFormulaAuditOpen(false)}
                className="nodrag nopan flex h-6 w-6 items-center justify-center rounded-lg border border-white/[0.08] text-zinc-400 hover:bg-white/[0.08] hover:text-white"
                aria-label={t("Đóng", "Close")}
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            {formulaAuditContent}
          </div>
        </div>
      )}
    </div>
  );
}

export default DynamicGenUiRenderer;
