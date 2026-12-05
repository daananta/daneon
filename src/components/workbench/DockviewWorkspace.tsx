"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import * as Popover from "@radix-ui/react-popover";
import { useQuery } from "@tanstack/react-query";
import {
  DefaultTab,
  createDockview,
  type DockviewApi,
  type GroupPanelPartInitParameters,
  type IContentRenderer,
  type IHeaderActionsRenderer,
  type SerializedDockview,
} from "dockview";
import {
  ChevronDown,
  ChevronUp,
  Coins,
  Plus,
  Radar,
  RotateCcw,
  Scale,
  Sparkles,
  Zap,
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

export const DOCK_LAYOUT_V2_STORAGE_KEY = "daneon_dock_layout_v2";

const CORE_CHART_ID = "dock_chart";
const CORE_STATS_ID = "dock_stats";
const CORE_TRADES_ID = "dock_trades";
const DYNAMIC_PANEL_PREFIX = "node:";

type BottomSnapStage = "compact" | "normal" | "tall";

function isCorePanelId(id: string): boolean {
  return id === CORE_CHART_ID || id === CORE_STATS_ID || id === CORE_TRADES_ID;
}

function readDockLayoutV2(): Record<string, unknown> | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(DOCK_LAYOUT_V2_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

function writeDockLayoutV2(layout: Record<string, unknown> | null): void {
  if (typeof window === "undefined") return;
  try {
    if (layout === null) {
      window.localStorage.removeItem(DOCK_LAYOUT_V2_STORAGE_KEY);
    } else {
      window.localStorage.setItem(
        DOCK_LAYOUT_V2_STORAGE_KEY,
        JSON.stringify(layout)
      );
    }
  } catch {
    // Ignore quota or storage restriction errors
  }
}

class CoreLockedTab extends DefaultTab {
  constructor() {
    super();
    this.element.setAttribute("data-core-panel", "true");
  }

  override init(params: GroupPanelPartInitParameters): void {
    super.init(params);
    this.element.setAttribute("data-core-panel", "true");
    const actionEl = this.element.querySelector(".dv-default-tab-action");
    if (actionEl) {
      actionEl.remove();
    }
    const outerTab = this.element.closest(".dv-tab");
    if (outerTab) {
      outerTab.setAttribute("data-core-panel", "true");
    } else {
      requestAnimationFrame(() => {
        this.element.closest(".dv-tab")?.setAttribute("data-core-panel", "true");
      });
    }
  }
}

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
  focusNodeRequest: { nodeId: string; seq: number } | null;
  onLayoutChange: (layout: Record<string, unknown> | null) => void;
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
  onOpenCoinPickerForNewTab?: () => void;
  onRunSlashCommand?: (cmd: ParsedSlashCommand) => void;
  onRunPrompt: (prompt: string) => void;
  onOpenAiSidebar?: () => void;
  onResetLayout: () => void;
}

function DockAddTabPopover({
  activeSymbol,
  onOpenCoinPickerForNewTab,
  onRunSlashCommand,
  onRunPrompt,
  onOpenAiSidebar,
  onResetLayout,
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
          className="z-[120] w-[276px] overflow-hidden rounded-[var(--radius-panel)] border border-border bg-surface-2 p-1.5 text-xs shadow-2xl outline-none"
        >
          <div className="px-2 py-1 text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
            {t("Mở tab Generative UI", "Open Generative UI Tab")}
          </div>

          <div className="space-y-0.5">
            <button
              type="button"
              data-testid="dock-add-verdict-btn"
              onClick={() => {
                setOpen(false);
                onRunPrompt(
                  t(
                    "Vào $2,000 con này an toàn không?",
                    "Is $2,000 into this safe?"
                  )
                );
              }}
              className="flex w-full items-center justify-between gap-2 rounded-[var(--radius-control)] px-2 py-1.5 text-left text-xs text-zinc-100 transition hover:bg-surface-3 hover:text-white"
            >
              <span className="inline-flex items-center gap-2">
                <Zap className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
                <span className="font-medium">
                  {t("Phán quyết nhanh ($2K)", "Quick Verdict ($2K)")}
                </span>
              </span>
              <span className="font-mono text-[11px] text-accent">GenUI</span>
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
                <span>{t("Cá voi & Nến đột biến", "Whales & Catalysts")}</span>
              </span>
              <span className="font-mono text-[11px] text-zinc-400">/whale</span>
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
                <Scale className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
                <span>{t("So sánh 3 coin", "Compare 3 Tokens")}</span>
              </span>
              <span className="font-mono text-[11px] text-zinc-400">/compare</span>
            </button>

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
                <span>{t("Mở thêm cặp Coin mới", "Open New Coin Tab")}</span>
              </span>
              <kbd className="rounded border border-border bg-surface-1 px-1 py-0.5 font-mono text-[11px] text-zinc-400">
                ⌘K
              </kbd>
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

          <div className="mt-1.5 border-t border-border pt-1.5">
            <button
              type="button"
              data-testid="dock-reset-layout-btn"
              onClick={() => {
                setOpen(false);
                onResetLayout();
              }}
              className="flex w-full items-center justify-between gap-2 rounded-[var(--radius-control)] px-2 py-1.5 text-left text-xs text-zinc-300 transition hover:bg-surface-3 hover:text-white"
            >
              <span className="inline-flex items-center gap-2">
                <RotateCcw className="h-3.5 w-3.5 shrink-0 text-zinc-400" aria-hidden="true" />
                <span>{t("Đặt lại bố cục mặc định", "Reset Default Layout")}</span>
              </span>
              <span className="font-mono text-[11px] text-zinc-400">/reset</span>
            </button>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

interface BottomPaneSnapButtonProps {
  stage: BottomSnapStage;
  onSnap: () => void;
}

function BottomPaneSnapButton({ stage, onSnap }: BottomPaneSnapButtonProps) {
  const { t } = useLanguage();
  const isTall = stage === "tall";
  const label = isTall
    ? t("Thu gọn Giao dịch & Ví", "Collapse Trades & Holders")
    : stage === "compact"
      ? t("Mở rộng Giao dịch & Ví", "Expand Trades & Holders")
      : t("Phóng to Giao dịch & Ví", "Maximize Trades & Holders");

  return (
    <button
      type="button"
      data-testid="bottom-pane-snap-btn"
      data-snap-stage={stage}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        onSnap();
      }}
      title={label}
      aria-label={label}
      className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-border bg-surface-1 text-zinc-300 transition hover:border-accent/60 hover:bg-surface-3 hover:text-accent"
    >
      {isTall ? (
        <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
      ) : (
        <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
      )}
    </button>
  );
}

export function DockviewWorkspace({
  graph,
  pools,
  activePool,
  activePoolAddress,
  focusNodeRequest,
  onLayoutChange,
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
  const [rightHeaderActionHosts, setRightHeaderActionHosts] = useState<
    HeaderActionHostEntry[]
  >([]);
  const [utilityGroupIds, setUtilityGroupIds] = useState<Set<string>>(
    () => new Set()
  );
  const [tradesGroupId, setTradesGroupId] = useState<string | null>(null);
  const [bottomSnapStage, setBottomSnapStage] =
    useState<BottomSnapStage>("normal");

  const headerActionHostMapRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const rightHeaderActionHostMapRef = useRef<Map<string, HTMLDivElement>>(
    new Map()
  );

  // Refs for latest callbacks inside Dockview imperative event listeners
  const onLayoutChangeRef = useRef(onLayoutChange);
  const onRemoveNodeRef = useRef(onRemoveNode);
  const onSelectNodeRef = useRef(onSelectNode);
  const onHandleReadyRef = useRef(onHandleReady);
  const localeRef = useRef(locale);
  const primaryChartPoolRef = useRef<SolanaPool | null>(activePool);

  useEffect(() => {
    onLayoutChangeRef.current = onLayoutChange;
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

  // Pin primaryRootNode & primaryRootId STABLY without depending on activePoolAddress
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
    const statsTitle = isVi ? "Phán quyết & Swap" : "Verdict & Swap";
    const tradesTitle = isVi ? "Giao dịch & Ví" : "Trades & Holders";
    return { chartTitle, statsTitle, tradesTitle };
  }, []);

  const applyCoreConstraints = useCallback((api: DockviewApi) => {
    try {
      api
        .getPanel(CORE_CHART_ID)
        ?.group.api.setConstraints({ minimumWidth: 320, minimumHeight: 150 });
      api
        .getPanel(CORE_TRADES_ID)
        ?.group.api.setConstraints({ minimumWidth: 320, minimumHeight: 42 });
      api
        .getPanel(CORE_STATS_ID)
        ?.group.api.setConstraints({ minimumWidth: 280 });
    } catch {
      // Ignore constraint errors on disposed groups
    }
  }, []);

  const syncGroupHeaderState = useCallback((api: DockviewApi) => {
    const tradesPanel = api.getPanel(CORE_TRADES_ID);
    const nextTradesGroupId = tradesPanel?.group.id ?? null;

    // Hide "+" button on utility-only groups; show snap chevron ONLY on bottom trades group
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
      const leftHostEl = headerActionHostMapRef.current.get(grp.id);
      if (leftHostEl) {
        leftHostEl.style.display = isUtilityOnly ? "none" : "flex";
      }
      const rightHostEl = rightHeaderActionHostMapRef.current.get(grp.id);
      if (rightHostEl) {
        rightHostEl.style.display =
          grp.id === nextTradesGroupId ? "flex" : "none";
      }
    }

    setTradesGroupId((prev) =>
      prev === nextTradesGroupId ? prev : nextTradesGroupId
    );

    if (tradesPanel) {
      const totalH = Math.max(containerRef.current?.clientHeight ?? 820, 480);
      const curH =
        tradesPanel.group.element?.clientHeight ||
        tradesPanel.group.api.height ||
        220;
      const nextStage: BottomSnapStage =
        curH <= 85
          ? "compact"
          : curH >= Math.round(totalH * 0.46)
            ? "tall"
            : "normal";
      setBottomSnapStage((prev) => (prev === nextStage ? prev : nextStage));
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
        const tradesH = Math.min(340, Math.max(210, Math.round(totalH * 0.34)));

        const chartPanel = api.addPanel({
          id: CORE_CHART_ID,
          component: "chart",
          title: chartTitle,
          minimumWidth: 320,
          minimumHeight: 150,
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
          minimumHeight: 42,
        });

        // Re-sync any existing dynamic AI/Slash/Extra coin nodes into the main chart tab strip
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
        applyCoreConstraints(api);

        requestAnimationFrame(() => {
          if (apiRef.current !== api) return;
          try {
            applyCoreConstraints(api);
            statsPanel.group.api.setSize({ width: statsW });
            tradesPanel.group.api.setSize({ height: tradesH });
            syncGroupHeaderState(api);
          } catch {
            // Ignore resize if group disposed
          }
        });
      } finally {
        suppressRemoveRef.current = false;
      }
      syncGroupHeaderState(api);
    },
    [getCoreTitles, applyCoreConstraints, syncGroupHeaderState]
  );

  const handleSnapBottomPane = useCallback(() => {
    const api = apiRef.current;
    if (!api) return;
    const tradesPanel = api.getPanel(CORE_TRADES_ID);
    if (!tradesPanel) return;

    applyCoreConstraints(api);

    const totalH = Math.max(containerRef.current?.clientHeight ?? 820, 480);
    const curH =
      tradesPanel.group.element?.clientHeight ||
      tradesPanel.group.api.height ||
      220;

    const compactH = 44;
    const normalH = Math.min(340, Math.max(210, Math.round(totalH * 0.34)));
    const tallH = Math.min(
      Math.round(totalH * 0.62),
      Math.max(360, Math.round(totalH * 0.56))
    );

    let targetH: number;
    let nextStage: BottomSnapStage;
    if (curH <= 85) {
      targetH = normalH;
      nextStage = "normal";
    } else if (curH < Math.round(totalH * 0.46)) {
      targetH = tallH;
      nextStage = "tall";
    } else {
      targetH = compactH;
      nextStage = "compact";
    }

    try {
      tradesPanel.group.api.setSize({ height: targetH });
      setBottomSnapStage(nextStage);
    } catch {
      // Ignore if group disposed
    }
  }, [applyCoreConstraints]);

  const handleResetLayoutAction = useCallback(() => {
    if (onRunSlashCommand) {
      onRunSlashCommand({ kind: "reset" });
      return;
    }
    const api = apiRef.current;
    if (!api) return;
    writeDockLayoutV2(null);
    buildDefaultLayout(api);
    try {
      const json = api.toJSON() as unknown as Record<string, unknown>;
      writeDockLayoutV2(json);
      onLayoutChangeRef.current(json);
    } catch {
      onLayoutChangeRef.current(null);
    }
  }, [onRunSlashCommand, buildDefaultLayout]);

  // Mount Dockview instance once
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const leftHostMap = headerActionHostMapRef.current;
    const rightHostMap = rightHeaderActionHostMapRef.current;

    const api = createDockview(el, {
      theme: {
        name: "daneon",
        className: "dockview-theme-daneon",
        colorScheme: "dark",
        gap: 10,
      },
      proportionalLayout: true,
      disableFloatingGroups: false,
      defaultTabComponent: "daneon-tab",
      createTabComponent: ({ id }) => {
        if (isCorePanelId(id)) {
          return new CoreLockedTab();
        }
        return new DefaultTab();
      },
      createLeftHeaderActionComponent: (group) => {
        headerActionSeqRef.current += 1;
        const hostId = `hdr_add_${headerActionSeqRef.current}`;
        const groupId = group.id;
        const hostEl = document.createElement("div");
        hostEl.className = "flex h-full items-center";

        const renderer: IHeaderActionsRenderer = {
          element: hostEl,
          init: () => {
            leftHostMap.set(groupId, hostEl);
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
            if (leftHostMap.get(groupId) === hostEl) {
              leftHostMap.delete(groupId);
            }
            setHeaderActionHosts((prev) =>
              prev.filter((item) => item.id !== hostId)
            );
          },
        };
        return renderer;
      },
      createRightHeaderActionComponent: (group) => {
        headerActionSeqRef.current += 1;
        const hostId = `hdr_snap_${headerActionSeqRef.current}`;
        const groupId = group.id;
        const hostEl = document.createElement("div");
        hostEl.className = "flex h-full items-center";

        const renderer: IHeaderActionsRenderer = {
          element: hostEl,
          init: () => {
            rightHostMap.set(groupId, hostEl);
            const hasTrades = group.panels.some((p) => p.id === CORE_TRADES_ID);
            hostEl.style.display = hasTrades ? "flex" : "none";
            setRightHeaderActionHosts((prev) => [
              ...prev.filter((item) => item.id !== hostId),
              { id: hostId, groupId, element: hostEl },
            ]);
          },
          dispose: () => {
            if (rightHostMap.get(groupId) === hostEl) {
              rightHostMap.delete(groupId);
            }
            setRightHeaderActionHosts((prev) =>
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

    // Restore persisted v2 layout ONLY when ALL 3 core panels are present; otherwise heal to clean 3-pane default
    const restoreOrBuild = (rawLayout: Record<string, unknown> | null) => {
      let restoredOk = false;
      if (rawLayout) {
        suppressRemoveRef.current = true;
        try {
          api.fromJSON(rawLayout as unknown as SerializedDockview);
          const hasAllCore =
            Boolean(api.getPanel(CORE_CHART_ID)) &&
            Boolean(api.getPanel(CORE_STATS_ID)) &&
            Boolean(api.getPanel(CORE_TRADES_ID));
          restoredOk = api.totalPanels >= 3 && hasAllCore;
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
        applyCoreConstraints(api);
        syncGroupHeaderState(api);
      }
    };

    restoreOrBuild(readDockLayoutV2());

    // Debounced layout persistence to daneon_dock_layout_v2 + Zustand
    const layoutDisp = api.onDidLayoutChange(() => {
      if (suppressRemoveRef.current) return;
      syncGroupHeaderState(api);
      if (layoutSaveTimerRef.current) {
        clearTimeout(layoutSaveTimerRef.current);
      }
      layoutSaveTimerRef.current = setTimeout(() => {
        if (apiRef.current !== api) return;
        try {
          const hasAllCore =
            Boolean(api.getPanel(CORE_CHART_ID)) &&
            Boolean(api.getPanel(CORE_STATS_ID)) &&
            Boolean(api.getPanel(CORE_TRADES_ID));
          if (!hasAllCore) return;
          const json = api.toJSON() as unknown as Record<string, unknown>;
          writeDockLayoutV2(json);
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
      applyCoreConstraints(api);
      syncGroupHeaderState(api);
    });

    const moveDisp = api.onDidMovePanel(() => {
      if (suppressRemoveRef.current) return;
      applyCoreConstraints(api);
      syncGroupHeaderState(api);
    });

    // Closing a dynamic tab removes its node cleanly; core panels self-heal immediately if ever removed
    const removeDisp = api.onDidRemovePanel((panel) => {
      if (suppressRemoveRef.current) return;
      if (isCorePanelId(panel.id)) {
        queueMicrotask(() => {
          if (apiRef.current !== api) return;
          const missingCore =
            !api.getPanel(CORE_CHART_ID) ||
            !api.getPanel(CORE_STATS_ID) ||
            !api.getPanel(CORE_TRADES_ID);
          if (missingCore) {
            buildDefaultLayout(api);
          }
        });
        return;
      }
      syncGroupHeaderState(api);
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
        syncGroupHeaderState(api);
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
        writeDockLayoutV2(null);
        buildDefaultLayout(api);
        try {
          const json = api.toJSON() as unknown as Record<string, unknown>;
          writeDockLayoutV2(json);
          onLayoutChangeRef.current(json);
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
      leftHostMap.clear();
      rightHostMap.clear();
      setPortalPanels([]);
      setHeaderActionHosts([]);
      setRightHeaderActionHosts([]);
    };
  }, [buildDefaultLayout, applyCoreConstraints, syncGroupHeaderState]);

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
      syncGroupHeaderState(api);
    }
  }, [dynamicNodes, locale, syncGroupHeaderState]);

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
              onOpenCoinPickerForNewTab={onOpenCoinPickerForNewTab}
              onRunSlashCommand={onRunSlashCommand}
              onRunPrompt={onRunPrompt}
              onOpenAiSidebar={onOpenAiSidebar}
              onResetLayout={handleResetLayoutAction}
            />,
            host.element,
            host.id
          )
        )}
      {rightHeaderActionHosts
        .filter((host) => host.groupId === tradesGroupId)
        .map((host) =>
          createPortal(
            <BottomPaneSnapButton
              stage={bottomSnapStage}
              onSnap={handleSnapBottomPane}
            />,
            host.element,
            host.id
          )
        )}
    </div>
  );
}
