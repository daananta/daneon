"use client";

import { StrategyInsights, type InsightTarget, type PriceEvidence } from "./StrategyInsights";
import { ReplayEvidence, ReplayInventory } from "./ReplayEvidence";
import { invalidLpReplayStructure } from "@/lib/genui/replay-binding";
import { replaySourceLabel, replaySpan, unavailableReplay } from "@/lib/genui/replay-summary";

import { useEffect, useId, useMemo, useRef, useState, type CSSProperties } from "react";
import * as Popover from "@radix-ui/react-popover";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ReferenceArea,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  AlertTriangle,
  ArrowRightLeft,
  Check,
  CheckCircle2,
  ChevronDown,
  Code2,
  Info,
  Minus,
  Plus,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  TrendingUp,
  Workflow,
  X,
} from "lucide-react";
import {
  InspectableGenUiBlock,
  type GenUiInspectProps,
} from "@/components/genui/GenUiElementCommentPopover";
import {
  ProvenancePopover,
  type ProvenancePopoverSource,
} from "@/components/ui/ProvenancePopover";
import { UiTooltip } from "@/components/ui/Tooltip";
import { formatTokenPrice } from "@/lib/format";
import {
  buildGenUiMarketContext,
  evaluateGenUiApp,
  formatGenUiValue,
  type EvaluatedAlertWidget,
  type EvaluatedBreakdownWidget,
  type EvaluatedChartWidget,
  type EvaluatedGaugeWidget,
  type EvaluatedHistoricalBacktestWidget,
  type EvaluatedHoldingsAuditWidget,
  type EvaluatedScenarioTableWidget,
  type EvaluatedStrategyCardsWidget,
  type GenUiAppSpec,
  type GenUiColor,
  type GenUiInputSpec,
  type GenUiMathAudit,
  type GenUiTone,
  type GenUiValueFormat,
  type GenUiWidgetSpec,
} from "@/lib/genui-engine";
import type { PinnedGenUiTarget } from "@/lib/genui/element-patch";
import { useLanguage } from "@/lib/i18n";
import type { SolanaPool } from "@/lib/types";

export { InspectableGenUiBlock, type GenUiInspectProps };

function buildCompactContextSnippet(obj: unknown): string {
  try {
    const json = JSON.stringify(obj);
    return json.length > 1080 ? `${json.slice(0, 1077)}...` : json;
  } catch {
    return "";
  }
}

function buildWidgetContextSnippet(specWidget: GenUiWidgetSpec | undefined): string {
  if (!specWidget) return "";
  if (specWidget.type === "historical-backtest") {
    const { candles, goldCandles, ...rest } = specWidget;
    return buildCompactContextSnippet({
      ...rest,
      candlesCount: candles?.length ?? 0,
      goldCandlesCount: goldCandles?.length ?? 0,
    });
  }
  return buildCompactContextSnippet(specWidget);
}

export interface DynamicGenUiRendererProps {
  priceEvidence?: PriceEvidence;
  spec: GenUiAppSpec;
  values: Record<string, number>;
  pool: SolanaPool | null;
  mode: "compact" | "expanded";
  onChangeValue: (key: string, value: number) => void;
  onResetValues?: () => void;
  onExpand?: () => void;
  onApplyAmountToSwap?: import("@/terminal/swap-prefill").ApplyUsdcBuy;
  onOpenExecutionFlow?: () => void;
  /** Optional replacement for the right analysis canvas (e.g. embedded Stage 2 Execution Pipeline). */
  rightContentOverride?: React.ReactNode;
  /** Optional docked footer pinned cleanly below the scrollable right analysis canvas. */
  rightFooter?: React.ReactNode;
  /** Optional Inspect-to-Edit state & handlers for picking and commenting on elements. */
  inspect?: GenUiInspectProps;
}

const SEMANTIC_KEY_LABELS: Record<string, { vi: string; en: string }> = {
  lprange: { vi: "Khung LP", en: "LP Range" },
  horizondays: { vi: "Kỳ hạn", en: "Horizon" },
  stoplosspct: { vi: "Cắt lỗ", en: "Stop Loss" },
  takeprofitpct: { vi: "Chốt lời", en: "Take Profit" },
  capital: { vi: "Vốn", en: "Capital" },
  shocktablerange: { vi: "Bảng sốc giá", en: "Shock Table Range" },
  shocktable: { vi: "Bảng sốc giá", en: "Shock Table" },
  executionsteps: { vi: "Các bước thực thi", en: "Execution Steps" },
  stakingapr: { vi: "Lãi Staking", en: "Staking APR" },
  ltvpct: { vi: "Tỷ lệ LTV", en: "LTV Ratio" },
  borrowapr: { vi: "Lãi vay", en: "Borrow APR" },
  swapsharepct: { vi: "Tỷ lệ hoán đổi", en: "Swap Share" },
  liquidationprice: { vi: "Giá thanh lý", en: "Liquidation Price" },
  netpnl: { vi: "Lãi/Lỗ ròng", en: "Net PnL" },
  reservebuffer: { vi: "Dự phòng USDC", en: "USDC Reserve" },
  allocationsplit: { vi: "Tỷ trọng phân bổ nhánh", en: "Branch Allocation Split" },
  branchallocations: { vi: "Phân bổ các nhánh", en: "Branch Allocations" },
  historicalbacktest: { vi: "Backtest 90 ngày", en: "90d Backtest" },
  backtest: { vi: "Backtest 90 ngày", en: "90d Backtest" },
};

function humanizeSemanticDiagnosticItem(raw: string, locale: "vi" | "en"): string {
  const trimmed = raw.trim();
  if (!trimmed) return trimmed;
  if (/^asset:/i.test(trimmed)) {
    const sym = trimmed.slice(6).trim();
    return locale === "vi" ? `Tài sản ${sym}` : `Asset ${sym}`;
  }
  const match = /^([a-zA-Z0-9_]+)(\s*\((.*)\))?$/.exec(trimmed);
  if (!match) return trimmed;
  const rawKey = match[1];
  const mapped = SEMANTIC_KEY_LABELS[rawKey.toLowerCase()];
  const label = mapped
    ? locale === "vi"
      ? mapped.vi
      : mapped.en
    : rawKey
        .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
        .replace(/_/g, " ")
        .replace(/^\w/, (c) => c.toUpperCase());
  if (!match[2]) return label;
  let detail = match[3].trim();
  if (locale === "vi") {
    detail = detail
      .replace(/^(\d+(?:\.\d+)?)d$/i, "$1 ngày")
      .replace(/expected\s*>=\s*(\d+),\s*got\s*(\d+)/i, "cần ≥ $1, hiện có $2")
      .replace(/expected\s*(\d+),\s*got\s*(\d+)/i, "cần $1, hiện có $2")
      .replace(/\b(\d+)\s*legs?\b/i, "$1 nhánh");
  }
  return `${label} (${detail})`;
}

function humanizeSemanticIssue(raw: string, locale: "vi" | "en"): string {
  let text = raw.trim();
  if (!text) return text;
  text = text.replace(
    /\b(lpRange|horizonDays|stopLossPct|takeProfitPct|capital|shockTableRange|shockTable|executionSteps|stakingApr|ltvPct|borrowApr|swapSharePct|liquidationPrice|netPnl|reserveBuffer|allocationSplit|branchAllocations|historicalBacktest|backtest)\b(\s*\([^)]*\))?/g,
    (full) => humanizeSemanticDiagnosticItem(full, locale)
  );
  if (locale === "vi") {
    text = text
      .replace(/^Parameter mismatch\(es\):/i, "Thông số chưa khớp:")
      .replace(/^Missing requested deliverable\(s\):/i, "Thiếu đầu ra yêu cầu:")
      .replace(/^Missing execution pipeline:/i, "Thiếu quy trình thực thi:")
      .replace(/^Incomplete execution pipeline:/i, "Quy trình thực thi chưa đủ bước:")
      .replace(/^Capital mismatch:/i, "Vốn chưa khớp:");
  }
  return text;
}

const FORMULA_TOKEN_LABELS: Record<string, { vi: string; en: string }> = {
  bal: { vi: "Cân bằng", en: "Balanced" },
  agg: { vi: "Tối ưu phí", en: "Max-Fee" },
  safe: { vi: "An toàn", en: "Safe" },
  eff: { vi: "Hiệu dụng", en: "Effective" },
  est: { vi: "Dự kiến", en: "Est." },
  lp: { vi: "LP", en: "LP" },
  apr: { vi: "APR", en: "APR" },
  apy: { vi: "APY", en: "APY" },
  pnl: { vi: "PnL", en: "PnL" },
  il: { vi: "IL", en: "IL" },
  ltv: { vi: "LTV", en: "LTV" },
  liq: { vi: "Thanh lý", en: "Liquidation" },
  tvl: { vi: "TVL", en: "TVL" },
  vol: { vi: "Khối lượng", en: "Volume" },
  bps: { vi: "bps", en: "bps" },
  usdc: { vi: "USDC", en: "USDC" },
  sol: { vi: "SOL", en: "SOL" },
  paxg: { vi: "PAXG", en: "PAXG" },
  rwa: { vi: "RWA", en: "RWA" },
  hodl: { vi: "HODL", en: "HODL" },
  cap: { vi: "Vốn", en: "Capital" },
  capital: { vi: "Vốn", en: "Capital" },
  alloc: { vi: "Phân bổ", en: "Alloc" },
  ret: { vi: "Lợi nhuận", en: "Return" },
  mult: { vi: "Hệ số", en: "Multiplier" },
  val: { vi: "Giá trị", en: "Value" },
  value: { vi: "Giá trị", en: "Value" },
  sim: { vi: "Mô phỏng", en: "Simulated" },
  spot: { vi: "Spot", en: "Spot" },
  shock: { vi: "Sốc", en: "Shock" },
  crash: { vi: "Sập", en: "Crash" },
  hedge: { vi: "Phòng thủ", en: "Hedge" },
  hedged: { vi: "Có phòng vệ", en: "Hedged" },
  unhedged: { vi: "Không phòng vệ", en: "Unhedged" },
  gold: { vi: "Vàng", en: "Gold" },
  fee: { vi: "Phí", en: "Fee" },
  fees: { vi: "Phí", en: "Fees" },
  yield: { vi: "Lãi", en: "Yield" },
  expected: { vi: "Dự kiến", en: "Expected" },
  net: { vi: "Ròng", en: "Net" },
  drawdown: { vi: "Sụt giảm", en: "Drawdown" },
  saved: { vi: "Cứu được", en: "Saved" },
  shift: { vi: "Tái cân bằng", en: "Rebalance" },
  before: { vi: "Trước", en: "Before" },
  after: { vi: "Sau", en: "After" },
  risky: { vi: "Biến động", en: "Volatile" },
  stable: { vi: "Ổn định", en: "Stable" },
  weight: { vi: "Tỷ trọng", en: "Weight" },
  budget: { vi: "Ngân sách", en: "Budget" },
  ratio: { vi: "Tỷ lệ", en: "Ratio" },
  loss: { vi: "Lỗ", en: "Loss" },
  rate: { vi: "Tỷ lệ", en: "Rate" },
  price: { vi: "Giá", en: "Price" },
  entry: { vi: "Vào lệnh", en: "Entry" },
  borrow: { vi: "Vay", en: "Borrow" },
  debt: { vi: "Nợ", en: "Debt" },
  horizon: { vi: "Kỳ hạn", en: "Horizon" },
  days: { vi: "Ngày", en: "Days" },
  v3: { vi: "CLMM", en: "CLMM" },
  leg: { vi: "Nhánh", en: "Leg" },
  base: { vi: "Cơ sở", en: "Base" },
  quote: { vi: "Định giá", en: "Quote" },
  within: { vi: "Trong", en: "Within" },
  hold: { vi: "Giữ", en: "Hold" },
  portfolio: { vi: "Danh mục", en: "Portfolio" },
  share: { vi: "Tỷ phần", en: "Share" },
  min: { vi: "Tối thiểu", en: "Min" },
  max: { vi: "Tối đa", en: "Max" },
};

export function humanizeFormulaVariableName(
  key: string,
  label: string | undefined,
  locale: "vi" | "en"
): string {
  if (label && label.trim()) {
    return label.trim();
  }
  const rawTokens = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([a-zA-Z])(\d+)/g, "$1 $2")
    .replace(/_/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);

  if (rawTokens.length === 0) return key;

  let unitSuffix = "";
  const bodyTokens: string[] = [];
  rawTokens.forEach((tok, idx) => {
    const low = tok.toLowerCase();
    const isLast = idx === rawTokens.length - 1;
    if (isLast && low === "usd") {
      unitSuffix = " ($)";
      return;
    }
    if (isLast && low === "vnd") {
      unitSuffix = " (VND)";
      return;
    }
    if (isLast && low === "pct") {
      unitSuffix = " (%)";
      return;
    }
    const mapped = FORMULA_TOKEN_LABELS[low];
    if (mapped) {
      bodyTokens.push(locale === "vi" ? mapped.vi : mapped.en);
    } else if (/^\d+$/.test(tok)) {
      bodyTokens.push(tok);
    } else {
      bodyTokens.push(tok.charAt(0).toUpperCase() + tok.slice(1));
    }
  });

  const text = bodyTokens.join(" ").trim();
  return `${text || key}${unitSuffix}`;
}

export function sanitizeInspectPatchSummary(
  summary: string | undefined,
  isVi: boolean
): string {
  const clean = (summary ?? "").trim();
  if (!clean) {
    return isVi ? "Đã cập nhật" : "Updated";
  }
  if (/\b(?:ai\s+)?ast\b/i.test(clean)) {
    const stripped = clean
      .replace(/\s*(?:via|bằng|qua)\s+(?:ai\s+)?ast\b/gi, "")
      .replace(/\b(?:ai\s+)?ast\b/gi, "")
      .trim();
    if (!stripped || /^(?:updated|đã cập nhật)$/i.test(stripped)) {
      return isVi ? "Đã cập nhật" : "Updated";
    }
    return stripped;
  }
  return clean;
}

function localizeGenUiInlineLabel(text: string, locale: "vi" | "en"): string {
  if (locale !== "vi" || !text) return text;
  return text
    .replace(/\(Spot\)/gi, "(Hiện tại)")
    .replace(/\bHealth Factor\s*\(([^)]+)\)/gi, "Hệ số sức khỏe ($1)")
    .replace(/\bHealth Factor\b/gi, "Hệ số sức khỏe (HF)");
}

// Neutral obsidian/graphite terminal palette with crisp semantic hues (zero purple slop)
const COLOR_HEX: Record<GenUiColor, string> = {
  sky: "#38bdf8",
  emerald: "#89c26e",
  rose: "#de6a4f",
  amber: "#f59e0b",
  violet: "#94a3b8",
};

const COLOR_BAR_CLASS: Record<GenUiColor, string> = {
  sky: "bg-sky-400",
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

const EN_MONTH_TO_VI: Readonly<Record<string, string>> = {
  jan: "Th1",
  feb: "Th2",
  mar: "Th3",
  apr: "Th4",
  may: "Th5",
  jun: "Th6",
  jul: "Th7",
  aug: "Th8",
  sep: "Th9",
  oct: "Th10",
  nov: "Th11",
  dec: "Th12",
};

const VI_MONTH_INDEX_TO_EN = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

function localizeBacktestDateLabel(raw: string, locale: "vi" | "en"): string {
  const trimmed = raw.trim();
  if (!trimmed) return raw;
  const enMatch =
    /^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b(.*)$/i.exec(trimmed);
  if (enMatch) {
    if (locale === "vi") {
      const viMon = EN_MONTH_TO_VI[enMatch[1].toLowerCase()];
      if (viMon) {
        const rest = enMatch[2].trim().replace(/^0/, "");
        return rest ? `${rest} ${viMon}` : viMon;
      }
    }
    return trimmed;
  }
  const isoMatch = /^\d{4}-(\d{2})-(\d{2})$/.exec(trimmed);
  if (isoMatch) {
    const mIdx = Number(isoMatch[1]) - 1;
    const day = Number(isoMatch[2]);
    if (mIdx >= 0 && mIdx < 12 && day >= 1 && day <= 31) {
      return locale === "vi"
        ? `${day} Th${mIdx + 1}`
        : `${VI_MONTH_INDEX_TO_EN[mIdx]} ${day}`;
    }
  }
  return trimmed;
}

function resolveSecondaryRefStyle(rawColor?: string): {
  stroke: string;
  barClass: string;
  textClass: string;
} {
  const key = (rawColor ?? "emerald").trim().toLowerCase();
  if (key === "rose" || key === "red") {
    return { stroke: COLOR_HEX.rose, barClass: COLOR_BAR_CLASS.rose, textClass: "text-down" };
  }
  if (key === "amber" || key === "yellow" || key === "orange") {
    return { stroke: COLOR_HEX.amber, barClass: COLOR_BAR_CLASS.amber, textClass: "text-amber-400" };
  }
  if (key === "sky" || key === "blue" || key === "cyan") {
    return { stroke: COLOR_HEX.sky, barClass: COLOR_BAR_CLASS.sky, textClass: "text-accent" };
  }
  if (key.startsWith("#")) {
    return { stroke: rawColor!, barClass: COLOR_BAR_CLASS.emerald, textClass: "text-up" };
  }
  return { stroke: COLOR_HEX.emerald, barClass: COLOR_BAR_CLASS.emerald, textClass: "text-up" };
}

function formatDisplayValue(value: number, format: GenUiValueFormat): string {
  if (format === "price" && Number.isFinite(value) && value > 0 && value < 0.01) {
    return formatTokenPrice(value);
  }
  return formatGenUiValue(value, format);
}

function stripLeadingAlertGlyph(title: string): string {
  const cleaned = title.replace(/^(?:[🟢🟡🔴⚠️⚠]\uFE0F?\s*)+/u, "").trim();
  return cleaned || title;
}

function formatInputReadout(val: number, unit?: string): string {
  const numStr = val.toLocaleString("en-US", {
    minimumFractionDigits: 0,
    maximumFractionDigits: Math.abs(val) < 1 ? 4 : 3,
  });
  if (!unit) return numStr;
  if (unit === "$") return `$${numStr}`;
  if (unit === "%" || unit === "x") return `${numStr}${unit}`;
  return `${numStr} ${unit}`;
}

function formatInspectorNumber(raw: number | undefined): string {
  if (raw === undefined || !Number.isFinite(raw)) return "0";
  const abs = Math.abs(raw);
  if (abs < 1e-12) return "0";
  if (abs < 0.01) {
    if (abs >= 1e-6) {
      const decimals = Math.min(10, Math.max(4, Math.ceil(-Math.log10(abs)) + 3));
      return Number(raw.toPrecision(4)).toFixed(decimals).replace(/\.?0+$/, "");
    }
    return raw.toPrecision(4);
  }
  return raw.toLocaleString("en-US", {
    maximumFractionDigits: 4,
  });
}

function GenUiInputControl({
  input,
  value,
  compact,
  helperText,
  onChange,
}: {
  input: GenUiInputSpec;
  value: number;
  compact: boolean;
  helperText?: string | null;
  onChange: (val: number) => void;
}) {
  const { t } = useLanguage();
  const sliderId = useId();
  const pctPanelId = useId();
  const [customDraft, setCustomDraft] = useState<string | null>(null);
  const [pctInputOpen, setPctInputOpen] = useState(false);
  const pctInputRef = useRef<HTMLInputElement | null>(null);
  const skipNextBlurCommitRef = useRef(false);
  const preEditValueRef = useRef<number>(value);

  useEffect(() => {
    if (!pctInputOpen) return;
    skipNextBlurCommitRef.current = false;
    const el = pctInputRef.current;
    if (!el) return;
    el.focus();
    el.select();
  }, [pctInputOpen]);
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
          {isOn ? t("BẬT", "ON") : t("TẮT", "OFF")}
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
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onChange(clampVal(value - input.step));
            }}
            className="flex h-6 w-6 items-center justify-center rounded-[var(--radius-control)] border border-border bg-surface-2 text-zinc-300 hover:bg-surface-3"
            aria-label={t(`Giảm ${input.label}`, `Decrease ${input.label}`)}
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
            className="h-6 w-20 rounded-[var(--radius-control)] border border-border bg-surface-1 px-2 text-right font-mono text-xs tabular-nums text-zinc-100 focus:border-border-focus"
          />
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onChange(clampVal(value + input.step));
            }}
            className="flex h-6 w-6 items-center justify-center rounded-[var(--radius-control)] border border-border bg-surface-2 text-zinc-300 hover:bg-surface-3"
            aria-label={t(`Tăng ${input.label}`, `Increase ${input.label}`)}
          >
            <Plus className="h-3 w-3" aria-hidden="true" />
          </button>
          {input.unit && (
            <span className="pl-0.5 text-[11px] font-medium whitespace-nowrap text-zinc-400">
              {input.unit}
            </span>
          )}
        </div>
      </div>
    );
  }

  // Default: Ultra-Slim Custom Slider (1% smooth step + expandable decimal box for % sliders; direct inline input for non-% sliders)
  const isPercentSlider = input.unit === "%";
  const effectiveSliderStep =
    isPercentSlider && input.step > 1 ? 1 : input.step;
  const span = Math.max(input.max - input.min, 1e-9);
  const sliderPct = Math.min(100, Math.max(0, ((value - input.min) / span) * 100));
  const allowNegative = input.min < 0;
  const sliderStyle = {
    "--slider-pct": `${sliderPct.toFixed(2)}%`,
  } as CSSProperties;

  const sanitizeDraftInput = (raw: string): string => {
    let cleaned = raw.replace(allowNegative ? /[^0-9.,-]/g : /[^0-9.,]/g, "");
    if (allowNegative) {
      const hasLeadingMinus = cleaned.startsWith("-");
      cleaned = (hasLeadingMinus ? "-" : "") + cleaned.replace(/-/g, "");
    }
    if (isPercentSlider) {
      // Accept both "." and "," as decimal separator, keeping only the first separator
      let seenDecimalSep = false;
      let normalized = "";
      for (const ch of cleaned) {
        if (ch === "." || ch === ",") {
          if (!seenDecimalSep) {
            seenDecimalSep = true;
            normalized += ch;
          }
        } else {
          normalized += ch;
        }
      }
      cleaned = normalized;
    }
    return cleaned;
  };

  const normalizeNumericDraft = (draft: string): string => {
    const trimmed = draft.trim();
    if (isPercentSlider) {
      return trimmed.replace(",", ".");
    }
    return trimmed.replace(/,/g, "");
  };

  const roundClean = (n: number): number => {
    const rounded = Math.round(n * 10_000) / 10_000;
    return Object.is(rounded, -0) ? 0 : rounded;
  };

  const commitCustomDraft = () => {
    if (customDraft === null) return;
    const cleaned = normalizeNumericDraft(customDraft);
    const parsed = Number(cleaned);
    if (
      cleaned !== "" &&
      cleaned !== "-" &&
      cleaned !== "." &&
      cleaned !== "-." &&
      Number.isFinite(parsed)
    ) {
      const clamped = Math.min(input.max, Math.max(input.min, parsed));
      onChange(roundClean(clamped));
    }
    setCustomDraft(null);
  };

  const formattedNumberOnly = value.toLocaleString("en-US", {
    minimumFractionDigits: 0,
    maximumFractionDigits: Math.abs(value) < 1 ? 4 : 3,
  });
  const displayDraftOrValue = customDraft ?? formattedNumberOnly;
  const inputChWidth = Math.min(
    11,
    Math.max(
      input.unit === "$" || input.max >= 1_000 ? 6 : 4,
      displayDraftOrValue.length + 1
    )
  );
  const hasSuffixUnit = Boolean(input.unit && input.unit !== "$");

  return (
    <div
      onClick={(e) => e.stopPropagation()}
      className={`nodrag nopan flex flex-col gap-1.5 ${
        compact ? "" : "border-b border-border px-3 py-2.5 last:border-b-0"
      }`}
    >
      <div className="flex flex-col gap-1.5">
        <div className="flex items-start justify-between gap-2 text-[11.5px]">
          <label
            htmlFor={sliderId}
            className="min-w-0 flex-1 leading-snug text-zinc-300"
          >
            {input.label}
          </label>
          {compact ? (
            <span className="shrink-0 whitespace-nowrap rounded-[3px] border border-border bg-surface-2 px-1.5 py-0.5 font-mono text-[11px] font-semibold tabular-nums text-zinc-50">
              {formatInputReadout(value, input.unit)}
            </span>
          ) : isPercentSlider ? (
            <button
              type="button"
              data-testid={`genui-pct-toggle-${input.key}`}
              aria-expanded={pctInputOpen}
              aria-controls={pctPanelId}
              aria-label={t(
                `${input.label}: ${formatInputReadout(value, input.unit)} — bấm để nhập % cụ thể`,
                `${input.label}: ${formatInputReadout(value, input.unit)} — toggle exact % input`
              )}
              title={t(
                `Bấm để nhập % cụ thể (${formatInputReadout(input.min, input.unit)} – ${formatInputReadout(input.max, input.unit)})`,
                `Click to enter exact % (${formatInputReadout(input.min, input.unit)} – ${formatInputReadout(input.max, input.unit)})`
              )}
              onClick={(e) => {
                e.stopPropagation();
                if (pctInputOpen) {
                  setPctInputOpen(false);
                } else {
                  preEditValueRef.current = value;
                  setCustomDraft(String(value));
                  setPctInputOpen(true);
                }
              }}
              className={`inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-[3px] border px-1.5 font-mono text-[11px] font-semibold tabular-nums transition-colors ${
                pctInputOpen
                  ? "border-zinc-500 bg-surface-3 text-zinc-50"
                  : "border-border bg-surface-2 text-zinc-50 hover:border-zinc-600"
              }`}
            >
              <span>{formatInputReadout(value, input.unit)}</span>
              <ChevronDown
                className={`h-3 w-3 shrink-0 transition-transform duration-150 ${
                  pctInputOpen ? "rotate-180 text-zinc-200" : "text-zinc-400"
                }`}
                aria-hidden="true"
              />
            </button>
          ) : (
            <div
              title={`${formatInputReadout(input.min, input.unit)} – ${formatInputReadout(input.max, input.unit)}`}
              className={`inline-flex h-6 shrink-0 items-center rounded-[3px] border border-border bg-surface-0 px-2 transition-colors hover:border-zinc-600 focus-within:border-zinc-400 ${
                hasSuffixUnit ? "gap-1.5" : "gap-0.5"
              }`}
            >
              {input.unit === "$" && (
                <span
                  aria-hidden="true"
                  className="shrink-0 font-mono text-[10.5px] leading-none font-medium text-zinc-500"
                >
                  $
                </span>
              )}
              <input
                type="text"
                inputMode="decimal"
                data-testid={`genui-custom-amount-${input.key}`}
                value={displayDraftOrValue}
                style={{ width: `${inputChWidth}ch` }}
                onClick={(e) => e.stopPropagation()}
                onFocus={(e) => {
                  e.stopPropagation();
                  skipNextBlurCommitRef.current = false;
                  preEditValueRef.current = value;
                  setCustomDraft(String(value));
                  e.currentTarget.select();
                }}
                onChange={(e) => {
                  e.stopPropagation();
                  const cleaned = sanitizeDraftInput(e.target.value);
                  setCustomDraft(cleaned);
                  const numericStr = normalizeNumericDraft(cleaned);
                  const parsed = Number(numericStr);
                  if (
                    numericStr !== "" &&
                    numericStr !== "-" &&
                    !numericStr.endsWith(".") &&
                    Number.isFinite(parsed) &&
                    parsed >= input.min &&
                    parsed <= input.max
                  ) {
                    onChange(roundClean(parsed));
                  }
                }}
                onBlur={() => {
                  if (skipNextBlurCommitRef.current) {
                    skipNextBlurCommitRef.current = false;
                    return;
                  }
                  commitCustomDraft();
                }}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                    commitCustomDraft();
                    skipNextBlurCommitRef.current = true;
                    e.currentTarget.blur();
                  } else if (e.key === "Escape") {
                    if (preEditValueRef.current !== value) {
                      onChange(preEditValueRef.current);
                    }
                    skipNextBlurCommitRef.current = true;
                    setCustomDraft(null);
                    e.currentTarget.blur();
                  } else if (e.key === "ArrowUp") {
                    e.preventDefault();
                    const next = Math.min(input.max, value + effectiveSliderStep);
                    setCustomDraft(null);
                    onChange(roundClean(next));
                  } else if (e.key === "ArrowDown") {
                    e.preventDefault();
                    const next = Math.max(input.min, value - effectiveSliderStep);
                    setCustomDraft(null);
                    onChange(roundClean(next));
                  }
                }}
                aria-label={t(
                  `Nhập giá trị tùy chỉnh cho ${input.label}`,
                  `Enter custom value for ${input.label}`
                )}
                className={`h-full bg-transparent text-right font-mono text-[11px] leading-none font-semibold tabular-nums text-zinc-50 focus:outline-none focus-visible:outline-none ${
                  hasSuffixUnit ? "pr-0.5" : ""
                }`}
              />
              {hasSuffixUnit && (
                <span
                  aria-hidden="true"
                  className="shrink-0 whitespace-nowrap font-mono text-[10.5px] leading-none font-medium text-zinc-400"
                >
                  {input.unit}
                </span>
              )}
            </div>
          )}
        </div>
        <input
          id={sliderId}
          type="range"
          min={input.min}
          max={input.max}
          step={effectiveSliderStep}
          value={value}
          aria-valuetext={formatInputReadout(value, input.unit)}
          style={sliderStyle}
          onClick={(e) => e.stopPropagation()}
          onChange={(e) => {
            e.stopPropagation();
            setCustomDraft(null);
            onChange(Number(e.target.value));
          }}
          className="daneon-slider w-full"
        />
        {isPercentSlider && !compact && pctInputOpen && (
          <div
            id={pctPanelId}
            onClick={(e) => e.stopPropagation()}
            className="mt-0.5 flex h-7 items-center gap-1.5 rounded-[var(--radius-control)] border border-zinc-600 bg-surface-0 px-2 transition-colors focus-within:border-zinc-400"
          >
            <input
              ref={pctInputRef}
              type="text"
              inputMode="decimal"
              data-testid={`genui-custom-amount-${input.key}`}
              value={displayDraftOrValue}
              placeholder={String(input.defaultValue)}
              title={`${formatInputReadout(input.min, input.unit)} – ${formatInputReadout(input.max, input.unit)}`}
              onClick={(e) => e.stopPropagation()}
              onFocus={(e) => {
                e.stopPropagation();
                skipNextBlurCommitRef.current = false;
                preEditValueRef.current = value;
                setCustomDraft((prev) => prev ?? String(value));
                e.currentTarget.select();
              }}
              onChange={(e) => {
                e.stopPropagation();
                const cleaned = sanitizeDraftInput(e.target.value);
                setCustomDraft(cleaned);
                const numericStr = normalizeNumericDraft(cleaned);
                const parsed = Number(numericStr);
                if (
                  numericStr !== "" &&
                  numericStr !== "-" &&
                  !numericStr.endsWith(".") &&
                  Number.isFinite(parsed) &&
                  parsed >= input.min &&
                  parsed <= input.max
                ) {
                  onChange(roundClean(parsed));
                }
              }}
              onBlur={() => {
                if (skipNextBlurCommitRef.current) {
                  skipNextBlurCommitRef.current = false;
                  return;
                }
                commitCustomDraft();
              }}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  commitCustomDraft();
                  skipNextBlurCommitRef.current = true;
                  setPctInputOpen(false);
                  e.currentTarget.blur();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  if (preEditValueRef.current !== value) {
                    onChange(preEditValueRef.current);
                  }
                  skipNextBlurCommitRef.current = true;
                  setCustomDraft(null);
                  setPctInputOpen(false);
                  e.currentTarget.blur();
                } else if (e.key === "ArrowUp") {
                  e.preventDefault();
                  const next = Math.min(input.max, value + effectiveSliderStep);
                  setCustomDraft(null);
                  onChange(roundClean(next));
                } else if (e.key === "ArrowDown") {
                  e.preventDefault();
                  const next = Math.max(input.min, value - effectiveSliderStep);
                  setCustomDraft(null);
                  onChange(roundClean(next));
                }
              }}
              aria-label={t(
                `Nhập phần trăm cụ thể cho ${input.label}`,
                `Enter exact percentage for ${input.label}`
              )}
              className="h-full min-w-0 flex-1 bg-transparent font-mono text-[11.5px] font-semibold tabular-nums text-zinc-50 placeholder:text-zinc-500 focus:outline-none focus-visible:outline-none"
            />
            <span
              aria-hidden="true"
              className="shrink-0 font-mono text-[11px] font-semibold text-zinc-400"
            >
              %
            </span>
          </div>
        )}
      </div>
      {helperText && (
        <div className="font-mono text-[10.5px] tabular-nums text-[var(--ink-muted)]">
          {helperText}
        </div>
      )}
    </div>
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
      ? "border-l-2 border-l-down bg-surface-2/80 text-zinc-200"
      : alert.severity === "warning"
        ? "border-l-2 border-l-amber-400/70 bg-surface-2/80 text-zinc-200"
        : alert.severity === "ok"
          ? "border-l-2 border-l-up/70 bg-surface-2/80 text-zinc-200"
          : "border-l-2 border-l-zinc-500 bg-surface-2/80 text-zinc-200";

  const iconTone =
    alert.severity === "danger"
      ? "text-down"
      : alert.severity === "warning"
        ? "text-amber-400"
        : alert.severity === "ok"
          ? "text-up"
          : "text-zinc-400";

  const Icon =
    alert.severity === "danger"
      ? ShieldAlert
      : alert.severity === "warning"
        ? AlertTriangle
        : alert.severity === "ok"
          ? CheckCircle2
          : Info;

  const cleanTitle = stripLeadingAlertGlyph(alert.title);

  return (
    <div
      className={`flex items-start gap-2 border-b border-border px-3.5 py-1.5 ${styles}`}
    >
      <Icon className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${iconTone}`} aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span
            className={`text-xs font-medium text-zinc-100 ${
              compact ? "truncate" : "leading-snug"
            }`}
          >
            {cleanTitle}
          </span>
          {alert.metricFormatted &&
            (alert.metricValue === undefined ||
              Math.abs(alert.metricValue) >= 0.005) && (
              <span className="shrink-0 font-mono text-[11px] font-semibold tabular-nums text-zinc-300">
                {alert.metricFormatted}
              </span>
            )}
        </div>
        <p
          className={`mt-0.5 text-[11px] leading-snug text-zinc-400 ${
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
  const { locale } = useLanguage();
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
          {localizeGenUiInlineLabel(gauge.label, locale)}
        </span>
        <span
          className={`font-mono text-xs font-semibold tabular-nums ${toneTextClass(gauge.tone)}`}
        >
          {gauge.format === "price"
            ? formatDisplayValue(gauge.value, "price")
            : gauge.formatted}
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
            {formatDisplayValue(gauge.min, gauge.format)}
          </span>
          {gauge.caption && (
            <span className="truncate text-center text-zinc-400">
              {gauge.caption}
            </span>
          )}
          <span className="font-mono tabular-nums">
            {formatDisplayValue(gauge.max, gauge.format)}
          </span>
        </div>
      )}
    </div>
  );
}

function ExpandedChartWidgetView({
  chart,
  rangeBounds,
  rangePctBounds,
}: {
  chart: EvaluatedChartWidget;
  rangeBounds?: { pa: number; pb: number } | null;
  rangePctBounds?: { lowPct: number; highPct: number } | null;
}) {
  const { locale, t } = useLanguage();
  const [hoveredX, setHoveredX] = useState<number | null>(null);
  const safeId = chart.title.replace(/[^a-zA-Z0-9]/g, "_").slice(0, 24) || "g";
  const hasRef =
    chart.referenceX !== undefined &&
    Number.isFinite(chart.referenceX) &&
    chart.referenceX >= chart.xMin &&
    chart.referenceX <= chart.xMax;
  const hasSecondaryRef =
    chart.secondaryReferenceX !== undefined &&
    Number.isFinite(chart.secondaryReferenceX) &&
    chart.secondaryReferenceX >= chart.xMin &&
    chart.secondaryReferenceX <= chart.xMax;
  const primaryRefLabel =
    chart.referenceXLabel === "Mức sốc"
      ? "Kịch bản"
      : chart.referenceXLabel
        ? localizeGenUiInlineLabel(chart.referenceXLabel, locale)
        : undefined;
  const secondaryRefLabel = chart.secondaryReferenceXLabel
    ? localizeGenUiInlineLabel(chart.secondaryReferenceXLabel, locale)
    : undefined;
  const isStopLossRef = Boolean(
    hasRef &&
      /cắt\s*lỗ|\bstop\b/i.test(primaryRefLabel ?? "")
  );
  const primaryRefStroke = isStopLossRef ? COLOR_HEX.rose : "#71717a";
  const primaryRefLabelFill = isStopLossRef ? COLOR_HEX.rose : "#c9c4cc";
  const secondaryRefStyle = resolveSecondaryRefStyle(chart.secondaryReferenceColor);
  const refsAreClose = Boolean(
    hasRef &&
      hasSecondaryRef &&
      Math.abs(chart.secondaryReferenceX! - chart.referenceX!) <
        Math.max(1e-6, (chart.xMax - chart.xMin) * 0.22)
  );

  const handleChartMouseMove = (state: {
    isTooltipActive?: boolean;
    activeLabel?: string | number;
    activeTooltipIndex?: number | string | null;
  }) => {
    if (!state?.isTooltipActive) {
      setHoveredX(null);
      return;
    }
    const idx =
      typeof state.activeTooltipIndex === "number"
        ? state.activeTooltipIndex
        : typeof state.activeTooltipIndex === "string"
          ? Number(state.activeTooltipIndex)
          : -1;
    if (
      Number.isInteger(idx) &&
      idx >= 0 &&
      idx < chart.points.length &&
      Number.isFinite(chart.points[idx]?.x)
    ) {
      setHoveredX(chart.points[idx].x);
      return;
    }
    const numLabel =
      typeof state.activeLabel === "number"
        ? state.activeLabel
        : typeof state.activeLabel === "string"
          ? Number(state.activeLabel)
          : NaN;
    setHoveredX(Number.isFinite(numLabel) ? numLabel : null);
  };

  const handleChartMouseLeave = () => {
    setHoveredX(null);
  };
  const activeBand =
    chart.xFormat === "price" &&
    rangeBounds &&
    Number.isFinite(rangeBounds.pa) &&
    Number.isFinite(rangeBounds.pb) &&
    rangeBounds.pb > rangeBounds.pa &&
    rangeBounds.pb >= chart.xMin &&
    rangeBounds.pa <= chart.xMax
      ? {
          x1: Math.max(chart.xMin, rangeBounds.pa),
          x2: Math.min(chart.xMax, rangeBounds.pb),
        }
      : chart.xFormat === "pct_signed" &&
          rangePctBounds &&
          Number.isFinite(rangePctBounds.lowPct) &&
          Number.isFinite(rangePctBounds.highPct) &&
          rangePctBounds.highPct > rangePctBounds.lowPct &&
          rangePctBounds.highPct >= chart.xMin &&
          rangePctBounds.lowPct <= chart.xMax
        ? {
            x1: Math.max(chart.xMin, rangePctBounds.lowPct),
            x2: Math.min(chart.xMax, rangePctBounds.highPct),
          }
        : null;
  const hasRangeBand = Boolean(activeBand);
  const clampedPa = activeBand?.x1 ?? 0;
  const clampedPb = activeBand?.x2 ?? 0;

  const barPoints = useMemo(() => {
    if (chart.chartType !== "bar" || chart.xFormat !== "price") {
      return chart.points;
    }
    return chart.points.map((pt) => ({
      ...pt,
      xFormatted: formatDisplayValue(pt.x, "price"),
    }));
  }, [chart.chartType, chart.points, chart.xFormat]);

  const tooltipFormatter = (
    value: unknown,
    name: unknown
  ): [string, string] => {
    const numVal = typeof value === "number" ? value : Number(value ?? 0);
    const rawLabelStr =
      chart.series.find((s) => s.key === String(name))?.label ?? String(name);
    return [
      formatDisplayValue(numVal, chart.yFormat),
      localizeGenUiInlineLabel(rawLabelStr, locale),
    ];
  };

  const tooltipLabelFormatter = (label: unknown): string => {
    const numVal = typeof label === "number" ? label : Number(label ?? 0);
    const formatted = Number.isFinite(numVal)
      ? formatDisplayValue(numVal, chart.xFormat)
      : String(label ?? "");
    return chart.xLabel ? `${chart.xLabel}: ${formatted}` : formatted;
  };

  const commonAxisProps = {
    tick: { fill: "#71717a", fontSize: 11 },
    axisLine: { stroke: "#23232a" },
    tickLine: false,
  };

  interface XAxisTickRenderProps {
    x?: number | string;
    y?: number | string;
    payload?: { value?: number | string };
    index?: number;
    visibleTicksCount?: number;
  }

  const renderNumericXAxisTick = (props: XAxisTickRenderProps) => {
    const xNum = typeof props.x === "number" ? props.x : Number(props.x ?? 0);
    const yNum = typeof props.y === "number" ? props.y : Number(props.y ?? 0);
    const rawVal =
      typeof props.payload?.value === "number"
        ? props.payload.value
        : Number(props.payload?.value ?? 0);
    const formatted = Number.isFinite(rawVal)
      ? formatDisplayValue(rawVal, chart.xFormat)
      : String(props.payload?.value ?? "");
    const isFirst =
      typeof props.index === "number" &&
      typeof props.visibleTicksCount === "number" &&
      props.visibleTicksCount > 1 &&
      props.index === 0;
    const isLast =
      typeof props.index === "number" &&
      typeof props.visibleTicksCount === "number" &&
      props.visibleTicksCount > 1 &&
      props.index === props.visibleTicksCount - 1;
    return (
      <text
        x={xNum}
        y={yNum + 11}
        fill="#71717a"
        fontSize={11}
        textAnchor={isFirst ? "start" : isLast ? "end" : "middle"}
      >
        {formatted}
      </text>
    );
  };

  const tooltipContentStyle = {
    backgroundColor: "#18181c",
    border: "1px solid #23232a",
    borderRadius: 4,
    fontSize: 11,
  };

  const tooltipWrapperStyle = {
    zIndex: 20,
    pointerEvents: "none" as const,
  };

  const activeScenarioX =
    !isStopLossRef && hoveredX !== null ? hoveredX : chart.referenceX;
  const showSeparateHoverReadout =
    hoveredX !== null && (!hasRef || !primaryRefLabel || isStopLossRef);

  return (
    <div className="flex h-full flex-col bg-surface-1">
      <div className="flex min-h-[30px] flex-wrap items-center justify-between gap-2 border-b border-border/70 px-3.5 py-1">
        <div className="text-xs font-semibold text-zinc-100">
          {localizeGenUiInlineLabel(chart.title, locale)}
        </div>
        <div className="flex flex-wrap items-center gap-2.5 text-[11px]">
          {chart.series.map((s) => (
            <span
              key={s.key}
              className="inline-flex items-center gap-1.5 text-zinc-300"
            >
              <span
                className={`h-[2px] w-2.5 rounded-full ${COLOR_BAR_CLASS[s.color]}`}
              />
              {localizeGenUiInlineLabel(s.label, locale)}
            </span>
          ))}
          {hasRef && primaryRefLabel && activeScenarioX !== undefined && (
            <span
              data-testid="chart-primary-ref-pill"
              className={`inline-flex items-center gap-1 font-mono text-[11px] tabular-nums transition-colors ${
                isStopLossRef
                  ? "text-down"
                  : hoveredX !== null
                    ? "text-zinc-100"
                    : "text-zinc-400"
              }`}
            >
              {isStopLossRef && (
                <span className="h-[2px] w-2 rounded-full bg-down" aria-hidden="true" />
              )}
              {primaryRefLabel}{" "}
              {formatDisplayValue(activeScenarioX, chart.xFormat)}
            </span>
          )}
          {showSeparateHoverReadout && (
            <span
              data-testid="chart-hover-readout-pill"
              className="inline-flex items-center gap-1 font-mono text-[11px] tabular-nums text-zinc-100"
            >
              {chart.xLabel
                ? localizeGenUiInlineLabel(chart.xLabel, locale)
                : t("Kịch bản", "Scenario")}{" "}
              {formatDisplayValue(hoveredX, chart.xFormat)}
            </span>
          )}
          {hasSecondaryRef && secondaryRefLabel && (
            <span
              data-testid="chart-secondary-ref-pill"
              className={`inline-flex items-center gap-1 font-mono text-[11px] tabular-nums ${secondaryRefStyle.textClass}`}
            >
              <span
                className={`h-[2px] w-2 rounded-full ${secondaryRefStyle.barClass}`}
                aria-hidden="true"
              />
              {secondaryRefLabel}{" "}
              {formatDisplayValue(chart.secondaryReferenceX!, chart.xFormat)}
            </span>
          )}
        </div>
      </div>

      <div className="min-h-[168px] flex-1 px-2.5 pt-1.5 pb-1">
        <ResponsiveContainer width="100%" height={168} minWidth={1}>
          {chart.chartType === "bar" ? (
            <BarChart
              data={barPoints}
              margin={{ top: 18, right: 18, left: 4, bottom: 4 }}
              onMouseMove={handleChartMouseMove}
              onMouseLeave={handleChartMouseLeave}
            >
              <CartesianGrid
                stroke="rgba(255,255,255,0.06)"
                strokeDasharray="3 3"
              />
              <XAxis
                dataKey="xFormatted"
                {...commonAxisProps}
                minTickGap={36}
              />
              <YAxis
                {...commonAxisProps}
                width={64}
                tickFormatter={(v: number) =>
                  formatDisplayValue(v, chart.yFormat)
                }
              />
              <Tooltip
                contentStyle={tooltipContentStyle}
                wrapperStyle={tooltipWrapperStyle}
                offset={14}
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
              margin={{ top: 22, right: 20, left: 4, bottom: 4 }}
              onMouseMove={handleChartMouseMove}
              onMouseLeave={handleChartMouseLeave}
            >
              <CartesianGrid
                stroke="rgba(255,255,255,0.06)"
                strokeDasharray="3 3"
              />
              <XAxis
                dataKey="x"
                type="number"
                domain={[chart.xMin, chart.xMax]}
                axisLine={{ stroke: "#23232a" }}
                tickLine={false}
                minTickGap={36}
                tickFormatter={(v: number) =>
                  formatDisplayValue(v, chart.xFormat)
                }
                tick={renderNumericXAxisTick}
              />
              <YAxis
                {...commonAxisProps}
                width={64}
                tickFormatter={(v: number) =>
                  formatDisplayValue(v, chart.yFormat)
                }
              />
              <Tooltip
                contentStyle={tooltipContentStyle}
                wrapperStyle={tooltipWrapperStyle}
                offset={14}
                formatter={tooltipFormatter}
                labelFormatter={tooltipLabelFormatter}
              />
              {hasRangeBand && (
                <ReferenceArea
                  x1={clampedPa}
                  x2={clampedPb}
                  fill="rgba(52, 211, 153, 0.08)"
                  strokeOpacity={0}
                />
              )}
              {chart.zeroLine && (
                <ReferenceLine y={0} stroke="#4a414e" strokeDasharray="3 3" />
              )}
              {hasRef && (
                <ReferenceLine
                  x={chart.referenceX}
                  stroke={primaryRefStroke}
                  strokeDasharray="4 3"
                  label={
                    primaryRefLabel
                      ? {
                          value: primaryRefLabel,
                          fill: primaryRefLabelFill,
                          fontSize: 10,
                          position: "top",
                          offset: 5,
                        }
                      : undefined
                  }
                />
              )}
              {hasSecondaryRef && (
                <ReferenceLine
                  x={chart.secondaryReferenceX}
                  stroke={secondaryRefStyle.stroke}
                  strokeDasharray="4 3"
                  label={
                    secondaryRefLabel
                      ? {
                          value: secondaryRefLabel,
                          fill: secondaryRefStyle.stroke,
                          fontSize: 10,
                          position: refsAreClose ? "insideBottomLeft" : "top",
                          offset: 5,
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
              margin={{ top: 22, right: 20, left: 4, bottom: 4 }}
              onMouseMove={handleChartMouseMove}
              onMouseLeave={handleChartMouseLeave}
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
                axisLine={{ stroke: "#23232a" }}
                tickLine={false}
                minTickGap={36}
                tickFormatter={(v: number) =>
                  formatDisplayValue(v, chart.xFormat)
                }
                tick={renderNumericXAxisTick}
              />
              <YAxis
                {...commonAxisProps}
                width={64}
                tickFormatter={(v: number) =>
                  formatDisplayValue(v, chart.yFormat)
                }
              />
              <Tooltip
                contentStyle={tooltipContentStyle}
                wrapperStyle={tooltipWrapperStyle}
                offset={14}
                formatter={tooltipFormatter}
                labelFormatter={tooltipLabelFormatter}
              />
              {hasRangeBand && (
                <ReferenceArea
                  x1={clampedPa}
                  x2={clampedPb}
                  fill="rgba(52, 211, 153, 0.08)"
                  strokeOpacity={0}
                />
              )}
              {chart.zeroLine && (
                <ReferenceLine y={0} stroke="#4a414e" strokeDasharray="3 3" />
              )}
              {hasRef && (
                <ReferenceLine
                  x={chart.referenceX}
                  stroke={primaryRefStroke}
                  strokeDasharray="4 3"
                  label={
                    primaryRefLabel
                      ? {
                          value: primaryRefLabel,
                          fill: primaryRefLabelFill,
                          fontSize: 10,
                          position: "top",
                          offset: 5,
                        }
                      : undefined
                  }
                />
              )}
              {hasSecondaryRef && (
                <ReferenceLine
                  x={chart.secondaryReferenceX}
                  stroke={secondaryRefStyle.stroke}
                  strokeDasharray="4 3"
                  label={
                    secondaryRefLabel
                      ? {
                          value: secondaryRefLabel,
                          fill: secondaryRefStyle.stroke,
                          fontSize: 10,
                          position: refsAreClose ? "insideBottomLeft" : "top",
                          offset: 5,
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
  const { locale, t } = useLanguage();
  const displayRows = compact ? table.rows.slice(0, 3) : table.rows.slice(0, 16);
  const cellPad = table.columns.length >= 4 ? "px-3 py-1" : "px-3.5 py-1";

  // Precompute max absolute magnitude for signed PnL columns to render inline strength bars (Hearted Design #2)
  const signedColIndices = table.columns
    .map((c, idx) => ({
      idx,
      isSigned: c.format === "usd_signed" || c.format === "pct_signed",
    }))
    .filter((c) => c.isSigned)
    .map((c) => c.idx);
  const strengthBarColSet = new Set<number>(
    signedColIndices.length <= 3 ? signedColIndices : signedColIndices.slice(-3)
  );
  // Share maxAbs across all bar columns of the same format (e.g. usd_signed)
  // so inline bar lengths stay faithfully proportional across strategies.
  const formatSharedMaxAbs = new Map<GenUiValueFormat, number>();
  table.columns.forEach((col, cIdx) => {
    if (!strengthBarColSet.has(cIdx)) return;
    let maxAbs = formatSharedMaxAbs.get(col.format) ?? 0;
    for (const row of displayRows) {
      const v = Math.abs(row.cells[cIdx]?.value ?? 0);
      if (Number.isFinite(v) && v > maxAbs) maxAbs = v;
    }
    formatSharedMaxAbs.set(col.format, maxAbs);
  });
  const colMaxAbs = table.columns.map((col, cIdx) => {
    if (strengthBarColSet.has(cIdx)) {
      return formatSharedMaxAbs.get(col.format) ?? 0;
    }
    let maxAbs = 0;
    for (const row of displayRows) {
      const v = Math.abs(row.cells[cIdx]?.value ?? 0);
      if (Number.isFinite(v) && v > maxAbs) maxAbs = v;
    }
    return maxAbs;
  });

  return (
    <div
      data-testid="genui-scenario-table"
      className={`w-full min-w-0 shrink-0 bg-surface-1 text-[11.5px] ${
        compact
          ? "overflow-hidden rounded-[var(--radius-panel)] border border-border"
          : "border-b border-border"
      }`}
    >
      <div className="flex h-7 items-center justify-between border-b border-border/80 bg-surface-0/70 px-3.5 text-xs font-semibold text-zinc-100">
        <span className="truncate">{localizeGenUiInlineLabel(table.title, locale)}</span>
      </div>
      <div
        role="region"
        tabIndex={0}
        aria-label={table.title}
        className="w-full overflow-x-auto daneon-scroll focus-visible:outline-2 focus-visible:outline-accent"
      >
        <table className="w-full min-w-max border-separate border-spacing-0 text-left font-mono tabular-nums">
          <thead className="bg-surface-1 font-sans text-[10.5px] uppercase tracking-wider text-[var(--ink-muted)]">
            <tr>
              <th
                scope="col"
                className={`sticky left-0 z-10 whitespace-nowrap border-b border-r border-border/60 bg-surface-1 ${cellPad} font-medium leading-tight`}
              >
                {table.rowLabel}
              </th>
              {table.columns.map((c) => (
                <th
                  key={c.label}
                  scope="col"
                  className={`whitespace-nowrap border-b border-border ${cellPad} text-right font-medium leading-tight`}
                >
                  {localizeGenUiInlineLabel(c.label, locale)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {displayRows.map((row, idx) => {
              const isSpotBaseline =
                Math.abs(row.rowValue) < 1e-6 ||
                /\b0%\b|spot/i.test(row.rowLabelFormatted);
              return (
                <tr
                  key={`${row.rowValue}_${idx}`}
                  className={`group transition-colors ${
                    isSpotBaseline
                      ? "bg-surface-2/80 hover:bg-surface-2"
                      : "hover:bg-surface-2/50"
                  }`}
                >
                  <th
                    scope="row"
                    className={`sticky left-0 z-10 whitespace-nowrap border-b border-r border-border/60 ${cellPad} font-medium transition-colors ${
                      isSpotBaseline
                        ? "bg-surface-2 font-semibold text-zinc-50"
                        : "bg-surface-1 text-zinc-300 group-hover:bg-surface-2"
                    }`}
                  >
                    {row.rowValue > 0 &&
                    row.rowValue < 0.01 &&
                    /^\$[\d.]+e-\d+$/i.test(row.rowLabelFormatted)
                      ? formatTokenPrice(row.rowValue)
                      : localizeGenUiInlineLabel(row.rowLabelFormatted, locale)}
                    {isSpotBaseline &&
                      !/spot|hiện tại/i.test(row.rowLabelFormatted) && (
                        <span className="ml-1.5 font-sans text-[10px] font-medium text-zinc-400">
                          ({t("Hiện tại", "Spot")})
                        </span>
                      )}
                  </th>
                  {row.cells.map((cell, cIdx) => {
                    const isSigned =
                      cell.format === "usd_signed" ||
                      cell.format === "pct_signed";
                    const formattedCell =
                      cell.format === "price"
                        ? formatDisplayValue(cell.value, "price")
                        : cell.formatted;
                    const cellTone = cell.isNegativeHighlight
                      ? "font-semibold text-down"
                      : isSigned && cell.value > 0
                        ? "text-up"
                        : isSigned && cell.value < 0
                          ? "text-down"
                          : "text-zinc-200";
                    const showBar =
                      !compact &&
                      strengthBarColSet.has(cIdx) &&
                      colMaxAbs[cIdx] > 0;
                    const barWidthPx = showBar
                      ? Math.max(
                          Math.abs(cell.value) > 0.005 ? 3 : 0,
                          Math.round((Math.abs(cell.value) / colMaxAbs[cIdx]) * 36)
                        )
                      : 0;
                    return (
                      <td
                        key={cIdx}
                        className={`whitespace-nowrap border-b border-border/60 ${cellPad} text-right ${cellTone}`}
                      >
                        {showBar ? (
                          <span className="inline-flex items-center justify-end gap-2">
                            <span
                              aria-hidden="true"
                              className={`inline-block h-[3px] rounded-full ${
                                cell.value >= 0 ? "bg-up/85" : "bg-down/85"
                              }`}
                              style={{ width: `${barWidthPx}px` }}
                            />
                            <span>{formattedCell}</span>
                          </span>
                        ) : (
                          formattedCell
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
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
  // Prevent LLM-generated net-summary rows (e.g. "LP ròng" = "Phí LP") from distorting 100% stacked bars
  const looksLikeNetSummary = (label: string) =>
    /\b(ròng|net\b|tổng\s*cộng|total\s*net)\b/i.test(label);
  const componentItems = breakdown.items.filter(
    (item) =>
      breakdown.items.length <= 2 ||
      !looksLikeNetSummary(item.label) ||
      breakdown.items.every((i) => looksLikeNetSummary(i.label))
  );
  const summaryRows = breakdown.items.filter((i) => !componentItems.includes(i));

  // Ensure primary breakdown slice #1 (e.g. Spot SOL) always uses crisp sky-blue instead of dull grey
  const resolvedSliceColors: GenUiColor[] = componentItems.map((item) => item.color);
  if (resolvedSliceColors[0] === "violet") {
    const otherSkyIdx = resolvedSliceColors.indexOf("sky", 1);
    resolvedSliceColors[0] = "sky";
    if (otherSkyIdx !== -1) {
      const fallbackColor = (["emerald", "amber", "rose", "violet"] as const).find(
        (c) => !resolvedSliceColors.includes(c)
      );
      resolvedSliceColors[otherSkyIdx] = fallbackColor ?? "violet";
    }
  }

  const positiveItems = componentItems
    .map((item, idx) => ({ item, color: resolvedSliceColors[idx] }))
    .filter((entry) => entry.item.value > 0);
  const positiveSum = positiveItems.reduce((acc, entry) => acc + entry.item.value, 0);

  return (
    <div
      className={`flex h-full flex-col bg-surface-1 ${
        compact ? "rounded-[var(--radius-panel)] border border-border p-2.5" : ""
      }`}
    >
      <div
        className={`flex min-h-[30px] items-center justify-between text-xs font-semibold text-zinc-100 ${
          compact ? "mb-2" : "border-b border-border/70 px-3.5 py-1"
        }`}
      >
        <span className="truncate">{breakdown.title}</span>
      </div>

      <div className={compact ? "" : "flex flex-1 flex-col justify-between px-3.5 py-2.5"}>
        <div>
          <div className="flex h-2 w-full overflow-hidden rounded-[2px] bg-surface-3">
            {positiveItems.map(({ item, color }, idx) => {
              const barPct = positiveSum > 0 ? (item.value / positiveSum) * 100 : 0;
              return (
                <div
                  key={`${item.label}_${idx}`}
                  title={`${item.label}: ${item.formatted} (${barPct.toFixed(1)}%)`}
                  className={`h-full ${COLOR_BAR_CLASS[color]}`}
                  style={{ width: `${Math.max(barPct, 0)}%` }}
                />
              );
            })}
          </div>

          <div className="mt-2.5 divide-y divide-border/60">
            {componentItems.map((item, idx) => {
              const isDeduction = item.value < 0;
              const sliceColor = resolvedSliceColors[idx];
              const displayPct =
                !isDeduction && positiveSum > 0
                  ? `${((item.value / positiveSum) * 100).toFixed(1)}%`
                  : "—";
              return (
                <div
                  key={`${item.label}_${idx}`}
                  className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-1.5 text-[11.5px] first:pt-0 last:pb-0"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      className={`h-2 w-2 shrink-0 rounded-[2px] ${
                        isDeduction ? "bg-down" : COLOR_BAR_CLASS[sliceColor]
                      }`}
                    />
                    <span className="min-w-0 leading-snug text-zinc-300">
                      {item.label}
                    </span>
                  </div>
                  <div className="ml-auto flex shrink-0 items-baseline gap-2 font-mono tabular-nums">
                    <span
                      className={
                        isDeduction
                          ? "font-medium text-down"
                          : "font-medium text-zinc-100"
                      }
                    >
                      {item.formatted}
                    </span>
                    <span className="w-10 text-right text-[10.5px] text-[var(--ink-muted)]">
                      {displayPct}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {summaryRows.length > 0 && (
          <div className="mt-3 border-t border-border pt-2.5">
            {summaryRows.map((item, idx) => (
              <div
                key={`sum_${item.label}_${idx}`}
                className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-xs font-semibold"
              >
                <span className="min-w-0 leading-snug text-zinc-200">{item.label}</span>
                <span
                  className={`ml-auto shrink-0 font-mono tabular-nums ${
                    item.value > 0
                      ? "text-up"
                      : item.value < 0
                        ? "text-down"
                        : "text-zinc-100"
                  }`}
                >
                  {item.formatted}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function HistoricalBacktestWidgetView({
  backtest,
}: {
  backtest: EvaluatedHistoricalBacktestWidget;
}) {
  const { locale, t } = useLanguage();
  const safeId = backtest.title.replace(/[^a-zA-Z0-9]/g, "_").slice(0, 20) || "bt";
  const inRangeLabel =
    backtest.strategy === "wallet-rebalance"
      ? t("Nến bảo vệ tốt hơn", "Protected closes")
      : backtest.strategy === "dca"
        ? t("Nến không kém Spot", "At or above spot")
        : t("Nến đóng trong khung", "Closes in range");

  const netTone =
    backtest.netReturnUsd > 0
      ? "text-up"
      : backtest.netReturnUsd < 0
        ? "text-down"
        : "text-zinc-100";
  const alphaTone =
    backtest.alphaVsHodlUsd > 0
      ? "text-up"
      : backtest.alphaVsHodlUsd < 0
        ? "text-down"
        : "text-zinc-100";

  const tooltipContentStyle = {
    backgroundColor: "#18181c",
    border: "1px solid #23232a",
    borderRadius: 4,
    fontSize: 11,
  };

  if (backtest.points.length < 2) {
    return (
      <div
        data-testid="genui-historical-backtest"
        className="shrink-0 border-b border-border bg-surface-1 px-3.5 py-2.5"
      >
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <TrendingUp className="h-3.5 w-3.5 shrink-0 text-zinc-400" aria-hidden="true" />
            <span className="truncate text-xs font-semibold text-zinc-100">
              {backtest.strategy === "clmm-lp"
                ? t("Backtest LP", "LP backtest") + (backtest.market
                  ? ` · ${backtest.market.baseSymbol}/${backtest.market.quoteSymbol}` : "")
                : backtest.title}
            </span>
          </div>
          <span className="font-mono text-[11px] text-amber-300">
            {t("Chưa có kết quả", "Replay unavailable")}
          </span>
        </div>
        <div
          role="status"
          data-testid="backtest-insufficient-history"
          className="flex items-start gap-2 border-l-2 border-l-amber-400/70 bg-surface-2/80 px-2.5 py-2 text-[11px] leading-snug text-zinc-300"
        >
          <AlertTriangle
            className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400"
            aria-hidden="true"
          />
          <span>
            {unavailableReplay(backtest.source, locale === "vi", backtest.market)}
          </span>
        </div>
      </div>
    );
  }

  return (
    <div
      data-testid="genui-historical-backtest"
      className="shrink-0 border-b border-border bg-surface-1 px-3.5 py-2.5"
    >
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <TrendingUp className="h-3.5 w-3.5 shrink-0 text-zinc-400" aria-hidden="true" />
          <span className="truncate text-xs font-semibold text-zinc-100">
            {backtest.title}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2.5 text-[11px]">
          <span className="inline-flex items-center gap-1.5 text-zinc-300">
            <span className="h-[2px] w-2.5 rounded-full bg-up" />
            {backtest.strategyLabel}
          </span>
          <span className="inline-flex items-center gap-1.5 text-zinc-400">
            <span className="h-[2px] w-2.5 rounded-full bg-zinc-400" />
            {backtest.benchmarkLabel}
          </span>
          <span className="font-mono text-[11px] tabular-nums text-zinc-400">
            {replaySourceLabel(backtest)} · {backtest.points.length} {t("nến", "bars")}
          </span>
        </div>
      </div>

      {backtest.strategy === "clmm-lp" && <ReplayEvidence replay={backtest} />}
      <div className="mb-2 grid grid-cols-2 divide-y divide-border border border-border bg-surface-0/60 @xl:grid-cols-4 @xl:divide-x @xl:divide-y-0">
        <div className="px-3 py-1.5">
          <div className="truncate text-[10.5px] text-zinc-400">{inRangeLabel}</div>
          <div className="mt-0.5 font-mono text-xs font-semibold tabular-nums text-zinc-100">
            {(100 * backtest.inRangeBars / backtest.points.length).toFixed(1)}%
          </div>
          <div className="text-[10.5px] font-mono tabular-nums text-zinc-500">
            {backtest.inRangeBars}/{backtest.points.length} {t("nến", "bars")}
          </div>
        </div>

        <div className="px-3 py-1.5">
          <div className="truncate text-[10.5px] text-zinc-400">
            {t("Lãi/lỗ", "PnL")} · {replaySpan(backtest.elapsedSeconds, locale === "vi")}
          </div>
          <div className={`mt-0.5 font-mono text-xs font-semibold tabular-nums ${netTone}`}>
            {formatGenUiValue(backtest.netReturnUsd, "usd_signed")}
          </div>
          <div className="flex flex-wrap items-center gap-x-1.5 font-mono text-[10.5px] tabular-nums text-zinc-500">
            <span>{formatGenUiValue(backtest.netReturnPct, "pct_signed")}</span>
            {backtest.strategy === "clmm-lp" && (
              <span>· LP {formatGenUiValue(backtest.finalStrategyUsd, "usd")}</span>
            )}
          </div>
        </div>

        <div className="px-3 py-1.5">
          <div className="truncate text-[10.5px] text-zinc-400">
            {t("Sụt giảm theo nến", "Max DD at close")}
          </div>
          <div className="mt-0.5 font-mono text-xs font-semibold tabular-nums text-down">
            {formatGenUiValue(backtest.maxDrawdownPct, "pct_signed")}
          </div>
          <div className="text-[10.5px] font-mono tabular-nums text-zinc-500">
            vs {formatGenUiValue(backtest.benchmarkMaxDrawdownPct, "pct_signed")}{" "}
            {backtest.strategy === "wallet-rebalance"
              ? t("ví cũ", "orig.")
              : "HODL"}
          </div>
        </div>

        <div className="px-3 py-1.5">
          <div className="truncate text-[10.5px] text-zinc-400">
            {backtest.strategy === "wallet-rebalance"
              ? t("Hơn ví cũ (+/- $)", "vs Original (+/- $)")
              : t("So với HODL", "vs HODL")}
          </div>
          <div className={`mt-0.5 font-mono text-xs font-semibold tabular-nums ${alphaTone}`}>
            {formatGenUiValue(backtest.alphaVsHodlUsd, "usd_signed")}
          </div>
          <div className="text-[10.5px] font-mono tabular-nums text-zinc-500">
            {backtest.strategy === "clmm-lp"
              ? `HODL ${formatGenUiValue(backtest.finalBenchmarkUsd, "usd")}`
              : `${t("Cuối kỳ", "End")} ${formatGenUiValue(backtest.finalStrategyUsd, "usd")}`}
          </div>
        </div>
      </div>

      {/* Real Daily Equity Comparison Chart */}
      <div className="h-[172px] w-full min-w-0">
        <ResponsiveContainer width="100%" height={172} minWidth={1}>
          <AreaChart
            data={backtest.points}
            margin={{ top: 6, right: 18, left: 4, bottom: 2 }}
          >
            <defs>
              <linearGradient id={`bt_strat_${safeId}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor="#89c26e" stopOpacity={0.24} />
                <stop offset="95%" stopColor="#89c26e" stopOpacity={0.02} />
              </linearGradient>
              <linearGradient id={`bt_bench_${safeId}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor="#a1a1aa" stopOpacity={0.14} />
                <stop offset="95%" stopColor="#a1a1aa" stopOpacity={0.01} />
              </linearGradient>
            </defs>
            <CartesianGrid stroke="#23232a" strokeDasharray="3 3" />
            <XAxis
              dataKey="d"
              tick={{ fill: "#71717a", fontSize: 11 }}
              axisLine={{ stroke: "#23232a" }}
              tickLine={false}
              minTickGap={36}
              tickFormatter={(v: string) =>
                localizeBacktestDateLabel(String(v ?? ""), locale)
              }
            />
            <YAxis
              tick={{ fill: "#71717a", fontSize: 11 }}
              axisLine={{ stroke: "#23232a" }}
              tickLine={false}
              width={66}
              domain={["auto", "auto"]}
              tickFormatter={(v: number) => formatGenUiValue(v, "usd")}
            />
            <Tooltip
              contentStyle={tooltipContentStyle}
              formatter={(value: unknown, name: unknown): [string, string] => {
                const n = typeof value === "number" ? value : Number(value ?? 0);
                const lbl =
                  name === "strategyUsd"
                    ? backtest.strategyLabel
                    : backtest.benchmarkLabel;
                return [formatGenUiValue(n, "usd"), lbl];
              }}
              labelFormatter={(label: unknown, payload) => {
                const pt = payload?.[0]?.payload as
                  | { price?: number; diffUsd?: number }
                  | undefined;
                const pxStr =
                  pt?.price !== undefined
                    ? ` · ${backtest.symbol} ${formatDisplayValue(pt.price, "price")}`
                    : "";
                return `${localizeBacktestDateLabel(String(label ?? ""), locale)}${pxStr}`;
              }}
            />
            <Area
              type="monotone"
              dataKey="benchmarkUsd"
              name="benchmarkUsd"
              stroke="#a1a1aa"
              strokeWidth={1.6}
              strokeDasharray="4 3"
              fill={`url(#bt_bench_${safeId})`}
              isAnimationActive={false}
            />
            <Area
              type="monotone"
              dataKey="strategyUsd"
              name="strategyUsd"
              stroke="#89c26e"
              strokeWidth={2}
              fill={`url(#bt_strat_${safeId})`}
              isAnimationActive={false}
            />
          </AreaChart>
        </ResponsiveContainer>
      </div>
      <ReplayInventory replay={backtest} />
    </div>
  );
}

function StrategyCardsWidgetView({
  widget,
  targetMint,
  onApplyAmountToSwap,
  onOpenExecutionFlow,
}: {
  widget: EvaluatedStrategyCardsWidget;
  targetMint?: string;
  onApplyAmountToSwap?: import("@/terminal/swap-prefill").ApplyUsdcBuy;
  onOpenExecutionFlow?: () => void;
}) {
  const { t } = useLanguage();
  const [selectedId, setSelectedId] = useState<string>("balanced");
  const shockDepth = Math.round(Math.abs(widget.crashShockPct ?? -30));

  return (
    <div
      data-testid="genui-strategy-cards"
      className="shrink-0 border-b border-border bg-surface-1 px-3.5 py-2.5"
    >
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-semibold text-zinc-100">{widget.title}</span>
        <span className="text-[11px] text-zinc-400">
          {t(
            "Tỷ trọng tự động tính lại theo ngưỡng chịu lỗ",
            "Weights auto-recalibrate to your max loss budget"
          )}
        </span>
      </div>

      <div className="grid grid-cols-1 gap-2.5 @2xl:grid-cols-3">
        {widget.options.map((opt) => {
          const isSelected = selectedId === opt.id;
          const isBalanced = opt.tier === "balanced";
          const totalW = Math.max(
            1,
            opt.lpWeightPct + opt.goldWeightPct + opt.usdcWeightPct
          );
          const lpPct = (opt.lpWeightPct / totalW) * 100;
          const goldPct = (opt.goldWeightPct / totalW) * 100;
          const usdcPct = (opt.usdcWeightPct / totalW) * 100;

          return (
            <div
              key={opt.id}
              data-testid={`strategy-card-${opt.id}`}
              onClick={() => setSelectedId(opt.id)}
              className={`flex cursor-pointer flex-col justify-between gap-2.5 rounded-[var(--radius-panel)] border p-3 transition-colors ${
                isSelected
                  ? "border-accent/60 bg-accent/[0.06]"
                  : isBalanced
                    ? "border-border-focus/50 bg-surface-1 hover:border-accent/50"
                    : "border-border bg-surface-1 hover:border-border-focus"
              }`}
            >
              <div className="space-y-2">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-x-1.5 gap-y-1">
                    <span className="text-xs font-semibold leading-snug text-zinc-100">
                      {opt.name}
                    </span>
                    <span
                      data-testid={`strategy-budget-badge-${opt.id}`}
                      className={`shrink-0 whitespace-nowrap rounded border px-1.5 py-0.5 text-[10px] font-semibold ${
                        opt.withinBudget
                          ? "border-up/35 bg-up/10 text-up"
                          : "border-amber-400/35 bg-amber-400/10 text-amber-300"
                      }`}
                    >
                      {opt.withinBudget
                        ? t("✓ Đạt trần lỗ", "✓ In Budget")
                        : t("⚠ Vượt trần", "⚠ Over Cap")}
                    </span>
                  </div>
                  {isBalanced && (
                    <div className="flex flex-wrap items-center gap-1">
                      <span className="shrink-0 whitespace-nowrap rounded bg-accent/15 px-1.5 py-0.5 text-[10px] font-semibold text-accent">
                        {t("Khuyên dùng", "Recommended")}
                      </span>
                    </div>
                  )}
                  <p className="text-[11px] leading-snug text-zinc-400">
                    {opt.tagline}
                  </p>
                </div>

                {/* Allocation Bar */}
                <div>
                  <div className="flex h-2 w-full overflow-hidden rounded-full bg-surface-3">
                    <div className="h-full bg-up" style={{ width: `${lpPct}%` }} />
                    <div className="h-full bg-amber-400" style={{ width: `${goldPct}%` }} />
                    <div className="h-full bg-accent" style={{ width: `${usdcPct}%` }} />
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 font-mono text-[10.5px] tabular-nums text-zinc-300">
                    <span>
                      <span className="text-up">LP</span> {Math.round(opt.lpWeightPct)}%
                    </span>
                    <span>
                      <span className="text-amber-400">PAXG</span>{" "}
                      {Math.round(opt.goldWeightPct)}%
                    </span>
                    <span>
                      <span className="text-accent">USDC</span>{" "}
                      {Math.round(opt.usdcWeightPct)}%
                    </span>
                  </div>
                  <div className="mt-1 truncate text-[10.5px] text-zinc-500">
                    {opt.poolsSummary}
                  </div>
                </div>

                {/* Core Metrics */}
                <div className="grid grid-cols-2 gap-1.5 border-t border-border pt-2 font-mono text-[11px] tabular-nums">
                  <div>
                    <div className="font-sans text-[10px] text-zinc-400">
                      {t("Dòng tiền dự kiến", "Est. Cashflow")}
                    </div>
                    <div className="font-semibold text-up">
                      {opt.expectedYieldFormatted}
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="font-sans text-[10px] text-zinc-400">
                      {t(`Lỗ sập -${shockDepth}%`, `Crash -${shockDepth}%`)}
                    </div>
                    <div
                      className={`font-semibold ${
                        opt.crashLossUsd >= 0 ? "text-up" : "text-down"
                      }`}
                    >
                      {opt.crashLossFormatted}
                    </div>
                  </div>
                  <div>
                    <div className="font-sans text-[10px] text-zinc-400">
                      {t("APR danh mục", "Portfolio APR")}
                    </div>
                    <div className="text-zinc-200">{opt.effectiveAprFormatted}</div>
                  </div>
                  <div className="text-right">
                    <div className="font-sans text-[10px] text-zinc-400">
                      {t("Đổi nhánh cơ sở (LP)", "Base Swap Leg (LP)")}
                    </div>
                    <div className="text-accent">
                      {formatGenUiValue(opt.swapAmountUsd, "usd")}
                    </div>
                  </div>
                </div>
              </div>

              {/* Direct Execution Actions */}
              <div className="nodrag nopan flex items-center gap-1.5 pt-1">
                {onApplyAmountToSwap && targetMint && opt.targetPoolAddress && (
                  <button
                    type="button"
                    data-testid={`strategy-apply-swap-${opt.id}`}
                    disabled={opt.swapAmountUsd < 1}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (opt.swapAmountUsd < 1) return;
                      setSelectedId(opt.id);
                      onApplyAmountToSwap(opt.swapAmountUsd, opt.targetPoolAddress, targetMint);
                    }}
                    className={`inline-flex h-7 flex-1 items-center justify-center gap-1 rounded-[var(--radius-control)] border px-2 text-[11px] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
                      isSelected
                        ? "border-up bg-up text-[#131417] hover:brightness-105"
                        : "border-border bg-surface-2 text-zinc-100 hover:border-border-focus hover:bg-surface-3"
                    }`}
                  >
                    <ArrowRightLeft className="h-3 w-3 shrink-0" aria-hidden="true" />
                    <span className="truncate font-mono tabular-nums">
                      {opt.swapAmountUsd < 1
                        ? t("Giữ $0", "$0 Swap")
                        : t(
                            `Đổi ${formatGenUiValue(opt.swapAmountUsd, "usd")}`,
                            `Swap ${formatGenUiValue(opt.swapAmountUsd, "usd")}`
                          )}
                    </span>
                  </button>
                )}
                {onOpenExecutionFlow && opt.id === "balanced" && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedId(opt.id);
                      onOpenExecutionFlow();
                    }}
                    title={t("Mở luồng của phương án cân bằng", "Open Balanced option flow")}
                    className="inline-flex h-7 shrink-0 items-center justify-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface-2 px-2 text-[11px] font-medium text-zinc-300 transition-colors hover:border-accent/50 hover:text-accent"
                  >
                    <Workflow className="h-3 w-3 shrink-0" aria-hidden="true" />
                    <span>{t("Luồng", "Flow")}</span>
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function HoldingsAuditWidgetView({
  widget,
}: {
  widget: EvaluatedHoldingsAuditWidget;
}) {
  const { t } = useLanguage();

  return (
    <div
      data-testid="genui-holdings-audit"
      className="w-full min-w-0 overflow-hidden rounded-[var(--radius-panel)] border border-border bg-surface-0 text-[11px]"
    >
      <div className="flex items-center justify-between gap-2 border-b border-border bg-surface-2 px-3 py-2">
        <span className="text-xs font-semibold text-zinc-100">{widget.title}</span>
        {widget.walletLabel && (
          <span className="rounded-[var(--radius-control)] border border-border bg-surface-1 px-1.5 py-0.5 font-mono text-[10.5px] text-zinc-300">
            {widget.walletLabel}
          </span>
        )}
      </div>
      {widget.balance && <div className="flex flex-wrap gap-x-2 px-3 py-1.5 text-[10.5px] text-zinc-400">
        <span>{t("Số dư", "Balances")} · {widget.balance.source === "mainnet-rpc" ? "Solana RPC" : t("Ví Demo", "Demo wallet")}</span>
        <span>{new Date(widget.balance.observedAt).toISOString().slice(0, 19).replace("T", " ")} UTC</span>
        {widget.balance.source === "mainnet-rpc" && <span>{t("Slot thấp nhất", "Earliest slot")} {widget.balance.slot ?? "—"}</span>}
      </div>}
      <div
        role="region"
        tabIndex={0}
        aria-label={widget.title}
        className="w-full overflow-x-auto daneon-scroll focus-visible:outline-2 focus-visible:outline-accent"
      >
        <table className="w-full min-w-max border-collapse text-left font-mono tabular-nums">
          <thead className="bg-surface-1 font-sans text-[10.5px] uppercase text-zinc-400">
            <tr className="border-b border-border">
              <th scope="col" className="whitespace-nowrap px-2.5 py-1.5 font-medium">
                {t("Token & Chẩn đoán On-Chain", "Token & On-Chain Audit")}
              </th>
              <th scope="col" className="whitespace-nowrap px-2.5 py-1.5 text-right font-medium">
                {t("Giá trị", "Value")}
              </th>
              <th scope="col" className="whitespace-nowrap px-2.5 py-1.5 text-right font-medium">
                {t("Tỷ trọng", "Wt")}
              </th>
              <th scope="col" className="whitespace-nowrap px-2.5 py-1.5 text-right font-medium">
                {t("Tác động giá bán", "Exit impact")}
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {widget.items.map((item, idx) => {
              const slipClass =
                item.exitSlippagePct === null
                  ? "text-zinc-500"
                  : item.exitSlippagePct >= 3
                    ? "font-semibold text-down"
                    : item.exitSlippagePct >= 0.8
                      ? "text-amber-300"
                      : "text-zinc-200";
              return (
                <tr
                  key={`${item.symbol}_${idx}`}
                  className="align-top transition-colors hover:bg-surface-2/50"
                >
                  <td className="px-2.5 py-1.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-semibold text-zinc-100">{item.symbol}</span>
                      {item.tokenProgram === "token-2022" ? (
                        <span className="rounded border border-amber-400/35 bg-amber-400/10 px-1 py-0.2 text-[9.5px] font-semibold text-amber-300">
                          T22
                        </span>
                      ) : (
                        <span className="text-[10px] font-normal text-zinc-500">
                          {item.tokenProgram === "native-sol" ? "Native" : "SPL"}
                        </span>
                      )}
                    </div>
                    {item.flags.length > 0 && (
                      <div className="mt-1 flex max-w-[260px] flex-wrap gap-1 font-sans">
                        {item.flags.map((flag) => (
                          <span
                            key={flag}
                            className={`rounded border px-1.5 py-0.5 text-[10px] leading-tight font-medium ${
                              item.riskLevel === "danger"
                                ? "border-down/35 bg-down/10 text-down"
                                : "border-amber-400/35 bg-amber-400/10 text-amber-300"
                            }`}
                          >
                            {flag}
                          </span>
                        ))}
                      </div>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-2 py-1.5 text-right text-zinc-200">
                    {item.valueFormatted}
                  </td>
                  <td className="whitespace-nowrap px-2 py-1.5 text-right text-zinc-300">
                    {`${item.weightPct.toFixed(1)}%`}
                  </td>
                  <td className={`whitespace-nowrap px-2.5 py-1.5 text-right ${slipClass}`}>
                    {item.exitSlippagePct === null
                      ? "—"
                      : `${item.exitSlippagePct.toFixed(2)}%`}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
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
  const { locale, t } = useLanguage();
  const audit: GenUiMathAudit | undefined = spec.mathAudit;
  const semantic = audit?.semanticFidelity;
  const isMathVerified = audit ? audit.verified : false;
  const isSemanticPartial = semantic?.status === "partial";
  const isSemanticMismatch = semantic?.status === "mismatch";
  const hasMathFailure = Boolean(audit && !audit.verified);

  // Stay silent when verification passes cleanly — only surface real warnings
  if (!hasMathFailure && !isSemanticMismatch && !isSemanticPartial) {
    return null;
  }

  const computedList = spec.computed ?? [];

  const stop = (e: React.SyntheticEvent) => {
    e.stopPropagation();
  };

  const pillClass = isSemanticMismatch
    ? "border-down/45 bg-down/12 text-down hover:border-down/65 hover:bg-down/18"
    : "border-amber-400/35 bg-amber-400/10 text-amber-300 hover:border-amber-400/55 hover:bg-amber-400/15";

  const pillLabel = isSemanticMismatch
    ? semantic
      ? t(
          `⚠ Chưa khớp đủ (${semantic.checksPassed}/${semantic.checksTotal})`,
          `⚠ Needs Review (${semantic.checksPassed}/${semantic.checksTotal})`
        )
      : t("⚠ Chưa khớp đủ", "⚠ Needs Review")
    : isMathVerified && isSemanticPartial && semantic
      ? t(
          `⚠ Khớp một phần (${semantic.checksPassed}/${semantic.checksTotal})`,
          `⚠ Partial Match (${semantic.checksPassed}/${semantic.checksTotal})`
        )
      : t("Cảnh báo công thức", "Formula Notice");

  const headerIconTone = isSemanticMismatch ? "text-down" : "text-amber-300";

  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button
          type="button"
          data-testid="math-verified-badge"
          data-verified="false"
          data-fidelity-status={semantic?.status ?? "unscored"}
          aria-label={pillLabel}
          onClick={stop}
          onPointerDown={stop}
          className={`nodrag nopan inline-flex h-6 shrink-0 items-center gap-1 rounded-[var(--radius-control)] border px-2 text-[11px] font-medium transition-colors ${pillClass} ${className}`.trim()}
        >
          {!isSemanticMismatch && !(isMathVerified && isSemanticPartial) ? (
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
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
          className="nodrag nopan z-[120] w-[364px] max-w-[92vw] rounded-[var(--radius-panel)] border border-border bg-surface-2 p-3 text-xs text-zinc-200 shadow-2xl"
        >
          <div className="mb-2.5 flex items-center justify-between gap-2 border-b border-border pb-2">
            <div className="flex min-w-0 items-center gap-1.5">
              {isSemanticMismatch || isSemanticPartial ? (
                <AlertTriangle
                  className={`h-4 w-4 shrink-0 ${headerIconTone}`}
                  aria-hidden="true"
                />
              ) : (
                <ShieldCheck
                  className={`h-4 w-4 shrink-0 ${headerIconTone}`}
                  aria-hidden="true"
                />
              )}
              <span className="truncate text-xs font-semibold text-zinc-100">
                {t("Kiểm định công thức & khớp đề bài", "Formula & Prompt Verification")}
              </span>
            </div>
            {audit ? (
              <span
                className={`shrink-0 rounded-[var(--radius-control)] border px-1.5 py-0.5 font-mono text-[11px] font-semibold tabular-nums ${
                  isMathVerified
                    ? "border-up/30 bg-up/10 text-up"
                    : "border-amber-400/35 bg-amber-400/10 text-amber-300"
                }`}
              >
                {audit.checksPassed}/{audit.checksTotal}{" "}
                {isMathVerified ? t("Đạt", "PASS") : t("LỖI", "WARN")}
              </span>
            ) : (
              <span className="shrink-0 rounded-[var(--radius-control)] border border-border bg-surface-1 px-1.5 py-0.5 font-mono text-[11px] text-zinc-300">
                {t("Công thức", "Math")}
              </span>
            )}
          </div>

          {audit ? (
            <>
              <div className="grid grid-cols-2 gap-2">
                <div className="rounded-[var(--radius-control)] border border-border bg-surface-1 px-2.5 py-2">
                  <div className="text-[11px] text-zinc-400">
                    {t("Kiểm định công thức & biên", "Formula & Boundary Checks")}
                  </div>
                  <div
                    className={`mt-0.5 font-mono text-xs font-semibold tabular-nums ${
                      isMathVerified ? "text-up" : "text-amber-300"
                    }`}
                  >
                    {audit.checksPassed}/{audit.checksTotal} {t("Đạt", "PASS")}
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
                    {isMathVerified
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
                  <span className={isMathVerified ? "font-semibold text-up" : "font-semibold text-amber-300"}>
                    {isMathVerified ? t("✓ Đạt", "✓ PASS") : t("Cần xem", "Check")}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-zinc-400">
                    {t("Tự hiệu chỉnh công thức", "Formula auto-calibration")}
                  </span>
                  <span className="font-mono text-zinc-200">
                    {isSemanticMismatch
                      ? t("Cần điều chỉnh thông số", "Needs adjustment")
                      : audit.repaired
                        ? t("Đã tự hiệu chỉnh & kiểm lại", "Auto-calibrated")
                        : t("Chuẩn ngay lần đầu", "First-pass clean")}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-zinc-400">{t("Bộ máy", "Engine")}</span>
                  <span className="font-medium text-zinc-200">
                    {audit.engine === "ast-boundary-verifier-v1"
                      ? t("Bộ kiểm định toán DaNeon", "DaNeon Formula Verifier")
                      : audit.engine}
                  </span>
                </div>
              </div>

              {semantic && (
                <div
                  data-testid="semantic-fidelity-audit"
                  className={`mt-2 rounded-[var(--radius-control)] border p-2.5 text-[11px] ${
                    semantic.status === "exact"
                      ? "border-up/25 bg-up/[0.06]"
                      : semantic.status === "mismatch"
                        ? "border-down/35 bg-down/10"
                        : "border-amber-400/35 bg-amber-400/10"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-zinc-100">
                      {t(
                        `Khớp ngữ nghĩa đề bài: ${semantic.checksPassed}/${semantic.checksTotal}`,
                        `Prompt Semantic Fidelity: ${semantic.checksPassed}/${semantic.checksTotal}`
                      )}
                    </span>
                    <span
                      className={`shrink-0 rounded-[3px] border px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                        semantic.status === "exact"
                          ? "border-up/35 bg-up/12 text-up"
                          : semantic.status === "mismatch"
                            ? "border-down/40 bg-down/15 text-down"
                            : "border-amber-400/40 bg-amber-400/15 text-amber-200"
                      }`}
                    >
                      {semantic.status === "exact"
                        ? t("Khớp đầy đủ", "Exact")
                        : semantic.status === "partial"
                          ? t("Khớp một phần", "Partial")
                          : t("Không khớp đề bài", "Mismatch")}
                    </span>
                  </div>

                  {semantic.missingProtocols.length > 0 && (
                    <div
                      className={`mt-1.5 flex flex-wrap items-center gap-1 ${
                        semantic.status === "mismatch" ? "text-red-200" : "text-amber-200"
                      }`}
                    >
                      <span className="text-zinc-300">
                        {t("Thiếu giao thức:", "Missing protocols:")}
                      </span>
                      {semantic.missingProtocols.map((proto) => (
                        <span
                          key={proto}
                          className={`rounded-[3px] border bg-surface-0/70 px-1.5 py-0.5 font-mono text-[10px] ${
                            semantic.status === "mismatch"
                              ? "border-down/35 text-red-200"
                              : "border-amber-400/35 text-amber-200"
                          }`}
                        >
                          {proto}
                        </span>
                      ))}
                    </div>
                  )}

                  {semantic.missingParams.length > 0 && (
                    <div
                      className={`mt-1 leading-snug ${
                        semantic.status === "mismatch"
                          ? "text-red-200/95"
                          : "text-amber-200/95"
                      }`}
                    >
                      <span className="text-zinc-300">
                        {t("Thiếu thông số:", "Missing params:")}{" "}
                      </span>
                      <span className="font-medium">
                        {semantic.missingParams
                          .map((p) => humanizeSemanticDiagnosticItem(p, locale))
                          .join(", ")}
                      </span>
                    </div>
                  )}

                  {semantic.missingDeliverables.length > 0 && (
                    <div
                      className={`mt-1 leading-snug ${
                        semantic.status === "mismatch"
                          ? "text-red-200/95"
                          : "text-amber-200/95"
                      }`}
                    >
                      <span className="text-zinc-300">
                        {t("Thiếu đầu ra:", "Missing deliverables:")}{" "}
                      </span>
                      <span className="font-medium">
                        {semantic.missingDeliverables
                          .map((d) => humanizeSemanticDiagnosticItem(d, locale))
                          .join(", ")}
                      </span>
                    </div>
                  )}

                  {semantic.issues.length > 0 && (
                    <ul
                      className={`mt-1.5 space-y-0.5 border-t pt-1.5 ${
                        semantic.status === "mismatch"
                          ? "border-down/25 text-red-200/95"
                          : "border-amber-400/20 text-amber-200/95"
                      }`}
                    >
                      {semantic.issues.slice(0, 4).map((iss, idx) => (
                        <li key={idx} className="leading-snug">
                          • {humanizeSemanticIssue(iss, locale)}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              {audit.repairs && audit.repairs.length > 0 && (
                <div
                  data-testid="math-audit-repairs"
                  className="mt-2 rounded-[var(--radius-control)] border border-border bg-surface-1 p-2 text-[11px] text-zinc-200"
                >
                  <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-accent">
                    {t("Tự hiệu chỉnh công thức", "Auto-Calibrated Formulas")}
                  </div>
                  <ul className="space-y-1">
                    {audit.repairs.slice(0, 4).map((rep, idx) => (
                      <li key={idx} className="leading-snug">
                        • {rep}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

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
                "Chưa có kết quả kiểm tra công thức.",
                "Formula checks unavailable."
              )}
            </div>
          )}

          {computedList.length > 0 && (
            <div className="mt-2.5">
              <div className="mb-1 flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                <span>{t("Công thức mô phỏng", "Simulation formulas")}</span>
                <span className="font-mono tabular-nums text-zinc-400">
                  {computedList.length}
                </span>
              </div>
              <div className="max-h-44 space-y-1.5 overflow-y-auto pr-0.5 text-[11px] daneon-scroll">
                {computedList.slice(0, 8).map((c) => {
                  const humanLabel = humanizeFormulaVariableName(
                    c.key,
                    c.label,
                    locale
                  );
                  return (
                    <div
                      key={c.key}
                      className="flex flex-col gap-0.5 rounded-[var(--radius-control)] border border-border bg-surface-1 px-2 py-1.5"
                    >
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="min-w-0 truncate font-sans font-semibold text-zinc-100" title={c.key}>
                          {humanLabel}
                          <span className="ml-1.5 font-mono text-[10px] font-normal text-zinc-500">
                            {c.key}
                          </span>
                        </span>
                        {evaluatedComputed &&
                          typeof evaluatedComputed[c.key] === "number" && (
                            <span className="shrink-0 font-mono tabular-nums font-semibold text-zinc-100">
                              {formatInspectorNumber(evaluatedComputed[c.key])}
                            </span>
                          )}
                      </div>
                      <code className="block whitespace-pre-wrap break-words font-mono text-[10.5px] leading-relaxed text-zinc-400">
                        = {c.formula}
                      </code>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export function DynamicGenUiRenderer({
  priceEvidence,
  spec,
  values,
  pool,
  mode,
  onChangeValue,
  onResetValues,
  onApplyAmountToSwap,
  onOpenExecutionFlow,
  rightContentOverride,
  rightFooter,
  inspect,
}: DynamicGenUiRendererProps) {
  const { locale, t } = useLanguage();
  const isVi = locale === "vi";
  const [insight, setInsight] = useState<InsightTarget | null>(null);
  const [formulaAuditOpen, setFormulaAuditOpen] = useState(false);
  const [mobileInputsOpen, setMobileInputsOpen] = useState(false);
  const [showBacktestScenario, setShowBacktestScenario] = useState(false);
  const advancedDetailsRef = useRef<HTMLDetailsElement | null>(null);

  const replaySpec = spec.widgets.find(w => w.type === "historical-backtest" && w.strategy === "clmm-lp");
  const historyOnly = !!replaySpec && !showBacktestScenario && !rightContentOverride && mode !== "compact";
  const { coreInputs, advancedInputs } = useMemo(() => {
    const core: GenUiInputSpec[] = [];
    const advanced: GenUiInputSpec[] = [];
    for (const inp of spec.inputs) {
      if (historyOnly && (inp.key === "shockPct" || inp.key === "horizonDays")) continue;
      if (inp.tier === "advanced") advanced.push(inp);
      else core.push(inp);
    }
    return { coreInputs: core, advancedInputs: advanced };
  }, [spec.inputs, historyOnly]);

  const specDisclosureKey = useMemo(
    () => spec.specId ?? spec.inputs.map((i) => i.key).join("|"),
    [spec.specId, spec.inputs]
  );

  const sanitizedInspect = useMemo<GenUiInspectProps | undefined>(() => {
    if (!inspect) return undefined;
    if (!inspect.lastPatchedNotice) return inspect;
    return {
      ...inspect,
      lastPatchedNotice: {
        ...inspect.lastPatchedNotice,
        summary: sanitizeInspectPatchSummary(
          inspect.lastPatchedNotice.summary,
          isVi
        ),
      },
    };
  }, [inspect, isVi]);

  const activeAdvancedInspectKey = useMemo(() => {
    if (advancedInputs.length === 0) return null;
    const activeTargetIds = [
      sanitizedInspect?.pinnedTarget?.id,
      sanitizedInspect?.updatingTargetId,
      sanitizedInspect?.lastPatchedNotice?.targetId,
    ].filter((id): id is string => Boolean(id));
    const matched = activeTargetIds.find((id) =>
      advancedInputs.some((inp) => id === `input:${inp.key}`)
    );
    return matched ? `${specDisclosureKey}::${matched}` : null;
  }, [
    advancedInputs,
    specDisclosureKey,
    sanitizedInspect?.pinnedTarget?.id,
    sanitizedInspect?.updatingTargetId,
    sanitizedInspect?.lastPatchedNotice?.targetId,
  ]);

  useEffect(() => {
    if (activeAdvancedInspectKey && advancedDetailsRef.current && !advancedDetailsRef.current.open) {
      advancedDetailsRef.current.open = true;
    }
  }, [activeAdvancedInspectKey]);

  useEffect(() => {
    if (!formulaAuditOpen) return;
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setFormulaAuditOpen(false);
      }
    };
    window.addEventListener("keydown", handleEsc);
    return () => window.removeEventListener("keydown", handleEsc);
  }, [formulaAuditOpen]);

  const marketCtx = useMemo(() => buildGenUiMarketContext(pool), [pool]);
  const evaluated = useMemo(
    () => evaluateGenUiApp(spec, values, marketCtx),
    [spec, values, marketCtx]
  );

  const domainWarnings = useMemo(() => {
    const raw = (evaluated as { domainWarnings?: string[] }).domainWarnings;
    if (!Array.isArray(raw) || raw.length === 0) return [];
    return raw.filter((w): w is string => typeof w === "string" && w.trim().length > 0);
  }, [evaluated]);

  const modelAssumptionsFootnote = useMemo(() => {
    const hasClmmLp =
      spec.inputs.some((inp) => /range|clmm|\blp/i.test(inp.key)) ||
      (spec.computed ?? []).some((c) =>
        /^(?:inRange|inRangeRatio|ilPct|ilUsd|lpFeesUsd|effAprPct|effectiveAprPct)$/i.test(c.key)
      ) ||
      (spec.executionSteps ?? []).some((step) => step.action === "lp") ||
      /\b(?:clmm|lp|whirlpool|dlmm)\b/i.test(`${spec.badge} ${spec.subtitle}`);
    const hasShockTable = evaluated.widgets.some((w) => w.type === "scenario-table");

    if (!hasClmmLp && !hasShockTable) return null;

    if (hasClmmLp) {
      return t(
        "Giả định mô hình: Phí CLMM ngừng cộng dồn khi giá ra ngoài khung; các crypto khác dùng beta giả định 0,85.",
        "Model assumptions: CLMM fees pause out of range; other crypto assets use an assumed 0.85 beta."
      );
    }

    return t(
      "Giả định mô hình: Sốc giá giả lập tức thời, chưa gồm phí mạng; các crypto khác dùng beta giả định 0,85.",
      "Model assumptions: Price shocks are instantaneous excluding network fees; other crypto assets use an assumed 0.85 beta."
    );
  }, [
    evaluated.widgets,
    spec.badge,
    spec.computed,
    spec.executionSteps,
    spec.inputs,
    spec.subtitle,
    t,
  ]);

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

  if (invalidLpReplayStructure(spec)) {
    return <p role="alert" className="p-3 text-xs text-amber-300">{unavailableReplay("invalid-replay", isVi)}</p>;
  }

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
    const visibleInputs = [...coreInputs, ...advancedInputs].slice(0, 3);

    return (
      <div className="flex flex-col gap-2.5 px-3 py-2.5">
        {spec.mathAudit &&
          (!spec.mathAudit.verified ||
            spec.mathAudit.semanticFidelity?.status === "mismatch" ||
            spec.mathAudit.semanticFidelity?.status === "partial") && (
            <div className="flex items-center justify-end">
              <MathVerifiedPopoverBadge
                spec={spec}
                evaluatedComputed={evaluated.computed}
              />
            </div>
          )}
        {domainWarnings.length > 0 && (
          <div
            role="status"
            data-testid="genui-domain-warnings-banner"
            title={domainWarnings.join(" · ")}
            className="flex items-center gap-1.5 rounded-[var(--radius-control)] border border-amber-400/30 bg-amber-400/[0.08] px-2 py-1 text-[11px] text-amber-200"
          >
            <AlertTriangle className="h-3 w-3 shrink-0 text-amber-400" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate">
              <span className="font-medium">
                {t("Cảnh báo miền tính toán:", "Math domain warning:")}
              </span>{" "}
              <span className="font-mono text-[10.5px]">{domainWarnings.join(" · ")}</span>
            </span>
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
            {evaluated.summaryKpis.slice(0, 3).map((kpi) => {
              const formattedKpi =
                kpi.format === "price"
                  ? formatDisplayValue(kpi.value, "price")
                  : kpi.formatted;
              return (
                <div
                  key={kpi.label}
                  title={`${kpi.label}: ${formattedKpi}`}
                  className="min-w-0 rounded-[var(--radius-control)] border border-border bg-surface-0 px-2.5 py-2"
                >
                  <div className="truncate text-[11px] font-medium text-zinc-400">
                    {kpi.label}
                  </div>
                  <div
                    className={`mt-0.5 truncate font-mono text-xs font-semibold tabular-nums ${toneTextClass(kpi.tone)}`}
                  >
                    {formattedKpi}
                  </div>
                </div>
              );
            })}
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
  const indexedWidgets = evaluated.widgets.map((widget, origIdx) => ({
    widget,
    origIdx,
  }));
  const alertWidgets = indexedWidgets.filter(
    (entry): entry is { widget: EvaluatedAlertWidget; origIdx: number } =>
      entry.widget.type === "alert"
  );
  const rawActiveAlerts = alertWidgets.filter((entry) => entry.widget.active);
  const hasDangerOrWarnAlert = rawActiveAlerts.some(
    (entry) =>
      entry.widget.severity === "danger" || entry.widget.severity === "warning"
  );
  // Never display contradictory "ok" banner alongside an active danger/warning verdict
  const activeAlerts = (
    hasDangerOrWarnAlert
      ? rawActiveAlerts.filter((entry) => entry.widget.severity !== "ok")
      : rawActiveAlerts
  ).sort((a, b) => {
    const rank = { danger: 0, warning: 1, ok: 2, info: 3 } as const;
    return rank[a.widget.severity] - rank[b.widget.severity];
  });

  const nonAlertWidgets = indexedWidgets.filter(
    (entry) => entry.widget.type !== "alert"
  );
  const kpiWidgets = nonAlertWidgets.filter(
    (entry) => entry.widget.type === "kpi-grid"
  );
  const gaugeWidgets = nonAlertWidgets.filter(
    (entry) => entry.widget.type === "gauge"
  );
  const dataWidgets = nonAlertWidgets.filter(
    (entry) =>
      entry.widget.type === "chart" ||
      entry.widget.type === "scenario-table" ||
      entry.widget.type === "breakdown" ||
      entry.widget.type === "historical-backtest" ||
      entry.widget.type === "strategy-cards" ||
      entry.widget.type === "holdings-audit"
  );

  const rangeBounds =
    Number.isFinite(evaluated.computed.pa) &&
    Number.isFinite(evaluated.computed.pb) &&
    evaluated.computed.pb > evaluated.computed.pa
      ? { pa: evaluated.computed.pa, pb: evaluated.computed.pb }
      : null;

  const rangePctBounds =
    Number.isFinite(evaluated.values.lowerRangePct) &&
    Number.isFinite(evaluated.values.upperRangePct)
      ? {
          lowPct: -Math.abs(evaluated.values.lowerRangePct),
          highPct: Math.abs(evaluated.values.upperRangePct),
        }
      : Number.isFinite(evaluated.values.rangePct) &&
          evaluated.values.rangePct > 0
        ? {
            lowPct: -Math.abs(evaluated.values.rangePct),
            highPct: Math.abs(evaluated.values.rangePct),
          }
        : null;

  const activeCapitalVal =
    evaluated.values.capitalUsd ??
    evaluated.values.lpCapitalUsd ??
    evaluated.values.positionUsd ??
    null;

  // Detect multi-branch portfolio allocation sliders whose raw sum exceeds 100%
  const ALLOCATION_WEIGHT_KEY_RE =
    /(?:spot|lp|hedge|paxg|gold|usdc|cash|stake|reserve|branch\d*|leg\d*)(?:alloc|weight)?pct$/i;
  const allocationWeightInputs = spec.inputs.filter(
    (inp) =>
      inp.kind === "slider" &&
      inp.unit === "%" &&
      ALLOCATION_WEIGHT_KEY_RE.test(inp.key) &&
      !/share|depeg|apy|apr|ltv|shock|range|drop/i.test(inp.key)
  );
  const allocationWeightKeys = new Set(allocationWeightInputs.map((i) => i.key));
  const allocationWeightSum =
    allocationWeightInputs.length >= 2
      ? allocationWeightInputs.reduce(
          (acc, inp) => acc + Math.max(0, evaluated.values[inp.key] ?? inp.defaultValue),
          0
        )
      : 0;
  const isWeightNormalized =
    allocationWeightInputs.length >= 2 && allocationWeightSum > 100.05;
  const formattedWeightSum = allocationWeightSum.toLocaleString("en-US", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 1,
  });

  const getInputHelperText = (inp: GenUiInputSpec, val: number): string | null => {
    if (replaySpec?.type === "historical-backtest" && replaySpec.capitalSide &&
        inp.key === replaySpec.capitalVar && !rightContentOverride) {
      const entry = evaluated.widgets.find(w => w.type === "historical-backtest")?.points[0];
      if (!entry) return null;
      const start = t("Đầu kỳ", "Entry") + " · " + formatGenUiValue(entry.strategyUsd, "usd");
      const scenario = t("Giả định", "What-if") + " · " + formatGenUiValue(evaluated.scope.capitalUsd, "usd");
      return showBacktestScenario ? start + " / " + scenario : start;
    }
    if (replaySpec?.type === "historical-backtest" && !rightContentOverride &&
        [replaySpec.rangeVar, replaySpec.lowerRangeVar, replaySpec.upperRangeVar].includes(inp.key)) {
      const replay = evaluated.widgets.find(w => w.type === "historical-backtest");
      if (!replay?.market || !replay.lowerBoundPrice || !replay.upperBoundPrice) return null;
      const format = (price: number) => Number(price.toPrecision(6)).toString();
      const band = inp.key === replaySpec.lowerRangeVar ? format(replay.lowerBoundPrice)
        : inp.key === replaySpec.upperRangeVar ? format(replay.upperBoundPrice)
        : `${format(replay.lowerBoundPrice)} – ${format(replay.upperBoundPrice)}`;
      return `${t("Đầu kỳ", "Entry")} · ${band} ${replay.market.quoteSymbol}`;
    }
    if (isWeightNormalized && allocationWeightKeys.has(inp.key)) {
      const effComputedKey = `eff${inp.key.charAt(0).toUpperCase()}${inp.key.slice(1)}`;
      const computedEffVal = evaluated.computed[effComputedKey];
      const effPct =
        typeof computedEffVal === "number" && Number.isFinite(computedEffVal)
          ? Math.max(0, computedEffVal)
          : (Math.max(0, val) / allocationWeightSum) * 100;
      return t(
        `≈ ${effPct.toFixed(1)}% thực tế`,
        `≈ ${effPct.toFixed(1)}% effective`
      );
    }
    if (
      /range/i.test(inp.key) &&
      !/time[\s_-]*in[\s_-]*range/i.test(inp.key) &&
      inp.unit === "%" &&
      marketCtx.spotPrice > 0
    ) {
      if (/lower|min/i.test(inp.key)) {
        const low = marketCtx.spotPrice * Math.max(0.05, 1 - Math.abs(val) / 100);
        return `Pa = ${formatDisplayValue(low, "price")}`;
      }
      if (/upper|max/i.test(inp.key)) {
        const high = marketCtx.spotPrice * (1 + Math.abs(val) / 100);
        return `Pb = ${formatDisplayValue(high, "price")}`;
      }
      const low = marketCtx.spotPrice * Math.max(0.05, 1 - Math.abs(val) / 100);
      const high = marketCtx.spotPrice * (1 + Math.abs(val) / 100);
      return `${formatDisplayValue(low, "price")} – ${formatDisplayValue(high, "price")}`;
    }
    if (
      /goldShareOfHedge|paxgShareOfHedge/i.test(inp.key) &&
      inp.unit === "%"
    ) {
      const paxgTarget =
        evaluated.computed.balGoldCapitalUsd ??
        evaluated.computed.paxgTargetUsd ??
        evaluated.computed.goldAfterUsd ??
        null;
      const totalGoldPct =
        evaluated.computed.balGoldWeightPct ??
        (typeof paxgTarget === "number" &&
        Number.isFinite(paxgTarget) &&
        activeCapitalVal !== null &&
        activeCapitalVal > 0
          ? (paxgTarget / activeCapitalVal) * 100
          : null);
      if (typeof paxgTarget === "number" && Number.isFinite(paxgTarget)) {
        if (typeof totalGoldPct === "number" && Number.isFinite(totalGoldPct)) {
          return t(
            `≈ ${Math.round(totalGoldPct)}% tổng vốn (${formatGenUiValue(paxgTarget, "usd")})`,
            `≈ ${Math.round(totalGoldPct)}% of total (${formatGenUiValue(paxgTarget, "usd")})`
          );
        }
        return `≈ ${formatGenUiValue(paxgTarget, "usd")}`;
      }
      return null;
    }
    if (
      /(?:usdc|cushion|hedge|shield|gold|paxg)/i.test(inp.key) &&
      !/share/i.test(inp.key) &&
      inp.unit === "%" &&
      activeCapitalVal !== null &&
      activeCapitalVal > 0
    ) {
      return `≈ ${formatGenUiValue((activeCapitalVal * val) / 100, "usd")}`;
    }
    return null;
  };

  const renderWidget = (
    entry: (typeof nonAlertWidgets)[number],
    keyPrefix: string,
    idx: number
  ) => {
    const { widget, origIdx } = entry;
    const specWidget = spec.widgets[origIdx];

    if (widget.type === "kpi-grid") {
      const count = widget.items.length;
      const kpiGridCols =
        count <= 1
          ? "grid-cols-1"
          : count === 2
            ? "grid-cols-2"
            : count === 3
              ? "grid-cols-1 @[460px]:grid-cols-3"
              : count === 4
                ? "grid-cols-2 @[520px]:grid-cols-4"
                : count === 5
                  ? "grid-cols-2 @[680px]:grid-cols-5"
                  : "grid-cols-2 @[460px]:grid-cols-3";
      return (
        <div
          key={`${keyPrefix}_kpi_${origIdx}_${idx}`}
          className="shrink-0 border-b border-border bg-surface-1"
        >
          <div className={`grid ${kpiGridCols} divide-y divide-border @[460px]:divide-y-0 @[460px]:divide-x`}>
            {widget.items.map((kpi, kIdx) => {
              const isHero = kIdx === 0;
              const isTrailingOrphanIn2Col =
                count === 5 && kIdx === count - 1;
              const formattedKpi =
                kpi.format === "price"
                  ? formatDisplayValue(kpi.value, "price")
                  : kpi.formatted;
              const displayLabel = localizeGenUiInlineLabel(kpi.label, locale);
              const specItem =
                specWidget?.type === "kpi-grid"
                  ? specWidget.items[kIdx]
                  : undefined;
              const kpiTarget: PinnedGenUiTarget = {
                id: `kpi:${origIdx}:${kIdx}`,
                kind: "kpi-item",
                widgetIndex: origIdx,
                itemIndex: kIdx,
                label: displayLabel,
                shortTypeLabel: t("Thẻ KPI", "KPI Card"),
                formula: specItem?.formula,
                currentValueText: formattedKpi,
                contextSnippet: buildCompactContextSnippet({
                  widgetIndex: origIdx,
                  itemIndex: kIdx,
                  item: specItem ?? { label: kpi.label },
                  currentValue: formattedKpi,
                }),
              };
              const orphanSpanClass = isTrailingOrphanIn2Col
                ? "col-span-2 @[720px]:col-span-1"
                : "";
              const isThisKpiPatched = Boolean(
                sanitizedInspect?.lastPatchedNotice?.targetId === kpiTarget.id &&
                  sanitizedInspect?.updatingTargetId !== kpiTarget.id
              );
              const showMath = mode === "expanded" && !sanitizedInspect?.inspectMode && !!specItem?.formula;
              const kpiBlockInspect: GenUiInspectProps | undefined =
                isThisKpiPatched && sanitizedInspect
                  ? { ...sanitizedInspect, lastPatchedNotice: null }
                  : sanitizedInspect;
              return (
                <InspectableGenUiBlock
                  key={`${kpi.label}_${kIdx}`}
                  target={kpiTarget}
                  inspect={kpiBlockInspect}
                  isVi={isVi}
                  className={`flex min-w-0 ${orphanSpanClass}`.trim()}
                >
                  <div
                    className={`relative flex w-full min-w-0 flex-col justify-between px-3.5 py-1.5 ${orphanSpanClass} ${
                      isThisKpiPatched
                        ? "bg-up/[0.04] ring-1 ring-inset ring-up/45"
                        : ""
                    }`.trim()}
                  >
                    {showMath && <button type="button" data-testid={`kpi-math-${origIdx}-${kIdx}`} aria-haspopup="dialog"
                      aria-label={t("Xem phép tính", "Show your math") + " · " + displayLabel}
                      className="absolute inset-0 z-[1] rounded-sm hover:bg-accent/5 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-accent"
                      onClick={() => setInsight({ widget: origIdx, item: kIdx })} />}
                    <div className="flex flex-wrap items-start justify-between gap-x-1.5 gap-y-0.5">
                      <div className="min-w-0 flex-1 line-clamp-2 break-words text-[11px] leading-snug font-medium text-[var(--ink-muted)]">
                        {displayLabel}
                      </div>
                      {showMath && <span aria-hidden className="font-mono text-[10px] text-accent/80">ƒx</span>}
                      {isThisKpiPatched && (
                        <span
                          data-testid="genui-inspect-patched-pill"
                          role="status"
                          className="inline-flex shrink-0 items-center gap-0.5 rounded-[3px] border border-up/45 bg-up/10 px-1.5 py-0.5 text-[9.5px] leading-none font-medium text-up"
                        >
                          <Check className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                          <span>
                            {sanitizedInspect?.lastPatchedNotice?.summary ||
                              t("Đã cập nhật", "Updated")}
                          </span>
                        </span>
                      )}
                    </div>
                    <div
                      className={`mt-0.5 break-words font-mono leading-tight font-semibold tabular-nums ${
                        isHero ? "text-base @[560px]:text-lg" : "text-sm"
                      } ${toneTextClass(kpi.tone)}`}
                    >
                      {formattedKpi}
                    </div>
                    {kpi.subtitle && (
                      <div className="mt-0.5 line-clamp-2 break-words text-[10.5px] leading-snug text-[var(--ink-muted)]">
                        {kpi.subtitle}
                      </div>
                    )}
                  </div>
                </InspectableGenUiBlock>
              );
            })}
          </div>
        </div>
      );
    }

    if (widget.type === "gauge") {
      const displayLabel = localizeGenUiInlineLabel(widget.label, locale);
      const currentValText =
        widget.format === "price"
          ? formatDisplayValue(widget.value, "price")
          : widget.formatted;
      const gaugeTarget: PinnedGenUiTarget = {
        id: `widget:${origIdx}`,
        kind: "gauge",
        widgetIndex: origIdx,
        label: displayLabel,
        shortTypeLabel: t("Thước đo", "Gauge"),
        formula:
          specWidget?.type === "gauge" ? specWidget.valueFormula : undefined,
        currentValueText: currentValText,
        contextSnippet: buildWidgetContextSnippet(specWidget),
      };
      return (
        <InspectableGenUiBlock
          key={`${keyPrefix}_gauge_${origIdx}_${idx}`}
          target={gaugeTarget}
          inspect={sanitizedInspect}
          isVi={isVi}
          className="shrink-0"
        >
          <div className="shrink-0 border-b border-border px-3.5 py-1.5">
            <GaugeWidgetView gauge={widget} compact />
          </div>
        </InspectableGenUiBlock>
      );
    }

    if (widget.type === "chart") {
      const displayTitle = localizeGenUiInlineLabel(widget.title, locale);
      const chartTarget: PinnedGenUiTarget = {
        id: `widget:${origIdx}`,
        kind: "chart",
        widgetIndex: origIdx,
        label: displayTitle,
        shortTypeLabel: t("Biểu đồ", "Chart"),
        currentValueText: `${formatDisplayValue(widget.xMin, widget.xFormat)}..${formatDisplayValue(widget.xMax, widget.xFormat)}`,
        contextSnippet: buildWidgetContextSnippet(specWidget),
      };
      return (
        <InspectableGenUiBlock
          key={`${keyPrefix}_chart_${origIdx}_${idx}`}
          target={chartTarget}
          inspect={sanitizedInspect}
          isVi={isVi}
          className="h-full min-w-0"
        >
          <ExpandedChartWidgetView
            chart={widget}
            rangeBounds={rangeBounds}
            rangePctBounds={rangePctBounds}
          />
        </InspectableGenUiBlock>
      );
    }

    if (widget.type === "scenario-table") {
      const displayTitle = localizeGenUiInlineLabel(widget.title, locale);
      const tableTarget: PinnedGenUiTarget = {
        id: `widget:${origIdx}`,
        kind: "scenario-table",
        widgetIndex: origIdx,
        label: displayTitle,
        shortTypeLabel: t("Bảng sốc giá", "Shock Table"),
        currentValueText: `${widget.rows.length}×${widget.columns.length}`,
        contextSnippet: buildWidgetContextSnippet(specWidget),
      };
      return (
        <InspectableGenUiBlock
          key={`${keyPrefix}_table_${origIdx}_${idx}`}
          target={tableTarget}
          inspect={sanitizedInspect}
          isVi={isVi}
          className="w-full min-w-0 shrink-0"
        >
          <ScenarioTableView table={widget} compact={false} />
        </InspectableGenUiBlock>
      );
    }

    if (widget.type === "breakdown") {
      const breakdownTarget: PinnedGenUiTarget = {
        id: `widget:${origIdx}`,
        kind: "breakdown",
        widgetIndex: origIdx,
        label: widget.title,
        shortTypeLabel: t("Phân bổ vốn", "Breakdown"),
        currentValueText: `${widget.items.length} ${t("mục", "items")}`,
        contextSnippet: buildWidgetContextSnippet(specWidget),
      };
      return (
        <InspectableGenUiBlock
          key={`${keyPrefix}_breakdown_${origIdx}_${idx}`}
          target={breakdownTarget}
          inspect={sanitizedInspect}
          isVi={isVi}
          className="h-full min-w-0"
        >
          <BreakdownWidgetView breakdown={widget} compact={false} />
        </InspectableGenUiBlock>
      );
    }

    if (widget.type === "historical-backtest") {
      const backtestTarget: PinnedGenUiTarget = {
        id: `widget:${origIdx}`,
        kind: "historical-backtest",
        widgetIndex: origIdx,
        label: widget.title,
        shortTypeLabel: t("Backtest 90 ngày", "90d Backtest"),
        currentValueText: widget.points.length < 2
          ? unavailableReplay(widget.source, isVi, widget.market)
          : `${formatGenUiValue(widget.netReturnUsd, "usd_signed")} · ${replaySpan(widget.elapsedSeconds, isVi)}`,
        contextSnippet: buildWidgetContextSnippet(specWidget),
      };
      return (
        <InspectableGenUiBlock
          key={`${keyPrefix}_backtest_${origIdx}_${idx}`}
          target={backtestTarget}
          inspect={sanitizedInspect}
          isVi={isVi}
          className="shrink-0"
        >
          <HistoricalBacktestWidgetView backtest={widget} />
        </InspectableGenUiBlock>
      );
    }

    if (widget.type === "strategy-cards") {
      const strategyTarget: PinnedGenUiTarget = {
        id: `widget:${origIdx}`,
        kind: "strategy-cards",
        widgetIndex: origIdx,
        label: widget.title,
        shortTypeLabel: t("Phương án", "Strategies"),
        currentValueText: `${widget.options.length} ${t("gói", "tiers")}`,
        contextSnippet: buildWidgetContextSnippet(specWidget),
      };
      return (
        <InspectableGenUiBlock
          key={`${keyPrefix}_strategies_${origIdx}_${idx}`}
          target={strategyTarget}
          inspect={sanitizedInspect}
          isVi={isVi}
          className="shrink-0"
        >
          <StrategyCardsWidgetView
            widget={widget}
            targetMint={pool?.baseMint}
            onApplyAmountToSwap={onApplyAmountToSwap}
            onOpenExecutionFlow={onOpenExecutionFlow}
          />
        </InspectableGenUiBlock>
      );
    }

    if (widget.type === "holdings-audit") {
      const holdingsTarget: PinnedGenUiTarget = {
        id: `widget:${origIdx}`,
        kind: "holdings-audit",
        widgetIndex: origIdx,
        label: widget.title,
        shortTypeLabel: t("Kiểm toán ví", "Holdings Audit"),
        currentValueText: `${widget.items.length} tokens`,
        contextSnippet: buildWidgetContextSnippet(specWidget),
      };
      return (
        <InspectableGenUiBlock
          key={`${keyPrefix}_holdings_${origIdx}_${idx}`}
          target={holdingsTarget}
          inspect={sanitizedInspect}
          isVi={isVi}
          className="w-full min-w-0 shrink-0"
        >
          <div className="w-full min-w-0 shrink-0 border-b border-border p-3.5">
            <HoldingsAuditWidgetView widget={widget} />
          </div>
        </InspectableGenUiBlock>
      );
    }

    return null;
  };

  const formulaAuditContent = (
    <>
      {spec.mathAudit && (
        <div className="mb-3 space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-border bg-surface-2 px-2.5 py-1.5 text-[11px]">
            <span
              className={`inline-flex items-center gap-1.5 font-semibold ${
                spec.mathAudit.verified ? "text-up" : "text-amber-300"
              }`}
            >
              <ShieldCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              {spec.mathAudit.verified
                ? t("Công thức & kiểm định biên đạt chuẩn", "Formula & Boundary Checks Passed")
                : t("Kiểm định công thức có cảnh báo", "Formula Audit Notices")}
            </span>
            <span className="font-mono tabular-nums text-zinc-300">
              {spec.mathAudit.checksPassed}/{spec.mathAudit.checksTotal}{" "}
              {t("Đạt", "PASS")} ·{" "}
              {spec.mathAudit.boundaryPointsTested.toLocaleString("en-US")}{" "}
              {t("điểm biên", "boundary pts")}
            </span>
          </div>
          <p className="text-[11px] leading-snug text-zinc-400">
            {t("Kiểm tra công thức tại các điểm mẫu. Hãy tự đối chiếu vốn, tài sản và rủi ro trước khi giao dịch.",
              "Formulas tested at sample points. Review capital, assets and risk before trading.")}
          </p>
          {spec.mathAudit.semanticFidelity && (
            <div
              className={`flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border px-2.5 py-1.5 text-[11px] ${
                spec.mathAudit.semanticFidelity.status === "exact"
                  ? "border-up/25 bg-up/[0.06] text-up"
                  : spec.mathAudit.semanticFidelity.status === "mismatch"
                    ? "border-down/35 bg-down/10 text-red-200"
                    : "border-amber-400/35 bg-amber-400/10 text-amber-200"
              }`}
            >
              <span className="font-medium">
                {spec.mathAudit.semanticFidelity.status === "mismatch"
                  ? t("Không khớp đề bài:", "Mismatch:")
                  : t("Khớp ngữ nghĩa đề bài:", "Prompt Semantic Fidelity:")}{" "}
                {spec.mathAudit.semanticFidelity.checksPassed}/
                {spec.mathAudit.semanticFidelity.checksTotal}
              </span>
              {(spec.mathAudit.semanticFidelity.missingProtocols.length > 0 ||
                spec.mathAudit.semanticFidelity.missingParams.length > 0) && (
                <span className="text-[10.5px]">
                  {t("Thiếu:", "Missing:")}{" "}
                  {[
                    ...spec.mathAudit.semanticFidelity.missingProtocols,
                    ...spec.mathAudit.semanticFidelity.missingParams.map((p) =>
                      humanizeSemanticDiagnosticItem(p, locale)
                    ),
                  ].join(", ")}
                </span>
              )}
            </div>
          )}
        </div>
      )}
      <div className="flex items-center justify-between gap-2">
        <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
          {t("Biến thị trường trực tiếp", "Live Market Context")}
        </div>
        <ProvenancePopover sources={provenanceSources} />
      </div>
      <div className="mt-2 flex flex-wrap gap-1.5 text-[11px] tabular-nums">
        {(
          [
            [t("Giá hiện tại", "Spot Price"), "spotPrice", formatDisplayValue(marketCtx.spotPrice, "price")],
            ["TVL", "tvl", formatGenUiValue(marketCtx.tvl, "usd")],
            [t("KL 24h", "24h Volume"), "vol24h", formatGenUiValue(marketCtx.vol24h, "usd")],
            [t("APR cơ sở", "Base APR"), "baseApr", formatGenUiValue(marketCtx.baseApr, "pct")],
            [t("Phí pool", "Pool Fee"), "feeBps", `${marketCtx.feeBps} bps`],
            ["USD/VND", "usdToVnd", marketCtx.usdToVnd.toLocaleString("en-US")],
          ] as const
        ).map(([humanLabel, rawKey, v]) => (
          <span
            key={rawKey}
            title={rawKey}
            className="inline-flex items-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface-2 px-2 py-0.5 text-zinc-200"
          >
            <span className="text-zinc-400">{humanLabel}:</span>
            <span className="font-mono font-medium text-zinc-100">{v}</span>
          </span>
        ))}
      </div>

      {spec.computed && spec.computed.length > 0 && (
        <div className="mt-3">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
            {t("Biến trung gian đã tính", "Computed Variables")} (
            {spec.computed.length})
          </div>
          <div className="mt-1.5 grid grid-cols-1 gap-1.5 text-[11px] @3xl:grid-cols-2">
            {spec.computed.map((c) => {
              const humanLabel = humanizeFormulaVariableName(
                c.key,
                c.label,
                locale
              );
              return (
                <div
                  key={c.key}
                  className="flex flex-col gap-1 rounded-[var(--radius-control)] border border-border bg-surface-2 px-2.5 py-2"
                >
                  <div className="flex items-baseline justify-between gap-2">
                    <div className="min-w-0 truncate" title={c.key}>
                      <span className="font-sans font-semibold text-zinc-100">
                        {humanLabel}
                      </span>
                      <span className="ml-1.5 font-mono text-[10px] text-zinc-500">
                        {c.key}
                      </span>
                    </div>
                    <span className="shrink-0 font-mono tabular-nums font-semibold text-zinc-100">
                      {formatInspectorNumber(evaluated.computed[c.key])}
                    </span>
                  </div>
                  <code className="block whitespace-pre-wrap break-words font-mono text-[10.5px] leading-relaxed text-zinc-300">
                    = {c.formula}
                  </code>
                </div>
              );
            })}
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

      {domainWarnings.length > 0 && (
        <div className="mt-3 rounded-[var(--radius-control)] border border-amber-400/30 bg-amber-400/[0.08] p-2 font-mono text-[11px] text-amber-200">
          <div className="mb-1 font-sans text-[10.5px] font-semibold text-amber-300">
            {t("Cảnh báo miền tính toán:", "Math domain warning:")}
          </div>
          {domainWarnings.map((warn, i) => (
            <div key={i}>{warn}</div>
          ))}
        </div>
      )}
    </>
  );

  // Semantic Visual Hierarchy (Hearted Design #2):
  // 1) Interactive strategy/holdings cards -> 2) Hero Visual Row (Charts paired 65%/35% with Breakdown) -> 3) Full-width Shock Matrix Tables at bottom
  const topCardWidgets = dataWidgets.filter(
    (entry) =>
      entry.widget.type === "strategy-cards" ||
      entry.widget.type === "holdings-audit"
  );
  const chartWidgets = dataWidgets.filter(
    (entry) => entry.widget.type === "chart"
  );
  const backtestWidgets = dataWidgets.filter(
    (entry) => entry.widget.type === "historical-backtest"
  );
  const breakdownWidgets = dataWidgets.filter(
    (entry) => entry.widget.type === "breakdown"
  );
  const tableWidgets = dataWidgets.filter(
    (entry) => entry.widget.type === "scenario-table"
  );

  const primaryHeroChart = chartWidgets[0] ?? null;
  const remainingCharts = chartWidgets.slice(1);
  const pairedBreakdown = primaryHeroChart ? (breakdownWidgets[0] ?? null) : null;
  const remainingBreakdowns = pairedBreakdown
    ? breakdownWidgets.slice(1)
    : breakdownWidgets;
  const firstBacktestIdx = dataWidgets.findIndex(
    (entry) => entry.widget.type === "historical-backtest"
  );
  const firstChartIdx = dataWidgets.findIndex(
    (entry) => entry.widget.type === "chart"
  );
  const firstTableIdx = dataWidgets.findIndex(
    (entry) => entry.widget.type === "scenario-table"
  );
  const showBacktestAsHero =
    firstBacktestIdx >= 0 &&
    (firstChartIdx < 0 || firstBacktestIdx < firstChartIdx);
  const showBacktestBeforeTable =
    !showBacktestAsHero &&
    firstBacktestIdx >= 0 &&
    (firstTableIdx < 0 || firstBacktestIdx < firstTableIdx || !primaryHeroChart);

  return (
    <div className="@container relative flex min-h-full w-full flex-col bg-surface-1 @[520px]:h-full">
      <div className="grid min-h-0 flex-1 grid-cols-1 @[520px]:h-full @[520px]:grid-cols-[232px_minmax(0,1fr)] @[520px]:grid-rows-[minmax(0,1fr)] @[520px]:overflow-hidden @3xl:grid-cols-[264px_minmax(0,1fr)] @5xl:grid-cols-[272px_minmax(0,1fr)]">
        {/* LEFT RAIL: Edge-to-Edge Flat Hairline Parameter Rail (Hearted Design #2) */}
        <aside className="order-first flex min-w-0 flex-col border-b border-border bg-surface-1 @[520px]:order-1 @[520px]:border-b-0 @[520px]:min-h-0 @[520px]:border-r @[520px]:border-t-0 @[520px]:overflow-y-auto daneon-scroll">
          <div className="sticky top-0 z-10 flex h-[34px] shrink-0 items-center justify-between gap-1.5 border-b border-border bg-surface-1 px-3">
            <button type="button" data-testid="mobile-strategy-inputs"
              onClick={() => setMobileInputsOpen(open => !open)} aria-expanded={mobileInputsOpen}
              className="flex h-full flex-1 items-center gap-2 text-xs font-medium text-zinc-200 @[520px]:hidden">
              <SlidersHorizontal className="size-3.5 text-accent" />
              {t("Chỉnh thông số", "Edit parameters")}
              <ChevronDown className={`size-3.5 transition-transform ${mobileInputsOpen ? "rotate-180" : ""}`} />
            </button>
            <div className="hidden min-w-0 items-center gap-1.5 whitespace-nowrap text-[10.5px] font-semibold uppercase tracking-wider text-[var(--ink-muted)] @[520px]:flex">
              <SlidersHorizontal
                className="h-3 w-3 shrink-0 text-zinc-400"
                aria-hidden="true"
              />
              <span className="truncate">
                {t("Thông số", "Parameters")} · {coreInputs.length + advancedInputs.length}
              </span>
            </div>
            <div className="nodrag nopan flex items-center gap-1">
              <UiTooltip content={t("Công thức toán", "Formulas")}>
                <button
                  type="button"
                  data-testid="formula-audit-toggle-btn"
                  aria-expanded={formulaAuditOpen}
                  onClick={() => setFormulaAuditOpen((v) => !v)}
                  aria-label={t("Công thức toán", "Formulas")}
                  className={`relative flex h-5 w-5 items-center justify-center rounded-[3px] border transition-colors ${
                    formulaAuditOpen
                      ? "border-zinc-600 bg-surface-3 text-zinc-100"
                      : "border-transparent text-zinc-400 hover:border-border hover:bg-surface-2 hover:text-zinc-100"
                  }`}
                >
                  <Code2 className="h-3 w-3" aria-hidden="true" />
                  {evaluated.formulaErrors.length > 0 && (
                    <span className="absolute -right-0.5 -top-0.5 h-1.5 w-1.5 rounded-full bg-down" />
                  )}
                </button>
              </UiTooltip>
              {onResetValues && (
                <UiTooltip content={t("Đặt lại mặc định", "Reset defaults")}>
                  <button
                    type="button"
                    onClick={onResetValues}
                    aria-label={t("Đặt lại", "Reset")}
                    className="inline-flex h-5 items-center gap-1 rounded-[3px] px-1 text-[10.5px] text-zinc-400 transition-colors hover:bg-surface-2 hover:text-zinc-100"
                  >
                    <RotateCcw className="h-3 w-3" aria-hidden="true" />
                    <span className="hidden @3xl:inline">
                      {t("Đặt lại", "Reset")}
                    </span>
                  </button>
                </UiTooltip>
              )}
            </div>
          </div>

          {isWeightNormalized && (
            <div
              role="status"
              data-testid="genui-weight-norm-notice"
              className="flex shrink-0 items-start gap-1.5 border-b border-border border-l-2 border-l-amber-400/70 bg-surface-2/80 px-3 py-1.5 text-[10.5px] leading-snug text-zinc-300"
            >
              <AlertTriangle
                className="mt-0.5 h-3 w-3 shrink-0 text-amber-400"
                aria-hidden="true"
              />
              <span>
                {t(
                  `Tổng tỷ trọng ${formattedWeightSum}% → chuẩn hóa về 100%`,
                  `Weights sum to ${formattedWeightSum}% → auto-normalized to 100%`
                )}
              </span>
            </div>
          )}

          <div className={`${mobileInputsOpen ? "block" : "hidden"} max-h-[44dvh] overflow-y-auto @[520px]:contents`}>
            <div className="flex flex-col">
              {coreInputs.map((inp) => {
                const curVal = evaluated.values[inp.key] ?? inp.defaultValue;
                const inputTarget: PinnedGenUiTarget = {
                  id: `input:${inp.key}`,
                  kind: "input",
                  inputKey: inp.key,
                  label: inp.label,
                  shortTypeLabel: t("Thanh trượt", "Parameter"),
                  currentValueText: formatInputReadout(curVal, inp.unit),
                  contextSnippet: buildCompactContextSnippet({
                    key: inp.key,
                    label: inp.label,
                    kind: inp.kind,
                    min: inp.min,
                    max: inp.max,
                    step: inp.step,
                    defaultValue: inp.defaultValue,
                    currentValue: curVal,
                    unit: inp.unit,
                    tier: inp.tier ?? "core",
                  }),
                };
                return (
                  <InspectableGenUiBlock
                    key={inp.key}
                    target={inputTarget}
                    inspect={sanitizedInspect}
                    isVi={isVi}
                  >
                    <GenUiInputControl
                      input={inp}
                      value={curVal}
                      compact={false}
                      helperText={getInputHelperText(inp, curVal)}
                      onChange={(val) => onChangeValue(inp.key, val)}
                    />
                  </InspectableGenUiBlock>
                );
              })}
            </div>

            {advancedInputs.length > 0 && (
              <details
                key={specDisclosureKey}
                ref={advancedDetailsRef}
                data-testid="genui-advanced-inputs-details"
                className={`daneon-disclosure border-b border-border ${
                  coreInputs.length > 0 ? "border-t" : ""
                }`}
              >
                <summary
                  data-testid="genui-advanced-inputs-toggle"
                  className="nodrag nopan px-3 py-2 text-[11px] font-medium text-zinc-400 transition-colors hover:bg-surface-2/60 hover:text-zinc-200"
                >
                  <span>
                    {t(
                      `Nâng cao (${advancedInputs.length})`,
                      `Advanced (${advancedInputs.length})`
                    )}
                  </span>
                </summary>
                <div className="flex flex-col border-t border-border/60 bg-surface-0/35">
                  {advancedInputs.map((inp) => {
                    const curVal = evaluated.values[inp.key] ?? inp.defaultValue;
                    const inputTarget: PinnedGenUiTarget = {
                      id: `input:${inp.key}`,
                      kind: "input",
                      inputKey: inp.key,
                      label: inp.label,
                      shortTypeLabel: t("Thanh trượt", "Parameter"),
                      currentValueText: formatInputReadout(curVal, inp.unit),
                      contextSnippet: buildCompactContextSnippet({
                        key: inp.key,
                        label: inp.label,
                        kind: inp.kind,
                        min: inp.min,
                        max: inp.max,
                        step: inp.step,
                        defaultValue: inp.defaultValue,
                        currentValue: curVal,
                        unit: inp.unit,
                        tier: inp.tier ?? "advanced",
                      }),
                    };
                    return (
                      <InspectableGenUiBlock
                        key={inp.key}
                        target={inputTarget}
                        inspect={sanitizedInspect}
                        isVi={isVi}
                      >
                        <GenUiInputControl
                          input={inp}
                          value={curVal}
                          compact={false}
                          helperText={getInputHelperText(inp, curVal)}
                          onChange={(val) => onChangeValue(inp.key, val)}
                        />
                      </InspectableGenUiBlock>
                    );
                  })}
                </div>
              </details>
            )}

          </div>

          {formulaAuditOpen && (
            <div className="border-t border-border bg-surface-0 p-3 text-xs @[520px]:hidden">
              {formulaAuditContent}
            </div>
          )}
        </aside>

        {/* RIGHT QUANT CANVAS (Stage 1 Analysis + optional Docked Footer, OR Stage 2 Embedded Workflow Runner) */}
        {rightContentOverride ? (
          <div className="@container order-1 flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden @[520px]:order-2 @[520px]:h-full">
            {rightContentOverride}
          </div>
        ) : (
          <div className="order-1 flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden @[520px]:order-2 @[520px]:h-full">
            <div className="@container flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden overflow-y-auto pb-16 daneon-scroll">
              {spec.mathAudit?.semanticFidelity?.status === "mismatch" && (
                <div
                  role="status"
                  data-testid="semantic-mismatch-banner"
                  className="flex shrink-0 items-start gap-2 border-b border-border border-l-2 border-l-down bg-down/[0.08] px-3.5 py-2 text-[11px] leading-snug text-zinc-200"
                >
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-down" aria-hidden="true" />
                  <div className="min-w-0 flex-1">
                    <span className="font-medium text-red-200">
                      {t(
                        "Chiến lược chưa khớp đủ tất cả yêu cầu trong câu hỏi của bạn",
                        "Strategy does not fully match every constraint in your prompt"
                      )}
                    </span>
                    {(spec.mathAudit.semanticFidelity.missingProtocols.length > 0 ||
                      spec.mathAudit.semanticFidelity.missingParams.length > 0) && (
                      <span className="ml-1.5 text-[10.5px] text-zinc-300">
                        ({t("Thiếu:", "Missing:")}{" "}
                        {[
                          ...spec.mathAudit.semanticFidelity.missingProtocols,
                          ...spec.mathAudit.semanticFidelity.missingParams.map((p) =>
                            humanizeSemanticDiagnosticItem(p, locale)
                          ),
                        ].join(", ")}
                        )
                      </span>
                    )}
                  </div>
                </div>
              )}
              {domainWarnings.length > 0 && (
                <div
                  role="status"
                  data-testid="genui-domain-warnings-banner"
                  title={domainWarnings.join(" · ")}
                  className="flex shrink-0 items-center gap-2 border-b border-border border-l-2 border-l-amber-400/70 bg-amber-400/[0.06] px-3.5 py-1.5 text-[11px] leading-snug text-amber-200/90"
                >
                  <AlertTriangle
                    className="h-3.5 w-3.5 shrink-0 text-amber-400"
                    aria-hidden="true"
                  />
                  <span className="min-w-0 flex-1 truncate">
                    <span className="font-medium text-amber-200">
                      {t("Cảnh báo miền tính toán:", "Math domain warning:")}
                    </span>{" "}
                    <span className="font-mono text-[10.5px] text-amber-200/85">
                      {domainWarnings.join(" · ")}
                    </span>
                  </span>
                </div>
              )}
              {activeAlerts.length > 0 && (
                <div className="flex shrink-0 flex-col">
                  {activeAlerts.slice(0, 5).map(({ widget: alert, origIdx }) => {
                    const alertTarget: PinnedGenUiTarget = {
                      id: `widget:${origIdx}`,
                      kind: "alert",
                      widgetIndex: origIdx,
                      label: stripLeadingAlertGlyph(alert.title),
                      shortTypeLabel: t("Cảnh báo", "Alert"),
                      currentValueText: alert.metricFormatted,
                      contextSnippet: buildWidgetContextSnippet(
                        spec.widgets[origIdx]
                      ),
                    };
                    return (
                      <InspectableGenUiBlock
                        key={`${alert.title}_${origIdx}`}
                        target={alertTarget}
                        inspect={sanitizedInspect}
                        isVi={isVi}
                        className="shrink-0"
                      >
                        <AlertBanner alert={alert} compact={false} />
                      </InspectableGenUiBlock>
                    );
                  })}
                </div>
              )}

              {showBacktestAsHero && (
                <>
                  {backtestWidgets.map((widget, idx) => renderWidget(widget, "backtest_hero", idx))}
                  <button type="button" data-testid="backtest-scenario-toggle"
                    aria-expanded={showBacktestScenario}
                    onClick={() => setShowBacktestScenario(open => !open)}
                    className="flex w-full shrink-0 items-center justify-between gap-2 border-y border-border bg-surface-2/50 px-3.5 py-3 text-left text-xs font-medium text-zinc-200 hover:bg-surface-2">
                    {t("Kịch bản giả định theo thông số", "What-if scenario · slider assumptions")}
                    <ChevronDown className={`size-3.5 ${showBacktestScenario ? "rotate-180" : ""}`} />
                  </button>
                </>
              )}

              {(!showBacktestAsHero || showBacktestScenario) && (
                <>
                  {!sanitizedInspect?.inspectMode && <StrategyInsights spec={spec} pool={pool} evaluated={evaluated}
                    market={marketCtx} priceEvidence={priceEvidence} target={insight} select={setInsight} />}
                  {/* Band 1: Balanced Full-Width Hairline KPI Strip */}
                  {kpiWidgets.map((widget, idx) => renderWidget(widget, "kpi", idx))}

                  {gaugeWidgets.map((widget, idx) => renderWidget(widget, "gauge", idx))}

                  {/* Interactive Flagship Cards (3-Strategy Cards / Holdings Audit) */}
                  {topCardWidgets.map((widget, idx) =>
                    renderWidget(widget, "topcard", idx)
                  )}

                  {/* Band 2: Hero Visual Row — Payoff Chart (65%) paired with Capital Split (35%) */}
                  {primaryHeroChart && pairedBreakdown ? (
                    <div className="grid shrink-0 grid-cols-1 divide-y divide-border border-b border-border @[640px]:grid-cols-[minmax(0,1.65fr)_minmax(240px,1fr)] @[640px]:divide-x @[640px]:divide-y-0">
                      <div className="min-w-0">
                        {renderWidget(primaryHeroChart, "hero_chart", 0)}
                      </div>
                      <div className="min-w-0">
                        {renderWidget(pairedBreakdown, "hero_split", 0)}
                      </div>
                    </div>
                  ) : primaryHeroChart ? (
                    <div className="shrink-0 border-b border-border">
                      {renderWidget(primaryHeroChart, "hero_chart", 0)}
                    </div>
                  ) : null}

                  {remainingCharts.map((widget, idx) => (
                    <div key={`chart_extra_${idx}`} className="shrink-0 border-b border-border">
                      {renderWidget(widget, "chart_extra", idx)}
                    </div>
                  ))}

                  {/* Respect explicit backtest-first spec ordering (e.g. 90d Backtest specs) while keeping Shock Matrix first on standard payoff specs */}
                  {showBacktestAsHero ? (
                    tableWidgets.map((widget, idx) =>
                      renderWidget(widget, "table", idx)
                    )
                  ) : showBacktestBeforeTable ? (
                    <>
                      {backtestWidgets.map((widget, idx) =>
                        renderWidget(widget, "backtest", idx)
                      )}
                      {tableWidgets.map((widget, idx) =>
                        renderWidget(widget, "table", idx)
                      )}
                    </>
                  ) : (
                    <>
                      {tableWidgets.map((widget, idx) =>
                        renderWidget(widget, "table", idx)
                      )}
                      {backtestWidgets.map((widget, idx) =>
                        renderWidget(widget, "backtest", idx)
                      )}
                    </>
                  )}

                  {/* Any Remaining Capital Breakdowns */}
                  {remainingBreakdowns.map((widget, idx) => (
                    <div key={`split_extra_${idx}`} className="shrink-0 border-b border-border">
                      {renderWidget(widget, "split_extra", idx)}
                    </div>
                  ))}

                </>
              )}

              {spec.notes && (
                <div className="shrink-0 bg-surface-0/50 px-3.5 py-2.5 text-[11px] leading-snug text-[var(--ink-muted)]">
                  <p className="line-clamp-4">{spec.notes}</p>
                </div>
              )}

              {!historyOnly && modelAssumptionsFootnote && (
                <p
                  data-testid="genui-model-assumptions"
                  className="shrink-0 border-t border-border/60 px-3.5 py-2 text-[11px] leading-relaxed text-zinc-500"
                >
                  {modelAssumptionsFootnote}
                </p>
              )}
            </div>
            {rightFooter && (
              <div className="relative z-10 shrink-0">{rightFooter}</div>
            )}
          </div>
        )}
      </div>

      {/* Inline Formula Audit Overlay (@[520px]+) */}
      {formulaAuditOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={t("Soi công thức toán & biến thị trường sống", "Live Formula Audit & Market Context")}
          onClick={() => setFormulaAuditOpen(false)}
          className="hidden @[520px]:absolute @[520px]:inset-0 @[520px]:z-30 @[520px]:flex @[520px]:items-center @[520px]:justify-center @[520px]:rounded-[var(--radius-panel)] @[520px]:bg-surface-0/85 @[520px]:p-3 @[520px]:backdrop-blur-sm"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-[88%] w-full max-w-2xl flex-col overflow-hidden rounded-[var(--radius-panel)] border border-border bg-surface-1 shadow-2xl"
          >
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-surface-1 px-4 py-2.5">
              <div className="flex min-w-0 items-center gap-2 text-xs font-semibold text-zinc-100">
                <Code2 className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
                <span className="truncate">
                  {t(
                    "Soi công thức toán & biến thị trường sống",
                    "Live Formula Audit & Market Context"
                  )}
                </span>
                <span
                  className={`shrink-0 rounded-[var(--radius-control)] px-2 py-0.5 font-mono text-[11px] ${
                    evaluated.formulaErrors.length === 0
                      ? "bg-up/15 text-up"
                      : "bg-amber-400/15 text-amber-300"
                  }`}
                >
                  {evaluated.formulaErrors.length === 0
                    ? t("Không có lỗi tính toán ở giá trị hiện tại", "No calculation errors at current inputs")
                    : `${evaluated.formulaErrors.length} ${t("cảnh báo", "warnings")}`}
                </span>
              </div>
              <button
                type="button"
                data-testid="formula-audit-close-btn"
                onClick={() => setFormulaAuditOpen(false)}
                className="nodrag nopan flex h-6 w-6 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-border bg-surface-2 text-zinc-400 hover:border-border-focus hover:text-zinc-100"
                aria-label={t("Đóng", "Close")}
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-4 daneon-scroll">
              {formulaAuditContent}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default DynamicGenUiRenderer;
