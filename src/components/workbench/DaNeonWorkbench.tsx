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
  type FormEvent,
  type ReactNode,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowRightLeft,
  ArrowUp,
  ExternalLink,
  Loader2,
  MessageSquare,
  Monitor,
  PieChart,
  Search,
  X,
} from "lucide-react";
import { toast } from "sonner";
import type { PoolPreset, SolanaPool } from "@/lib/types";
import type { GenUiAppSpec } from "@/lib/genui-engine";
import {
  buildPinnedElementEditPrompt,
  toPinnedElementContext,
  type PinnedGenUiTarget,
} from "@/lib/genui/element-patch";
import type { PinnedElementContext } from "@/lib/genui/types";
import { useLanguage } from "@/lib/i18n";
import {
  SLASH_COMMAND_CATALOG,
  detectInstantCommandFromNaturalPrompt,
  parseSlashCommand,
  type ParsedSlashCommand,
} from "@/lib/commands";
import { buildExecutionFlowFromGenUi } from "@/lib/execution-flow";
import {
  DOCK_LAYOUT_STORAGE_KEY,
  GRAPH_STORAGE_KEY,
  KNOWN_POOLS_STORAGE_KEY,
  MAX_SAVED_WORKSPACES,
  WATCH_WALLET_STORAGE_KEY,
  safeLocalStorageSet,
  useWorkbenchStore,
  type CoingeckoModeLabel,
  type SavedWorkspaceRecord,
} from "@/store/workbenchStore";
import type {
  WhiteboardGraphState,
  WhiteboardNodeItem,
  WhiteboardNodeKind,
  WhiteboardNodeParams,
} from "@/whiteboard/types";
import {
  DEFAULT_NODE_PARAMS,
  NODE_KIND_META,
  applyDagreLayout,
  createUniqueNodeId,
  getNodeDimensions,
} from "@/whiteboard/layout";
import { PanelState } from "@/components/ui/PanelState";
import { UiTooltip } from "@/components/ui/Tooltip";
import { CoinPickerDropdown } from "./CoinPickerDropdown";
import {
  AccountModePopover,
  type ConnectedWalletState,
} from "./AccountModePopover";
import {
  RightSidebar,
  type WhiteboardPlanResponse,
} from "./right/RightSidebar";
import { DOCK_LAYOUT_V2_STORAGE_KEY } from "@/lib/storage-keys";
import type { DockviewWorkspaceHandle } from "./DockviewWorkspace";

const DockviewWorkspace = dynamic(
  () => import("./DockviewWorkspace").then((m) => m.DockviewWorkspace),
  {
    ssr: false,
    loading: () => (
      <div className="flex h-full w-full items-center justify-center bg-surface-0">
        <PanelState status="loading" compact />
      </div>
    ),
  }
);

interface WorkbenchErrorBoundaryProps {
  resetLabel: string;
  errorTitle: string;
  errorDescription: string;
  onResetLayout: () => void;
  children: ReactNode;
}

interface WorkbenchErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

class WorkbenchErrorBoundary extends Component<
  WorkbenchErrorBoundaryProps,
  WorkbenchErrorBoundaryState
> {
  constructor(props: WorkbenchErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, errorMessage: "" };
  }

  static getDerivedStateFromError(error: Error): WorkbenchErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || "Unexpected workspace error",
    };
  }

  componentDidCatch(_error: Error, _info: ErrorInfo): void {
    void _error;
    void _info;
  }

  private handleRecover = () => {
    try {
      window.localStorage.removeItem(GRAPH_STORAGE_KEY);
      window.localStorage.removeItem(DOCK_LAYOUT_STORAGE_KEY);
      window.localStorage.removeItem(DOCK_LAYOUT_V2_STORAGE_KEY);
      window.localStorage.removeItem("daneon_dock_layout_v3");
    } catch {
      // Ignore storage restriction
    }
    this.props.onResetLayout();
    this.setState({ hasError: false, errorMessage: "" });
  };

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex h-full w-full items-center justify-center bg-surface-0 p-6">
          <div className="w-full max-w-md space-y-3 rounded-[var(--radius-panel)] border border-border bg-surface-1 p-5 text-center">
            <PanelState
              status="error"
              title={this.props.errorTitle}
              description={this.state.errorMessage || this.props.errorDescription}
            />
            <button
              type="button"
              onClick={this.handleRecover}
              className="inline-flex h-8 items-center justify-center rounded-[var(--radius-control)] bg-btn-primary px-4 text-xs font-semibold text-btn-primary-fg transition hover:bg-btn-primary-hover"
            >
              {this.props.resetLabel}
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export interface DaNeonWorkbenchProps {
  initialTierLabel?: string;
}

export const AI_SIDEBAR_PREF_STORAGE_KEY = "daneon_ai_sidebar_open_v1";

export type PresetPoolTelemetryState = {
  isFallback: boolean;
  label: CoingeckoModeLabel;
};

const presetPoolTelemetryMap = new Map<PoolPreset, PresetPoolTelemetryState>();

export function resolveAggregateCoingeckoModeLabel(
  states: ReadonlyMap<PoolPreset, PresetPoolTelemetryState>
): CoingeckoModeLabel {
  let hasPro = false;
  for (const entry of states.values()) {
    if (entry.isFallback) {
      return "Offline snapshot";
    }
    if (entry.label === "CoinGecko Pro") {
      hasPro = true;
    }
  }
  return hasPro ? "CoinGecko Pro" : "CoinGecko API";
}

export function shouldAutoOpenAiSidebar(
  innerWidth: number,
  storedPref: string | null
): boolean {
  if (storedPref === "closed") return false;
  if (innerWidth < 1024) return false;
  return true;
}

async function fetchPoolsPreset(
  preset: PoolPreset,
  signal?: AbortSignal
): Promise<SolanaPool[]> {
  const res = await fetch(`/api/pools?preset=${encodeURIComponent(preset)}`, {
    signal,
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  const data = (await res.json()) as {
    pools?: SolanaPool[];
    source?: string;
    stale?: boolean;
    error?: string;
    apiMode?: { hasKey?: boolean; label?: string };
  };
  const pools = Array.isArray(data.pools) ? data.pools : [];
  const isStaleOrUnavailable =
    data.stale === true || data.source === "fallback";
  const nextEntry: PresetPoolTelemetryState = isStaleOrUnavailable
    ? { isFallback: true, label: "Offline snapshot" }
    : {
        isFallback: false,
        label: data.apiMode?.hasKey ? "CoinGecko Pro" : "CoinGecko API",
      };
  presetPoolTelemetryMap.set(preset, nextEntry);
  useWorkbenchStore
    .getState()
    .setCoingeckoModeLabel(
      resolveAggregateCoingeckoModeLabel(presetPoolTelemetryMap)
    );
  if (pools.length === 0 && data.error) {
    throw new Error(data.error);
  }
  return pools;
}

function nextRootPosition(nodes: WhiteboardNodeItem[]): { x: number; y: number } {
  if (nodes.length === 0) return { x: 40, y: 40 };
  const maxRight = Math.max(
    ...nodes.map((n) => (n.position?.x ?? 40) + getNodeDimensions(n).width)
  );
  const topY = Math.min(...nodes.map((n) => n.position?.y ?? 40));
  return {
    x: maxRight + 56,
    y: Math.max(40, topY),
  };
}

function findPrimarySolPool(poolList: SolanaPool[]): SolanaPool | null {
  return (
    poolList.find(
      (p) =>
        (p.baseSymbol.toUpperCase() === "SOL" ||
          p.baseSymbol.toUpperCase() === "WSOL") &&
        (p.quoteSymbol.toUpperCase() === "USDC" ||
          p.quoteSymbol.toUpperCase() === "USDT")
    ) ??
    poolList.find(
      (p) =>
        p.baseSymbol.toUpperCase() === "SOL" ||
        p.baseSymbol.toUpperCase() === "WSOL"
    ) ??
    poolList[0] ??
    null
  );
}

export function DaNeonWorkbench(_props: DaNeonWorkbenchProps) {
  void _props;
  const { locale, setLocale, t, tk } = useLanguage();
  const queryClient = useQueryClient();

  // Shared Zustand Workbench Store
  const setDockLayoutJson = useWorkbenchStore((s) => s.setDockLayoutJson);
  const graph = useWorkbenchStore((s) => s.graph);
  const setGraph = useWorkbenchStore((s) => s.setGraph);
  const updateNode = useWorkbenchStore((s) => s.updateNode);
  const removeNode = useWorkbenchStore((s) => s.removeNode);
  const selectedNodeId = useWorkbenchStore((s) => s.selectedNodeId);
  const setSelectedNodeId = useWorkbenchStore((s) => s.setSelectedNodeId);
  const pools = useWorkbenchStore((s) => s.pools);
  const setPools = useWorkbenchStore((s) => s.setPools);
  const activePoolAddress = useWorkbenchStore((s) => s.activePoolAddress);
  const setActivePoolAddress = useWorkbenchStore((s) => s.setActivePoolAddress);
  const watchlist = useWorkbenchStore((s) => s.watchlist);
  const toggleWatchlistAddr = useWorkbenchStore((s) => s.toggleWatchlist);
  const rightOpen = useWorkbenchStore((s) => s.rightOpen);
  const setRightOpen = useWorkbenchStore((s) => s.setRightOpen);
  const savedWorkspaces = useWorkbenchStore((s) => s.savedWorkspaces);
  const setSavedWorkspaces = useWorkbenchStore((s) => s.setSavedWorkspaces);
  const setActiveWorkspaceName = useWorkbenchStore((s) => s.setActiveWorkspaceName);
  const focusNodeRequest = useWorkbenchStore((s) => s.focusNodeRequest);
  const requestFocusNode = useWorkbenchStore((s) => s.requestFocusNode);
  const swapAmountPrefill = useWorkbenchStore((s) => s.swapAmountPrefill);
  const requestSwapAmountPrefill = useWorkbenchStore(
    (s) => s.requestSwapAmountPrefill
  );
  const setTradingMode = useWorkbenchStore((s) => s.setTradingMode);
  const coingeckoModeLabel = useWorkbenchStore((s) => s.coingeckoModeLabel);
  const isFallbackPools = coingeckoModeLabel === "Offline snapshot";
  const hydrated = useWorkbenchStore((s) => s.hydrated);
  const hydrateFromStorage = useWorkbenchStore((s) => s.hydrateFromStorage);

  // Local ephemeral UI state
  const [extraPools, setExtraPools] = useState<SolanaPool[]>([]);
  const [wallet, setWallet] = useState<ConnectedWalletState | null>(null);
  const [walletOpen, setWalletOpen] = useState(false);
  const [externalInspectWallet, setExternalInspectWallet] = useState<{
    address: string;
    seq: number;
  } | null>(null);
  const inspectWalletSeqRef = useRef(0);

  const [quickAskInput, setQuickAskInput] = useState("");
  const [quickAskSlashIdx, setQuickAskSlashIdx] = useState(0);
  const [quickAskFocused, setQuickAskFocused] = useState(false);
  const quickAskWrapRef = useRef<HTMLDivElement | null>(null);
  const [resolvingCoinSymbol, setResolvingCoinSymbol] = useState<string | null>(
    null
  );
  const [aiRunning, setAiRunning] = useState(false);
  const [pendingAiNodeId, setPendingAiNodeId] = useState<string | null>(null);
  const pendingAiNodeIdRef = useRef<string | null>(null);
  const [viewportBannerDismissed, setViewportBannerDismissed] = useState(false);
  const [isNarrowViewport, setIsNarrowViewport] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    let cancelled = false;
    const mq = window.matchMedia("(max-width: 1023px)");
    const sync = () => {
      if (cancelled) return;
      setIsNarrowViewport(mq.matches && window.innerWidth < 1024);
    };
    void Promise.resolve().then(sync);
    mq.addEventListener("change", sync);
    window.addEventListener("resize", sync);
    return () => {
      cancelled = true;
      mq.removeEventListener("change", sync);
      window.removeEventListener("resize", sync);
    };
  }, []);

  const [externalPromptRequest, setExternalPromptRequest] = useState<{
    text: string;
    seq: number;
    pinnedTarget?: PinnedElementContext | null;
  } | null>(null);
  const [externalPrompt, setExternalPrompt] = useState<{
    id: number;
    text: string;
    pinnedTarget?: PinnedElementContext | null;
  } | null>(null);
  const externalPromptSeqRef = useRef(0);
  const [prefillPrompt, setPrefillPrompt] = useState<{
    id: number;
    text: string;
  } | null>(null);
  const prefillPromptSeqRef = useRef(0);

  const dockHandleRef = useRef<DockviewWorkspaceHandle | null>(null);
  const [swapPaneVisible, setSwapPaneVisible] = useState(true);
  const hasBootstrappedRootRef = useRef(false);
  const hasInitializedAiSidebarRef = useRef(false);
  const poolsErrorToastedRef = useRef(false);

  const handleSetRightOpenWithPref = useCallback(
    (nextOpen: boolean) => {
      setRightOpen(nextOpen);
      safeLocalStorageSet(
        AI_SIDEBAR_PREF_STORAGE_KEY,
        nextOpen ? "open" : "closed"
      );
    },
    [setRightOpen]
  );

  // Hydrate Zustand store once after mount (SSR-safe)
  useEffect(() => {
    hydrateFromStorage();
  }, [hydrateFromStorage]);

  // Open Assistant drawer by default on desktop (>= 1024px) unless user explicitly closed it
  useEffect(() => {
    if (hasInitializedAiSidebarRef.current) return;
    hasInitializedAiSidebarRef.current = true;
    if (typeof window === "undefined") return;
    let storedPref: string | null = null;
    try {
      storedPref = window.localStorage.getItem(AI_SIDEBAR_PREF_STORAGE_KEY);
    } catch {
      // Ignore storage access errors
    }
    if (shouldAutoOpenAiSidebar(window.innerWidth, storedPref)) {
      setRightOpen(true);
    }
  }, [setRightOpen]);

  // React Query: shared preset pools (deduplicated with CoinPickerDropdown)
  const topPoolsQuery = useQuery<SolanaPool[]>({
    queryKey: ["solana-pools", "top-solana"],
    staleTime: 30_000,
    queryFn: ({ signal }) => fetchPoolsPreset("top-solana", signal),
  });
  const rwaPoolsQuery = useQuery<SolanaPool[]>({
    queryKey: ["solana-pools", "rwa"],
    staleTime: 30_000,
    queryFn: ({ signal }) => fetchPoolsPreset("rwa", signal),
  });
  const memePoolsQuery = useQuery<SolanaPool[]>({
    queryKey: ["solana-pools", "meme"],
    staleTime: 30_000,
    queryFn: ({ signal }) => fetchPoolsPreset("meme", signal),
  });

  // Surface pool fetch errors via Sonner toast with retry action
  useEffect(() => {
    if (topPoolsQuery.isError && !poolsErrorToastedRef.current) {
      poolsErrorToastedRef.current = true;
      toast.error(
        t(
          "Không thể tải danh sách pool Solana.",
          "Failed to load Solana pools."
        ),
        {
          action: {
            label: tk("retry"),
            onClick: () => {
              void queryClient.invalidateQueries({ queryKey: ["solana-pools"] });
            },
          },
        }
      );
    } else if (topPoolsQuery.isSuccess) {
      poolsErrorToastedRef.current = false;
    }
  }, [topPoolsQuery.isError, topPoolsQuery.isSuccess, queryClient, t, tk]);

  // Merge deduplicated pool registry into Zustand store:
  // Primary live CoinGecko queries (top/rwa/meme) ALWAYS win over stale extraPools/cached snapshots
  // and never strip an existing baseImageUrl!
  const mergedPools = useMemo(() => {
    const byAddr = new Map<string, SolanaPool>();
    const upsert = (pool: SolanaPool) => {
      if (!pool?.address) return;
      const existing = byAddr.get(pool.address);
      if (!existing) {
        byAddr.set(pool.address, pool);
        return;
      }
      byAddr.set(pool.address, {
        ...existing,
        ...pool,
        baseImageUrl: pool.baseImageUrl || existing.baseImageUrl,
        coingeckoCoinId: pool.coingeckoCoinId || existing.coingeckoCoinId,
      });
    };
    for (const list of [
      extraPools,
      memePoolsQuery.data ?? [],
      rwaPoolsQuery.data ?? [],
      topPoolsQuery.data ?? [],
    ]) {
      for (const pool of list) {
        upsert(pool);
      }
    }
    return Array.from(byAddr.values());
  }, [topPoolsQuery.data, rwaPoolsQuery.data, memePoolsQuery.data, extraPools]);

  useEffect(() => {
    if (mergedPools.length > 0) {
      const storeState = useWorkbenchStore.getState();
      const prevByAddr = new Map(storeState.pools.map((p) => [p.address, p]));
      const mergedByAddr = new Map<string, SolanaPool>();
      // Retain previously hydrated custom/searched pools (e.g. from localStorage knownPools)
      // unless overwritten by fresher mergedPools entries
      for (const prev of storeState.pools) {
        if (prev?.address) mergedByAddr.set(prev.address, prev);
      }
      for (const p of mergedPools) {
        const prev = prevByAddr.get(p.address);
        // Always prefer fresh /api/pools telemetry over stale localStorage snapshots;
        // only fall back to prev for missing non-volatile metadata or invalid zero prices.
        mergedByAddr.set(p.address, {
          ...p,
          baseImageUrl: p.baseImageUrl || prev?.baseImageUrl,
          coingeckoCoinId: p.coingeckoCoinId || prev?.coingeckoCoinId,
          priceUsd:
            Number.isFinite(p.priceUsd) && p.priceUsd > 0
              ? p.priceUsd
              : (prev?.priceUsd ?? 0),
        });
      }
      setPools(Array.from(mergedByAddr.values()));
    }
  }, [mergedPools, setPools]);

  // Persist active/tabbed/watchlisted pools to localStorage so reloaded tabs (e.g. JUP/USDC) hydrate instantly
  useEffect(() => {
    if (!hydrated || pools.length === 0) return;
    try {
      const priorityAddrs = new Set<string>([
        activePoolAddress,
        ...watchlist,
        ...graph.nodes.map((n) => n.poolAddress).filter(Boolean),
        ...extraPools.map((p) => p.address),
      ]);
      const pinned = pools.filter((p) => priorityAddrs.has(p.address));
      const rest = pools.filter((p) => !priorityAddrs.has(p.address)).slice(0, 18);
      const toSave = [...pinned, ...rest].slice(0, 40);
      safeLocalStorageSet(KNOWN_POOLS_STORAGE_KEY, JSON.stringify(toSave));
    } catch {
      // Ignore quota errors
    }
  }, [hydrated, pools, activePoolAddress, watchlist, graph.nodes, extraPools]);

  // Auto-hydrate any missing poolAddress referenced by activePoolAddress or open pool-root tabs after reload
  const hydratingPoolsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!hydrated) return;
    const needed = new Set<string>();
    if (activePoolAddress && !pools.some((p) => p.address === activePoolAddress)) {
      needed.add(activePoolAddress);
    }
    for (const node of graph.nodes) {
      if (
        node.kind === "pool-root" &&
        node.poolAddress &&
        !pools.some((p) => p.address === node.poolAddress)
      ) {
        needed.add(node.poolAddress);
      }
    }
    for (const addr of needed) {
      if (hydratingPoolsRef.current.has(addr)) continue;
      hydratingPoolsRef.current.add(addr);
      void fetch(`/api/terminal/pool-full?pool=${encodeURIComponent(addr)}`)
        .then((res) => (res.ok ? res.json() : null))
        .then(
          (data: {
            poolDetail?: {
              address: string;
              name: string;
              dexId: string;
              dexName: string;
              feeTierBps: number;
              baseToken: {
                address: string;
                symbol: string;
                imageUrl?: string | null;
                coingeckoCoinId?: string | null;
              };
              quoteToken: { address: string; symbol: string };
              priceUsd: number;
              priceChangePct?: { h24?: number };
              volumeUsd?: { h24?: number };
              reserveUsd: number;
              fdvUsd?: number | null;
              transactions?: { h24?: { buys: number; sells: number } };
              geckoTerminalUrl?: string;
              jupiterSwapUrl?: string;
            } | null;
          } | null) => {
            const d = data?.poolDetail;
            if (!d?.address) return;
            const hydratedPool: SolanaPool = {
              address: d.address,
              name: d.name || `${d.baseToken.symbol} / ${d.quoteToken.symbol}`,
              baseSymbol: d.baseToken.symbol,
              quoteSymbol: d.quoteToken.symbol,
              baseMint: d.baseToken.address,
              quoteMint: d.quoteToken.address,
              baseImageUrl: d.baseToken.imageUrl ?? undefined,
              coingeckoCoinId: d.baseToken.coingeckoCoinId ?? undefined,
              dexId: d.dexId || "solana",
              dexName: d.dexName || "Solana DEX",
              feeTierBps: d.feeTierBps || 25,
              priceUsd: d.priceUsd || 0,
              priceChange24h: d.priceChangePct?.h24 ?? 0,
              volume24hUsd: d.volumeUsd?.h24 ?? 0,
              reserveUsd: d.reserveUsd || 0,
              fdvUsd: d.fdvUsd ?? 0,
              buys24h: d.transactions?.h24?.buys ?? 0,
              sells24h: d.transactions?.h24?.sells ?? 0,
              poolCreatedAt: null,
              estimatedBaseApr: 0,
              healthScore: 80,
              healthLabel: "Strong",
              isSolPaired: d.quoteToken.symbol.toUpperCase() === "SOL",
              geckoTerminalUrl:
                d.geckoTerminalUrl ||
                `https://www.geckoterminal.com/solana/pools/${d.address}`,
              jupiterSwapUrl:
                d.jupiterSwapUrl || `https://jup.ag/swap/USDC-${d.baseToken.address}`,
            };
            setExtraPools((prev) => {
              if (prev.some((p) => p.address === hydratedPool.address)) return prev;
              return [...prev, hydratedPool];
            });
          }
        )
        .catch(() => {
          hydratingPoolsRef.current.delete(addr);
        });
    }
  }, [hydrated, activePoolAddress, graph.nodes, pools]);

  // Restore persisted Watch-Only wallet (e.g. toly.sol) silently across reloads
  const restoredWatchWalletRef = useRef(false);
  useEffect(() => {
    if (!hydrated || restoredWatchWalletRef.current) return;
    restoredWatchWalletRef.current = true;
    try {
      const raw = window.localStorage.getItem(WATCH_WALLET_STORAGE_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw) as { address?: string; walletName?: string };
      const cleanAddr = typeof saved?.address === "string" ? saved.address.trim() : "";
      if (cleanAddr.length < 32) return;
      const label =
        typeof saved?.walletName === "string" && saved.walletName.trim()
          ? saved.walletName.trim()
          : "Watch Address";
      void fetch(`/api/solana-wallet?address=${encodeURIComponent(cleanAddr)}`)
        .then((res) => (res.ok ? res.json() : null))
        .then((portfolio) => {
          if (portfolio && typeof portfolio.totalValueUsd === "number") {
            setWallet((prev) =>
              prev
                ? prev
                : {
                    address: cleanAddr,
                    mode: "watch",
                    walletName: label,
                    provider: null,
                    portfolio,
                  }
            );
          }
        })
        .catch(() => {
          // Non-fatal
        });
    } catch {
      // Ignore storage read errors
    }
  }, [hydrated]);

  const isPortfolioActive = useMemo(() => {
    if (!selectedNodeId) return false;
    return graph.nodes.find((n) => n.id === selectedNodeId)?.kind === "portfolio";
  }, [graph.nodes, selectedNodeId]);

  const poolsByAddress = useMemo(
    () => new Map(pools.map((p) => [p.address, p])),
    [pools]
  );

  // Bootstrap default SOL/USDC root once storage hydration & top pools settle
  useEffect(() => {
    if (!hydrated) return;
    if (hasBootstrappedRootRef.current) return;

    const storeSnap = useWorkbenchStore.getState();
    const currentGraph = storeSnap.graph;
    if (currentGraph.nodes.length > 0) {
      hasBootstrappedRootRef.current = true;
      const selectedNode = storeSnap.selectedNodeId
        ? currentGraph.nodes.find((n) => n.id === storeSnap.selectedNodeId) ?? null
        : null;
      const existingAddr =
        (selectedNode?.kind === "pool-root" && selectedNode.poolAddress) ||
        storeSnap.activePoolAddress ||
        currentGraph.nodes.find((n) => n.kind === "pool-root" && n.poolAddress)
          ?.poolAddress ||
        currentGraph.nodes.find((n) => n.poolAddress)?.poolAddress ||
        "";
      if (existingAddr) {
        setActivePoolAddress(existingAddr);
      }
      return;
    }

    // Never bootstrap off meme/RWA fallback while top-solana is still pending!
    if (topPoolsQuery.isPending) return;

    const sourceList =
      (topPoolsQuery.data?.length ?? 0) > 0 ? topPoolsQuery.data! : mergedPools;
    const primary = findPrimarySolPool(sourceList);
    if (!primary) return;

    hasBootstrappedRootRef.current = true;
    setActivePoolAddress(primary.address);
    setGraph({
      nodes: [
        {
          id: "node_pool_root",
          kind: "pool-root",
          title: `${primary.baseSymbol} / ${primary.quoteSymbol}`,
          poolAddress: primary.address,
          collapsed: false,
          expanded: true,
          params: { ...DEFAULT_NODE_PARAMS },
          position: { x: 40, y: 40 },
        },
      ],
      edges: [],
    });
    requestFocusNode("node_pool_root");
  }, [
    hydrated,
    topPoolsQuery.isPending,
    topPoolsQuery.data,
    mergedPools,
    setActivePoolAddress,
    setGraph,
    requestFocusNode,
  ]);

  const activePool = useMemo(() => {
    if (activePoolAddress) {
      const hit = poolsByAddress.get(activePoolAddress);
      if (hit) return hit;
    }
    if (topPoolsQuery.isPending) return null;
    const source =
      (topPoolsQuery.data?.length ?? 0) > 0 ? topPoolsQuery.data! : pools;
    return findPrimarySolPool(source);
  }, [
    activePoolAddress,
    poolsByAddress,
    topPoolsQuery.isPending,
    topPoolsQuery.data,
    pools,
  ]);

  const registerExtraPools = useCallback((incoming: SolanaPool[]) => {
    if (!incoming.length) return;
    setExtraPools((prev) => {
      const byAddr = new Map(prev.map((p) => [p.address, p]));
      let changed = false;
      for (const p of incoming) {
        if (p?.address) {
          byAddr.set(p.address, p);
          changed = true;
        }
      }
      return changed ? Array.from(byAddr.values()) : prev;
    });
  }, []);

  const isWatchlisted = useCallback(
    (poolAddress: string) => watchlist.includes(poolAddress),
    [watchlist]
  );

  const handleToggleWatchlist = useCallback(
    (pool: SolanaPool) => {
      registerExtraPools([pool]);
      toggleWatchlistAddr(pool.address);
    },
    [registerExtraPools, toggleWatchlistAddr]
  );

  // Transform an existing Tab mới node into a coin chart tab in-place
  const handleTransformNewTabToPool = useCallback(
    (nodeId: string, pool: SolanaPool) => {
      registerExtraPools([pool]);
      setActivePoolAddress(pool.address);
      updateNode(nodeId, {
        kind: "pool-root",
        title: `${pool.baseSymbol} / ${pool.quoteSymbol}`,
        poolAddress: pool.address,
        expanded: true,
        collapsed: false,
      });
      requestFocusNode(nodeId);
    },
    [registerExtraPools, setActivePoolAddress, updateNode, requestFocusNode]
  );

  // Switch active coin (morphs selected new-tab in-place, or updates active/primary pool-root)
  const handleSelectPrimaryPool = useCallback(
    (pool: SolanaPool) => {
      registerExtraPools([pool]);
      setActivePoolAddress(pool.address);

      const curState = useWorkbenchStore.getState();
      const currentNodes = curState.graph.nodes;
      const selectedNode = curState.selectedNodeId
        ? currentNodes.find((n) => n.id === curState.selectedNodeId) ?? null
        : null;

      if (selectedNode?.kind === "new-tab") {
        handleTransformNewTabToPool(selectedNode.id, pool);
        return;
      }

      const targetRoot =
        selectedNode?.kind === "pool-root"
          ? selectedNode
          : (currentNodes.find((n) => n.id === "node_pool_root") ??
            currentNodes.find((n) => n.kind === "pool-root"));

      if (targetRoot) {
        updateNode(targetRoot.id, {
          poolAddress: pool.address,
          title: `${pool.baseSymbol} / ${pool.quoteSymbol}`,
          expanded: true,
          collapsed: false,
        });
        requestFocusNode(targetRoot.id);
      } else {
        const newId = "node_pool_root";
        setGraph((prev) => ({
          nodes: [
            ...prev.nodes,
            {
              id: newId,
              kind: "pool-root",
              title: `${pool.baseSymbol} / ${pool.quoteSymbol}`,
              poolAddress: pool.address,
              collapsed: false,
              expanded: true,
              params: { ...DEFAULT_NODE_PARAMS },
              position: nextRootPosition(prev.nodes),
            },
          ],
          edges: prev.edges,
        }));
        requestFocusNode(newId);
      }
    },
    [
      registerExtraPools,
      setActivePoolAddress,
      handleTransformNewTabToPool,
      updateNode,
      setGraph,
      requestFocusNode,
    ]
  );

  // Open an extra coin as a separate Dockview tab without replacing the primary coin
  const handleAddPoolTab = useCallback(
    (pool: SolanaPool) => {
      registerExtraPools([pool]);
      const currentNodes = useWorkbenchStore.getState().graph.nodes;
      const existing = currentNodes.find(
        (n) => n.kind === "pool-root" && n.poolAddress === pool.address
      );
      if (existing) {
        setActivePoolAddress(pool.address);
        requestFocusNode(existing.id);
        return;
      }
      const newId = createUniqueNodeId(
        "node_pool",
        currentNodes.map((n) => n.id)
      );
      setActivePoolAddress(pool.address);
      setGraph((prev) => ({
        nodes: [
          ...prev.nodes,
          {
            id: newId,
            kind: "pool-root",
            title: `${pool.baseSymbol} / ${pool.quoteSymbol}`,
            poolAddress: pool.address,
            collapsed: false,
            expanded: true,
            params: { ...DEFAULT_NODE_PARAMS },
            position: nextRootPosition(prev.nodes),
          },
        ],
        edges: prev.edges,
      }));
      requestFocusNode(newId);
    },
    [registerExtraPools, setActivePoolAddress, setGraph, requestFocusNode]
  );

  const handleSelectRelatedPool = useCallback(
    (poolAddress: string, name?: string) => {
      const trimmed = poolAddress.trim();
      if (!trimmed) return;
      const existingPool = poolsByAddress.get(trimmed);
      if (existingPool) {
        handleSelectPrimaryPool(existingPool);
        return;
      }

      // Fetch real pool details so related pools not yet in top-pools still switch chart & tab cleanly
      void (async () => {
        try {
          const res = await fetch(
            `/api/terminal/pool-full?pool=${encodeURIComponent(trimmed)}`
          );
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const data = (await res.json()) as {
            poolDetail?: {
              address: string;
              name: string;
              dexId: string;
              dexName: string;
              feeTierBps: number;
              baseToken: { address: string; symbol: string; imageUrl?: string | null; coingeckoCoinId?: string | null };
              quoteToken: { address: string; symbol: string };
              priceUsd: number;
              priceChangePct?: { h24?: number };
              volumeUsd?: { h24?: number };
              reserveUsd: number;
              fdvUsd?: number | null;
              transactions?: { h24?: { buys: number; sells: number } };
              geckoTerminalUrl?: string;
              jupiterSwapUrl?: string;
            } | null;
          };
          const d = data.poolDetail;
          if (d?.address) {
            const hydratedPool: SolanaPool = {
              address: d.address,
              name: d.name || name || `${d.baseToken.symbol} / ${d.quoteToken.symbol}`,
              baseSymbol: d.baseToken.symbol,
              quoteSymbol: d.quoteToken.symbol,
              baseMint: d.baseToken.address,
              quoteMint: d.quoteToken.address,
              baseImageUrl: d.baseToken.imageUrl ?? undefined,
              coingeckoCoinId: d.baseToken.coingeckoCoinId ?? undefined,
              dexId: d.dexId || "solana",
              dexName: d.dexName || "Solana DEX",
              feeTierBps: d.feeTierBps || 25,
              priceUsd: d.priceUsd || 0,
              priceChange24h: d.priceChangePct?.h24 ?? 0,
              volume24hUsd: d.volumeUsd?.h24 ?? 0,
              reserveUsd: d.reserveUsd || 0,
              fdvUsd: d.fdvUsd ?? 0,
              buys24h: d.transactions?.h24?.buys ?? 0,
              sells24h: d.transactions?.h24?.sells ?? 0,
              poolCreatedAt: null,
              estimatedBaseApr: 0,
              healthScore: 80,
              healthLabel: "Strong",
              isSolPaired: d.quoteToken.symbol.toUpperCase() === "SOL",
              geckoTerminalUrl:
                d.geckoTerminalUrl ||
                `https://www.geckoterminal.com/solana/pools/${d.address}`,
              jupiterSwapUrl:
                d.jupiterSwapUrl || `https://jup.ag/swap/USDC-${d.baseToken.address}`,
            };
            handleSelectPrimaryPool(hydratedPool);
            return;
          }
        } catch {
          toast.error(
            t("Không thể tải pool DEX này.", "Failed to load selected DEX pool.")
          );
        }
      })();
    },
    [poolsByAddress, handleSelectPrimaryPool, t]
  );

  const handleSelectMarketCoin = useCallback(
    async (symbol: string) => {
      const clean = symbol.trim();
      if (!clean) return;
      setResolvingCoinSymbol(clean);
      try {
        const res = await fetch(
          `/api/terminal/markets?resolveSymbol=${encodeURIComponent(clean)}`
        );
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as { resolvedPool?: SolanaPool | null };
        if (data.resolvedPool?.address) {
          handleSelectPrimaryPool(data.resolvedPool);
        }
      } catch {
        toast.error(
          t(`Không tìm thấy pool cho ${clean}.`, `Could not resolve pool for ${clean}.`)
        );
      } finally {
        setResolvingCoinSymbol(null);
      }
    },
    [handleSelectPrimaryPool, t]
  );

  const handleInspectWalletAddress = useCallback((address: string) => {
    const clean = address.trim();
    if (!clean) return;
    inspectWalletSeqRef.current += 1;
    setExternalInspectWallet({
      address: clean,
      seq: inspectWalletSeqRef.current,
    });
  }, []);

  const handleSelectNode = useCallback(
    (nodeId: string | null) => {
      setSelectedNodeId(nodeId);
      if (!nodeId) return;
      const target = useWorkbenchStore
        .getState()
        .graph.nodes.find((n) => n.id === nodeId);
      if (target?.kind === "pool-root" && target.poolAddress) {
        setActivePoolAddress(target.poolAddress);
      }
    },
    [setSelectedNodeId, setActivePoolAddress]
  );

  const handleChangeGraph = useCallback(
    (next: WhiteboardGraphState) => {
      if (next.nodes.length === 0) {
        const primary = findPrimarySolPool(useWorkbenchStore.getState().pools);
        if (primary) {
          setActivePoolAddress(primary.address);
          setGraph({
            nodes: [
              {
                id: "node_pool_root",
                kind: "pool-root",
                title: `${primary.baseSymbol} / ${primary.quoteSymbol}`,
                poolAddress: primary.address,
                collapsed: false,
                expanded: true,
                params: { ...DEFAULT_NODE_PARAMS },
                position: { x: 40, y: 40 },
              },
            ],
            edges: [],
          });
          requestFocusNode("node_pool_root");
          return;
        }
      }
      setGraph(next);
    },
    [setActivePoolAddress, setGraph, requestFocusNode]
  );

  // Create a fresh Arc/Raycast-style New Tab and focus it immediately
  const handleCreateNewTab = useCallback(() => {
    const curState = useWorkbenchStore.getState();
    const newId = createUniqueNodeId(
      "node_newtab",
      curState.graph.nodes.map((n) => n.id)
    );
    const fallbackPoolAddr =
      activePool?.address || curState.activePoolAddress || "";
    setGraph((prev) => ({
      nodes: [
        ...prev.nodes,
        {
          id: newId,
          kind: "new-tab",
          title: t("Tab mới", "New Tab"),
          poolAddress: fallbackPoolAddr,
          collapsed: false,
          expanded: true,
          params: { ...DEFAULT_NODE_PARAMS },
          position: nextRootPosition(prev.nodes),
        },
      ],
      edges: prev.edges,
    }));
    requestFocusNode(newId);
  }, [activePool, setGraph, requestFocusNode, t]);

  // Open or focus the dedicated Portfolio ("Danh mục") tab in Dockview
  const handleOpenPortfolioTab = useCallback(() => {
    const curState = useWorkbenchStore.getState();
    const existing = curState.graph.nodes.find((n) => n.kind === "portfolio");
    if (existing) {
      requestFocusNode(existing.id);
      return;
    }
    const newId = createUniqueNodeId(
      "node_portfolio",
      curState.graph.nodes.map((n) => n.id)
    );
    const fallbackPoolAddr =
      activePool?.address || curState.activePoolAddress || "";
    setGraph((prev) => ({
      nodes: [
        ...prev.nodes,
        {
          id: newId,
          kind: "portfolio",
          title: t("Danh mục", "Portfolio"),
          poolAddress: fallbackPoolAddr,
          collapsed: false,
          expanded: true,
          params: { ...DEFAULT_NODE_PARAMS },
          position: nextRootPosition(prev.nodes),
        },
      ],
      edges: prev.edges,
    }));
    requestFocusNode(newId);
  }, [activePool, setGraph, requestFocusNode, t]);

  const handleOpenPoolChartFromPortfolio = useCallback(
    (poolAddress: string, symbol: string) => {
      const cleanAddr = poolAddress.trim();
      if (cleanAddr) {
        const matched = poolsByAddress.get(cleanAddr);
        if (matched) {
          handleSelectPrimaryPool(matched);
          return;
        }
        handleSelectRelatedPool(cleanAddr, symbol);
        return;
      }
      if (symbol.trim()) {
        void handleSelectMarketCoin(symbol);
      }
    },
    [
      poolsByAddress,
      handleSelectPrimaryPool,
      handleSelectRelatedPool,
      handleSelectMarketCoin,
    ]
  );

  // Ensure center workspace never becomes an empty black void when the last tab closes
  const handleEnsureNewTab = useCallback(() => {
    const curState = useWorkbenchStore.getState();
    if (curState.graph.nodes.length > 0) return;
    const newId = createUniqueNodeId("node_newtab", []);
    const fallbackPoolAddr =
      activePool?.address || curState.activePoolAddress || "";
    setGraph({
      nodes: [
        {
          id: newId,
          kind: "new-tab",
          title: t("Tab mới", "New Tab"),
          poolAddress: fallbackPoolAddr,
          collapsed: false,
          expanded: true,
          params: { ...DEFAULT_NODE_PARAMS },
          position: { x: 40, y: 40 },
        },
      ],
      edges: [],
    });
    requestFocusNode(newId);
  }, [activePool, setGraph, requestFocusNode, t]);

  const handleBranchFromNode = useCallback(
    (sourceNodeId: string) => {
      const curGraph = useWorkbenchStore.getState().graph;
      const sourceNode = curGraph.nodes.find((n) => n.id === sourceNodeId);
      if (!sourceNode) return;

      const existingIds = curGraph.nodes.map((n) => n.id);
      const existingEdgeIds = curGraph.edges.map((e) => e.id);
      const branchNum =
        curGraph.nodes.filter((n) => Boolean(n.branchLabel)).length + 1;
      const branchTag = `What-If ${String.fromCharCode(64 + ((branchNum - 1) % 26) + 1)}`;

      let nextKind: WhiteboardNodeKind = sourceNode.kind;
      let nextParams: WhiteboardNodeParams = { ...sourceNode.params };
      let nextTitle = `${sourceNode.title} (${branchTag})`;
      let edgeLabel = branchTag;

      if (sourceNode.kind === "pool-root") {
        nextKind = "clmm-monte-carlo";
        nextTitle = `${t("Mô phỏng LP", "LP Simulation")} (${branchTag})`;
        edgeLabel = t("Phân tích LP", "LP Analysis");
      } else if (sourceNode.kind === "clmm-monte-carlo") {
        const isTight =
          Math.abs(sourceNode.params.rangeMinPct) <= 12 &&
          Math.abs(sourceNode.params.rangeMaxPct) <= 12;
        nextParams = {
          ...sourceNode.params,
          rangeMinPct: isTight ? -25 : -8,
          rangeMaxPct: isTight ? 25 : 8,
        };
        nextTitle = isTight
          ? `${t("LP Biên Rộng", "Wide LP")} (±25%)`
          : `${t("LP Biên Hẹp", "Tight LP")} (±8%)`;
        edgeLabel = isTight ? "Wide ±25%" : "Tight ±8%";
      } else if (sourceNode.kind === "stress-hedge") {
        const nextShock = sourceNode.params.shockPct > -30 ? -40 : -15;
        const nextHedge = sourceNode.params.hedgeShiftPct < 50 ? 60 : 25;
        nextParams = {
          ...sourceNode.params,
          shockPct: nextShock,
          hedgeShiftPct: nextHedge,
        };
        nextTitle = `${t("Phòng thủ", "Defense")} (${nextShock}% / ${nextHedge}%)`;
        edgeLabel = `${nextShock}%`;
      } else if (sourceNode.kind === "jupiter-routing") {
        const nextCap = sourceNode.params.capitalUsd < 50_000 ? 100_000 : 10_000;
        nextParams = { ...sourceNode.params, capitalUsd: nextCap };
        nextTitle = `${t("Lệnh cá voi", "Whale Fill")} ($${nextCap.toLocaleString("en-US")})`;
        edgeLabel = `$${nextCap.toLocaleString("en-US")}`;
      } else {
        const meta = NODE_KIND_META[sourceNode.kind];
        nextTitle = `${meta?.defaultTitle ?? sourceNode.title} (${branchTag})`;
      }

      const newId = createUniqueNodeId("node_branch", existingIds);
      const newEdgeId = createUniqueNodeId("edge_branch", existingEdgeIds);
      const branchedNode: WhiteboardNodeItem = {
        id: newId,
        kind: nextKind,
        title: nextTitle,
        branchLabel: branchTag,
        poolAddress: sourceNode.poolAddress || activePoolAddress,
        collapsed: false,
        expanded: true,
        params: nextParams,
        ...(sourceNode.customCalc ? { customCalc: sourceNode.customCalc } : {}),
        ...(sourceNode.genUiApp ? { genUiApp: sourceNode.genUiApp } : {}),
        ...(sourceNode.genUiValues
          ? { genUiValues: { ...sourceNode.genUiValues } }
          : {}),
        ...(sourceNode.compareConfig
          ? { compareConfig: { ...sourceNode.compareConfig } }
          : {}),
        ...(sourceNode.whaleConfig
          ? { whaleConfig: { ...sourceNode.whaleConfig } }
          : {}),
      };

      const laidOut = applyDagreLayout(
        {
          nodes: [...curGraph.nodes, branchedNode],
          edges: [
            ...curGraph.edges,
            {
              id: newEdgeId,
              source: sourceNode.id,
              target: newId,
              label: edgeLabel,
            },
          ],
        },
        "LR"
      );
      setGraph(laidOut);
      requestFocusNode(newId);
    },
    [activePoolAddress, setGraph, requestFocusNode, t]
  );

  // Named Workspaces via /save & /load slash commands
  const handleSaveWorkspace = useCallback(
    (name: string) => {
      const cleanName = name.trim();
      if (!cleanName) return;
      const curState = useWorkbenchStore.getState();
      const liveDock =
        dockHandleRef.current?.getLayoutJson() ?? curState.dockLayoutJson ?? null;

      const existing = curState.savedWorkspaces.find(
        (w) => w.name.toLowerCase() === cleanName.toLowerCase()
      );
      const record: SavedWorkspaceRecord = {
        id:
          existing?.id ??
          `ws_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        name: cleanName,
        savedAt: new Date().toISOString(),
        graph: curState.graph,
        activePoolAddress: curState.activePoolAddress,
        dockLayout: liveDock,
      };

      const nextList = [
        record,
        ...curState.savedWorkspaces.filter(
          (w) => w.name.toLowerCase() !== cleanName.toLowerCase()
        ),
      ].slice(0, MAX_SAVED_WORKSPACES);

      setSavedWorkspaces(nextList);
      setActiveWorkspaceName(cleanName);
      toast.success(`${tk("workspaceSaved")}: ${cleanName}`);
    },
    [setSavedWorkspaces, setActiveWorkspaceName, tk]
  );

  const handleLoadWorkspace = useCallback(
    (ws: SavedWorkspaceRecord) => {
      setGraph(ws.graph);
      setActiveWorkspaceName(ws.name);
      if (ws.activePoolAddress) {
        setActivePoolAddress(ws.activePoolAddress);
      }
      if (ws.dockLayout !== undefined) {
        setDockLayoutJson(ws.dockLayout ?? null);
        dockHandleRef.current?.applyLayoutJson(ws.dockLayout ?? null);
      }
      const focusTarget =
        ws.graph.nodes.find((n) => n.expanded && !n.collapsed) ?? ws.graph.nodes[0];
      if (focusTarget) {
        requestFocusNode(focusTarget.id);
      }
      toast.success(`${tk("workspaceLoaded")}: ${ws.name}`);
    },
    [
      setGraph,
      setActiveWorkspaceName,
      setActivePoolAddress,
      setDockLayoutJson,
      requestFocusNode,
      tk,
    ]
  );

  // Zero-latency (<20ms) instant executor for "/" slash commands
  const handleRunSlashCommand = useCallback(
    (cmd: ParsedSlashCommand): string => {
      if (cmd.kind === "reset") {
        setActiveWorkspaceName("");
        setQuickAskInput("");
        setQuickAskFocused(false);
        setDockLayoutJson(null);
        handleChangeGraph({ nodes: [], edges: [] });
        dockHandleRef.current?.resetLayout();
        const msg = t(
          "Đã đặt lại bố cục SOL/USDC mặc định.",
          "Reset layout to Classic SOL/USDC Terminal."
        );
        toast.success(msg);
        return msg;
      }

      if (cmd.kind === "save") {
        handleSaveWorkspace(cmd.name);
        return t(
          `Đã lưu workspace "${cmd.name}".`,
          `Saved workspace "${cmd.name}".`
        );
      }

      if (cmd.kind === "load") {
        const query = cmd.name.trim().toLowerCase();
        if (!query) {
          const err = t(
            "Nhập tên workspace sau lệnh /load (vd: /load ChienLuocSOL).",
            "Enter a workspace name after /load (e.g. /load ChienLuocSOL)."
          );
          toast.error(err);
          return err;
        }
        const list = useWorkbenchStore.getState().savedWorkspaces;
        const match =
          list.find((w) => w.name.toLowerCase() === query) ??
          list.find((w) => w.name.toLowerCase().includes(query));
        if (match) {
          handleLoadWorkspace(match);
          return t(
            `Đã mở workspace "${match.name}" (${match.graph.nodes.length} nút).`,
            `Loaded workspace "${match.name}" (${match.graph.nodes.length} nodes).`
          );
        }
        const err = t(
          `Không tìm thấy workspace "${cmd.name}".`,
          `Workspace "${cmd.name}" not found.`
        );
        toast.error(err);
        return err;
      }

      const curState = useWorkbenchStore.getState();

      if (cmd.kind === "compare") {
        const newId = createUniqueNodeId(
          "node_compare",
          curState.graph.nodes.map((n) => n.id)
        );
        const title =
          cmd.preset === "ai-meme"
            ? t("So sánh Top 3 Memecoin AI", "Top 3 Solana AI Memes")
            : cmd.preset === "rwa"
              ? t("So sánh Top 3 RWA Solana", "Top 3 Solana RWA")
              : cmd.symbols.length > 0
                ? `${t("So sánh", "Compare")}: ${cmd.symbols.join(" · ")}`
                : t("So sánh Top Solana", "Top Solana Compare");

        const compareNode: WhiteboardNodeItem = {
          id: newId,
          kind: "multi-compare",
          title,
          poolAddress:
            activePool?.address ||
            curState.activePoolAddress ||
            curState.pools[0]?.address ||
            "",
          collapsed: false,
          expanded: true,
          params: { ...DEFAULT_NODE_PARAMS },
          compareConfig: {
            ...(cmd.symbols.length > 0 ? { symbols: cmd.symbols } : {}),
            ...(cmd.preset ? { preset: cmd.preset } : {}),
            title,
          },
        };

        setGraph((prev) =>
          applyDagreLayout(
            { nodes: [...prev.nodes, compareNode], edges: prev.edges },
            "LR"
          )
        );
        requestFocusNode(newId);
        const msg = t(`Đã mở ngay "${title}".`, `Opened "${title}".`);
        toast.success(msg);
        return msg;
      }

      // cmd.kind === "whale"
      const rawSym = cmd.symbol.trim().toUpperCase();
      const normalizedSym =
        rawSym === "ETH" ? "WETH" : rawSym === "BTC" ? "CBBTC" : rawSym;
      const matchedPool = normalizedSym
        ? (curState.pools.find(
            (p) => p.baseSymbol.toUpperCase() === normalizedSym
          ) ??
          curState.pools.find((p) =>
            p.baseSymbol.toUpperCase().includes(normalizedSym)
          ) ??
          null)
        : activePool;
      const targetSym = rawSym || matchedPool?.baseSymbol || "SOL";
      const newId = createUniqueNodeId(
        "node_whale",
        curState.graph.nodes.map((n) => n.id)
      );
      const title = `${t("Cá voi & Nến đột biến", "Whales & Spikes")} · ${targetSym}`;

      const whaleNode: WhiteboardNodeItem = {
        id: newId,
        kind: "whale-catalyst",
        title,
        poolAddress:
          matchedPool?.address || (rawSym ? "" : curState.activePoolAddress) || "",
        collapsed: false,
        expanded: true,
        params: { ...DEFAULT_NODE_PARAMS },
        whaleConfig: {
          symbol: targetSym,
          ...(matchedPool?.address ? { poolAddress: matchedPool.address } : {}),
          ...(matchedPool?.baseMint ? { mint: matchedPool.baseMint } : {}),
        },
      };

      setGraph((prev) => {
        const parentRoot = prev.nodes.find(
          (n) =>
            n.kind === "pool-root" &&
            matchedPool?.address &&
            n.poolAddress === matchedPool.address
        );
        const nextEdges = parentRoot
          ? [
              ...prev.edges,
              {
                id: createUniqueNodeId(
                  "edge_whale",
                  prev.edges.map((e) => e.id)
                ),
                source: parentRoot.id,
                target: newId,
                label: t("Cá voi", "Whales"),
              },
            ]
          : prev.edges;
        return applyDagreLayout(
          { nodes: [...prev.nodes, whaleNode], edges: nextEdges },
          "LR"
        );
      });
      requestFocusNode(newId);
      const msg = t(
        `Đã mở Cá voi & Nến đột biến cho ${targetSym}.`,
        `Opened Whales & Spikes for ${targetSym}.`
      );
      toast.success(msg);
      return msg;
    },
    [
      setActiveWorkspaceName,
      setDockLayoutJson,
      handleChangeGraph,
      handleSaveWorkspace,
      handleLoadWorkspace,
      activePool,
      setGraph,
      requestFocusNode,
      t,
    ]
  );

  // Trigger AI Copilot prompt in RightSidebar
  const handleRunPrompt = useCallback(
    (prompt: string) => {
      const trimmed = prompt.trim();
      if (!trimmed) return;
      setRightOpen(true);
      externalPromptSeqRef.current += 1;
      setExternalPromptRequest({
        text: trimmed,
        seq: externalPromptSeqRef.current,
      });
    },
    [setRightOpen]
  );

  // Transform a Tab mới in-place for slash commands (zero extra tab)
  const handleTransformNewTabWithSlash = useCallback(
    (nodeId: string, cmd: ParsedSlashCommand) => {
      const curState = useWorkbenchStore.getState();

      if (cmd.kind === "compare") {
        const title =
          cmd.preset === "ai-meme"
            ? t("So sánh Top 3 Memecoin AI", "Top 3 Solana AI Memes")
            : cmd.preset === "rwa"
              ? t("So sánh Top 3 RWA Solana", "Top 3 Solana RWA")
              : cmd.symbols.length > 0
                ? `${t("So sánh", "Compare")}: ${cmd.symbols.join(" · ")}`
                : t("So sánh Top Solana", "Top Solana Compare");

        updateNode(nodeId, {
          kind: "multi-compare",
          title,
          poolAddress:
            activePool?.address ||
            curState.activePoolAddress ||
            curState.pools[0]?.address ||
            "",
          collapsed: false,
          expanded: true,
          compareConfig: {
            ...(cmd.symbols.length > 0 ? { symbols: cmd.symbols } : {}),
            ...(cmd.preset ? { preset: cmd.preset } : {}),
            title,
          },
        });
        requestFocusNode(nodeId);
        toast.success(t(`Đã mở ngay "${title}".`, `Opened "${title}".`));
        return;
      }

      if (cmd.kind === "whale") {
        const rawSym = cmd.symbol.trim().toUpperCase();
        const normalizedSym =
          rawSym === "ETH" ? "WETH" : rawSym === "BTC" ? "CBBTC" : rawSym;
        const matchedPool = normalizedSym
          ? (curState.pools.find(
              (p) => p.baseSymbol.toUpperCase() === normalizedSym
            ) ??
            curState.pools.find((p) =>
              p.baseSymbol.toUpperCase().includes(normalizedSym)
            ) ??
            null)
          : activePool;
        const targetSym = rawSym || matchedPool?.baseSymbol || "SOL";
        const title = `${t("Cá voi & Nến đột biến", "Whales & Spikes")} · ${targetSym}`;

        updateNode(nodeId, {
          kind: "whale-catalyst",
          title,
          poolAddress:
            matchedPool?.address ||
            (rawSym ? "" : curState.activePoolAddress) ||
            activePool?.address ||
            "",
          collapsed: false,
          expanded: true,
          whaleConfig: {
            symbol: targetSym,
            ...(matchedPool?.address ? { poolAddress: matchedPool.address } : {}),
            ...(matchedPool?.baseMint ? { mint: matchedPool.baseMint } : {}),
          },
        });
        requestFocusNode(nodeId);
        toast.success(
          t(
            `Đã mở Cá voi & Nến đột biến cho ${targetSym}.`,
            `Opened Whales & Spikes for ${targetSym}.`
          )
        );
        return;
      }

      if (cmd.kind === "save") {
        removeNode(nodeId);
      }
      handleRunSlashCommand(cmd);
    },
    [
      activePool,
      updateNode,
      requestFocusNode,
      removeNode,
      handleRunSlashCommand,
      t,
    ]
  );

  // Transform a Tab mới in-place via slash/instant command or live AI Micro-App
  const handleTransformNewTabWithPrompt = useCallback(
    (nodeId: string, prompt: string) => {
      const trimmed = prompt.trim();
      if (!trimmed) return;

      const slashCmd = parseSlashCommand(trimmed);
      if (slashCmd) {
        handleTransformNewTabWithSlash(nodeId, slashCmd);
        return;
      }

      const instantCmd = detectInstantCommandFromNaturalPrompt(trimmed);
      if (instantCmd) {
        handleTransformNewTabWithSlash(nodeId, instantCmd);
        return;
      }

      pendingAiNodeIdRef.current = nodeId;
      setPendingAiNodeId(nodeId);
      handleRunPrompt(trimmed);
    },
    [handleTransformNewTabWithSlash, handleRunPrompt]
  );

  const handleAiRunningChange = useCallback((running: boolean) => {
    setAiRunning(running);
    if (!running) {
      pendingAiNodeIdRef.current = null;
      setPendingAiNodeId(null);
    }
  }, []);

  const quickAskTrimmed = quickAskInput.trim();
  const isQuickAskSlash = quickAskTrimmed.startsWith("/");
  const quickAskSlashItems = useMemo(() => {
    if (!isQuickAskSlash) return [];
    const q = quickAskTrimmed.toLowerCase();
    return SLASH_COMMAND_CATALOG.filter((item) => {
      const hay = `${item.command} ${item.example} ${item.labelVi} ${item.labelEn}`.toLowerCase();
      return q === "/" || hay.includes(q) || q.startsWith(item.command.toLowerCase());
    });
  }, [isQuickAskSlash, quickAskTrimmed]);

  useEffect(() => {
    if (!quickAskFocused || !isQuickAskSlash) return;
    const handleOutside = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (target && quickAskWrapRef.current?.contains(target)) return;
      setQuickAskFocused(false);
    };
    document.addEventListener("pointerdown", handleOutside, true);
    return () => document.removeEventListener("pointerdown", handleOutside, true);
  }, [quickAskFocused, isQuickAskSlash]);

  const executeQuickAskSlashItem = useCallback(
    (item: (typeof SLASH_COMMAND_CATALOG)[number]) => {
      if (item.command === "/save" || item.command === "/load") {
        setQuickAskInput(`${item.command} `);
        setQuickAskFocused(true);
        return;
      }
      const raw =
        item.command === "/compare"
          ? item.example
          : item.command === "/whale"
            ? "/whale"
            : item.command;
      const parsed = parseSlashCommand(raw);
      setQuickAskInput("");
      setQuickAskFocused(false);
      if (parsed) {
        handleRunSlashCommand(parsed);
      }
    },
    [handleRunSlashCommand]
  );

  // Center Top Bar Quick-Ask submission: slash commands run instantly; natural prompts open AI Copilot & fire live
  const handleQuickAskSubmit = useCallback(
    (e: FormEvent<HTMLFormElement>) => {
      e.preventDefault();
      const trimmed = quickAskInput.trim();
      if (!trimmed || aiRunning) return;
      setQuickAskInput("");
      setQuickAskFocused(false);

      const slashCmd = parseSlashCommand(trimmed);
      if (slashCmd) {
        handleRunSlashCommand(slashCmd);
        return;
      }

      if (trimmed.startsWith("/") && quickAskSlashItems.length > 0) {
        const picked =
          quickAskSlashItems[
            Math.min(quickAskSlashIdx, quickAskSlashItems.length - 1)
          ];
        if (picked) {
          executeQuickAskSlashItem(picked);
          return;
        }
      }

      handleRunPrompt(trimmed);
    },
    [
      quickAskInput,
      aiRunning,
      quickAskSlashItems,
      quickAskSlashIdx,
      handleRunSlashCommand,
      executeQuickAskSlashItem,
      handleRunPrompt,
    ]
  );

  // Bridge live GenUI Micro-App capital slider straight into Jupiter Swap (always matching target token/pool!)
  const handleApplyAmountToSwap = useCallback(
    (amountUsd: number, poolAddress?: string, symbol?: string) => {
      if (!Number.isFinite(amountUsd) || amountUsd <= 0) return;
      const rounded = Math.min(1_000_000, Math.max(1, Math.round(amountUsd)));
      const cleanPool = poolAddress?.trim() ?? "";
      const cleanSym = symbol?.trim().toUpperCase() ?? "";

      const applyWithLabel = (resolvedSymbol?: string) => {
        // Automatically reveal Jupiter Swap rail when pushing an order from AI Lab / Pipeline
        dockHandleRef.current?.setSwapVisible(true);
        requestSwapAmountPrefill(rounded);
        const symSuffix = resolvedSymbol ? ` (${resolvedSymbol})` : "";
        toast.success(
          t(
            `Đã đẩy $${rounded.toLocaleString("en-US")}${symSuffix} vào khung Hoán đổi Jupiter`,
            `Applied $${rounded.toLocaleString("en-US")}${symSuffix} to Jupiter Swap`
          )
        );
      };

      if (cleanPool) {
        const known = poolsByAddress.get(cleanPool);
        if (known) {
          if (cleanPool !== activePoolAddress) {
            setActivePoolAddress(cleanPool);
          }
          applyWithLabel(known.baseSymbol || cleanSym || undefined);
          return;
        }
        // Pool not yet in local registry (e.g. PAXG/USDC from Wallet Surgery): hydrate & switch before prefill
        void (async () => {
          try {
            const res = await fetch(
              `/api/terminal/pool-full?pool=${encodeURIComponent(cleanPool)}`
            );
            if (res.ok) {
              const json = (await res.json()) as {
                poolDetail?: {
                  address: string;
                  name: string;
                  dexId: string;
                  dexName: string;
                  feeTierBps: number;
                  baseToken: {
                    address: string;
                    symbol: string;
                    imageUrl?: string | null;
                    coingeckoCoinId?: string | null;
                  };
                  quoteToken: { address: string; symbol: string };
                  priceUsd: number;
                  priceChangePct?: { h24?: number };
                  volumeUsd?: { h24?: number };
                  reserveUsd: number;
                  fdvUsd?: number | null;
                  transactions?: { h24?: { buys: number; sells: number } };
                  geckoTerminalUrl?: string;
                  jupiterSwapUrl?: string;
                } | null;
              };
              const d = json.poolDetail;
              if (d?.address) {
                registerExtraPools([
                  {
                    address: d.address,
                    name: d.name || `${d.baseToken.symbol} / ${d.quoteToken.symbol}`,
                    baseSymbol: d.baseToken.symbol,
                    quoteSymbol: d.quoteToken.symbol,
                    baseMint: d.baseToken.address,
                    quoteMint: d.quoteToken.address,
                    baseImageUrl: d.baseToken.imageUrl ?? undefined,
                    coingeckoCoinId: d.baseToken.coingeckoCoinId ?? undefined,
                    dexId: d.dexId || "solana",
                    dexName: d.dexName || "Solana DEX",
                    feeTierBps: d.feeTierBps || 25,
                    priceUsd: d.priceUsd || 0,
                    priceChange24h: d.priceChangePct?.h24 ?? 0,
                    volume24hUsd: d.volumeUsd?.h24 ?? 0,
                    reserveUsd: d.reserveUsd || 0,
                    fdvUsd: d.fdvUsd ?? 0,
                    buys24h: d.transactions?.h24?.buys ?? 0,
                    sells24h: d.transactions?.h24?.sells ?? 0,
                    poolCreatedAt: null,
                    estimatedBaseApr: 0,
                    healthScore: 80,
                    healthLabel: "Strong",
                    isSolPaired: d.quoteToken.symbol.toUpperCase() === "SOL",
                    geckoTerminalUrl:
                      d.geckoTerminalUrl ||
                      `https://www.geckoterminal.com/solana/pools/${d.address}`,
                    jupiterSwapUrl:
                      d.jupiterSwapUrl || `https://jup.ag/swap/USDC-${d.baseToken.address}`,
                  },
                ]);
                setActivePoolAddress(d.address);
                applyWithLabel(d.baseToken.symbol);
                return;
              }
            }
          } catch {
            // Fall through to symbol lookup below
          }
          if (cleanSym) {
            const symMatch = pools.find(
              (p) =>
                p.baseSymbol.toUpperCase() === cleanSym &&
                !(p.suspiciousFlags && p.suspiciousFlags.length > 0)
            );
            if (symMatch) {
              setActivePoolAddress(symMatch.address);
              applyWithLabel(symMatch.baseSymbol);
              return;
            }
          }
          setActivePoolAddress(cleanPool);
          applyWithLabel(cleanSym || undefined);
        })();
        return;
      }

      if (cleanSym) {
        const symMatch = pools.find(
          (p) =>
            p.baseSymbol.toUpperCase() === cleanSym &&
            !(p.suspiciousFlags && p.suspiciousFlags.length > 0)
        );
        if (symMatch) {
          setActivePoolAddress(symMatch.address);
          applyWithLabel(symMatch.baseSymbol);
          return;
        }
      }

      applyWithLabel(activePool?.baseSymbol);
    },
    [
      poolsByAddress,
      pools,
      activePool,
      activePoolAddress,
      registerExtraPools,
      setActivePoolAddress,
      requestSwapAmountPrefill,
      t,
    ]
  );

  // Open or focus a linked Multi-Step On-Chain Execution Flow tab from any GenUI Micro-App
  const handleOpenExecutionFlowForNode = useCallback(
    (genUiNodeId: string) => {
      const curGraph = useWorkbenchStore.getState().graph;
      const existingFlow = curGraph.nodes.find(
        (n) =>
          n.kind === "execution-flow" &&
          n.executionFlowConfig?.sourceGenUiNodeId === genUiNodeId
      );
      if (existingFlow) {
        requestFocusNode(existingFlow.id);
        return;
      }

      const genUiNode =
        curGraph.nodes.find((n) => n.id === genUiNodeId) ?? null;
      const resolvedPool =
        (genUiNode?.poolAddress
          ? poolsByAddress.get(genUiNode.poolAddress)
          : null) ??
        activePool ??
        null;
      const isVi = locale === "vi";
      const rawFlowConfig = buildExecutionFlowFromGenUi({
        genUiNode,
        pool: resolvedPool,
        allPools: pools,
        isVi,
      });
      const flowConfig = {
        ...rawFlowConfig,
        sourceGenUiNodeId: rawFlowConfig.sourceGenUiNodeId ?? genUiNode?.id,
      };

      const flowId = createUniqueNodeId(
        "node_flow",
        curGraph.nodes.map((n) => n.id)
      );
      const edgeId = createUniqueNodeId(
        "edge_flow",
        curGraph.edges.map((e) => e.id)
      );

      const rawFlowTitle = (isVi ? flowConfig.titleVi : flowConfig.titleEn).trim();
      const strippedFlowTitle = rawFlowTitle
        .replace(
          /^(?:(?:Quy trình|Luồng thực thi|Flow|Execution Flow)\s*[·:\-]\s*)+/i,
          ""
        )
        .trim();
      const popoutTitle = !strippedFlowTitle
        ? isVi
          ? "Quy trình thực thi"
          : "Execution Flow"
        : (
              isVi
                ? /^(?:quy trình|luồng thực thi)\b/i
                : /^(?:flow|execution flow)\b/i
            ).test(strippedFlowTitle)
          ? strippedFlowTitle
          : `${isVi ? "Quy trình · " : "Flow · "}${strippedFlowTitle}`;

      const flowNode: WhiteboardNodeItem = {
        id: flowId,
        kind: "execution-flow",
        title: popoutTitle,
        poolAddress:
          flowConfig.poolAddress ||
          genUiNode?.poolAddress ||
          activePool?.address ||
          "",
        collapsed: false,
        expanded: true,
        params: { ...DEFAULT_NODE_PARAMS },
        executionFlowConfig: flowConfig,
      };

      setGraph((prev) => ({
        nodes: [...prev.nodes, flowNode],
        edges: genUiNode
          ? [
              ...prev.edges,
              {
                id: edgeId,
                source: genUiNode.id,
                target: flowId,
                label: isVi ? "Thực thi" : "Execute",
              },
            ]
          : prev.edges,
      }));
      requestFocusNode(flowId);
    },
    [poolsByAddress, pools, activePool, locale, setGraph, requestFocusNode]
  );

  const handleEvolveGenUi = useCallback(
    (nodeId: string) => {
      setSelectedNodeId(nodeId);
      setRightOpen(true);
      prefillPromptSeqRef.current += 1;
      setPrefillPrompt({
        id: prefillPromptSeqRef.current,
        text: t("Chỉnh sửa mô phỏng hiện tại: ", "Update current simulation: "),
      });
    },
    [setSelectedNodeId, setRightOpen, t]
  );

  const handlePatchGenUiSpec = useCallback(
    (nodeId: string, nextSpec: GenUiAppSpec) => {
      setGraph((prev) => ({
        ...prev,
        nodes: prev.nodes.map((n) =>
          n.id === nodeId
            ? {
                ...n,
                genUiApp: nextSpec,
              }
            : n
        ),
      }));
    },
    [setGraph]
  );

  const handleSubmitPinnedEdit = useCallback(
    (nodeId: string, target: PinnedGenUiTarget, comment: string) => {
      const trimmed = comment.trim();
      if (!trimmed) return;
      setSelectedNodeId(nodeId);
      setRightOpen(true);
      externalPromptSeqRef.current += 1;
      setExternalPrompt({
        id: externalPromptSeqRef.current,
        text: buildPinnedElementEditPrompt(target, trimmed, locale === "vi"),
        pinnedTarget: toPinnedElementContext(nodeId, target),
      });
    },
    [setSelectedNodeId, setRightOpen, locale]
  );

  const handlePlanApplied = useCallback(
    (result: WhiteboardPlanResponse, _prompt: string) => {
      void _prompt;
      const curState = useWorkbenchStore.getState();
      const fallbackAddr =
        curState.activePoolAddress || curState.pools[0]?.address || "";
      const hydratedNodes = result.nextGraph.nodes.map((n) => ({
        ...n,
        poolAddress: n.poolAddress || fallbackAddr,
      }));

      const targetNewTabId =
        pendingAiNodeIdRef.current ??
        curState.graph.nodes.find((n) => n.kind === "new-tab")?.id ??
        null;
      pendingAiNodeIdRef.current = null;
      setPendingAiNodeId(null);

      const newlyAddedIds = Array.isArray(result.newlyAddedNodeIds)
        ? result.newlyAddedNodeIds.filter(
            (id): id is string => typeof id === "string" && id.trim().length > 0
          )
        : [];
      const newlyAddedSet = new Set(newlyAddedIds);
      const newlyAddedNodes = hydratedNodes.filter((n) => newlyAddedSet.has(n.id));
      const primaryNew =
        newlyAddedNodes.find((n) => n.kind === "genui-app") ??
        newlyAddedNodes.find((n) => n.kind !== "pool-root") ??
        newlyAddedNodes[newlyAddedNodes.length - 1] ??
        null;

      const targetStillExists = Boolean(
        result.action !== "update_genui" &&
          targetNewTabId &&
          curState.graph.nodes.some(
            (n) => n.id === targetNewTabId && n.kind === "new-tab"
          )
      );

      let finalNodes: WhiteboardNodeItem[] = hydratedNodes;
      let finalEdges = result.nextGraph.edges;
      let focusTargetId: string | null =
        primaryNew?.id ??
        newlyAddedIds[newlyAddedIds.length - 1] ??
        hydratedNodes[hydratedNodes.length - 1]?.id ??
        null;

      if (targetStillExists && targetNewTabId && primaryNew) {
        const oldPrimaryId = primaryNew.id;
        const remappedFromResult = hydratedNodes
          .filter((n) => !(n.id === targetNewTabId && n.kind === "new-tab"))
          .map((n) => {
            if (n.id === oldPrimaryId) {
              return { ...n, id: targetNewTabId };
            }
            if (n.executionFlowConfig?.sourceGenUiNodeId === oldPrimaryId) {
              return {
                ...n,
                executionFlowConfig: {
                  ...n.executionFlowConfig,
                  sourceGenUiNodeId: targetNewTabId,
                },
              };
            }
            return n;
          });
        const remappedIdSet = new Set(remappedFromResult.map((n) => n.id));

        if (result.action !== "replace") {
          const preservedExisting = curState.graph.nodes.filter(
            (n) =>
              n.id !== targetNewTabId &&
              n.kind !== "new-tab" &&
              !remappedIdSet.has(n.id)
          );
          finalNodes = [...preservedExisting, ...remappedFromResult];
        } else {
          finalNodes = remappedFromResult;
        }

        finalEdges = result.nextGraph.edges.map((e) => ({
          ...e,
          source: e.source === oldPrimaryId ? targetNewTabId : e.source,
          target: e.target === oldPrimaryId ? targetNewTabId : e.target,
        }));
        focusTargetId = targetNewTabId;
      }

      // Always preserve open Portfolio tabs unless explicitly replaced by another portfolio node
      const existingPortfolioNodes = curState.graph.nodes.filter(
        (n) => n.kind === "portfolio"
      );
      const finalIdSet = new Set(finalNodes.map((n) => n.id));
      const hasPortfolioInFinal = finalNodes.some((n) => n.kind === "portfolio");
      if (!hasPortfolioInFinal && existingPortfolioNodes.length > 0) {
        finalNodes = [
          ...finalNodes,
          ...existingPortfolioNodes.filter((n) => !finalIdSet.has(n.id)),
        ];
      }

      const nextGraph: WhiteboardGraphState = {
        nodes: finalNodes,
        edges: finalEdges,
      };
      setGraph(nextGraph);

      if (focusTargetId) {
        requestFocusNode(focusTargetId);
      }

      const trimmedFilter =
        typeof result.filterQuery === "string" ? result.filterQuery.trim() : "";
      const newestNode = focusTargetId
        ? finalNodes.find((n) => n.id === focusTargetId) ?? null
        : null;
      const targetPoolAddr = newestNode?.poolAddress || "";

      if (
        targetPoolAddr &&
        !poolsByAddress.has(targetPoolAddr) &&
        trimmedFilter.length > 0
      ) {
        const presetParam = result.suggestedPreset ?? "top-solana";
        fetch(
          `/api/pools?q=${encodeURIComponent(trimmedFilter)}&preset=${encodeURIComponent(presetParam)}`
        )
          .then((res) => (res.ok ? res.json() : null))
          .then((data) => {
            if (data && Array.isArray(data.pools) && data.pools.length > 0) {
              registerExtraPools(data.pools as SolanaPool[]);
            }
          })
          .catch(() => {
            // Ignore transient hydration error
          });
      }
    },
    [setGraph, requestFocusNode, poolsByAddress, registerExtraPools]
  );

  return (
    <div className="flex h-dvh max-h-dvh min-h-0 w-full max-w-full flex-col overflow-hidden bg-surface-0 text-[var(--foreground)]">
      {/* Crisp 44px Pro Top Bar */}
      <header className="relative z-[100] flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border bg-surface-1 px-2.5 min-[1280px]:gap-3 min-[1280px]:px-3">
        {/* Zone 1 (Left): Brand + Coin Picker (⌘K) + Primary Navigation (Swap | Portfolio) */}
        <div className="flex min-w-0 shrink-0 items-center gap-2 min-[1280px]:gap-2.5">
          <span className="shrink-0 text-[14px] font-bold tracking-tight text-zinc-50">
            DaNeon
          </span>

          <CoinPickerDropdown
            activePool={activePool}
            watchlistAddresses={watchlist}
            savedWorkspaces={savedWorkspaces}
            onToggleWatchlist={handleToggleWatchlist}
            onPoolsLoaded={registerExtraPools}
            onSelectPool={handleSelectPrimaryPool}
            onAddPoolTab={(pool) => handleAddPoolTab(pool)}
            onRunSlashCommand={(cmd) => {
              handleRunSlashCommand(cmd);
            }}
          />

          <span
            aria-hidden="true"
            className="hidden h-4 w-px shrink-0 bg-border min-[900px]:block"
          />

          <nav
            aria-label={t("Điều hướng chính", "Primary navigation")}
            className="flex h-7 shrink-0 items-center gap-0.5 rounded-[var(--radius-control)] border border-border bg-surface-0 p-[1px]"
          >
            <UiTooltip
              side="bottom"
              content={
                swapPaneVisible
                  ? t("Ẩn bảng Hoán đổi", "Hide Swap panel")
                  : t("Hiện bảng Hoán đổi", "Show Swap panel")
              }
            >
              <button
                type="button"
                data-testid="toggle-swap-pane-btn"
                aria-pressed={swapPaneVisible}
                onClick={() => {
                  dockHandleRef.current?.setSwapVisible(!swapPaneVisible);
                }}
                className={`daneon-primary-nav-item inline-flex h-full shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[3px] border px-2 text-[11.5px] transition-colors min-[1280px]:px-2.5 ${
                  swapPaneVisible
                    ? "border-zinc-500/80 bg-surface-2 font-semibold text-zinc-50"
                    : "border-transparent bg-transparent font-medium text-zinc-400 hover:bg-surface-2/60 hover:text-zinc-100"
                }`}
              >
                <ArrowRightLeft
                  className={`h-3.5 w-3.5 shrink-0 ${
                    swapPaneVisible ? "text-zinc-100" : "text-zinc-400"
                  }`}
                  aria-hidden="true"
                />
                <span className="inline">{t("Hoán đổi", "Swap")}</span>
              </button>
            </UiTooltip>

            <UiTooltip
              side="bottom"
              content={t(
                "Mở danh mục tài sản & lịch sử lệnh",
                "Open portfolio holdings & order history"
              )}
            >
              <button
                type="button"
                data-testid="header-portfolio-btn"
                aria-current={isPortfolioActive ? "page" : undefined}
                onClick={handleOpenPortfolioTab}
                className={`daneon-primary-nav-item inline-flex h-full shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[3px] border px-2 text-[11.5px] transition-colors min-[1280px]:px-2.5 ${
                  isPortfolioActive
                    ? "border-zinc-500/90 bg-surface-3 font-semibold text-zinc-50"
                    : "border-transparent bg-transparent font-medium text-zinc-300 hover:bg-surface-2/60 hover:text-zinc-100"
                }`}
              >
                <PieChart
                  className={`h-3.5 w-3.5 shrink-0 ${
                    isPortfolioActive ? "text-zinc-100" : "text-zinc-400"
                  }`}
                  aria-hidden="true"
                />
                <span className="inline">{t("Danh mục", "Portfolio")}</span>
              </button>
            </UiTooltip>
          </nav>

          {resolvingCoinSymbol && (
            <div className="hidden shrink-0 items-center gap-1.5 text-xs text-zinc-300 xl:flex">
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              <span>{resolvingCoinSymbol}…</span>
            </div>
          )}
        </div>

        {/* Zone 2 (Center, Laptop/Desktop >=1024px): Quiet Search / Command Bar */}
        <div
          ref={quickAskWrapRef}
          className="relative hidden min-w-0 flex-1 justify-center min-[1024px]:flex"
        >
          <form
            data-testid="topbar-quick-ask"
            onSubmit={handleQuickAskSubmit}
            className="flex h-7 w-full min-w-0 max-w-[220px] items-center gap-1.5 overflow-hidden rounded-[var(--radius-control)] border border-border bg-surface-0 pl-2.5 pr-1 transition focus-within:border-border-focus min-[1180px]:max-w-[280px] min-[1280px]:max-w-[330px] min-[1440px]:max-w-[380px]"
          >
            <Search
              className="h-3.5 w-3.5 shrink-0 text-zinc-500"
              aria-hidden="true"
            />
            <input
              type="text"
              data-testid="topbar-quick-ask-input"
              value={quickAskInput}
              onFocus={() => setQuickAskFocused(true)}
              onChange={(e) => {
                setQuickAskInput(e.target.value);
                setQuickAskSlashIdx(0);
                setQuickAskFocused(true);
              }}
              onKeyDown={(e) => {
                if (!isQuickAskSlash || quickAskSlashItems.length === 0) return;
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setQuickAskSlashIdx(
                    (i) => (i + 1) % quickAskSlashItems.length
                  );
                } else if (e.key === "ArrowUp") {
                  e.preventDefault();
                  setQuickAskSlashIdx(
                    (i) =>
                      (i - 1 + quickAskSlashItems.length) %
                      quickAskSlashItems.length
                  );
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  setQuickAskFocused(false);
                }
              }}
              disabled={aiRunning}
              placeholder={t(
                "Tìm token hoặc hỏi chiến lược...",
                "Search token or ask..."
              )}
              aria-label={t(
                "Tìm token hoặc hỏi chiến lược",
                "Search token or ask a strategy question"
              )}
              className="h-full w-0 min-w-0 flex-1 bg-transparent text-[11.5px] text-zinc-100 placeholder:text-[var(--ink-muted)] focus:outline-none focus-visible:outline-none disabled:opacity-60"
            />
            <button
              type="submit"
              data-testid="topbar-quick-ask-submit"
              disabled={!quickAskInput.trim() || aiRunning}
              title={t("Gửi (Enter)", "Submit (Enter)")}
              aria-label={t("Gửi", "Submit")}
              className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-[3px] bg-btn-primary text-btn-primary-fg transition hover:bg-btn-primary-hover disabled:bg-surface-3 disabled:text-zinc-500"
            >
              {aiRunning ? (
                <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
              ) : (
                <ArrowUp className="h-3 w-3" aria-hidden="true" />
              )}
            </button>
          </form>

          {quickAskFocused && isQuickAskSlash && (
            <div
              data-testid="topbar-slash-menu"
              role="listbox"
              aria-label={t("Lệnh nhanh", "Slash commands")}
              className="absolute top-[calc(100%+6px)] left-1/2 z-[120] w-full max-w-[560px] -translate-x-1/2 overflow-hidden rounded-[var(--radius-panel)] border border-border bg-surface-2 p-1.5 shadow-2xl"
            >
              <div className="px-2 py-1 text-[10.5px] font-semibold uppercase tracking-wider text-zinc-400">
                {t("Lệnh nhanh (Enter để chạy)", "Slash Commands (Enter to run)")}
              </div>
              {quickAskSlashItems.length === 0 ? (
                <div className="px-2.5 py-2 text-xs text-zinc-400">
                  {t(
                    "Thử /compare $SOL $ETH $JUP, /whale $SOL, /save, /load hoặc /reset",
                    "Try /compare $SOL $ETH $JUP, /whale $SOL, /save, /load, or /reset"
                  )}
                </div>
              ) : (
                <div className="space-y-0.5">
                  {quickAskSlashItems.map((item, idx) => {
                    const selected = idx === quickAskSlashIdx;
                    return (
                      <button
                        key={item.command}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        onMouseDown={(ev) => {
                          ev.preventDefault();
                          executeQuickAskSlashItem(item);
                        }}
                        className={`flex w-full items-center justify-between gap-2 rounded-[var(--radius-control)] px-2.5 py-1.5 text-left text-xs transition ${
                          selected
                            ? "bg-surface-3 text-white"
                            : "text-zinc-300 hover:bg-surface-3/70 hover:text-white"
                        }`}
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="shrink-0 rounded border border-border bg-surface-1 px-1.5 py-0.5 font-mono text-[11px] font-medium text-zinc-100">
                            {item.command}
                          </span>
                          <span className="truncate">
                            {locale === "vi" ? item.labelVi : item.labelEn}
                          </span>
                        </div>
                        <span className="hidden shrink-0 font-mono text-[11px] text-zinc-500 sm:inline">
                          {item.example}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Zone 3 (Right): Account (Demo / Wallet) | Lang | Assistant */}
        <div className="flex shrink-0 items-center gap-1.5 min-[1280px]:gap-2">
          <AccountModePopover
            wallet={wallet}
            open={walletOpen}
            onOpenChange={setWalletOpen}
            onWalletChange={(next) => {
              setWallet(next);
              try {
                if (next?.mode === "watch" && next.address) {
                  safeLocalStorageSet(
                    WATCH_WALLET_STORAGE_KEY,
                    JSON.stringify({
                      address: next.address,
                      walletName: next.walletName,
                    })
                  );
                } else if (!next) {
                  window.localStorage.removeItem(WATCH_WALLET_STORAGE_KEY);
                }
              } catch {
                // Ignore storage errors
              }
              if (!next) {
                setTradingMode("demo");
              }
            }}
            onSimulateWallet={handleRunPrompt}
            onOpenPortfolio={handleOpenPortfolioTab}
            externalInspectAddress={externalInspectWallet}
          />

          <UiTooltip
            side="bottom"
            content={
              locale === "vi"
                ? "Chuyển sang English"
                : "Switch to Tiếng Việt"
            }
          >
            <button
              type="button"
              data-testid="lang-toggle-btn"
              onClick={() => {
                toast.dismiss();
                setLocale(locale === "vi" ? "en" : "vi");
              }}
              aria-label={
                locale === "vi"
                  ? "Ngôn ngữ: Tiếng Việt — Chuyển sang English"
                  : "Language: English — Switch to Tiếng Việt"
              }
              className="inline-flex h-7 min-w-[32px] shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-border bg-surface-0 px-2 font-mono text-[11px] font-semibold tracking-wide text-zinc-200 transition hover:border-border-focus hover:bg-surface-2 hover:text-white"
            >
              {locale === "vi" ? "VI" : "EN"}
            </button>
          </UiTooltip>

          <UiTooltip
            side="bottom"
            content={t("Bật/tắt Trợ lý", "Toggle Assistant")}
          >
            <button
              type="button"
              data-testid="toggle-ai-sidebar"
              onClick={() => handleSetRightOpenWithPref(!rightOpen)}
              aria-expanded={rightOpen}
              aria-controls="daneon-ai-sidebar"
              aria-label={t("Bật/tắt Trợ lý", "Toggle Assistant")}
              className={`relative inline-flex h-7 items-center gap-1.5 rounded-[var(--radius-control)] border px-2.5 text-[11.5px] font-medium transition ${
                rightOpen
                  ? "border-zinc-500/85 bg-surface-3 text-zinc-50 hover:bg-surface-3"
                  : "border-border bg-surface-2 text-zinc-200 hover:border-border-focus hover:bg-surface-3 hover:text-white"
              }`}
            >
              <MessageSquare
                className="h-3.5 w-3.5 shrink-0"
                aria-hidden="true"
              />
              <span className="hidden min-[1060px]:inline">
                {t("Trợ lý", "Assistant")}
              </span>
              {aiRunning && (
                <span
                  aria-hidden="true"
                  className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-up"
                />
              )}
            </button>
          </UiTooltip>
        </div>
      </header>

      {/* Dismissible <1024px Desktop-Recommended Banner (strictly hidden at >=1024px via both JS and CSS) */}
      {isNarrowViewport && !viewportBannerDismissed && (
        <div
          role="status"
          data-testid="narrow-viewport-banner"
          className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-surface-2 px-3 py-1.5 text-[11px] text-zinc-200 lg:hidden min-[1024px]:hidden"
        >
          <div className="flex min-w-0 items-center gap-2">
            <Monitor className="h-3.5 w-3.5 shrink-0 text-zinc-400" aria-hidden="true" />
            <span className="truncate">{tk("desktopRecommended")}</span>
          </div>
          <button
            type="button"
            onClick={() => setViewportBannerDismissed(true)}
            aria-label={t("Đóng thông báo", "Dismiss notice")}
            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[var(--radius-control)] text-zinc-400 transition hover:bg-surface-3 hover:text-zinc-100"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Primary Dockview Pro Terminal Stage + Side-by-Side Docked DaNeon AI Sidebar */}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        <WorkbenchErrorBoundary
          resetLabel={t("Đặt lại bố cục", "Reset Layout")}
          errorTitle={t("Đã xảy ra lỗi hiển thị bố cục", "Workspace layout error")}
          errorDescription={t(
            "Nhấn Đặt lại bố cục để khôi phục giao diện SOL/USDC mặc định.",
            "Click Reset Layout to restore the default SOL/USDC terminal."
          )}
          onResetLayout={() => {
            handleRunSlashCommand({ kind: "reset" });
          }}
        >
          <main className="relative z-0 isolate h-full min-h-0 min-w-0 flex-1 overflow-hidden bg-surface-0">
            <DockviewWorkspace
              graph={graph}
              pools={pools}
              poolsError={
                topPoolsQuery.isError && pools.length === 0
                  ? topPoolsQuery.error instanceof Error
                    ? topPoolsQuery.error.message
                    : "CoinGecko upstream unavailable"
                  : null
              }
              onRetryPools={() => {
                void queryClient.invalidateQueries({ queryKey: ["solana-pools"] });
              }}
              activePool={activePool}
              activePoolAddress={activePool?.address ?? activePoolAddress}
              focusNodeRequest={focusNodeRequest}
              onLayoutChange={setDockLayoutJson}
              onCreateNewTab={handleCreateNewTab}
              onEnsureNewTab={handleEnsureNewTab}
              onTransformNewTabToPool={handleTransformNewTabToPool}
              onTransformNewTabWithSlash={handleTransformNewTabWithSlash}
              onTransformNewTabWithPrompt={handleTransformNewTabWithPrompt}
              onOpenExecutionFlowForNode={handleOpenExecutionFlowForNode}
              externalSwapAmount={swapAmountPrefill}
              onApplyAmountToSwap={handleApplyAmountToSwap}
              pendingAiNodeId={pendingAiNodeId}
              aiRunning={aiRunning}
              onRunSlashCommand={(cmd) => {
                handleRunSlashCommand(cmd);
              }}
              onUpdateNode={updateNode}
              onRemoveNode={removeNode}
              onBranchNode={handleBranchFromNode}
              onEvolveGenUi={handleEvolveGenUi}
              onPatchGenUiSpec={handlePatchGenUiSpec}
              onSubmitPinnedEdit={handleSubmitPinnedEdit}
              onRunPrompt={handleRunPrompt}
              onSelectNode={handleSelectNode}
              walletAddress={wallet?.address ?? null}
              walletName={wallet?.walletName ?? null}
              walletMode={wallet?.mode ?? null}
              walletPortfolio={wallet?.portfolio ?? null}
              walletProvider={
                wallet?.mode === "connected" ? wallet.provider : null
              }
              onOpenWalletConnect={() => {
                setTradingMode("real");
                setWalletOpen(true);
              }}
              onOpenPortfolioTab={handleOpenPortfolioTab}
              onOpenPoolChart={handleOpenPoolChartFromPortfolio}
              isWatchlisted={isWatchlisted}
              onToggleWatchlist={handleToggleWatchlist}
              onSelectRelatedPool={handleSelectRelatedPool}
              onSelectMarketCoin={(sym) => {
                void handleSelectMarketCoin(sym);
              }}
              onInspectWalletAddress={handleInspectWalletAddress}
              onSwapVisibilityChange={setSwapPaneVisible}
              onHandleReady={(handle) => {
                dockHandleRef.current = handle;
              }}
            />
          </main>

          <RightSidebar
            open={rightOpen}
            onClose={() => handleSetRightOpenWithPref(false)}
            graph={graph}
            activePoolAddress={activePool?.address ?? activePoolAddress}
            walletAddress={wallet?.address ?? null}
            externalPromptRequest={externalPromptRequest}
            externalPrompt={externalPrompt}
            prefillPrompt={prefillPrompt}
            onPlanApplied={handlePlanApplied}
            onRunSlashCommand={handleRunSlashCommand}
            onRunningChange={handleAiRunningChange}
          />
        </WorkbenchErrorBoundary>
      </div>

      {/* Discreet 24px Pro Status Bar with Live Indicator & CoinGecko Attribution */}
      <footer className="flex h-6 shrink-0 items-center justify-between gap-3 border-t border-border bg-surface-status px-3 text-[11px] text-[var(--ink-muted)]">
        <div className="flex min-w-0 items-center gap-2">
          <span
            aria-hidden="true"
            className={`h-1.5 w-1.5 shrink-0 rounded-full ${
              isFallbackPools || (topPoolsQuery.isError && pools.length === 0)
                ? "bg-amber-400"
                : "bg-up"
            }`}
          />
          {(isFallbackPools || (topPoolsQuery.isError && pools.length === 0)) && (
            <button
              type="button"
              data-testid="workbench-fallback-badge"
              onClick={() => {
                void queryClient.invalidateQueries({ queryKey: ["solana-pools"] });
              }}
              className="shrink-0 cursor-pointer font-mono text-[10.5px] font-medium text-amber-300 underline decoration-amber-400/50 underline-offset-2 transition hover:text-amber-200"
            >
              {pools.length === 0 && topPoolsQuery.isError
                ? t("CoinGecko tạm gián đoạn · Thử lại", "CoinGecko unavailable · Retry")
                : t("Dữ liệu tạm lưu · Thử lại", "Cached snapshot · Retry")}
            </button>
          )}
          {(isFallbackPools || (topPoolsQuery.isError && pools.length === 0)) && (
            <span aria-hidden="true" className="text-zinc-600">
              ·
            </span>
          )}
          <a
            href="https://www.coingecko.com/en/api"
            target="_blank"
            rel="noopener noreferrer"
            data-testid="workbench-coingecko-attribution"
            className="inline-flex items-center gap-1 text-zinc-300 transition hover:text-zinc-100"
          >
            <span>
              {t("Powered by CoinGecko API", "Powered by CoinGecko API")}
            </span>
            <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
          </a>
          <span aria-hidden="true" className="text-zinc-600">
            ·
          </span>
          <a
            href="https://www.geckoterminal.com/"
            target="_blank"
            rel="noopener noreferrer"
            className="hidden items-center gap-1 text-zinc-400 transition hover:text-zinc-200 sm:inline-flex"
          >
            <span>GeckoTerminal</span>
            <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
          </a>
        </div>
        <div className="flex shrink-0 items-center gap-2 font-mono text-[11px] text-zinc-500">
          <span>Solana Mainnet · Jupiter</span>
          <span aria-hidden="true" className="hidden text-zinc-700 md:inline">
            |
          </span>
          <span className="hidden md:inline">⌘K · /</span>
        </div>
      </footer>
    </div>
  );
}
