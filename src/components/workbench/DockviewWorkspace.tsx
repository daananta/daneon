"use client";

import dynamic from "next/dynamic";
import {
  Component,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ErrorInfo,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { refreshMarket } from "@/terminal/pool-snapshot";
import { usePoolFull } from "@/components/terminal/usePoolFull";
import {
  DefaultTab,
  createDockview,
  type DockviewApi,
  type GroupPanelPartInitParameters,
  type IContentRenderer,
  type IHeaderActionsRenderer,
  type SerializedDockview,
} from "dockview";
import { Plus } from "lucide-react";
import { toast } from "sonner";
import type { SolanaPool } from "@/lib/types";
import type { ParsedSlashCommand } from "@/lib/commands";
import type {
  SolanaInjectedProvider,
  SolanaWalletPortfolio,
} from "@/lib/solana-wallet-client";
import type {
  WhiteboardGraphState,
  WhiteboardNodeItem,
  WhiteboardNodeKind,
} from "@/whiteboard/types";
import { useWorkbenchStore } from "@/store/workbenchStore";
import { useLanguage } from "@/lib/i18n";
import type { GenUiAppSpec } from "@/lib/genui-engine";
import type { PinnedGenUiTarget } from "@/lib/genui/element-patch";
import { localizeGenUiTitle } from "@/lib/genui/localize-spec";
import { resolveStrategyTitleForLocale } from "@/lib/strategy-ir/recompile";
import { PanelState } from "@/components/ui/PanelState";
import { TerminalHeaderStrip } from "@/components/terminal/TerminalHeaderStrip";
import { TerminalRightStats } from "@/components/terminal/TerminalRightStats";
import { TerminalBottomTabs } from "@/components/terminal/TerminalBottomTabs";
import { PanelRenderer } from "@/panels/PanelRenderer";
import { NewTabPanel } from "@/panels/new-tab/NewTabPanel";
import type { LivePriceTickEvent } from "@/components/terminal/TradingViewChart";
import {
  DOCK_LAYOUT_V3_STORAGE_KEY,
  LEGACY_DOCK_LAYOUT_V2_KEY,
} from "@/lib/storage-keys";

export { DOCK_LAYOUT_V3_STORAGE_KEY };

function PanelChunkSkeleton() {
  return (
    <div
      role="status"
      aria-label="Loading panel"
      className="flex h-full w-full flex-col gap-3 bg-surface-1 p-4"
    >
      <div className="flex items-center justify-between gap-3 border-b border-border pb-3">
        <div className="h-4 w-40 animate-pulse rounded bg-surface-2" />
        <div className="h-6 w-20 animate-pulse rounded bg-surface-2" />
      </div>
      <div className="grid grid-cols-3 gap-2.5">
        <div className="h-16 animate-pulse rounded-[var(--radius-panel)] border border-border bg-surface-2/70" />
        <div className="h-16 animate-pulse rounded-[var(--radius-panel)] border border-border bg-surface-2/70" />
        <div className="h-16 animate-pulse rounded-[var(--radius-panel)] border border-border bg-surface-2/70" />
      </div>
      <div className="min-h-[120px] flex-1 animate-pulse rounded-[var(--radius-panel)] border border-border bg-surface-2/50" />
    </div>
  );
}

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

const GenUiPanel = dynamic(
  () => import("@/panels/genui/GenUiPanel").then((m) => m.GenUiPanel),
  {
    ssr: false,
    loading: () => <PanelChunkSkeleton />,
  }
);

const PortfolioPanel = dynamic(
  () => import("@/panels/portfolio/PortfolioPanel").then((m) => m.PortfolioPanel),
  {
    ssr: false,
    loading: () => <PanelChunkSkeleton />,
  }
);

const CORE_STATS_ID = "dock_stats";
const CORE_TRADES_ID = "dock_trades";
const CORE_BOOT_ID = "dock_boot";
const LEGACY_CORE_CHART_ID = "dock_chart";
const DYNAMIC_PANEL_PREFIX = "node:";
// Exact 36px single-row toolbar height when bottom Trades pane is collapsed
const TRADES_COLLAPSED_HEIGHT = 36;

type BottomSnapStage = "compact" | "normal" | "tall";

function isCorePanelId(id: string): boolean {
  return id === CORE_STATS_ID || id === CORE_TRADES_ID || id === CORE_BOOT_ID;
}

function readDockLayoutV3(): Record<string, unknown> | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(DOCK_LAYOUT_V3_STORAGE_KEY);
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

function writeDockLayoutV3(layout: Record<string, unknown> | null): void {
  if (typeof window === "undefined") return;
  try {
    if (layout === null) {
      window.localStorage.removeItem(DOCK_LAYOUT_V3_STORAGE_KEY);
      window.localStorage.removeItem(LEGACY_DOCK_LAYOUT_V2_KEY);
    } else {
      window.localStorage.setItem(
        DOCK_LAYOUT_V3_STORAGE_KEY,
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

function formatCloseTabAriaLabel(titleText: string, locale: "vi" | "en"): string {
  const cleanTitle = titleText.trim();
  if (locale === "vi") {
    return cleanTitle ? `Đóng ${cleanTitle}` : "Đóng";
  }
  return cleanTitle ? `Close ${cleanTitle}` : "Close";
}

class LocalizedDefaultTab extends DefaultTab {
  private readonly getLocale: () => "vi" | "en";
  private panelId = "";

  constructor(getLocale: () => "vi" | "en") {
    super();
    this.getLocale = getLocale;
  }

  private stampPanelId(): void {
    if (!this.panelId) return;
    this.element.setAttribute("data-panel-id", this.panelId);
    const outerTab = this.element.closest(".dv-tab");
    if (outerTab) {
      outerTab.setAttribute("data-panel-id", this.panelId);
    } else {
      requestAnimationFrame(() => {
        this.element
          .closest(".dv-tab")
          ?.setAttribute("data-panel-id", this.panelId);
      });
    }
  }

  private syncCloseLabel(): void {
    const titleEl = this.element.querySelector<HTMLElement>(
      ".dv-default-tab-content"
    );
    const titleText = (titleEl?.textContent ?? "").trim();
    if (titleEl && titleText) {
      titleEl.title = titleText;
    }
    const actionEl = this.element.querySelector<HTMLElement>(
      ".dv-default-tab-action"
    );
    if (!actionEl) return;
    actionEl.setAttribute(
      "aria-label",
      formatCloseTabAriaLabel(titleText, this.getLocale())
    );
  }

  override init(params: GroupPanelPartInitParameters): void {
    super.init(params);
    this.panelId = params.api.id;
    this.stampPanelId();
    this.syncCloseLabel();
    this.addDisposables(
      params.api.onDidTitleChange(() => {
        this.syncCloseLabel();
      })
    );
  }
}

interface DockPanelErrorBoundaryProps {
  title: string;
  description: string;
  children: ReactNode;
}

interface DockPanelErrorBoundaryState {
  hasError: boolean;
  message: string;
}

class DockPanelErrorBoundary extends Component<
  DockPanelErrorBoundaryProps,
  DockPanelErrorBoundaryState
> {
  state: DockPanelErrorBoundaryState = { hasError: false, message: "" };

  static getDerivedStateFromError(error: Error): DockPanelErrorBoundaryState {
    return { hasError: true, message: error?.message || "" };
  }

  componentDidCatch(_error: Error, _info: ErrorInfo): void {
    void _error;
    void _info;
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex h-full w-full items-center justify-center bg-surface-1 p-4">
          <PanelState
            status="error"
            title={this.props.title}
            description={this.state.message || this.props.description}
          />
        </div>
      );
    }
    return this.props.children;
  }
}

function DockPanelContentHost({ render }: { render: () => ReactNode }) {
  return <>{render()}</>;
}

export interface DockviewWorkspaceHandle {
  getLayoutJson: () => Record<string, unknown> | null;
  applyLayoutJson: (layout: Record<string, unknown> | null) => void;
  resetLayout: () => void;
  activatePanelForNode: (nodeId: string) => void;
  setSwapVisible: (visible: boolean) => void;
}

export interface DockviewWorkspaceProps {
  graph: WhiteboardGraphState;
  pools: SolanaPool[];
  poolsError?: string | null;
  onRetryPools?: () => void;
  failedHydratePools?: Record<string, string>;
  onRetryHydratePool?: (poolAddress: string) => void;
  activePool: SolanaPool | null;
  activePoolAddress: string;
  focusNodeRequest: { nodeId: string; seq: number } | null;
  onCreateNewTab: () => void;
  onEnsureNewTab: () => void;
  onTransformNewTabToPool: (nodeId: string, pool: SolanaPool) => void;
  onTransformNewTabWithSlash: (nodeId: string, cmd: ParsedSlashCommand) => void;
  onTransformNewTabWithPrompt: (nodeId: string, prompt: string) => void;
  onOpenExecutionFlowForNode?: (genUiNodeId: string) => void;
  externalSwapAmount?: import("@/store/workbenchStore").SwapAmountPrefill | null;
  onApplyAmountToSwap?: import("@/terminal/swap-prefill").ApplyUsdcBuy;
  pendingAiNodeId?: string | null;
  aiRunning?: boolean;
  onUpdateNode: (
    nodeId: string,
    updater: (prev: WhiteboardNodeItem) => WhiteboardNodeItem
  ) => void;
  onRemoveNode: (nodeId: string) => void;
  onEvolveGenUi: (nodeId: string) => void;
  onPatchGenUiSpec?: (nodeId: string, nextSpec: GenUiAppSpec) => void;
  onSubmitPinnedEdit?: (
    nodeId: string,
    target: PinnedGenUiTarget,
    comment: string
  ) => void;
  onRunPrompt: (prompt: string) => void;
  onRefreshPlan?: (prompt: string, target: import("@/lib/genui/types").RefreshPlanTarget) => void;
  onSelectNode: (nodeId: string | null) => void;
  walletAddress?: string | null;
  walletName?: string | null;
  walletMode?: "connected" | "watch" | null;
  walletPortfolio?: SolanaWalletPortfolio | null;
  walletProvider?: SolanaInjectedProvider | null;
  onOpenWalletConnect?: () => void;
  onOpenPortfolioTab?: () => void;
  onOpenPoolChart?: (poolAddress: string, symbol: string) => void;
  isWatchlisted: (poolAddress: string) => boolean;
  onToggleWatchlist: (pool: SolanaPool) => void;
  onSelectRelatedPool: (poolAddress: string, name?: string) => void;
  onSelectMarketCoin: (symbol: string) => void;
  onInspectWalletAddress: (address: string) => void;
  onSwapVisibilityChange?: (visible: boolean) => void;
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

function dynamicPanelId(nodeId: string): string {
  return `${DYNAMIC_PANEL_PREFIX}${nodeId}`;
}

function extractNodeIdFromPanelId(panelId: string): string | null {
  return panelId.startsWith(DYNAMIC_PANEL_PREFIX)
    ? panelId.slice(DYNAMIC_PANEL_PREFIX.length)
    : null;
}

function localizePersistedTabTitle(
  rawTitle: string,
  locale: "vi" | "en"
): string {
  const trimmed = rawTitle.trim();
  if (!trimmed) return trimmed;
  let text = localizeGenUiTitle(trimmed, locale);

  if (locale === "en") {
    if (/^Danh mục$/i.test(text)) return "Portfolio";
    if (/^Tab mới$/i.test(text)) return "New Tab";
    if (/^Biểu đồ$/i.test(text)) return "Chart";

    // Handle "DCA SOL 4 lệnh ..." -> "SOL 4-Tranche DCA ..."
    const dcaMatch = /^DCA\s+([A-Za-z0-9x]+)\s+(\d+)\s*lệnh(?:\s+(.*))?$/i.exec(
      text
    );
    if (dcaMatch) {
      const sym = dcaMatch[1];
      const count = dcaMatch[2];
      const rawSuffix = (dcaMatch[3] ?? "").trim();
      const suffix = rawSuffix
        ? rawSuffix
            .replace(/\bbắt đáy\b/gi, "Dip")
            .replace(/\btheo bậc\b/gi, "Ladder")
            .replace(/\bmỗi ngày\b/gi, "Daily")
            .replace(/\bmỗi tuần\b/gi, "Weekly")
            .replace(/\bchốt lời\b/gi, "TP")
            .replace(/\bcắt lỗ\b/gi, "SL")
        : "";
      return suffix
        ? `${sym} ${count}-Tranche DCA ${suffix}`
        : `${sym} ${count}-Tranche DCA`;
    }

    // Handle "Đánh giá <asset> ..." -> "<asset> Check ..."
    const checkMatch = /^Đánh giá\s+([^·:]+?)(\s*[·:]\s*(.+))?$/i.exec(text);
    if (checkMatch) {
      const target = checkMatch[1]
        .trim()
        .replace(/^rủi ro\s+/i, "");
      const hasRisk = /^rủi ro\s+/i.test(checkMatch[1].trim());
      const tail = (checkMatch[3] ?? "")
        .trim()
        .replace(/\bTrước giao dịch\b/gi, "Pre-Trade")
        .replace(/\bKiểm tra rủi ro\b/gi, "Risk Audit");
      const base = hasRisk ? `${target} Risk Check` : `${target} Check`;
      return tail ? `${base} · ${tail}` : base;
    }

    text = text
      .replace(/\bVay\s+([A-Za-z0-9x]+)\b/gi, "Borrow $1")
      .replace(/\bThế chấp\s+([A-Za-z0-9x]+)\b/gi, "$1 Collateral")
      .replace(/\b(\d+)\s*lệnh\b/gi, "$1-Tranche")
      .replace(/\bTrước giao dịch\b/gi, "Pre-Trade")
      .replace(/\bTái cân bằng\b/gi, "Rebalance")
      .replace(/\bChiến lược\b/gi, "Strategy")
      .replace(/\bPhòng vệ\b/gi, "Hedge")
      .replace(/\bBậc thang\b/gi, "Ladder")
      .replace(/\bBắt đáy\b/gi, "Dip")
      .replace(/\bChốt lời\b/gi, "Take Profit")
      .replace(/\bCắt lỗ\b/gi, "Stop Loss")
      .replace(/\bVí\s+Demo\b/gi, "Demo Wallet")
      .replace(/\bDanh mục\b/gi, "Portfolio")
      .replace(/\bVàng\b/gi, "Gold");
    return text;
  }

  if (/^Portfolio$/i.test(text)) return "Danh mục";
  if (/^New Tab$/i.test(text)) return "Tab mới";
  if (/^Chart$/i.test(text)) return "Biểu đồ";

  const enDcaMatch =
    /^([A-Za-z0-9x]+)\s+(\d+)-Tranche\s+DCA(?:\s+(.*))?$/i.exec(text);
  if (enDcaMatch) {
    const sym = enDcaMatch[1];
    const count = enDcaMatch[2];
    const rawSuffix = (enDcaMatch[3] ?? "").trim();
    const suffix = rawSuffix
      ? rawSuffix
          .replace(/\bDip\b/gi, "bắt đáy")
          .replace(/\bLadder\b/gi, "bậc thang")
          .replace(/\bDaily\b/gi, "mỗi ngày")
          .replace(/\bWeekly\b/gi, "mỗi tuần")
      : "";
    return suffix ? `DCA ${sym} ${count} lệnh ${suffix}` : `DCA ${sym} ${count} lệnh`;
  }

  const riskCheck = /^([^·:]+?)\s+Risk\s+Check(\s*[·:]\s*(.+))?$/i.exec(text);
  const check = riskCheck ?? /^([^·:]+?)\s+Check(\s*[·:]\s*(.+))?$/i.exec(text);
  if (check) {
    const base = (riskCheck ? "Đánh giá rủi ro " : "Đánh giá ") + check[1].trim();
    text = check[3] ? base + " · " + check[3].trim().replace(/\bRisk Audit\b/gi, "Kiểm tra rủi ro") : base;
  }

  return text
    .replace(/\bBorrow\s+([A-Za-z0-9x]+)\b/gi, "Vay $1")
    .replace(/\b([A-Za-z0-9x]+)\s+Collateral\b/gi, "Thế chấp $1")
    .replace(/\b(\d+)-Tranche\b/gi, "$1 lệnh")
    .replace(/\bDemo Wallet\b/gi, "Ví Demo")
    .replace(/\bPre-Trade\b/gi, "Trước giao dịch")
    .replace(/\bRebalance\b/gi, "Tái cân bằng")
    .replace(/\bStrategy\b/gi, "Chiến lược")
    .replace(/\bHedge\b/gi, "Phòng vệ")
    .replace(/\bLadder\b/gi, "Bậc thang")
    .replace(/\bDip\b/gi, "Bắt đáy")
    .replace(/\bTake Profit\b/gi, "Chốt lời")
    .replace(/\bStop Loss\b/gi, "Cắt lỗ")
    .replace(/\bGold\b/gi, "Vàng");
}

function applyTabStripOverflowMask(tabsEl: HTMLElement): void {
  tabsEl.style.paddingRight = "0px";
  tabsEl.style.scrollPaddingRight = "14px";
  const maxScroll = tabsEl.scrollWidth - tabsEl.clientWidth;
  if (maxScroll <= 2) {
    tabsEl.style.maskImage = "";
    tabsEl.style.webkitMaskImage = "";
    return;
  }
  tabsEl.style.paddingRight = "12px";
  const canScrollLeft = tabsEl.scrollLeft > 2;
  const canScrollRight = tabsEl.scrollLeft < maxScroll - 2;
  const mask =
    canScrollLeft && canScrollRight
      ? "linear-gradient(to right, transparent 0px, black 14px, black calc(100% - 26px), transparent 100%)"
      : canScrollRight
        ? "linear-gradient(to right, black 0px, black calc(100% - 26px), transparent 100%)"
        : canScrollLeft
          ? "linear-gradient(to right, transparent 0px, black 14px, black 100%)"
          : "";
  tabsEl.style.maskImage = mask;
  tabsEl.style.webkitMaskImage = mask;
}

function formatExecutionFlowTabTitle(
  rawTitle: string,
  locale: "vi" | "en"
): string {
  const isVi = locale === "vi";
  const trimmed = rawTitle.trim();
  if (!trimmed) {
    return isVi ? "Quy trình thực thi" : "Execution Flow";
  }
  const stripped = trimmed
    .replace(
      /^(?:(?:Quy trình|Luồng thực thi|Flow|Execution Flow)\s*[·:\-]\s*)+/i,
      ""
    )
    .trim();
  if (!stripped) {
    return isVi ? "Quy trình thực thi" : "Execution Flow";
  }
  const localizedBody = localizePersistedTabTitle(stripped, locale);
  if (
    isVi
      ? /^(?:quy trình|luồng thực thi)\b/i.test(localizedBody)
      : /^(?:flow|execution flow)\b/i.test(localizedBody)
  ) {
    return localizedBody;
  }
  return `${isVi ? "Quy trình · " : "Flow · "}${localizedBody}`;
}

function localizeNodeTitle(
  node: WhiteboardNodeItem,
  locale: "vi" | "en",
  poolsByAddress?: Map<string, SolanaPool>,
  allNodes?: ReadonlyArray<WhiteboardNodeItem>
): string {
  const isVi = locale === "vi";
  if (node.kind === "new-tab") {
    return isVi ? "Tab mới" : "New Tab";
  }
  if (node.kind === "portfolio") {
    return isVi ? "Danh mục" : "Portfolio";
  }

  if (node.kind === "pool-root") {
    const pool = node.poolAddress ? poolsByAddress?.get(node.poolAddress) : null;
    if (pool) {
      return `${pool.baseSymbol} / ${pool.quoteSymbol}`;
    }
    return node.title || (isVi ? "Biểu đồ" : "Chart");
  }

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

  if (node.kind === "execution-flow") {
    const srcId = node.executionFlowConfig?.sourceGenUiNodeId;
    const linked = srcId ? allNodes?.find((n) => n.id === srcId) : undefined;
    const irTitle = resolveStrategyTitleForLocale(linked?.genUiApp, locale);
    if (irTitle) {
      return `${isVi ? "Quy trình · " : "Flow · "}${irTitle}`;
    }
    const baseTitle = node.executionFlowConfig
      ? isVi
        ? node.executionFlowConfig.titleVi
        : node.executionFlowConfig.titleEn
      : node.title;
    return formatExecutionFlowTabTitle(baseTitle, locale);
  }

  if (node.kind === "genui-app") {
    const irTitle = resolveStrategyTitleForLocale(node.genUiApp, locale);
    if (irTitle) return irTitle;
    return localizePersistedTabTitle(node.title, locale);
  }

  return localizePersistedTabTitle(node.title, locale);
}

function findCenterAnchor(api: DockviewApi): {
  referencePanel: NonNullable<ReturnType<DockviewApi["getPanel"]>>;
  direction: "within" | "above" | "left";
} | null {
  const existingCenter = api.panels.find((p) =>
    p.id.startsWith(DYNAMIC_PANEL_PREFIX)
  );
  if (existingCenter) {
    return { referencePanel: existingCenter, direction: "within" };
  }
  const bootPanel = api.getPanel(CORE_BOOT_ID);
  if (bootPanel) {
    return { referencePanel: bootPanel, direction: "within" };
  }
  const tradesPanel = api.getPanel(CORE_TRADES_ID);
  if (tradesPanel) {
    return { referencePanel: tradesPanel, direction: "above" };
  }
  const statsPanel = api.getPanel(CORE_STATS_ID);
  if (statsPanel) {
    return { referencePanel: statsPanel, direction: "left" };
  }
  return null;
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
    source: string;
    priceUsd: number;
    direction: "up" | "down" | "flat";
  } | null>(null);

  // Remove the live indicator when the feed goes quiet, including during a pause.
  useEffect(() => {
    if (!liveTickState) return;
    const timer = window.setTimeout(() => setLiveTickState(null), 30_000);
    return () => window.clearTimeout(timer);
  }, [liveTickState]);

  const poolFullQuery = usePoolFull(poolAddress);

  // Keep global pools store in sync with fresher pool-full 24h% & stats so Top Bar matches Chart Sub-Header on every coin
  useEffect(() => {
    const store = useWorkbenchStore.getState();
    const updated = refreshMarket(store.pools, poolFullQuery.data);
    if (updated !== store.pools) store.setPools(updated);
  }, [poolFullQuery.data]);

  const handleLivePriceTick = useCallback(
    (tick: LivePriceTickEvent) => {
      if (!Number.isFinite(tick.priceUsd) || tick.priceUsd <= 0) return;
      if (!poolAddress) return;
      setLiveTickState({
        address: poolAddress,
        source: tick.source,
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
        livePriceSource={liveTick?.source}
        updatedAt={poolFullQuery.poolPriceAt}
        isStale={poolFullQuery.poolPriceStale}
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

export function DockviewWorkspace({
  graph,
  pools,
  poolsError,
  onRetryPools,
  failedHydratePools,
  onRetryHydratePool,
  activePool,
  activePoolAddress,
  focusNodeRequest,
  onCreateNewTab,
  onEnsureNewTab,
  onTransformNewTabToPool,
  onTransformNewTabWithSlash,
  onTransformNewTabWithPrompt,
  onOpenExecutionFlowForNode,
  externalSwapAmount = null,
  onApplyAmountToSwap,
  pendingAiNodeId = null,
  aiRunning = false,
  onUpdateNode,
  onRemoveNode,
  onEvolveGenUi,
  onPatchGenUiSpec,
  onSubmitPinnedEdit,
  onRunPrompt,
  onRefreshPlan,
  onSelectNode,
  walletAddress,
  walletName = null,
  walletMode = null,
  walletPortfolio = null,
  walletProvider,
  onOpenWalletConnect,
  onOpenPortfolioTab,
  onOpenPoolChart,
  isWatchlisted,
  onToggleWatchlist,
  onSelectRelatedPool,
  onSelectMarketCoin,
  onInspectWalletAddress,
  onSwapVisibilityChange,
  onHandleReady,
}: DockviewWorkspaceProps) {
  const { locale, t, tk } = useLanguage();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const apiRef = useRef<DockviewApi | null>(null);
  const didRestoreLayoutRef = useRef(false);
  const suppressRemoveRef = useRef(false);
  const layoutSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastFocusSeqRef = useRef(0);
  const lastToastErrorRef = useRef<string>("");
  const headerActionSeqRef = useRef(0);
  const lastExpandedTradesHeightRef = useRef<number>(260);
  const lastAutoTradesContextRef = useRef<string>("");

  const [portalPanels, setPortalPanels] = useState<PortalPanelEntry[]>([]);
  const [headerActionHosts, setHeaderActionHosts] = useState<
    HeaderActionHostEntry[]
  >([]);
  const [utilityGroupIds, setUtilityGroupIds] = useState<Set<string>>(
    () => new Set()
  );
  const [bottomSnapStage, setBottomSnapStage] =
    useState<BottomSnapStage>("normal");

  const headerActionHostMapRef = useRef<Map<string, HTMLDivElement>>(new Map());

  // Refs for latest callbacks & data inside Dockview imperative event listeners
  const onRemoveNodeRef = useRef(onRemoveNode);
  const onEnsureNewTabRef = useRef(onEnsureNewTab);
  const onSelectNodeRef = useRef(onSelectNode);
  const onSwapVisibilityChangeRef = useRef(onSwapVisibilityChange);
  const onHandleReadyRef = useRef(onHandleReady);
  const localeRef = useRef(locale);
  const hydrated = useWorkbenchStore((s) => s.hydrated);
  const selectedNodeId = useWorkbenchStore((s) => s.selectedNodeId);
  const didRestoreSelectedAfterHydrationRef = useRef(false);
  const prevNodeKindsRef = useRef<Map<string, WhiteboardNodeKind>>(new Map());
  const arrivalTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(
    new Map()
  );

  useEffect(() => {
    const timers = arrivalTimersRef.current;
    return () => {
      for (const timer of timers.values()) {
        clearTimeout(timer);
      }
      timers.clear();
    };
  }, []);

  const flashTabArrival = useCallback((panelId: string) => {
    const triggerOnElement = (tabEl: HTMLElement) => {
      const existingTimer = arrivalTimersRef.current.get(panelId);
      if (existingTimer) {
        clearTimeout(existingTimer);
      }
      if (tabEl.getAttribute("data-tab-arrived") === "true") {
        tabEl.removeAttribute("data-tab-arrived");
        void tabEl.offsetWidth;
      }
      tabEl.setAttribute("data-tab-arrived", "true");
      try {
        tabEl.scrollIntoView({ inline: "nearest", block: "nearest" });
      } catch {
        // Ignore scroll errors on detached elements
      }
      const timer = setTimeout(() => {
        tabEl.removeAttribute("data-tab-arrived");
        if (arrivalTimersRef.current.get(panelId) === timer) {
          arrivalTimersRef.current.delete(panelId);
        }
      }, 3_600);
      arrivalTimersRef.current.set(panelId, timer);
    };

    const findTab = (): HTMLElement | null => {
      const container = containerRef.current;
      if (!container) return null;
      const escaped =
        typeof CSS !== "undefined" && typeof CSS.escape === "function"
          ? CSS.escape(panelId)
          : panelId.replace(/["\\]/g, "\\$&");
      return container.querySelector<HTMLElement>(
        `.dv-tab[data-panel-id="${escaped}"]`
      );
    };

    requestAnimationFrame(() => {
      const tabEl = findTab();
      if (tabEl) {
        triggerOnElement(tabEl);
        return;
      }
      requestAnimationFrame(() => {
        const retryEl = findTab();
        if (retryEl) {
          triggerOnElement(retryEl);
        }
      });
    });
  }, []);
  const isPortfolioTabActive = useMemo(() => {
    if (!selectedNodeId) return false;
    return (
      graph.nodes.find((n) => n.id === selectedNodeId)?.kind === "portfolio"
    );
  }, [graph.nodes, selectedNodeId]);

  const poolsByAddress = useMemo(
    () => new Map(pools.map((p) => [p.address, p])),
    [pools]
  );
  const poolsByAddressRef = useRef(poolsByAddress);

  useEffect(() => {
    onRemoveNodeRef.current = onRemoveNode;
    onEnsureNewTabRef.current = onEnsureNewTab;
    onSelectNodeRef.current = onSelectNode;
    onSwapVisibilityChangeRef.current = onSwapVisibilityChange;
    onHandleReadyRef.current = onHandleReady;
    localeRef.current = locale;
    poolsByAddressRef.current = poolsByAddress;
  });

  // React Query: fetch pool-full metadata & coin overview for active primary pool
  const resolvedPoolAddress = activePool?.address || activePoolAddress;
  const poolFullQuery = usePoolFull(resolvedPoolAddress, true);

  // Keep global pools store in sync with fresher pool-full 24h% & stats so Top Bar matches Chart Sub-Header on every coin
  useEffect(() => {
    const store = useWorkbenchStore.getState();
    const updated = refreshMarket(store.pools, poolFullQuery.data);
    if (updated !== store.pools) store.setPools(updated);
  }, [poolFullQuery.data]);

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

  const getUtilityTitles = useCallback(() => {
    const isVi = localeRef.current === "vi";
    return {
      statsTitle: isVi ? "Hoán đổi" : "Swap",
      tradesTitle: isVi ? "Giao dịch & Ví" : "Trades & Holders",
    };
  }, []);

  const applyCoreConstraints = useCallback((api: DockviewApi) => {
    try {
      for (const grp of api.groups) {
        if (grp.panels.some((p) => p.id.startsWith(DYNAMIC_PANEL_PREFIX))) {
          grp.api.setConstraints({ minimumWidth: 320, minimumHeight: 150 });
        }
      }
      api
        .getPanel(CORE_TRADES_ID)
        ?.group.api.setConstraints({
          minimumWidth: 320,
          minimumHeight: TRADES_COLLAPSED_HEIGHT,
        });
      // The mobile stage contains a chart and a full-width order pane side by side.
      const phoneWidth = window.innerWidth < 768 ? window.innerWidth : null;
      api.getPanel(CORE_STATS_ID)?.group.api.setConstraints({
        minimumWidth: phoneWidth ?? 292,
        maximumWidth: phoneWidth ?? 420,
      });
    } catch {
      // Ignore constraint errors on disposed groups
    }
  }, []);

  const syncGroupHeaderState = useCallback((api: DockviewApi) => {
    const tradesPanel = api.getPanel(CORE_TRADES_ID);

    // Hide redundant Dockview single-tab header bars on dedicated utility panes (Trades & Swap),
    // and automatically restore them if another tab is ever docked into that group.
    const nextUtility = new Set<string>();
    for (const grp of api.groups) {
      const isUtilityOnly =
        grp.panels.length > 0 &&
        grp.panels.every(
          (p) =>
            p.id === CORE_TRADES_ID ||
            p.id === CORE_STATS_ID ||
            p.id === CORE_BOOT_ID
        );
      if (isUtilityOnly) {
        nextUtility.add(grp.id);
      }

      const shouldHideHeader = isUtilityOnly && grp.panels.length === 1;
      try {
        if (grp.header.hidden !== shouldHideHeader) {
          grp.header.hidden = shouldHideHeader;
          grp.relayout();
        }
      } catch {
        // Ignore if group disposed
      }

      const leftHostEl = headerActionHostMapRef.current.get(grp.id);
      if (leftHostEl) {
        leftHostEl.style.display = isUtilityOnly ? "none" : "flex";
      }
    }

    const rootEl = containerRef.current;
    if (rootEl) {
      rootEl
        .querySelectorAll<HTMLElement>(".dv-tabs-container")
        .forEach((tabsEl) => applyTabStripOverflowMask(tabsEl));
    }

    if (tradesPanel && tradesPanel.group.api.isVisible) {
      const totalH = Math.max(containerRef.current?.clientHeight ?? 680, 400);
      const curH =
        tradesPanel.group.element?.clientHeight ||
        tradesPanel.group.api.height ||
        220;
      if (curH > 85) {
        lastExpandedTradesHeightRef.current = Math.min(
          Math.max(curH, 180),
          Math.round(totalH * 0.55)
        );
      }
      const nextStage: BottomSnapStage =
        curH <= 64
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

  const applySwapVisibility = useCallback((api: DockviewApi, visible: boolean) => {
    const statsPanel = api.getPanel(CORE_STATS_ID);
    if (!statsPanel) return;
    try {
      const grpApi = statsPanel.group.api;
      if (grpApi.isVisible !== visible) {
        grpApi.setVisible(visible);
      }
      if (visible) {
        const totalW = Math.max(containerRef.current?.clientWidth ?? 1120, 900);
        const targetW = Math.min(340, Math.max(296, Math.round(totalW * 0.27)));
        if (grpApi.width < 260) {
          grpApi.setSize({ width: targetW });
        }
      }
      onSwapVisibilityChangeRef.current?.(visible);
    } catch {
      // Ignore if group disposed
    }
  }, []);

  const syncTradesAutoCollapseForNode = useCallback(
    (api: DockviewApi, nodeId: string | null | undefined) => {
      if (!nodeId) return;
      const node = useWorkbenchStore.getState().graph.nodes.find((n) => n.id === nodeId);
      if (!node) return;

      const contextKey = `${node.id}:${node.kind}`;
      if (lastAutoTradesContextRef.current === contextKey) return;
      lastAutoTradesContextRef.current = contextKey;

      const tradesPanel = api.getPanel(CORE_TRADES_ID);
      if (!tradesPanel) return;

      applyCoreConstraints(api);
      const totalH = Math.max(containerRef.current?.clientHeight ?? 680, 400);
      const wasTradesVisible = tradesPanel.group.api.isVisible;
      const curH = wasTradesVisible
        ? tradesPanel.group.element?.clientHeight ||
          tradesPanel.group.api.height ||
          220
        : 0;

      // Only coin candlestick chart tabs ("pool-root") need Trades & Jupiter Swap open by default;
      // GenUI Micro-Apps (AI Lab / Quy trình), Portfolio, New Tab & analytical views get full canvas width!
      const shouldShowChartUtilities = node.kind === "pool-root";
      const shouldShowBottomDrawer = node.kind !== "portfolio";
      applySwapVisibility(api, shouldShowChartUtilities);

      if (!shouldShowBottomDrawer) {
        if (curH > 85) {
          lastExpandedTradesHeightRef.current = Math.min(
            Math.max(curH, 180),
            Math.round(totalH * 0.55)
          );
        }
        try {
          if (tradesPanel.group.api.isVisible) {
            tradesPanel.group.api.setVisible(false);
          }
          setBottomSnapStage("compact");
        } catch {
          // Ignore if group disposed
        }
        return;
      }

      if (!wasTradesVisible) {
        try {
          tradesPanel.group.api.setVisible(true);
        } catch {
          // Ignore if group disposed
        }
      }

      if (!shouldShowChartUtilities) {
        if (curH > 85) {
          lastExpandedTradesHeightRef.current = Math.min(
            Math.max(curH, 180),
            Math.round(totalH * 0.55)
          );
        }
        try {
          tradesPanel.group.api.setSize({ height: TRADES_COLLAPSED_HEIGHT });
          setBottomSnapStage("compact");
        } catch {
          // Ignore if group disposed
        }
      } else if (!wasTradesVisible || curH <= 64) {
        const defaultNormalH = Math.min(
          320,
          Math.max(210, Math.round(totalH * 0.34))
        );
        const restoreH =
          lastExpandedTradesHeightRef.current > 120
            ? Math.min(lastExpandedTradesHeightRef.current, Math.round(totalH * 0.5))
            : defaultNormalH;
        try {
          tradesPanel.group.api.setSize({ height: restoreH });
          setBottomSnapStage("normal");
        } catch {
          // Ignore if group disposed
        }
      }
    },
    [applyCoreConstraints, applySwapVisibility]
  );

  const buildDefaultLayout = useCallback(
    (api: DockviewApi) => {
      suppressRemoveRef.current = true;
      try {
        api.clear();
        const { statsTitle, tradesTitle } = getUtilityTitles();
        const totalW = Math.max(containerRef.current?.clientWidth ?? 1120, 900);
        const totalH = Math.max(containerRef.current?.clientHeight ?? 680, 480);
        const statsW = Math.min(340, Math.max(292, Math.round(totalW * 0.27)));
        const tradesH = Math.min(320, Math.max(200, Math.round(totalH * 0.34)));

        const currentNodes = useWorkbenchStore.getState().graph.nodes;
        let statsPanel: ReturnType<DockviewApi["addPanel"]>;
        let tradesPanel: ReturnType<DockviewApi["addPanel"]>;

        if (currentNodes.length > 0) {
          const [firstNode, ...restNodes] = currentNodes;
          const firstPanel = api.addPanel({
            id: dynamicPanelId(firstNode.id),
            component: "dynamic-node",
            title: localizeNodeTitle(
              firstNode,
              localeRef.current,
              poolsByAddressRef.current,
              currentNodes
            ),
            params: { nodeId: firstNode.id },
            minimumWidth: 320,
            minimumHeight: 150,
          });

          statsPanel = api.addPanel({
            id: CORE_STATS_ID,
            component: "stats",
            title: statsTitle,
            position: { referencePanel: firstPanel, direction: "right" },
            initialWidth: statsW,
            minimumWidth: 292,
          });

          tradesPanel = api.addPanel({
            id: CORE_TRADES_ID,
            component: "trades",
            title: tradesTitle,
            position: { referencePanel: firstPanel, direction: "below" },
            initialHeight: tradesH,
            minimumWidth: 320,
            minimumHeight: TRADES_COLLAPSED_HEIGHT,
          });

          for (const node of restNodes) {
            api.addPanel({
              id: dynamicPanelId(node.id),
              component: "dynamic-node",
              title: localizeNodeTitle(
                node,
                localeRef.current,
                poolsByAddressRef.current,
                currentNodes
              ),
              params: { nodeId: node.id },
              position: { referencePanel: firstPanel, direction: "within" },
              inactive: true,
            });
          }

          const selectedId = useWorkbenchStore.getState().selectedNodeId;
          const selectedPanel = selectedId
            ? api.getPanel(dynamicPanelId(selectedId))
            : null;
          (selectedPanel ?? firstPanel).api.setActive();
        } else {
          // Clean boot before topPoolsQuery hydrates root: mount a lightweight boot surface
          // above a compact 36px dock_trades bar so Trades & Holders NEVER flashes full-height.
          const bootPanel = api.addPanel({
            id: CORE_BOOT_ID,
            component: "boot",
            title: "",
            minimumWidth: 320,
            minimumHeight: 150,
          });

          statsPanel = api.addPanel({
            id: CORE_STATS_ID,
            component: "stats",
            title: statsTitle,
            position: { referencePanel: bootPanel, direction: "right" },
            initialWidth: statsW,
            minimumWidth: 292,
          });

          tradesPanel = api.addPanel({
            id: CORE_TRADES_ID,
            component: "trades",
            title: tradesTitle,
            position: { referencePanel: bootPanel, direction: "below" },
            initialHeight: TRADES_COLLAPSED_HEIGHT,
            minimumWidth: 320,
            minimumHeight: TRADES_COLLAPSED_HEIGHT,
          });
        }

        applyCoreConstraints(api);

        requestAnimationFrame(() => {
          if (apiRef.current !== api) return;
          try {
            applyCoreConstraints(api);
            statsPanel.group.api.setSize({ width: statsW });
            const activePanel = api.panels.find((p) => p.id.startsWith(DYNAMIC_PANEL_PREFIX) && p.api.isActive);
            const { graph, selectedNodeId } = useWorkbenchStore.getState();
            const activeId = extractNodeIdFromPanelId(activePanel?.id ?? "") ?? selectedNodeId;
            const activeNode = graph.nodes.find((n) => n.id === activeId);
            if (activeNode?.kind === "pool-root") {
              tradesPanel.group.api.setSize({ height: tradesH });
            } else if (activeNode?.kind !== "portfolio") {
              tradesPanel.group.api.setSize({ height: TRADES_COLLAPSED_HEIGHT });
              setBottomSnapStage("compact");
            }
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
    [getUtilityTitles, applyCoreConstraints, syncGroupHeaderState]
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

    const compactH = TRADES_COLLAPSED_HEIGHT;
    const normalH = Math.min(340, Math.max(210, Math.round(totalH * 0.34)));
    const tallH = Math.min(
      Math.round(totalH * 0.62),
      Math.max(360, Math.round(totalH * 0.56))
    );

    let targetH: number;
    let nextStage: BottomSnapStage;
    if (curH <= 64) {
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

  const handleExpandBottomPane = useCallback(() => {
    const api = apiRef.current;
    if (!api) return;
    const tradesPanel = api.getPanel(CORE_TRADES_ID);
    if (!tradesPanel) return;

    applyCoreConstraints(api);
    const totalH = Math.max(containerRef.current?.clientHeight ?? 680, 400);
    const curH =
      tradesPanel.group.element?.clientHeight ||
      tradesPanel.group.api.height ||
      TRADES_COLLAPSED_HEIGHT;
    if (curH > 64) return;

    const normalH = Math.min(320, Math.max(200, Math.round(totalH * 0.34)));
    const restoreH =
      lastExpandedTradesHeightRef.current > 120
        ? Math.min(lastExpandedTradesHeightRef.current, Math.round(totalH * 0.5))
        : normalH;
    try {
      tradesPanel.group.api.setSize({ height: restoreH });
      setBottomSnapStage("normal");
    } catch {
      // Ignore if group disposed
    }
  }, [applyCoreConstraints]);

  const handleCollapseBottomPane = useCallback(() => {
    const api = apiRef.current;
    if (!api) return;
    const tradesPanel = api.getPanel(CORE_TRADES_ID);
    if (!tradesPanel) return;

    applyCoreConstraints(api);
    const totalH = Math.max(containerRef.current?.clientHeight ?? 680, 400);
    const curH =
      tradesPanel.group.element?.clientHeight ||
      tradesPanel.group.api.height ||
      220;
    if (curH <= 64) return;
    if (curH > 85) {
      lastExpandedTradesHeightRef.current = Math.min(
        Math.max(curH, 180),
        Math.round(totalH * 0.55)
      );
    }
    try {
      tradesPanel.group.api.setSize({ height: TRADES_COLLAPSED_HEIGHT });
      setBottomSnapStage("compact");
    } catch {
      // Ignore if group disposed
    }
  }, [applyCoreConstraints]);

  // Restore only layouts with both utility panes and no legacy chart.
  const restoreOrBuild = useCallback(
    (rawLayout: Record<string, unknown> | null) => {
      const api = apiRef.current;
      if (!api) return;
      // /load sets the store synchronously, before React renders the new graph.
      const currentNodes = useWorkbenchStore.getState().graph.nodes;
      let restoredOk = false;
      if (rawLayout) {
        suppressRemoveRef.current = true;
        try {
          api.fromJSON(rawLayout as unknown as SerializedDockview);
          const hasUtilities =
            Boolean(api.getPanel(CORE_STATS_ID)) &&
            Boolean(api.getPanel(CORE_TRADES_ID));
          const hasLegacyChart = Boolean(api.getPanel(LEGACY_CORE_CHART_ID));
          restoredOk = hasUtilities && !hasLegacyChart;
          if (restoredOk) {
            const validIds = new Set(currentNodes.map((n) => n.id));
            for (const panel of [...api.panels]) {
              const nid = extractNodeIdFromPanelId(panel.id);
              if (nid && !validIds.has(nid)) {
                api.removePanel(panel);
              }
            }
            for (const node of currentNodes) {
              const pid = dynamicPanelId(node.id);
              if (!api.getPanel(pid)) {
                const anchor = findCenterAnchor(api);
                api.addPanel({
                  id: pid,
                  component: "dynamic-node",
                  title: localizeNodeTitle(
                    node,
                    localeRef.current,
                    poolsByAddressRef.current,
                    currentNodes
                  ),
                  params: { nodeId: node.id },
                  minimumWidth: 320,
                  minimumHeight: 150,
                  ...(anchor
                    ? {
                        position: {
                          referencePanel: anchor.referencePanel,
                          direction: anchor.direction,
                        },
                      }
                    : {}),
                });
              }
            }
            if (currentNodes.length > 0) {
              const staleBoot = api.getPanel(CORE_BOOT_ID);
              if (staleBoot) {
                api.removePanel(staleBoot);
              }
            } else if (!api.getPanel(CORE_BOOT_ID)) {
              const tradesPanel = api.getPanel(CORE_TRADES_ID);
              const statsPanel = api.getPanel(CORE_STATS_ID);
              const refPanel = tradesPanel ?? statsPanel;
              if (refPanel) {
                api.addPanel({
                  id: CORE_BOOT_ID,
                  component: "boot",
                  title: "",
                  minimumWidth: 320,
                  minimumHeight: 150,
                  position: {
                    referencePanel: refPanel,
                    direction: tradesPanel ? "above" : "left",
                  },
                });
                tradesPanel?.group.api.setSize({
                  height: TRADES_COLLAPSED_HEIGHT,
                });
                setBottomSnapStage("compact");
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
        const storedSelected = useWorkbenchStore.getState().selectedNodeId;
        const targetPanel = storedSelected
          ? api.getPanel(dynamicPanelId(storedSelected))
          : api.panels.find(
              (p) => p.id.startsWith(DYNAMIC_PANEL_PREFIX) && p.api.isActive
            );
        if (targetPanel) {
          targetPanel.api.setActive();
          const nid = extractNodeIdFromPanelId(targetPanel.id);
          if (nid) {
            onSelectNodeRef.current(nid);
            syncTradesAutoCollapseForNode(api, nid);
          }
        }
      }
    },
    [applyCoreConstraints, buildDefaultLayout, syncGroupHeaderState, syncTradesAutoCollapseForNode]
  );

  // Mount Dockview instance once
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const leftHostMap = headerActionHostMapRef.current;

    const api = createDockview(el, {
      theme: {
        name: "daneon",
        className: "dockview-theme-daneon",
        colorScheme: "dark",
        gap: 6,
      },
      proportionalLayout: true,
      disableFloatingGroups: false,
      defaultTabComponent: "daneon-tab",
      createTabComponent: ({ id }) => {
        if (isCorePanelId(id)) {
          return new CoreLockedTab();
        }
        return new LocalizedDefaultTab(() => localeRef.current);
      },
      createLeftHeaderActionComponent: (group) => {
        headerActionSeqRef.current += 1;
        const hostId = `hdr_add_${headerActionSeqRef.current}`;
        const groupId = group.id;
        const hostEl = document.createElement("div");
        hostEl.className = "flex h-full items-center pl-0.5";

        const renderer: IHeaderActionsRenderer = {
          element: hostEl,
          init: () => {
            leftHostMap.set(groupId, hostEl);
            const isUtilityOnly =
              group.panels.length > 0 &&
              group.panels.every(
                (p) =>
                  p.id === CORE_TRADES_ID ||
                  p.id === CORE_STATS_ID ||
                  p.id === CORE_BOOT_ID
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

    // Do not persist the empty or partially restored layout.
    const layoutDisp = api.onDidLayoutChange(() => {
      if (!didRestoreLayoutRef.current) return;
      if (suppressRemoveRef.current) return;
      syncGroupHeaderState(api);
      if (layoutSaveTimerRef.current) {
        clearTimeout(layoutSaveTimerRef.current);
      }
      layoutSaveTimerRef.current = setTimeout(() => {
        if (apiRef.current !== api) return;
        try {
          const hasUtilities =
            Boolean(api.getPanel(CORE_STATS_ID)) &&
            Boolean(api.getPanel(CORE_TRADES_ID));
          const hasCenter = api.panels.some((p) =>
            p.id.startsWith(DYNAMIC_PANEL_PREFIX)
          );
          if (!hasUtilities || !hasCenter || api.getPanel(CORE_BOOT_ID)) return;
          const json = api.toJSON() as unknown as Record<string, unknown>;
          writeDockLayoutV3(json);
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

    // Closing a center tab removes its node cleanly; if 0 center tabs remain, auto-spawn a fresh Tab mới!
    const removeDisp = api.onDidRemovePanel((panel) => {
      if (suppressRemoveRef.current) return;
      if (isCorePanelId(panel.id)) {
        if (panel.id === CORE_BOOT_ID) return;
        queueMicrotask(() => {
          if (apiRef.current !== api) return;
          const missingUtility =
            !api.getPanel(CORE_STATS_ID) || !api.getPanel(CORE_TRADES_ID);
          if (missingUtility) {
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

      const remainingCenter = api.panels.filter((p) =>
        p.id.startsWith(DYNAMIC_PANEL_PREFIX)
      );
      if (remainingCenter.length === 0) {
        onEnsureNewTabRef.current();
      }
    });

    // Activating a center panel selects that node cleanly & auto-collapses/restores bottom Trades pane
    const activeDisp = api.onDidActivePanelChange((ev) => {
      if (!ev?.panel) return;
      if (!didRestoreLayoutRef.current || suppressRemoveRef.current) return;
      const curSelected = useWorkbenchStore.getState().selectedNodeId;
      const nodeId = extractNodeIdFromPanelId(ev.panel.id);
      if (nodeId) {
        if (curSelected !== nodeId) {
          onSelectNodeRef.current(nodeId);
        }
        syncTradesAutoCollapseForNode(api, nodeId);
        try {
          const hasUtilities =
            Boolean(api.getPanel(CORE_STATS_ID)) &&
            Boolean(api.getPanel(CORE_TRADES_ID));
          const hasCenter = api.panels.some((p) =>
            p.id.startsWith(DYNAMIC_PANEL_PREFIX)
          );
          if (hasUtilities && hasCenter && !api.getPanel(CORE_BOOT_ID)) {
            writeDockLayoutV3(api.toJSON() as unknown as Record<string, unknown>);
          }
        } catch {
          // Ignore transient serialization errors
        }
      }
    });

    // Ensure clean rAF-scheduled layout reflow when container or window resizes (zero ResizeObserver loop errors)
    let resizeRafId: number | null = null;
    const scheduleLayout = (rawW: number, rawH: number) => {
      const width = Math.floor(rawW);
      const height = Math.floor(rawH);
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
    };
    const ro = new ResizeObserver((entries) => {
      const last = entries[entries.length - 1];
      if (!last) return;
      scheduleLayout(last.contentRect.width, last.contentRect.height);
    });
    ro.observe(el);
    const handleWindowResize = () => {
      applyCoreConstraints(api);
      scheduleLayout(el.clientWidth, el.clientHeight);
    };
    window.addEventListener("resize", handleWindowResize);

    const handleTabStripScroll = (ev: Event) => {
      const target = ev.target;
      if (
        target instanceof HTMLElement &&
        target.classList.contains("dv-tabs-container")
      ) {
        applyTabStripOverflowMask(target);
      }
    };
    el.addEventListener("scroll", handleTabStripScroll, {
      capture: true,
      passive: true,
    });

    const handle: DockviewWorkspaceHandle = {
      getLayoutJson: () => {
        try {
          return api.toJSON() as unknown as Record<string, unknown>;
        } catch {
          return null;
        }
      },
      applyLayoutJson: (layout) => {
        if (!didRestoreLayoutRef.current || apiRef.current !== api) return;
        restoreOrBuild(layout);
        writeDockLayoutV3(apiRef.current.toJSON() as unknown as Record<string, unknown>);
      },
      resetLayout: () => {
        lastAutoTradesContextRef.current = "";
        writeDockLayoutV3(null);
        buildDefaultLayout(api);
        onSwapVisibilityChangeRef.current?.(true);
        try {
          const json = api.toJSON() as unknown as Record<string, unknown>;
          writeDockLayoutV3(json);
        } catch {
          // V3 was cleared above, so the next mount will rebuild the default.
        }
      },
      activatePanelForNode: (nodeId) => {
        api.getPanel(dynamicPanelId(nodeId))?.api.setActive();
      },
      setSwapVisible: (visible) => {
        applySwapVisibility(api, visible);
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
      el.removeEventListener("scroll", handleTabStripScroll, true);
      window.removeEventListener("resize", handleWindowResize);
      onHandleReadyRef.current?.(null);
      ro.disconnect();
      layoutDisp.dispose();
      addDisp.dispose();
      moveDisp.dispose();
      removeDisp.dispose();
      activeDisp.dispose();
      api.dispose();
      apiRef.current = null;
      didRestoreLayoutRef.current = false;
      didRestoreSelectedAfterHydrationRef.current = false;
      leftHostMap.clear();
      setPortalPanels([]);
      setHeaderActionHosts([]);
    };
  }, [
    buildDefaultLayout,
    restoreOrBuild,
    applyCoreConstraints,
    applySwapVisibility,
    syncGroupHeaderState,
    syncTradesAutoCollapseForNode,
  ]);

  useEffect(() => {
    const api = apiRef.current;
    if (!hydrated || !api || didRestoreLayoutRef.current) return;
    restoreOrBuild(readDockLayoutV3());
    didRestoreLayoutRef.current = true;
    const el = containerRef.current;
    if (el && el.clientWidth > 0 && el.clientHeight > 0) {
      api.layout(Math.floor(el.clientWidth), Math.floor(el.clientHeight));
      syncGroupHeaderState(api);
    }
  }, [hydrated, restoreOrBuild, syncGroupHeaderState]);

  // Keep locked utility pane titles & center node titles synced with VI/EN language switch & pools
  useEffect(() => {
    const api = apiRef.current;
    if (!api) return;
    const { statsTitle, tradesTitle } = getUtilityTitles();
    api.getPanel(CORE_STATS_ID)?.api.setTitle(statsTitle);
    api.getPanel(CORE_TRADES_ID)?.api.setTitle(tradesTitle);
    for (const node of graph.nodes) {
      const panel = api.getPanel(dynamicPanelId(node.id));
      const nextTitle = localizeNodeTitle(node, locale, poolsByAddress, graph.nodes);
      if (panel && panel.title !== nextTitle) {
        panel.api.setTitle(nextTitle);
      }
    }
    const container = containerRef.current;
    if (container) {
      container.querySelectorAll<HTMLElement>(".dv-default-tab").forEach((tabEl) => {
        const titleEl = tabEl.querySelector<HTMLElement>(".dv-default-tab-content");
        const titleText = (titleEl?.textContent ?? "").trim();
        if (titleEl && titleText) {
          titleEl.title = titleText;
        }
        const actionEl = tabEl.querySelector<HTMLElement>(".dv-default-tab-action");
        if (!actionEl) return;
        actionEl.setAttribute("aria-label", formatCloseTabAriaLabel(titleText, locale));
      });
      requestAnimationFrame(() => {
        container
          .querySelectorAll<HTMLElement>(".dv-tabs-container")
          .forEach((tabsEl) => applyTabStripOverflowMask(tabsEl));
      });
    }
  }, [locale, graph.nodes, poolsByAddress, getUtilityTitles]);

  // Sync ALL center workspace nodes <-> uniform closeable Dockview tabs automatically
  useEffect(() => {
    const api = apiRef.current;
    if (!api || !didRestoreLayoutRef.current) return;

    const wasHydratedBeforeSync = didRestoreSelectedAfterHydrationRef.current;
    const prevKinds = prevNodeKindsRef.current;
    const arrivedPanelIds: string[] = [];

    const currentIds = new Set(graph.nodes.map((n) => n.id));
    let lastAddedPanelId: string | null = null;
    let recreatedCenterAboveTrades = false;

    for (const node of graph.nodes) {
      const pid = dynamicPanelId(node.id);
      const localizedTitle = localizeNodeTitle(node, locale, poolsByAddress, graph.nodes);
      const existing = api.getPanel(pid);
      if (existing) {
        if (existing.title !== localizedTitle) {
          existing.api.setTitle(localizedTitle);
        }
        const prevKind = prevKinds.get(node.id);
        if (
          wasHydratedBeforeSync &&
          prevKind === "new-tab" &&
          node.kind !== "new-tab"
        ) {
          arrivedPanelIds.push(pid);
        }
      } else {
        const anchor = findCenterAnchor(api);
        if (
          anchor?.direction === "above" ||
          anchor?.referencePanel.id === CORE_BOOT_ID
        ) {
          recreatedCenterAboveTrades = true;
        }
        api.addPanel({
          id: pid,
          component: "dynamic-node",
          title: localizedTitle,
          params: { nodeId: node.id },
          minimumWidth: 320,
          minimumHeight: 150,
          ...(anchor
            ? {
                position: {
                  referencePanel: anchor.referencePanel,
                  direction: anchor.direction,
                },
              }
            : {}),
        });
        lastAddedPanelId = pid;
        if (wasHydratedBeforeSync) {
          arrivedPanelIds.push(pid);
        }
      }
    }

    prevNodeKindsRef.current = new Map(graph.nodes.map((n) => [n.id, n.kind]));

    suppressRemoveRef.current = true;
    try {
      if (graph.nodes.length > 0) {
        const bootPanel = api.getPanel(CORE_BOOT_ID);
        if (bootPanel) {
          api.removePanel(bootPanel);
        }
      }
      for (const panel of [...api.panels]) {
        const nid = extractNodeIdFromPanelId(panel.id);
        if (nid && !currentIds.has(nid)) {
          api.removePanel(panel);
        }
      }
    } finally {
      suppressRemoveRef.current = false;
    }

    // On the first post-hydration sync, restore the exact persisted selectedNodeId
    // instead of blindly activating whichever node happened to be last in graph.nodes.
    if (hydrated && !didRestoreSelectedAfterHydrationRef.current && graph.nodes.length > 0) {
      didRestoreSelectedAfterHydrationRef.current = true;
      const storedSelected = useWorkbenchStore.getState().selectedNodeId;
      const preferredPanel =
        (storedSelected ? api.getPanel(dynamicPanelId(storedSelected)) : null) ??
        (lastAddedPanelId ? api.getPanel(lastAddedPanelId) : null) ??
        api.panels.find((p) => p.id.startsWith(DYNAMIC_PANEL_PREFIX) && p.api.isActive) ??
        api.panels.find((p) => p.id.startsWith(DYNAMIC_PANEL_PREFIX)) ??
        null;

      if (preferredPanel) {
        preferredPanel.api.setActive();
        const preferredNodeId = extractNodeIdFromPanelId(preferredPanel.id);
        if (preferredNodeId) {
          onSelectNodeRef.current(preferredNodeId);
          applyCoreConstraints(api);
          requestAnimationFrame(() => {
            if (apiRef.current !== api) return;
            if (recreatedCenterAboveTrades) {
              lastAutoTradesContextRef.current = "";
            }
            syncTradesAutoCollapseForNode(api, preferredNodeId);
            syncGroupHeaderState(api);
          });
        }
      }
      return;
    }

    if (lastAddedPanelId) {
      const addedPanel = api.getPanel(lastAddedPanelId);
      addedPanel?.api.setActive();
      const addedNodeId = extractNodeIdFromPanelId(lastAddedPanelId);
      applyCoreConstraints(api);
      if (recreatedCenterAboveTrades) {
        const totalH = Math.max(containerRef.current?.clientHeight ?? 820, 620);
        const tradesH = Math.min(340, Math.max(210, Math.round(totalH * 0.34)));
        requestAnimationFrame(() => {
          if (apiRef.current !== api) return;
          try {
            applyCoreConstraints(api);
            api.getPanel(CORE_TRADES_ID)?.group.api.setSize({ height: tradesH });
            lastAutoTradesContextRef.current = "";
            syncTradesAutoCollapseForNode(api, addedNodeId);
            syncGroupHeaderState(api);
          } catch {
            // Ignore transient resize failure
          }
        });
      } else {
        requestAnimationFrame(() => {
          if (apiRef.current !== api) return;
          syncTradesAutoCollapseForNode(api, addedNodeId);
          syncGroupHeaderState(api);
        });
      }
      syncGroupHeaderState(api);
    } else {
      // Handle in-place node kind transforms (e.g. "new-tab" -> "pool-root" or "new-tab" -> "genui-app")
      const activeDynamic = api.panels.find(
        (p) => p.id.startsWith(DYNAMIC_PANEL_PREFIX) && p.api.isActive
      );
      const activeId = activeDynamic
        ? extractNodeIdFromPanelId(activeDynamic.id)
        : useWorkbenchStore.getState().selectedNodeId;
      if (activeId) {
        syncTradesAutoCollapseForNode(api, activeId);
      }
    }

    if (wasHydratedBeforeSync && arrivedPanelIds.length > 0) {
      for (const arrivedPid of arrivedPanelIds) {
        flashTabArrival(arrivedPid);
      }
    }
  }, [
    hydrated,
    graph.nodes,
    locale,
    poolsByAddress,
    applyCoreConstraints,
    syncGroupHeaderState,
    syncTradesAutoCollapseForNode,
    flashTabArrival,
  ]);

  // Honor explicit focus requests (e.g. clicking a coin, creating a tab, or running a command)
  useEffect(() => {
    if (!focusNodeRequest) return;
    if (focusNodeRequest.seq === lastFocusSeqRef.current) return;
    lastFocusSeqRef.current = focusNodeRequest.seq;

    const api = apiRef.current;
    if (!api) return;
    api.getPanel(dynamicPanelId(focusNodeRequest.nodeId))?.api.setActive();
    syncTradesAutoCollapseForNode(api, focusNodeRequest.nodeId);
  }, [focusNodeRequest, syncTradesAutoCollapseForNode]);

  const baseSymbol = poolDetail?.baseToken.symbol ?? activePool?.baseSymbol ?? "SOL";
  const baseMint = poolDetail?.baseToken.address ?? activePool?.baseMint ?? "";

  const renderPanelContent = (entry: PortalPanelEntry) => {
    if (entry.component === "boot") {
      if (poolsError && pools.length === 0) {
        return (
          <div
            data-testid="dock-boot-error"
            className="flex h-full w-full items-center justify-center bg-surface-1 p-4"
          >
            <PanelState
              status="error"
              title={t(
                "Không thể tải dữ liệu pool CoinGecko trực tiếp",
                "Unable to load live CoinGecko Solana pools"
              )}
              description={t(
                "DaNeon không sử dụng giá giả tĩnh. Nhấn Thử lại để kết nối lại CoinGecko / GeckoTerminal.",
                "Zero static mock prices used. Click Retry to reconnect to CoinGecko / GeckoTerminal."
              )}
              onRetry={onRetryPools}
            />
          </div>
        );
      }
      return (
        <div
          data-testid="dock-boot-loading"
          className="flex h-full w-full items-center justify-center bg-surface-1 p-4"
        >
          <PanelState
            status="loading"
            title={t("Đang tải thị trường Solana...", "Loading Solana markets...")}
          />
        </div>
      );
    }

    if (entry.component === "stats") {
      if (!activePool) {
        const failedReason = activePoolAddress
          ? failedHydratePools?.[activePoolAddress]
          : undefined;
        if (failedReason) {
          return (
            <div className="flex h-full w-full items-center justify-center bg-surface-1 p-3">
              <PanelState
                status="error"
                compact
                title={t("Không tải được pool đã chọn", "Selected pool unavailable")}
                description={failedReason}
                onRetry={
                  onRetryHydratePool && activePoolAddress
                    ? () => onRetryHydratePool(activePoolAddress)
                    : undefined
                }
              />
            </div>
          );
        }
        if (poolsError && pools.length === 0) {
          return (
            <div className="flex h-full w-full items-center justify-center bg-surface-1 p-3">
              <PanelState
                status="error"
                compact
                title={t("Chưa có dữ liệu pool", "Pools unavailable")}
                onRetry={onRetryPools}
              />
            </div>
          );
        }
        return (
          <div className="h-full w-full p-3">
            <PanelState status="loading" />
          </div>
        );
      }
      return (
        <div className="h-full w-full overflow-hidden bg-surface-1">
          <TerminalRightStats
            open
            className="w-full"
            pool={activePool}
            poolPriceAt={poolFullQuery.poolPriceAt}
            poolPriceStale={poolFullQuery.poolPriceStale}
            error={poolFullQuery.isError ? (poolFullQuery.error instanceof Error ? poolFullQuery.error.message : "Failed to load pool") : null}
            onRetry={() => void poolFullQuery.refetch()}
            poolDetail={poolDetail}
            coinOverview={coinOverview}
            detailLoading={detailLoading}
            walletAddress={walletAddress}
            walletPortfolio={walletPortfolio}
            walletProvider={walletProvider}
            onOpenWalletConnect={onOpenWalletConnect}
            onOpenPortfolioTab={onOpenPortfolioTab}
            onSelectPoolForSell={(poolAddr, sym) => {
              if (poolAddr) {
                onSelectRelatedPool(poolAddr, sym);
              } else if (sym) {
                onSelectMarketCoin(sym);
              }
            }}
            externalSwapAmount={externalSwapAmount}
            allPools={pools}
          />
        </div>
      );
    }

    if (entry.component === "trades") {
      if (isPortfolioTabActive) {
        return null;
      }
      if (!activePool) {
        return (
          <div className="flex h-9 w-full items-center justify-between gap-2 bg-surface-1 px-3 text-[11px] text-zinc-400">
            <span className="truncate font-medium text-zinc-300">
              {t("Giao dịch & Ví", "Trades & Holders")}
            </span>
            <span className="shrink-0 font-mono text-[10.5px] text-zinc-500">
              {t("Đang đồng bộ...", "Syncing...")}
            </span>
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
            livePriceUsd={poolDetail?.priceUsd ?? activePool.priceUsd ?? null}
            walletAddress={walletAddress}
            walletPortfolio={walletPortfolio}
            onOpenWalletConnect={onOpenWalletConnect}
            onOpenPortfolioTab={onOpenPortfolioTab}
            onSelectPoolAddress={(addr) => onSelectRelatedPool(addr)}
            onSelectMarketCoin={(sym) => onSelectMarketCoin(sym)}
            collapsed={bottomSnapStage === "compact"}
            snapStage={bottomSnapStage}
            onSnap={handleSnapBottomPane}
            onExpandRequest={handleExpandBottomPane}
            onCollapseRequest={handleCollapseBottomPane}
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

      if (!node) {
        return (
          <div className="h-full w-full p-3">
            <PanelState status="empty" />
          </div>
        );
      }

      if (node.kind === "new-tab") {
        return (
          <NewTabPanel
            nodeId={node.id}
            pools={pools}
            activePool={activePool}
            walletAddress={walletAddress}
            aiRunning={aiRunning}
            isPendingAiTarget={pendingAiNodeId === node.id}
            onSelectCoin={(p) => onTransformNewTabToPool(node.id, p)}
            onRunSlashCommand={(cmd) => onTransformNewTabWithSlash(node.id, cmd)}
            onRunPrompt={(prompt) => onTransformNewTabWithPrompt(node.id, prompt)}
            onOpenPortfolioTab={onOpenPortfolioTab}
          />
        );
      }

      if (node.kind === "portfolio") {
        return (
          <PortfolioPanel
            pools={pools}
            walletAddress={walletAddress ?? null}
            walletName={walletName}
            walletMode={
              walletMode ??
              (walletProvider ? "connected" : walletAddress ? "watch" : null)
            }
            walletProvider={walletProvider ?? null}
            walletPortfolio={walletPortfolio}
            onOpenWalletConnect={() => onOpenWalletConnect?.()}
            onOpenPoolChart={(poolAddr, sym) => {
              if (onOpenPoolChart) {
                onOpenPoolChart(poolAddr, sym);
              } else if (poolAddr) {
                onSelectRelatedPool(poolAddr, sym);
              } else {
                onSelectMarketCoin(sym);
              }
            }}
            onRunAiPrompt={onRunPrompt}
          />
        );
      }

      // Every coin chart tab in Dockview renders strictly ITS OWN pool — NEVER silently fall back to SOL/USDC
      if (node.kind === "pool-root") {
        const ownPool = node.poolAddress
          ? poolsByAddress.get(node.poolAddress) ?? null
          : activePool ?? pools[0] ?? null;
        if (!ownPool) {
          const hydrateErr = node.poolAddress ? failedHydratePools?.[node.poolAddress] : undefined;
          if (hydrateErr) {
            return (
              <PanelState
                status="error"
                title={t("Không thể tải " + node.title, "Failed to load " + node.title)}
                description={hydrateErr}
                onRetry={onRetryHydratePool && node.poolAddress ? () => onRetryHydratePool(node.poolAddress) : undefined}
              />
            );
          }
          return (
            <div className="h-full w-full p-3">
              <PanelState
                status="loading"
                title={t(
                  `Đang đồng bộ ${node.title}...`,
                  `Syncing ${node.title}...`
                )}
              />
            </div>
          );
        }
        return (
          <DockCoinChartPane
            pool={ownPool}
            isWatchlisted={isWatchlisted}
            onToggleWatchlist={onToggleWatchlist}
          />
        );
      }

      const specMint = node.genUiApp?.evaluatedSpotMint?.trim();
      const specSymRaw =
        node.genUiApp?.evaluatedSpotSymbol?.trim() ||
        node.genUiApp?.swapTargetSymbol?.trim() ||
        "";
      const specSymClean = specSymRaw.replace(/^\$+/, "").toUpperCase();
      const specSymNorm = specSymClean === "WSOL" ? "SOL" : specSymClean;
      const specNonStableSym =
        specSymNorm && !/^(?:USDC|USDT|PYUSD|USDY|USDS)$/.test(specSymNorm)
          ? specSymNorm
          : "";
      const resolvedPool =
        (node.poolAddress ? poolsByAddress.get(node.poolAddress) : null) ??
        (specMint ? pools.find((p) => p.baseMint === specMint) : null) ??
        (specNonStableSym
          ? pools.find((p) => {
              const pSym = p.baseSymbol.trim().replace(/^\$+/, "").toUpperCase();
              return (pSym === "WSOL" ? "SOL" : pSym) === specNonStableSym;
            })
          : null) ??
        activePool ??
        pools[0] ??
        null;

      if (!resolvedPool) {
        return (
          <div className="h-full w-full p-3">
            <PanelState status="loading" />
          </div>
        );
      }

      if (node.kind === "genui-app") {
        return (
          <div className="h-full w-full overflow-hidden bg-surface-1">
            <GenUiPanel
              node={node}
              title={node.title}
              spec={node.genUiApp}
              values={node.genUiValues ?? {}}
              pool={resolvedPool}
              mode="dock"
              onChangeValue={(key, value) =>
                onUpdateNode(node.id, (prev) => ({
                  ...prev,
                  genUiValues: {
                    ...(prev.genUiValues ?? {}),
                    [key]: value,
                  },
                }))
              }
              onResetValues={() =>
                onUpdateNode(node.id, (prev) => ({
                  ...prev,
                  genUiValues: {},
                }))
              }
              onEvolveGenUi={() => onEvolveGenUi(node.id)}
              onOpenExecutionFlow={
                onOpenExecutionFlowForNode
                  ? () => onOpenExecutionFlowForNode(node.id)
                  : undefined
              }
              onApplyAmountToSwap={onApplyAmountToSwap}
              onRunPrompt={onRunPrompt}
              onRefreshPlan={onRefreshPlan}
              onOpenPortfolio={onOpenPortfolioTab}
              walletAddress={walletAddress}
              walletProvider={walletProvider}
              onOpenWalletConnect={onOpenWalletConnect}
              isAiRunning={aiRunning}
              onPatchGenUiSpec={
                onPatchGenUiSpec
                  ? (nextSpec) => onPatchGenUiSpec(node.id, nextSpec)
                  : undefined
              }
              onSubmitPinnedEdit={
                onSubmitPinnedEdit
                  ? (target, comment) =>
                      onSubmitPinnedEdit(node.id, target, comment)
                  : undefined
              }
            />
          </div>
        );
      }

      return (
        <div className="h-full w-full overflow-hidden bg-surface-1">
          <PanelRenderer
            node={node}
            pool={resolvedPool}
            allPools={pools}
            allNodes={graph.nodes}
            mode="dock"
            onUpdateNode={onUpdateNode}
            onRemoveNode={onRemoveNode}
            onEvolveGenUi={onEvolveGenUi}
            onFocusNode={(nid) =>
              apiRef.current?.getPanel(dynamicPanelId(nid))?.api.setActive()
            }
            onOpenExecutionFlow={onOpenExecutionFlowForNode}
            onApplyAmountToSwap={onApplyAmountToSwap}
            onRunPrompt={onRunPrompt}
            onRefreshPlan={onRefreshPlan}
            onOpenPortfolio={onOpenPortfolioTab}
            walletAddress={walletAddress}
            walletProvider={walletProvider}
            walletPortfolio={walletPortfolio}
            externalSwapAmount={externalSwapAmount}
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
        createPortal(
          <DockPanelErrorBoundary
            key={entry.id}
            title={t("Không thể hiển thị tab này", "Unable to render this tab")}
            description={t(
              "Dữ liệu tab bị hỏng hoặc không đầy đủ. Các tab khác vẫn hoạt động bình thường.",
              "This tab's snapshot is damaged or incomplete. Other tabs remain unaffected."
            )}
          >
            <DockPanelContentHost render={() => renderPanelContent(entry)} />
          </DockPanelErrorBoundary>,
          entry.element,
          entry.id
        )
      )}
      {headerActionHosts
        .filter((host) => !utilityGroupIds.has(host.groupId))
        .map((host) =>
          createPortal(
            <button
              type="button"
              data-testid="dock-add-tab-btn"
              aria-label={t("Thêm tab mới", "New Tab")}
              title={t("Thêm tab mới", "New Tab")}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                onCreateNewTab();
              }}
              className="inline-flex h-7 w-7 items-center justify-center rounded-[5px] text-zinc-400 transition-colors hover:bg-surface-2 hover:text-zinc-100"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            </button>,
            host.element,
            host.id
          )
        )}
    </div>
  );
}
