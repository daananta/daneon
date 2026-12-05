"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Bookmark,
  ExternalLink,
  Loader2,
  PanelRight,
} from "lucide-react";
import type { DecisionLogEntry, SolanaPool } from "@/lib/types";
import { useLanguage } from "@/lib/i18n";
import {
  deleteSavedWorkspace,
  loadSavedWorkspaces,
  upsertSavedWorkspace,
  type ParsedSlashCommand,
  type SavedWorkspace,
} from "@/lib/commands";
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
import { CoinPickerDropdown } from "./CoinPickerDropdown";
import {
  WorkspacePopover,
  type BuiltInWorkspacePreset,
} from "./WorkspacePopover";
import {
  RightInspectorSidebar,
  type RightSidebarTab,
  type WhiteboardPlanResponse,
} from "./RightInspectorSidebar";
import {
  WalletConnectPopover,
  type ConnectedWalletState,
} from "./WalletConnectPopover";

const WhiteboardCanvas = dynamic(
  () => import("@/whiteboard/WhiteboardCanvas").then((m) => m.WhiteboardCanvas),
  {
    ssr: false,
    loading: () => (
      <div className="flex h-full w-full flex-col items-center justify-center gap-2 bg-[#090a0f] text-xs text-zinc-500">
        <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
        <span>Đang khởi tạo không gian bảng trắng DaNeon...</span>
      </div>
    ),
  }
);

const DECISION_LOG_STORAGE_KEY = "daneon_decision_log_v1";
const WATCHLIST_STORAGE_KEY = "daneon_watchlist_v1";
const GRAPH_STORAGE_KEY = "daneon_whiteboard_graph_v2";

interface DaNeonWorkbenchProps {
  initialTierLabel: string;
}

function nextRootPosition(nodes: WhiteboardNodeItem[]): { x: number; y: number } {
  if (nodes.length === 0) return { x: 64, y: 56 };
  const hasLargeOrBranched = nodes.some(
    (n) => Boolean(n.expanded) || n.kind !== "pool-root"
  );
  if (!hasLargeOrBranched) {
    const col = nodes.length % 2;
    const row = Math.floor(nodes.length / 2);
    const candidate = { x: 64 + col * 384, y: 56 + row * 292 };
    const overlaps = nodes.some((n) => {
      const nx = n.position?.x ?? 64;
      const ny = n.position?.y ?? 56;
      const dim = getNodeDimensions(n);
      return (
        candidate.x < nx + dim.width + 24 &&
        candidate.x + 336 + 24 > nx &&
        candidate.y < ny + dim.height + 24 &&
        candidate.y + 258 + 24 > ny
      );
    });
    if (!overlaps) return candidate;
  }

  const maxRight = Math.max(
    ...nodes.map((n) => (n.position?.x ?? 64) + getNodeDimensions(n).width)
  );
  const topY = Math.min(...nodes.map((n) => n.position?.y ?? 56));
  return {
    x: maxRight + 64,
    y: Math.max(48, topY),
  };
}

export function DaNeonWorkbench({ initialTierLabel }: DaNeonWorkbenchProps) {
  const { locale, setLocale, t } = useLanguage();

  // Default 2-column workbench: Full-Width Spatial Whiteboard | Right AI Chat Sidebar (320px)
  const [rightOpen, setRightOpen] = useState(true);
  const [rightTab, setRightTab] = useState<RightSidebarTab>("ai");

  // Unified pool registry merged from CoinPickerDropdown presets, searches, screener, and watchlist
  const [poolRegistry, setPoolRegistry] = useState<Map<string, SolanaPool>>(
    () => new Map()
  );
  const [activePoolAddress, setActivePoolAddress] = useState<string>("");

  // Shared persisted Watchlist synced between CoinPickerDropdown & in-canvas Expanded Pool nodes
  const [watchlist, setWatchlist] = useState<SolanaPool[]>([]);

  // Connected / Watched Solana Mainnet Wallet state
  const [wallet, setWallet] = useState<ConnectedWalletState | null>(null);
  const [walletOpen, setWalletOpen] = useState(false);
  const [externalInspectWallet, setExternalInspectWallet] = useState<{
    address: string;
    seq: number;
  } | null>(null);
  const inspectWalletSeqRef = useRef(0);

  // Named Workspaces persisted in localStorage (⌘S)
  const [savedWorkspaces, setSavedWorkspaces] = useState<SavedWorkspace[]>([]);
  const [workspaceOpen, setWorkspaceOpen] = useState(false);
  const [activeWorkspaceName, setActiveWorkspaceName] = useState<string>("");
  const [justSavedWorkspace, setJustSavedWorkspace] = useState(false);

  // Unified Spatial Whiteboard DAG state (hydrates saved graph or boots 1 compact Chart Card once pools load)
  const [graph, setGraph] = useState<WhiteboardGraphState>({
    nodes: [],
    edges: [],
  });
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [focusNodeRequest, setFocusNodeRequest] = useState<{
    nodeId: string;
    seq: number;
  } | null>(null);
  const focusSeqRef = useRef(0);
  const hasBootstrappedRootRef = useRef(false);
  const graphStorageReadyRef = useRef(false);
  const primaryPoolRef = useRef<SolanaPool | null>(null);
  const fallbackPoolRef = useRef<SolanaPool | null>(null);
  const bootstrapFallbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [resolvingCoinSymbol, setResolvingCoinSymbol] = useState<string | null>(
    null
  );

  // Bottom AI Chat Dock coordination
  const [lastPrompt, setLastPrompt] = useState<string>("");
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

  // Saved Paper Trades persisted in localStorage
  const [decisionLog, setDecisionLog] = useState<DecisionLogEntry[]>([]);
  const [justSavedTrade, setJustSavedTrade] = useState(false);

  const triggerFocusNode = useCallback((nodeId: string) => {
    focusSeqRef.current += 1;
    setFocusNodeRequest({ nodeId, seq: focusSeqRef.current });
  }, []);

  // Hydrate saved whiteboard graph, decision log & watchlist asynchronously after mount (SSR-safe)
  useEffect(() => {
    let cancelled = false;
    void Promise.resolve().then(() => {
      if (cancelled) return;
      try {
        const rawGraph = localStorage.getItem(GRAPH_STORAGE_KEY);
        if (rawGraph) {
          const parsed = JSON.parse(rawGraph) as Partial<WhiteboardGraphState>;
          if (
            Array.isArray(parsed?.nodes) &&
            parsed.nodes.length > 0 &&
            Array.isArray(parsed?.edges) &&
            !cancelled
          ) {
            hasBootstrappedRootRef.current = true;
            const restored: WhiteboardGraphState = {
              nodes: parsed.nodes,
              edges: parsed.edges,
            };
            setGraph(restored);
            const firstPoolAddr = restored.nodes.find((n) => n.poolAddress)?.poolAddress;
            if (firstPoolAddr) setActivePoolAddress(firstPoolAddr);
          }
        }
      } catch {
        // Ignore corrupt saved graph
      } finally {
        graphStorageReadyRef.current = true;
      }

      // If pools already loaded before storage check finished and no saved graph existed, boot Classic Expanded SOL/USDC Terminal now
      if (!cancelled && !hasBootstrappedRootRef.current && primaryPoolRef.current) {
        const primary = primaryPoolRef.current;
        hasBootstrappedRootRef.current = true;
        setActivePoolAddress(primary.address);
        setGraph((prev) => {
          if (prev.nodes.length > 0) return prev;
          return {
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
          };
        });
        focusSeqRef.current += 1;
        setFocusNodeRequest({ nodeId: "node_pool_root", seq: focusSeqRef.current });
      }

      const storedWorkspaces = loadSavedWorkspaces();
      if (!cancelled && storedWorkspaces.length > 0) {
        setSavedWorkspaces(storedWorkspaces);
      }

      try {
        const rawLog = localStorage.getItem(DECISION_LOG_STORAGE_KEY);
        if (rawLog) {
          const parsed = JSON.parse(rawLog);
          if (Array.isArray(parsed) && !cancelled) setDecisionLog(parsed);
        }
      } catch {
        // Ignore storage errors
      }
      try {
        const rawWatch = localStorage.getItem(WATCHLIST_STORAGE_KEY);
        if (rawWatch) {
          const parsed = JSON.parse(rawWatch);
          if (Array.isArray(parsed) && !cancelled) {
            const valid = parsed.filter(
              (item): item is SolanaPool =>
                Boolean(
                  item &&
                    typeof item.address === "string" &&
                    typeof item.baseSymbol === "string"
                )
            );
            setWatchlist(valid);
            if (valid.length > 0) {
              setPoolRegistry((prev) => {
                const next = new Map(prev);
                for (const p of valid) {
                  if (!next.has(p.address)) next.set(p.address, p);
                }
                return next;
              });
            }
          }
        }
      } catch {
        // Ignore storage errors
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Auto-persist non-empty whiteboard graph to localStorage
  useEffect(() => {
    if (!graphStorageReadyRef.current) return;
    if (graph.nodes.length === 0) return;
    try {
      localStorage.setItem(GRAPH_STORAGE_KEY, JSON.stringify(graph));
    } catch {
      // Ignore quota errors
    }
  }, [graph]);

  const persistDecisionLog = useCallback((next: DecisionLogEntry[]) => {
    setDecisionLog(next);
    try {
      localStorage.setItem(DECISION_LOG_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore quota errors
    }
  }, []);

  const handleToggleWatchlist = useCallback((pool: SolanaPool) => {
    setWatchlist((prev) => {
      const exists = prev.some((p) => p.address === pool.address);
      const next = exists
        ? prev.filter((p) => p.address !== pool.address)
        : [pool, ...prev];
      try {
        localStorage.setItem(WATCHLIST_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Ignore quota errors
      }
      return next;
    });
  }, []);

  const handleRefreshWatchlistPrices = useCallback((freshPools: SolanaPool[]) => {
    if (freshPools.length === 0) return;
    setWatchlist((prev) => {
      if (prev.length === 0) return prev;
      let changed = false;
      const byAddr = new Map(freshPools.map((p) => [p.address, p]));
      const updated = prev.map((item) => {
        const fresh = byAddr.get(item.address);
        if (fresh) {
          changed = true;
          return fresh;
        }
        return item;
      });
      if (changed) {
        try {
          localStorage.setItem(WATCHLIST_STORAGE_KEY, JSON.stringify(updated));
        } catch {
          // Ignore
        }
        return updated;
      }
      return prev;
    });
  }, []);

  const pools = useMemo(() => Array.from(poolRegistry.values()), [poolRegistry]);

  // Clean up any pending fallback bootstrap timer on unmount
  useEffect(() => {
    return () => {
      if (bootstrapFallbackTimerRef.current) {
        clearTimeout(bootstrapFallbackTimerRef.current);
      }
    };
  }, []);

  // Global Cmd+S / Ctrl+S shortcut opens Workspace quick-save popover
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

  // Initial load: deterministically boot Classic Expanded SOL / USDC Pro Terminal
  const bootstrapStarterCard = useCallback(
    (pool: SolanaPool) => {
      if (hasBootstrappedRootRef.current) return;
      hasBootstrappedRootRef.current = true;
      if (bootstrapFallbackTimerRef.current) {
        clearTimeout(bootstrapFallbackTimerRef.current);
        bootstrapFallbackTimerRef.current = null;
      }
      setActivePoolAddress(pool.address);
      setGraph((prev) => {
        if (prev.nodes.length > 0) return prev;
        const starterCard: WhiteboardNodeItem = {
          id: "node_pool_root",
          kind: "pool-root",
          title: `${pool.baseSymbol} / ${pool.quoteSymbol}`,
          poolAddress: pool.address,
          collapsed: false,
          expanded: true,
          params: { ...DEFAULT_NODE_PARAMS },
          position: { x: 40, y: 40 },
        };
        return { nodes: [starterCard], edges: [] };
      });
      triggerFocusNode("node_pool_root");
    },
    [triggerFocusNode]
  );

  const handlePoolsLoaded = useCallback(
    (loaded: SolanaPool[]) => {
      if (loaded.length === 0) return;

      setPoolRegistry((prev) => {
        const next = new Map(prev);
        for (const p of loaded) {
          next.set(p.address, p);
        }
        return next;
      });

      if (!fallbackPoolRef.current) {
        fallbackPoolRef.current = loaded[0];
      }

      const solUsdc = loaded.find(
        (p) =>
          p.baseSymbol.toUpperCase() === "SOL" &&
          p.quoteSymbol.toUpperCase() === "USDC"
      );

      if (solUsdc) {
        primaryPoolRef.current = solUsdc;
        if (graphStorageReadyRef.current && !hasBootstrappedRootRef.current) {
          bootstrapStarterCard(solUsdc);
          return;
        }
      } else if (!hasBootstrappedRootRef.current && !bootstrapFallbackTimerRef.current) {
        // Only fall back to a non-SOL/USDC pool if top-solana somehow fails to return SOL/USDC within 1.5s
        bootstrapFallbackTimerRef.current = setTimeout(() => {
          bootstrapFallbackTimerRef.current = null;
          if (
            graphStorageReadyRef.current &&
            !hasBootstrappedRootRef.current &&
            fallbackPoolRef.current
          ) {
            primaryPoolRef.current = fallbackPoolRef.current;
            bootstrapStarterCard(fallbackPoolRef.current);
          }
        }, 1500);
      }

      if (hasBootstrappedRootRef.current) {
        setActivePoolAddress((prevAddr) => prevAddr || loaded[0].address);
      }
    },
    [bootstrapStarterCard]
  );

  const selectedNode = useMemo(
    () => graph.nodes.find((n) => n.id === selectedNodeId) ?? null,
    [graph.nodes, selectedNodeId]
  );

  const activePool = useMemo(() => {
    const targetAddr = selectedNode?.poolAddress || activePoolAddress;
    if (targetAddr && poolRegistry.has(targetAddr)) {
      return poolRegistry.get(targetAddr) ?? null;
    }
    return pools[0] ?? null;
  }, [selectedNode?.poolAddress, activePoolAddress, poolRegistry, pools]);

  const isWatchlisted = useCallback(
    (poolAddress: string) => watchlist.some((p) => p.address === poolAddress),
    [watchlist]
  );

  // Native in-canvas expand/collapse toggle for pool-root (1140×700) & genui-app (1040×680)
  const handleToggleExpandNode = useCallback(
    (nodeId: string) => {
      const currentTarget = graph.nodes.find((n) => n.id === nodeId);
      if (!currentTarget) return;
      const nextExpanded = !currentTarget.expanded;
      const targetPoolAddr = currentTarget.poolAddress || "";

      setGraph((prev) => {
        const updated: WhiteboardGraphState = {
          ...prev,
          nodes: prev.nodes.map((node) =>
            node.id === nodeId
              ? { ...node, expanded: nextExpanded, collapsed: false }
              : node
          ),
        };
        return applyDagreLayout(updated, "LR");
      });

      setSelectedNodeId(nodeId);
      if (targetPoolAddr) {
        setActivePoolAddress(targetPoolAddr);
      }
      if (nextExpanded) {
        setRightOpen(false);
        triggerFocusNode(nodeId);
      }
    },
    [graph.nodes, triggerFocusNode]
  );

  // Ensure a pool-root Chart Card exists on the Whiteboard for a pool (used by Sidebar click & in-canvas terminal tabs)
  const focusOrSpawnPoolCard = useCallback(
    (pool: SolanaPool, opts?: { expand?: boolean }) => {
      setPoolRegistry((prev) => {
        const next = new Map(prev);
        next.set(pool.address, pool);
        return next;
      });
      setActivePoolAddress(pool.address);

      const existing = graph.nodes.find(
        (n) => n.kind === "pool-root" && n.poolAddress === pool.address
      );
      if (existing) {
        if (opts?.expand && !existing.expanded) {
          setGraph((prev) =>
            applyDagreLayout(
              {
                ...prev,
                nodes: prev.nodes.map((n) =>
                  n.id === existing.id
                    ? { ...n, expanded: true, collapsed: false }
                    : n
                ),
              },
              "LR"
            )
          );
          setRightOpen(false);
        }
        setSelectedNodeId(existing.id);
        triggerFocusNode(existing.id);
        return;
      }

      const newId = createUniqueNodeId(
        "node_pool",
        graph.nodes.map((n) => n.id)
      );
      const shouldExpand = Boolean(opts?.expand);
      setGraph((prev) => {
        if (prev.nodes.some((n) => n.id === newId)) return prev;
        const newNode: WhiteboardNodeItem = {
          id: newId,
          kind: "pool-root",
          title: `${pool.baseSymbol} / ${pool.quoteSymbol}`,
          poolAddress: pool.address,
          collapsed: false,
          expanded: shouldExpand,
          params: { ...DEFAULT_NODE_PARAMS },
          position: nextRootPosition(prev.nodes),
        };
        const nextGraph: WhiteboardGraphState = {
          nodes: [...prev.nodes, newNode],
          edges: prev.edges,
        };
        return shouldExpand ? applyDagreLayout(nextGraph, "LR") : nextGraph;
      });

      setSelectedNodeId(newId);
      if (shouldExpand) {
        setRightOpen(false);
      }
      triggerFocusNode(newId);
    },
    [graph.nodes, triggerFocusNode]
  );

  // Open/focus related pool card directly on canvas from expanded Terminal -> Pools & Markets tab
  const handleSelectRelatedPool = useCallback(
    (poolAddress: string, name?: string) => {
      const trimmed = poolAddress.trim();
      if (!trimmed) return;
      const existingPool = poolRegistry.get(trimmed);
      if (existingPool) {
        focusOrSpawnPoolCard(existingPool, { expand: true });
        return;
      }

      setActivePoolAddress(trimmed);
      const existingNode = graph.nodes.find(
        (n) => n.kind === "pool-root" && n.poolAddress === trimmed
      );
      if (existingNode) {
        if (!existingNode.expanded) {
          setGraph((prev) =>
            applyDagreLayout(
              {
                ...prev,
                nodes: prev.nodes.map((n) =>
                  n.id === existingNode.id
                    ? { ...n, expanded: true, collapsed: false }
                    : n
                ),
              },
              "LR"
            )
          );
        }
        setSelectedNodeId(existingNode.id);
        setRightOpen(false);
        triggerFocusNode(existingNode.id);
        return;
      }

      const newId = createUniqueNodeId(
        "node_pool",
        graph.nodes.map((n) => n.id)
      );
      const fallbackTitle =
        name && name.trim().length > 0
          ? name.trim()
          : t("Biểu đồ Pool Solana", "Solana Pool Chart");
      setGraph((prev) => {
        if (prev.nodes.some((n) => n.id === newId)) return prev;
        const newNode: WhiteboardNodeItem = {
          id: newId,
          kind: "pool-root",
          title: fallbackTitle,
          poolAddress: trimmed,
          collapsed: false,
          expanded: true,
          params: { ...DEFAULT_NODE_PARAMS },
          position: nextRootPosition(prev.nodes),
        };
        return applyDagreLayout(
          {
            nodes: [...prev.nodes, newNode],
            edges: prev.edges,
          },
          "LR"
        );
      });
      setSelectedNodeId(newId);
      setRightOpen(false);
      triggerFocusNode(newId);
    },
    [poolRegistry, graph.nodes, focusOrSpawnPoolCard, triggerFocusNode, t]
  );

  // Resolve clicked coin from Solana Screener tab -> spawn/focus an expanded Chart Card on canvas
  const handleSelectMarketCoin = useCallback(
    async (symbol: string) => {
      const clean = symbol.trim();
      if (!clean) return;
      setResolvingCoinSymbol(clean);
      try {
        const res = await fetch(
          `/api/terminal/markets?resolveSymbol=${encodeURIComponent(clean)}`
        );
        if (!res.ok) return;
        const data = (await res.json()) as { resolvedPool?: SolanaPool | null };
        if (data.resolvedPool?.address) {
          focusOrSpawnPoolCard(data.resolvedPool, { expand: true });
        }
      } catch {
        // Ignore transient error
      } finally {
        setResolvingCoinSymbol(null);
      }
    },
    [focusOrSpawnPoolCard]
  );

  // Click a node on the Whiteboard -> select it cleanly without ripping away from AI Chat or opening over expanded 1280×680 nodes
  const handleSelectNode = useCallback(
    (nodeId: string | null) => {
      setSelectedNodeId(nodeId);
      if (!nodeId) return;
      const target = graph.nodes.find((n) => n.id === nodeId);
      if (target?.poolAddress) {
        setActivePoolAddress(target.poolAddress);
      }
    },
    [graph.nodes]
  );

  // Dragging a pool onto Canvas (or clicking '+' in Sidebar) spawns a new Chart Card at drop coordinates
  const handleDropPool = useCallback(
    (pool: SolanaPool, position?: { x: number; y: number }) => {
      setPoolRegistry((prev) => {
        const next = new Map(prev);
        next.set(pool.address, pool);
        return next;
      });
      setActivePoolAddress(pool.address);

      const spawnedId = createUniqueNodeId(
        "node_pool",
        graph.nodes.map((n) => n.id)
      );
      setGraph((prev) => {
        if (prev.nodes.some((n) => n.id === spawnedId)) return prev;
        const newNode: WhiteboardNodeItem = {
          id: spawnedId,
          kind: "pool-root",
          title: `${pool.baseSymbol} / ${pool.quoteSymbol}`,
          poolAddress: pool.address,
          collapsed: false,
          params: { ...DEFAULT_NODE_PARAMS },
          position: position ?? nextRootPosition(prev.nodes),
        };
        return {
          nodes: [...prev.nodes, newNode],
          edges: prev.edges,
        };
      });

      setSelectedNodeId(spawnedId);
      if (!position) {
        triggerFocusNode(spawnedId);
      }
    },
    [graph.nodes, triggerFocusNode]
  );

  // Branch What-If scenario from any existing node
  const handleBranchFromNode = useCallback(
    (sourceNodeId: string) => {
      const sourceNode = graph.nodes.find((n) => n.id === sourceNodeId);
      if (!sourceNode) return;

      const existingIds = graph.nodes.map((n) => n.id);
      const existingEdgeIds = graph.edges.map((e) => e.id);
      const branchNum =
        graph.nodes.filter((n) => Boolean(n.branchLabel)).length + 1;
      const branchTag = `What-If ${String.fromCharCode(64 + ((branchNum - 1) % 26) + 1)}`;

      let nextKind: WhiteboardNodeKind = sourceNode.kind;
      let nextParams: WhiteboardNodeParams = { ...sourceNode.params };
      let nextTitle = `${sourceNode.title} (${branchTag})`;
      let edgeLabel = branchTag;
      let parentId = sourceNode.id;

      if (sourceNode.kind === "pool-root") {
        const hasClmm = graph.edges.some(
          (e) =>
            e.source === sourceNode.id &&
            graph.nodes.find((n) => n.id === e.target)?.kind ===
              "clmm-monte-carlo"
        );
        nextKind = hasClmm ? "safety-xray" : "clmm-monte-carlo";
        nextTitle =
          nextKind === "safety-xray"
            ? t("Quét rủi ro On-Chain", "On-Chain Safety X-Ray")
            : t("Mô phỏng CLMM Monte Carlo", "CLMM Monte Carlo Lab");
        edgeLabel =
          nextKind === "safety-xray"
            ? t("Quét bảo mật", "Safety Audit")
            : t("Nhánh LP", "LP Branch");
      } else {
        const incoming = graph.edges.find((e) => e.target === sourceNode.id);
        if (incoming) parentId = incoming.source;

        if (sourceNode.kind === "clmm-monte-carlo") {
          const isTight =
            sourceNode.params.rangeMaxPct - sourceNode.params.rangeMinPct <= 30;
          nextParams = {
            ...sourceNode.params,
            rangeMinPct: isTight ? -25 : -10,
            rangeMaxPct: isTight ? 35 : 12,
          };
          nextTitle = isTight
            ? t("LP Phòng thủ biên rộng", "Wide Defensive LP")
            : t("LP APR cao biên hẹp", "Tight High-APR LP");
          edgeLabel = isTight
            ? t("Rộng [-25/+35%]", "Wide [-25/+35%]")
            : t("Hẹp [-10/+12%]", "Tight [-10/+12%]");
        } else if (sourceNode.kind === "stress-hedge") {
          nextParams = {
            ...sourceNode.params,
            shockPct: Math.max(-45, sourceNode.params.shockPct - 10),
            hedgeShiftPct: Math.min(60, sourceNode.params.hedgeShiftPct + 15),
          };
          nextTitle = t("Phòng vệ sập mạnh", "Severe Crash Hedge");
          edgeLabel = `${nextParams.shockPct}% ${t("Sốc", "Shock")}`;
        } else if (sourceNode.kind === "rwa-basket") {
          nextParams = {
            ...sourceNode.params,
            goldWeightPct: Math.min(60, sourceNode.params.goldWeightPct + 10),
            usdcWeightPct: Math.min(40, sourceNode.params.usdcWeightPct + 5),
          };
          nextTitle = t("Tăng tỷ trọng Vàng", "Defensive Gold Tilt");
          edgeLabel = `PAXG ${nextParams.goldWeightPct}%`;
        } else if (sourceNode.kind === "jupiter-routing") {
          nextParams = {
            ...sourceNode.params,
            capitalUsd: Math.min(50000, sourceNode.params.capitalUsd * 2),
          };
          nextTitle = `${t("Lệnh cá voi", "Whale Fill")} ($${nextParams.capitalUsd.toLocaleString("en-US")})`;
          edgeLabel = t("Gấp 2x vốn", "2x Size");
        }
      }

      const createdId = createUniqueNodeId(
        NODE_KIND_META[nextKind].idPrefix,
        existingIds
      );
      const edgeId = createUniqueNodeId("edge_branch", existingEdgeIds);

      const branchNode: WhiteboardNodeItem = {
        id: createdId,
        kind: nextKind,
        title: nextTitle,
        branchLabel: branchTag,
        poolAddress: sourceNode.poolAddress,
        collapsed: false,
        params: nextParams,
        ...(sourceNode.customCalc ? { customCalc: { ...sourceNode.customCalc } } : {}),
        ...(sourceNode.genUiApp ? { genUiApp: sourceNode.genUiApp } : {}),
        ...(sourceNode.genUiValues ? { genUiValues: { ...sourceNode.genUiValues } } : {}),
      };

      setGraph((prev) => {
        if (prev.nodes.some((n) => n.id === createdId)) return prev;
        const nextGraph: WhiteboardGraphState = {
          nodes: [...prev.nodes, branchNode],
          edges: [
            ...prev.edges,
            {
              id: edgeId,
              source: parentId,
              target: createdId,
              label: edgeLabel,
            },
          ],
        };
        return applyDagreLayout(nextGraph, "LR");
      });

      setSelectedNodeId(createdId);
      setRightOpen(true);
      setRightTab("inspector");
    },
    [graph.nodes, graph.edges, t]
  );

  // Immediate live param update from Inspector sliders
  const handleUpdateNodeParams = useCallback(
    (nodeId: string, patch: Partial<WhiteboardNodeParams>) => {
      setGraph((prev) => ({
        ...prev,
        nodes: prev.nodes.map((node) =>
          node.id === nodeId
            ? { ...node, params: { ...node.params, ...patch } }
            : node
        ),
      }));
    },
    []
  );

  // Immediate live custom-calc slider update syncing Inspector <-> Whiteboard card
  const handleUpdateCustomCalc = useCallback(
    (
      nodeId: string,
      values: Partial<Record<"varA" | "varB" | "varC", number>>
    ) => {
      setGraph((prev) => ({
        ...prev,
        nodes: prev.nodes.map((node) =>
          node.id === nodeId && node.customCalc
            ? {
                ...node,
                customCalc: {
                  ...node.customCalc,
                  values: { ...(node.customCalc.values ?? {}), ...values },
                },
              }
            : node
        ),
      }));
    },
    []
  );

  // Immediate live genui-app input update syncing Inspector / Maximized / Whiteboard card
  const handleUpdateGenUiValue = useCallback(
    (nodeId: string, key: string, value: number) => {
      setGraph((prev) => ({
        ...prev,
        nodes: prev.nodes.map((node) =>
          node.id === nodeId
            ? {
                ...node,
                genUiValues: { ...(node.genUiValues ?? {}), [key]: value },
              }
            : node
        ),
      }));
    },
    []
  );

  const handleResetGenUiValues = useCallback((nodeId: string) => {
    setGraph((prev) => ({
      ...prev,
      nodes: prev.nodes.map((node) =>
        node.id === nodeId ? { ...node, genUiValues: {} } : node
      ),
    }));
  }, []);

  // Sync manual canvas edits (drag, collapse, delete, Reset -> restore Classic Expanded SOL/USDC Terminal)
  const handleChangeGraph = useCallback(
    (next: WhiteboardGraphState) => {
      if (next.nodes.length === 0) {
        try {
          localStorage.removeItem(GRAPH_STORAGE_KEY);
        } catch {
          // Ignore storage errors
        }
        setSelectedNodeId(null);
        setActiveWorkspaceName("");

        const primary = primaryPoolRef.current;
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
          triggerFocusNode("node_pool_root");
        } else {
          setGraph(next);
        }
        return;
      }

      setGraph(next);
    },
    [triggerFocusNode]
  );

  // Inspect any Top-3 Whale wallet address clicked from Cross-Tab Intelligence
  const handleInspectWalletAddress = useCallback((address: string) => {
    const clean = address.trim();
    if (!clean) return;
    inspectWalletSeqRef.current += 1;
    setExternalInspectWallet({ address: clean, seq: inspectWalletSeqRef.current });
  }, []);

  // Named Workspace Save / Load / Delete (⌘S)
  const handleSaveWorkspace = useCallback(
    (rawName: string) => {
      const cleanName = rawName.trim() || "Workspace";
      const updated = upsertSavedWorkspace(cleanName, graph, activePoolAddress);
      setSavedWorkspaces(updated);
      setActiveWorkspaceName(cleanName);
      setJustSavedWorkspace(true);
      setTimeout(() => setJustSavedWorkspace(false), 1800);
    },
    [graph, activePoolAddress]
  );

  const handleLoadWorkspace = useCallback(
    (ws: SavedWorkspace) => {
      setGraph(ws.graph);
      setActiveWorkspaceName(ws.name);
      if (ws.activePoolAddress) {
        setActivePoolAddress(ws.activePoolAddress);
      }
      const focusTarget =
        ws.graph.nodes.find((n) => n.expanded && !n.collapsed) ?? ws.graph.nodes[0];
      if (focusTarget) {
        setSelectedNodeId(focusTarget.id);
        triggerFocusNode(focusTarget.id);
      }
    },
    [triggerFocusNode]
  );

  const handleDeleteWorkspace = useCallback((id: string) => {
    const updated = deleteSavedWorkspace(id);
    setSavedWorkspaces(updated);
  }, []);

  // Zero-latency (<20ms) instant executor for "/" slash commands & natural compare/whale fast-paths
  const handleRunSlashCommand = useCallback(
    (cmd: ParsedSlashCommand): string => {
      if (cmd.kind === "reset") {
        setActiveWorkspaceName("");
        handleChangeGraph({ nodes: [], edges: [] });
        return t(
          "Đã đặt lại bảng về SOL/USDC mặc định.",
          "Reset whiteboard to Classic SOL/USDC Terminal."
        );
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
        const match =
          savedWorkspaces.find((w) => w.name.toLowerCase() === query) ??
          savedWorkspaces.find((w) => w.name.toLowerCase().includes(query));
        if (match) {
          handleLoadWorkspace(match);
          return t(
            `Đã mở workspace "${match.name}" (${match.nodeCount} nút).`,
            `Loaded workspace "${match.name}" (${match.nodeCount} nodes).`
          );
        }
        return t(
          `Không tìm thấy workspace "${cmd.name}".`,
          `Workspace "${cmd.name}" not found.`
        );
      }

      if (cmd.kind === "compare") {
        const newId = createUniqueNodeId(
          "node_compare",
          graph.nodes.map((n) => n.id)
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
          poolAddress: activePool?.address || activePoolAddress || pools[0]?.address || "",
          collapsed: false,
          expanded: true,
          params: { ...DEFAULT_NODE_PARAMS },
          compareConfig: {
            ...(cmd.symbols.length > 0 ? { symbols: cmd.symbols } : {}),
            ...(cmd.preset ? { preset: cmd.preset } : {}),
            title,
          },
        };

        setGraph((prev) => {
          if (prev.nodes.some((n) => n.id === newId)) return prev;
          return applyDagreLayout(
            {
              nodes: [...prev.nodes, compareNode],
              edges: prev.edges,
            },
            "LR"
          );
        });
        setSelectedNodeId(newId);
        triggerFocusNode(newId);
        return t(`Đã mở ngay "${title}".`, `Mounted "${title}" live.`);
      }

      // cmd.kind === "whale"
      const rawSym = cmd.symbol.trim().toUpperCase();
      const normalizedSym =
        rawSym === "ETH" ? "WETH" : rawSym === "BTC" ? "CBBTC" : rawSym;
      const matchedPool = normalizedSym
        ? (pools.find((p) => p.baseSymbol.toUpperCase() === normalizedSym) ??
          pools.find((p) => p.baseSymbol.toUpperCase().includes(normalizedSym)) ??
          null)
        : activePool;
      const targetSym = rawSym || matchedPool?.baseSymbol || "SOL";
      const newId = createUniqueNodeId(
        "node_whale",
        graph.nodes.map((n) => n.id)
      );
      const title = `${t("Cá voi & Nến đột biến", "Whales & Spikes")} · ${targetSym}`;

      const whaleNode: WhiteboardNodeItem = {
        id: newId,
        kind: "whale-catalyst",
        title,
        poolAddress: matchedPool?.address || (rawSym ? "" : activePoolAddress) || "",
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
        if (prev.nodes.some((n) => n.id === newId)) return prev;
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
          {
            nodes: [...prev.nodes, whaleNode],
            edges: nextEdges,
          },
          "LR"
        );
      });
      setSelectedNodeId(newId);
      if (matchedPool?.address) {
        setActivePoolAddress(matchedPool.address);
      }
      triggerFocusNode(newId);
      return t(
        `Đã mở phân tích Cá voi & Nến đột biến cho ${targetSym}.`,
        `Opened Whale Accumulators & Candle Spikes for ${targetSym}.`
      );
    },
    [
      handleChangeGraph,
      handleSaveWorkspace,
      handleLoadWorkspace,
      savedWorkspaces,
      graph.nodes,
      activePool,
      activePoolAddress,
      pools,
      triggerFocusNode,
      t,
    ]
  );

  const handleRunPresetLayout = useCallback(
    (preset: BuiltInWorkspacePreset) => {
      if (preset === "sol-terminal") {
        handleRunSlashCommand({ kind: "reset" });
        return;
      }
      if (preset === "ai-meme-3") {
        handleRunSlashCommand({ kind: "compare", symbols: [], preset: "ai-meme" });
        return;
      }
      handleRunSlashCommand({ kind: "whale", symbol: "SOL" });
    },
    [handleRunSlashCommand]
  );

  // Demo Flows, Wallet Simulate & Whiteboard actions trigger the Right AI Chat Sidebar live
  const handleRunPrompt = useCallback((prompt: string) => {
    const trimmed = prompt.trim();
    if (!trimmed) return;
    setRightOpen(true);
    setRightTab("ai");
    externalPromptSeqRef.current += 1;
    setExternalPrompt({ id: externalPromptSeqRef.current, text: trimmed });
  }, []);

  // 1-Click Judge Demo Flows from WhiteboardCanvas top-left toolbar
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

      // multi-compare: spawn cbBTC (or 2nd distinct top pool) alongside SOL/USDC, then compare Tight vs Wide LP
      const secondaryPool =
        pools.find((p) => p.baseSymbol.toUpperCase().includes("CBBTC")) ??
        pools.find(
          (p) =>
            p.address !== activePoolAddress &&
            p.baseSymbol.toUpperCase() !== "SOL" &&
            p.baseSymbol.toUpperCase() !== "WSOL"
        );
      if (secondaryPool) {
        focusOrSpawnPoolCard(secondaryPool, { expand: false });
      }
      handleRunPrompt(
        locale === "vi"
          ? "So sánh tách 2 nhánh What-If Tight LP vs Wide LP cho SOL với vốn $10,000"
          : "Compare 2 parallel What-If branches: Tight LP vs Wide LP for SOL with $10,000 capital"
      );
    },
    [locale, pools, activePoolAddress, focusOrSpawnPoolCard, handleRunPrompt]
  );

  // Export clean timestamped Whiteboard + Google A2UI v1.0 Snapshot JSON
  const handleExportSnapshot = useCallback(() => {
    const exportedAt = new Date().toISOString();
    const a2uiMessages = buildA2uiGraphMessages(graph, false);
    const snapshot = {
      exportedAt,
      activePoolAddress,
      graph,
      a2uiMessages,
    };
    const blob = new Blob([JSON.stringify(snapshot, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `daneon-whiteboard-snapshot-${exportedAt.slice(0, 19).replace(/[:T]/g, "-")}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, [graph, activePoolAddress]);

  // "Nâng cấp AI" inside expanded GenUI canvas node opens Right AI Chat & prefills composer
  const handleEvolveGenUi = useCallback(
    (nodeId: string) => {
      setSelectedNodeId(nodeId);
      setRightOpen(true);
      setRightTab("ai");
      prefillPromptSeqRef.current += 1;
      setPrefillPrompt({
        id: prefillPromptSeqRef.current,
        text: t("Chỉnh sửa ứng dụng AI hiện tại: ", "Update current AI Micro-App: "),
      });
    },
    [t]
  );

  // Planner result applied from Right AI Chat Sidebar
  const handlePlanApplied = useCallback(
    (result: WhiteboardPlanResponse, prompt: string) => {
      setLastPrompt(prompt);

      const trimmedFilter =
        typeof result.filterQuery === "string" ? result.filterQuery.trim() : "";

      const fallbackAddr = activePoolAddress || pools[0]?.address || "";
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

      setSelectedNodeId(newestId);

      const newestNode = newestId
        ? hydratedNodes.find((n) => n.id === newestId) ?? null
        : null;
      const targetPoolAddr =
        newestNode?.poolAddress || hydratedNodes[0]?.poolAddress || "";
      if (targetPoolAddr) {
        setActivePoolAddress(targetPoolAddr);
      }

      if (
        targetPoolAddr &&
        !poolRegistry.has(targetPoolAddr) &&
        trimmedFilter.length > 0
      ) {
        const presetParam = result.suggestedPreset ?? "top-solana";
        fetch(
          `/api/pools?q=${encodeURIComponent(trimmedFilter)}&preset=${encodeURIComponent(presetParam)}`
        )
          .then((res) => (res.ok ? res.json() : null))
          .then((data) => {
            if (data && Array.isArray(data.pools) && data.pools.length > 0) {
              handlePoolsLoaded(data.pools as SolanaPool[]);
            }
          })
          .catch(() => {
            // Ignore transient hydration error
          });
      }
    },
    [activePoolAddress, pools, poolRegistry, handlePoolsLoaded]
  );

  // Save Paper Trade from Inspector footer
  const handleSavePaperTrade = useCallback(
    (node: WhiteboardNodeItem, pool: SolanaPool, estFeeApr: number) => {
      const spot = pool.priceUsd > 0 ? pool.priceUsd : 1;
      const entry: DecisionLogEntry = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        createdAt: new Date().toISOString(),
        prompt: lastPrompt || node.title,
        labMode: node.kind,
        poolAddress: pool.address,
        poolName: pool.name,
        dexName: pool.dexName,
        entryPriceUsd: spot,
        capitalUsd: node.params.capitalUsd,
        rangeMinPrice: spot * (1 + node.params.rangeMinPct / 100),
        rangeMaxPrice: spot * (1 + node.params.rangeMaxPct / 100),
        estFeeApr,
        shockPct: node.params.shockPct,
        hedgeShiftPct: node.params.hedgeShiftPct,
        geckoTerminalUrl: pool.geckoTerminalUrl,
        jupiterSwapUrl: pool.jupiterSwapUrl,
      };
      persistDecisionLog([entry, ...decisionLog]);
      setJustSavedTrade(true);
      setTimeout(() => setJustSavedTrade(false), 1800);
    },
    [decisionLog, lastPrompt, persistDecisionLog]
  );

  return (
    <div className="flex h-dvh w-screen flex-col overflow-hidden bg-[#090a0f] text-zinc-100">
      {/* Top 40px Slim Unified IDE Workbench Bar */}
      <header className="relative z-30 flex h-10 shrink-0 items-center justify-between gap-2 border-b border-white/[0.07] bg-[#0b0c10] px-2.5">
        {/* Left: [10 Ne] DaNeon Emblem + Hyperliquid-Style ⌘K Coin Picker Dropdown + Node Count */}
        <div className="flex min-w-0 items-center gap-2">
          <div className="flex shrink-0 items-center gap-1.5">
            <div className="flex h-6 items-center gap-1 rounded-md border border-white/[0.1] bg-white/[0.03] px-1.5 font-mono leading-none">
              <span className="text-[9px] text-zinc-500">10</span>
              <span className="text-[11px] font-bold tracking-tight text-sky-300">
                Ne
              </span>
            </div>
            <span className="text-xs font-semibold tracking-tight text-zinc-100">
              DaNeon
            </span>
          </div>

          <CoinPickerDropdown
            activePool={activePool}
            watchlist={watchlist}
            savedWorkspaces={savedWorkspaces}
            onToggleWatchlist={handleToggleWatchlist}
            onRefreshWatchlistPrices={handleRefreshWatchlistPrices}
            onPoolsLoaded={handlePoolsLoaded}
            onSelectPool={(pool) => focusOrSpawnPoolCard(pool)}
            onRunSlashCommand={(cmd) => {
              handleRunSlashCommand(cmd);
            }}
          />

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
          />

          <span className="hidden shrink-0 rounded bg-white/[0.05] px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-zinc-400 sm:inline">
            {graph.nodes.length}
          </span>

          {resolvingCoinSymbol && (
            <div className="hidden shrink-0 items-center gap-1.5 text-[11px] text-sky-300 md:flex">
              <Loader2 className="h-3 w-3 animate-spin" />
              <span>{resolvingCoinSymbol}...</span>
            </div>
          )}
        </div>

        {/* Right: Live Status Dot + CoinGecko/GT Attribution + VI|EN + Wallet + Saved Count + Right Toggle */}
        <div className="flex shrink-0 items-center gap-1.5">
          <span
            title={`${initialTierLabel} · Solana`}
            aria-label={`${initialTierLabel} · Solana`}
            className="hidden h-2 w-2 shrink-0 rounded-full bg-emerald-400 lg:inline-block"
          />

          <div className="hidden items-center gap-1.5 text-[10px] text-zinc-500 xl:flex">
            <a
              href="https://www.coingecko.com/en/api/"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-0.5 transition hover:text-zinc-200"
            >
              CoinGecko
              <ExternalLink className="h-2.5 w-2.5" />
            </a>
            <span className="text-zinc-700">·</span>
            <a
              href="https://www.geckoterminal.com/"
              target="_blank"
              rel="noopener noreferrer"
              title="GeckoTerminal"
              className="inline-flex items-center gap-0.5 transition hover:text-zinc-200"
            >
              GT
              <ExternalLink className="h-2.5 w-2.5" />
            </a>
          </div>

          {/* VI | EN Language Switcher Pill */}
          <div
            role="group"
            aria-label={t("Chọn ngôn ngữ", "Select language")}
            className="inline-flex h-7 items-center rounded-md border border-white/[0.08] bg-white/[0.03] p-0.5 text-[10px] font-semibold"
          >
            <button
              type="button"
              onClick={() => setLocale("vi")}
              aria-pressed={locale === "vi"}
              className={`rounded px-1.5 py-0.5 transition ${
                locale === "vi"
                  ? "bg-sky-400/20 text-sky-300"
                  : "text-zinc-500 hover:text-zinc-200"
              }`}
            >
              VI
            </button>
            <button
              type="button"
              onClick={() => setLocale("en")}
              aria-pressed={locale === "en"}
              className={`rounded px-1.5 py-0.5 transition ${
                locale === "en"
                  ? "bg-sky-400/20 text-sky-300"
                  : "text-zinc-500 hover:text-zinc-200"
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
            onSimulateWallet={(prompt) => {
              handleRunPrompt(prompt);
            }}
            externalInspectAddress={externalInspectWallet}
          />

          <button
            type="button"
            onClick={() => {
              setRightOpen(true);
              setRightTab("saved");
            }}
            title={t("Đã lưu", "Saved")}
            aria-label={t("Đã lưu", "Saved")}
            className="inline-flex h-7 items-center gap-1 rounded-md border border-white/[0.07] bg-white/[0.03] px-2 text-[11px] text-zinc-300 transition hover:bg-white/[0.07] hover:text-white"
          >
            <Bookmark className="h-3 w-3 text-zinc-400" />
            <span className="font-mono text-[10px] tabular-nums text-zinc-200">
              {decisionLog.length}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setRightOpen((v) => !v)}
            title={
              rightOpen
                ? t("Ẩn thanh AI & Chi tiết", "Hide AI & Inspector sidebar")
                : t("Hiện thanh AI & Chi tiết", "Show AI & Inspector sidebar")
            }
            aria-label={t("Bật/tắt thanh bên phải", "Toggle Right Sidebar")}
            className={`flex h-7 w-7 items-center justify-center rounded-md transition ${
              rightOpen
                ? "bg-white/[0.07] text-zinc-100"
                : "text-zinc-500 hover:bg-white/[0.05] hover:text-zinc-200"
            }`}
          >
            <PanelRight className="h-3.5 w-3.5" />
          </button>
        </div>
      </header>

      {/* Unified Full-Width Spatial Whiteboard + Collapsible Right AI Chat Sidebar */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Center Main Stage: 100% Full-Width Spatial Dot-Grid Whiteboard */}
        <main className="relative h-full min-w-0 flex-1 overflow-hidden bg-[#090a0f]">
          <WhiteboardCanvas
            graph={graph}
            pools={pools}
            selectedNodeId={selectedNodeId}
            onSelectNode={handleSelectNode}
            onChangeGraph={handleChangeGraph}
            onDropPool={handleDropPool}
            onBranchFromNode={handleBranchFromNode}
            onRunPrompt={handleRunPrompt}
            onToggleExpandNode={handleToggleExpandNode}
            focusNodeRequest={focusNodeRequest}
            onEvolveGenUi={handleEvolveGenUi}
            walletAddress={wallet?.address ?? null}
            walletProvider={wallet?.mode === "connected" ? wallet.provider : null}
            onOpenWalletConnect={() => setWalletOpen(true)}
            isWatchlisted={isWatchlisted}
            onToggleWatchlist={handleToggleWatchlist}
            onSelectRelatedPool={handleSelectRelatedPool}
            onSelectMarketCoin={handleSelectMarketCoin}
            onInspectWalletAddress={handleInspectWalletAddress}
            onLoadDemoFlow={handleLoadDemoFlow}
            onExportSnapshot={handleExportSnapshot}
          />
        </main>

        {/* Right Pane: Minimalist AI Chat | Inspector | Saved */}
        <RightInspectorSidebar
          open={rightOpen}
          activeTab={rightTab}
          onTabChange={setRightTab}
          onClose={() => setRightOpen(false)}
          graph={graph}
          activePoolAddress={activePool?.address ?? activePoolAddress}
          pools={pools}
          selectedNode={selectedNode}
          onSelectNode={handleSelectNode}
          onUpdateNodeParams={handleUpdateNodeParams}
          onUpdateCustomCalc={handleUpdateCustomCalc}
          onUpdateGenUiValue={handleUpdateGenUiValue}
          onResetGenUiValues={handleResetGenUiValues}
          onToggleExpandNode={handleToggleExpandNode}
          onBranchFromNode={handleBranchFromNode}
          externalPrompt={externalPrompt}
          prefillPrompt={prefillPrompt}
          onPlanApplied={handlePlanApplied}
          onRunSlashCommand={handleRunSlashCommand}
          decisionLog={decisionLog}
          onSavePaperTrade={handleSavePaperTrade}
          onRemovePaperTrade={(id) =>
            persistDecisionLog(decisionLog.filter((e) => e.id !== id))
          }
          onClearPaperTrades={() => persistDecisionLog([])}
          justSavedTrade={justSavedTrade}
        />
      </div>
    </div>
  );
}
