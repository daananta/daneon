"use client";

import { useMemo, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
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
  ShieldCheck,
  SlidersHorizontal,
  X,
} from "lucide-react";
import {
  ProvenancePopover,
  type ProvenancePopoverSource,
} from "@/components/ui/ProvenancePopover";
import { UiTooltip } from "@/components/ui/Tooltip";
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
  type GenUiMathAudit,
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

// Aligned strictly with DaNeon token palette
const COLOR_HEX: Record<GenUiColor, string> = {
  sky: "#38bdf8",
  emerald: "#22c55e",
  rose: "#ef4444",
  amber: "#f59e0b",
  violet: "#94a3b8",
};

const COLOR_BAR_CLASS: Record<GenUiColor, string> = {
  sky: "bg-accent",
  emerald: "bg-up",
  rose: "bg-down",
  amber: "bg-amber-400",
  violet: "bg-zinc-400",
};

function toneTextClass(tone: GenUiTone): string {
  switch (tone) {
    case "positive":
      return "text-up";
    case "negative":
      return "text-down";
    case "warning":
      return "text-amber-400";
    case "info":
      return "text-accent";
    default:
      return "text-zinc-100";
  }
}

function gaugeFillClass(tone: GenUiTone): string {
  switch (tone) {
    case "positive":
      return "bg-up";
    case "warning":
      return "bg-amber-400";
    case "negative":
      return "bg-down";
    default:
      return "bg-accent";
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
        className="nodrag nopan flex items-center justify-between gap-2 rounded-[var(--radius-control)] border border-border bg-surface-0 px-2.5 py-1.5"
      >
        <span className="truncate text-xs text-zinc-300">{input.label}</span>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onChange(isOn ? 0 : 1);
          }}
          className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors ${
            isOn
              ? "border-border-focus bg-surface-3 text-accent"
              : "border-border bg-surface-2 text-zinc-400"
          }`}
        >
          <span
            className={`h-1.5 w-1.5 rounded-full ${
              isOn ? "bg-accent" : "bg-zinc-500"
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
        className="nodrag nopan flex items-center justify-between gap-2 rounded-[var(--radius-control)] border border-border bg-surface-0 px-2.5 py-1.5"
      >
        <span className="truncate text-xs text-zinc-300">{input.label}</span>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onChange(clampVal(value - input.step));
            }}
            className="flex h-6 w-6 items-center justify-center rounded-[var(--radius-control)] border border-border bg-surface-2 text-zinc-300 hover:bg-surface-3"
            aria-label={`Decrease ${input.label}`}
          >
            <Minus className="h-3 w-3" aria-hidden="true" />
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
            className="h-6 w-20 rounded-[var(--radius-control)] border border-border bg-surface-1 px-1.5 text-right font-mono text-xs tabular-nums text-zinc-100 focus:border-border-focus"
          />
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onChange(clampVal(value + input.step));
            }}
            className="flex h-6 w-6 items-center justify-center rounded-[var(--radius-control)] border border-border bg-surface-2 text-zinc-300 hover:bg-surface-3"
            aria-label={`Increase ${input.label}`}
          >
            <Plus className="h-3 w-3" aria-hidden="true" />
          </button>
          {input.unit && (
            <span className="text-[11px] text-zinc-400">{input.unit}</span>
          )}
        </div>
      </div>
    );
  }

  // Default: Slider
  return (
    <label
      onClick={(e) => e.stopPropagation()}
      className="nodrag nopan flex flex-col gap-1"
    >
      <div className="flex items-center justify-between gap-2 text-[11px]">
        <span className="truncate text-zinc-400">{input.label}</span>
        <span className="shrink-0 font-mono font-semibold tabular-nums text-zinc-100">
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
        className={`daneon-slider w-full ${compact ? "h-1.5" : "h-2"}`}
      />
      {!compact && (
        <div className="flex items-center justify-between font-mono text-[11px] tabular-nums text-zinc-500 @5xl:hidden">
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
      ? "border-down/35 bg-down/10 text-red-200"
      : alert.severity === "warning"
        ? "border-amber-400/35 bg-amber-400/10 text-amber-200"
        : alert.severity === "ok"
          ? "border-up/35 bg-up/10 text-green-200"
          : "border-border-focus bg-surface-2 text-zinc-200";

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
      className={`flex items-start gap-2 rounded-[var(--radius-panel)] border px-3 ${compact ? "py-1.5" : "py-2"} ${styles}`}
    >
      <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span
            className={`text-xs font-semibold ${
              compact ? "truncate" : "leading-snug"
            }`}
          >
            {alert.title}
          </span>
          {alert.metricFormatted &&
            (alert.metricValue === undefined ||
              Math.abs(alert.metricValue) >= 0.005) && (
              <span className="shrink-0 rounded-[var(--radius-control)] bg-surface-0/70 px-1.5 py-0.5 font-mono text-[11px] font-semibold tabular-nums">
                {alert.metricFormatted}
              </span>
            )}
        </div>
        <p
          className={`mt-0.5 text-[11px] leading-snug opacity-90 ${
            compact ? "line-clamp-1" : ""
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
      className={`rounded-[var(--radius-panel)] border border-border bg-surface-0 ${
        compact ? "px-3 py-2" : "p-3"
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-xs font-medium text-zinc-300">
          {gauge.label}
        </span>
        <span
          className={`font-mono text-xs font-semibold tabular-nums ${toneTextClass(gauge.tone)}`}
        >
          {gauge.formatted}
        </span>
      </div>
      <div className="relative mt-2 h-2 w-full overflow-hidden rounded-full bg-surface-3">
        <div
          className={`h-full rounded-full transition-[width] duration-150 ${gaugeFillClass(gauge.tone)}`}
          style={{ width: `${gauge.pct}%` }}
        />
        {warnPos !== null && (
          <span
            className="absolute inset-y-0 w-px bg-amber-400"
            style={{ left: `${warnPos}%` }}
          />
        )}
        {dangerPos !== null && (
          <span
            className="absolute inset-y-0 w-px bg-down"
            style={{ left: `${dangerPos}%` }}
          />
        )}
      </div>
      {!compact && (
        <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-zinc-400">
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
    tick: { fill: "#94a3b8", fontSize: 11 },
    axisLine: { stroke: "rgba(255,255,255,0.08)" },
    tickLine: false,
  };

  const tooltipContentStyle = {
    backgroundColor: "#151b27",
    border: "1px solid rgba(255,255,255,0.12)",
    borderRadius: 8,
    fontSize: 11,
  };

  return (
    <div className="rounded-[var(--radius-panel)] border border-border bg-surface-0 p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="text-xs font-semibold text-zinc-100">{chart.title}</div>
        <div className="flex flex-wrap items-center gap-2 text-[11px]">
          {chart.series.map((s) => (
            <span
              key={s.key}
              className="inline-flex items-center gap-1 text-zinc-300"
            >
              <span
                className={`h-2 w-2 rounded-full ${COLOR_BAR_CLASS[s.color]}`}
              />
              {s.label}
            </span>
          ))}
          {hasRef && chart.referenceXLabel && (
            <span className="rounded-[var(--radius-control)] border border-down/35 bg-down/10 px-1.5 py-0.5 font-mono text-[11px] text-down">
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
              <CartesianGrid
                stroke="rgba(255,255,255,0.06)"
                strokeDasharray="3 3"
              />
              <XAxis
                dataKey="xFormatted"
                {...commonAxisProps}
                minTickGap={18}
              />
              <YAxis
                {...commonAxisProps}
                width={64}
                tickFormatter={(v: number) =>
                  formatGenUiValue(v, chart.yFormat)
                }
              />
              <Tooltip
                contentStyle={tooltipContentStyle}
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
              <CartesianGrid
                stroke="rgba(255,255,255,0.06)"
                strokeDasharray="3 3"
              />
              <XAxis
                dataKey="x"
                type="number"
                domain={[chart.xMin, chart.xMax]}
                {...commonAxisProps}
                tickFormatter={(v: number) =>
                  formatGenUiValue(v, chart.xFormat)
                }
              />
              <YAxis
                {...commonAxisProps}
                width={64}
                tickFormatter={(v: number) =>
                  formatGenUiValue(v, chart.yFormat)
                }
              />
              <Tooltip
                contentStyle={tooltipContentStyle}
                formatter={tooltipFormatter}
                labelFormatter={tooltipLabelFormatter}
              />
              {chart.zeroLine && (
                <ReferenceLine y={0} stroke="#64748b" strokeDasharray="3 3" />
              )}
              {hasRef && (
                <ReferenceLine
                  x={chart.referenceX}
                  stroke="#ef4444"
                  strokeDasharray="4 3"
                  label={
                    chart.referenceXLabel
                      ? {
                          value: chart.referenceXLabel,
                          fill: "#ef4444",
                          fontSize: 11,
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
                      stopOpacity={0.28}
                    />
                    <stop
                      offset="95%"
                      stopColor={COLOR_HEX[s.color]}
                      stopOpacity={0.02}
                    />
                  </linearGradient>
                ))}
              </defs>
              <CartesianGrid
                stroke="rgba(255,255,255,0.06)"
                strokeDasharray="3 3"
              />
              <XAxis
                dataKey="x"
                type="number"
                domain={[chart.xMin, chart.xMax]}
                {...commonAxisProps}
                tickFormatter={(v: number) =>
                  formatGenUiValue(v, chart.xFormat)
                }
              />
              <YAxis
                {...commonAxisProps}
                width={64}
                tickFormatter={(v: number) =>
                  formatGenUiValue(v, chart.yFormat)
                }
              />
              <Tooltip
                contentStyle={tooltipContentStyle}
                formatter={tooltipFormatter}
                labelFormatter={tooltipLabelFormatter}
              />
              {chart.zeroLine && (
                <ReferenceLine y={0} stroke="#64748b" strokeDasharray="3 3" />
              )}
              {hasRef && (
                <ReferenceLine
                  x={chart.referenceX}
                  stroke="#ef4444"
                  strokeDasharray="4 3"
                  label={
                    chart.referenceXLabel
                      ? {
                          value: chart.referenceXLabel,
                          fill: "#ef4444",
                          fontSize: 11,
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
  const displayRows = compact ? table.rows.slice(0, 3) : table.rows.slice(0, 10);
  const isDense = table.columns.length >= 5;
  const cellPad = isDense
    ? "px-1.5 py-1.5"
    : table.columns.length >= 4
      ? "px-2 py-1.5"
      : "px-2.5 py-2";
  const textSize = isDense ? "text-[11px]" : "text-[11px]";

  return (
    <div
      data-testid="genui-scenario-table"
      className={`overflow-hidden rounded-[var(--radius-panel)] border border-border bg-surface-0 ${textSize}`}
    >
      <div className="border-b border-border bg-surface-2 px-3 py-2 text-xs font-semibold text-zinc-100">
        {table.title}
      </div>
      <div className="overflow-x-auto daneon-scroll">
        <table className="w-full border-collapse text-left font-mono tabular-nums">
          <thead className="bg-surface-1 font-sans text-[10.5px] uppercase tracking-normal text-zinc-400">
            <tr className="border-b border-border">
              <th
                scope="col"
                className={`whitespace-nowrap ${cellPad} font-medium leading-tight`}
              >
                {table.rowLabel}
              </th>
              {table.columns.map((c) => (
                <th
                  key={c.label}
                  scope="col"
                  className={`whitespace-nowrap ${cellPad} text-right font-medium leading-tight`}
                >
                  {c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {displayRows.map((row, idx) => (
              <tr
                key={`${row.rowValue}_${idx}`}
                className="transition-colors hover:bg-surface-2/50"
              >
                <td className={`whitespace-nowrap ${cellPad} font-medium text-zinc-300`}>
                  {row.rowLabelFormatted}
                </td>
                {row.cells.map((cell, cIdx) => {
                  const isSigned =
                    cell.format === "usd_signed" ||
                    cell.format === "pct_signed";
                  const cellTone = cell.isNegativeHighlight
                    ? "font-semibold text-down"
                    : isSigned && cell.value > 0
                      ? "text-up"
                      : isSigned && cell.value < 0
                        ? "text-down"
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
  const positiveItems = breakdown.items.filter((i) => i.value > 0);
  const positiveSum = positiveItems.reduce((acc, i) => acc + i.value, 0);

  return (
    <div
      className={`rounded-[var(--radius-panel)] border border-border bg-surface-0 ${
        compact ? "p-2.5" : "p-3"
      }`}
    >
      <div className="mb-2 text-xs font-semibold text-zinc-100">
        {breakdown.title}
      </div>
      <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-surface-3">
        {positiveItems.map((item, idx) => {
          const barPct = positiveSum > 0 ? (item.value / positiveSum) * 100 : 0;
          return (
            <div
              key={`${item.label}_${idx}`}
              title={`${item.label}: ${item.formatted} (${barPct.toFixed(1)}%)`}
              className={`h-full ${COLOR_BAR_CLASS[item.color]}`}
              style={{ width: `${Math.max(barPct, 0)}%` }}
            />
          );
        })}
      </div>
      <div className="mt-2.5 flex flex-col gap-1.5">
        {breakdown.items.map((item, idx) => {
          const isDeduction = item.value < 0;
          const displayPct =
            !isDeduction && positiveSum > 0
              ? `${((item.value / positiveSum) * 100).toFixed(1)}%`
              : "—";
          return (
            <div
              key={`${item.label}_${idx}`}
              className="flex items-center justify-between gap-2 text-xs"
            >
              <div className="flex min-w-0 items-center gap-1.5">
                <span
                  className={`h-2 w-2 shrink-0 rounded-full ${
                    isDeduction ? "bg-down" : COLOR_BAR_CLASS[item.color]
                  }`}
                />
                <span className="truncate text-zinc-300">{item.label}</span>
              </div>
              <div className="flex shrink-0 items-center gap-2 font-mono tabular-nums">
                <span className={isDeduction ? "text-down" : "text-zinc-100"}>
                  {item.formatted}
                </span>
                <span className="w-11 text-right text-[11px] text-zinc-400">
                  {displayPct}
                </span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export interface MathVerifiedPopoverBadgeProps {
  spec: GenUiAppSpec;
  evaluatedComputed?: Record<string, number>;
  className?: string;
}

export function MathVerifiedPopoverBadge({
  spec,
  evaluatedComputed,
  className = "",
}: MathVerifiedPopoverBadgeProps) {
  const { t } = useLanguage();
  const audit: GenUiMathAudit | undefined = spec.mathAudit;
  const isVerified = audit ? audit.verified : false;
  const hasIssues = Boolean(audit && !audit.verified && audit.issues.length > 0);
  const computedList = spec.computed ?? [];

  const stop = (e: React.SyntheticEvent) => {
    e.stopPropagation();
  };

  const pillClass = isVerified
    ? "border-up/25 bg-up/10 text-up hover:border-up/45 hover:bg-up/15"
    : hasIssues
      ? "border-amber-400/35 bg-amber-400/10 text-amber-300 hover:border-amber-400/55"
      : "border-border bg-surface-1 text-zinc-300 hover:border-border-focus hover:bg-surface-3 hover:text-zinc-100";

  const pillLabel = isVerified
    ? t("✓ Đã kiểm chứng toán", "✓ Math Verified")
    : hasIssues
      ? t("Cảnh báo công thức", "Formula Notice")
      : t("AST an toàn", "Safe AST");

  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button
          type="button"
          data-testid="math-verified-badge"
          aria-label={pillLabel}
          onClick={stop}
          onPointerDown={stop}
          className={`nodrag nopan inline-flex h-6 shrink-0 items-center gap-1 rounded-[var(--radius-control)] border px-2 text-[11px] font-medium transition-colors ${pillClass} ${className}`.trim()}
        >
          {hasIssues ? (
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          ) : !isVerified ? (
            <ShieldCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          ) : null}
          <span className="whitespace-nowrap">{pillLabel}</span>
        </button>
      </Popover.Trigger>

      <Popover.Portal>
        <Popover.Content
          side="bottom"
          align="end"
          sideOffset={6}
          collisionPadding={12}
          onClick={stop}
          onPointerDown={stop}
          className="nodrag nopan z-[120] w-[352px] max-w-[92vw] rounded-[var(--radius-panel)] border border-border bg-surface-2 p-3 text-xs text-zinc-200 shadow-2xl"
        >
          <div className="mb-2.5 flex items-center justify-between gap-2 border-b border-border pb-2">
            <div className="flex min-w-0 items-center gap-1.5">
              <ShieldCheck
                className={`h-4 w-4 shrink-0 ${isVerified ? "text-up" : "text-accent"}`}
                aria-hidden="true"
              />
              <span className="truncate text-xs font-semibold text-zinc-100">
                {t("Kiểm chứng công thức AST & biên", "AST & Boundary Math Audit")}
              </span>
            </div>
            {audit ? (
              <span
                className={`shrink-0 rounded-[var(--radius-control)] border px-1.5 py-0.5 font-mono text-[11px] font-semibold tabular-nums ${
                  isVerified
                    ? "border-up/30 bg-up/10 text-up"
                    : "border-amber-400/35 bg-amber-400/10 text-amber-300"
                }`}
              >
                {audit.checksPassed}/{audit.checksTotal}{" "}
                {isVerified ? "PASS" : t("LỖI", "WARN")}
              </span>
            ) : (
              <span className="shrink-0 rounded-[var(--radius-control)] border border-border bg-surface-1 px-1.5 py-0.5 font-mono text-[11px] text-zinc-300">
                AST
              </span>
            )}
          </div>

          {audit ? (
            <>
              <div className="grid grid-cols-2 gap-2">
                <div className="rounded-[var(--radius-control)] border border-border bg-surface-1 px-2.5 py-2">
                  <div className="text-[11px] text-zinc-400">
                    {t("Kiểm tra AST & biên", "AST & Boundary Checks")}
                  </div>
                  <div
                    className={`mt-0.5 font-mono text-xs font-semibold tabular-nums ${
                      isVerified ? "text-up" : "text-amber-300"
                    }`}
                  >
                    {audit.checksPassed}/{audit.checksTotal} PASS
                  </div>
                </div>
                <div className="rounded-[var(--radius-control)] border border-border bg-surface-1 px-2.5 py-2">
                  <div className="text-[11px] text-zinc-400">
                    {t("Điểm biên đã quét", "Boundary Points Swept")}
                  </div>
                  <div className="mt-0.5 font-mono text-xs font-semibold tabular-nums text-zinc-100">
                    {audit.boundaryPointsTested.toLocaleString("en-US")}
                  </div>
                  <div className="font-mono text-[11px] text-zinc-400">
                    {isVerified
                      ? "0 NaN · 0 Infinity"
                      : t(
                          `${audit.issues.length} cảnh báo`,
                          `${audit.issues.length} issue(s)`
                        )}
                  </div>
                </div>
              </div>

              <div className="mt-2 space-y-1 rounded-[var(--radius-control)] border border-border bg-surface-1 px-2.5 py-2 text-[11px]">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-zinc-400">
                    {t("Thang % & độ nhạy biến", "%-scale & monotonicity")}
                  </span>
                  <span className={isVerified ? "font-semibold text-up" : "font-semibold text-amber-300"}>
                    {isVerified ? "✓ PASS" : t("Cần xem", "Check")}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-zinc-400">
                    {t("Tự sửa công thức", "Harness auto-repair")}
                  </span>
                  <span className="font-mono text-zinc-200">
                    {audit.repaired
                      ? t("Đã tự sửa & kiểm lại", "Auto-repaired")
                      : t("Chuẩn ngay lần đầu", "First-pass clean")}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-zinc-400">{t("Bộ máy", "Engine")}</span>
                  <span className="font-mono text-zinc-300">{audit.engine}</span>
                </div>
              </div>

              {audit.issues.length > 0 && (
                <div className="mt-2 rounded-[var(--radius-control)] border border-amber-400/30 bg-amber-400/10 p-2 text-[11px] text-amber-200">
                  <ul className="space-y-1">
                    {audit.issues.slice(0, 4).map((iss, idx) => (
                      <li key={idx} className="leading-snug">
                        • {iss}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          ) : (
            <div className="rounded-[var(--radius-control)] border border-border bg-surface-1 px-2.5 py-2 text-[11px] text-zinc-300">
              {t(
                "Bộ mô phỏng cục bộ an toàn · 0 eval / 0 new Function · AST toán học xác định.",
                "Safe deterministic local evaluator · zero eval / zero new Function · verified formula AST."
              )}
            </div>
          )}

          {computedList.length > 0 && (
            <div className="mt-2.5">
              <div className="mb-1 flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                <span>{t("Công thức đã kiểm chứng", "Verified Formulas")}</span>
                <span className="font-mono tabular-nums text-zinc-400">
                  {computedList.length}
                </span>
              </div>
              <div className="max-h-36 space-y-1 overflow-y-auto pr-0.5 font-mono text-[11px] daneon-scroll">
                {computedList.slice(0, 8).map((c) => (
                  <div
                    key={c.key}
                    className="flex items-baseline justify-between gap-2 rounded-[var(--radius-control)] border border-border bg-surface-1 px-2 py-1"
                  >
                    <div className="min-w-0 truncate text-zinc-300" title={`${c.key} = ${c.formula}`}>
                      <span className="text-accent">{c.key}</span>
                      <span className="text-zinc-500"> = </span>
                      <span className="text-zinc-400">{c.formula}</span>
                    </div>
                    {evaluatedComputed &&
                      typeof evaluatedComputed[c.key] === "number" && (
                        <span className="shrink-0 tabular-nums text-zinc-100">
                          {(Math.abs(evaluatedComputed[c.key]) < 1e-9
                            ? 0
                            : evaluatedComputed[c.key]
                          ).toLocaleString("en-US", {
                            maximumFractionDigits: 4,
                          })}
                        </span>
                      )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export function DynamicGenUiRenderer({
  spec,
  values,
  pool,
  mode,
  onChangeValue,
  onResetValues,
}: DynamicGenUiRendererProps) {
  const { t } = useLanguage();
  const [formulaAuditOpen, setFormulaAuditOpen] = useState(false);

  const marketCtx = useMemo(() => buildGenUiMarketContext(pool), [pool]);
  const evaluated = useMemo(
    () => evaluateGenUiApp(spec, values, marketCtx),
    [spec, values, marketCtx]
  );

  const provenanceSources = useMemo<ProvenancePopoverSource[]>(() => {
    const list: ProvenancePopoverSource[] = [
      {
        label: "CoinGecko API",
        href: "https://www.coingecko.com/en/api",
        detail: t("Giá thị trường & thanh khoản Solana", "Solana market spot & liquidity"),
      },
    ];
    list.push({
      label: "GeckoTerminal",
      href: pool?.geckoTerminalUrl ?? "https://www.geckoterminal.com/solana/pools",
      detail: pool
        ? `${pool.baseSymbol}/${pool.quoteSymbol}`
        : t("Dữ liệu pool & APR Solana", "Solana DEX pool & APR telemetry"),
    });
    list.push({
      label: "Solana RPC / Solscan",
      href: pool?.baseMint
        ? `https://solscan.io/token/${pool.baseMint}`
        : "https://solscan.io",
      detail: pool?.baseMint
        ? `${pool.baseSymbol} SPL mint`
        : t("Dữ liệu on-chain Solana", "Solana on-chain telemetry"),
    });
    return list;
  }, [pool, t]);

  // COMPACT MODE
  if (mode === "compact") {
    const activeAlert = evaluated.widgets.find(
      (w): w is EvaluatedAlertWidget => w.type === "alert" && w.active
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
      <div className="flex flex-col gap-2.5 px-3 py-2.5">
        {spec.mathAudit && (
          <div className="flex items-center justify-end">
            <MathVerifiedPopoverBadge
              spec={spec}
              evaluatedComputed={evaluated.computed}
            />
          </div>
        )}
        {activeAlert && <AlertBanner alert={activeAlert} compact />}

        {evaluated.summaryKpis.length > 0 && (
          <div
            className={`grid gap-2 ${
              evaluated.summaryKpis.length === 1
                ? "grid-cols-1"
                : evaluated.summaryKpis.length === 2
                  ? "grid-cols-2"
                  : "grid-cols-3"
            }`}
          >
            {evaluated.summaryKpis.slice(0, 3).map((kpi) => (
              <div
                key={kpi.label}
                title={`${kpi.label}: ${kpi.formatted}`}
                className="min-w-0 rounded-[var(--radius-control)] border border-border bg-surface-0 px-2.5 py-2"
              >
                <div className="truncate text-[11px] font-medium text-zinc-400">
                  {kpi.label}
                </div>
                <div
                  className={`mt-0.5 truncate font-mono text-xs font-semibold tabular-nums ${toneTextClass(kpi.tone)}`}
                >
                  {kpi.formatted}
                </div>
              </div>
            ))}
          </div>
        )}

        {visibleInputs.length > 0 && (
          <div className="nodrag nopan flex flex-col gap-2">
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

        {gaugeWidget ? (
          <GaugeWidgetView gauge={gaugeWidget} compact />
        ) : breakdownWidget ? (
          <BreakdownWidgetView breakdown={breakdownWidget} compact />
        ) : tableWidget ? (
          <ScenarioTableView table={tableWidget} compact />
        ) : null}
      </div>
    );
  }

  // EXPANDED MODE (Clean breathable 2-col layout: 240px Sliders Left + Uncluttered Results Right)
  const alertWidgets = evaluated.widgets.filter(
    (w): w is EvaluatedAlertWidget => w.type === "alert"
  );
  const rawActiveAlerts = alertWidgets.filter((a) => a.active);
  const hasDangerOrWarnAlert = rawActiveAlerts.some(
    (a) => a.severity === "danger" || a.severity === "warning"
  );
  // Never display contradictory "ok" banner alongside an active danger/warning verdict
  const activeAlerts = (
    hasDangerOrWarnAlert
      ? rawActiveAlerts.filter((a) => a.severity !== "ok")
      : rawActiveAlerts
  ).sort((a, b) => {
    const rank = { danger: 0, warning: 1, ok: 2, info: 3 } as const;
    return rank[a.severity] - rank[b.severity];
  });

  const nonAlertWidgets = evaluated.widgets.filter((w) => w.type !== "alert");
  const kpiWidgets = nonAlertWidgets.filter((w) => w.type === "kpi-grid");
  const gaugeWidgets = nonAlertWidgets.filter((w) => w.type === "gauge");
  const dataWidgets = nonAlertWidgets.filter(
    (w) =>
      w.type === "chart" || w.type === "scenario-table" || w.type === "breakdown"
  );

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
                ? "grid-cols-2 @xl:grid-cols-4"
                : "grid-cols-2 @xl:grid-cols-3";
      return (
        <div key={`${keyPrefix}_kpi_${idx}`} className="flex flex-col gap-1.5">
          {widget.title && (
            <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
              {widget.title}
            </div>
          )}
          <div className={`grid gap-2 ${kpiGridCols}`}>
            {widget.items.map((kpi, kIdx) => {
              const isTrailingOrphanIn2Col =
                count >= 5 && count % 2 === 1 && kIdx === count - 1;
              return (
                <div
                  key={kpi.label}
                  className={`flex min-w-0 flex-col justify-between rounded-[var(--radius-panel)] border border-border bg-surface-0 px-3 py-2 ${
                    isTrailingOrphanIn2Col ? "col-span-2 @xl:col-span-1" : ""
                  }`}
                >
                  <div className="text-[11px] leading-snug font-medium text-zinc-400">
                    {kpi.label}
                  </div>
                  <div
                    className={`mt-1 break-words font-mono text-sm leading-tight font-semibold tabular-nums ${toneTextClass(kpi.tone)}`}
                  >
                    {kpi.formatted}
                  </div>
                  {kpi.subtitle && (
                    <div className="mt-0.5 text-[11px] leading-snug text-zinc-500">
                      {kpi.subtitle}
                    </div>
                  )}
                </div>
              );
            })}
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
      {spec.mathAudit && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-border bg-surface-2 px-2.5 py-1.5 text-[11px]">
          <span
            className={`inline-flex items-center gap-1.5 font-semibold ${
              spec.mathAudit.verified ? "text-up" : "text-amber-300"
            }`}
          >
            <ShieldCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            {spec.mathAudit.verified
              ? t("Kiểm chứng toán AST & biên đạt chuẩn", "AST & Boundary Math Audit Passed")
              : t("Kiểm chứng công thức có cảnh báo", "Formula Audit Notices")}
          </span>
          <span className="font-mono tabular-nums text-zinc-300">
            {spec.mathAudit.checksPassed}/{spec.mathAudit.checksTotal} PASS ·{" "}
            {spec.mathAudit.boundaryPointsTested.toLocaleString("en-US")}{" "}
            {t("điểm biên", "boundary pts")}
          </span>
        </div>
      )}
      <div className="flex items-center justify-between gap-2">
        <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
          {t("Biến thị trường trực tiếp", "Live Market Context")}
        </div>
        <ProvenancePopover sources={provenanceSources} />
      </div>
      <div className="mt-2 flex flex-wrap gap-1.5 font-mono text-[11px] tabular-nums">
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
            className="rounded-[var(--radius-control)] border border-border bg-surface-2 px-2 py-0.5 text-zinc-200"
          >
            <span className="text-accent">{k}</span>={v}
          </span>
        ))}
      </div>

      {spec.computed && spec.computed.length > 0 && (
        <div className="mt-3">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
            {t("Biến trung gian đã tính", "Computed Variables")} (
            {spec.computed.length})
          </div>
          <div className="mt-1.5 grid grid-cols-1 gap-1.5 font-mono text-[11px] @3xl:grid-cols-2">
            {spec.computed.map((c) => (
              <div
                key={c.key}
                className="flex items-baseline justify-between gap-2 rounded-[var(--radius-control)] border border-border bg-surface-2 px-2.5 py-1.5"
              >
                <div className="min-w-0 truncate text-zinc-300">
                  <span className="text-accent">{c.key}</span>
                  <span className="text-zinc-500"> = </span>
                  <span className="text-zinc-400">{c.formula}</span>
                </div>
                <span className="shrink-0 tabular-nums text-zinc-100">
                  {(Math.abs(evaluated.computed[c.key] ?? 0) < 1e-9
                    ? 0
                    : (evaluated.computed[c.key] ?? 0)
                  ).toLocaleString("en-US", {
                    maximumFractionDigits: 4,
                  })}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {evaluated.formulaErrors.length > 0 && (
        <div className="mt-3 rounded-[var(--radius-control)] border border-amber-400/30 bg-amber-400/10 p-2 font-mono text-[11px] text-amber-200">
          {evaluated.formulaErrors.map((err, i) => (
            <div key={i}>{err}</div>
          ))}
        </div>
      )}
    </>
  );

  return (
    <div className="@container relative flex min-h-full w-full flex-col @[520px]:h-full">
      <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 @[520px]:grid-cols-[192px_minmax(0,1fr)] @[520px]:overflow-hidden @2xl:grid-cols-[224px_minmax(0,1fr)]">
        {/* LEFT COLUMN: Clean Sliders Card (falls below results on ultra-narrow <520px so live KPIs stay visible!) */}
        <div className="order-2 flex min-w-0 flex-col gap-2.5 @[520px]:order-1 @[520px]:min-h-0 @[520px]:overflow-y-auto @[520px]:pr-0.5 daneon-scroll">
          <div className="rounded-[var(--radius-panel)] border border-border bg-surface-0 p-3">
            <div className="flex items-center justify-between gap-1.5 border-b border-border pb-2">
              <div className="flex min-w-0 items-center gap-1 whitespace-nowrap text-[11px] font-semibold uppercase tracking-wide text-zinc-300">
                <SlidersHorizontal
                  className="h-3.5 w-3.5 shrink-0 text-accent"
                  aria-hidden="true"
                />
                <span className="truncate">
                  {t("Thông số", "Params")} ({spec.inputs.length})
                </span>
              </div>
              <div className="nodrag nopan flex items-center gap-1">
                <UiTooltip content={t("Công thức toán", "Formulas")}>
                  <button
                    type="button"
                    onClick={() => setFormulaAuditOpen((v) => !v)}
                    aria-label={t("Công thức toán", "Formulas")}
                    className={`relative flex h-6 w-6 items-center justify-center rounded-[var(--radius-control)] border transition-colors ${
                      formulaAuditOpen
                        ? "border-border-focus bg-surface-3 text-accent"
                        : "border-border bg-surface-2 text-zinc-400 hover:border-border-focus hover:text-zinc-100"
                    }`}
                  >
                    <Code2 className="h-3.5 w-3.5" aria-hidden="true" />
                    {evaluated.formulaErrors.length > 0 && (
                      <span className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-down" />
                    )}
                  </button>
                </UiTooltip>
                {onResetValues && (
                  <UiTooltip content={t("Đặt lại", "Reset")}>
                    <button
                      type="button"
                      onClick={onResetValues}
                      aria-label={t("Đặt lại", "Reset")}
                      className="flex h-6 w-6 items-center justify-center rounded-[var(--radius-control)] border border-border bg-surface-2 text-zinc-400 transition-colors hover:border-border-focus hover:text-zinc-100"
                    >
                      <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </UiTooltip>
                )}
              </div>
            </div>

            <div className="mt-3 space-y-2.5">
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
          </div>

          {formulaAuditOpen && (
            <div className="rounded-[var(--radius-panel)] border border-border bg-surface-0 p-3 text-xs @[520px]:hidden">
              {formulaAuditContent}
            </div>
          )}
        </div>

        {/* RIGHT COLUMN: Verdict Banner -> Unwrapped KPI Grid -> Charts & Tables */}
        <div className="@container order-1 flex min-w-0 flex-1 flex-col gap-2.5 @[520px]:order-2 @[520px]:min-h-0 @[520px]:overflow-y-auto @[520px]:pr-0.5 daneon-scroll">
          {activeAlerts.length > 0 && (
            <div className="flex flex-col gap-2">
              {activeAlerts.slice(0, 1).map((alert) => (
                <AlertBanner key={alert.title} alert={alert} compact={false} />
              ))}
            </div>
          )}

          {kpiWidgets.map((widget, idx) => renderWidget(widget, "kpi", idx))}

          {gaugeWidgets.map((widget, idx) => renderWidget(widget, "gauge", idx))}

          {dataWidgets.length > 0 && (() => {
            // Wide scenario tables (>=3 data cols, i.e. >=4 total cols) ALWAYS span full width so zero columns ever clip
            const fullSpanIdx = new Set<number>();
            dataWidgets.forEach((w, i) => {
              if (w.type === "scenario-table" && w.columns.length >= 3) {
                fullSpanIdx.add(i);
              }
            });
            let runCount = 0;
            for (let i = 0; i < dataWidgets.length; i += 1) {
              if (fullSpanIdx.has(i)) {
                if (runCount % 2 === 1) fullSpanIdx.add(i - 1);
                runCount = 0;
              } else {
                runCount += 1;
              }
            }
            if (runCount % 2 === 1 && dataWidgets.length > 0) {
              fullSpanIdx.add(dataWidgets.length - 1);
            }

            return (
              <div
                className={`grid grid-cols-1 gap-3 ${
                  dataWidgets.length >= 2 ? "@3xl:grid-cols-2" : ""
                }`}
              >
                {dataWidgets.map((widget, idx) => {
                  const spanFull = fullSpanIdx.has(idx);
                  return (
                    <div
                      key={`data_wrap_${idx}`}
                      className={`min-w-0 ${spanFull ? "@3xl:col-span-2" : ""}`}
                    >
                      {renderWidget(widget, "data", idx)}
                    </div>
                  );
                })}
              </div>
            );
          })()}

          {spec.notes && (
            <div className="rounded-[var(--radius-panel)] border border-border bg-surface-0 px-3 py-2 text-[11px] leading-snug text-zinc-400">
              <p className="line-clamp-4">{spec.notes}</p>
            </div>
          )}
        </div>
      </div>

      {/* Inline Formula Audit Overlay (@[520px]+) */}
      {formulaAuditOpen && (
        <div
          onClick={() => setFormulaAuditOpen(false)}
          className="hidden @[520px]:absolute @[520px]:inset-0 @[520px]:z-30 @[520px]:flex @[520px]:items-center @[520px]:justify-center @[520px]:rounded-[var(--radius-panel)] @[520px]:bg-surface-0/85 @[520px]:p-4 @[520px]:backdrop-blur-sm"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-2xl rounded-[var(--radius-panel)] border border-border bg-surface-1 p-4 shadow-2xl"
          >
            <div className="mb-3 flex items-center justify-between gap-2 border-b border-border pb-2.5">
              <div className="flex items-center gap-2 text-xs font-semibold text-zinc-100">
                <Code2 className="h-4 w-4 text-accent" aria-hidden="true" />
                <span>
                  {t(
                    "Soi công thức toán & biến thị trường sống",
                    "Live Formula Audit & Market Context"
                  )}
                </span>
                <span
                  className={`rounded-[var(--radius-control)] px-2 py-0.5 font-mono text-[11px] ${
                    evaluated.formulaErrors.length === 0
                      ? "bg-up/15 text-up"
                      : "bg-amber-400/15 text-amber-300"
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
                className="nodrag nopan flex h-6 w-6 items-center justify-center rounded-[var(--radius-control)] border border-border bg-surface-2 text-zinc-400 hover:border-border-focus hover:text-zinc-100"
                aria-label={t("Đóng", "Close")}
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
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
