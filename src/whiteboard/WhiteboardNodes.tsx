"use client";

import { memo, useCallback, useEffect, useMemo, useState } from "react";
import {
  Handle,
  Position,
  useViewportStore,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Calculator,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Coins,
  Flame,
  GitBranch,
  Info,
  Maximize2,
  Minimize2,
  PieChart,
  Route,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import type { CrossTabIntelResponse } from "@/app/api/terminal/cross-intel/route";
import type {
  MultiCompareItem,
  MultiCompareResponse,
} from "@/app/api/terminal/compare/route";
import { DynamicGenUiRenderer } from "@/components/genui/DynamicGenUiRenderer";
import {
  CrossTabIntelNodeContent,
  buildCrossIntelQuery,
  fetchCrossIntelCached,
  getCachedCrossIntel,
  isCachedCrossIntelFresh,
} from "@/components/terminal/CrossTabIntelNodeContent";
import { ExpandedPoolNodeContent } from "@/components/terminal/ExpandedPoolNodeContent";
import {
  MultiCompareNodeContent,
  buildMultiCompareQuery,
  fetchMultiCompareCached,
  getCachedMultiCompare,
  isCachedMultiCompareFresh,
} from "@/components/terminal/MultiCompareNodeContent";
import { computeRsi14 } from "@/lib/commands";
import {
  formatSignedPct,
  formatSignedUsd,
  formatTokenPrice,
  formatUsdCompact,
} from "@/lib/format";
import {
  buildGenUiMarketContext,
  buildLeverageLpCashflowFallbackSpec,
  evaluateGenUiApp,
  type EvaluatedAlertWidget,
  type EvaluatedBreakdownWidget,
  type EvaluatedGaugeWidget,
  type GenUiAppSpec,
  type GenUiColor,
  type GenUiInputSpec,
  type GenUiTone,
} from "@/lib/genui-engine";
import { NODE_KIND_LABELS_I18N, useLanguage } from "@/lib/i18n";
import {
  computeBasketBacktest,
  computeExecutionQuality,
  computeLpSimulation,
  computeShockwave,
} from "@/lib/quant";
import type { SolanaInjectedProvider } from "@/lib/solana-wallet-client";
import type { OhlcvCandle, SolanaPool } from "@/lib/types";
import type { TerminalCandle } from "@/terminal/types";
import {
  NODE_KIND_META,
  createDefaultCustomCalcConfig,
  evaluateCustomCalc,
} from "./layout";
import type {
  CustomCalcConfig,
  CustomCalcSlider,
  WhiteboardNodeItem,
  WhiteboardNodeKind,
} from "./types";

export interface WhiteboardFlowNodeData extends Record<string, unknown> {
  item: WhiteboardNodeItem;
  pool: SolanaPool | null;
  isSelected: boolean;
  canDelete: boolean;
  onToggleCollapse: (nodeId: string) => void;
  onBranch: (nodeId: string) => void;
  onDelete: (nodeId: string) => void;
  onSelect: (nodeId: string) => void;
  onToggleExpand?: (nodeId: string) => void;
  onFocusNode?: (nodeId: string) => void;
  onEvolveGenUi?: (nodeId: string) => void;
  onExpandChart?: (nodeId: string) => void;
  onExpandGenUi?: (nodeId: string) => void;
  onUpdateCustomCalc?: (
    nodeId: string,
    key: "varA" | "varB" | "varC",
    value: number
  ) => void;
  onUpdateGenUiValue?: (nodeId: string, key: string, value: number) => void;
  onResetGenUiValues?: (nodeId: string) => void;
  walletAddress?: string | null;
  walletProvider?: SolanaInjectedProvider | null;
  onOpenWalletConnect?: () => void;
  isWatchlisted?: boolean;
  onToggleWatchlist?: (pool: SolanaPool) => void;
  onSelectRelatedPool?: (poolAddress: string, name?: string) => void;
  onSelectMarketCoin?: (symbol: string) => void;
  onInspectWalletAddress?: (address: string) => void;
}

export type WhiteboardFlowNode = Node<WhiteboardFlowNodeData, "daneonNode">;

type KpiTone = "neutral" | "positive" | "negative" | "warning" | "info";

interface PreviewKpi {
  label: string;
  value: string;
  tone: KpiTone;
}

interface NodePreviewSummary {
  primaryPill: string;
  primaryTone: KpiTone;
  kpis: [PreviewKpi, PreviewKpi, PreviewKpi];
}

interface MiniCandleCacheEntry {
  candles: TerminalCandle[];
  expiresAt: number;
}

const miniCandleCache = new Map<string, MiniCandleCacheEntry>();
const MINI_CACHE_TTL_MS = 30_000;

const NODE_CHROME_THEME: Record<
  WhiteboardNodeKind,
  {
    border: string;
    selectedBorder: string;
    glow: string;
    topBar: string;
    handleBorder: string;
  }
> = {
  "pool-root": {
    border: "border-[1.5px] border-sky-400/55 hover:border-sky-400/80",
    selectedBorder: "border-[1.5px] border-sky-400 ring-2 ring-sky-400/35",
    glow: "shadow-[0_0_28px_rgba(56,189,248,0.16)]",
    topBar: "bg-sky-400/80",
    handleBorder: "!border-sky-400/80",
  },
  "genui-app": {
    border: "border-[1.5px] border-violet-400/60 hover:border-violet-400/85",
    selectedBorder: "border-[1.5px] border-violet-400 ring-2 ring-violet-400/35",
    glow: "shadow-[0_0_28px_rgba(167,139,250,0.18)]",
    topBar: "bg-violet-400/80",
    handleBorder: "!border-violet-400/80",
  },
  "custom-calc": {
    border: "border-[1.5px] border-violet-400/60 hover:border-violet-400/85",
    selectedBorder: "border-[1.5px] border-violet-400 ring-2 ring-violet-400/35",
    glow: "shadow-[0_0_28px_rgba(167,139,250,0.18)]",
    topBar: "bg-violet-400/80",
    handleBorder: "!border-violet-400/80",
  },
  "whale-catalyst": {
    border: "border-[1.5px] border-emerald-400/55 hover:border-emerald-400/80",
    selectedBorder: "border-[1.5px] border-emerald-400 ring-2 ring-emerald-400/35",
    glow: "shadow-[0_0_28px_rgba(52,211,153,0.16)]",
    topBar: "bg-emerald-400/80",
    handleBorder: "!border-emerald-400/80",
  },
  "multi-compare": {
    border: "border-[1.5px] border-amber-400/55 hover:border-amber-400/80",
    selectedBorder: "border-[1.5px] border-amber-400 ring-2 ring-amber-400/35",
    glow: "shadow-[0_0_28px_rgba(251,191,36,0.16)]",
    topBar: "bg-amber-400/80",
    handleBorder: "!border-amber-400/80",
  },
  "safety-xray": {
    border: "border-[1.5px] border-rose-400/55 hover:border-rose-400/80",
    selectedBorder: "border-[1.5px] border-rose-400 ring-2 ring-rose-400/35",
    glow: "shadow-[0_0_24px_rgba(251,113,133,0.15)]",
    topBar: "bg-rose-400/80",
    handleBorder: "!border-rose-400/80",
  },
  "jupiter-routing": {
    border: "border-[1.5px] border-teal-400/55 hover:border-teal-400/80",
    selectedBorder: "border-[1.5px] border-teal-400 ring-2 ring-teal-400/35",
    glow: "shadow-[0_0_24px_rgba(45,212,191,0.15)]",
    topBar: "bg-teal-400/80",
    handleBorder: "!border-teal-400/80",
  },
  "clmm-monte-carlo": {
    border: "border-[1.5px] border-indigo-400/55 hover:border-indigo-400/80",
    selectedBorder: "border-[1.5px] border-indigo-400 ring-2 ring-indigo-400/35",
    glow: "shadow-[0_0_24px_rgba(129,140,248,0.15)]",
    topBar: "bg-indigo-400/80",
    handleBorder: "!border-indigo-400/80",
  },
  "rwa-basket": {
    border: "border-[1.5px] border-yellow-400/55 hover:border-yellow-400/80",
    selectedBorder: "border-[1.5px] border-yellow-400 ring-2 ring-yellow-400/35",
    glow: "shadow-[0_0_24px_rgba(250,204,21,0.15)]",
    topBar: "bg-yellow-400/80",
    handleBorder: "!border-yellow-400/80",
  },
  "stress-hedge": {
    border: "border-[1.5px] border-orange-400/55 hover:border-orange-400/80",
    selectedBorder: "border-[1.5px] border-orange-400 ring-2 ring-orange-400/35",
    glow: "shadow-[0_0_24px_rgba(251,146,60,0.15)]",
    topBar: "bg-orange-400/80",
    handleBorder: "!border-orange-400/80",
  },
};

const KIND_VISUALS: Record<
  WhiteboardNodeKind,
  {
    Icon: typeof Coins;
    iconTone: string;
    dotTone: string;
  }
> = {
  "pool-root": {
    Icon: Coins,
    iconTone: "text-sky-400 bg-sky-500/12 border-sky-400/30",
    dotTone: "bg-sky-400",
  },
  "safety-xray": {
    Icon: ShieldCheck,
    iconTone: "text-rose-300 bg-rose-500/12 border-rose-400/30",
    dotTone: "bg-rose-400",
  },
  "jupiter-routing": {
    Icon: Route,
    iconTone: "text-teal-300 bg-teal-500/12 border-teal-400/30",
    dotTone: "bg-teal-400",
  },
  "clmm-monte-carlo": {
    Icon: Activity,
    iconTone: "text-indigo-300 bg-indigo-500/12 border-indigo-400/30",
    dotTone: "bg-indigo-400",
  },
  "rwa-basket": {
    Icon: PieChart,
    iconTone: "text-yellow-300 bg-yellow-500/12 border-yellow-400/30",
    dotTone: "bg-yellow-400",
  },
  "stress-hedge": {
    Icon: Flame,
    iconTone: "text-orange-300 bg-orange-500/12 border-orange-400/30",
    dotTone: "bg-orange-400",
  },
  "custom-calc": {
    Icon: Calculator,
    iconTone: "text-violet-300 bg-violet-500/15 border-violet-400/30",
    dotTone: "bg-violet-400",
  },
  "genui-app": {
    Icon: Sparkles,
    iconTone: "text-violet-300 bg-violet-500/15 border-violet-400/30",
    dotTone: "bg-violet-400",
  },
  "whale-catalyst": {
    Icon: Flame,
    iconTone: "text-emerald-300 bg-emerald-500/12 border-emerald-400/30",
    dotTone: "bg-emerald-400",
  },
  "multi-compare": {
    Icon: BarChart3,
    iconTone: "text-amber-300 bg-amber-500/12 border-amber-400/30",
    dotTone: "bg-amber-400",
  },
};

function toneClass(tone: KpiTone): string {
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

function formatSliderUnit(value: number, unit: CustomCalcSlider["unit"]): string {
  if (unit === "$") {
    return value >= 1000
      ? `$${value.toLocaleString("en-US", { maximumFractionDigits: 0 })}`
      : `$${value.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
  }
  if (unit === "%") return `${value}%`;
  if (unit === "days") return `${value}d`;
  return `${value}x`;
}

function buildDeterministicPreviewCandles(
  pool: SolanaPool,
  horizonDays: number
): OhlcvCandle[] {
  const days = Math.min(Math.max(Math.round(horizonDays), 7), 90);
  const spot = pool.priceUsd > 0 ? pool.priceUsd : 1;
  const clamped24h = Math.min(Math.max(pool.priceChange24h, -25), 35);
  const impliedStart = spot / Math.max(1 + (clamped24h / 100) * 1.4, 0.35);
  const candles: OhlcvCandle[] = [];

  for (let i = 0; i < days; i += 1) {
    const t = days > 1 ? i / (days - 1) : 1;
    const close = impliedStart + (spot - impliedStart) * t;
    candles.push({
      timestamp: i * 86_400_000,
      dateLabel: `D${i + 1}`,
      open: close,
      high: close * 1.01,
      low: close * 0.99,
      close,
      volume: pool.volume24hUsd,
    });
  }
  return candles;
}

function computeNodePreviewMetrics(
  item: WhiteboardNodeItem,
  pool: SolanaPool | null,
  t: (vi: string, en: string) => string
): NodePreviewSummary {
  if (item.kind === "genui-app") {
    const spec = item.genUiApp ?? buildLeverageLpCashflowFallbackSpec(pool);
    const evaluated = evaluateGenUiApp(
      spec,
      item.genUiValues,
      buildGenUiMarketContext(pool)
    );
    const k0 = evaluated.summaryKpis[0];
    const k1 = evaluated.summaryKpis[1];
    const k2 = evaluated.summaryKpis[2];
    const pill = evaluated.primaryPill;
    return {
      primaryPill: pill ? `${pill.label}: ${pill.value}` : spec.badge,
      primaryTone: pill?.tone ?? "info",
      kpis: [
        {
          label: k0?.label ?? t("Ứng dụng", "App"),
          value: k0?.formatted ?? spec.badge,
          tone: k0?.tone ?? "info",
        },
        {
          label: k1?.label ?? t("Biến", "Inputs"),
          value: k1?.formatted ?? String(spec.inputs.length),
          tone: k1?.tone ?? "neutral",
        },
        {
          label: k2?.label ?? t("Khối", "Widgets"),
          value: k2?.formatted ?? String(spec.widgets.length),
          tone: k2?.tone ?? "neutral",
        },
      ],
    };
  }

  if (item.kind === "custom-calc") {
    const cfg =
      item.customCalc ?? createDefaultCustomCalcConfig("goal-seek-lp", pool);
    const evaluated = evaluateCustomCalc(cfg, pool);
    return {
      primaryPill: evaluated.primaryPill,
      primaryTone: "info",
      kpis: evaluated.kpis,
    };
  }

  if (!pool) {
    return {
      primaryPill: formatUsdCompact(item.params.capitalUsd),
      primaryTone: "neutral",
      kpis: [
        {
          label: t("Vốn", "Capital"),
          value: formatUsdCompact(item.params.capitalUsd),
          tone: "neutral",
        },
        {
          label: t("Kỳ hạn", "Horizon"),
          value: `${item.params.horizonDays}d`,
          tone: "info",
        },
        {
          label: t("Trạng thái", "Status"),
          value: t("Đang đồng bộ", "Syncing"),
          tone: "neutral",
        },
      ],
    };
  }

  const { params } = item;

  switch (item.kind) {
    case "pool-root": {
      const changeTone: KpiTone =
        pool.priceChange24h >= 0 ? "positive" : "negative";
      return {
        primaryPill: `${formatTokenPrice(pool.priceUsd)} ${formatSignedPct(pool.priceChange24h)}`,
        primaryTone: changeTone,
        kpis: [
          {
            label: t("Giá", "Spot"),
            value: formatTokenPrice(pool.priceUsd),
            tone: "neutral",
          },
          {
            label: "24h",
            value: formatSignedPct(pool.priceChange24h),
            tone: changeTone,
          },
          { label: "TVL", value: formatUsdCompact(pool.reserveUsd), tone: "info" },
        ],
      };
    }

    case "safety-xray": {
      const totalTrades = pool.buys24h + pool.sells24h;
      const buySharePct =
        totalTrades > 0 ? Math.round((pool.buys24h / totalTrades) * 100) : 50;
      const exec = computeExecutionQuality(pool, params.capitalUsd);
      const healthTone: KpiTone =
        pool.healthScore >= 72
          ? "positive"
          : pool.healthScore >= 48
            ? "warning"
            : "negative";
      return {
        primaryPill: `${pool.healthScore}/100 · ${pool.healthLabel}`,
        primaryTone: healthTone,
        kpis: [
          {
            label: t("Điểm Pool", "Health"),
            value: `${pool.healthScore}/100`,
            tone: healthTone,
          },
          {
            label: t("Lực mua", "Buy Flow"),
            value: `${buySharePct}%`,
            tone: buySharePct >= 50 ? "positive" : "warning",
          },
          {
            label: t("Lệnh 1%", "1% Safe"),
            value: formatUsdCompact(exec.maxSafeOrder1PctUsd),
            tone: "neutral",
          },
        ],
      };
    }

    case "jupiter-routing": {
      const exec = computeExecutionQuality(pool, params.capitalUsd);
      const slipTone: KpiTone =
        exec.estimatedSlippagePct < 0.85
          ? "positive"
          : exec.estimatedSlippagePct < 2.5
            ? "warning"
            : "negative";
      return {
        primaryPill: `${exec.estimatedSlippagePct.toFixed(2)}% ${t("trượt giá", "impact")}`,
        primaryTone: slipTone,
        kpis: [
          {
            label: t("Trượt giá", "Est. Impact"),
            value: `${exec.estimatedSlippagePct.toFixed(2)}%`,
            tone: slipTone,
          },
          {
            label: t("Trần 1%", "1% Cap"),
            value: formatUsdCompact(exec.maxSafeOrder1PctUsd),
            tone: "neutral",
          },
          {
            label: t("Chia lệnh", "Splits"),
            value: `${exec.recommendedSplits}x · ${formatUsdCompact(params.capitalUsd)}`,
            tone: exec.recommendedSplits === 1 ? "info" : "warning",
          },
        ],
      };
    }

    case "clmm-monte-carlo": {
      const lp = computeLpSimulation({
        pool,
        candles: [],
        capitalUsd: params.capitalUsd,
        rangeMinPct: params.rangeMinPct,
        rangeMaxPct: params.rangeMaxPct,
      });
      const netTone: KpiTone =
        lp.net30dExpectedUsd >= 0 ? "positive" : "negative";
      return {
        primaryPill: `${lp.estFeeApr.toFixed(1)}% APR · ${lp.capitalEfficiency.toFixed(1)}x`,
        primaryTone: "positive",
        kpis: [
          {
            label: t("Khung giá", "Range"),
            value: `${params.rangeMinPct}%/+${params.rangeMaxPct}%`,
            tone: "info",
          },
          {
            label: t("Phí APR", "Fee APR"),
            value: `${lp.estFeeApr.toFixed(1)}%`,
            tone: "positive",
          },
          {
            label: t("Lãi 30N", "30d Net"),
            value: formatSignedUsd(lp.net30dExpectedUsd),
            tone: netTone,
          },
        ],
      };
    }

    case "rwa-basket": {
      const activeWeightPct = Math.max(
        0,
        100 - params.goldWeightPct - params.usdcWeightPct
      );
      const previewCandles = buildDeterministicPreviewCandles(
        pool,
        params.horizonDays
      );
      const basket = computeBasketBacktest({
        candles: previewCandles,
        activeWeightPct,
        goldWeightPct: params.goldWeightPct,
        usdcWeightPct: params.usdcWeightPct,
      });
      const alphaTone: KpiTone =
        basket.alphaPct >= 0 ? "positive" : "negative";
      return {
        primaryPill: `${activeWeightPct}/${params.goldWeightPct}/${params.usdcWeightPct} ${t("Tỷ trọng", "Mix")}`,
        primaryTone: "info",
        kpis: [
          {
            label: t("Lõi/Vàng/USD", "Core/Au/USD"),
            value: `${activeWeightPct}/${params.goldWeightPct}/${params.usdcWeightPct}`,
            tone: "info",
          },
          {
            label: t("Vốn", "Capital"),
            value: formatUsdCompact(params.capitalUsd),
            tone: "neutral",
          },
          {
            label: "Alpha",
            value: formatSignedPct(basket.alphaPct),
            tone: alphaTone,
          },
        ],
      };
    }

    case "stress-hedge": {
      const shock = computeShockwave({
        pool,
        capitalUsd: params.capitalUsd,
        shockPct: params.shockPct,
        hedgeShiftPct: params.hedgeShiftPct,
        rangeMinPct: params.rangeMinPct,
        rangeMaxPct: params.rangeMaxPct,
      });
      return {
        primaryPill: `${t("Cứu lỗ", "Saved")} +${formatUsdCompact(shock.drawdownSavedUsd)}`,
        primaryTone: shock.drawdownSavedUsd > 0 ? "positive" : "neutral",
        kpis: [
          {
            label: t("Sốc SOL", "SOL Shock"),
            value: formatSignedPct(params.shockPct),
            tone: params.shockPct < 0 ? "negative" : "positive",
          },
          {
            label: t("Không khiên", "Unhedged"),
            value: formatSignedUsd(shock.unhedgedPnlUsd),
            tone: shock.unhedgedPnlUsd < 0 ? "negative" : "positive",
          },
          {
            label: `${t("Khiên", "Shield")} ${params.hedgeShiftPct}%`,
            value: `+${formatUsdCompact(shock.drawdownSavedUsd)}`,
            tone: "positive",
          },
        ],
      };
    }

    case "whale-catalyst": {
      const targetSym =
        item.whaleConfig?.symbol?.toUpperCase() || pool.baseSymbol;
      return {
        primaryPill: `${targetSym} · Top 3`,
        primaryTone: "positive",
        kpis: [
          {
            label: t("Cặp", "Pair"),
            value: `${targetSym}/${pool.quoteSymbol}`,
            tone: "info",
          },
          {
            label: t("Giá", "Price"),
            value: formatTokenPrice(pool.priceUsd),
            tone: "neutral",
          },
          {
            label: "24h",
            value: formatSignedPct(pool.priceChange24h),
            tone: pool.priceChange24h >= 0 ? "positive" : "negative",
          },
        ],
      };
    }

    case "multi-compare": {
      const syms = item.compareConfig?.symbols ?? [];
      const presetLabel =
        item.compareConfig?.preset === "ai-meme"
          ? "AI Meme"
          : item.compareConfig?.preset === "rwa"
            ? "RWA"
            : syms.length > 0
              ? syms.slice(0, 3).join(" · ")
              : "Top 3";
      return {
        primaryPill: presetLabel,
        primaryTone: "info",
        kpis: [
          {
            label: t("Nhóm", "Scope"),
            value: presetLabel,
            tone: "info",
          },
          {
            label: t("Biểu đồ", "Charts"),
            value: "3 × 15m",
            tone: "positive",
          },
          {
            label: t("Chỉ báo", "Metrics"),
            value: "RSI-14",
            tone: "neutral",
          },
        ],
      };
    }
  }
}

function AgentReasoningStrip({ reasoning }: { reasoning?: string }) {
  if (!reasoning || reasoning.trim().length === 0) return null;
  const isRisk =
    /delegate|risk|thin|slippage|high|sập|nguy|cảnh báo|warning/i.test(
      reasoning
    );
  return (
    <div
      title={reasoning}
      className={`flex items-center gap-1.5 border-b border-white/[0.05] px-3 py-1 ${
        isRisk
          ? "bg-amber-500/[0.06] text-amber-200/90"
          : "bg-sky-500/[0.045] text-sky-200/90"
      }`}
    >
      <Sparkles
        className={`h-2.5 w-2.5 shrink-0 ${
          isRisk ? "text-amber-400" : "text-sky-400"
        }`}
      />
      <span className="truncate text-[10px] font-medium leading-tight">
        {reasoning}
      </span>
    </div>
  );
}

const GENUI_BAR_BG: Record<GenUiColor, string> = {
  sky: "bg-sky-400",
  emerald: "bg-emerald-400",
  rose: "bg-rose-400",
  amber: "bg-amber-400",
  violet: "bg-violet-400",
};

function lodToneClass(tone: GenUiTone): string {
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

function gaugeBarClass(tone: GenUiTone): string {
  switch (tone) {
    case "positive":
      return "bg-emerald-400";
    case "negative":
      return "bg-rose-400";
    case "warning":
      return "bg-amber-400";
    case "info":
      return "bg-sky-400";
    default:
      return "bg-violet-400";
  }
}

function formatCompactCount(count: number): string {
  if (!Number.isFinite(count) || count <= 0) return "0";
  if (count >= 1_000_000) {
    return `${(count / 1_000_000).toLocaleString("en-US", { maximumFractionDigits: 1 })}M`;
  }
  if (count >= 1_000) {
    return `${(count / 1_000).toLocaleString("en-US", { maximumFractionDigits: 1 })}K`;
  }
  return Math.round(count).toLocaleString("en-US");
}

function shortenWalletAddress(addr: string): string {
  if (!addr || addr.length < 10) return addr || "—";
  return `${addr.slice(0, 4)}…${addr.slice(-4)}`;
}

function formatGenUiInputChipValue(
  value: number,
  input: GenUiInputSpec,
  t: (vi: string, en: string) => string
): string {
  if (input.kind === "toggle") {
    return value ? t("Bật", "On") : t("Tắt", "Off");
  }
  const abs = Math.abs(value);
  const unit = input.unit?.trim() ?? "";
  if (unit === "$" || unit.toUpperCase() === "USD") {
    const sign = value < 0 ? "-" : "";
    if (abs >= 1_000_000) {
      return `${sign}$${(abs / 1_000_000).toLocaleString("en-US", { maximumFractionDigits: 1 })}M`;
    }
    if (abs >= 10_000) {
      return `${sign}$${(abs / 1_000).toLocaleString("en-US", { maximumFractionDigits: 1 })}K`;
    }
    return `${sign}$${abs.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
  }
  if (unit === "₫" || unit.toUpperCase() === "VND") {
    const sign = value < 0 ? "-" : "";
    if (abs >= 1_000_000_000) {
      return `${sign}${(abs / 1_000_000_000).toLocaleString("en-US", { maximumFractionDigits: 1 })}B ₫`;
    }
    if (abs >= 1_000_000) {
      return `${sign}${(abs / 1_000_000).toLocaleString("en-US", { maximumFractionDigits: 1 })}M ₫`;
    }
    return `${sign}${Math.round(abs).toLocaleString("en-US")} ₫`;
  }
  if (unit === "%") {
    return `${value.toLocaleString("en-US", { maximumFractionDigits: 1 })}%`;
  }
  const formatted =
    abs >= 1_000_000
      ? `${(value / 1_000_000).toLocaleString("en-US", { maximumFractionDigits: 1 })}M`
      : value.toLocaleString("en-US", { maximumFractionDigits: 2 });
  return unit ? `${formatted}${unit.startsWith("/") || unit.length <= 2 ? unit : ` ${unit}`}` : formatted;
}

/**
 * Shared 15m live 48-candle loader hook backed by `miniCandleCache` (React 19 ESLint clean).
 * Used by `PoolOverviewCard` to compute real 15m [low, high] range position & Wilder RSI-14.
 */
function usePoolMiniCandles(poolAddress: string): TerminalCandle[] {
  const cacheKey = `${poolAddress}::15m`;
  const [candlesByKey, setCandlesByKey] = useState<
    Record<string, TerminalCandle[]>
  >({});

  useEffect(() => {
    if (!poolAddress) return;
    const cached = miniCandleCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return;
    }
    const controller = new AbortController();
    const load = async () => {
      try {
        const res = await fetch(
          `/api/terminal/candles?pool=${encodeURIComponent(poolAddress)}&tf=15m&limit=48`,
          { signal: controller.signal }
        );
        if (!res.ok) return;
        const json = (await res.json()) as { candles?: TerminalCandle[] };
        const list = (Array.isArray(json.candles) ? json.candles : [])
          .filter(
            (c) =>
              Number.isFinite(c.open) &&
              Number.isFinite(c.high) &&
              Number.isFinite(c.low) &&
              Number.isFinite(c.close) &&
              c.close > 0
          )
          .slice(-48);
        if (list.length > 0) {
          miniCandleCache.set(cacheKey, {
            candles: list,
            expiresAt: Date.now() + MINI_CACHE_TTL_MS,
          });
          setCandlesByKey((prev) => ({ ...prev, [cacheKey]: list }));
        }
      } catch (err) {
        if ((err as { name?: string })?.name === "AbortError") return;
      }
    };
    void load();
    return () => controller.abort();
  }, [poolAddress, cacheKey]);

  return useMemo(() => {
    if (candlesByKey[cacheKey]) return candlesByKey[cacheKey];
    const cached = miniCandleCache.get(cacheKey);
    return cached ? cached.candles : [];
  }, [candlesByKey, cacheKey]);
}

/**
 * Shared Cross-Intel overview loader (reads module cache synchronously, dedupes in-flight fetches).
 */
function useCrossIntelOverview(
  enabled: boolean,
  poolAddress?: string,
  mint?: string,
  symbol?: string
): CrossTabIntelResponse | null {
  const cacheKey = useMemo(
    () => buildCrossIntelQuery({ poolAddress, mint, symbol }),
    [poolAddress, mint, symbol]
  );
  const [fetchedByKey, setFetchedByKey] = useState<
    Record<string, CrossTabIntelResponse>
  >({});

  useEffect(() => {
    if (!enabled || !cacheKey) return;
    if (isCachedCrossIntelFresh(cacheKey)) return;

    let cancelled = false;
    const load = async () => {
      try {
        const json = await fetchCrossIntelCached({ poolAddress, mint, symbol });
        if (!cancelled && json) {
          setFetchedByKey((prev) => ({ ...prev, [cacheKey]: json }));
        }
      } catch {
        // Overview degrades gracefully while retrying on next focus/expand
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [enabled, cacheKey, poolAddress, mint, symbol]);

  return useMemo(() => {
    if (!enabled || !cacheKey) return null;
    return fetchedByKey[cacheKey] ?? getCachedCrossIntel(cacheKey);
  }, [enabled, cacheKey, fetchedByKey]);
}

/**
 * Shared Multi-Compare overview loader (reads module cache synchronously, dedupes in-flight fetches).
 */
function useMultiCompareOverview(
  enabled: boolean,
  symbols?: string[],
  preset?: "ai-meme" | "rwa" | "top"
): MultiCompareResponse | null {
  const symbolsKey = symbols && symbols.length > 0 ? symbols.join(",") : "";
  const cacheKey = useMemo(() => {
    const list = symbolsKey ? symbolsKey.split(",") : undefined;
    return buildMultiCompareQuery({ symbols: list, preset });
  }, [symbolsKey, preset]);

  const [fetchedByKey, setFetchedByKey] = useState<
    Record<string, MultiCompareResponse>
  >({});

  useEffect(() => {
    if (!enabled || !cacheKey) return;
    if (isCachedMultiCompareFresh(cacheKey)) return;

    let cancelled = false;
    const load = async () => {
      try {
        const list = symbolsKey ? symbolsKey.split(",") : undefined;
        const json = await fetchMultiCompareCached({ symbols: list, preset });
        if (!cancelled && json) {
          setFetchedByKey((prev) => ({ ...prev, [cacheKey]: json }));
        }
      } catch {
        // Overview degrades gracefully while retrying on next focus/expand
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [enabled, cacheKey, symbolsKey, preset]);

  return useMemo(() => {
    if (!enabled || !cacheKey) return null;
    return fetchedByKey[cacheKey] ?? getCachedMultiCompare(cacheKey);
  }, [enabled, cacheKey, fetchedByKey]);
}

/**
 * ONE Unified Overview Card for `pool-root` (shared identically by `<50%` LOD & manual `⤡` minimize).
 * High-value actionable Trader Telemetry HUD: Order-Flow Pressure + 15m Range & RSI-14 + Vol/TVL, LP APR, Health/FDV.
 */
function PoolOverviewCard({
  variant,
  nodeId,
  pool,
  livePriceUsd,
  onExpand,
  onBranch,
  onDelete,
}: {
  variant: "compact" | "lod";
  nodeId: string;
  pool: SolanaPool;
  livePriceUsd?: number | null;
  onExpand?: () => void;
  onBranch?: () => void;
  onDelete?: () => void;
}) {
  const { t } = useLanguage();
  const isLod = variant === "lod";
  const candles = usePoolMiniCandles(pool.address);
  const spotPrice = livePriceUsd ?? pool.priceUsd;
  const change24h = pool.priceChange24h ?? 0;

  // Meter 1: 24h Order-Flow Buy/Sell Pressure
  const buys24h = Math.max(0, pool.buys24h ?? 0);
  const sells24h = Math.max(0, pool.sells24h ?? 0);
  const totalTrades = buys24h + sells24h;
  const buyPct = totalTrades > 0 ? Math.round((buys24h / totalTrades) * 100) : 50;
  const sellPct = 100 - buyPct;
  const buyBarWidth = Math.min(96, Math.max(4, buyPct));

  // Meter 2: Live 15m [Low, High] Range Position + Wilder RSI-14
  const rangeStats = useMemo(() => {
    if (candles.length < 2) return null;
    let low = Infinity;
    let high = -Infinity;
    for (const c of candles) {
      if (c.low < low) low = c.low;
      if (c.high > high) high = c.high;
    }
    if (spotPrice > 0) {
      low = Math.min(low, spotPrice);
      high = Math.max(high, spotPrice);
    }
    const span = high - low;
    const posPct =
      span > 0
        ? Math.min(96, Math.max(4, ((spotPrice - low) / span) * 100))
        : 50;
    const rsi14 = computeRsi14(candles.map((c) => c.close));
    return { low, high, posPct, rsi14 };
  }, [candles, spotPrice]);

  const rsiBadgeTone =
    rangeStats?.rsi14 == null
      ? "border-white/[0.1] bg-white/[0.04] text-zinc-300"
      : rangeStats.rsi14 < 30
        ? "border-emerald-400/40 bg-emerald-500/15 text-emerald-300"
        : rangeStats.rsi14 > 70
          ? "border-rose-400/40 bg-rose-500/15 text-rose-300"
          : "border-white/[0.1] bg-white/[0.05] text-zinc-200";

  // Bottom 3 Actionable KPIs
  const volToTvl = pool.reserveUsd > 0 ? pool.volume24hUsd / pool.reserveUsd : 0;
  const healthToneClass =
    pool.healthScore >= 75
      ? "text-emerald-400"
      : pool.healthScore >= 50
        ? "text-amber-300"
        : "text-rose-400";
  const healthSubLine =
    pool.fdvUsd !== null && pool.fdvUsd > 0
      ? `FDV ${formatUsdCompact(pool.fdvUsd)}`
      : pool.isSolPaired
        ? "SOL-LP"
        : pool.healthLabel;

  return (
    <div
      data-lod-overlay={isLod ? "pool-root" : undefined}
      className={
        isLod
          ? "absolute inset-0 z-20 flex flex-col justify-between bg-[#121622] p-8 select-none"
          : "flex flex-col justify-between gap-2.5 bg-[#121622] p-3 select-none"
      }
    >
      {/* Row 1: Header (Logo + Pair + DEX | Crisp White Price + 24h% Badge + Compact Actions) */}
      <div
        onDoubleClick={
          !isLod && onExpand
            ? (e) => {
                e.stopPropagation();
                onExpand();
              }
            : undefined
        }
        className={`flex items-start justify-between ${isLod ? "gap-6" : "gap-2"}`}
      >
        <div className={`flex min-w-0 items-center ${isLod ? "gap-5" : "gap-2.5"}`}>
          {pool.baseImageUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={pool.baseImageUrl}
              alt={pool.baseSymbol}
              referrerPolicy="no-referrer"
              className={`shrink-0 rounded-full border border-white/15 bg-[#0b0e16] object-cover ${
                isLod ? "h-16 w-16 border-2" : "h-8 w-8"
              }`}
            />
          ) : (
            <span
              className={`flex shrink-0 items-center justify-center rounded-full border border-sky-400/35 bg-sky-500/15 font-bold text-sky-200 ${
                isLod ? "h-16 w-16 border-2 text-2xl" : "h-8 w-8 text-xs"
              }`}
            >
              {pool.baseSymbol.slice(0, 2).toUpperCase()}
            </span>
          )}
          <div className="min-w-0">
            <h2
              className={`truncate font-bold tracking-tight text-zinc-50 ${
                isLod ? "text-5xl" : "text-[14px] leading-tight"
              }`}
            >
              {pool.baseSymbol} / {pool.quoteSymbol}
            </h2>
            <div className={isLod ? "mt-2" : "mt-1"}>
              <span
                className={`inline-block rounded-md border border-sky-400/30 bg-sky-500/12 font-semibold text-sky-300 ${
                  isLod ? "rounded-lg px-3 py-0.5 text-xl" : "px-1.5 py-0.2 text-[9.5px]"
                }`}
              >
                {pool.dexName}
              </span>
            </div>
          </div>
        </div>

        <div className={`flex shrink-0 items-start ${isLod ? "flex-col items-end" : "gap-2"}`}>
          <div className="flex flex-col items-end">
            <div
              className={`font-mono font-bold tracking-tight tabular-nums text-zinc-50 ${
                isLod ? "text-6xl" : "text-[15px] leading-tight"
              }`}
            >
              {formatTokenPrice(spotPrice)}
            </div>
            <div
              className={`inline-flex items-center font-mono font-semibold tabular-nums ${
                isLod
                  ? "mt-2 rounded-xl px-3.5 py-1 text-2xl"
                  : "mt-1 rounded px-1.5 py-0.2 text-[10px]"
              } ${
                change24h >= 0
                  ? "border border-emerald-500/30 bg-emerald-500/15 text-emerald-300"
                  : "border border-rose-500/30 bg-rose-500/15 text-rose-300"
              }`}
            >
              {formatSignedPct(change24h)}
              {isLod ? " (24h)" : ""}
            </div>
          </div>

          {!isLod && (
            <div className="nodrag nopan flex shrink-0 items-center gap-0.5">
              {onExpand && (
                <button
                  type="button"
                  title={t("Mở rộng", "Expand")}
                  aria-label={t("Mở rộng", "Expand")}
                  data-expand-chart-node={nodeId}
                  onClick={(e) => {
                    e.stopPropagation();
                    onExpand();
                  }}
                  className="flex h-6 w-6 items-center justify-center rounded-md text-sky-300 transition-colors hover:bg-sky-500/18 hover:text-white"
                >
                  <Maximize2 className="h-3.5 w-3.5" />
                </button>
              )}
              {onBranch && (
                <button
                  type="button"
                  title={t("Tách nhánh", "Branch")}
                  aria-label={t("Tách nhánh", "Branch")}
                  onClick={(e) => {
                    e.stopPropagation();
                    onBranch();
                  }}
                  className="flex h-6 w-6 items-center justify-center rounded-md text-zinc-400 transition-colors hover:bg-sky-500/12 hover:text-sky-300"
                >
                  <GitBranch className="h-3 w-3" />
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
                  className="flex h-6 w-6 items-center justify-center rounded-md text-zinc-500 transition-colors hover:bg-rose-500/12 hover:text-rose-300"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Row 2: Live Trader Telemetry HUD (Order-Flow Pressure + 15m Range & Wilder RSI-14) */}
      <div
        className={`flex w-full flex-col justify-between border border-white/[0.08] bg-[#0b0e16] ${
          isLod
            ? "h-[280px] rounded-2xl px-7 py-6"
            : "h-[112px] rounded-xl px-3 py-2.5"
        }`}
      >
        {/* Meter 1: 24h Buy / Sell Order-Flow Pressure */}
        <div className={`flex flex-col ${isLod ? "gap-3" : "gap-1.5"}`}>
          <div
            className={`flex items-center justify-between gap-2 font-mono tabular-nums ${
              isLod ? "text-2xl" : "text-[10.5px]"
            }`}
          >
            <span className="truncate font-semibold text-emerald-400">
              {t("Mua", "Buy")} {buyPct}% ({formatCompactCount(buys24h)})
            </span>
            <span
              className={`shrink-0 font-sans font-medium uppercase tracking-wider text-zinc-500 ${
                isLod ? "text-lg" : "text-[9px]"
              }`}
            >
              {isLod ? t("Áp lực lệnh 24h", "24h Order Flow") : "24h"}
            </span>
            <span className="truncate font-semibold text-rose-400">
              {t("Bán", "Sell")} {sellPct}% ({formatCompactCount(sells24h)})
            </span>
          </div>
          <div
            className={`flex w-full overflow-hidden rounded-full bg-white/[0.06] ${
              isLod ? "h-5 gap-1" : "h-2 gap-0.5"
            }`}
          >
            <div
              className="h-full rounded-l-full bg-gradient-to-r from-emerald-500 to-emerald-400 transition-[width] duration-300"
              style={{ width: `${buyBarWidth}%` }}
            />
            <div className="h-full flex-1 rounded-r-full bg-gradient-to-r from-rose-400 to-rose-500" />
          </div>
        </div>

        <div className="border-t border-white/[0.06]" />

        {/* Meter 2: 15m Range Position + Live Wilder RSI-14 */}
        <div className={`flex flex-col ${isLod ? "gap-3" : "gap-1.5"}`}>
          <div
            className={`flex items-center justify-between gap-2 font-mono tabular-nums ${
              isLod ? "text-2xl" : "text-[10.5px]"
            }`}
          >
            <span className="truncate text-zinc-400">
              {t("Thấp", "Low")}{" "}
              <span className="font-semibold text-zinc-200">
                {rangeStats ? formatTokenPrice(rangeStats.low) : "—"}
              </span>
            </span>
            <span
              className={`shrink-0 rounded-md border font-semibold ${rsiBadgeTone} ${
                isLod ? "rounded-xl px-3.5 py-0.5 text-xl" : "px-1.5 py-0.2 text-[9.5px]"
              }`}
            >
              RSI{" "}
              {rangeStats?.rsi14 != null ? rangeStats.rsi14.toFixed(1) : "…"}
            </span>
            <span className="truncate text-zinc-400">
              {t("Cao", "High")}{" "}
              <span className="font-semibold text-zinc-200">
                {rangeStats ? formatTokenPrice(rangeStats.high) : "—"}
              </span>
            </span>
          </div>
          <div
            className={`relative w-full rounded-full bg-white/[0.08] ${
              isLod ? "h-4" : "h-1.5"
            }`}
          >
            {rangeStats ? (
              <>
                <div
                  className="h-full rounded-full bg-gradient-to-r from-sky-500/40 via-sky-400/75 to-sky-300"
                  style={{ width: `${rangeStats.posPct}%` }}
                />
                <span
                  className={`absolute top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white ${
                    isLod
                      ? "h-7 w-7 border-[3px] border-sky-300 shadow-[0_0_16px_rgba(56,189,248,0.95)]"
                      : "h-3 w-3 border-2 border-sky-300 shadow-[0_0_8px_rgba(56,189,248,0.9)]"
                  }`}
                  style={{ left: `${rangeStats.posPct}%` }}
                />
              </>
            ) : (
              <div className="h-full w-1/2 animate-pulse rounded-full bg-white/[0.08]" />
            )}
          </div>
        </div>
      </div>

      {/* Row 3: 3 Actionable KPI Tiles (KL/TVL | APR PHÍ LP | SỨC KHỎE) */}
      <div className={`grid grid-cols-3 ${isLod ? "gap-5" : "gap-2"}`}>
        <div
          className={`border border-white/[0.08] bg-[#0b0e16] ${
            isLod ? "rounded-2xl px-5 py-3.5" : "rounded-lg px-2.5 py-1.5"
          }`}
        >
          <div
            className={`truncate font-semibold uppercase tracking-wider text-zinc-400 ${
              isLod ? "text-base" : "text-[9px]"
            }`}
          >
            {t("KL / TVL", "Vol / TVL")}
          </div>
          <div
            className={`truncate font-mono font-bold tabular-nums text-sky-300 ${
              isLod ? "mt-1 text-4xl" : "mt-0.5 text-[12.5px]"
            }`}
          >
            {volToTvl.toFixed(1)}×
          </div>
          <div
            className={`truncate font-mono tabular-nums text-zinc-400 ${
              isLod ? "mt-1 text-lg" : "text-[9px]"
            }`}
          >
            {formatUsdCompact(pool.volume24hUsd)} / {formatUsdCompact(pool.reserveUsd)}
          </div>
        </div>
        <div
          className={`border border-white/[0.08] bg-[#0b0e16] ${
            isLod ? "rounded-2xl px-5 py-3.5" : "rounded-lg px-2.5 py-1.5"
          }`}
        >
          <div
            className={`truncate font-semibold uppercase tracking-wider text-zinc-400 ${
              isLod ? "text-base" : "text-[9px]"
            }`}
          >
            {t("APR Phí LP", "LP Fee APR")}
          </div>
          <div
            className={`truncate font-mono font-bold tabular-nums text-emerald-400 ${
              isLod ? "mt-1 text-4xl" : "mt-0.5 text-[12.5px]"
            }`}
          >
            {Math.round(pool.estimatedBaseApr).toLocaleString("en-US")}%
          </div>
          <div
            className={`truncate font-mono tabular-nums text-zinc-400 ${
              isLod ? "mt-1 text-lg" : "text-[9px]"
            }`}
          >
            {t("Phí", "Fee")} {(pool.feeTierBps / 100).toFixed(2)}%
          </div>
        </div>
        <div
          className={`border border-white/[0.08] bg-[#0b0e16] ${
            isLod ? "rounded-2xl px-5 py-3.5" : "rounded-lg px-2.5 py-1.5"
          }`}
        >
          <div
            className={`truncate font-semibold uppercase tracking-wider text-zinc-400 ${
              isLod ? "text-base" : "text-[9px]"
            }`}
          >
            {t("Sức khỏe", "Health")}
          </div>
          <div
            className={`truncate font-mono font-bold tabular-nums ${healthToneClass} ${
              isLod ? "mt-1 text-4xl" : "mt-0.5 text-[12.5px]"
            }`}
          >
            {pool.healthScore}/100
          </div>
          <div
            className={`truncate font-mono tabular-nums text-zinc-400 ${
              isLod ? "mt-1 text-lg" : "text-[9px]"
            }`}
          >
            {healthSubLine}
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * ONE Unified Overview Card for `genui-app` (shared identically by `<50%` LOD & manual `⤡` minimize).
 * High-value Actionable Risk & Config HUD: Active Alert + Live Gauge/Breakdown + Active Parameter Pills + Top 3 KPIs.
 */
function GenUiOverviewCard({
  variant,
  nodeId,
  title,
  spec,
  values,
  pool,
  onExpand,
  onBranch,
  onDelete,
}: {
  variant: "compact" | "lod";
  nodeId: string;
  title: string;
  spec: GenUiAppSpec;
  values: Record<string, number>;
  pool: SolanaPool | null;
  onExpand?: () => void;
  onBranch?: () => void;
  onDelete?: () => void;
}) {
  const { t } = useLanguage();
  const isLod = variant === "lod";
  const marketCtx = useMemo(() => buildGenUiMarketContext(pool), [pool]);
  const evaluated = useMemo(
    () => evaluateGenUiApp(spec, values, marketCtx),
    [spec, values, marketCtx]
  );

  const activeAlert = evaluated.widgets.find(
    (w): w is EvaluatedAlertWidget => w.type === "alert" && w.active
  );
  const firstGauge = evaluated.widgets.find(
    (w): w is EvaluatedGaugeWidget => w.type === "gauge"
  );
  const firstBreakdown = evaluated.widgets.find(
    (w): w is EvaluatedBreakdownWidget => w.type === "breakdown"
  );
  const topKpis = evaluated.summaryKpis.slice(0, 3);
  const keyInputs = spec.inputs.slice(0, 4);

  const gaugeMarkers = useMemo(() => {
    if (!firstGauge) return null;
    const span = firstGauge.max - firstGauge.min;
    if (span <= 0) return null;
    const toPct = (v?: number) =>
      v !== undefined && v >= firstGauge.min && v <= firstGauge.max
        ? Math.min(98, Math.max(2, ((v - firstGauge.min) / span) * 100))
        : null;
    return {
      warnPct: toPct(firstGauge.warnAt),
      dangerPct: toPct(firstGauge.dangerAt),
    };
  }, [firstGauge]);

  const AlertIcon =
    activeAlert?.severity === "danger"
      ? ShieldAlert
      : activeAlert?.severity === "warning"
        ? AlertTriangle
        : activeAlert?.severity === "ok"
          ? CheckCircle2
          : Info;

  return (
    <div
      data-lod-overlay={isLod ? "genui-app" : undefined}
      className={
        isLod
          ? "absolute inset-0 z-20 flex flex-col justify-between bg-[#121622] p-8 select-none"
          : "flex flex-col justify-between gap-2.5 bg-[#121622] p-3 select-none"
      }
    >
      {/* Row 1: Header (Violet Icon + Title + Badge | Compact Actions) */}
      <div
        onDoubleClick={
          !isLod && onExpand
            ? (e) => {
                e.stopPropagation();
                onExpand();
              }
            : undefined
        }
        className={`flex items-start justify-between ${isLod ? "gap-4" : "gap-2"}`}
      >
        <div className={`flex min-w-0 flex-1 items-center ${isLod ? "gap-4" : "gap-2.5"}`}>
          <span
            className={`flex shrink-0 items-center justify-center border border-violet-400/40 bg-violet-500/18 text-violet-200 ${
              isLod ? "h-14 w-14 rounded-2xl border-2" : "h-8 w-8 rounded-lg"
            }`}
          >
            <Sparkles className={isLod ? "h-7 w-7" : "h-4 w-4"} />
          </span>
          <div className="min-w-0 flex-1">
            <h2
              title={title}
              className={`truncate font-bold tracking-tight text-zinc-50 ${
                isLod ? "text-4xl" : "text-[13px] leading-tight"
              }`}
            >
              {title}
            </h2>
            <div className={`flex items-center gap-1.5 ${isLod ? "mt-2" : "mt-1"}`}>
              <span
                className={`shrink-0 truncate rounded border border-violet-400/35 bg-violet-500/15 font-semibold text-violet-200 ${
                  isLod ? "rounded-lg px-3 py-0.5 text-lg" : "max-w-[140px] px-1.5 py-0.2 text-[9.5px]"
                }`}
              >
                {spec.badge}
              </span>
              {pool && (
                <span
                  className={`truncate font-mono tabular-nums text-zinc-300 ${
                    isLod
                      ? "rounded-lg border border-white/[0.1] bg-[#0b0e16] px-3 py-0.5 text-lg"
                      : "text-[10px] text-zinc-400"
                  }`}
                >
                  {pool.baseSymbol}/{pool.quoteSymbol} {formatTokenPrice(pool.priceUsd)}
                </span>
              )}
            </div>
          </div>
        </div>

        {!isLod && (
          <div className="nodrag nopan flex shrink-0 items-center gap-0.5">
            {onExpand && (
              <button
                type="button"
                title={t("Mở rộng", "Expand")}
                aria-label={t("Mở rộng", "Expand")}
                data-expand-genui-node={nodeId}
                onClick={(e) => {
                  e.stopPropagation();
                  onExpand();
                }}
                className="flex h-6 w-6 items-center justify-center rounded-md text-violet-300 transition-colors hover:bg-violet-500/20 hover:text-white"
              >
                <Maximize2 className="h-3.5 w-3.5" />
              </button>
            )}
            {onBranch && (
              <button
                type="button"
                title={t("Tách nhánh", "Branch")}
                aria-label={t("Tách nhánh", "Branch")}
                onClick={(e) => {
                  e.stopPropagation();
                  onBranch();
                }}
                className="flex h-6 w-6 items-center justify-center rounded-md text-zinc-400 transition-colors hover:bg-violet-500/15 hover:text-violet-200"
              >
                <GitBranch className="h-3 w-3" />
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
                className="flex h-6 w-6 items-center justify-center rounded-md text-zinc-500 transition-colors hover:bg-rose-500/12 hover:text-rose-300"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        )}
      </div>

      {/* Row 2: Actionable Risk & Parameter HUD (Alert + Live Gauge/Breakdown + Active Input Pills) */}
      <div
        className={`flex flex-col justify-between border border-white/[0.08] bg-[#0b0e16] ${
          isLod
            ? "h-[304px] gap-4 rounded-2xl px-6 py-5"
            : "min-h-[120px] gap-2 rounded-xl px-2.5 py-2"
        }`}
      >
        {activeAlert && (
          <div
            className={`flex items-center justify-between gap-2 border ${
              isLod ? "rounded-xl px-4 py-2.5" : "rounded-lg px-2 py-1"
            } ${
              activeAlert.severity === "danger"
                ? "border-rose-500/45 bg-rose-500/15 text-rose-200"
                : activeAlert.severity === "warning"
                  ? "border-amber-500/45 bg-amber-500/15 text-amber-200"
                  : activeAlert.severity === "ok"
                    ? "border-emerald-500/40 bg-emerald-500/12 text-emerald-200"
                    : "border-sky-500/40 bg-sky-500/12 text-sky-200"
            }`}
          >
            <div className="flex min-w-0 items-center gap-1.5">
              <AlertIcon className={isLod ? "h-6 w-6 shrink-0" : "h-3 w-3 shrink-0"} />
              <span className={`truncate font-semibold ${isLod ? "text-xl" : "text-[10px]"}`}>
                {activeAlert.title}
              </span>
            </div>
            {activeAlert.metricFormatted && (
              <span
                className={`shrink-0 rounded bg-black/35 font-mono font-bold tabular-nums ${
                  isLod ? "rounded-lg px-3 py-0.5 text-xl" : "px-1.5 py-0.2 text-[9.5px]"
                }`}
              >
                {activeAlert.metricFormatted}
              </span>
            )}
          </div>
        )}

        {/* Primary Live Gauge OR Breakdown Bar */}
        {firstGauge ? (
          <div className={`flex flex-col ${isLod ? "gap-2.5" : "gap-1"}`}>
            <div
              className={`flex items-center justify-between gap-2 ${
                isLod ? "text-xl" : "text-[10px]"
              }`}
            >
              <span className="truncate font-medium text-zinc-300">
                {firstGauge.label}
              </span>
              <span
                className={`shrink-0 font-mono font-bold tabular-nums ${lodToneClass(firstGauge.tone)}`}
              >
                {firstGauge.formatted}
              </span>
            </div>
            <div
              className={`relative w-full overflow-hidden rounded-full bg-white/[0.08] ${
                isLod ? "h-5" : "h-2"
              }`}
            >
              <div
                className={`h-full rounded-full transition-[width] duration-300 ${gaugeBarClass(firstGauge.tone)}`}
                style={{ width: `${Math.min(100, Math.max(3, firstGauge.pct))}%` }}
              />
              {gaugeMarkers?.warnPct !== null && gaugeMarkers?.warnPct !== undefined && (
                <span
                  className="absolute inset-y-0 w-[2px] bg-amber-300/90"
                  style={{ left: `${gaugeMarkers.warnPct}%` }}
                />
              )}
              {gaugeMarkers?.dangerPct !== null && gaugeMarkers?.dangerPct !== undefined && (
                <span
                  className="absolute inset-y-0 w-[2px] bg-rose-400"
                  style={{ left: `${gaugeMarkers.dangerPct}%` }}
                />
              )}
            </div>
          </div>
        ) : firstBreakdown && firstBreakdown.items.length > 0 ? (
          <div className={`flex flex-col ${isLod ? "gap-2.5" : "gap-1.5"}`}>
            <div
              className={`flex items-center justify-between gap-2 ${
                isLod ? "text-xl" : "text-[10px]"
              }`}
            >
              <span className="truncate font-medium text-zinc-300">
                {firstBreakdown.title}
              </span>
              <span className="shrink-0 font-mono font-semibold tabular-nums text-zinc-200">
                {firstBreakdown.items[0].formatted}
              </span>
            </div>
            <div
              className={`flex w-full overflow-hidden rounded-full bg-white/[0.06] ${
                isLod ? "h-5 gap-1" : "h-2 gap-0.5"
              }`}
            >
              {firstBreakdown.items.map((seg, idx) => (
                <div
                  key={`${seg.label}_${idx}`}
                  className={`h-full ${GENUI_BAR_BG[seg.color] ?? "bg-violet-400"}`}
                  style={{ width: `${Math.max(4, seg.sharePct)}%` }}
                />
              ))}
            </div>
            <div
              className={`flex flex-wrap items-center gap-x-3 gap-y-0.5 ${
                isLod ? "text-base" : "text-[9px]"
              }`}
            >
              {firstBreakdown.items.slice(0, 3).map((seg, idx) => (
                <span
                  key={`${seg.label}_leg_${idx}`}
                  className="inline-flex min-w-0 items-center gap-1 text-zinc-300"
                >
                  <span
                    className={`shrink-0 rounded-full ${GENUI_BAR_BG[seg.color] ?? "bg-violet-400"} ${
                      isLod ? "h-2.5 w-2.5" : "h-1.5 w-1.5"
                    }`}
                  />
                  <span className="truncate">{seg.label}</span>
                  <span className="font-mono font-semibold tabular-nums text-zinc-400">
                    {Math.round(seg.sharePct)}%
                  </span>
                </span>
              ))}
            </div>
          </div>
        ) : (
          <p
            className={`line-clamp-2 text-zinc-400 ${
              isLod ? "text-xl leading-relaxed" : "text-[10.5px] leading-snug"
            }`}
          >
            {spec.subtitle}
          </p>
        )}

        {/* Active Parameter Summary Pills (up to 4 live input values) */}
        {keyInputs.length > 0 && (
          <div className={`grid grid-cols-2 ${isLod ? "gap-3" : "gap-1"}`}>
            {keyInputs.map((inp) => {
              const currentVal = evaluated.values[inp.key] ?? inp.defaultValue;
              return (
                <div
                  key={inp.key}
                  className={`flex items-center justify-between gap-1.5 border border-white/[0.07] bg-[#121622] ${
                    isLod ? "rounded-xl px-4 py-2 text-lg" : "rounded-md px-2 py-0.5 text-[9.5px]"
                  }`}
                >
                  <span className="truncate text-zinc-400">{inp.label}</span>
                  <span className="shrink-0 font-mono font-semibold tabular-nums text-violet-200">
                    {formatGenUiInputChipValue(currentVal, inp, t)}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Row 3: 3 Uniform KPI Tiles */}
      <div className={`grid grid-cols-3 ${isLod ? "gap-5" : "gap-2"}`}>
        {topKpis.map((kpi) => (
          <div
            key={kpi.label}
            className={`border border-white/[0.08] bg-[#0b0e16] ${
              isLod ? "rounded-2xl px-5 py-4" : "rounded-lg px-2.5 py-1.5"
            }`}
          >
            <div
              className={`truncate font-semibold uppercase tracking-wider text-zinc-400 ${
                isLod ? "text-base" : "text-[9px]"
              }`}
            >
              {kpi.label}
            </div>
            <div
              className={`truncate font-mono font-bold tabular-nums ${lodToneClass(kpi.tone)} ${
                isLod ? "mt-1.5 text-4xl" : "mt-0.5 text-[12px]"
              }`}
            >
              {kpi.formatted}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * ONE Unified Overview Card for `whale-catalyst` (Emerald) & `multi-compare` (Amber)
 * shared identically by `<50%` LOD & manual `⤡` minimize.
 * Hydrates directly from shared Cross-Intel / Multi-Compare module caches for real trader telemetry.
 */
function IntelOverviewCard({
  variant,
  nodeId,
  kind,
  title,
  subtitle,
  poolAddress,
  mint,
  symbol,
  compareSymbols,
  comparePreset,
  onExpand,
  onBranch,
  onDelete,
}: {
  variant: "compact" | "lod";
  nodeId: string;
  kind: "whale-catalyst" | "multi-compare";
  title: string;
  subtitle: string;
  poolAddress?: string;
  mint?: string;
  symbol?: string;
  compareSymbols?: string[];
  comparePreset?: "ai-meme" | "rwa" | "top";
  onExpand?: () => void;
  onBranch?: () => void;
  onDelete?: () => void;
}) {
  const { t } = useLanguage();
  const isLod = variant === "lod";
  const isWhale = kind === "whale-catalyst";

  const whaleData = useCrossIntelOverview(isWhale, poolAddress, mint, symbol);
  const compareData = useMultiCompareOverview(
    !isWhale,
    compareSymbols,
    comparePreset
  );

  const compareItems = useMemo<MultiCompareItem[]>(
    () => (compareData?.items ?? []).slice(0, 3),
    [compareData]
  );

  const compareLeaders = useMemo(() => {
    if (compareItems.length === 0) return null;
    let volLeader = compareItems[0];
    let tvlLeader = compareItems[0];
    let minRsiItem: MultiCompareItem | null = null;

    for (const item of compareItems) {
      if (item.pool.volume24hUsd > volLeader.pool.volume24hUsd) {
        volLeader = item;
      }
      if (item.pool.reserveUsd > tvlLeader.pool.reserveUsd) {
        tvlLeader = item;
      }
      if (item.rsi14 !== null) {
        if (!minRsiItem || (minRsiItem.rsi14 ?? Infinity) > item.rsi14) {
          minRsiItem = item;
        }
      }
    }
    return { volLeader, tvlLeader, minRsiItem };
  }, [compareItems]);

  const effectiveSubtitle = useMemo(() => {
    if (isWhale && whaleData) {
      return `${whaleData.baseSymbol}/${whaleData.quoteSymbol} · ${formatTokenPrice(whaleData.priceUsd)} (${formatSignedPct(whaleData.priceChange24h)})`;
    }
    if (!isWhale && compareItems.length > 0) {
      return compareItems.map((i) => i.pool.baseSymbol).join(" · ");
    }
    return subtitle;
  }, [isWhale, whaleData, compareItems, subtitle]);

  const bottomKpis = useMemo<
    Array<{ label: string; value: string; tone: KpiTone }>
  >(() => {
    if (isWhale) {
      const topSpike = whaleData?.spikes[0] ?? null;
      const top10 = whaleData?.tapeSummary.top10HolderPct ?? null;
      const netFlow = whaleData?.tapeSummary.netFlowUsd ?? null;
      return [
        {
          label: t("Dòng ròng", "Net Flow"),
          value: netFlow !== null ? formatSignedUsd(netFlow) : "…",
          tone:
            netFlow === null
              ? "neutral"
              : netFlow >= 0
                ? "positive"
                : "negative",
        },
        {
          label: t("Đột biến #1", "Spike #1"),
          value: topSpike
            ? `${formatSignedPct(topSpike.changePct)} · ${topSpike.volRatio.toFixed(1)}×`
            : whaleData
              ? t("Ổn định", "Calm")
              : "…",
          tone: topSpike
            ? topSpike.direction === "up"
              ? "positive"
              : "negative"
            : "neutral",
        },
        {
          label: t("Top 10 ví", "Top 10 Hold"),
          value: top10 !== null ? `${top10.toFixed(1)}%` : whaleData ? "—" : "…",
          tone:
            top10 === null
              ? "neutral"
              : top10 >= 50
                ? "negative"
                : top10 >= 30
                  ? "warning"
                  : "positive",
        },
      ];
    }

    const volLeader = compareLeaders?.volLeader ?? null;
    const minRsiItem = compareLeaders?.minRsiItem ?? null;
    const tvlLeader = compareLeaders?.tvlLeader ?? null;
    return [
      {
        label: t("Dẫn đầu KL", "Vol Leader"),
        value: volLeader
          ? `${volLeader.pool.baseSymbol} ${formatUsdCompact(volLeader.pool.volume24hUsd)}`
          : "…",
        tone: volLeader ? "positive" : "neutral",
      },
      {
        label: t("RSI thấp nhất", "Lowest RSI"),
        value:
          minRsiItem && minRsiItem.rsi14 !== null
            ? `${minRsiItem.pool.baseSymbol} ${minRsiItem.rsi14.toFixed(1)}`
            : compareData
              ? "—"
              : "…",
        tone:
          minRsiItem?.rsi14 == null
            ? "neutral"
            : minRsiItem.rsi14 <= 30
              ? "positive"
              : minRsiItem.rsi14 >= 70
                ? "negative"
                : "warning",
      },
      {
        label: t("Thanh khoản", "Deepest TVL"),
        value: tvlLeader
          ? `${tvlLeader.pool.baseSymbol} ${formatUsdCompact(tvlLeader.pool.reserveUsd)}`
          : "…",
        tone: tvlLeader ? "info" : "neutral",
      },
    ];
  }, [isWhale, whaleData, compareLeaders, compareData, t]);

  const whaleBuyShare = whaleData
    ? Math.round(whaleData.tapeSummary.buySharePct)
    : 50;
  const whaleBuyBarW = Math.min(96, Math.max(4, whaleBuyShare));
  const whaleNetFlow = whaleData?.tapeSummary.netFlowUsd ?? 0;
  const topWhales = whaleData?.topWhaleBuyers.slice(0, 3) ?? [];

  const skeletonSlots = useMemo(() => {
    if (compareSymbols && compareSymbols.length > 0) {
      return compareSymbols.slice(0, 3);
    }
    return ["—", "—", "—"];
  }, [compareSymbols]);

  return (
    <div
      data-lod-overlay={isLod ? kind : undefined}
      className={
        isLod
          ? "absolute inset-0 z-20 flex flex-col justify-between bg-[#121622] p-8 select-none"
          : "flex flex-col justify-between gap-2.5 bg-[#121622] p-3 select-none"
      }
    >
      {/* Row 1: Category-Colored Icon + Title + Subtitle | Compact Actions */}
      <div
        onDoubleClick={
          !isLod && onExpand
            ? (e) => {
                e.stopPropagation();
                onExpand();
              }
            : undefined
        }
        className={`flex items-start justify-between ${isLod ? "gap-5" : "gap-2"}`}
      >
        <div className={`flex min-w-0 flex-1 items-center ${isLod ? "gap-5" : "gap-2.5"}`}>
          <span
            className={`flex shrink-0 items-center justify-center border ${
              isLod ? "h-16 w-16 rounded-2xl border-2" : "h-8 w-8 rounded-lg"
            } ${
              isWhale
                ? "border-emerald-400/40 bg-emerald-500/15 text-emerald-300"
                : "border-amber-400/40 bg-amber-500/15 text-amber-300"
            }`}
          >
            {isWhale ? (
              <Flame className={isLod ? "h-8 w-8" : "h-4 w-4"} />
            ) : (
              <BarChart3 className={isLod ? "h-8 w-8" : "h-4 w-4"} />
            )}
          </span>
          <div className="min-w-0 flex-1">
            <h2
              title={title}
              className={`truncate font-bold tracking-tight text-zinc-50 ${
                isLod ? "text-5xl" : "text-[13.5px] leading-tight"
              }`}
            >
              {title}
            </h2>
            <div
              className={`truncate font-mono tabular-nums ${
                isLod ? "mt-2 text-2xl text-zinc-400" : "mt-0.5 text-[10px] text-zinc-400"
              }`}
            >
              {effectiveSubtitle}
            </div>
          </div>
        </div>

        {!isLod && (
          <div className="nodrag nopan flex shrink-0 items-center gap-0.5">
            {onExpand && (
              <button
                type="button"
                title={t("Mở rộng", "Expand")}
                aria-label={t("Mở rộng", "Expand")}
                data-expand-whale-node={isWhale ? nodeId : undefined}
                data-expand-compare-node={!isWhale ? nodeId : undefined}
                onClick={(e) => {
                  e.stopPropagation();
                  onExpand();
                }}
                className={`flex h-6 w-6 items-center justify-center rounded-md transition-colors hover:text-white ${
                  isWhale
                    ? "text-emerald-300 hover:bg-emerald-500/18"
                    : "text-amber-300 hover:bg-amber-500/18"
                }`}
              >
                <Maximize2 className="h-3.5 w-3.5" />
              </button>
            )}
            {onBranch && (
              <button
                type="button"
                title={t("Tách nhánh", "Branch")}
                aria-label={t("Tách nhánh", "Branch")}
                onClick={(e) => {
                  e.stopPropagation();
                  onBranch();
                }}
                className="flex h-6 w-6 items-center justify-center rounded-md text-zinc-400 transition-colors hover:bg-white/[0.08] hover:text-zinc-100"
              >
                <GitBranch className="h-3 w-3" />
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
                className="flex h-6 w-6 items-center justify-center rounded-md text-zinc-500 transition-colors hover:bg-rose-500/12 hover:text-rose-300"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        )}
      </div>

      {/* Row 2: Live Whale Top-3 Accumulators HUD OR Real 3-Row Multi-Compare Leaderboard */}
      <div
        className={`flex w-full flex-col justify-between border border-white/[0.08] bg-[#0b0e16] ${
          isLod
            ? "h-[292px] rounded-2xl px-6 py-5"
            : "h-[120px] rounded-xl px-2.5 py-2"
        }`}
      >
        {isWhale ? (
          <>
            {/* Top 3 Whale Buyers Rows */}
            <div className={`flex flex-col ${isLod ? "gap-3" : "gap-1"}`}>
              {whaleData ? (
                topWhales.length > 0 ? (
                  topWhales.map((w) => {
                    const rankTone =
                      w.rank === 1
                        ? "border-emerald-400/40 bg-emerald-500/15 text-emerald-300"
                        : w.rank === 2
                          ? "border-sky-400/40 bg-sky-500/15 text-sky-300"
                          : "border-violet-400/40 bg-violet-500/15 text-violet-300";
                    return (
                      <div
                        key={w.address}
                        className={`flex items-center justify-between gap-2 font-mono tabular-nums ${
                          isLod ? "text-2xl" : "text-[10.5px]"
                        }`}
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <span
                            className={`flex shrink-0 items-center justify-center rounded border font-bold ${rankTone} ${
                              isLod ? "h-8 w-10 rounded-lg text-lg" : "h-4 w-5 text-[9px]"
                            }`}
                          >
                            #{w.rank}
                          </span>
                          <span className="truncate font-semibold text-zinc-100">
                            {shortenWalletAddress(w.address)}
                          </span>
                        </div>
                        <span className="shrink-0 text-zinc-400">
                          {w.buyCount} {t("mua", "B")}
                          {isLod ? ` · ${w.shareOfBuyFlowPct.toFixed(0)}%` : ""}
                        </span>
                        <span
                          className={`shrink-0 font-bold ${
                            w.netUsd >= 0 ? "text-emerald-400" : "text-rose-400"
                          }`}
                        >
                          {formatSignedUsd(w.netUsd)}
                        </span>
                      </div>
                    );
                  })
                ) : (
                  <div
                    className={`flex items-center justify-center text-zinc-400 ${
                      isLod ? "h-36 text-2xl" : "h-14 text-[11px]"
                    }`}
                  >
                    {t(
                      "Chưa có ví cá voi gom ròng đột biến",
                      "No standout net whale accumulators"
                    )}
                  </div>
                )
              ) : (
                [1, 2, 3].map((rank) => (
                  <div
                    key={rank}
                    className={`flex items-center justify-between gap-2 ${
                      isLod ? "h-9" : "h-4"
                    }`}
                  >
                    <div
                      className={`animate-pulse rounded bg-white/[0.06] ${
                        isLod ? "h-6 w-52" : "h-3 w-28"
                      }`}
                    />
                    <div
                      className={`animate-pulse rounded bg-white/[0.05] ${
                        isLod ? "h-6 w-28" : "h-3 w-12"
                      }`}
                    />
                    <div
                      className={`animate-pulse rounded bg-emerald-500/15 ${
                        isLod ? "h-6 w-32" : "h-3 w-16"
                      }`}
                    />
                  </div>
                ))
              )}
            </div>

            {/* Bottom Buy / Sell Net Flow Bar */}
            <div
              className={`flex flex-col border-t border-white/[0.06] ${
                isLod ? "gap-2 pt-3.5" : "gap-1 pt-1.5"
              }`}
            >
              <div
                className={`flex items-center justify-between gap-2 font-mono tabular-nums ${
                  isLod ? "text-xl" : "text-[9.5px]"
                }`}
              >
                <span className="font-semibold text-emerald-300">
                  {t("Mua", "Buy")} {whaleData ? `${whaleBuyShare}%` : "…"}
                </span>
                <span
                  className={`font-semibold ${
                    !whaleData
                      ? "text-zinc-400"
                      : whaleNetFlow >= 0
                        ? "text-emerald-400"
                        : "text-rose-400"
                  }`}
                >
                  {t("Dòng ròng", "Net Flow")}{" "}
                  {whaleData ? formatSignedUsd(whaleNetFlow) : "…"}
                </span>
              </div>
              <div
                className={`flex w-full overflow-hidden rounded-full bg-white/[0.06] ${
                  isLod ? "h-3.5 gap-1" : "h-1.5 gap-0.5"
                }`}
              >
                <div
                  className="h-full rounded-l-full bg-emerald-400 transition-[width] duration-300"
                  style={{ width: `${whaleBuyBarW}%` }}
                />
                <div className="h-full flex-1 rounded-r-full bg-rose-400/85" />
              </div>
            </div>
          </>
        ) : (
          /* Real 3-Row Live Multi-Compare Leaderboard */
          <div className="flex h-full flex-col justify-between">
            {/* Table Header */}
            <div
              className={`grid grid-cols-[1.15fr_1.05fr_0.85fr_0.95fr_0.72fr] items-center border-b border-white/[0.07] font-semibold uppercase tracking-wider text-zinc-500 ${
                isLod ? "pb-2.5 text-lg" : "pb-1 text-[8.5px]"
              }`}
            >
              <span>{t("Mã", "Token")}</span>
              <span className="text-right">{t("Giá", "Price")}</span>
              <span className="text-right">24h</span>
              <span className="text-right">{t("KL 24h", "Vol")}</span>
              <span className="text-right">RSI</span>
            </div>

            {/* 3 Live Token Rows (or Skeletons while hydrating) */}
            <div className={`flex flex-1 flex-col justify-evenly ${isLod ? "pt-1.5" : "pt-0.5"}`}>
              {compareItems.length > 0
                ? compareItems.map((ci, idx) => {
                    const isVolLeader =
                      compareLeaders?.volLeader.pool.address === ci.pool.address;
                    const changeTone =
                      ci.pool.priceChange24h >= 0
                        ? "text-emerald-400"
                        : "text-rose-400";
                    const rsiTone =
                      ci.rsi14 === null
                        ? "text-zinc-500"
                        : ci.rsi14 <= 30
                          ? "text-emerald-400"
                          : ci.rsi14 >= 70
                            ? "text-rose-400"
                            : "text-zinc-200";
                    return (
                      <div
                        key={ci.pool.address}
                        className={`grid grid-cols-[1.15fr_1.05fr_0.85fr_0.95fr_0.72fr] items-center rounded font-mono tabular-nums ${
                          isLod ? "px-2 py-1.5 text-2xl" : "px-1 py-0.5 text-[10px]"
                        } ${isVolLeader ? "bg-emerald-500/[0.08]" : ""}`}
                      >
                        <span className="flex min-w-0 items-center gap-1.5 font-bold text-zinc-50">
                          <span
                            className={`shrink-0 rounded-full ${
                              isVolLeader ? "bg-emerald-400" : "bg-amber-400/70"
                            } ${isLod ? "h-2.5 w-2.5" : "h-1.5 w-1.5"}`}
                          />
                          <span className="truncate">
                            {ci.pool.baseSymbol || `#${idx + 1}`}
                          </span>
                        </span>
                        <span className="truncate text-right text-zinc-100">
                          {formatTokenPrice(ci.pool.priceUsd)}
                        </span>
                        <span className={`truncate text-right font-semibold ${changeTone}`}>
                          {formatSignedPct(ci.pool.priceChange24h)}
                        </span>
                        <span
                          className={`truncate text-right ${
                            isVolLeader
                              ? "font-bold text-emerald-300"
                              : "text-zinc-300"
                          }`}
                        >
                          {formatUsdCompact(ci.pool.volume24hUsd)}
                        </span>
                        <span className={`truncate text-right font-semibold ${rsiTone}`}>
                          {ci.rsi14 !== null ? ci.rsi14.toFixed(1) : "—"}
                        </span>
                      </div>
                    );
                  })
                : skeletonSlots.map((sym, idx) => (
                    <div
                      key={`${sym}_${idx}`}
                      className={`grid grid-cols-[1.15fr_1.05fr_0.85fr_0.95fr_0.72fr] items-center gap-2 font-mono ${
                        isLod ? "px-2 py-1.5 text-2xl" : "px-1 py-0.5 text-[10px]"
                      }`}
                    >
                      <span className="truncate font-bold text-zinc-300">{sym}</span>
                      <span
                        className={`ml-auto animate-pulse rounded bg-white/[0.06] ${
                          isLod ? "h-6 w-24" : "h-2.5 w-12"
                        }`}
                      />
                      <span
                        className={`ml-auto animate-pulse rounded bg-white/[0.05] ${
                          isLod ? "h-6 w-20" : "h-2.5 w-10"
                        }`}
                      />
                      <span
                        className={`ml-auto animate-pulse rounded bg-white/[0.06] ${
                          isLod ? "h-6 w-24" : "h-2.5 w-12"
                        }`}
                      />
                      <span
                        className={`ml-auto animate-pulse rounded bg-white/[0.05] ${
                          isLod ? "h-6 w-14" : "h-2.5 w-7"
                        }`}
                      />
                    </div>
                  ))}
            </div>
          </div>
        )}
      </div>

      {/* Row 3: 3 Uniform Actionable KPI Tiles */}
      <div className={`grid grid-cols-3 ${isLod ? "gap-5" : "gap-2"}`}>
        {bottomKpis.map((kpi) => (
          <div
            key={kpi.label}
            className={`border border-white/[0.08] bg-[#0b0e16] ${
              isLod ? "rounded-2xl px-5 py-4" : "rounded-lg px-2.5 py-1.5"
            }`}
          >
            <div
              className={`truncate font-semibold uppercase tracking-wider text-zinc-400 ${
                isLod ? "text-base" : "text-[9px]"
              }`}
            >
              {kpi.label}
            </div>
            <div
              className={`truncate font-mono font-bold tabular-nums ${toneClass(kpi.tone)} ${
                isLod ? "mt-1.5 text-3xl" : "mt-0.5 text-[11.5px]"
              }`}
            >
              {kpi.value}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function DaneonWhiteboardNodeComponent({ data }: NodeProps<WhiteboardFlowNode>) {
  const { locale, t } = useLanguage();
  // Boolean selector: ONLY re-renders when viewport zoom crosses the 50% semantic LOD threshold!
  const isSimplifiedLod = useViewportStore((s) => s.transform[2] < 0.5);
  const {
    item,
    pool,
    isSelected,
    canDelete,
    onToggleCollapse,
    onBranch,
    onDelete,
    onSelect,
    onToggleExpand,
    onEvolveGenUi,
    onExpandChart,
    onExpandGenUi,
    onUpdateCustomCalc,
    onUpdateGenUiValue,
    onResetGenUiValues,
    walletAddress,
    walletProvider,
    onOpenWalletConnect,
    isWatchlisted,
    onToggleWatchlist,
    onSelectRelatedPool,
    onSelectMarketCoin,
    onInspectWalletAddress,
  } = data;

  const [livePoolTickState, setLivePoolTickState] = useState<{
    address: string;
    priceUsd: number;
    direction: "up" | "down" | "flat";
  } | null>(null);

  const activePoolAddress = pool?.address ?? "";
  const handlePoolLiveTickChange = useCallback(
    (tick: { priceUsd: number; direction: "up" | "down" | "flat" }) => {
      if (!activePoolAddress) return;
      setLivePoolTickState({
        address: activePoolAddress,
        priceUsd: tick.priceUsd,
        direction: tick.direction,
      });
    },
    [activePoolAddress]
  );

  const activePoolLiveTick =
    livePoolTickState && livePoolTickState.address === activePoolAddress
      ? livePoolTickState
      : null;

  const visual = KIND_VISUALS[item.kind];
  const theme = NODE_CHROME_THEME[item.kind];
  const meta = NODE_KIND_META[item.kind];
  const kindLabel =
    NODE_KIND_LABELS_I18N[item.kind]?.[locale] ?? meta.shortLabel;
  const Icon = visual.Icon;

  const triggerPoolExpand = onToggleExpand ?? onExpandChart;
  const triggerGenUiExpand = onToggleExpand ?? onExpandGenUi;

  const preview = useMemo(
    () => computeNodePreviewMetrics(item, pool, t),
    [item, pool, t]
  );

  const customCalcConfig: CustomCalcConfig | null = useMemo(() => {
    if (item.kind !== "custom-calc") return null;
    return item.customCalc ?? createDefaultCustomCalcConfig("goal-seek-lp", pool);
  }, [item.kind, item.customCalc, pool]);

  const customCalcEval = useMemo(() => {
    if (!customCalcConfig) return null;
    return evaluateCustomCalc(customCalcConfig, pool);
  }, [customCalcConfig, pool]);

  const cardChrome = `${isSelected ? theme.selectedBorder : theme.border} ${theme.glow}`;
  const handleClassLeft = `!h-2.5 !w-2.5 !-left-[5px] !rounded-full !border !bg-[#1c2030] ${theme.handleBorder}`;
  const handleClassRight = `!h-2.5 !w-2.5 !-right-[5px] !rounded-full !border !bg-[#1c2030] ${theme.handleBorder}`;
  const expandedHandleLeft = `!h-3 !w-3 !-left-[6px] !rounded-full !border !bg-[#1c2030] ${theme.handleBorder}`;
  const expandedHandleRight = `!h-3 !w-3 !-right-[6px] !rounded-full !border !bg-[#1c2030] ${theme.handleBorder}`;

  const isCollapsed = Boolean(item.collapsed);
  const isExpanded = !isCollapsed && Boolean(item.expanded);
  const widthClass =
    item.kind === "genui-app" ||
    item.kind === "pool-root" ||
    item.kind === "whale-catalyst" ||
    item.kind === "multi-compare"
      ? "w-[420px]"
      : item.kind === "custom-calc"
        ? "w-[292px]"
        : "w-[272px]";

  // =========================================================================
  // 1. COLLAPSED PILL MODE (LEGACY / SECONDARY NODES)
  // =========================================================================
  if (isCollapsed) {
    return (
      <div
        onClick={() => onSelect(item.id)}
        className={`group relative ${widthClass} rounded-xl bg-[#121622] text-zinc-100 transition-[border-color,box-shadow] duration-150 select-none ${cardChrome}`}
      >
        {item.kind !== "pool-root" && (
          <Handle type="target" position={Position.Left} className={handleClassLeft} />
        )}
        <Handle type="source" position={Position.Right} className={handleClassRight} />

        <div className="overflow-hidden rounded-[10.5px]">
          <div className={`h-[2px] w-full ${theme.topBar}`} />
          <div className="flex items-center justify-between gap-2 px-3 py-2.5">
            <div className="flex min-w-0 items-center gap-2">
              {item.kind === "pool-root" && pool?.baseImageUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={pool.baseImageUrl}
                  alt={pool.baseSymbol}
                  loading="lazy"
                  referrerPolicy="no-referrer"
                  className="h-6 w-6 shrink-0 rounded-full border border-white/[0.1] bg-[#0b0e16] object-cover"
                />
              ) : (
                <span
                  className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md border ${visual.iconTone}`}
                >
                  <Icon className="h-3.5 w-3.5" />
                </span>
              )}
              <div className="min-w-0">
                <div className="truncate text-[12px] font-medium text-zinc-100">
                  {item.kind === "pool-root" && pool
                    ? `${pool.baseSymbol} / ${pool.quoteSymbol}`
                    : item.title}
                </div>
                <div className="flex items-center gap-1.5 text-[10px] tabular-nums">
                  {item.branchLabel && (
                    <span className="rounded bg-sky-500/12 px-1 py-0.5 text-[9px] font-medium text-sky-300">
                      {item.branchLabel}
                    </span>
                  )}
                  <span className={toneClass(preview.primaryTone)}>
                    {preview.primaryPill}
                  </span>
                </div>
              </div>
            </div>

            <div className="nodrag nopan flex shrink-0 items-center gap-0.5">
              {item.kind === "pool-root" && triggerPoolExpand && (
                <button
                  type="button"
                  title={t("Mở rộng", "Expand")}
                  aria-label={t("Mở rộng", "Expand")}
                  data-expand-chart-node={item.id}
                  onClick={(e) => {
                    e.stopPropagation();
                    triggerPoolExpand(item.id);
                  }}
                  className="flex h-6 w-6 items-center justify-center rounded-md text-sky-300 transition-colors hover:bg-sky-500/12"
                >
                  <Maximize2 className="h-3 w-3" />
                </button>
              )}
              {item.kind === "genui-app" && triggerGenUiExpand && (
                <button
                  type="button"
                  title={t("Mở rộng", "Expand")}
                  aria-label={t("Mở rộng", "Expand")}
                  data-expand-genui-node={item.id}
                  onClick={(e) => {
                    e.stopPropagation();
                    triggerGenUiExpand(item.id);
                  }}
                  className="flex h-6 w-6 items-center justify-center rounded-md text-violet-300 transition-colors hover:bg-violet-500/15"
                >
                  <Maximize2 className="h-3 w-3" />
                </button>
              )}
              {(item.kind === "whale-catalyst" || item.kind === "multi-compare") &&
                onToggleExpand && (
                  <button
                    type="button"
                    title={t("Mở rộng", "Expand")}
                    aria-label={t("Mở rộng", "Expand")}
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleExpand(item.id);
                    }}
                    className={`flex h-6 w-6 items-center justify-center rounded-md transition-colors ${
                      item.kind === "whale-catalyst"
                        ? "text-emerald-300 hover:bg-emerald-500/15"
                        : "text-amber-300 hover:bg-amber-500/15"
                    }`}
                  >
                    <Maximize2 className="h-3 w-3" />
                  </button>
                )}
              <button
                type="button"
                title={t("Tách nhánh", "Branch")}
                aria-label={t("Tách nhánh", "Branch")}
                onClick={(e) => {
                  e.stopPropagation();
                  onBranch(item.id);
                }}
                className="flex h-6 w-6 items-center justify-center rounded-md text-zinc-400 transition-colors hover:bg-white/[0.06] hover:text-sky-300"
              >
                <GitBranch className="h-3 w-3" />
              </button>
              <button
                type="button"
                title={t("Mở lại thẻ", "Expand node")}
                aria-label={t("Mở lại thẻ", "Expand node")}
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleCollapse(item.id);
                }}
                className="flex h-6 w-6 items-center justify-center rounded-md text-zinc-400 transition-colors hover:bg-white/[0.06] hover:text-zinc-100"
              >
                <ChevronDown className="h-3.5 w-3.5" />
              </button>
              {canDelete && (
                <button
                  type="button"
                  title={t("Xóa", "Remove")}
                  aria-label={t("Xóa", "Remove")}
                  onClick={(e) => {
                    e.stopPropagation();
                    onDelete(item.id);
                  }}
                  className="flex h-6 w-6 items-center justify-center rounded-md text-zinc-500 transition-colors hover:bg-rose-500/10 hover:text-rose-300"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  // =========================================================================
  // 2A. EXPANDED IN-CANVAS FULL TERMINAL (`pool-root`, `w-[1280px] h-[680px]`)
  // =========================================================================
  if (item.kind === "pool-root" && isExpanded) {
    return (
      <div
        onClick={() => onSelect(item.id)}
        data-lod-mode={isSimplifiedLod ? "simplified" : "full"}
        data-node-theme="sky"
        className={`group relative h-[680px] w-[1280px] rounded-2xl bg-[#121622] text-zinc-100 transition-[border-color,box-shadow] duration-150 ${cardChrome}`}
      >
        <Handle type="target" position={Position.Left} className={expandedHandleLeft} />
        <Handle type="source" position={Position.Right} className={expandedHandleRight} />

        <div className="relative flex h-full w-full flex-col overflow-hidden rounded-[14.5px]">
          <div className={`h-[2px] w-full shrink-0 ${theme.topBar}`} />
          <div className="relative min-h-0 flex-1">
            {pool ? (
              <>
                <div
                  className={
                    isSimplifiedLod
                      ? "pointer-events-none h-full w-full opacity-0"
                      : "h-full w-full"
                  }
                >
                  <ExpandedPoolNodeContent
                    pool={pool}
                    isWatchlisted={Boolean(isWatchlisted)}
                    onToggleWatchlist={() => onToggleWatchlist?.(pool)}
                    onCollapseToCompact={() => triggerPoolExpand?.(item.id)}
                    onLiveTickChange={handlePoolLiveTickChange}
                    walletAddress={walletAddress}
                    walletProvider={walletProvider}
                    onOpenWalletConnect={onOpenWalletConnect}
                    onSelectRelatedPool={onSelectRelatedPool}
                    onSelectMarketCoin={onSelectMarketCoin}
                  />
                </div>
                {isSimplifiedLod && (
                  <PoolOverviewCard
                    variant="lod"
                    nodeId={item.id}
                    pool={pool}
                    livePriceUsd={activePoolLiveTick?.priceUsd ?? null}
                  />
                )}
              </>
            ) : (
              <div className="flex h-full w-full flex-col items-center justify-center gap-3 text-sm text-zinc-400">
                <span>{t("Đang đồng bộ dữ liệu thị trường…", "Syncing market data…")}</span>
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  // =========================================================================
  // 2B. MINIMIZED UNIFIED OVERVIEW CARD (`pool-root`, `w-[420px]`)
  // =========================================================================
  if (item.kind === "pool-root") {
    return (
      <div
        onClick={() => onSelect(item.id)}
        data-node-theme="sky"
        className={`group relative w-[420px] rounded-2xl bg-[#121622] text-zinc-100 transition-[border-color,box-shadow] duration-150 select-none ${cardChrome}`}
      >
        <Handle type="target" position={Position.Left} className={handleClassLeft} />
        <Handle type="source" position={Position.Right} className={handleClassRight} />

        <div className="overflow-hidden rounded-[14.5px]">
          <div className={`h-[2px] w-full ${theme.topBar}`} />
          {pool ? (
            <PoolOverviewCard
              variant="compact"
              nodeId={item.id}
              pool={pool}
              livePriceUsd={activePoolLiveTick?.priceUsd ?? null}
              onExpand={
                triggerPoolExpand ? () => triggerPoolExpand(item.id) : undefined
              }
              onBranch={() => onBranch(item.id)}
              onDelete={canDelete ? () => onDelete(item.id) : undefined}
            />
          ) : (
            <div className="flex h-[240px] items-center justify-center text-xs text-zinc-500">
              {t("Đang đồng bộ dữ liệu thị trường…", "Syncing market data…")}
            </div>
          )}
        </div>
      </div>
    );
  }

  // =========================================================================
  // 3A. EXPANDED IN-CANVAS FULL AI MICRO-APP (`genui-app`, `w-[1280px] h-[680px]`)
  // =========================================================================
  if (item.kind === "genui-app" && isExpanded) {
    const effectiveSpec =
      item.genUiApp ?? buildLeverageLpCashflowFallbackSpec(pool);

    return (
      <div
        onClick={() => onSelect(item.id)}
        data-expanded-genui-node={item.id}
        data-lod-mode={isSimplifiedLod ? "simplified" : "full"}
        data-node-theme="violet"
        className={`group relative h-[680px] w-[1280px] rounded-2xl bg-[#121622] text-zinc-100 transition-[border-color,box-shadow] duration-150 ${cardChrome}`}
      >
        <Handle type="target" position={Position.Left} className={expandedHandleLeft} />
        <Handle type="source" position={Position.Right} className={expandedHandleRight} />

        <div className="relative flex h-full w-full flex-col overflow-hidden rounded-[14.5px]">
          <div className={`h-[2px] w-full shrink-0 ${theme.topBar}`} />
          <div className="relative min-h-0 flex-1">
            <div
              className={`flex h-full w-full flex-col overflow-hidden ${
                isSimplifiedLod ? "pointer-events-none opacity-0" : ""
              }`}
            >
              {/* Top Draggable Header Bar (Single clean row; NO nodrag on bar, NO nowheel -> drag to move, scroll to scale!) */}
              <div className="flex h-[50px] shrink-0 cursor-grab items-center justify-between gap-3 border-b border-white/[0.08] bg-[#161b29] px-4 active:cursor-grabbing">
                <div className="flex min-w-0 items-center gap-2.5">
                  <span
                    className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border ${visual.iconTone}`}
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                  </span>
                  <h3 className="truncate text-sm font-semibold tracking-tight text-zinc-50">
                    {item.title}
                  </h3>
                  {pool && (
                    <span className="shrink-0 rounded border border-white/[0.08] bg-[#0b0e16] px-2 py-0.5 font-mono text-[10.5px] tabular-nums text-zinc-300">
                      {pool.baseSymbol}/{pool.quoteSymbol}{" "}
                      {formatTokenPrice(pool.priceUsd)}
                    </span>
                  )}
                </div>

                <div className="nodrag nopan flex shrink-0 items-center gap-1">
                  {onEvolveGenUi && (
                    <button
                      type="button"
                      title={t("Nâng cấp bằng AI", "Evolve with AI")}
                      aria-label={t("Nâng cấp bằng AI", "Evolve with AI")}
                      onClick={(e) => {
                        e.stopPropagation();
                        onEvolveGenUi(item.id);
                      }}
                      className="flex h-7 w-7 items-center justify-center rounded-lg border border-violet-400/35 bg-violet-500/15 text-violet-300 transition-colors hover:border-violet-400/60 hover:bg-violet-500/25 hover:text-white"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                    </button>
                  )}
                  {triggerGenUiExpand && (
                    <button
                      type="button"
                      title={t("Thu gọn", "Collapse")}
                      aria-label={t("Thu gọn", "Collapse")}
                      data-collapse-expanded-node={item.id}
                      onClick={(e) => {
                        e.stopPropagation();
                        triggerGenUiExpand(item.id);
                      }}
                      className="flex h-7 w-7 items-center justify-center rounded-lg border border-white/[0.08] bg-white/[0.04] text-zinc-300 transition-colors hover:bg-white/[0.1] hover:text-white"
                    >
                      <Minimize2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                  {canDelete && (
                    <button
                      type="button"
                      title={t("Xóa", "Remove")}
                      aria-label={t("Xóa", "Remove")}
                      onClick={(e) => {
                        e.stopPropagation();
                        onDelete(item.id);
                      }}
                      className="flex h-7 w-7 items-center justify-center rounded-lg border border-white/[0.06] text-zinc-500 transition-colors hover:border-rose-500/30 hover:bg-rose-500/10 hover:text-rose-300"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {/* Expanded Dense 3-Column Bento Micro-App Body (ZERO inner scrollbars -> wheel zooms Whiteboard!) */}
              <div className="min-h-0 flex-1 overflow-hidden p-3">
                <DynamicGenUiRenderer
                  spec={effectiveSpec}
                  values={item.genUiValues ?? {}}
                  pool={pool}
                  mode="expanded"
                  onChangeValue={(key, val) => onUpdateGenUiValue?.(item.id, key, val)}
                  onResetValues={
                    onResetGenUiValues
                      ? () => onResetGenUiValues(item.id)
                      : undefined
                  }
                />
              </div>
            </div>

            {isSimplifiedLod && (
              <GenUiOverviewCard
                variant="lod"
                nodeId={item.id}
                title={item.title}
                spec={effectiveSpec}
                values={item.genUiValues ?? {}}
                pool={pool}
              />
            )}
          </div>
        </div>
      </div>
    );
  }

  // =========================================================================
  // 3B. MINIMIZED UNIFIED OVERVIEW CARD (`genui-app`, `w-[420px]`)
  // =========================================================================
  if (item.kind === "genui-app") {
    const effectiveSpec =
      item.genUiApp ?? buildLeverageLpCashflowFallbackSpec(pool);

    return (
      <div
        onClick={() => onSelect(item.id)}
        data-node-theme="violet"
        className={`group relative w-[420px] rounded-2xl bg-[#121622] text-zinc-100 transition-[border-color,box-shadow] duration-150 select-none ${cardChrome}`}
      >
        <Handle type="target" position={Position.Left} className={handleClassLeft} />
        <Handle type="source" position={Position.Right} className={handleClassRight} />

        <div className="overflow-hidden rounded-[14.5px]">
          <div className={`h-[2px] w-full ${theme.topBar}`} />
          <GenUiOverviewCard
            variant="compact"
            nodeId={item.id}
            title={item.title}
            spec={effectiveSpec}
            values={item.genUiValues ?? {}}
            pool={pool}
            onExpand={
              triggerGenUiExpand ? () => triggerGenUiExpand(item.id) : undefined
            }
            onBranch={() => onBranch(item.id)}
            onDelete={canDelete ? () => onDelete(item.id) : undefined}
          />
        </div>
      </div>
    );
  }

  // =========================================================================
  // 3C. EXPANDED & MINIMIZED CROSS-TAB INTELLIGENCE (`whale-catalyst`, Emerald)
  // =========================================================================
  if (item.kind === "whale-catalyst" && isExpanded) {
    const targetSym =
      item.whaleConfig?.symbol?.toUpperCase() || pool?.baseSymbol || "SOL";
    return (
      <div
        onClick={() => onSelect(item.id)}
        data-expanded-whale-node={item.id}
        data-lod-mode={isSimplifiedLod ? "simplified" : "full"}
        data-node-theme="emerald"
        className={`group relative h-[680px] w-[1280px] rounded-2xl bg-[#121622] text-zinc-100 transition-[border-color,box-shadow] duration-150 ${cardChrome}`}
      >
        <Handle type="target" position={Position.Left} className={expandedHandleLeft} />
        <Handle type="source" position={Position.Right} className={expandedHandleRight} />

        <div className="relative flex h-full w-full flex-col overflow-hidden rounded-[14.5px]">
          <div className={`h-[2px] w-full shrink-0 ${theme.topBar}`} />
          <div className="relative min-h-0 flex-1">
            <div
              className={
                isSimplifiedLod
                  ? "pointer-events-none h-full w-full opacity-0"
                  : "h-full w-full"
              }
            >
              <CrossTabIntelNodeContent
                poolAddress={item.whaleConfig?.poolAddress || item.poolAddress}
                mint={item.whaleConfig?.mint || pool?.baseMint}
                symbol={item.whaleConfig?.symbol || pool?.baseSymbol}
                fallbackPool={pool}
                onCollapseToCompact={
                  onToggleExpand ? () => onToggleExpand(item.id) : undefined
                }
                onDelete={canDelete ? () => onDelete(item.id) : undefined}
                onInspectWalletAddress={onInspectWalletAddress}
              />
            </div>
            {isSimplifiedLod && (
              <IntelOverviewCard
                variant="lod"
                nodeId={item.id}
                kind="whale-catalyst"
                title={item.title}
                subtitle={`${targetSym} · Top 3 Whale Buyers`}
                poolAddress={item.whaleConfig?.poolAddress || item.poolAddress || pool?.address}
                mint={item.whaleConfig?.mint || pool?.baseMint}
                symbol={item.whaleConfig?.symbol || pool?.baseSymbol}
              />
            )}
          </div>
        </div>
      </div>
    );
  }

  if (item.kind === "whale-catalyst") {
    const targetSym =
      item.whaleConfig?.symbol?.toUpperCase() || pool?.baseSymbol || "SOL";
    return (
      <div
        onClick={() => onSelect(item.id)}
        data-node-theme="emerald"
        className={`group relative w-[420px] rounded-2xl bg-[#121622] text-zinc-100 transition-[border-color,box-shadow] duration-150 select-none ${cardChrome}`}
      >
        <Handle type="target" position={Position.Left} className={handleClassLeft} />
        <Handle type="source" position={Position.Right} className={handleClassRight} />

        <div className="overflow-hidden rounded-[14.5px]">
          <div className={`h-[2px] w-full ${theme.topBar}`} />
          <IntelOverviewCard
            variant="compact"
            nodeId={item.id}
            kind="whale-catalyst"
            title={item.title}
            subtitle={`${targetSym} · Top 3 Whale Buyers`}
            poolAddress={item.whaleConfig?.poolAddress || item.poolAddress || pool?.address}
            mint={item.whaleConfig?.mint || pool?.baseMint}
            symbol={item.whaleConfig?.symbol || pool?.baseSymbol}
            onExpand={onToggleExpand ? () => onToggleExpand(item.id) : undefined}
            onBranch={() => onBranch(item.id)}
            onDelete={canDelete ? () => onDelete(item.id) : undefined}
          />
        </div>
      </div>
    );
  }

  // =========================================================================
  // 3D. EXPANDED & MINIMIZED MULTI-COMPARE (`multi-compare`, Amber)
  // =========================================================================
  if (item.kind === "multi-compare" && isExpanded) {
    const syms = item.compareConfig?.symbols ?? [];
    const subtitle =
      syms.length > 0
        ? syms.join(" · ")
        : item.compareConfig?.preset === "ai-meme"
          ? "AI Memecoin · Top 3"
          : item.compareConfig?.preset === "rwa"
            ? "Solana RWA · Top 3"
            : "Solana Top 3";
    return (
      <div
        onClick={() => onSelect(item.id)}
        data-expanded-compare-node={item.id}
        data-lod-mode={isSimplifiedLod ? "simplified" : "full"}
        data-node-theme="amber"
        className={`group relative h-[680px] w-[1280px] rounded-2xl bg-[#121622] text-zinc-100 transition-[border-color,box-shadow] duration-150 ${cardChrome}`}
      >
        <Handle type="target" position={Position.Left} className={expandedHandleLeft} />
        <Handle type="source" position={Position.Right} className={expandedHandleRight} />

        <div className="relative flex h-full w-full flex-col overflow-hidden rounded-[14.5px]">
          <div className={`h-[2px] w-full shrink-0 ${theme.topBar}`} />
          <div className="relative min-h-0 flex-1">
            <div
              className={
                isSimplifiedLod
                  ? "pointer-events-none h-full w-full opacity-0"
                  : "h-full w-full"
              }
            >
              <MultiCompareNodeContent
                symbols={item.compareConfig?.symbols}
                preset={item.compareConfig?.preset}
                title={item.compareConfig?.title || item.title}
                onCollapseToCompact={
                  onToggleExpand ? () => onToggleExpand(item.id) : undefined
                }
                onDelete={canDelete ? () => onDelete(item.id) : undefined}
              />
            </div>
            {isSimplifiedLod && (
              <IntelOverviewCard
                variant="lod"
                nodeId={item.id}
                kind="multi-compare"
                title={item.compareConfig?.title || item.title}
                subtitle={subtitle}
                compareSymbols={syms}
                comparePreset={item.compareConfig?.preset}
              />
            )}
          </div>
        </div>
      </div>
    );
  }

  if (item.kind === "multi-compare") {
    const syms = item.compareConfig?.symbols ?? [];
    const subtitle =
      syms.length > 0
        ? syms.join(" · ")
        : item.compareConfig?.preset === "ai-meme"
          ? "AI Memecoin · Top 3"
          : item.compareConfig?.preset === "rwa"
            ? "Solana RWA · Top 3"
            : "Solana Top 3";
    return (
      <div
        onClick={() => onSelect(item.id)}
        data-node-theme="amber"
        className={`group relative w-[420px] rounded-2xl bg-[#121622] text-zinc-100 transition-[border-color,box-shadow] duration-150 select-none ${cardChrome}`}
      >
        <Handle type="target" position={Position.Left} className={handleClassLeft} />
        <Handle type="source" position={Position.Right} className={handleClassRight} />

        <div className="overflow-hidden rounded-[14.5px]">
          <div className={`h-[2px] w-full ${theme.topBar}`} />
          <IntelOverviewCard
            variant="compact"
            nodeId={item.id}
            kind="multi-compare"
            title={item.compareConfig?.title || item.title}
            subtitle={subtitle}
            compareSymbols={syms}
            comparePreset={item.compareConfig?.preset}
            onExpand={onToggleExpand ? () => onToggleExpand(item.id) : undefined}
            onBranch={() => onBranch(item.id)}
            onDelete={canDelete ? () => onDelete(item.id) : undefined}
          />
        </div>
      </div>
    );
  }

  // =========================================================================
  // 4. CUSTOM-CALC: BESPOKE GOAL-SEEK / RECOVERY / RWA SPREAD CARD (`w-[292px]`)
  // =========================================================================
  if (item.kind === "custom-calc" && customCalcConfig && customCalcEval) {
    const modeLabel =
      customCalcConfig.mode === "goal-seek-lp"
        ? t("Mục tiêu phí LP", "Goal-Seek LP")
        : customCalcConfig.mode === "bag-recovery"
          ? t("Gỡ lỗ / Về bờ", "Bag Recovery")
          : t("Chênh lệch RWA", "RWA Spread");

    return (
      <div
        onClick={() => onSelect(item.id)}
        data-node-theme="violet"
        className={`group relative w-[292px] rounded-xl bg-[#121622] text-zinc-100 transition-[border-color,box-shadow] duration-150 select-none ${cardChrome}`}
      >
        <Handle type="target" position={Position.Left} className={handleClassLeft} />
        <Handle type="source" position={Position.Right} className={handleClassRight} />

        <div className="overflow-hidden rounded-[10.5px]">
          <div className={`h-[2px] w-full ${theme.topBar}`} />
          {/* Header */}
          <div className="flex items-start justify-between gap-2 border-b border-white/[0.08] bg-[#161b29] px-3 py-2">
            <div className="flex min-w-0 items-center gap-2">
              <span
                className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md border ${visual.iconTone}`}
              >
                <Calculator className="h-3.5 w-3.5" />
              </span>
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <h3 className="truncate text-[12px] font-semibold tracking-tight text-zinc-100">
                    {item.title}
                  </h3>
                </div>
                <div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-zinc-400">
                  <span className="rounded border border-violet-400/30 bg-violet-500/12 px-1 py-0.2 text-[9px] font-medium text-violet-300">
                    {modeLabel}
                  </span>
                  <span className="truncate">
                    {pool
                      ? `${pool.baseSymbol}/${pool.quoteSymbol}`
                      : t("Bộ giải trực tiếp", "Live Solver")}
                  </span>
                </div>
              </div>
            </div>

            <div className="nodrag nopan flex shrink-0 items-center gap-0.5">
              <button
                type="button"
                title={t("Tách nhánh", "Branch")}
                aria-label={t("Tách nhánh", "Branch")}
                onClick={(e) => {
                  e.stopPropagation();
                  onBranch(item.id);
                }}
                className="flex h-5 w-5 items-center justify-center rounded text-zinc-500 transition-colors hover:bg-violet-500/15 hover:text-violet-300"
              >
                <GitBranch className="h-3 w-3" />
              </button>
              <button
                type="button"
                title={t("Thu gọn thành thanh", "Collapse to pill")}
                aria-label={t("Thu gọn thành thanh", "Collapse to pill")}
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleCollapse(item.id);
                }}
                className="flex h-5 w-5 items-center justify-center rounded text-zinc-500 transition-colors hover:bg-white/[0.06] hover:text-zinc-200"
              >
                <ChevronUp className="h-3.5 w-3.5" />
              </button>
              {canDelete && (
                <button
                  type="button"
                  title={t("Xóa thẻ", "Remove node")}
                  aria-label={t("Xóa thẻ", "Remove node")}
                  onClick={(e) => {
                    e.stopPropagation();
                    onDelete(item.id);
                  }}
                  className="flex h-5 w-5 items-center justify-center rounded text-zinc-500 transition-colors hover:bg-rose-500/10 hover:text-rose-300"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
          </div>

          <AgentReasoningStrip reasoning={item.agentReasoning} />

          {/* Live Solved KPIs */}
          <div className="grid grid-cols-3 gap-1.5 px-3 pt-2 pb-1.5">
            {customCalcEval.kpis.map((kpi) => (
              <div
                key={kpi.label}
                className="rounded-lg border border-white/[0.08] bg-[#0b0e16] px-2 py-1.5"
              >
                <div className="truncate text-[9px] uppercase tracking-wider text-zinc-500">
                  {kpi.label}
                </div>
                <div
                  className={`mt-0.5 truncate text-[11px] font-semibold tabular-nums ${toneClass(kpi.tone)}`}
                >
                  {kpi.value}
                </div>
              </div>
            ))}
          </div>

          {/* Inline Live Interactive Sliders */}
          <div className="nodrag nopan flex flex-col gap-1.5 px-3 pb-2.5">
            {customCalcConfig.sliders.map((slider) => {
              const val =
                customCalcConfig.values?.[slider.key] ?? slider.defaultValue;
              return (
                <label key={slider.key} className="flex flex-col gap-0.5">
                  <div className="flex items-center justify-between text-[10px]">
                    <span className="text-zinc-400">{slider.label}</span>
                    <span className="font-mono font-medium tabular-nums text-zinc-100">
                      {formatSliderUnit(val, slider.unit)}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={slider.min}
                    max={slider.max}
                    step={slider.step}
                    value={val}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => {
                      e.stopPropagation();
                      onUpdateCustomCalc?.(
                        item.id,
                        slider.key,
                        Number(e.target.value)
                      );
                    }}
                    className="h-1 w-full cursor-pointer accent-violet-400"
                  />
                </label>
              );
            })}
            <p
              className="truncate text-[9.5px] text-zinc-500"
              title={customCalcEval.detailLine}
            >
              {customCalcEval.detailLine}
            </p>
          </div>
        </div>
      </div>
    );
  }

  // =========================================================================
  // 5. STANDARD ANALYTICAL NODE CARDS (`w-[272px]`)
  // =========================================================================
  return (
    <div
      onClick={() => onSelect(item.id)}
      className={`group relative w-[272px] rounded-xl bg-[#121622] text-zinc-100 transition-[border-color,box-shadow] duration-150 select-none ${cardChrome}`}
    >
      <Handle type="target" position={Position.Left} className={handleClassLeft} />
      <Handle type="source" position={Position.Right} className={handleClassRight} />

      <div className="flex flex-col overflow-hidden rounded-[10.5px]">
        <div className={`h-[2px] w-full ${theme.topBar}`} />
        {/* Header */}
        <div className="flex items-start justify-between gap-2 border-b border-white/[0.08] bg-[#161b29] px-3 py-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <span
              className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md border ${visual.iconTone}`}
            >
              <Icon className="h-3.5 w-3.5" />
            </span>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <h3 className="truncate text-[12px] font-semibold tracking-tight text-zinc-100">
                  {item.title}
                </h3>
              </div>
              <div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-zinc-400">
                <span className={`h-1.5 w-1.5 rounded-full ${visual.dotTone}`} />
                <span className="truncate">
                  {pool
                    ? `${pool.baseSymbol}/${pool.quoteSymbol} · ${pool.dexName}`
                    : kindLabel}
                </span>
              </div>
            </div>
          </div>

          <div className="nodrag nopan flex shrink-0 items-center gap-0.5">
            <button
              type="button"
              title={t("Tách nhánh", "Branch")}
              aria-label={t("Tách nhánh", "Branch")}
              onClick={(e) => {
                e.stopPropagation();
                onBranch(item.id);
              }}
              className="flex h-5 w-5 items-center justify-center rounded text-zinc-500 transition-colors hover:bg-white/[0.08] hover:text-zinc-100"
            >
              <GitBranch className="h-3 w-3" />
            </button>
            <button
              type="button"
              title={t("Thu gọn thành thanh", "Collapse to pill")}
              aria-label={t("Thu gọn thành thanh", "Collapse to pill")}
              onClick={(e) => {
                e.stopPropagation();
                onToggleCollapse(item.id);
              }}
              className="flex h-5 w-5 items-center justify-center rounded text-zinc-500 transition-colors hover:bg-white/[0.06] hover:text-zinc-200"
            >
              <ChevronUp className="h-3.5 w-3.5" />
            </button>
            {canDelete && (
              <button
                type="button"
                title={t("Xóa thẻ", "Remove node")}
                aria-label={t("Xóa thẻ", "Remove node")}
                onClick={(e) => {
                  e.stopPropagation();
                  onDelete(item.id);
                }}
                className="flex h-5 w-5 items-center justify-center rounded text-zinc-500 transition-colors hover:bg-rose-500/10 hover:text-rose-300"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>
        </div>

        {/* Optional Branch Badge */}
        {item.branchLabel && (
          <div className="flex items-center justify-between border-b border-white/[0.06] bg-sky-500/[0.05] px-3 py-1">
            <span className="inline-flex items-center gap-1 text-[10px] font-medium text-sky-300">
              <GitBranch className="h-2.5 w-2.5" />
              {item.branchLabel}
            </span>
            <span className="text-[10px] tabular-nums text-zinc-400">
              {formatUsdCompact(item.params.capitalUsd)}
            </span>
          </div>
        )}

        <AgentReasoningStrip reasoning={item.agentReasoning} />

        {/* 3 Compact Deterministic KPIs */}
        <div className="grid grid-cols-3 gap-1.5 px-3 py-2.5">
          {preview.kpis.map((kpi) => (
            <div
              key={kpi.label}
              className="rounded-lg border border-white/[0.08] bg-[#0b0e16] px-2 py-1.5"
            >
              <div className="truncate text-[9px] uppercase tracking-wider text-zinc-500">
                {kpi.label}
              </div>
              <div
                className={`mt-0.5 truncate text-[11px] font-semibold tabular-nums ${toneClass(kpi.tone)}`}
              >
                {kpi.value}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export const DaneonWhiteboardNode = memo(DaneonWhiteboardNodeComponent);
export const WHITEBOARD_NODE_TYPES = {
  daneonNode: DaneonWhiteboardNode,
} as const;
