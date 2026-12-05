"use client";

import { memo, useEffect, useMemo, useState } from "react";
import {
  Handle,
  NodeResizer,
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
import { PanelState } from "@/components/ui/PanelState";
import { UiTooltip } from "@/components/ui/Tooltip";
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
  type GenUiColor,
  type GenUiInputSpec,
  type GenUiTone,
} from "@/lib/genui-engine";
import { NODE_KIND_LABELS_I18N, useLanguage } from "@/lib/i18n";
import { useLiveMintTick } from "@/lib/live-tick-hub";
import {
  computeBasketBacktest,
  computeExecutionQuality,
  computeLpSimulation,
  computeShockwave,
} from "@/lib/quant";
import type { SolanaInjectedProvider } from "@/lib/solana-wallet-client";
import type { OhlcvCandle, SolanaPool } from "@/lib/types";
import { PanelRenderer } from "@/panels/PanelRenderer";
import {
  buildMultiCompareQuery,
  fetchMultiCompareCached,
  getCachedMultiCompare,
  isCachedMultiCompareFresh,
} from "@/panels/compare/ComparePanel";
import {
  buildCrossIntelQuery,
  fetchCrossIntelCached,
  getCachedCrossIntel,
  isCachedCrossIntelFresh,
} from "@/panels/whale/WhalePanel";
import type { TerminalCandle } from "@/terminal/types";
import {
  createDefaultCustomCalcConfig,
  evaluateCustomCalc,
  getMinNodeDimensions,
} from "./layout";
import type { WhiteboardNodeItem, WhiteboardNodeKind } from "./types";

export interface WhiteboardFlowNodeData extends Record<string, unknown> {
  item: WhiteboardNodeItem;
  pool: SolanaPool | null;
  allPools: SolanaPool[];
  isSelected: boolean;
  canDelete: boolean;
  onUpdateNode: (
    nodeId: string,
    updater: (prev: WhiteboardNodeItem) => WhiteboardNodeItem
  ) => void;
  onResizeNode?: (
    nodeId: string,
    rect: { x: number; y: number; width: number; height: number }
  ) => void;
  onToggleMinimize: (nodeId: string) => void;
  onBranch: (nodeId: string) => void;
  onDelete: (nodeId: string) => void;
  onSelect: (nodeId: string) => void;
  onFocusNode?: (nodeId: string) => void;
  onEvolveGenUi?: (nodeId: string) => void;
  onRunPrompt?: (prompt: string) => void;
  walletAddress?: string | null;
  walletProvider?: SolanaInjectedProvider | null;
  onOpenWalletConnect?: () => void;
  isWatchlisted?: (poolAddress: string) => boolean;
  onToggleWatchlist?: (pool: SolanaPool) => void;
  onSelectRelatedPool?: (poolAddress: string, name?: string) => void;
  onSelectMarketCoin?: (symbol: string) => void;
  onInspectWalletAddress?: (address: string) => void;
}

export type WhiteboardFlowNode = Node<WhiteboardFlowNodeData, "daneonNode">;

type PreviewTone = "neutral" | "positive" | "negative" | "warning" | "info";

interface MiniCandleCacheEntry {
  candles: TerminalCandle[];
  expiresAt: number;
}

const miniCandleCache = new Map<string, MiniCandleCacheEntry>();
const MINI_CACHE_TTL_MS = 30_000;

const GENUI_BAR_BG: Record<GenUiColor, string> = {
  sky: "bg-accent",
  emerald: "bg-up",
  rose: "bg-down",
  amber: "bg-amber-400",
  violet: "bg-zinc-400",
};

function NodeKindIcon({
  kind,
  className,
}: {
  kind: WhiteboardNodeKind;
  className?: string;
}) {
  switch (kind) {
    case "pool-root":
      return <Coins className={className} aria-hidden="true" />;
    case "safety-xray":
      return <ShieldCheck className={className} aria-hidden="true" />;
    case "jupiter-routing":
      return <Route className={className} aria-hidden="true" />;
    case "clmm-monte-carlo":
      return <Activity className={className} aria-hidden="true" />;
    case "rwa-basket":
      return <PieChart className={className} aria-hidden="true" />;
    case "stress-hedge":
      return <Flame className={className} aria-hidden="true" />;
    case "custom-calc":
      return <Calculator className={className} aria-hidden="true" />;
    case "genui-app":
      return <Sparkles className={className} aria-hidden="true" />;
    case "whale-catalyst":
      return <Flame className={className} aria-hidden="true" />;
    case "multi-compare":
      return <BarChart3 className={className} aria-hidden="true" />;
  }
}

function previewToneClass(tone: PreviewTone | GenUiTone): string {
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

function gaugeBarClass(tone: GenUiTone): string {
  switch (tone) {
    case "positive":
      return "bg-up";
    case "negative":
      return "bg-down";
    case "warning":
      return "bg-amber-400";
    default:
      return "bg-accent";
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

function shortenWallet(addr: string): string {
  if (!addr || addr.length < 10) return addr || "—";
  return `${addr.slice(0, 4)}…${addr.slice(-4)}`;
}

function formatGenUiChipValue(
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
  return unit ? `${formatted}${unit.length <= 2 ? unit : ` ${unit}`}` : formatted;
}

function buildPreviewCandles(
  pool: SolanaPool,
  horizonDays: number
): OhlcvCandle[] {
  const days = Math.min(Math.max(Math.round(horizonDays), 7), 90);
  const spot = pool.priceUsd > 0 ? pool.priceUsd : 1;
  const clamped24h = Math.min(Math.max(pool.priceChange24h, -25), 35);
  const impliedStart = spot / Math.max(1 + (clamped24h / 100) * 1.4, 0.35);
  const candles: OhlcvCandle[] = [];
  for (let i = 0; i < days; i += 1) {
    const frac = days > 1 ? i / (days - 1) : 1;
    const close = impliedStart + (spot - impliedStart) * frac;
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

function usePoolMiniCandles(poolAddress: string): TerminalCandle[] {
  const cacheKey = `${poolAddress}::15m`;
  const [candlesByKey, setCandlesByKey] = useState<
    Record<string, TerminalCandle[]>
  >({});

  useEffect(() => {
    if (!poolAddress) return;
    const cached = miniCandleCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) return;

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

function useCrossIntelPreview(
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
    if (!enabled || !cacheKey || isCachedCrossIntelFresh(cacheKey)) return;
    let cancelled = false;
    const load = async () => {
      try {
        const json = await fetchCrossIntelCached({ poolAddress, mint, symbol });
        if (!cancelled && json) {
          setFetchedByKey((prev) => ({ ...prev, [cacheKey]: json }));
        }
      } catch {
        // Degrades cleanly while retrying on expand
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

function useMultiComparePreview(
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
    if (!enabled || !cacheKey || isCachedMultiCompareFresh(cacheKey)) return;
    let cancelled = false;
    const load = async () => {
      try {
        const list = symbolsKey ? symbolsKey.split(",") : undefined;
        const json = await fetchMultiCompareCached({ symbols: list, preset });
        if (!cancelled && json) {
          setFetchedByKey((prev) => ({ ...prev, [cacheKey]: json }));
        }
      } catch {
        // Degrades cleanly while retrying on expand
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
 * Always-clickable header action buttons with zoom-compensated scaling.
 * Keeps visual screen target >= 24x24px even when viewport zoom < 50%.
 */
const ZoomCompensatedBoardActions = memo(function ZoomCompensatedBoardActions({
  nodeId,
  isMinimized,
  canDelete,
  onToggleMinimize,
  onBranch,
  onDelete,
}: {
  nodeId: string;
  isMinimized: boolean;
  canDelete: boolean;
  onToggleMinimize: (nodeId: string) => void;
  onBranch: (nodeId: string) => void;
  onDelete: (nodeId: string) => void;
}) {
  const { t } = useLanguage();
  const scale = useViewportStore((s) => {
    const z = s.transform[2];
    if (!Number.isFinite(z) || z >= 0.75) return 1;
    // Base button is 28px; compensate so visual screen target stays >= 26px at any zoom
    const raw = Math.min(3, Math.max(1, 26 / (28 * Math.max(z, 0.2))));
    return Math.round(raw * 20) / 20;
  });

  return (
    <div
      data-board-node-actions={nodeId}
      className="nodrag nopan relative z-30 flex shrink-0 items-center gap-1"
      style={
        scale > 1.02
          ? {
              transform: `scale(${scale})`,
              transformOrigin: "right center",
            }
          : undefined
      }
    >
      <UiTooltip
        content={isMinimized ? t("Mở rộng panel", "Restore panel") : t("Thu gọn", "Minimize")}
      >
        <button
          type="button"
          data-toggle-minimize-node={nodeId}
          aria-label={isMinimized ? t("Mở rộng panel", "Restore panel") : t("Thu gọn", "Minimize")}
          onClick={(e) => {
            e.stopPropagation();
            onToggleMinimize(nodeId);
          }}
          className="flex h-7 w-7 items-center justify-center rounded-[var(--radius-control)] border border-border bg-surface-1 text-zinc-300 transition-colors hover:border-border-focus hover:bg-surface-3 hover:text-accent"
        >
          {isMinimized ? (
            <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" />
          )}
        </button>
      </UiTooltip>

      <UiTooltip content={t("Tách nhánh", "Branch")}>
        <button
          type="button"
          data-branch-node={nodeId}
          aria-label={t("Tách nhánh", "Branch")}
          onClick={(e) => {
            e.stopPropagation();
            onBranch(nodeId);
          }}
          className="flex h-7 w-7 items-center justify-center rounded-[var(--radius-control)] border border-border bg-surface-1 text-zinc-300 transition-colors hover:border-border-focus hover:bg-surface-3 hover:text-accent"
        >
          <GitBranch className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </UiTooltip>

      {canDelete && (
        <UiTooltip content={t("Đóng", "Close")}>
          <button
            type="button"
            data-delete-node={nodeId}
            aria-label={t("Đóng", "Close")}
            onClick={(e) => {
              e.stopPropagation();
              onDelete(nodeId);
            }}
            className="flex h-7 w-7 items-center justify-center rounded-[var(--radius-control)] border border-border bg-surface-1 text-zinc-400 transition-colors hover:border-down/40 hover:bg-down/10 hover:text-down"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </UiTooltip>
      )}
    </div>
  );
});

/**
 * Compact Preview Card (shown ONLY when user manually clicks minimize `⤡`).
 * Uses strict surface tokens, >=11px typography, zero neon glows, and real trader telemetry HUDs.
 */
function CompactPreviewCard({
  item,
  pool,
  actions,
  onFocus,
}: {
  item: WhiteboardNodeItem;
  pool: SolanaPool | null;
  actions: React.ReactNode;
  onFocus?: () => void;
}) {
  const { locale, t, tk } = useLanguage();
  const kindLabel = NODE_KIND_LABELS_I18N[item.kind]?.[locale] ?? item.title;

  const liveTick = useLiveMintTick(
    item.kind === "pool-root" ? pool?.baseMint ?? null : null
  );
  const candles = usePoolMiniCandles(
    item.kind === "pool-root" && pool ? pool.address : ""
  );
  const whaleData = useCrossIntelPreview(
    item.kind === "whale-catalyst",
    item.whaleConfig?.poolAddress || item.poolAddress || pool?.address,
    item.whaleConfig?.mint || pool?.baseMint,
    item.whaleConfig?.symbol || pool?.baseSymbol
  );
  const compareData = useMultiComparePreview(
    item.kind === "multi-compare",
    item.compareConfig?.symbols,
    item.compareConfig?.preset
  );

  // Pool-root telemetry calculations
  const spotPrice = liveTick.priceUsd ?? pool?.priceUsd ?? 0;
  const change24h = pool?.priceChange24h ?? 0;
  const buys24h = Math.max(0, pool?.buys24h ?? 0);
  const sells24h = Math.max(0, pool?.sells24h ?? 0);
  const totalTrades = buys24h + sells24h;
  const buyPct = totalTrades > 0 ? Math.round((buys24h / totalTrades) * 100) : 50;

  const rangeStats = useMemo(() => {
    if (item.kind !== "pool-root" || candles.length < 2) return null;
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
  }, [item.kind, candles, spotPrice]);

  // GenUI evaluation
  const genUiEval = useMemo(() => {
    if (item.kind !== "genui-app") return null;
    const spec = item.genUiApp ?? buildLeverageLpCashflowFallbackSpec(pool);
    const marketCtx = buildGenUiMarketContext(pool);
    return {
      spec,
      evaluated: evaluateGenUiApp(spec, item.genUiValues ?? {}, marketCtx),
    };
  }, [item.kind, item.genUiApp, item.genUiValues, pool]);

  // Quant / custom-calc preview KPIs
  const quantPreviewKpis = useMemo<
    Array<{ label: string; value: string; tone: PreviewTone }>
  >(() => {
    if (item.kind === "custom-calc") {
      const cfg =
        item.customCalc ?? createDefaultCustomCalcConfig("goal-seek-lp", pool);
      return evaluateCustomCalc(cfg, pool).kpis;
    }
    if (!pool) return [];
    const { params } = item;
    switch (item.kind) {
      case "safety-xray": {
        const exec = computeExecutionQuality(pool, params.capitalUsd);
        return [
          {
            label: t("Sức khỏe", "Health"),
            value: `${pool.healthScore}/100`,
            tone: pool.healthScore >= 72 ? "positive" : pool.healthScore >= 48 ? "warning" : "negative",
          },
          {
            label: t("Lực mua", "Buy Flow"),
            value: `${buyPct}%`,
            tone: buyPct >= 50 ? "positive" : "negative",
          },
          {
            label: t("Lệnh 1%", "1% Safe"),
            value: formatUsdCompact(exec.maxSafeOrder1PctUsd),
            tone: "info",
          },
        ];
      }
      case "jupiter-routing": {
        const exec = computeExecutionQuality(pool, params.capitalUsd);
        return [
          {
            label: t("Trượt giá", "Impact"),
            value: `${exec.estimatedSlippagePct.toFixed(2)}%`,
            tone: exec.estimatedSlippagePct < 0.85 ? "positive" : "warning",
          },
          {
            label: t("Trần 1%", "1% Cap"),
            value: formatUsdCompact(exec.maxSafeOrder1PctUsd),
            tone: "info",
          },
          {
            label: t("Chia lệnh", "Splits"),
            value: `${exec.recommendedSplits}×`,
            tone: "neutral",
          },
        ];
      }
      case "clmm-monte-carlo": {
        const lp = computeLpSimulation({
          pool,
          candles: [],
          capitalUsd: params.capitalUsd,
          rangeMinPct: params.rangeMinPct,
          rangeMaxPct: params.rangeMaxPct,
        });
        return [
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
            tone: lp.net30dExpectedUsd >= 0 ? "positive" : "negative",
          },
        ];
      }
      case "rwa-basket": {
        const activeW = Math.max(0, 100 - params.goldWeightPct - params.usdcWeightPct);
        const basket = computeBasketBacktest({
          candles: buildPreviewCandles(pool, params.horizonDays),
          activeWeightPct: activeW,
          goldWeightPct: params.goldWeightPct,
          usdcWeightPct: params.usdcWeightPct,
        });
        return [
          {
            label: t("Tỷ trọng", "Mix"),
            value: `${activeW}/${params.goldWeightPct}/${params.usdcWeightPct}`,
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
            tone: basket.alphaPct >= 0 ? "positive" : "negative",
          },
        ];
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
        return [
          {
            label: t("Sốc giá", "Shock"),
            value: formatSignedPct(params.shockPct),
            tone: params.shockPct < 0 ? "negative" : "positive",
          },
          {
            label: t("Không khiên", "Unhedged"),
            value: formatSignedUsd(shock.unhedgedPnlUsd),
            tone: shock.unhedgedPnlUsd < 0 ? "negative" : "positive",
          },
          {
            label: t("Cứu lỗ", "Saved"),
            value: `+${formatUsdCompact(shock.drawdownSavedUsd)}`,
            tone: "positive",
          },
        ];
      }
      default:
        return [];
    }
  }, [item, pool, buyPct, t]);

  const compareItems: MultiCompareItem[] = (compareData?.items ?? []).slice(0, 3);
  const compareVolLeader =
    compareItems.length > 0
      ? compareItems.reduce((a, b) =>
          b.pool.volume24hUsd > a.pool.volume24hUsd ? b : a
        )
      : null;
  const compareTvlLeader =
    compareItems.length > 0
      ? compareItems.reduce((a, b) =>
          b.pool.reserveUsd > a.pool.reserveUsd ? b : a
        )
      : null;
  const compareMinRsi = compareItems
    .filter((i) => i.rsi14 !== null)
    .reduce<MultiCompareItem | null>(
      (best, cur) =>
        !best || (cur.rsi14 ?? Infinity) < (best.rsi14 ?? Infinity) ? cur : best,
      null
    );

  const headerTitle =
    item.kind === "pool-root" && pool
      ? `${pool.baseSymbol} / ${pool.quoteSymbol}`
      : item.title;

  return (
    <div
      data-preview-card={item.kind}
      onDoubleClick={(e) => {
        e.stopPropagation();
        onFocus?.();
      }}
      className="flex h-full w-full flex-col justify-between gap-2.5 overflow-hidden bg-surface-1 p-3 select-none"
    >
      {/* Header Row */}
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          {item.kind === "pool-root" && pool?.baseImageUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={pool.baseImageUrl}
              alt={pool.baseSymbol}
              referrerPolicy="no-referrer"
              className="h-8 w-8 shrink-0 rounded-full border border-border bg-surface-0 object-cover"
            />
          ) : (
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-border bg-surface-2 text-zinc-200">
              <NodeKindIcon kind={item.kind} className="h-4 w-4" />
            </span>
          )}
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-sm font-semibold tracking-tight text-zinc-100">
              {headerTitle}
            </h2>
            <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-zinc-400">
              <span className="truncate">
                {item.kind === "pool-root" && pool ? pool.dexName : kindLabel}
              </span>
              {item.kind === "pool-root" && pool && (
                <>
                  <span className="font-mono font-semibold tabular-nums text-zinc-100">
                    {formatTokenPrice(spotPrice)}
                  </span>
                  <span
                    className={`font-mono font-semibold tabular-nums ${
                      change24h >= 0 ? "text-up" : "text-down"
                    }`}
                  >
                    {formatSignedPct(change24h)}
                  </span>
                </>
              )}
            </div>
          </div>
        </div>

        {actions}
      </div>

      {/* Middle Telemetry HUD Box */}
      {item.kind === "pool-root" && pool && (
        <>
          <div className="flex flex-1 flex-col justify-between rounded-[var(--radius-panel)] border border-border bg-surface-0 px-3 py-2.5">
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between gap-2 font-mono text-[11px] tabular-nums">
                <span className="font-semibold text-up">
                  {t("Mua", "Buy")} {buyPct}% ({formatCompactCount(buys24h)})
                </span>
                <span className="font-semibold text-down">
                  {t("Bán", "Sell")} {100 - buyPct}% ({formatCompactCount(sells24h)})
                </span>
              </div>
              <div className="flex h-2 w-full overflow-hidden rounded-full bg-surface-3">
                <div
                  className="h-full bg-up"
                  style={{ width: `${Math.min(96, Math.max(4, buyPct))}%` }}
                />
                <div className="h-full flex-1 bg-down" />
              </div>
            </div>

            <div className="border-t border-border" />

            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between gap-2 font-mono text-[11px] tabular-nums">
                <span className="text-zinc-400">
                  {t("Thấp", "L")}{" "}
                  <span className="text-zinc-200">
                    {rangeStats ? formatTokenPrice(rangeStats.low) : "—"}
                  </span>
                </span>
                <span
                  className={`rounded-[var(--radius-control)] border px-1.5 py-0.5 text-[11px] font-semibold ${
                    rangeStats?.rsi14 == null
                      ? "border-border bg-surface-2 text-zinc-300"
                      : rangeStats.rsi14 < 30
                        ? "border-up/40 bg-up/10 text-up"
                        : rangeStats.rsi14 > 70
                          ? "border-down/40 bg-down/10 text-down"
                          : "border-border bg-surface-2 text-zinc-200"
                  }`}
                >
                  RSI {rangeStats?.rsi14 != null ? rangeStats.rsi14.toFixed(1) : "…"}
                </span>
                <span className="text-zinc-400">
                  {t("Cao", "H")}{" "}
                  <span className="text-zinc-200">
                    {rangeStats ? formatTokenPrice(rangeStats.high) : "—"}
                  </span>
                </span>
              </div>
              <div className="relative h-2 w-full rounded-full bg-surface-3">
                {rangeStats && (
                  <>
                    <div
                      className="h-full rounded-full bg-accent/70"
                      style={{ width: `${rangeStats.posPct}%` }}
                    />
                    <span
                      className="absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-accent bg-white"
                      style={{ left: `${rangeStats.posPct}%` }}
                    />
                  </>
                )}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2">
            <div className="rounded-[var(--radius-control)] border border-border bg-surface-0 px-2.5 py-1.5">
              <div className="truncate text-[11px] text-zinc-400">
                {t("KL / TVL", "Vol / TVL")}
              </div>
              <div className="truncate font-mono text-xs font-semibold tabular-nums text-accent">
                {(pool.reserveUsd > 0 ? pool.volume24hUsd / pool.reserveUsd : 0).toFixed(1)}×
              </div>
            </div>
            <div className="rounded-[var(--radius-control)] border border-border bg-surface-0 px-2.5 py-1.5">
              <div className="truncate text-[11px] text-zinc-400">
                {t("APR Phí", "LP APR")}
              </div>
              <div className="truncate font-mono text-xs font-semibold tabular-nums text-up">
                {Math.round(pool.estimatedBaseApr).toLocaleString("en-US")}%
              </div>
            </div>
            <div className="rounded-[var(--radius-control)] border border-border bg-surface-0 px-2.5 py-1.5">
              <div className="truncate text-[11px] text-zinc-400">
                {t("Sức khỏe", "Health")}
              </div>
              <div className="truncate font-mono text-xs font-semibold tabular-nums text-zinc-100">
                {pool.healthScore}/100
              </div>
            </div>
          </div>
        </>
      )}

      {item.kind === "whale-catalyst" && (
        <>
          <div className="flex flex-1 flex-col justify-between rounded-[var(--radius-panel)] border border-border bg-surface-0 px-3 py-2">
            <div className="flex flex-col gap-1.5">
              {whaleData ? (
                whaleData.topWhaleBuyers.slice(0, 3).map((w) => (
                  <div
                    key={w.address}
                    className="flex items-center justify-between gap-2 font-mono text-[11px] tabular-nums"
                  >
                    <span className="truncate font-semibold text-zinc-200">
                      #{w.rank} {shortenWallet(w.address)}
                    </span>
                    <span className="shrink-0 text-zinc-400">
                      {w.buyCount} {t("mua", "B")}
                    </span>
                    <span
                      className={`shrink-0 font-semibold ${
                        w.netUsd >= 0 ? "text-up" : "text-down"
                      }`}
                    >
                      {formatSignedUsd(w.netUsd)}
                    </span>
                  </div>
                ))
              ) : (
                <PanelState status="loading" compact title={tk("loadingData")} />
              )}
            </div>
            {whaleData && (
              <div className="mt-1.5 border-t border-border pt-1.5">
                <div className="mb-1 flex items-center justify-between font-mono text-[11px] tabular-nums">
                  <span className="text-up">
                    {t("Mua", "Buy")} {Math.round(whaleData.tapeSummary.buySharePct)}%
                  </span>
                  <span
                    className={
                      whaleData.tapeSummary.netFlowUsd >= 0
                        ? "text-up"
                        : "text-down"
                    }
                  >
                    {formatSignedUsd(whaleData.tapeSummary.netFlowUsd)}
                  </span>
                </div>
                <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-surface-3">
                  <div
                    className="h-full bg-up"
                    style={{
                      width: `${Math.min(96, Math.max(4, Math.round(whaleData.tapeSummary.buySharePct)))}%`,
                    }}
                  />
                  <div className="h-full flex-1 bg-down" />
                </div>
              </div>
            )}
          </div>

          <div className="grid grid-cols-3 gap-2">
            <div className="rounded-[var(--radius-control)] border border-border bg-surface-0 px-2.5 py-1.5">
              <div className="truncate text-[11px] text-zinc-400">
                {t("Dòng ròng", "Net Flow")}
              </div>
              <div
                className={`truncate font-mono text-xs font-semibold tabular-nums ${
                  whaleData && whaleData.tapeSummary.netFlowUsd < 0
                    ? "text-down"
                    : "text-up"
                }`}
              >
                {whaleData ? formatSignedUsd(whaleData.tapeSummary.netFlowUsd) : "…"}
              </div>
            </div>
            <div className="rounded-[var(--radius-control)] border border-border bg-surface-0 px-2.5 py-1.5">
              <div className="truncate text-[11px] text-zinc-400">
                {t("Đột biến #1", "Spike #1")}
              </div>
              <div className="truncate font-mono text-xs font-semibold tabular-nums text-zinc-100">
                {whaleData?.spikes[0]
                  ? `${formatSignedPct(whaleData.spikes[0].changePct)} · ${whaleData.spikes[0].volRatio.toFixed(1)}×`
                  : whaleData
                    ? t("Ổn định", "Calm")
                    : "…"}
              </div>
            </div>
            <div className="rounded-[var(--radius-control)] border border-border bg-surface-0 px-2.5 py-1.5">
              <div className="truncate text-[11px] text-zinc-400">Top 10</div>
              <div className="truncate font-mono text-xs font-semibold tabular-nums text-zinc-100">
                {whaleData?.tapeSummary.top10HolderPct != null
                  ? `${whaleData.tapeSummary.top10HolderPct.toFixed(1)}%`
                  : "—"}
              </div>
            </div>
          </div>
        </>
      )}

      {item.kind === "multi-compare" && (
        <>
          <div className="flex flex-1 flex-col justify-between rounded-[var(--radius-panel)] border border-border bg-surface-0 px-3 py-2">
            {compareItems.length > 0 ? (
              <div className="flex flex-col gap-1">
                <div className="grid grid-cols-[1.1fr_1fr_0.9fr_0.9fr_0.7fr] border-b border-border pb-1 text-[11px] text-zinc-400">
                  <span>{t("Mã", "Token")}</span>
                  <span className="text-right">{t("Giá", "Price")}</span>
                  <span className="text-right">24h</span>
                  <span className="text-right">{t("KL", "Vol")}</span>
                  <span className="text-right">RSI</span>
                </div>
                {compareItems.map((ci) => (
                  <div
                    key={ci.pool.address}
                    className="grid grid-cols-[1.1fr_1fr_0.9fr_0.9fr_0.7fr] items-center font-mono text-[11px] tabular-nums"
                  >
                    <span className="truncate font-semibold text-zinc-100">
                      {ci.pool.baseSymbol}
                    </span>
                    <span className="truncate text-right text-zinc-200">
                      {formatTokenPrice(ci.pool.priceUsd)}
                    </span>
                    <span
                      className={`truncate text-right font-semibold ${
                        ci.pool.priceChange24h >= 0 ? "text-up" : "text-down"
                      }`}
                    >
                      {formatSignedPct(ci.pool.priceChange24h)}
                    </span>
                    <span className="truncate text-right text-zinc-300">
                      {formatUsdCompact(ci.pool.volume24hUsd)}
                    </span>
                    <span className="truncate text-right text-zinc-300">
                      {ci.rsi14 !== null ? ci.rsi14.toFixed(1) : "—"}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <PanelState status="loading" compact title={tk("loadingData")} />
            )}
          </div>

          <div className="grid grid-cols-3 gap-2">
            <div className="rounded-[var(--radius-control)] border border-border bg-surface-0 px-2.5 py-1.5">
              <div className="truncate text-[11px] text-zinc-400">
                {t("Dẫn đầu KL", "Vol Leader")}
              </div>
              <div className="truncate font-mono text-xs font-semibold tabular-nums text-accent">
                {compareVolLeader
                  ? `${compareVolLeader.pool.baseSymbol} ${formatUsdCompact(compareVolLeader.pool.volume24hUsd)}`
                  : "…"}
              </div>
            </div>
            <div className="rounded-[var(--radius-control)] border border-border bg-surface-0 px-2.5 py-1.5">
              <div className="truncate text-[11px] text-zinc-400">
                {t("RSI thấp", "Lowest RSI")}
              </div>
              <div className="truncate font-mono text-xs font-semibold tabular-nums text-zinc-100">
                {compareMinRsi && compareMinRsi.rsi14 !== null
                  ? `${compareMinRsi.pool.baseSymbol} ${compareMinRsi.rsi14.toFixed(1)}`
                  : "—"}
              </div>
            </div>
            <div className="rounded-[var(--radius-control)] border border-border bg-surface-0 px-2.5 py-1.5">
              <div className="truncate text-[11px] text-zinc-400">TVL</div>
              <div className="truncate font-mono text-xs font-semibold tabular-nums text-zinc-100">
                {compareTvlLeader
                  ? `${compareTvlLeader.pool.baseSymbol} ${formatUsdCompact(compareTvlLeader.pool.reserveUsd)}`
                  : "…"}
              </div>
            </div>
          </div>
        </>
      )}

      {item.kind === "genui-app" && genUiEval && (() => {
        const { spec, evaluated } = genUiEval;
        const activeAlert = evaluated.widgets.find(
          (w): w is EvaluatedAlertWidget => w.type === "alert" && w.active
        );
        const firstGauge = evaluated.widgets.find(
          (w): w is EvaluatedGaugeWidget => w.type === "gauge"
        );
        const firstBreakdown = evaluated.widgets.find(
          (w): w is EvaluatedBreakdownWidget => w.type === "breakdown"
        );
        const AlertIcon =
          activeAlert?.severity === "danger"
            ? ShieldAlert
            : activeAlert?.severity === "warning"
              ? AlertTriangle
              : activeAlert?.severity === "ok"
                ? CheckCircle2
                : Info;

        return (
          <>
            <div className="flex flex-1 flex-col justify-between gap-2 rounded-[var(--radius-panel)] border border-border bg-surface-0 p-2.5">
              {activeAlert && (
                <div className="flex items-center justify-between gap-2 rounded-[var(--radius-control)] border border-border bg-surface-2 px-2 py-1 text-[11px] text-zinc-200">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <AlertIcon className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
                    <span className="truncate font-medium">{activeAlert.title}</span>
                  </span>
                  {activeAlert.metricFormatted && (
                    <span className="shrink-0 font-mono font-semibold tabular-nums">
                      {activeAlert.metricFormatted}
                    </span>
                  )}
                </div>
              )}

              {firstGauge ? (
                <div className="flex flex-col gap-1">
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="truncate text-zinc-300">{firstGauge.label}</span>
                    <span
                      className={`shrink-0 font-mono font-semibold tabular-nums ${previewToneClass(firstGauge.tone)}`}
                    >
                      {firstGauge.formatted}
                    </span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-surface-3">
                    <div
                      className={`h-full rounded-full ${gaugeBarClass(firstGauge.tone)}`}
                      style={{ width: `${Math.min(100, Math.max(4, firstGauge.pct))}%` }}
                    />
                  </div>
                </div>
              ) : firstBreakdown && firstBreakdown.items.length > 0 ? (
                <div className="flex flex-col gap-1">
                  <div className="truncate text-[11px] text-zinc-300">
                    {firstBreakdown.title}
                  </div>
                  <div className="flex h-2 w-full overflow-hidden rounded-full bg-surface-3">
                    {firstBreakdown.items.map((seg, idx) => (
                      <div
                        key={`${seg.label}_${idx}`}
                        className={`h-full ${GENUI_BAR_BG[seg.color] ?? "bg-accent"}`}
                        style={{ width: `${Math.max(4, seg.sharePct)}%` }}
                      />
                    ))}
                  </div>
                </div>
              ) : (
                <p className="line-clamp-2 text-[11px] text-zinc-400">
                  {spec.subtitle}
                </p>
              )}

              {spec.inputs.length > 0 && (
                <div className="grid grid-cols-2 gap-1.5">
                  {spec.inputs.slice(0, 4).map((inp) => (
                    <div
                      key={inp.key}
                      className="flex items-center justify-between gap-1 rounded-[var(--radius-control)] border border-border bg-surface-1 px-2 py-1 text-[11px]"
                    >
                      <span className="truncate text-zinc-400">{inp.label}</span>
                      <span className="shrink-0 font-mono font-semibold tabular-nums text-zinc-100">
                        {formatGenUiChipValue(
                          evaluated.values[inp.key] ?? inp.defaultValue,
                          inp,
                          t
                        )}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="grid grid-cols-3 gap-2">
              {evaluated.summaryKpis.slice(0, 3).map((kpi) => (
                <div
                  key={kpi.label}
                  className="rounded-[var(--radius-control)] border border-border bg-surface-0 px-2.5 py-1.5"
                >
                  <div className="truncate text-[11px] text-zinc-400">
                    {kpi.label}
                  </div>
                  <div
                    className={`truncate font-mono text-xs font-semibold tabular-nums ${previewToneClass(kpi.tone)}`}
                  >
                    {kpi.formatted}
                  </div>
                </div>
              ))}
            </div>
          </>
        );
      })()}

      {item.kind !== "pool-root" &&
        item.kind !== "whale-catalyst" &&
        item.kind !== "multi-compare" &&
        item.kind !== "genui-app" && (
          <div className="grid flex-1 grid-cols-3 items-center gap-2">
            {quantPreviewKpis.slice(0, 3).map((kpi) => (
              <div
                key={kpi.label}
                className="rounded-[var(--radius-control)] border border-border bg-surface-0 px-2.5 py-2"
              >
                <div className="truncate text-[11px] text-zinc-400">
                  {kpi.label}
                </div>
                <div
                  className={`mt-0.5 truncate font-mono text-xs font-semibold tabular-nums ${previewToneClass(kpi.tone)}`}
                >
                  {kpi.value}
                </div>
              </div>
            ))}
          </div>
        )}
    </div>
  );
}

function DaneonWhiteboardNodeComponent({
  data,
}: NodeProps<WhiteboardFlowNode>) {
  const { tk } = useLanguage();
  const {
    item,
    pool,
    allPools,
    isSelected,
    canDelete,
    onUpdateNode,
    onResizeNode,
    onToggleMinimize,
    onBranch,
    onDelete,
    onSelect,
    onFocusNode,
    onEvolveGenUi,
    onRunPrompt,
    walletAddress,
    walletProvider,
    onOpenWalletConnect,
    isWatchlisted,
    onToggleWatchlist,
    onSelectRelatedPool,
    onSelectMarketCoin,
    onInspectWalletAddress,
  } = data;

  // Strictly 2 clean states ONLY: Resizable Panel (default) vs Compact Preview Card (when minimized)
  const isMinimized = Boolean(item.collapsed) || item.expanded === false;
  const minDims = getMinNodeDimensions(item.kind);

  const actionsNode = (
    <ZoomCompensatedBoardActions
      nodeId={item.id}
      isMinimized={isMinimized}
      canDelete={canDelete}
      onToggleMinimize={onToggleMinimize}
      onBranch={onBranch}
      onDelete={onDelete}
    />
  );

  const handleClass =
    "!h-2.5 !w-2.5 !rounded-full !border !border-border-focus !bg-surface-2";

  return (
    <div
      onClick={() => onSelect(item.id)}
      onDoubleClick={() => onFocusNode?.(item.id)}
      data-board-node={item.id}
      data-board-node-state={isMinimized ? "preview" : "panel"}
      className={`group relative h-full w-full rounded-[var(--radius-panel)] border bg-surface-1 text-zinc-100 transition-colors ${
        isSelected ? "border-border-focus" : "border-border"
      }`}
    >
      {/* 4-Corner Resizer Handles (always available, crisp sky border on active/hover) */}
      <NodeResizer
        isVisible
        minWidth={isMinimized ? 360 : minDims.minWidth}
        minHeight={isMinimized ? 240 : minDims.minHeight}
        color="#38bdf8"
        handleClassName={`!h-2.5 !w-2.5 !rounded-[2px] !border !border-surface-0 !bg-accent transition-opacity ${
          isSelected ? "!opacity-100" : "!opacity-0 group-hover:!opacity-80"
        }`}
        lineClassName={
          isSelected
            ? "!border-border-focus"
            : "!border-transparent group-hover:!border-border"
        }
        onResizeEnd={(_event, params) => {
          onResizeNode?.(item.id, {
            x: Math.round(params.x),
            y: Math.round(params.y),
            width: Math.round(params.width),
            height: Math.round(params.height),
          });
        }}
      />

      <Handle
        type="target"
        position={Position.Left}
        className={`${handleClass} !-left-[5px]`}
      />
      <Handle
        type="source"
        position={Position.Right}
        className={`${handleClass} !-right-[5px]`}
      />

      <div className="h-full w-full overflow-hidden rounded-[calc(var(--radius-panel)-1px)]">
        {isMinimized ? (
          <CompactPreviewCard
            item={item}
            pool={pool}
            actions={actionsNode}
            onFocus={() => onFocusNode?.(item.id)}
          />
        ) : pool ? (
          <PanelRenderer
            node={item}
            pool={pool}
            allPools={allPools}
            mode="board"
            onUpdateNode={onUpdateNode}
            onRemoveNode={canDelete ? onDelete : undefined}
            onBranchNode={onBranch}
            onEvolveGenUi={onEvolveGenUi}
            onRunPrompt={onRunPrompt}
            walletAddress={walletAddress}
            walletProvider={walletProvider}
            onOpenWalletConnect={onOpenWalletConnect}
            isWatchlisted={isWatchlisted}
            onToggleWatchlist={onToggleWatchlist}
            onSelectRelatedPool={onSelectRelatedPool}
            onSelectMarketCoin={onSelectMarketCoin}
            onInspectWalletAddress={onInspectWalletAddress}
            headerActions={actionsNode}
            onCollapseToCompact={() => onToggleMinimize(item.id)}
          />
        ) : (
          <div className="flex h-full w-full flex-col">
            <div className="flex h-11 shrink-0 items-center justify-between border-b border-border bg-surface-2 px-3">
              <span className="truncate text-sm font-semibold text-zinc-100">
                {item.title}
              </span>
              {actionsNode}
            </div>
            <div className="flex flex-1 items-center justify-center p-4">
              <PanelState status="loading" title={tk("loadingData")} />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export const DaneonWhiteboardNode = memo(DaneonWhiteboardNodeComponent);
export const WHITEBOARD_NODE_TYPES = {
  daneonNode: DaneonWhiteboardNode,
} as const;
