"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useQuery } from "@tanstack/react-query";
import {
  createDockview,
  type DockviewApi,
  type GroupPanelPartInitParameters,
  type IContentRenderer,
  type SerializedDockview,
} from "dockview";
import { toast } from "sonner";
import type { SolanaPool } from "@/lib/types";
import type { SolanaInjectedProvider } from "@/lib/solana-wallet-client";
import type { TerminalCoinOverview, TerminalPoolDetail } from "@/terminal/types";
import type { WhiteboardGraphState, WhiteboardNodeItem } from "@/whiteboard/types";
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

export interface DockviewWorkspaceHandle {
  getLayoutJson: () => Record<string, unknown> | null;
  applyLayoutJson: (layout: Record<string, unknown> | null) => void;
  resetLayout: () => void;
  activatePanelForNode: (nodeId: string) => void;
}

export interface DockviewWorkspaceProps {
  graph: WhiteboardGraphState;
  pools: SolanaPool[];
  activePool: SolanaPool | null;
  activePoolAddress: string;
  initialLayoutJson: Record<string, unknown> | null;
  focusNodeRequest: { nodeId: string; seq: number } | null;
  onLayoutChange: (layout: Record<string, unknown> | null) => void;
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

interface PoolFullPayload {
  poolDetail: TerminalPoolDetail | null;
  coinOverview: TerminalCoinOverview | null;
}

function dynamicPanelId(nodeId: string): string {
  return `${DYNAMIC_PANEL_PREFIX}${nodeId}`;
}

function extractNodeIdFromPanelId(panelId: string): string | null {
  return panelId.startsWith(DYNAMIC_PANEL_PREFIX)
    ? panelId.slice(DYNAMIC_PANEL_PREFIX.length)
    : null;
}

export function DockviewWorkspace({
  graph,
  pools,
  activePool,
  activePoolAddress,
  initialLayoutJson,
  focusNodeRequest,
  onLayoutChange,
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

  const [portalPanels, setPortalPanels] = useState<PortalPanelEntry[]>([]);
  const [liveTickState, setLiveTickState] = useState<{
    address: string;
    priceUsd: number;
    direction: "up" | "down" | "flat";
  } | null>(null);

  // Refs for latest callbacks inside Dockview imperative event listeners
  const onLayoutChangeRef = useRef(onLayoutChange);
  const onRemoveNodeRef = useRef(onRemoveNode);
  const onSelectNodeRef = useRef(onSelectNode);
  const onHandleReadyRef = useRef(onHandleReady);
  const initialLayoutRef = useRef(initialLayoutJson);
  const localeRef = useRef(locale);
  const activePoolRef = useRef(activePool);

  useEffect(() => {
    onLayoutChangeRef.current = onLayoutChange;
    onRemoveNodeRef.current = onRemoveNode;
    onSelectNodeRef.current = onSelectNode;
    onHandleReadyRef.current = onHandleReady;
    localeRef.current = locale;
    activePoolRef.current = activePool;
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

  const liveTick =
    liveTickState && liveTickState.address === resolvedPoolAddress
      ? liveTickState
      : null;

  const handleLivePriceTick = useCallback(
    (tick: LivePriceTickEvent) => {
      if (!Number.isFinite(tick.priceUsd) || tick.priceUsd <= 0) return;
      if (!resolvedPoolAddress) return;
      setLiveTickState({
        address: resolvedPoolAddress,
        priceUsd: tick.priceUsd,
        direction: tick.direction,
      });
    },
    [resolvedPoolAddress]
  );

  // Identify primary root node vs dynamic nodes (AI, Slash, extra pools)
  const primaryRootId = useMemo(() => {
    const byActive = graph.nodes.find(
      (n) => n.kind === "pool-root" && n.poolAddress === resolvedPoolAddress
    );
    if (byActive) return byActive.id;
    return graph.nodes.find((n) => n.kind === "pool-root")?.id ?? null;
  }, [graph.nodes, resolvedPoolAddress]);

  const dynamicNodes = useMemo(
    () => graph.nodes.filter((n) => n.id !== primaryRootId),
    [graph.nodes, primaryRootId]
  );

  const dynamicNodesRef = useRef(dynamicNodes);
  const primaryRootIdRef = useRef(primaryRootId);
  useEffect(() => {
    dynamicNodesRef.current = dynamicNodes;
    primaryRootIdRef.current = primaryRootId;
  });

  const poolsByAddress = useMemo(
    () => new Map(pools.map((p) => [p.address, p])),
    [pools]
  );

  const getCoreTitles = useCallback(() => {
    const p = activePoolRef.current;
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
            title: node.title,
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
    },
    [getCoreTitles]
  );

  // Mount Dockview instance once
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const api = createDockview(el, {
      theme: {
        name: "daneon",
        className: "dockview-theme-daneon",
        colorScheme: "dark",
        gap: 8,
      },
      proportionalLayout: true,
      disableFloatingGroups: false,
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
            // Prune stale dynamic panels no longer present in graph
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

    // Closing a dynamic Dockview tab removes its node cleanly from graph
    const removeDisp = api.onDidRemovePanel((panel) => {
      if (suppressRemoveRef.current) return;
      const nodeId = extractNodeIdFromPanelId(panel.id);
      if (nodeId) {
        onRemoveNodeRef.current(nodeId);
      }
    });

    // Activating a dynamic panel selects that node in workbench state
    const activeDisp = api.onDidActivePanelChange((ev) => {
      if (!ev?.panel) return;
      const nodeId = extractNodeIdFromPanelId(ev.panel.id);
      if (nodeId) {
        onSelectNodeRef.current(nodeId);
      } else if (ev.panel.id === CORE_CHART_ID && primaryRootIdRef.current) {
        onSelectNodeRef.current(primaryRootIdRef.current);
      }
    });

    // Ensure clean layout reflow when container resizes (e.g. toggling Right Sidebar)
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const { width, height } = entry.contentRect;
        if (width > 0 && height > 0) {
          api.layout(width, height);
        }
      }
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
    };
    onHandleReadyRef.current?.(handle);

    return () => {
      suppressRemoveRef.current = true;
      if (layoutSaveTimerRef.current) {
        clearTimeout(layoutSaveTimerRef.current);
      }
      onHandleReadyRef.current?.(null);
      ro.disconnect();
      layoutDisp.dispose();
      removeDisp.dispose();
      activeDisp.dispose();
      api.dispose();
      apiRef.current = null;
      setPortalPanels([]);
    };
  }, [buildDefaultLayout]);

  // Keep core panel titles synced with active pool & VI/EN language switch
  useEffect(() => {
    const api = apiRef.current;
    if (!api) return;
    const { chartTitle, statsTitle, tradesTitle } = getCoreTitles();
    api.getPanel(CORE_CHART_ID)?.api.setTitle(chartTitle);
    api.getPanel(CORE_STATS_ID)?.api.setTitle(statsTitle);
    api.getPanel(CORE_TRADES_ID)?.api.setTitle(tradesTitle);
  }, [activePool, locale, getCoreTitles]);

  // Sync dynamic AI / Slash / Extra nodes <-> Dockview tabs automatically
  useEffect(() => {
    const api = apiRef.current;
    if (!api) return;

    const currentIds = new Set(dynamicNodes.map((n) => n.id));
    let lastAddedPanelId: string | null = null;

    // 1. Add missing panels for newly created nodes & update titles
    for (const node of dynamicNodes) {
      const pid = dynamicPanelId(node.id);
      const existing = api.getPanel(pid);
      if (existing) {
        if (existing.title !== node.title) {
          existing.api.setTitle(node.title);
        }
      } else {
        const chartPanel = api.getPanel(CORE_CHART_ID);
        api.addPanel({
          id: pid,
          component: "dynamic-node",
          title: node.title,
          params: { nodeId: node.id },
          ...(chartPanel
            ? { position: { referencePanel: chartPanel, direction: "within" as const } }
            : {}),
        });
        lastAddedPanelId = pid;
      }
    }

    // 2. Remove Dockview panels whose nodes were deleted externally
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

    // 3. Activate the newest dynamically added tab immediately
    if (lastAddedPanelId) {
      api.getPanel(lastAddedPanelId)?.api.setActive();
    }
  }, [dynamicNodes]);

  // Honor explicit focus requests (e.g. clicking a coin or running a command)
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
  const quoteSymbol = poolDetail?.quoteToken.symbol ?? activePool?.quoteSymbol ?? "USDC";
  const baseMint = poolDetail?.baseToken.address ?? activePool?.baseMint ?? "";
  const spotPrice = poolDetail?.priceUsd ?? activePool?.priceUsd ?? 0;
  const dexLabel = poolDetail?.dexName ?? activePool?.dexName ?? "Solana DEX";

  const renderPanelContent = (entry: PortalPanelEntry) => {
    if (entry.component === "chart") {
      if (!activePool) {
        return (
          <div className="h-full w-full p-3">
            <PanelState
              status="loading"
              title={t("Đang tải thị trường Solana...", "Loading Solana markets...")}
            />
          </div>
        );
      }

      return (
        <div className="flex h-full w-full flex-col overflow-hidden bg-surface-1">
          <TerminalHeaderStrip
            inCanvas={false}
            pool={activePool}
            poolDetail={poolDetail}
            coinOverview={coinOverview}
            loading={detailLoading}
            isWatchlisted={isWatchlisted(activePool.address)}
            onToggleWatchlist={() => onToggleWatchlist(activePool)}
            livePriceUsd={liveTick?.priceUsd ?? null}
            liveTickDirection={liveTick?.direction}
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
              poolAddress={activePool.address}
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
    </div>
  );
}
