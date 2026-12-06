"use client";

import { create } from "zustand";
import {
  createInitialPaperWallet,
  loadPaperWallet,
  resetPaperWallet,
  savePaperWallet,
  type PaperWalletState,
} from "@/lib/paper-wallet";
import type { SolanaPool } from "@/lib/types";
import type { WhiteboardGraphState, WhiteboardNodeItem } from "@/whiteboard/types";

export type ViewMode = "tiling" | "board";
export type RightSidebarTab = "chat" | "saved";
export type TradingMode = "demo" | "real";

export interface SavedWorkspaceRecord {
  id?: string;
  name: string;
  savedAt: string;
  graph: WhiteboardGraphState;
  activePoolAddress: string;
  dockLayout?: Record<string, unknown> | null;
}

export interface FocusNodeRequest {
  nodeId: string;
  seq: number;
}

export interface SwapAmountPrefill {
  amountUsd: number;
  seq: number;
}

export interface LiveTradeRecord {
  id: string;
  walletAddress: string;
  side: "buy" | "sell";
  mint: string;
  symbol: string;
  inAmountUi: number;
  inSymbol: string;
  outAmountUi: number;
  outSymbol: string;
  notionalUsd: number;
  priceImpactPct: number;
  routeLabels: string[];
  signature: string;
  mainnetSlot: number | null;
  unitsConsumed: number | null;
  confirmationStatus: "finalized" | "confirmed" | "processed" | "submitted" | "failed";
  timestamp: string;
}

export const VIEW_MODE_STORAGE_KEY = "daneon_view_mode_v1";
export const DOCK_LAYOUT_STORAGE_KEY = "daneon_dock_layout_v1";
export const GRAPH_STORAGE_KEY = "daneon_whiteboard_graph_v2";
export const WATCHLIST_STORAGE_KEY = "daneon_watchlist_v1";
export const WORKSPACES_STORAGE_KEY = "daneon_workspaces_v1";
export const TRADING_MODE_STORAGE_KEY = "daneon_trading_mode_v1";
export const ACTIVE_POOL_STORAGE_KEY = "daneon_active_pool_v1";
export const SELECTED_NODE_STORAGE_KEY = "daneon_selected_node_v1";
export const KNOWN_POOLS_STORAGE_KEY = "daneon_known_pools_v1";
export const WATCH_WALLET_STORAGE_KEY = "daneon_watch_wallet_v1";
export const LIVE_TRADES_STORAGE_KEY = "daneon_live_trades_v1";

const EMPTY_GRAPH: WhiteboardGraphState = { nodes: [], edges: [] };

export interface WorkbenchStoreState {
  viewMode: ViewMode;
  dockLayoutJson: Record<string, unknown> | null;
  graph: WhiteboardGraphState;
  selectedNodeId: string | null;
  pools: SolanaPool[];
  activePoolAddress: string;
  watchlist: string[];
  rightOpen: boolean;
  rightTab: RightSidebarTab;
  savedWorkspaces: SavedWorkspaceRecord[];
  activeWorkspaceName: string;
  focusNodeRequest: FocusNodeRequest | null;
  swapAmountPrefill: SwapAmountPrefill | null;
  tradingMode: TradingMode;
  paperWallet: PaperWalletState;
  liveTrades: LiveTradeRecord[];
  coingeckoModeLabel: "CoinGecko Pro" | "CoinGecko API";
  walletRefreshSeq: number;
  hydrated: boolean;

  setViewMode: (mode: ViewMode) => void;
  setDockLayoutJson: (layout: Record<string, unknown> | null) => void;
  setGraph: (
    next: WhiteboardGraphState | ((prev: WhiteboardGraphState) => WhiteboardGraphState),
  ) => void;
  updateNode: (
    nodeId: string,
    updater: Partial<WhiteboardNodeItem> | ((node: WhiteboardNodeItem) => WhiteboardNodeItem),
  ) => void;
  removeNode: (nodeId: string) => void;
  resizeNode: (nodeId: string, width: number, height: number) => void;
  setSelectedNodeId: (nodeId: string | null) => void;
  setPools: (pools: SolanaPool[]) => void;
  setActivePoolAddress: (poolAddress: string) => void;
  toggleWatchlist: (poolAddress: string) => void;
  setRightOpen: (open: boolean) => void;
  setRightTab: (tab: RightSidebarTab) => void;
  requestFocusNode: (nodeId: string) => void;
  requestSwapAmountPrefill: (amountUsd: number) => void;
  setTradingMode: (mode: TradingMode) => void;
  setPaperWallet: (next: PaperWalletState) => void;
  resetPaperWalletState: () => void;
  recordLiveTrade: (trade: LiveTradeRecord) => void;
  setCoingeckoModeLabel: (label: "CoinGecko Pro" | "CoinGecko API") => void;
  requestWalletRefresh: () => void;
  setSavedWorkspaces: (workspaces: SavedWorkspaceRecord[]) => void;
  setActiveWorkspaceName: (name: string) => void;
  hydrateFromStorage: () => void;
}

function getStorage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function writeStorageJson(key: string, value: unknown): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    if (value === null || value === undefined) {
      storage.removeItem(key);
    } else {
      storage.setItem(key, JSON.stringify(value));
    }
  } catch {
    // Ignore quota or storage restriction errors
  }
}

function readStorageJson(key: string): unknown {
  const storage = getStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isValidGraph(v: unknown): v is WhiteboardGraphState {
  return isPlainRecord(v) && Array.isArray(v.nodes) && Array.isArray(v.edges);
}

function isValidWorkspaceRecord(v: unknown): v is SavedWorkspaceRecord {
  if (!isPlainRecord(v)) return false;
  return (
    typeof v.name === "string" &&
    v.name.length > 0 &&
    typeof v.savedAt === "string" &&
    typeof v.activePoolAddress === "string" &&
    isValidGraph(v.graph)
  );
}

export const useWorkbenchStore = create<WorkbenchStoreState>()((set, get) => ({
  viewMode: "tiling",
  dockLayoutJson: null,
  graph: EMPTY_GRAPH,
  selectedNodeId: null,
  pools: [],
  activePoolAddress: "",
  watchlist: [],
  rightOpen: false,
  rightTab: "chat",
  savedWorkspaces: [],
  activeWorkspaceName: "",
  focusNodeRequest: null,
  swapAmountPrefill: null,
  tradingMode: "demo",
  paperWallet: createInitialPaperWallet(),
  liveTrades: [],
  coingeckoModeLabel: "CoinGecko API",
  walletRefreshSeq: 0,
  hydrated: false,

  setViewMode: (mode) => {
    set({ viewMode: mode });
    const storage = getStorage();
    if (storage) {
      try {
        storage.setItem(VIEW_MODE_STORAGE_KEY, mode);
      } catch {
        // Ignore storage write errors
      }
    }
  },

  setDockLayoutJson: (layout) => {
    set({ dockLayoutJson: layout });
    writeStorageJson(DOCK_LAYOUT_STORAGE_KEY, layout);
  },

  setGraph: (next) => {
    const prev = get().graph;
    const resolved = typeof next === "function" ? next(prev) : next;
    set({ graph: resolved });
    if (resolved.nodes.length > 0) {
      writeStorageJson(GRAPH_STORAGE_KEY, resolved);
    } else {
      writeStorageJson(GRAPH_STORAGE_KEY, null);
    }
  },

  updateNode: (nodeId, updater) => {
    const prev = get().graph;
    let changed = false;
    const nodes = prev.nodes.map((node) => {
      if (node.id !== nodeId) return node;
      changed = true;
      return typeof updater === "function" ? updater(node) : { ...node, ...updater };
    });
    if (!changed) return;
    const nextGraph: WhiteboardGraphState = { ...prev, nodes };
    set({ graph: nextGraph });
    writeStorageJson(GRAPH_STORAGE_KEY, nextGraph);
  },

  removeNode: (nodeId) => {
    const { graph: prev, selectedNodeId } = get();
    const nodes = prev.nodes.filter((n) => n.id !== nodeId);
    if (nodes.length === prev.nodes.length) return;
    const edges = prev.edges.filter((e) => e.source !== nodeId && e.target !== nodeId);
    const nextGraph: WhiteboardGraphState = { nodes, edges };
    set({
      graph: nextGraph,
      selectedNodeId: selectedNodeId === nodeId ? null : selectedNodeId,
    });
    writeStorageJson(GRAPH_STORAGE_KEY, nodes.length > 0 ? nextGraph : null);
  },

  resizeNode: (nodeId, width, height) => {
    if (!Number.isFinite(width) || !Number.isFinite(height)) return;
    const clampedW = Math.round(Math.min(2_400, Math.max(240, width)));
    const clampedH = Math.round(Math.min(1_800, Math.max(120, height)));
    get().updateNode(nodeId, { width: clampedW, height: clampedH });
  },

  setSelectedNodeId: (nodeId) => {
    set({ selectedNodeId: nodeId });
    if (!get().hydrated) return;
    const storage = getStorage();
    if (storage) {
      try {
        if (nodeId) {
          storage.setItem(SELECTED_NODE_STORAGE_KEY, nodeId);
        } else {
          storage.removeItem(SELECTED_NODE_STORAGE_KEY);
        }
      } catch {
        // Ignore storage errors
      }
    }
  },

  setPools: (pools) => set({ pools }),

  setActivePoolAddress: (poolAddress) => {
    set({ activePoolAddress: poolAddress });
    const storage = getStorage();
    if (storage) {
      try {
        if (poolAddress && poolAddress.trim()) {
          storage.setItem(ACTIVE_POOL_STORAGE_KEY, poolAddress.trim());
        } else {
          storage.removeItem(ACTIVE_POOL_STORAGE_KEY);
        }
      } catch {
        // Ignore storage errors
      }
    }
  },

  toggleWatchlist: (poolAddress) => {
    const clean = poolAddress.trim();
    if (!clean) return;
    const prev = get().watchlist;
    const next = prev.includes(clean)
      ? prev.filter((addr) => addr !== clean)
      : [clean, ...prev];
    set({ watchlist: next });
    writeStorageJson(WATCHLIST_STORAGE_KEY, next);
  },

  setRightOpen: (open) => set({ rightOpen: open }),

  setRightTab: (tab) => set({ rightTab: tab }),

  requestFocusNode: (nodeId) => {
    const prevSeq = get().focusNodeRequest?.seq ?? 0;
    set({
      selectedNodeId: nodeId,
      focusNodeRequest: { nodeId, seq: prevSeq + 1 },
    });
    if (!get().hydrated) return;
    const storage = getStorage();
    if (storage) {
      try {
        if (nodeId) {
          storage.setItem(SELECTED_NODE_STORAGE_KEY, nodeId);
        }
      } catch {
        // Ignore storage errors
      }
    }
  },

  requestSwapAmountPrefill: (amountUsd) => {
    if (!Number.isFinite(amountUsd)) return;
    const clamped = Math.min(1_000_000, Math.max(1, Math.round(amountUsd)));
    const prevSeq = get().swapAmountPrefill?.seq ?? 0;
    set({
      swapAmountPrefill: { amountUsd: clamped, seq: prevSeq + 1 },
    });
  },

  setTradingMode: (mode) => {
    set({ tradingMode: mode });
    const storage = getStorage();
    if (storage) {
      try {
        storage.setItem(TRADING_MODE_STORAGE_KEY, mode);
      } catch {
        // Ignore storage write errors
      }
    }
  },

  setPaperWallet: (next) => {
    savePaperWallet(next);
    set({ paperWallet: next });
  },

  resetPaperWalletState: () => {
    const fresh = resetPaperWallet();
    set({ paperWallet: fresh });
  },

  recordLiveTrade: (trade) => {
    const next = [trade, ...get().liveTrades].slice(0, 100);
    set({ liveTrades: next });
    writeStorageJson(LIVE_TRADES_STORAGE_KEY, next);
  },

  setCoingeckoModeLabel: (label) => set({ coingeckoModeLabel: label }),

  requestWalletRefresh: () => set((s) => ({ walletRefreshSeq: s.walletRefreshSeq + 1 })),

  setSavedWorkspaces: (workspaces) => {
    set({ savedWorkspaces: workspaces });
    writeStorageJson(WORKSPACES_STORAGE_KEY, workspaces);
  },

  setActiveWorkspaceName: (name) => set({ activeWorkspaceName: name }),

  hydrateFromStorage: () => {
    const storage = getStorage();
    if (!storage) return;

    const patch: Partial<WorkbenchStoreState> = { hydrated: true };

    try {
      const savedMode = storage.getItem(VIEW_MODE_STORAGE_KEY);
      if (savedMode === "tiling" || savedMode === "board") {
        patch.viewMode = savedMode;
      }
      const savedTradingMode = storage.getItem(TRADING_MODE_STORAGE_KEY);
      if (savedTradingMode === "demo" || savedTradingMode === "real") {
        patch.tradingMode = savedTradingMode;
      }
      const savedActivePool = storage.getItem(ACTIVE_POOL_STORAGE_KEY);
      if (savedActivePool && savedActivePool.trim().length > 0) {
        patch.activePoolAddress = savedActivePool.trim();
      }
      const savedSelectedNode = storage.getItem(SELECTED_NODE_STORAGE_KEY);
      if (savedSelectedNode && savedSelectedNode.trim().length > 0) {
        patch.selectedNodeId = savedSelectedNode.trim();
      }
    } catch {
      // Ignore storage read errors
    }

    const savedKnownPools = readStorageJson(KNOWN_POOLS_STORAGE_KEY);
    if (Array.isArray(savedKnownPools)) {
      const validPools = savedKnownPools.filter(
        (p): p is SolanaPool =>
          isPlainRecord(p) &&
          typeof p.address === "string" &&
          p.address.length > 0 &&
          typeof p.baseSymbol === "string" &&
          typeof p.quoteSymbol === "string" &&
          typeof p.baseMint === "string",
      );
      if (validPools.length > 0) {
        patch.pools = validPools;
      }
    }

    patch.paperWallet = loadPaperWallet();

    const savedLiveTrades = readStorageJson(LIVE_TRADES_STORAGE_KEY);
    if (Array.isArray(savedLiveTrades)) {
      patch.liveTrades = savedLiveTrades
        .filter(
          (t): t is LiveTradeRecord =>
            isPlainRecord(t) &&
            typeof t.id === "string" &&
            typeof t.walletAddress === "string" &&
            (t.side === "buy" || t.side === "sell") &&
            typeof t.signature === "string" &&
            typeof t.timestamp === "string"
        )
        .slice(0, 100);
    }

    const savedDock = readStorageJson(DOCK_LAYOUT_STORAGE_KEY);
    if (isPlainRecord(savedDock)) {
      patch.dockLayoutJson = savedDock;
    }

    const savedGraph = readStorageJson(GRAPH_STORAGE_KEY);
    if (isValidGraph(savedGraph) && savedGraph.nodes.length > 0) {
      patch.graph = savedGraph;
    }

    const savedWatchlist = readStorageJson(WATCHLIST_STORAGE_KEY);
    if (Array.isArray(savedWatchlist)) {
      patch.watchlist = savedWatchlist.filter(
        (item): item is string => typeof item === "string" && item.trim().length > 0,
      );
    }

    const savedWorkspaces = readStorageJson(WORKSPACES_STORAGE_KEY);
    if (Array.isArray(savedWorkspaces)) {
      patch.savedWorkspaces = savedWorkspaces
        .filter(isValidWorkspaceRecord)
        .sort((a, b) => Date.parse(b.savedAt) - Date.parse(a.savedAt));
    }

    set(patch);
  },
}));
