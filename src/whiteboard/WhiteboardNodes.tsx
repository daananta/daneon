"use client";

import { memo, useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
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
  ExternalLink,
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
  Workflow,
  X,
} from "lucide-react";
import type { CrossTabIntelResponse } from "@/app/api/terminal/cross-intel/route";
import type {
  MultiCompareItem,
  MultiCompareResponse,
} from "@/app/api/terminal/compare/route";
import { PanelState } from "@/components/ui/PanelState";
import { UiTooltip } from "@/components/ui/Tooltip";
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
import {
  COMPACT_CARD_MAX_HEIGHT,
  COMPACT_CARD_MAX_WIDTH,
  COMPACT_CARD_MIN_HEIGHT,
  COMPACT_CARD_MIN_WIDTH,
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
  onOpenInGrid?: (nodeId: string) => void;
}

export type WhiteboardFlowNode = Node<WhiteboardFlowNodeData, "daneonNode">;

type PreviewTone = "neutral" | "positive" | "negative" | "warning" | "info";

interface SolanaIntelScorePayload {
  riskScore?: number | null;
  verdict?: string;
}

function AlertSeverityIcon({
  severity,
  className,
}: {
  severity?: EvaluatedAlertWidget["severity"];
  className?: string;
}) {
  if (severity === "danger") {
    return <ShieldAlert className={className} aria-hidden="true" />;
  }
  if (severity === "warning") {
    return <AlertTriangle className={className} aria-hidden="true" />;
  }
  if (severity === "ok") {
    return <CheckCircle2 className={className} aria-hidden="true" />;
  }
  return <Info className={className} aria-hidden="true" />;
}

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
    case "new-tab":
      return <Sparkles className={className} aria-hidden="true" />;
    case "portfolio":
      return <PieChart className={className} aria-hidden="true" />;
    case "execution-flow":
      return <Workflow className={className} aria-hidden="true" />;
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

function formatCompactGenUiInputValue(val: number, unit?: string): string {
  if (!Number.isFinite(val)) return "—";
  const u = (unit ?? "").trim();
  if (u === "$" || u.toUpperCase() === "USD") {
    return formatUsdCompact(val);
  }
  if (u === "%") {
    return `${val.toLocaleString("en-US", { maximumFractionDigits: 1 })}%`;
  }
  if (u === "₫" || u.toUpperCase() === "VND") {
    const abs = Math.abs(val);
    if (abs >= 1_000_000_000) {
      return `${(val / 1_000_000_000).toLocaleString("en-US", { maximumFractionDigits: 1 })}B ₫`;
    }
    if (abs >= 1_000_000) {
      return `${(val / 1_000_000).toLocaleString("en-US", { maximumFractionDigits: 1 })}M ₫`;
    }
    return `${Math.round(val).toLocaleString("en-US")} ₫`;
  }
  const num = val.toLocaleString("en-US", { maximumFractionDigits: 2 });
  return u ? `${num} ${u}` : num;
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
  floating = false,
  canDelete,
  onToggleMinimize,
  onOpenInGrid,
  onBranch,
  onDelete,
}: {
  nodeId: string;
  isMinimized: boolean;
  floating?: boolean;
  canDelete: boolean;
  onToggleMinimize: (nodeId: string) => void;
  onOpenInGrid?: (nodeId: string) => void;
  onBranch: (nodeId: string) => void;
  onDelete: (nodeId: string) => void;
}) {
  const { t } = useLanguage();
  const scale = useViewportStore((s) => {
    if (!floating) return 1;
    const z = s.transform[2];
    if (!Number.isFinite(z) || z >= 0.48) return 1;
    // Base button is 28px; compensate so visual screen target stays >= 26px when floating (<48%, even 25%)
    const raw = Math.min(3.8, Math.max(1, 26 / (28 * Math.max(z, 0.2))));
    return Math.round(raw * 20) / 20;
  });

  return (
    <div
      data-board-node-actions={nodeId}
      data-actions-floating={floating ? "true" : "false"}
      className={
        floating
          ? "nodrag nopan absolute -top-2 right-0 z-50 flex shrink-0 items-center gap-1 rounded-[var(--radius-panel)] border border-border bg-surface-1/95 px-1.5 py-1 shadow-xl backdrop-blur-sm"
          : "nodrag nopan relative z-30 flex shrink-0 items-center gap-1"
      }
      style={
        floating
          ? {
              transform: `translateY(-100%) scale(${scale})`,
              transformOrigin: "bottom right",
            }
          : undefined
      }
    >
      {onOpenInGrid && (
        <UiTooltip content={t("Mở trong Lưới", "Open in Grid")}>
          <button
            type="button"
            data-open-in-grid-node={nodeId}
            aria-label={t("Mở trong Lưới", "Open in Grid")}
            onClick={(e) => {
              e.stopPropagation();
              onOpenInGrid(nodeId);
            }}
            className="flex h-7 w-7 items-center justify-center rounded-[var(--radius-control)] border border-border bg-surface-1 text-accent transition-colors hover:border-border-focus hover:bg-surface-3 hover:text-zinc-100"
          >
            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </UiTooltip>
      )}

      <UiTooltip
        content={
          isMinimized
            ? t("Mở rộng trên Bảng", "Expand on Board")
            : t("Thu gọn chỉ số", "Compact metrics")
        }
      >
        <button
          type="button"
          data-toggle-minimize-node={nodeId}
          aria-label={
            isMinimized
              ? t("Mở rộng trên Bảng", "Expand on Board")
              : t("Thu gọn chỉ số", "Compact metrics")
          }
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
 * Refined Compact Metrics Card (DEFAULT mode for every node on Board View).
 * Displays clean high-value metrics mirroring Grid tabs with zero mini candlestick charts.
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
  const solanaIntelQuery = useQuery<SolanaIntelScorePayload, Error>({
    queryKey: ["solana-intel", pool?.baseMint ?? ""],
    queryFn: async () => {
      if (!pool?.baseMint || !pool.address) return {};
      const qs = new URLSearchParams({
        mint: pool.baseMint,
        pool: pool.address,
        symbol: pool.baseSymbol,
      });
      const res = await fetch(`/api/solana-intel?${qs.toString()}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return (await res.json()) as SolanaIntelScorePayload;
    },
    enabled:
      item.kind === "pool-root" && Boolean(pool?.baseMint && pool?.address),
    staleTime: 60_000,
    retry: 1,
  });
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
  const securityVerdict = solanaIntelQuery.data?.verdict ?? null;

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

  // Quant / custom-calc preview KPIs + concise summary note
  const quantPreview = useMemo<{
    kpis: Array<{ label: string; value: string; tone: PreviewTone }>;
    summary: string;
  }>(() => {
    if (item.kind === "custom-calc") {
      const cfg =
        item.customCalc ?? createDefaultCustomCalcConfig("goal-seek-lp", pool);
      const evaluated = evaluateCustomCalc(cfg, pool);
      return {
        kpis: evaluated.kpis,
        summary: evaluated.detailLine,
      };
    }
    if (!pool) return { kpis: [], summary: "" };
    const { params } = item;
    switch (item.kind) {
      case "safety-xray": {
        const exec = computeExecutionQuality(pool, params.capitalUsd);
        return {
          kpis: [
            {
              label: t("Bảo mật", "Verdict"),
              value:
                securityVerdict === "Clean"
                  ? t("An toàn", "Safe")
                  : securityVerdict === "High Risk"
                    ? t("Nguy hiểm", "High Risk")
                    : t("Cẩn trọng", "Caution"),
              tone:
                securityVerdict === "Clean"
                  ? "positive"
                  : securityVerdict === "High Risk"
                    ? "negative"
                    : "warning",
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
            {
              label: t("Trượt giá", "Impact"),
              value: `${exec.estimatedSlippagePct.toFixed(2)}%`,
              tone:
                exec.estimatedSlippagePct < 1
                  ? "positive"
                  : exec.estimatedSlippagePct < 2.5
                    ? "warning"
                    : "negative",
            },
          ],
          summary: `${pool.healthLabel} · ${pool.dexName} · ${t("Phí", "Fee")} ${(pool.feeTierBps / 100).toFixed(2)}%`,
        };
      }
      case "jupiter-routing": {
        const exec = computeExecutionQuality(pool, params.capitalUsd);
        return {
          kpis: [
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
              tone: exec.recommendedSplits === 1 ? "positive" : "warning",
            },
            {
              label: t("Quy mô", "Order"),
              value: formatUsdCompact(params.capitalUsd),
              tone: "neutral",
            },
          ],
          summary: `${t("Mỗi lệnh", "Per split")}: ${formatUsdCompact(params.capitalUsd / Math.max(1, exec.recommendedSplits))} · TVL ${formatUsdCompact(pool.reserveUsd)}`,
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
        return {
          kpis: [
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
            {
              label: t("Hiệu suất", "Cap Eff."),
              value: `${lp.capitalEfficiency.toFixed(1)}×`,
              tone: "info",
            },
            {
              label: t("Khung giá", "Range"),
              value: `${params.rangeMinPct}%/+${params.rangeMaxPct}%`,
              tone: "neutral",
            },
          ],
          summary: `${t("Phí 30N", "30d Fees")}: +${formatUsdCompact(lp.estFees30dUsd)} · ${t("IL biên dưới", "Min IL")}: ${formatSignedPct(lp.ilAtMinPct)}`,
        };
      }
      case "rwa-basket": {
        const activeW = Math.max(
          0,
          100 - params.goldWeightPct - params.usdcWeightPct
        );
        const basket = computeBasketBacktest({
          candles: buildPreviewCandles(pool, params.horizonDays),
          activeWeightPct: activeW,
          goldWeightPct: params.goldWeightPct,
          usdcWeightPct: params.usdcWeightPct,
        });
        return {
          kpis: [
            {
              label: t("Tỷ trọng", "Mix"),
              value: `${activeW}/${params.goldWeightPct}/${params.usdcWeightPct}%`,
              tone: "info",
            },
            {
              label: "Alpha",
              value: formatSignedPct(basket.alphaPct),
              tone: basket.alphaPct >= 0 ? "positive" : "negative",
            },
            {
              label: t("Lợi nhuận", "Return"),
              value: formatSignedPct(basket.basketReturnPct),
              tone: basket.basketReturnPct >= 0 ? "positive" : "negative",
            },
            {
              label: t("Vốn", "Capital"),
              value: formatUsdCompact(params.capitalUsd),
              tone: "neutral",
            },
          ],
          summary: `${pool.baseSymbol} ${activeW}% + PAXG ${params.goldWeightPct}% + USDC ${params.usdcWeightPct}% · ${params.horizonDays}d`,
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
          kpis: [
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
              label: t("Có khiên", "Hedged"),
              value: formatSignedUsd(shock.hedgedPnlUsd),
              tone: shock.hedgedPnlUsd < 0 ? "negative" : "positive",
            },
            {
              label: t("Cứu lỗ", "Saved"),
              value: `+${formatUsdCompact(shock.drawdownSavedUsd)}`,
              tone: "positive",
            },
          ],
          summary: `${t("Phòng thủ", "Hedge shift")} ${params.hedgeShiftPct}% · ${t("Vốn", "Capital")} ${formatUsdCompact(params.capitalUsd)}`,
        };
      }
      default:
        return { kpis: [], summary: "" };
    }
  }, [item, pool, buyPct, securityVerdict, t]);

  const compareItems: MultiCompareItem[] = (compareData?.items ?? []).slice(0, 4);
  const latestCatalyst = whaleData?.timeline[0] ?? null;

  const headerTitle =
    item.kind === "pool-root" && pool
      ? `${pool.baseSymbol} / ${pool.quoteSymbol}`
      : item.title;

  const headerSubtitle =
    item.kind === "pool-root" && pool
      ? pool.dexName
      : item.kind === "genui-app" && pool
        ? `${pool.baseSymbol}/${pool.quoteSymbol} · ${genUiEval?.spec.badge ?? kindLabel}`
        : item.kind === "multi-compare" && compareItems.length > 0
          ? `${compareItems.length} ${t("token trực tiếp", "live tokens")}`
          : item.kind === "whale-catalyst" && whaleData
            ? `${whaleData.baseSymbol}/${whaleData.quoteSymbol} · ${formatTokenPrice(whaleData.priceUsd)}`
            : pool
              ? `${pool.baseSymbol}/${pool.quoteSymbol} · ${kindLabel}`
              : kindLabel;

  return (
    <div
      data-preview-card={item.kind}
      onDoubleClick={(e) => {
        e.stopPropagation();
        onFocus?.();
      }}
      className="flex h-full w-full flex-col justify-start gap-2.5 overflow-hidden bg-surface-1 p-3.5 select-none"
    >
      {/* Header Row: Neutral Icon + Title + Subtitle | Zoom-Compensated Actions */}
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {item.kind === "pool-root" && pool?.baseImageUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={pool.baseImageUrl}
              alt={pool.baseSymbol}
              referrerPolicy="no-referrer"
              className="h-7 w-7 shrink-0 rounded-full border border-border bg-surface-0 object-cover"
            />
          ) : (
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-border bg-surface-2 text-zinc-200">
              <NodeKindIcon kind={item.kind} className="h-4 w-4" />
            </span>
          )}
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <h2 className="truncate text-sm leading-tight font-semibold tracking-tight text-zinc-100">
                {headerTitle}
              </h2>
              {item.kind === "pool-root" && pool && (
                <span className="shrink-0 rounded-[var(--radius-control)] border border-border bg-surface-2 px-1.5 py-0.5 text-[11px] font-medium text-zinc-300">
                  {pool.dexName.split(" ")[0]}
                </span>
              )}
            </div>
            {item.kind !== "pool-root" && (
              <div className="truncate text-[11px] leading-tight text-zinc-400">
                {headerSubtitle}
              </div>
            )}
          </div>
        </div>

        {actions}
      </div>

      {/* 1. POOL-ROOT: Hero Live Price + 24h Δ | Order-Flow Bar | 4 Clean KPI Cells */}
      {item.kind === "pool-root" && pool && (
        <>
          <div className="flex items-baseline justify-between gap-2">
            <span className="font-mono text-xl font-bold tracking-tight tabular-nums text-zinc-50">
              {formatTokenPrice(spotPrice)}
            </span>
            <span
              className={`rounded-[var(--radius-control)] border px-2 py-0.5 font-mono text-xs font-semibold tabular-nums ${
                change24h >= 0
                  ? "border-up/35 bg-up/10 text-up"
                  : "border-down/35 bg-down/10 text-down"
              }`}
            >
              {formatSignedPct(change24h)} (24h)
            </span>
          </div>

          <div className="rounded-[var(--radius-control)] border border-border bg-surface-0 px-2.5 py-2">
            <div className="mb-1.5 flex items-center justify-between gap-2 font-mono text-[11px] tabular-nums">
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

          <div className="grid grid-cols-4 gap-1.5">
            <div className="rounded-[var(--radius-control)] border border-border bg-surface-0 px-2 py-1.5">
              <div className="truncate text-[11px] text-zinc-400">
                {t("KL 24h", "24h Vol")}
              </div>
              <div className="mt-0.5 truncate font-mono text-xs font-semibold tabular-nums text-zinc-100">
                {formatUsdCompact(pool.volume24hUsd)}
              </div>
            </div>
            <div className="rounded-[var(--radius-control)] border border-border bg-surface-0 px-2 py-1.5">
              <div className="truncate text-[11px] text-zinc-400">TVL</div>
              <div className="mt-0.5 truncate font-mono text-xs font-semibold tabular-nums text-zinc-100">
                {formatUsdCompact(pool.reserveUsd)}
              </div>
            </div>
            <div className="rounded-[var(--radius-control)] border border-border bg-surface-0 px-2 py-1.5">
              <div className="truncate text-[11px] text-zinc-400">
                {t("KL/TVL", "Vol/TVL")}
              </div>
              <div className="mt-0.5 truncate font-mono text-xs font-semibold tabular-nums text-accent">
                {(pool.reserveUsd > 0
                  ? pool.volume24hUsd / pool.reserveUsd
                  : 0
                ).toFixed(1)}
                ×
              </div>
            </div>
            <div
              title={
                securityVerdict
                  ? `${t("Phán quyết on-chain", "On-chain Verdict")}: ${
                      securityVerdict === "Clean"
                        ? t("AN TOÀN", "SAFE")
                        : securityVerdict === "Caution"
                          ? t("CẨN TRỌNG", "CAUTION")
                          : t("NGUY HIỂM", "HIGH RISK")
                    }`
                  : t("Đang kiểm tra on-chain...", "Running on-chain checks...")
              }
              className="rounded-[var(--radius-control)] border border-border bg-surface-0 px-2 py-1.5"
            >
              <div className="truncate text-[11px] text-zinc-400">
                {t("Bảo mật", "Security")}
              </div>
              <div
                className={`mt-0.5 truncate font-sans text-xs font-semibold ${
                  securityVerdict === null
                    ? "text-zinc-400"
                    : securityVerdict === "Clean"
                      ? "text-up"
                      : securityVerdict === "Caution"
                        ? "text-amber-300"
                        : "text-down"
                }`}
              >
                {securityVerdict === "Clean"
                  ? t("An toàn", "Safe")
                  : securityVerdict === "Caution"
                    ? t("Cẩn trọng", "Caution")
                    : securityVerdict === "High Risk"
                      ? t("Nguy hiểm", "High Risk")
                      : "—"}
              </div>
            </div>
          </div>
        </>
      )}

      {/* 2. WHALE-CATALYST: Tight Non-Void Net Flow + Top 3 Wallets + Latest Catalyst Headline */}
      {item.kind === "whale-catalyst" && (
        <div className="flex flex-col justify-start gap-2">
          <div className="flex flex-col justify-start gap-2 rounded-[var(--radius-control)] border border-border bg-surface-0 px-2.5 py-2">
            {whaleData ? (
              <>
                <div className="flex items-center justify-between gap-2 border-b border-border pb-1.5 font-mono text-[11px] tabular-nums">
                  <span className="font-sans font-medium text-zinc-400">
                    {t("Dòng ròng cá voi", "Net Whale Flow")}
                  </span>
                  <div className="flex items-center gap-2">
                    <span className="text-up">
                      {t("Mua", "Buy")}{" "}
                      {Math.round(whaleData.tapeSummary.buySharePct)}%
                    </span>
                    <span
                      className={`font-semibold ${
                        whaleData.tapeSummary.netFlowUsd >= 0
                          ? "text-up"
                          : "text-down"
                      }`}
                    >
                      {formatSignedUsd(whaleData.tapeSummary.netFlowUsd)}
                    </span>
                  </div>
                </div>

                <div className="flex flex-col gap-1.5">
                  {whaleData.topWhaleBuyers.slice(0, 3).map((w) => (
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
                  ))}
                  {whaleData.topWhaleBuyers.length === 0 && (
                    <span className="text-[11px] text-zinc-400">
                      {t("Chưa phát hiện ví gom ròng", "No net accumulators")}
                    </span>
                  )}
                </div>
              </>
            ) : (
              <PanelState status="loading" compact title={tk("loadingData")} />
            )}
          </div>

          <div className="flex items-center justify-between gap-2 rounded-[var(--radius-control)] border border-border bg-surface-0 px-2.5 py-1.5 text-[11px]">
            <span className="truncate text-zinc-300">
              {latestCatalyst
                ? latestCatalyst.title
                : whaleData
                  ? t("Chưa có sự kiện đột biến mới", "No recent catalyst alerts")
                  : tk("loadingData")}
            </span>
            {whaleData?.spikes[0] && (
              <span
                className={`shrink-0 font-mono font-semibold tabular-nums ${
                  whaleData.spikes[0].direction === "up"
                    ? "text-up"
                    : "text-down"
                }`}
              >
                {formatSignedPct(whaleData.spikes[0].changePct)} ·{" "}
                {whaleData.spikes[0].volRatio.toFixed(1)}×
              </span>
            )}
          </div>
        </div>
      )}

      {/* 3. MULTI-COMPARE: Compact Live Leaderboard (Symbol, Price, 24h Δ, KL/TVL, RSI-14) */}
      {item.kind === "multi-compare" && (
        <div className="flex flex-col rounded-[var(--radius-control)] border border-border bg-surface-0 px-2.5 py-2">
          {compareItems.length > 0 ? (
            <div className="flex flex-col gap-1.5">
              <div className="grid grid-cols-[1.15fr_1fr_0.9fr_0.85fr_0.75fr] border-b border-border pb-1 text-[11px] font-medium text-zinc-400">
                <span>{t("Mã", "Token")}</span>
                <span className="text-right">{t("Giá", "Price")}</span>
                <span className="text-right">24h</span>
                <span className="text-right">{t("KL/TVL", "V/TVL")}</span>
                <span className="text-right">RSI-14</span>
              </div>
              {compareItems.map((ci) => (
                <div
                  key={ci.pool.address}
                  className="grid grid-cols-[1.15fr_1fr_0.9fr_0.85fr_0.75fr] items-center font-mono text-[11px] tabular-nums"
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
                  <span className="truncate text-right text-accent">
                    {ci.volToTvl.toFixed(1)}×
                  </span>
                  <span
                    className={`truncate text-right font-semibold ${
                      ci.rsi14 === null
                        ? "text-zinc-500"
                        : ci.rsi14 <= 30
                          ? "text-up"
                          : ci.rsi14 >= 70
                            ? "text-down"
                            : "text-zinc-200"
                    }`}
                  >
                    {ci.rsi14 !== null ? ci.rsi14.toFixed(1) : "—"}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <PanelState status="loading" compact title={tk("loadingData")} />
          )}
        </div>
      )}

      {/* 4. GENUI-APP: Math-Verified Badge / Guardrail Status + Param Count + Top 3–4 Live Evaluated KPIs */}
      {item.kind === "genui-app" &&
        genUiEval &&
        (() => {
          const { spec, evaluated } = genUiEval;
          const activeAlert = evaluated.widgets.find(
            (w): w is EvaluatedAlertWidget => w.type === "alert" && w.active
          );
          const hasRiskAlert =
            activeAlert?.severity === "danger" ||
            activeAlert?.severity === "warning";
          const mathAudit = item.genUiApp?.mathAudit ?? spec.mathAudit;
          const isMathVerified = Boolean(mathAudit?.verified);
          const kpis = evaluated.summaryKpis.slice(0, 4);
          const guardrailTone =
            activeAlert?.severity === "danger"
              ? "border-down/40 bg-down/10 text-down"
              : activeAlert?.severity === "warning"
                ? "border-amber-400/40 bg-amber-400/10 text-amber-300"
                : "border-up/35 bg-up/10 text-up";
          const mathAuditTooltip = mathAudit
            ? `${mathAudit.checksPassed}/${mathAudit.checksTotal} PASS · ${mathAudit.boundaryPointsTested.toLocaleString("en-US")} ${t("điểm biên", "boundary pts")}`
            : undefined;

          return (
            <>
              <div className="flex items-center justify-between gap-1.5">
                <div className="flex min-w-0 items-center gap-1.5">
                  {(!isMathVerified || hasRiskAlert) && (
                    <span
                      className={`inline-flex min-w-0 items-center gap-1.5 rounded-[var(--radius-control)] border px-2 py-0.5 text-[11px] font-medium ${guardrailTone}`}
                    >
                      <AlertSeverityIcon
                        severity={activeAlert?.severity ?? "ok"}
                        className="h-3.5 w-3.5 shrink-0"
                      />
                      <span className="truncate">
                        {activeAlert
                          ? activeAlert.title
                          : t("Cảnh báo an toàn", "Guardrails clear")}
                      </span>
                    </span>
                  )}
                  {isMathVerified && (
                    <span
                      data-testid="board-math-verified-badge"
                      title={mathAuditTooltip}
                      className="inline-flex shrink-0 items-center gap-1 rounded-[var(--radius-control)] border border-up/25 bg-up/10 px-2 py-0.5 text-[11px] font-medium text-up"
                    >
                      <span className="whitespace-nowrap">
                        {t("✓ Đã kiểm chứng toán", "✓ Math Verified")}
                      </span>
                    </span>
                  )}
                </div>
                <span className="shrink-0 rounded-[var(--radius-control)] border border-border bg-surface-0 px-2 py-0.5 font-mono text-[11px] tabular-nums text-zinc-300">
                  {spec.inputs.length} {t("thông số", "params")}
                </span>
              </div>

              <div
                className={`grid gap-1.5 ${
                  kpis.length === 3 ? "grid-cols-3" : "grid-cols-2"
                }`}
              >
                {kpis.map((kpi) => (
                  <div
                    key={kpi.label}
                    className="flex flex-col justify-center rounded-[var(--radius-control)] border border-border bg-surface-0 px-3 py-2"
                  >
                    <div className="truncate text-[11px] leading-none text-zinc-400">
                      {kpi.label}
                    </div>
                    <div
                      className={`mt-1 truncate font-mono text-sm leading-tight font-semibold tabular-nums ${previewToneClass(kpi.tone)}`}
                    >
                      {kpi.formatted}
                    </div>
                  </div>
                ))}
              </div>

              {spec.inputs.length > 0 && (
                <div
                  data-testid="board-genui-inputs-strip"
                  className="flex items-center gap-2 overflow-hidden rounded-[var(--radius-control)] border border-border bg-surface-0 px-2.5 py-1 text-[11px] leading-tight text-zinc-400"
                >
                  {spec.inputs.slice(0, 3).map((inp, idx) => {
                    const currentVal =
                      evaluated.values[inp.key] ?? inp.defaultValue;
                    const formattedVal = formatCompactGenUiInputValue(
                      currentVal,
                      inp.unit
                    );
                    return (
                      <span
                        key={inp.key}
                        className="flex min-w-0 items-center gap-1"
                        title={`${inp.label}: ${formattedVal}`}
                      >
                        {idx > 0 && (
                          <span
                            className="shrink-0 text-zinc-600"
                            aria-hidden="true"
                          >
                            ·
                          </span>
                        )}
                        <span className="truncate">{inp.label}</span>
                        <span className="shrink-0 font-mono font-medium tabular-nums text-zinc-200">
                          {formattedVal}
                        </span>
                      </span>
                    );
                  })}
                </div>
              )}
            </>
          );
        })()}

      {/* 5. EXECUTION-FLOW: Compact Multi-Protocol Solana Step Preview */}
      {item.kind === "execution-flow" && (
        <div className="flex flex-col gap-1.5">
          {item.executionFlowConfig && item.executionFlowConfig.steps.length > 0 ? (
            item.executionFlowConfig.steps.slice(0, 3).map((step) => (
              <div
                key={step.id}
                className="flex items-center justify-between gap-2 rounded-[var(--radius-control)] border border-border bg-surface-0 px-2.5 py-1.5 text-[11px]"
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-border-focus bg-accent/15 font-mono text-[11px] font-semibold text-accent">
                    {step.stepNumber}
                  </span>
                  <span className="truncate font-medium text-zinc-200">
                    {locale === "vi" ? step.titleVi : step.titleEn}
                  </span>
                </span>
                <span className="shrink-0 font-mono tabular-nums text-zinc-300">
                  {step.protocol === "solana-audit"
                    ? "RPC"
                    : formatUsdCompact(step.amountUsd)}
                </span>
              </div>
            ))
          ) : (
            <div className="rounded-[var(--radius-control)] border border-border bg-surface-0 px-2.5 py-2 text-[11px] text-zinc-400">
              {t(
                "Luồng mô phỏng đa giao thức Solana Mainnet",
                "Multi-protocol Solana Mainnet execution pipeline"
              )}
            </div>
          )}
        </div>
      )}

      {/* 6. ALL 6 QUANT / CUSTOM-CALC CARDS: 3–4 Computed KPI Cells + Concise Summary Note */}
      {item.kind !== "pool-root" &&
        item.kind !== "whale-catalyst" &&
        item.kind !== "multi-compare" &&
        item.kind !== "genui-app" &&
        item.kind !== "execution-flow" &&
        item.kind !== "new-tab" && (
          <>
            <div
              className={`grid gap-1.5 ${
                quantPreview.kpis.length === 3 ? "grid-cols-3" : "grid-cols-2"
              }`}
            >
              {quantPreview.kpis.slice(0, 4).map((kpi) => (
                <div
                  key={kpi.label}
                  className="flex flex-col justify-center rounded-[var(--radius-control)] border border-border bg-surface-0 px-3 py-2"
                >
                  <div className="truncate text-[11px] leading-none text-zinc-400">
                    {kpi.label}
                  </div>
                  <div
                    className={`mt-1 truncate font-mono text-sm leading-tight font-semibold tabular-nums ${previewToneClass(kpi.tone)}`}
                  >
                    {kpi.value}
                  </div>
                </div>
              ))}
            </div>
            {quantPreview.summary && (
              <div className="truncate rounded-[var(--radius-control)] border border-border bg-surface-0 px-2.5 py-1.5 text-[11px] leading-tight text-zinc-400">
                {quantPreview.summary}
              </div>
            )}
          </>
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
    onOpenInGrid,
  } = data;

  // Board View ALWAYS defaults to compact refined metrics card unless explicitly expanded via `boardExpanded`
  const isBoardExpanded = Boolean(item.boardExpanded);
  const isMinimized = !isBoardExpanded;
  const minDims = getMinNodeDimensions(item.kind);
  // Below 48% zoom, float inverse-scaled action toolbar cleanly ABOVE the card so it never covers card title/metrics
  const isFloatingActions = useViewportStore((s) => s.transform[2] < 0.48);

  const inlineActionsNode = isFloatingActions ? null : (
    <ZoomCompensatedBoardActions
      nodeId={item.id}
      isMinimized={isMinimized}
      floating={false}
      canDelete={canDelete}
      onToggleMinimize={onToggleMinimize}
      onOpenInGrid={onOpenInGrid}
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
        isMinimized
          ? isSelected
            ? "border-border-focus shadow-[0_8px_24px_rgba(15,23,42,0.18)] ring-1 ring-inset ring-white/10"
            : "border-white/12 shadow-[0_8px_24px_rgba(15,23,42,0.16)] ring-1 ring-inset ring-white/5"
          : isSelected
            ? "border-border-focus shadow-[0_12px_32px_rgba(15,23,42,0.22)]"
            : "border-border shadow-[0_10px_28px_rgba(15,23,42,0.18)]"
      }`}
    >
      {/* Floating Zoom-Compensated Action Bar OUTSIDE above top-right edge when zoom < 48% */}
      {isFloatingActions && (
        <ZoomCompensatedBoardActions
          nodeId={item.id}
          isMinimized={isMinimized}
          floating
          canDelete={canDelete}
          onToggleMinimize={onToggleMinimize}
          onOpenInGrid={onOpenInGrid}
          onBranch={onBranch}
          onDelete={onDelete}
        />
      )}

      {/* 4-Corner Resizer Handles (always available, crisp sky border on active/hover) */}
      <NodeResizer
        isVisible
        minWidth={isMinimized ? COMPACT_CARD_MIN_WIDTH : minDims.minWidth}
        minHeight={isMinimized ? COMPACT_CARD_MIN_HEIGHT : minDims.minHeight}
        maxWidth={isMinimized ? COMPACT_CARD_MAX_WIDTH : undefined}
        maxHeight={isMinimized ? COMPACT_CARD_MAX_HEIGHT : undefined}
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
          const rect = {
            x: Math.round(params.x),
            y: Math.round(params.y),
            width: Math.round(params.width),
            height: Math.round(params.height),
          };
          requestAnimationFrame(() => {
            onResizeNode?.(item.id, rect);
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

      <div className="h-full min-h-0 w-full overflow-hidden rounded-[calc(var(--radius-panel)-1px)]">
        {isMinimized ? (
          <CompactPreviewCard
            item={item}
            pool={pool}
            actions={inlineActionsNode}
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
            headerActions={inlineActionsNode ?? undefined}
            onCollapseToCompact={() => onToggleMinimize(item.id)}
          />
        ) : (
          <div className="flex h-full w-full flex-col">
            <div className="flex h-11 shrink-0 items-center justify-between border-b border-border bg-surface-2 px-3">
              <span className="truncate text-sm font-semibold text-zinc-100">
                {item.title}
              </span>
              {inlineActionsNode}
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
