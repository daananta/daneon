"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import * as Popover from "@radix-ui/react-popover";
import { useQuery } from "@tanstack/react-query";
import {
  createDockview,
  type DockviewApi,
  type GroupPanelPartInitParameters,
  type IContentRenderer,
  type IHeaderActionsRenderer,
  type SerializedDockview,
} from "dockview";
import {
  Activity,
  Coins,
  LayoutGrid,
  PanelBottom,
  PanelRight,
  Plus,
  Radar,
  Sparkles,
} from "lucide-react";
import { toast } from "sonner";
import type { SolanaPool } from "@/lib/types";
import type { ParsedSlashCommand } from "@/lib/commands";
import type { SolanaInjectedProvider } from "@/lib/solana-wallet-client";
import type { TerminalCoinOverview, TerminalPoolDetail } from "@/terminal/types";
import type { WhiteboardGraphState, WhiteboardNodeItem } from "@/whiteboard/types";
import { useWorkbenchStore } from "@/store/workbenchStore";
import { useLanguage } from "@/lib/i18n";
import { PanelState } from "@/components/ui/PanelState";
import { TerminalHeaderStrip } from "@/components/terminal/TerminalHeaderStrip";
import { TerminalRightStats } from "@/components/terminal/TerminalRightStats";
import { TerminalBottomTabs } from "@/components/terminal/TerminalBottomTabs";
import { PanelRenderer } from "@/panels/PanelRenderer";
import type { LivePriceTickEvent } from "@/components/terminal/TradingViewChart";

const TradingViewChart = dynamic(
  () => import("@/components/terminal/TradingViewChart"),
  {
    ssr: false,
    loading: () => (
      <div className="flex h-full w-full items-center justify-center bg-surface-1">
        <PanelState status="loading" compact />
      </div>
    ),
  }
);

const CORE_CHART_ID = "dock_chart";
const CORE_STATS_ID = "dock_stats";
const CORE_TRADES_ID = "dock_trades";
const DYNAMIC_PANEL_PREFIX = "node:";

export interface DockPaneVisibility {
  chart: boolean;
  bottom: boolean;
  stats: boolean;
}

export interface DockviewWorkspaceHandle {
  getLayoutJson: () => Record<string, unknown> | null;
  applyLayoutJson: (layout: Record<string, unknown> | null) => void;
  resetLayout: () => void;
  activatePanelForNode: (nodeId: string) => void;
  toggleBottomPanel: () => void;
  toggleStatsPanel: () => void;
  ensureChartPanel: () => void;
}

export interface DockviewWorkspaceProps {
  isVisible?: boolean;
  graph: WhiteboardGraphState;
  pools: SolanaPool[];
  activePool: SolanaPool | null;
  activePoolAddress: string;
  initialLayoutJson: Record<string, unknown> | null;
  focusNodeRequest: { nodeId: string; seq: number } | null;
  onLayoutChange: (layout: Record<string, unknown> | null) => void;
  onPaneVisibilityChange?: (visibility: DockPaneVisibility) => void;
  onOpenCoinPickerForNewTab?: () => void;
  onRunSlashCommand?: (cmd: ParsedSlashCommand) => void;
  onOpenAiSidebar?: () => void;
  onUpdateNode: (
    nodeId: string,
    updater: (prev: WhiteboardNodeItem) => WhiteboardNodeItem
  ) => void;
  onRemoveNode: (nodeId: string) => void;
  onBranchNode: (nodeId: string) => void;
  onEvolveGenUi: (nodeId: string) => void;
  onRunPrompt: (prompt: string) => void;
  onSelectNode: (nodeId: string | null) => void;
  walletAddress?: string | null;
  walletProvider?: SolanaInjectedProvider | null;
  onOpenWalletConnect?: () => void;
  isWatchlisted: (poolAddress: string) => boolean;
  onToggleWatchlist: (pool: SolanaPool) => void;
  onSelectRelatedPool: (poolAddress: string, name?: string) => void;
  onSelectMarketCoin: (symbol: string) => void;
  onInspectWalletAddress: (address: string) => void;
  onHandleReady?: (handle: DockviewWorkspaceHandle | null) => void;
}

interface PortalPanelEntry {
  id: string;
  component: string;
  element: HTMLDivElement;
  params: Record<string, unknown>;
}

interface HeaderActionHostEntry {
  id: string;
  groupId: string;
  element: HTMLDivElement;
}

function localizeNodeTitle(
  node: WhiteboardNodeItem,
  locale: "vi" | "en"
): string {
  const isVi = locale === "vi";
  if (node.kind === "multi-compare") {
    if (node.compareConfig?.preset === "ai-meme") {
      return isVi ? "So sánh Top 3 Memecoin AI" : "Top 3 Solana AI Memes";
    }
    if (node.compareConfig?.preset === "rwa") {
      return isVi ? "So sánh Top 3 RWA Solana" : "Top 3 Solana RWA";
    }
    if (node.compareConfig?.symbols && node.compareConfig.symbols.length > 0) {
      return `${isVi ? "So sánh" : "Compare"}: ${node.compareConfig.symbols.join(" · ")}`;
    }
    if (node.title.startsWith("So sánh:") && !isVi) {
      return node.title.replace(/^So sánh:/, "Compare:");
    }
    if (node.title.startsWith("Compare:") && isVi) {
      return node.title.replace(/^Compare:/, "So sánh:");
    }
    return isVi ? "So sánh Top Solana" : "Top Solana Compare";
  }

  if (node.kind === "whale-catalyst") {
    const sym =
      node.whaleConfig?.symbol ||
      node.title.split("·").pop()?.trim() ||
      "SOL";
    return `${isVi ? "Cá voi & Nến đột biến" : "Whales & Catalysts"} · ${sym}`;
  }

  return node.title;
}

interface PoolFullPayload {
  poolDetail: TerminalPoolDetail | null;
  coinOverview: TerminalCoinOverview | null;
}

interface DockCoinChartPaneProps {
  pool: SolanaPool | null;
  isWatchlisted: (poolAddress: string) => boolean;
  onToggleWatchlist: (pool: SolanaPool) => void;
}

function DockCoinChartPane({
  pool,
  isWatchlisted,
  onToggleWatchlist,
}: DockCoinChartPaneProps) {
  const { t } = useLanguage();
  const poolAddress = pool?.address ?? "";
  const [liveTickState, setLiveTickState] = useState<{
    address: string;
    priceUsd: number;
    direction: "up" | "down" | "flat";
  } | null>(null);

  const poolFullQuery = useQuery<PoolFullPayload>({
    queryKey: ["terminal-pool-full", poolAddress],
    enabled: Boolean(poolAddress),
    staleTime: 30_000,
    retry: 1,
    queryFn: async ({ signal }) => {
      const res = await fetch(
        `/api/terminal/pool-full?pool=${encodeURIComponent(poolAddress)}`,
        { signal }
      );
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const json = (await res.json()) as {
        poolDetail?: TerminalPoolDetail | null;
        coinOverview?: TerminalCoinOverview | null;
      };
      return {
        poolDetail: json.poolDetail ?? null,
        coinOverview: json.coinOverview ?? null,
      };
    },
  });

  const handleLivePriceTick = useCallback(
    (tick: LivePriceTickEvent) => {
      if (!Number.isFinite(tick.priceUsd) || tick.priceUsd <= 0) return;
      if (!poolAddress) return;
      setLiveTickState({
        address: poolAddress,
        priceUsd: tick.priceUsd,
        direction: tick.direction,
      });
    },
    [poolAddress]
  );

  if (!pool) {
    return (
      <div className="h-full w-full p-3">
        <PanelState
          status="loading"
          title={t("Đang tải thị trường Solana...", "Loading Solana markets...")}
        />
      </div>
    );
  }

  const poolDetail = poolFullQuery.data?.poolDetail ?? null;
  const coinOverview = poolFullQuery.data?.coinOverview ?? null;
  const detailLoading = poolFullQuery.isPending && poolDetail === null;
  const liveTick =
    liveTickState && liveTickState.address === poolAddress
      ? liveTickState
      : null;

  const baseSymbol = poolDetail?.baseToken.symbol ?? pool.baseSymbol ?? "SOL";
  const quoteSymbol = poolDetail?.quoteToken.symbol ?? pool.quoteSymbol ?? "USDC";
  const baseMint = poolDetail?.baseToken.address ?? pool.baseMint ?? "";
  const spotPrice = poolDetail?.priceUsd ?? pool.priceUsd ?? 0;
  const dexLabel = poolDetail?.dexName ?? pool.dexName ?? "Solana DEX";

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-surface-1">
      <TerminalHeaderStrip
        inCanvas={false}
        pool={pool}
        poolDetail={poolDetail}
        coinOverview={coinOverview}
        loading={detailLoading}
        isWatchlisted={isWatchlisted(pool.address)}
        onToggleWatchlist={() => onToggleWatchlist(pool)}
        livePriceUsd={liveTick?.priceUsd ?? null}
        liveTickDirection={liveTick?.direction}
        updatedAt={poolFullQuery.dataUpdatedAt || null}
      />
      {poolFullQuery.isError && (
        <div className="shrink-0 border-b border-border bg-surface-0 px-2.5 py-1.5">
          <PanelState
            compact
            status="error"
            title={t("Không tải được chi tiết pool", "Pool metadata error")}
            onRetry={() => void poolFullQuery.refetch()}
          />
        </div>
      )}
      <div className="min-h-0 flex-1 bg-surface-1">
        <TradingViewChart
          poolAddress={pool.address}
          baseMint={baseMint}
          baseSymbol={baseSymbol}
          symbolLabel={`${baseSymbol} / ${quoteSymbol}`}
          dexLabel={dexLabel}
          spotPrice={spotPrice}
          onLivePriceTick={handleLivePriceTick}
          enableWheelZoom={true}
        />
      </div>
    </div>
  );
}

function dynamicPanelId(nodeId: string): string {
  return `${DYNAMIC_PANEL_PREFIX}${nodeId}`;
}

function extractNodeIdFromPanelId(panelId: string): string | null {
  return panelId.startsWith(DYNAMIC_PANEL_PREFIX)
    ? panelId.slice(DYNAMIC_PANEL_PREFIX.length)
    : null;
}

interface DockAddTabPopoverProps {
  activeSymbol: string;
  paneVisibility: DockPaneVisibility;
  onOpenCoinPickerForNewTab?: () => void;
  onRunSlashCommand?: (cmd: ParsedSlashCommand) => void;
  onOpenAiSidebar?: () => void;
  onToggleBottomPanel: () => void;
  onToggleStatsPanel: () => void;
  onEnsureChartPanel: () => void;
}

function DockAddTabPopover({
  activeSymbol,
  paneVisibility,
  onOpenCoinPickerForNewTab,
  onRunSlashCommand,
  onOpenAiSidebar,
  onToggleBottomPanel,
  onToggleStatsPanel,
  onEnsureChartPanel,
}: DockAddTabPopoverProps) {
  const { t } = useLanguage();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const handleCapturePointerDown = (e: PointerEvent) => {
      const target = e.target;
      if (!(target instanceof Node)) return;
      if (triggerRef.current?.contains(target)) return;
      if (contentRef.current?.contains(target)) return;
      setOpen(false);
    };
    document.addEventListener("pointerdown", handleCapturePointerDown, true);
    return () => {
      document.removeEventListener("pointerdown", handleCapturePointerDown, true);
    };
  }, [open]);

  const hasClosedCorePane =
    !paneVisibility.bottom || !paneVisibility.stats || !paneVisibility.chart;

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          ref={triggerRef}
          type="button"
          data-testid="dock-add-tab-btn"
          aria-label={t("Thêm tab mới", "New Tab")}
          title={t("Thêm tab mới", "New Tab")}
          onPointerDown={(e) => e.stopPropagation()}
          className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-white/15 bg-surface-1 text-slate-300 transition hover:border-accent/60 hover:bg-surface-3 hover:text-accent"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </Popover.Trigger>

      <Popover.Portal>
        <Popover.Content
          ref={contentRef}
          data-dock-add-tab-menu="true"
          side="bottom"
          align="start"
          sideOffset={6}
          collisionPadding={12}
          onEscapeKeyDown={() => {
            setOpen(false);
            triggerRef.current?.focus();
          }}
          className="z-[120] w-[264px] overflow-hidden rounded-[var(--radius-panel)] border border-border bg-surface-2 p-1.5 text-xs shadow-2xl outline-none"
        >
          <div className="px-2 py-1 text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
            {t("Mở tab mới", "Open New Tab")}
          </div>

          <div className="space-y-0.5">
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                window.setTimeout(() => {
                  onOpenCoinPickerForNewTab?.();
                }, 20);
              }}
              className="flex w-full items-center justify-between gap-2 rounded-[var(--radius-control)] px-2 py-1.5 text-left text-xs text-zinc-200 transition hover:bg-surface-3 hover:text-white"
            >
              <span className="inline-flex items-center gap-2">
                <Coins className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
                <span>{t("Mở cặp Coin mới", "Open New Coin Tab")}</span>
              </span>
              <kbd className="rounded border border-border bg-surface-1 px-1 py-0.5 font-mono text-[11px] text-zinc-400">
                ⌘K
              </kbd>
            </button>

            <button
              type="button"
              onClick={() => {
                setOpen(false);
                onRunSlashCommand?.({
                  kind: "compare",
                  symbols: ["SOL", "ETH", "JUP"],
                });
              }}
              className="flex w-full items-center justify-between gap-2 rounded-[var(--radius-control)] px-2 py-1.5 text-left text-xs text-zinc-200 transition hover:bg-surface-3 hover:text-white"
            >
              <span className="inline-flex items-center gap-2">
                <LayoutGrid className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
                <span>{t("So sánh nhiều coin", "Compare Tokens")}</span>
              </span>
              <span className="font-mono text-[11px] text-zinc-400">/compare</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setOpen(false);
                onRunSlashCommand?.({
                  kind: "whale",
                  symbol: activeSymbol || "SOL",
                });
              }}
              className="flex w-full items-center justify-between gap-2 rounded-[var(--radius-control)] px-2 py-1.5 text-left text-xs text-zinc-200 transition hover:bg-surface-3 hover:text-white"
            >
              <span className="inline-flex items-center gap-2">
                <Radar className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
                <span>{t("Dòng tiền Cá voi", "Whale & Catalyst Flow")}</span>
              </span>
              <span className="font-mono text-[11px] text-zinc-400">/whale</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setOpen(false);
                onOpenAiSidebar?.();
              }}
              className="flex w-full items-center justify-between gap-2 rounded-[var(--radius-control)] px-2 py-1.5 text-left text-xs text-zinc-200 transition hover:bg-surface-3 hover:text-white"
            >
              <span className="inline-flex items-center gap-2">
                <Sparkles className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
                <span>{t("Tạo Micro-App bằng AI", "New AI Micro-App")}</span>
              </span>
              <span className="font-mono text-[11px] text-zinc-400">AI</span>
            </button>
          </div>

          {hasClosedCorePane && (
            <div className="mt-1.5 border-t border-border pt-1.5">
              <div className="px-2 py-1 text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                {t("Khôi phục bảng", "Restore Panels")}
              </div>
              <div className="space-y-0.5">
                {!paneVisibility.chart && (
                  <button
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      onEnsureChartPanel();
                    }}
                    className="flex w-full items-center gap-2 rounded-[var(--radius-control)] px-2 py-1.5 text-left text-xs text-zinc-200 transition hover:bg-surface-3 hover:text-white"
                  >
                    <Activity className="h-3.5 w-3.5 shrink-0 text-zinc-400" aria-hidden="true" />
                    <span>{t("Biểu đồ chính", "Main Chart")}</span>
                  </button>
                )}
                {!paneVisibility.bottom && (
                  <button
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      onToggleBottomPanel();
                    }}
                    className="flex w-full items-center gap-2 rounded-[var(--radius-control)] px-2 py-1.5 text-left text-xs text-zinc-200 transition hover:bg-surface-3 hover:text-white"
                  >
                    <PanelBottom className="h-3.5 w-3.5 shrink-0 text-zinc-400" aria-hidden="true" />
                    <span>{t("Giao dịch & Ví", "Trades & Holders")}</span>
                  </button>
                )}
                {!paneVisibility.stats && (
                  <button
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      onToggleStatsPanel();
                    }}
                    className="flex w-full items-center gap-2 rounded-[var(--radius-control)] px-2 py-1.5 text-left text-xs text-zinc-200 transition hover:bg-surface-3 hover:text-white"
                  >
                    <PanelRight className="h-3.5 w-3.5 shrink-0 text-zinc-400" aria-hidden="true" />
                    <span>{t("Dòng lệnh & Swap", "Order-Flow & Swap")}</span>
                  </button>
                )}
              </div>
            </div>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export function DockviewWorkspace({
  isVisible = true,
  graph,
  pools,
  activePool,
  activePoolAddress,
  initialLayoutJson,
  focusNodeRequest,
  onLayoutChange,
  onPaneVisibilityChange,
  onOpenCoinPickerForNewTab,
  onRunSlashCommand,
  onOpenAiSidebar,
  onUpdateNode,
  onRemoveNode,
  onBranchNode,
  onEvolveGenUi,
  onRunPrompt,
  onSelectNode,
  walletAddress,
  walletProvider,
  onOpenWalletConnect,
  isWatchlisted,
  onToggleWatchlist,
  onSelectRelatedPool,
  onSelectMarketCoin,
  onInspectWalletAddress,
  onHandleReady,
}: DockviewWorkspaceProps) {
  const { locale, t, tk } = useLanguage();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const apiRef = useRef<DockviewApi | null>(null);
  const suppressRemoveRef = useRef(false);
  const layoutSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastFocusSeqRef = useRef(0);
  const lastToastErrorRef = useRef<string>("");
  const headerActionSeqRef = useRef(0);

  const [portalPanels, setPortalPanels] = useState<PortalPanelEntry[]>([]);
  const [headerActionHosts, setHeaderActionHosts] = useState<
    HeaderActionHostEntry[]
  >([]);
  const [utilityGroupIds, setUtilityGroupIds] = useState<Set<string>>(
    () => new Set()
  );
  const headerActionHostMapRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const [paneVisibility, setPaneVisibility] = useState<DockPaneVisibility>({
    chart: true,
    bottom: true,
    stats: true,
  });

  // Refs for latest callbacks inside Dockview imperative event listeners
  const onLayoutChangeRef = useRef(onLayoutChange);
  const onPaneVisibilityChangeRef = useRef(onPaneVisibilityChange);
  const onRemoveNodeRef = useRef(onRemoveNode);
  const onSelectNodeRef = useRef(onSelectNode);
  const onHandleReadyRef = useRef(onHandleReady);
  const initialLayoutRef = useRef(initialLayoutJson);
  const localeRef = useRef(locale);
  const primaryChartPoolRef = useRef<SolanaPool | null>(activePool);

  useEffect(() => {
    onLayoutChangeRef.current = onLayoutChange;
    onPaneVisibilityChangeRef.current = onPaneVisibilityChange;
    onRemoveNodeRef.current = onRemoveNode;
    onSelectNodeRef.current = onSelectNode;
    onHandleReadyRef.current = onHandleReady;
    localeRef.current = locale;
  });

  // React Query: fetch pool-full metadata & coin overview for active primary pool
  const resolvedPoolAddress = activePool?.address || activePoolAddress;
  const poolFullQuery = useQuery<PoolFullPayload>({
    queryKey: ["terminal-pool-full", resolvedPoolAddress],
    enabled: Boolean(resolvedPoolAddress),
    staleTime: 30_000,
    retry: 1,
    queryFn: async ({ signal }) => {
      const res = await fetch(
        `/api/terminal/pool-full?pool=${encodeURIComponent(resolvedPoolAddress)}`,
        { signal }
      );
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const json = (await res.json()) as {
        poolDetail?: TerminalPoolDetail | null;
        coinOverview?: TerminalCoinOverview | null;
      };
      return {
        poolDetail: json.poolDetail ?? null,
        coinOverview: json.coinOverview ?? null,
      };
    },
  });

  // Surface pool-full API failure via Sonner toast (deduped)
  useEffect(() => {
    if (!poolFullQuery.isError) {
      lastToastErrorRef.current = "";
      return;
    }
    const errText =
      poolFullQuery.error instanceof Error
        ? poolFullQuery.error.message
        : tk("apiError");
    const key = `${resolvedPoolAddress}:${errText}`;
    if (lastToastErrorRef.current === key) return;
    lastToastErrorRef.current = key;
    toast.error(
      t(
        `Không thể tải dữ liệu pool (${errText}).`,
        `Failed to load pool data (${errText}).`
      )
    );
  }, [poolFullQuery.isError, poolFullQuery.error, resolvedPoolAddress, t, tk]);

  const poolDetail = poolFullQuery.data?.poolDetail ?? null;
  const coinOverview = poolFullQuery.data?.coinOverview ?? null;
  const detailLoading = poolFullQuery.isPending && poolDetail === null;

  const poolsByAddress = useMemo(
    () => new Map(pools.map((p) => [p.address, p])),
    [pools]
  );

  // Pin primaryRootNode & primaryRootId STABLY without depending on activePoolAddress (prevents React #185 ping-pong loop!)
  const primaryRootNode = useMemo(
    () =>
      graph.nodes.find((n) => n.id === "node_pool_root") ??
      graph.nodes.find((n) => n.kind === "pool-root") ??
      null,
    [graph.nodes]
  );
  const primaryRootId = primaryRootNode?.id ?? null;
  const primaryRootPoolAddress = primaryRootNode?.poolAddress ?? "";

  const primaryChartPool = useMemo(() => {
    if (primaryRootPoolAddress) {
      const hit = poolsByAddress.get(primaryRootPoolAddress);
      if (hit) return hit;
    }
    return activePool ?? pools[0] ?? null;
  }, [primaryRootPoolAddress, poolsByAddress, activePool, pools]);

  const dynamicNodes = useMemo(
    () => graph.nodes.filter((n) => n.id !== primaryRootId),
    [graph.nodes, primaryRootId]
  );

  const dynamicNodesRef = useRef(dynamicNodes);
  const primaryRootIdRef = useRef(primaryRootId);
  useEffect(() => {
    dynamicNodesRef.current = dynamicNodes;
    primaryRootIdRef.current = primaryRootId;
    primaryChartPoolRef.current = primaryChartPool;
  });

  const getCoreTitles = useCallback(() => {
    const p = primaryChartPoolRef.current;
    const isVi = localeRef.current === "vi";
    const chartTitle = p
      ? `${p.baseSymbol} / ${p.quoteSymbol}`
      : isVi
        ? "Biểu đồ"
        : "Chart";
    const statsTitle = isVi ? "Dòng lệnh & Swap" : "Order-Flow & Swap";
    const tradesTitle = isVi ? "Giao dịch & Ví" : "Trades & Holders";
    return { chartTitle, statsTitle, tradesTitle };
  }, []);

  const emitPaneVisibility = useCallback((api: DockviewApi) => {
    const next: DockPaneVisibility = {
      chart: Boolean(api.getPanel(CORE_CHART_ID)),
      bottom: Boolean(api.getPanel(CORE_TRADES_ID)),
      stats: Boolean(api.getPanel(CORE_STATS_ID)),
    };
    setPaneVisibility((prev) =>
      prev.chart === next.chart &&
      prev.bottom === next.bottom &&
      prev.stats === next.stats
        ? prev
        : next
    );
    onPaneVisibilityChangeRef.current?.(next);

    // Hide "+" action button on utility-only groups (Trades & Holders / Order-Flow & Swap)
    const nextUtility = new Set<string>();
    for (const grp of api.groups) {
      const isUtilityOnly =
        grp.panels.length > 0 &&
        grp.panels.every(
          (p) => p.id === CORE_TRADES_ID || p.id === CORE_STATS_ID
        );
      if (isUtilityOnly) {
        nextUtility.add(grp.id);
      }
      const hostEl = headerActionHostMapRef.current.get(grp.id);
      if (hostEl) {
        hostEl.style.display = isUtilityOnly ? "none" : "flex";
      }
    }
    setUtilityGroupIds((prev) => {
      if (prev.size === nextUtility.size) {
        let same = true;
        for (const id of prev) {
          if (!nextUtility.has(id)) {
            same = false;
            break;
          }
        }
        if (same) return prev;
      }
      return nextUtility;
    });
  }, []);

  const buildDefaultLayout = useCallback(
    (api: DockviewApi) => {
      suppressRemoveRef.current = true;
      try {
        api.clear();
        const { chartTitle, statsTitle, tradesTitle } = getCoreTitles();
        const totalW = Math.max(containerRef.current?.clientWidth ?? 1120, 900);
        const totalH = Math.max(containerRef.current?.clientHeight ?? 820, 620);
        const statsW = Math.min(440, Math.max(330, Math.round(totalW * 0.34)));
        const tradesH = Math.min(340, Math.max(220, Math.round(totalH * 0.36)));

        const chartPanel = api.addPanel({
          id: CORE_CHART_ID,
          component: "chart",
          title: chartTitle,
          minimumWidth: 320,
          minimumHeight: 200,
        });

        const statsPanel = api.addPanel({
          id: CORE_STATS_ID,
          component: "stats",
          title: statsTitle,
          position: { referencePanel: chartPanel, direction: "right" },
          initialWidth: statsW,
          minimumWidth: 280,
        });

        const tradesPanel = api.addPanel({
          id: CORE_TRADES_ID,
          component: "trades",
          title: tradesTitle,
          position: { referencePanel: chartPanel, direction: "below" },
          initialHeight: tradesH,
          minimumWidth: 320,
          minimumHeight: 140,
        });

        // Re-sync any existing dynamic AI/Slash nodes into the top-left tab strip
        for (const node of dynamicNodesRef.current) {
          api.addPanel({
            id: dynamicPanelId(node.id),
            component: "dynamic-node",
            title: localizeNodeTitle(node, localeRef.current),
            params: { nodeId: node.id },
            position: { referencePanel: chartPanel, direction: "within" },
            inactive: true,
          });
        }

        chartPanel.api.setActive();

        requestAnimationFrame(() => {
          if (apiRef.current !== api) return;
          try {
            statsPanel.group.api.setSize({ width: statsW });
            tradesPanel.group.api.setSize({ height: tradesH });
          } catch {
            // Ignore resize if group disposed
          }
        });
      } finally {
        suppressRemoveRef.current = false;
      }
      emitPaneVisibility(api);
    },
    [getCoreTitles, emitPaneVisibility]
  );

  const toggleBottomPanel = useCallback(() => {
    const api = apiRef.current;
    if (!api) return;
    const existing = api.getPanel(CORE_TRADES_ID);
    if (existing) {
      api.removePanel(existing);
      emitPaneVisibility(api);
      return;
    }

    const { tradesTitle } = getCoreTitles();
    const totalH = Math.max(containerRef.current?.clientHeight ?? 820, 620);
    const tradesH = Math.min(340, Math.max(200, Math.round(totalH * 0.34)));
    const anchor =
      api.getPanel(CORE_CHART_ID) ??
      api.panels.find((p) => p.id !== CORE_STATS_ID) ??
      api.panels[0];

    const tradesPanel = api.addPanel({
      id: CORE_TRADES_ID,
      component: "trades",
      title: tradesTitle,
      ...(anchor
        ? { position: { referencePanel: anchor, direction: "below" as const } }
        : {}),
      initialHeight: tradesH,
      minimumWidth: 320,
      minimumHeight: 140,
    });
    tradesPanel.api.setActive();
    requestAnimationFrame(() => {
      if (apiRef.current !== api) return;
      try {
        tradesPanel.group.api.setSize({ height: tradesH });
      } catch {
        // Ignore if disposed
      }
    });
    emitPaneVisibility(api);
  }, [getCoreTitles, emitPaneVisibility]);

  const toggleStatsPanel = useCallback(() => {
    const api = apiRef.current;
    if (!api) return;
    const existing = api.getPanel(CORE_STATS_ID);
    if (existing) {
      api.removePanel(existing);
      emitPaneVisibility(api);
      return;
    }

    const { statsTitle } = getCoreTitles();
    const totalW = Math.max(containerRef.current?.clientWidth ?? 1120, 900);
    const statsW = Math.min(440, Math.max(320, Math.round(totalW * 0.33)));

    const statsPanel = api.addPanel({
      id: CORE_STATS_ID,
      component: "stats",
      title: statsTitle,
      ...(api.totalPanels > 0
        ? { position: { direction: "right" as const } }
        : {}),
      initialWidth: statsW,
      minimumWidth: 280,
    });
    statsPanel.api.setActive();
    requestAnimationFrame(() => {
      if (apiRef.current !== api) return;
      try {
        statsPanel.group.api.setSize({ width: statsW });
      } catch {
        // Ignore if disposed
      }
    });
    emitPaneVisibility(api);
  }, [getCoreTitles, emitPaneVisibility]);

  const ensureChartPanel = useCallback(() => {
    const api = apiRef.current;
    if (!api) return;
    const existing = api.getPanel(CORE_CHART_ID);
    if (existing) {
      existing.api.setActive();
      return;
    }

    const { chartTitle } = getCoreTitles();
    const tradesPanel = api.getPanel(CORE_TRADES_ID);
    const statsPanel = api.getPanel(CORE_STATS_ID);

    const chartPanel = api.addPanel({
      id: CORE_CHART_ID,
      component: "chart",
      title: chartTitle,
      ...(tradesPanel
        ? { position: { referencePanel: tradesPanel, direction: "above" as const } }
        : statsPanel
          ? { position: { referencePanel: statsPanel, direction: "left" as const } }
          : {}),
      minimumWidth: 320,
      minimumHeight: 200,
    });
    chartPanel.api.setActive();
    emitPaneVisibility(api);
  }, [getCoreTitles, emitPaneVisibility]);

  // Mount Dockview instance once
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const hostMap = headerActionHostMapRef.current;

    const api = createDockview(el, {
      theme: {
        name: "daneon",
        className: "dockview-theme-daneon",
        colorScheme: "dark",
        gap: 10,
      },
      proportionalLayout: true,
      disableFloatingGroups: false,
      createLeftHeaderActionComponent: (group) => {
        headerActionSeqRef.current += 1;
        const hostId = `hdr_add_${headerActionSeqRef.current}`;
        const groupId = group.id;
        const hostEl = document.createElement("div");
        hostEl.className = "flex h-full items-center";

        const renderer: IHeaderActionsRenderer = {
          element: hostEl,
          init: () => {
            hostMap.set(groupId, hostEl);
            const isUtilityOnly =
              group.panels.length > 0 &&
              group.panels.every(
                (p) => p.id === CORE_TRADES_ID || p.id === CORE_STATS_ID
              );
            hostEl.style.display = isUtilityOnly ? "none" : "flex";
            setHeaderActionHosts((prev) => [
              ...prev.filter((item) => item.id !== hostId),
              { id: hostId, groupId, element: hostEl },
            ]);
          },
          dispose: () => {
            if (hostMap.get(groupId) === hostEl) {
              hostMap.delete(groupId);
            }
            setHeaderActionHosts((prev) =>
              prev.filter((item) => item.id !== hostId)
            );
          },
        };
        return renderer;
      },
      createComponent: ({ id, name }) => {
        const panelEl = document.createElement("div");
        panelEl.className = "h-full w-full overflow-hidden bg-surface-1";

        const renderer: IContentRenderer = {
          element: panelEl,
          init: (parameters: GroupPanelPartInitParameters) => {
            const paramsObj = (parameters.params ?? {}) as Record<string, unknown>;
            setPortalPanels((prev) => {
              const filtered = prev.filter((item) => item.id !== id);
              return [
                ...filtered,
                { id, component: name, element: panelEl, params: paramsObj },
              ];
            });
          },
          update: (event) => {
            const nextParams = (event.params ?? {}) as Record<string, unknown>;
            setPortalPanels((prev) =>
              prev.map((item) =>
                item.id === id ? { ...item, params: nextParams } : item
              )
            );
          },
          dispose: () => {
            setPortalPanels((prev) => prev.filter((item) => item.id !== id));
          },
        };
        return renderer;
      },
    });

    apiRef.current = api;

    // Restore persisted layout safely or build classic 3-pane default layout
    const restoreOrBuild = (rawLayout: Record<string, unknown> | null) => {
      let restoredOk = false;
      if (rawLayout) {
        suppressRemoveRef.current = true;
        try {
          api.fromJSON(rawLayout as unknown as SerializedDockview);
          const hasCore =
            Boolean(api.getPanel(CORE_CHART_ID)) ||
            Boolean(api.getPanel(CORE_STATS_ID)) ||
            Boolean(api.getPanel(CORE_TRADES_ID));
          restoredOk = api.totalPanels > 0 && hasCore;
          if (restoredOk) {
            const validIds = new Set(dynamicNodesRef.current.map((n) => n.id));
            for (const panel of [...api.panels]) {
              const nid = extractNodeIdFromPanelId(panel.id);
              if (nid && !validIds.has(nid)) {
                api.removePanel(panel);
              }
            }
          }
        } catch {
          restoredOk = false;
        } finally {
          suppressRemoveRef.current = false;
        }
      }

      if (!restoredOk) {
        buildDefaultLayout(api);
      } else {
        emitPaneVisibility(api);
      }
    };

    restoreOrBuild(initialLayoutRef.current);

    // Debounced layout persistence to Zustand + localStorage
    const layoutDisp = api.onDidLayoutChange(() => {
      if (suppressRemoveRef.current) return;
      if (layoutSaveTimerRef.current) {
        clearTimeout(layoutSaveTimerRef.current);
      }
      layoutSaveTimerRef.current = setTimeout(() => {
        if (apiRef.current !== api) return;
        try {
          const json = api.toJSON() as unknown as Record<string, unknown>;
          onLayoutChangeRef.current(json);
        } catch {
          // Ignore transient serialization failure
        }
      }, 250);
    });

    // Prevent native browser drag/selection & pointercancel during Dockview sash drags
    const handleSashPointerDown = (ev: PointerEvent) => {
      const target = ev.target;
      if (target instanceof HTMLElement && target.classList.contains("dv-sash")) {
        ev.preventDefault();
        try {
          target.setPointerCapture(ev.pointerId);
        } catch {
          // Ignore synthetic events without active pointerId
        }
      }
    };
    el.addEventListener("pointerdown", handleSashPointerDown, true);

    const addDisp = api.onDidAddPanel(() => {
      if (suppressRemoveRef.current) return;
      emitPaneVisibility(api);
    });

    const moveDisp = api.onDidMovePanel(() => {
      if (suppressRemoveRef.current) return;
      emitPaneVisibility(api);
    });

    // Closing a dynamic Dockview tab removes its node cleanly from graph
    const removeDisp = api.onDidRemovePanel((panel) => {
      if (suppressRemoveRef.current) return;
      emitPaneVisibility(api);
      const nodeId = extractNodeIdFromPanelId(panel.id);
      if (nodeId) {
        onRemoveNodeRef.current(nodeId);
      }
    });

    // Activating a panel selects that node cleanly (guarded against redundant updates)
    const activeDisp = api.onDidActivePanelChange((ev) => {
      if (!ev?.panel) return;
      const curSelected = useWorkbenchStore.getState().selectedNodeId;
      const nodeId = extractNodeIdFromPanelId(ev.panel.id);
      if (nodeId) {
        if (curSelected !== nodeId) {
          onSelectNodeRef.current(nodeId);
        }
      } else if (ev.panel.id === CORE_CHART_ID && primaryRootIdRef.current) {
        if (curSelected !== primaryRootIdRef.current) {
          onSelectNodeRef.current(primaryRootIdRef.current);
        }
      }
    });

    // Ensure clean rAF-scheduled layout reflow when container resizes (zero ResizeObserver loop errors)
    let resizeRafId: number | null = null;
    const ro = new ResizeObserver((entries) => {
      const last = entries[entries.length - 1];
      if (!last) return;
      const { width, height } = last.contentRect;
      if (width <= 0 || height <= 0) return;
      if (resizeRafId !== null) {
        cancelAnimationFrame(resizeRafId);
      }
      resizeRafId = requestAnimationFrame(() => {
        resizeRafId = null;
        if (apiRef.current !== api) return;
        api.layout(width, height);
      });
    });
    ro.observe(el);

    const handle: DockviewWorkspaceHandle = {
      getLayoutJson: () => {
        try {
          return api.toJSON() as unknown as Record<string, unknown>;
        } catch {
          return null;
        }
      },
      applyLayoutJson: (layout) => {
        restoreOrBuild(layout);
      },
      resetLayout: () => {
        buildDefaultLayout(api);
        try {
          onLayoutChangeRef.current(
            api.toJSON() as unknown as Record<string, unknown>
          );
        } catch {
          onLayoutChangeRef.current(null);
        }
      },
      activatePanelForNode: (nodeId) => {
        const panel =
          nodeId === primaryRootIdRef.current
            ? api.getPanel(CORE_CHART_ID)
            : api.getPanel(dynamicPanelId(nodeId));
        panel?.api.setActive();
      },
      toggleBottomPanel,
      toggleStatsPanel,
      ensureChartPanel,
    };
    onHandleReadyRef.current?.(handle);

    return () => {
      suppressRemoveRef.current = true;
      if (layoutSaveTimerRef.current) {
        clearTimeout(layoutSaveTimerRef.current);
      }
      if (resizeRafId !== null) {
        cancelAnimationFrame(resizeRafId);
      }
      el.removeEventListener("pointerdown", handleSashPointerDown, true);
      onHandleReadyRef.current?.(null);
      ro.disconnect();
      layoutDisp.dispose();
      addDisp.dispose();
      moveDisp.dispose();
      removeDisp.dispose();
      activeDisp.dispose();
      api.dispose();
      apiRef.current = null;
      hostMap.clear();
      setPortalPanels([]);
      setHeaderActionHosts([]);
    };
  }, [
    buildDefaultLayout,
    emitPaneVisibility,
    toggleBottomPanel,
    toggleStatsPanel,
    ensureChartPanel,
  ]);

  // Reflow immediately via rAF when returning from Board View -> Grid View (zero remount!)
  useEffect(() => {
    if (!isVisible) return;
    const raf = requestAnimationFrame(() => {
      const api = apiRef.current;
      const el = containerRef.current;
      if (!api || !el) return;
      if (el.clientWidth > 0 && el.clientHeight > 0) {
        api.layout(el.clientWidth, el.clientHeight);
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [isVisible]);

  // Keep core & dynamic panel titles synced with primaryChartPool & VI/EN language switch
  useEffect(() => {
    const api = apiRef.current;
    if (!api) return;
    const { chartTitle, statsTitle, tradesTitle } = getCoreTitles();
    api.getPanel(CORE_CHART_ID)?.api.setTitle(chartTitle);
    api.getPanel(CORE_STATS_ID)?.api.setTitle(statsTitle);
    api.getPanel(CORE_TRADES_ID)?.api.setTitle(tradesTitle);
    for (const node of dynamicNodes) {
      const panel = api.getPanel(dynamicPanelId(node.id));
      const nextTitle = localizeNodeTitle(node, locale);
      if (panel && panel.title !== nextTitle) {
        panel.api.setTitle(nextTitle);
      }
    }
  }, [primaryChartPool, locale, dynamicNodes, getCoreTitles]);

  // Sync dynamic AI / Slash / Extra nodes <-> Dockview tabs automatically
  useEffect(() => {
    const api = apiRef.current;
    if (!api) return;

    const currentIds = new Set(dynamicNodes.map((n) => n.id));
    let lastAddedPanelId: string | null = null;

    for (const node of dynamicNodes) {
      const pid = dynamicPanelId(node.id);
      const localizedTitle = localizeNodeTitle(node, locale);
      const existing = api.getPanel(pid);
      if (existing) {
        if (existing.title !== localizedTitle) {
          existing.api.setTitle(localizedTitle);
        }
      } else {
        const chartPanel = api.getPanel(CORE_CHART_ID);
        api.addPanel({
          id: pid,
          component: "dynamic-node",
          title: localizedTitle,
          params: { nodeId: node.id },
          ...(chartPanel
            ? { position: { referencePanel: chartPanel, direction: "within" as const } }
            : {}),
        });
        lastAddedPanelId = pid;
      }
    }

    suppressRemoveRef.current = true;
    try {
      for (const panel of [...api.panels]) {
        const nid = extractNodeIdFromPanelId(panel.id);
        if (nid && !currentIds.has(nid)) {
          api.removePanel(panel);
        }
      }
    } finally {
      suppressRemoveRef.current = false;
    }

    if (lastAddedPanelId) {
      api.getPanel(lastAddedPanelId)?.api.setActive();
      emitPaneVisibility(api);
    }
  }, [dynamicNodes, locale, emitPaneVisibility]);

  // Honor explicit focus requests (e.g. clicking a coin, running a command, or Open in Grid from Board)
  useEffect(() => {
    if (!focusNodeRequest) return;
    if (focusNodeRequest.seq === lastFocusSeqRef.current) return;
    lastFocusSeqRef.current = focusNodeRequest.seq;

    const api = apiRef.current;
    if (!api) return;
    const targetPanel =
      focusNodeRequest.nodeId === primaryRootId
        ? api.getPanel(CORE_CHART_ID)
        : api.getPanel(dynamicPanelId(focusNodeRequest.nodeId));
    targetPanel?.api.setActive();
  }, [focusNodeRequest, primaryRootId]);

  const baseSymbol = poolDetail?.baseToken.symbol ?? activePool?.baseSymbol ?? "SOL";
  const baseMint = poolDetail?.baseToken.address ?? activePool?.baseMint ?? "";

  const renderPanelContent = (entry: PortalPanelEntry) => {
    if (entry.component === "chart") {
      return (
        <DockCoinChartPane
          pool={primaryChartPool}
          isWatchlisted={isWatchlisted}
          onToggleWatchlist={onToggleWatchlist}
        />
      );
    }

    if (entry.component === "stats") {
      if (!activePool) {
        return (
          <div className="h-full w-full p-3">
            <PanelState status="loading" />
          </div>
        );
      }
      return (
        <div className="daneon-scroll h-full w-full overflow-y-auto bg-surface-1">
          <TerminalRightStats
            open
            pool={activePool}
            poolDetail={poolDetail}
            coinOverview={coinOverview}
            detailLoading={detailLoading}
            walletAddress={walletAddress}
            walletProvider={walletProvider}
            onOpenWalletConnect={onOpenWalletConnect}
          />
        </div>
      );
    }

    if (entry.component === "trades") {
      if (!activePool) {
        return (
          <div className="h-full w-full p-3">
            <PanelState status="loading" />
          </div>
        );
      }
      return (
        <div className="h-full w-full overflow-hidden bg-surface-1">
          <TerminalBottomTabs
            poolAddress={activePool.address}
            baseMint={baseMint}
            baseSymbol={baseSymbol}
            poolDetail={poolDetail}
            coinOverview={coinOverview}
            onSelectPoolAddress={(addr) => onSelectRelatedPool(addr)}
            onSelectMarketCoin={(sym) => onSelectMarketCoin(sym)}
          />
        </div>
      );
    }

    if (entry.component === "dynamic-node") {
      const nodeId =
        typeof entry.params.nodeId === "string"
          ? entry.params.nodeId
          : extractNodeIdFromPanelId(entry.id) ?? "";
      const node = graph.nodes.find((n) => n.id === nodeId);
      const resolvedPool =
        (node?.poolAddress ? poolsByAddress.get(node.poolAddress) : null) ??
        activePool ??
        pools[0] ??
        null;

      if (!node || !resolvedPool) {
        return (
          <div className="h-full w-full p-3">
            <PanelState status="empty" />
          </div>
        );
      }

      // Extra coin tabs in Dockview render a clean Chart-only pane (shared right Stats & bottom Trades sync via activePool!)
      if (node.kind === "pool-root") {
        return (
          <DockCoinChartPane
            pool={resolvedPool}
            isWatchlisted={isWatchlisted}
            onToggleWatchlist={onToggleWatchlist}
          />
        );
      }

      return (
        <div className="h-full w-full overflow-hidden bg-surface-1">
          <PanelRenderer
            node={node}
            pool={resolvedPool}
            allPools={pools}
            mode="dock"
            onUpdateNode={onUpdateNode}
            onRemoveNode={onRemoveNode}
            onBranchNode={onBranchNode}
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
          />
        </div>
      );
    }

    return null;
  };

  return (
    <div className="relative h-full w-full overflow-hidden bg-surface-0">
      <div
        ref={containerRef}
        data-testid="dockview-workspace"
        className="dockview-theme-daneon h-full w-full"
      />
      {portalPanels.map((entry) =>
        createPortal(renderPanelContent(entry), entry.element, entry.id)
      )}
      {headerActionHosts
        .filter((host) => !utilityGroupIds.has(host.groupId))
        .map((host) =>
          createPortal(
            <DockAddTabPopover
              activeSymbol={baseSymbol}
              paneVisibility={paneVisibility}
              onOpenCoinPickerForNewTab={onOpenCoinPickerForNewTab}
              onRunSlashCommand={onRunSlashCommand}
              onOpenAiSidebar={onOpenAiSidebar}
              onToggleBottomPanel={toggleBottomPanel}
              onToggleStatsPanel={toggleStatsPanel}
              onEnsureChartPanel={ensureChartPanel}
            />,
            host.element,
            host.id
          )
        )}
    </div>
  );
}
