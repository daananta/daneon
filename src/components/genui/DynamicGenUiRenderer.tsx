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
        <div className="flex items-center justify-between gap-2">
          <span className="truncate text-xs font-semibold">{alert.title}</span>
          {alert.metricFormatted && (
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
  const displayRows = compact ? table.rows.slice(0, 3) : table.rows.slice(0, 8);
  const cellPad = table.columns.length >= 4 ? "px-2 py-1.5" : "px-2.5 py-2";

  return (
    <div className="overflow-hidden rounded-[var(--radius-panel)] border border-border bg-surface-0 text-[11px]">
      <div className="border-b border-border bg-surface-2 px-3 py-2 text-xs font-semibold text-zinc-100">
        {table.title}
      </div>
      <div className="overflow-x-auto daneon-scroll">
        <table className="w-full border-collapse text-left font-mono tabular-nums">
          <thead className="bg-surface-1 font-sans text-[11px] uppercase tracking-wider text-zinc-400">
            <tr className="border-b border-border">
              <th scope="col" className={`${cellPad} font-medium leading-tight`}>
                {table.rowLabel}
              </th>
              {table.columns.map((c) => (
                <th
                  key={c.label}
                  scope="col"
                  className={`${cellPad} text-right font-medium leading-tight`}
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
                <td className={`whitespace-nowrap ${cellPad} text-zinc-300`}>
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
            className="flex items-center justify-between gap-2 text-xs"
          >
            <div className="flex min-w-0 items-center gap-1.5">
              <span
                className={`h-2 w-2 shrink-0 rounded-full ${COLOR_BAR_CLASS[item.color]}`}
              />
              <span className="truncate text-zinc-300">{item.label}</span>
            </div>
            <div className="flex shrink-0 items-center gap-2 font-mono tabular-nums">
              <span className="text-zinc-100">{item.formatted}</span>
              <span className="w-11 text-right text-[11px] text-zinc-400">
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
}: DynamicGenUiRendererProps) {
  const { t } = useLanguage();
  const [formulaAuditOpen, setFormulaAuditOpen] = useState(false);

  const marketCtx = useMemo(() => buildGenUiMarketContext(pool), [pool]);
  const evaluated = useMemo(
    () => evaluateGenUiApp(spec, values, marketCtx),
    [spec, values, marketCtx]
  );

  const provenanceSources = useMemo<ProvenancePopoverSource[]>(() => {
    const list: ProvenancePopoverSource[] = [];
    if (pool?.geckoTerminalUrl) {
      list.push({
        label: "GeckoTerminal",
        href: pool.geckoTerminalUrl,
        detail: `${pool.baseSymbol}/${pool.quoteSymbol}`,
      });
    }
    if (pool?.baseMint) {
      list.push({
        label: "Solscan",
        href: `https://solscan.io/token/${pool.baseMint}`,
        detail: `${pool.baseSymbol} SPL mint`,
      });
    }
    return list;
  }, [pool]);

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

  // EXPANDED MODE (Responsive 3-Col Bento on @5xl, clean vertical flow on narrower sizes)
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
            <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
              {widget.title}
            </div>
          )}
          <div className={`grid gap-2 ${kpiGridCols}`}>
            {widget.items.map((kpi) => (
              <div
                key={kpi.label}
                className="min-w-0 rounded-[var(--radius-panel)] border border-border bg-surface-0 px-3 py-2"
              >
                <div
                  title={kpi.label}
                  className="truncate text-[11px] font-medium text-zinc-400"
                >
                  {kpi.label}
                </div>
                <div
                  className={`mt-0.5 truncate font-mono text-sm font-semibold tabular-nums ${toneTextClass(kpi.tone)}`}
                >
                  {kpi.formatted}
                </div>
                {kpi.subtitle && (
                  <div className="mt-0.5 truncate text-[11px] text-zinc-500">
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
        <div className="mt-3 rounded-[var(--radius-control)] border border-amber-400/30 bg-amber-400/10 p-2 font-mono text-[11px] text-amber-200">
          {evaluated.formulaErrors.map((err, i) => (
            <div key={i}>{err}</div>
          ))}
        </div>
      )}
    </>
  );

  return (
    <div className="@container relative flex h-full w-full flex-col">
      <div className="grid grid-cols-1 gap-3 @5xl:h-full @5xl:grid-cols-[260px_minmax(0,1fr)_420px] @5xl:overflow-hidden">
        {/* LEFT COLUMN: Parameters + Guardrails + Formula Audit Trigger */}
        <div className="flex min-w-0 flex-col gap-2.5 @5xl:min-h-0 @5xl:overflow-y-auto @5xl:daneon-scroll">
          <div className="rounded-[var(--radius-panel)] border border-border bg-surface-0 p-3">
            <div className="flex items-center justify-between gap-2 border-b border-border pb-2">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-zinc-300">
                <SlidersHorizontal
                  className="h-3.5 w-3.5 text-accent"
                  aria-hidden="true"
                />
                {t("Thông số", "Parameters")} ({spec.inputs.length})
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

          {inactiveAlerts.length > 0 && (
            <div className="flex flex-col gap-1.5 rounded-[var(--radius-panel)] border border-border bg-surface-0 px-3 py-2.5">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                {t("Cảnh báo", "Guardrails")}
              </div>
              {inactiveAlerts.slice(0, 3).map((a) => (
                <div
                  key={a.title}
                  className="flex items-center justify-between gap-2 text-[11px] text-zinc-300"
                >
                  <span className="inline-flex min-w-0 items-center gap-1.5">
                    <CheckCircle2
                      className="h-3.5 w-3.5 shrink-0 text-up"
                      aria-hidden="true"
                    />
                    <span className="truncate">{a.title}</span>
                  </span>
                  <span className="shrink-0 font-mono text-[11px] text-up">
                    {a.metricFormatted ?? t("An toàn", "Clear")}
                  </span>
                </div>
              ))}
            </div>
          )}

          {formulaAuditOpen && (
            <div className="rounded-[var(--radius-panel)] border border-border bg-surface-0 p-3 text-xs @5xl:hidden">
              {formulaAuditContent}
            </div>
          )}
        </div>

        {/* CENTER COLUMN: Active Alerts + KPI Grid + Gauge + Payoff Chart */}
        <div className="flex min-w-0 flex-col gap-2.5 @5xl:min-h-0 @5xl:overflow-y-auto @5xl:daneon-scroll">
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

        {/* RIGHT COLUMN: Scenario Matrix Table + Breakdown + Notes */}
        <div className="flex min-w-0 flex-col gap-2.5 @5xl:min-h-0 @5xl:overflow-y-auto @5xl:daneon-scroll">
          {rightColumnWidgets.map((widget, idx) =>
            renderWidget(widget, "right", idx)
          )}

          {spec.notes && (
            <div className="rounded-[var(--radius-panel)] border border-border bg-surface-0 px-3 py-2 text-[11px] leading-snug text-zinc-400">
              <p className="line-clamp-4">{spec.notes}</p>
            </div>
          )}
        </div>
      </div>

      {/* Widescreen Inline Formula Audit Overlay */}
      {formulaAuditOpen && (
        <div
          onClick={() => setFormulaAuditOpen(false)}
          className="hidden @5xl:absolute @5xl:inset-0 @5xl:z-30 @5xl:flex @5xl:items-center @5xl:justify-center @5xl:rounded-[var(--radius-panel)] @5xl:bg-surface-0/85 @5xl:p-5 @5xl:backdrop-blur-sm"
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
