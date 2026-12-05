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
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ExternalLink,
  LayoutGrid,
  Loader2,
  Monitor,
  PanelBottom,
  PanelRight,
  Sparkles,
  Workflow,
  X,
} from "lucide-react";
import { toast } from "sonner";
import type { DecisionLogEntry, PoolPreset, SolanaPool } from "@/lib/types";
import { useLanguage } from "@/lib/i18n";
import type { ParsedSlashCommand } from "@/lib/commands";
import {
  DOCK_LAYOUT_STORAGE_KEY,
  GRAPH_STORAGE_KEY,
  useWorkbenchStore,
  type SavedWorkspaceRecord,
} from "@/store/workbenchStore";
import type {
  DemoFlowId,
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
import { buildA2uiGraphMessages } from "@/whiteboard/a2ui-bridge";
import { PanelState } from "@/components/ui/PanelState";
import { UiTooltip } from "@/components/ui/Tooltip";
import { CoinPickerDropdown } from "./CoinPickerDropdown";
import {
  WorkspacePopover,
  type BuiltInWorkspacePreset,
} from "./WorkspacePopover";
import {
  WalletConnectPopover,
  type ConnectedWalletState,
} from "./WalletConnectPopover";
import {
  RightSidebar,
  type WhiteboardPlanResponse,
} from "./right/RightSidebar";
import type {
  DockPaneVisibility,
  DockviewWorkspaceHandle,
} from "./DockviewWorkspace";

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

const WhiteboardCanvas = dynamic(
  () => import("@/whiteboard/WhiteboardCanvas").then((m) => m.WhiteboardCanvas),
  {
    ssr: false,
    loading: () => (
      <div className="flex h-full w-full items-center justify-center bg-surface-0">
        <PanelState status="loading" compact />
      </div>
    ),
  }
);

const DECISION_LOG_STORAGE_KEY = "daneon_decision_log_v1";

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
              className="inline-flex h-8 items-center justify-center rounded-[var(--radius-control)] bg-accent px-4 text-xs font-semibold text-zinc-950 transition hover:bg-sky-300"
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
  const data = (await res.json()) as { pools?: SolanaPool[] };
  return Array.isArray(data.pools) ? data.pools : [];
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
  const viewMode = useWorkbenchStore((s) => s.viewMode);
  const setViewMode = useWorkbenchStore((s) => s.setViewMode);
  const dockLayoutJson = useWorkbenchStore((s) => s.dockLayoutJson);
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
  const rightTab = useWorkbenchStore((s) => s.rightTab);
  const setRightTab = useWorkbenchStore((s) => s.setRightTab);
  const savedWorkspaces = useWorkbenchStore((s) => s.savedWorkspaces);
  const setSavedWorkspaces = useWorkbenchStore((s) => s.setSavedWorkspaces);
  const activeWorkspaceName = useWorkbenchStore((s) => s.activeWorkspaceName);
  const setActiveWorkspaceName = useWorkbenchStore((s) => s.setActiveWorkspaceName);
  const focusNodeRequest = useWorkbenchStore((s) => s.focusNodeRequest);
  const requestFocusNode = useWorkbenchStore((s) => s.requestFocusNode);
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

  const [workspaceOpen, setWorkspaceOpen] = useState(false);
  const [justSavedWorkspace, setJustSavedWorkspace] = useState(false);
  const [resolvingCoinSymbol, setResolvingCoinSymbol] = useState<string | null>(
    null
  );
  const [aiRunning, setAiRunning] = useState(false);
  const [viewportBannerDismissed, setViewportBannerDismissed] = useState(false);

  const [lastPrompt, setLastPrompt] = useState("");
  const [externalPrompt, setExternalPrompt] = useState<{
    id: number;
    text: string;
  } | null>(null);
  const externalPromptSeqRef = useRef(0);
  const [prefillPrompt, setPrefillPrompt] = useState<{
    id: number;
    text: string;
  } | null>(null);
  const prefillPromptSeqRef = useRef(0);

  const [decisionLog, setDecisionLog] = useState<DecisionLogEntry[]>([]);
  const [dockPaneVisibility, setDockPaneVisibility] =
    useState<DockPaneVisibility>({
      chart: true,
      bottom: true,
      stats: true,
    });
  const [coinPickerOpenRequest, setCoinPickerOpenRequest] = useState<{
    seq: number;
    mode: "switch" | "add-tab";
  } | null>(null);
  const coinPickerOpenSeqRef = useRef(0);

  const dockHandleRef = useRef<DockviewWorkspaceHandle | null>(null);
  const hasBootstrappedRootRef = useRef(false);
  const poolsErrorToastedRef = useRef(false);

  // Hydrate Zustand store & decision log once after mount (SSR-safe)
  useEffect(() => {
    hydrateFromStorage();

    let cancelled = false;
    void Promise.resolve().then(() => {
      if (cancelled) return;
      try {
        const rawLog = window.localStorage.getItem(DECISION_LOG_STORAGE_KEY);
        if (rawLog) {
          const parsed = JSON.parse(rawLog);
          if (Array.isArray(parsed)) {
            setDecisionLog(parsed as DecisionLogEntry[]);
          }
        }
      } catch {
        // Ignore storage read errors
      }
    });
    return () => {
      cancelled = true;
    };
  }, [hydrateFromStorage]);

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

  // Merge deduplicated pool registry into Zustand store
  const mergedPools = useMemo(() => {
    const byAddr = new Map<string, SolanaPool>();
    for (const list of [
      topPoolsQuery.data ?? [],
      rwaPoolsQuery.data ?? [],
      memePoolsQuery.data ?? [],
      extraPools,
    ]) {
      for (const pool of list) {
        if (pool?.address) {
          byAddr.set(pool.address, pool);
        }
      }
    }
    return Array.from(byAddr.values());
  }, [topPoolsQuery.data, rwaPoolsQuery.data, memePoolsQuery.data, extraPools]);

  useEffect(() => {
    if (mergedPools.length > 0) {
      setPools(mergedPools);
    }
  }, [mergedPools, setPools]);

  const poolsByAddress = useMemo(
    () => new Map(pools.map((p) => [p.address, p])),
    [pools]
  );

  // Bootstrap default SOL/USDC root once storage hydration & top pools settle
  useEffect(() => {
    if (!hydrated) return;
    if (hasBootstrappedRootRef.current) return;

    const currentGraph = useWorkbenchStore.getState().graph;
    if (currentGraph.nodes.length > 0) {
      hasBootstrappedRootRef.current = true;
      const existingAddr =
        useWorkbenchStore.getState().activePoolAddress ||
        currentGraph.nodes.find((n) => n.poolAddress)?.poolAddress ||
        "";
      if (existingAddr) {
        setActivePoolAddress(existingAddr);
      }
      return;
    }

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
    topPoolsQuery.data,
    mergedPools,
    setActivePoolAddress,
    setGraph,
    requestFocusNode,
  ]);

  // Global Cmd+S / Ctrl+S shortcut opens WorkspacePopover
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        setWorkspaceOpen(true);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  const activePool = useMemo(() => {
    if (activePoolAddress) {
      const hit = poolsByAddress.get(activePoolAddress);
      if (hit) return hit;
    }
    return findPrimarySolPool(pools);
  }, [activePoolAddress, poolsByAddress, pools]);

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

  const persistDecisionLog = useCallback((next: DecisionLogEntry[]) => {
    setDecisionLog(next);
    try {
      window.localStorage.setItem(DECISION_LOG_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore quota errors
    }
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

  // Switch primary active coin (updates pinned primary root node cleanly)
  const handleSelectPrimaryPool = useCallback(
    (pool: SolanaPool) => {
      registerExtraPools([pool]);
      setActivePoolAddress(pool.address);

      const currentNodes = useWorkbenchStore.getState().graph.nodes;
      const primaryRoot =
        currentNodes.find((n) => n.id === "node_pool_root") ??
        currentNodes.find((n) => n.kind === "pool-root");

      if (primaryRoot) {
        updateNode(primaryRoot.id, {
          poolAddress: pool.address,
          title: `${pool.baseSymbol} / ${pool.quoteSymbol}`,
          expanded: true,
          collapsed: false,
        });
        requestFocusNode(primaryRoot.id);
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
    [registerExtraPools, setActivePoolAddress, updateNode, setGraph, requestFocusNode]
  );

  // Open an extra coin as a separate Dockview tab / Board card without replacing the primary coin
  const handleAddPoolTab = useCallback(
    (pool: SolanaPool, position?: { x: number; y: number }) => {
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
            position: position ?? nextRootPosition(prev.nodes),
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
      setActivePoolAddress(trimmed);
      const currentNodes = useWorkbenchStore.getState().graph.nodes;
      const root = currentNodes.find((n) => n.kind === "pool-root");
      if (root) {
        updateNode(root.id, {
          poolAddress: trimmed,
          title: name?.trim() || t("Biểu đồ Pool Solana", "Solana Pool Chart"),
        });
        requestFocusNode(root.id);
      }
    },
    [poolsByAddress, handleSelectPrimaryPool, setActivePoolAddress, updateNode, requestFocusNode, t]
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

  const handleToggleExpandNode = useCallback(
    (nodeId: string) => {
      const target = useWorkbenchStore
        .getState()
        .graph.nodes.find((n) => n.id === nodeId);
      if (!target) return;
      updateNode(nodeId, {
        boardExpanded: !Boolean(target.boardExpanded),
        collapsed: false,
        width: undefined,
        height: undefined,
      });
    },
    [updateNode]
  );

  const handleOpenCoinPickerForNewTab = useCallback(() => {
    coinPickerOpenSeqRef.current += 1;
    setCoinPickerOpenRequest({
      seq: coinPickerOpenSeqRef.current,
      mode: "add-tab",
    });
  }, []);

  const handleOpenAiSidebarAndFocus = useCallback(() => {
    setRightOpen(true);
    setRightTab("chat");
    requestAnimationFrame(() => {
      const textarea = document.querySelector<HTMLTextAreaElement>(
        "aside textarea"
      );
      textarea?.focus();
    });
  }, [setRightOpen, setRightTab]);

  const handleOpenNodeInGrid = useCallback(
    (nodeId: string) => {
      setViewMode("tiling");
      requestFocusNode(nodeId);
    },
    [setViewMode, requestFocusNode]
  );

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

  // Named Workspaces (⌘S + WorkspacePopover) — saves BOTH graph AND live Dockview layout JSON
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
      ].slice(0, 20);

      setSavedWorkspaces(nextList);
      setActiveWorkspaceName(cleanName);
      setJustSavedWorkspace(true);
      setTimeout(() => setJustSavedWorkspace(false), 1800);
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

  const handleDeleteWorkspace = useCallback(
    (idOrName: string) => {
      const cur = useWorkbenchStore.getState().savedWorkspaces;
      const updated = cur.filter(
        (w) => (w.id ?? w.name) !== idOrName && w.name !== idOrName
      );
      setSavedWorkspaces(updated);
      toast.success(t("Đã xóa workspace.", "Workspace deleted."));
    },
    [setSavedWorkspaces, t]
  );

  // Zero-latency (<20ms) instant executor for "/" slash commands & natural compare/whale fast-paths
  const handleRunSlashCommand = useCallback(
    (cmd: ParsedSlashCommand): string => {
      if (cmd.kind === "reset") {
        setActiveWorkspaceName("");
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
      setRightTab("chat");
      externalPromptSeqRef.current += 1;
      setExternalPrompt({ id: externalPromptSeqRef.current, text: trimmed });
    },
    [setRightOpen, setRightTab]
  );

  const handleLoadDemoFlow = useCallback(
    (flowId: DemoFlowId) => {
      if (flowId === "genui-borrow") {
        handleRunPrompt(
          locale === "vi"
            ? "Tôi thế chấp $10,000 SOL vay USDC trên Kamino (LTV 45%, lãi 8%/năm) để rải LP, rút 7.5 triệu VND/tháng tiền sinh hoạt. Tính giá thanh lý, bảng kịch bản sập giá và biểu đồ PnL 90 ngày"
            : "I pledge $10,000 SOL to borrow USDC on Kamino (45% LTV, 8% APR) for LP farming and withdraw $300/month living expenses. Calculate liquidation price, crash scenario table, and 90-day PnL chart"
        );
        return;
      }
      if (flowId === "rwa-audit") {
        handleRunPrompt(
          locale === "vi"
            ? "Phân tích token NVDAx với vốn $20,000, kiểm tra Token-2022 và dựng rổ phòng thủ cùng PAXG"
            : "Analyze NVDAx with $20,000 capital, inspect Token-2022 authorities, and build a defensive basket with PAXG"
        );
        return;
      }
      handleRunSlashCommand({ kind: "compare", symbols: ["SOL", "ETH", "JUP"] });
    },
    [locale, handleRunPrompt, handleRunSlashCommand]
  );

  const handleRunPresetLayout = useCallback(
    (preset: BuiltInWorkspacePreset) => {
      if (preset === "default-terminal") {
        handleRunSlashCommand({ kind: "reset" });
        return;
      }
      if (preset === "genui-borrow") {
        handleLoadDemoFlow("genui-borrow");
        return;
      }
      if (preset === "rwa-audit") {
        handleLoadDemoFlow("rwa-audit");
        return;
      }
      if (preset === "multi-compare") {
        handleRunSlashCommand({ kind: "compare", symbols: ["SOL", "ETH", "JUP"] });
        return;
      }
      if (preset === "ai-meme-3") {
        handleRunSlashCommand({ kind: "compare", symbols: [], preset: "ai-meme" });
        return;
      }
      handleRunSlashCommand({ kind: "whale", symbol: "SOL" });
    },
    [handleRunSlashCommand, handleLoadDemoFlow]
  );

  const handleExportSnapshot = useCallback(() => {
    const curState = useWorkbenchStore.getState();
    const exportedAt = new Date().toISOString();
    const a2uiMessages = buildA2uiGraphMessages(curState.graph, false);
    const snapshot = {
      exportedAt,
      viewMode: curState.viewMode,
      activePoolAddress: curState.activePoolAddress,
      graph: curState.graph,
      dockLayout:
        dockHandleRef.current?.getLayoutJson() ?? curState.dockLayoutJson,
      a2uiMessages,
    };
    const blob = new Blob([JSON.stringify(snapshot, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `daneon-snapshot-${exportedAt.slice(0, 19).replace(/[:T]/g, "-")}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast.success(t("Đã xuất file snapshot JSON.", "Exported snapshot JSON."));
  }, [t]);

  const handleEvolveGenUi = useCallback(
    (nodeId: string) => {
      setSelectedNodeId(nodeId);
      setRightOpen(true);
      setRightTab("chat");
      prefillPromptSeqRef.current += 1;
      setPrefillPrompt({
        id: prefillPromptSeqRef.current,
        text: t("Chỉnh sửa ứng dụng AI hiện tại: ", "Update current AI Micro-App: "),
      });
    },
    [setSelectedNodeId, setRightOpen, setRightTab, t]
  );

  const handlePlanApplied = useCallback(
    (result: WhiteboardPlanResponse, prompt: string) => {
      setLastPrompt(prompt);

      const curState = useWorkbenchStore.getState();
      const fallbackAddr =
        curState.activePoolAddress || curState.pools[0]?.address || "";
      const hydratedNodes = result.nextGraph.nodes.map((n) => ({
        ...n,
        poolAddress: n.poolAddress || fallbackAddr,
      }));
      const nextGraph: WhiteboardGraphState = {
        nodes: hydratedNodes,
        edges: result.nextGraph.edges,
      };
      setGraph(nextGraph);

      const newestId =
        (Array.isArray(result.newlyAddedNodeIds) &&
        result.newlyAddedNodeIds.length > 0
          ? result.newlyAddedNodeIds[result.newlyAddedNodeIds.length - 1]
          : undefined) ??
        hydratedNodes[hydratedNodes.length - 1]?.id ??
        null;

      if (newestId) {
        requestFocusNode(newestId);
      }

      const trimmedFilter =
        typeof result.filterQuery === "string" ? result.filterQuery.trim() : "";
      const newestNode = newestId
        ? hydratedNodes.find((n) => n.id === newestId) ?? null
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

  const handleSaveQuickTrade = useCallback(() => {
    if (!activePool) return;
    const spot = activePool.priceUsd > 0 ? activePool.priceUsd : 1;
    const entry: DecisionLogEntry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      createdAt: new Date().toISOString(),
      prompt: lastPrompt || `${activePool.baseSymbol} / ${activePool.quoteSymbol}`,
      labMode: "pool-root",
      poolAddress: activePool.address,
      poolName: activePool.name,
      dexName: activePool.dexName,
      entryPriceUsd: spot,
      capitalUsd: DEFAULT_NODE_PARAMS.capitalUsd,
      rangeMinPrice: spot * (1 + DEFAULT_NODE_PARAMS.rangeMinPct / 100),
      rangeMaxPrice: spot * (1 + DEFAULT_NODE_PARAMS.rangeMaxPct / 100),
      estFeeApr: activePool.estimatedBaseApr,
      shockPct: DEFAULT_NODE_PARAMS.shockPct,
      hedgeShiftPct: DEFAULT_NODE_PARAMS.hedgeShiftPct,
      geckoTerminalUrl: activePool.geckoTerminalUrl,
      jupiterSwapUrl: activePool.jupiterSwapUrl,
    };
    persistDecisionLog([entry, ...decisionLog]);
    toast.success(
      t(
        `Đã lưu lệnh giấy ${activePool.baseSymbol}.`,
        `Saved ${activePool.baseSymbol} paper trade.`
      )
    );
  }, [activePool, decisionLog, lastPrompt, persistDecisionLog, t]);

  return (
    <div className="flex h-dvh w-screen flex-col overflow-hidden bg-surface-0 text-zinc-100">
      {/* Top 44px Single-Row Workbench Bar */}
      <header className="relative z-30 flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border bg-surface-1 px-3">
        {/* Left: Brand | Coin Picker (⌘K) | View Switcher (Lưới / Bảng) | Workspace & Layouts */}
        <div className="flex min-w-0 items-center gap-2">
          <div className="flex shrink-0 items-center gap-1.5">
            <div className="flex h-7 items-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface-2 px-1.5 font-mono leading-none">
              <span className="text-[11px] text-zinc-400">10</span>
              <span className="text-xs font-bold tracking-tight text-accent">
                Ne
              </span>
            </div>
            <span className="text-sm font-semibold tracking-tight text-zinc-100">
              DaNeon
            </span>
          </div>

          <CoinPickerDropdown
            activePool={activePool}
            watchlistAddresses={watchlist}
            savedWorkspaces={savedWorkspaces}
            externalOpenRequest={coinPickerOpenRequest}
            onToggleWatchlist={handleToggleWatchlist}
            onPoolsLoaded={registerExtraPools}
            onSelectPool={handleSelectPrimaryPool}
            onAddPoolTab={(pool) => handleAddPoolTab(pool)}
            onRunSlashCommand={(cmd) => {
              handleRunSlashCommand(cmd);
            }}
          />

          {/* View Switcher: Lưới (Dockview Tiling, default) | Bảng (Spatial Board) */}
          <div
            role="group"
            aria-label={t("Chế độ hiển thị", "View mode")}
            className="inline-flex h-8 shrink-0 items-center rounded-[var(--radius-control)] border border-border bg-surface-0 p-0.5 text-xs font-medium"
          >
            <button
              type="button"
              onClick={() => setViewMode("tiling")}
              aria-pressed={viewMode === "tiling"}
              className={`inline-flex h-7 items-center gap-1.5 rounded-[var(--radius-control)] px-2.5 transition ${
                viewMode === "tiling"
                  ? "bg-surface-3 text-accent"
                  : "text-zinc-400 hover:text-zinc-100"
              }`}
            >
              <LayoutGrid className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{tk("viewTiling")}</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode("board")}
              aria-pressed={viewMode === "board"}
              className={`inline-flex h-7 items-center gap-1.5 rounded-[var(--radius-control)] px-2.5 transition ${
                viewMode === "board"
                  ? "bg-surface-3 text-accent"
                  : "text-zinc-400 hover:text-zinc-100"
              }`}
            >
              <Workflow className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{tk("viewBoard")}</span>
            </button>
          </div>

          {/* Explicit Pane Layout Toggles (Bottom Trades & Right Order-Flow/Swap) in Lưới mode */}
          {viewMode === "tiling" && (
            <div
              role="group"
              aria-label={t("Bật/tắt bảng dữ liệu", "Toggle terminal panels")}
              className="inline-flex h-8 shrink-0 items-center gap-1"
            >
              <UiTooltip
                side="bottom"
                content={t(
                  "Bật/tắt bảng dưới · Giao dịch & Ví",
                  "Toggle Bottom Panel · Trades & Holders"
                )}
              >
                <button
                  type="button"
                  data-testid="toggle-bottom-pane"
                  onClick={() => dockHandleRef.current?.toggleBottomPanel()}
                  aria-pressed={dockPaneVisibility.bottom}
                  aria-label={t(
                    "Bật/tắt bảng dưới · Giao dịch & Ví",
                    "Toggle Bottom Panel · Trades & Holders"
                  )}
                  className={`inline-flex h-8 w-8 items-center justify-center rounded-[var(--radius-control)] border transition ${
                    dockPaneVisibility.bottom
                      ? "border-accent/40 bg-accent/15 text-accent"
                      : "border-border bg-surface-2 text-zinc-400 hover:border-border-focus hover:bg-surface-3 hover:text-zinc-100"
                  }`}
                >
                  <PanelBottom className="h-4 w-4" aria-hidden="true" />
                </button>
              </UiTooltip>

              <UiTooltip
                side="bottom"
                content={t(
                  "Bật/tắt bảng phải · Dòng lệnh & Swap",
                  "Toggle Right Panel · Order-Flow & Swap"
                )}
              >
                <button
                  type="button"
                  data-testid="toggle-stats-pane"
                  onClick={() => dockHandleRef.current?.toggleStatsPanel()}
                  aria-pressed={dockPaneVisibility.stats}
                  aria-label={t(
                    "Bật/tắt bảng phải · Dòng lệnh & Swap",
                    "Toggle Right Panel · Order-Flow & Swap"
                  )}
                  className={`inline-flex h-8 w-8 items-center justify-center rounded-[var(--radius-control)] border transition ${
                    dockPaneVisibility.stats
                      ? "border-accent/40 bg-accent/15 text-accent"
                      : "border-border bg-surface-2 text-zinc-400 hover:border-border-focus hover:bg-surface-3 hover:text-zinc-100"
                  }`}
                >
                  <PanelRight className="h-4 w-4" aria-hidden="true" />
                </button>
              </UiTooltip>
            </div>
          )}

          <WorkspacePopover
            open={workspaceOpen}
            onOpenChange={setWorkspaceOpen}
            activeWorkspaceName={
              activeWorkspaceName || t("Mặc định", "Default")
            }
            savedWorkspaces={savedWorkspaces}
            justSaved={justSavedWorkspace}
            onSaveWorkspace={handleSaveWorkspace}
            onLoadWorkspace={handleLoadWorkspace}
            onDeleteWorkspace={handleDeleteWorkspace}
            onRunPresetLayout={handleRunPresetLayout}
            onExportSnapshot={handleExportSnapshot}
          />

          {resolvingCoinSymbol && (
            <div className="hidden shrink-0 items-center gap-1.5 text-xs text-accent md:flex">
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              <span>{resolvingCoinSymbol}…</span>
            </div>
          )}
        </div>

        {/* Right: VI | EN | Wallet | Right AI Sidebar Toggle */}
        <div className="flex shrink-0 items-center gap-2">
          <div
            role="group"
            aria-label={t("Chọn ngôn ngữ", "Select language")}
            className="inline-flex h-8 items-center rounded-[var(--radius-control)] border border-border bg-surface-0 p-0.5 text-[11px] font-semibold"
          >
            <button
              type="button"
              onClick={() => setLocale("vi")}
              aria-pressed={locale === "vi"}
              className={`h-7 rounded-[var(--radius-control)] px-2 transition ${
                locale === "vi"
                  ? "bg-surface-3 text-accent"
                  : "text-zinc-400 hover:text-zinc-100"
              }`}
            >
              VI
            </button>
            <button
              type="button"
              onClick={() => setLocale("en")}
              aria-pressed={locale === "en"}
              className={`h-7 rounded-[var(--radius-control)] px-2 transition ${
                locale === "en"
                  ? "bg-surface-3 text-accent"
                  : "text-zinc-400 hover:text-zinc-100"
              }`}
            >
              EN
            </button>
          </div>

          <WalletConnectPopover
            wallet={wallet}
            open={walletOpen}
            onOpenChange={setWalletOpen}
            onWalletChange={setWallet}
            onSimulateWallet={handleRunPrompt}
            externalInspectAddress={externalInspectWallet}
          />

          <UiTooltip
            side="bottom"
            content={t("Bật/tắt Trợ lý AI", "Toggle AI Assistant")}
          >
            <button
              type="button"
              data-testid="toggle-ai-sidebar"
              onClick={() => setRightOpen(!rightOpen)}
              aria-pressed={rightOpen}
              aria-label={t("Bật/tắt Trợ lý AI", "Toggle AI Assistant")}
              className={`relative inline-flex h-8 items-center gap-1.5 rounded-[var(--radius-control)] border px-2.5 text-xs font-medium transition ${
                rightOpen
                  ? "border-accent/40 bg-accent/15 text-accent"
                  : "border-border bg-surface-2 text-zinc-200 hover:border-border-focus hover:bg-surface-3 hover:text-white"
              }`}
            >
              <Sparkles className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>AI</span>
              {aiRunning && (
                <span
                  aria-hidden="true"
                  className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-accent"
                />
              )}
            </button>
          </UiTooltip>
        </div>
      </header>

      {/* Dismissible <1280px Desktop-Recommended Banner */}
      {!viewportBannerDismissed && (
        <div
          role="status"
          className="hidden max-[1279px]:flex shrink-0 items-center justify-between gap-2 border-b border-border bg-surface-2 px-3 py-1.5 text-[11px] text-zinc-200"
        >
          <div className="flex min-w-0 items-center gap-2">
            <Monitor className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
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

      {/* Primary Workspace Stage + Collapsible Right Sidebar (Protected by ErrorBoundary) */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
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
          <main className="relative h-full min-w-0 flex-1 overflow-hidden bg-surface-0">
            {/* Keep DockviewWorkspace permanently mounted so switching Lưới <-> Bảng preserves tabs, inputs & cache */}
            <div
              className={viewMode === "tiling" ? "h-full w-full" : "hidden"}
              aria-hidden={viewMode !== "tiling"}
            >
              <DockviewWorkspace
                isVisible={viewMode === "tiling"}
                graph={graph}
                pools={pools}
                activePool={activePool}
                activePoolAddress={activePool?.address ?? activePoolAddress}
                initialLayoutJson={dockLayoutJson}
                focusNodeRequest={focusNodeRequest}
                onLayoutChange={setDockLayoutJson}
                onPaneVisibilityChange={setDockPaneVisibility}
                onOpenCoinPickerForNewTab={handleOpenCoinPickerForNewTab}
                onRunSlashCommand={(cmd) => {
                  handleRunSlashCommand(cmd);
                }}
                onOpenAiSidebar={handleOpenAiSidebarAndFocus}
                onUpdateNode={updateNode}
                onRemoveNode={removeNode}
                onBranchNode={handleBranchFromNode}
                onEvolveGenUi={handleEvolveGenUi}
                onRunPrompt={handleRunPrompt}
                onSelectNode={handleSelectNode}
                walletAddress={wallet?.address ?? null}
                walletProvider={
                  wallet?.mode === "connected" ? wallet.provider : null
                }
                onOpenWalletConnect={() => setWalletOpen(true)}
                isWatchlisted={isWatchlisted}
                onToggleWatchlist={handleToggleWatchlist}
                onSelectRelatedPool={handleSelectRelatedPool}
                onSelectMarketCoin={(sym) => {
                  void handleSelectMarketCoin(sym);
                }}
                onInspectWalletAddress={handleInspectWalletAddress}
                onHandleReady={(handle) => {
                  dockHandleRef.current = handle;
                }}
              />
            </div>

            {viewMode === "board" && (
              <div className="h-full w-full">
                <WhiteboardCanvas
                  graph={graph}
                  pools={pools}
                  selectedNodeId={selectedNodeId}
                  onSelectNode={handleSelectNode}
                  onChangeGraph={handleChangeGraph}
                  onDropPool={(pool, pos) => handleAddPoolTab(pool, pos)}
                  onBranchFromNode={handleBranchFromNode}
                  onRunPrompt={handleRunPrompt}
                  onToggleExpandNode={handleToggleExpandNode}
                  focusNodeRequest={focusNodeRequest}
                  onEvolveGenUi={handleEvolveGenUi}
                  walletAddress={wallet?.address ?? null}
                  walletProvider={
                    wallet?.mode === "connected" ? wallet.provider : null
                  }
                  onOpenWalletConnect={() => setWalletOpen(true)}
                  isWatchlisted={isWatchlisted}
                  onToggleWatchlist={handleToggleWatchlist}
                  onSelectRelatedPool={handleSelectRelatedPool}
                  onSelectMarketCoin={(sym) => {
                    void handleSelectMarketCoin(sym);
                  }}
                  onInspectWalletAddress={handleInspectWalletAddress}
                  onLoadDemoFlow={handleLoadDemoFlow}
                  onExportSnapshot={handleExportSnapshot}
                  onOpenInGrid={handleOpenNodeInGrid}
                />
              </div>
            )}
          </main>

          <RightSidebar
            open={rightOpen}
            activeTab={rightTab}
            onTabChange={setRightTab}
            onClose={() => setRightOpen(false)}
            graph={graph}
            activePoolAddress={activePool?.address ?? activePoolAddress}
            activePool={activePool}
            pools={pools}
            externalPrompt={externalPrompt}
            prefillPrompt={prefillPrompt}
            onPlanApplied={handlePlanApplied}
            onRunSlashCommand={handleRunSlashCommand}
            onRunningChange={setAiRunning}
            decisionLog={decisionLog}
            onSaveQuickTrade={handleSaveQuickTrade}
            onRemovePaperTrade={(id) =>
              persistDecisionLog(decisionLog.filter((e) => e.id !== id))
            }
            onClearPaperTrades={() => persistDecisionLog([])}
          />
        </WorkbenchErrorBoundary>
      </div>

      {/* Discreet 24px IDE Status Bar with CoinGecko API & Solana Attribution */}
      <footer className="flex h-6 shrink-0 items-center justify-between gap-3 border-t border-border bg-surface-1 px-3 text-[11px] text-zinc-400">
        <div className="flex min-w-0 items-center gap-2">
          <a
            href="https://www.coingecko.com/en/api"
            target="_blank"
            rel="noopener noreferrer"
            data-testid="workbench-coingecko-attribution"
            className="inline-flex items-center gap-1 text-zinc-300 transition hover:text-accent"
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
          <span>Solana Mainnet · Jupiter v6</span>
          <span aria-hidden="true" className="hidden text-zinc-700 md:inline">
            |
          </span>
          <span className="hidden md:inline">⌘K · / · ⌘S</span>
        </div>
      </footer>
    </div>
  );
}
