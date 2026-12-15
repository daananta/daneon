"use client";

import { create, type StoreApi } from "zustand";
import type { SwapPrefill } from "@/terminal/swap-prefill";
import { mergeTrade } from "@/lib/swap-confirmation";
import {
  createInitialPaperWallet,
  loadDemoSnapshot,
  savePaperWallet,
  saveRealRunHistory,
  topUpPaperUsdcTo,
  type PaperWalletState,
  type DemoSnapshot,
} from "@/lib/paper-wallet";
import type { StrategyRunRecord } from "@/lib/strategy-runs";
import type { GenUiAppSpec } from "@/lib/genui-engine";
import type { LiveTradeRecord, SolanaPool } from "@/lib/types";
import type { WhiteboardGraphState, WhiteboardNodeItem } from "@/whiteboard/types";

import { MAX_STRATEGY_RUNS } from "@/lib/demo/stored-runs";
import { reconcilesReceipt } from "@/lib/demo/reconcile";

export type { LiveTradeRecord } from "@/lib/types";
export type TradingMode = "demo" | "real";
export type CoingeckoModeLabel =
  | "CoinGecko Pro"
  | "CoinGecko API"
  | "Offline snapshot";

export const MAX_SAVED_WORKSPACES = 20;

export interface SavedWorkspaceRecord {
  id?: string;
  name: string;
  savedAt: string;
  graph: WhiteboardGraphState;
  activePoolAddress: string;
  dockLayout: Record<string, unknown> | null;
}

export interface FocusNodeRequest {
  nodeId: string;
  seq: number;
}

export interface SwapAmountPrefill extends SwapPrefill {
  seq: number;
}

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
  graph: WhiteboardGraphState;
  selectedNodeId: string | null;
  pools: SolanaPool[];
  activePoolAddress: string;
  watchlist: string[];
  rightOpen: boolean;
  savedWorkspaces: SavedWorkspaceRecord[];
  activeWorkspaceName: string;
  focusNodeRequest: FocusNodeRequest | null;
  swapAmountPrefill: SwapAmountPrefill | null;
  tradingMode: TradingMode;
  paperWallet: PaperWalletState;
  paperWalletUnsaved: boolean;
  liveTrades: LiveTradeRecord[];
  strategyRuns: StrategyRunRecord[];
  coingeckoModeLabel: CoingeckoModeLabel;
  walletRefreshSeq: number;
  workspaceSessionId: number;
  retiredNodeIds: string[];
  hydrated: boolean;

  setGraph: (
    next: WhiteboardGraphState | ((prev: WhiteboardGraphState) => WhiteboardGraphState),
  ) => void;
  updateNode: (
    nodeId: string,
    updater: Partial<WhiteboardNodeItem> | ((node: WhiteboardNodeItem) => WhiteboardNodeItem),
  ) => void;
  removeNode: (nodeId: string) => void;
  setSelectedNodeId: (nodeId: string | null) => void;
  setPools: (pools: SolanaPool[]) => void;
  setActivePoolAddress: (poolAddress: string) => void;
  toggleWatchlist: (poolAddress: string) => void;
  setRightOpen: (open: boolean) => void;
  requestFocusNode: (nodeId: string) => void;
  requestSwapAmountPrefill: (value: SwapPrefill) => void;
  setTradingMode: (mode: TradingMode) => void;
  setPaperWallet: (next: PaperWalletState, expected: PaperWalletState, current?: () => boolean) => Promise<boolean>;
  topUpPaperWalletUsdc: (targetUsdc: number, expected: PaperWalletState) => Promise<boolean>;
  resetPaperWalletState: (expected: PaperWalletState) => Promise<boolean>;
  recordLiveTrade: (trade: LiveTradeRecord) => void;
  upsertStrategyRun: (run: StrategyRunRecord, current?: () => boolean) => Promise<boolean>;
  commitDemoStep: (before: PaperWalletState, after: PaperWalletState, run: StrategyRunRecord,
    stepId: string, current?: () => boolean) => Promise<boolean>;
  closeStrategyRun: (runId: string) => Promise<boolean>;
  removeStrategyRun: (runId: string) => Promise<boolean>;
  removeStrategyRuns: (runIds: readonly string[]) => Promise<boolean>;
  setCoingeckoModeLabel: (label: CoingeckoModeLabel) => void;
  requestWalletRefresh: () => void;
  setSavedWorkspaces: (workspaces: SavedWorkspaceRecord[]) => boolean;
  setActiveWorkspaceName: (name: string) => void;
  bumpWorkspaceSession: () => void;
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

function isQuotaExceededError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { name?: unknown; code?: unknown };
  return (
    e.name === "QuotaExceededError" ||
    e.name === "NS_ERROR_DOM_QUOTA_REACHED" ||
    e.code === 22 ||
    e.code === 1014
  );
}

/**
 * Safe localStorage setter with QuotaExceededError recovery:
 * evicts replaceable pool cache first, then oldest savedWorkspaces while never
 * wiping the last/newest workspace or discarding prior savedWorkspaces on failure.
 */
export function safeLocalStorageSet(key: string, value: string): boolean {
  const storage = getStorage();
  if (!storage) return false;

  try {
    storage.setItem(key, value);
    return true;
  } catch (err) {
    if (!isQuotaExceededError(err)) {
      return false;
    }
  }

  try {
    // 1. Always try evicting the replaceable market-pool cache first
    if (key !== KNOWN_POOLS_STORAGE_KEY && storage.getItem(KNOWN_POOLS_STORAGE_KEY) !== null) {
      storage.removeItem(KNOWN_POOLS_STORAGE_KEY);
      try {
        storage.setItem(key, value);
        return true;
      } catch (retryErr) {
        if (!isQuotaExceededError(retryErr)) return false;
      }
    }

    if (key === WORKSPACES_STORAGE_KEY) {
      const parsed: unknown = JSON.parse(value);
      if (Array.isArray(parsed)) {
        if (parsed.length === 0) {
          storage.removeItem(WORKSPACES_STORAGE_KEY);
          return true;
        }
        const remaining = [...parsed];
        // Drop only older workspaces while keeping at least the newest entry.
        // Never remove the key when even the newest entry alone exceeds quota.
        while (remaining.length > 1) {
          remaining.pop();
          try {
            storage.setItem(WORKSPACES_STORAGE_KEY, JSON.stringify(remaining));
            return true;
          } catch (retryErr) {
            if (!isQuotaExceededError(retryErr)) return false;
          }
        }
      }
      return false;
    }

    const prevWorkspacesRaw = storage.getItem(WORKSPACES_STORAGE_KEY);
    if (prevWorkspacesRaw !== null) {
      const restorePreviousWorkspaces = () => {
        try {
          storage.setItem(WORKSPACES_STORAGE_KEY, prevWorkspacesRaw);
        } catch {
          // Ignore restore failure under extreme storage pressure
        }
      };

      let workspaces: unknown[] = [];
      let hadValidArray = false;
      try {
        const parsed: unknown = JSON.parse(prevWorkspacesRaw);
        if (Array.isArray(parsed)) {
          workspaces = [...parsed];
          hadValidArray = true;
        }
      } catch {
        storage.removeItem(WORKSPACES_STORAGE_KEY);
      }

      if (!hadValidArray) {
        try {
          storage.setItem(key, value);
          return true;
        } catch {
          restorePreviousWorkspaces();
          return false;
        }
      }

      while (workspaces.length > 0) {
        workspaces.pop();
        try {
          if (workspaces.length === 0) {
            storage.removeItem(WORKSPACES_STORAGE_KEY);
          } else {
            storage.setItem(WORKSPACES_STORAGE_KEY, JSON.stringify(workspaces));
          }
        } catch {
          storage.removeItem(WORKSPACES_STORAGE_KEY);
          workspaces = [];
        }

        try {
          storage.setItem(key, value);
          return true;
        } catch (retryErr) {
          if (!isQuotaExceededError(retryErr)) {
            restorePreviousWorkspaces();
            return false;
          }
        }
      }

      // Writing `key` still failed even after evicting all saved workspaces;
      // restore the previous workspaces so no user data is lost for nothing.
      restorePreviousWorkspaces();
    }
  } catch {
    // Ignore storage restriction errors
  }

  return false;
}

function readPersistedWorkspaces(): SavedWorkspaceRecord[] | null {
  const storage = getStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(WORKSPACES_STORAGE_KEY);
    if (raw === null) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    return newestWorkspaces(
      parsed.map(deserializeWorkspace).filter((ws) => ws !== null),
    );
  } catch {
    return null;
  }
}

function writeStorageJson(
  key: string,
  value: unknown,
  syncWorkspaces?: (next: SavedWorkspaceRecord[]) => void,
): boolean {
  const storage = getStorage();
  if (!storage) return false;
  const prevWorkspacesRaw =
    key !== WORKSPACES_STORAGE_KEY && syncWorkspaces
      ? (() => {
          try {
            return storage.getItem(WORKSPACES_STORAGE_KEY);
          } catch {
            return null;
          }
        })()
      : null;
  try {
    if (value === null || value === undefined) {
      storage.removeItem(key);
      return true;
    }
    const ok = safeLocalStorageSet(key, JSON.stringify(value));
    if (key !== WORKSPACES_STORAGE_KEY && syncWorkspaces) {
      const nextWorkspacesRaw = (() => {
        try {
          return storage.getItem(WORKSPACES_STORAGE_KEY);
        } catch {
          return null;
        }
      })();
      if (nextWorkspacesRaw !== prevWorkspacesRaw) {
        const persisted = readPersistedWorkspaces();
        if (persisted !== null) syncWorkspaces(persisted);
      }
    }
    return ok;
  } catch {
    return false;
  }
}

export function stripBulkyBacktestCandlesFromGraph(
  graph: WhiteboardGraphState,
): WhiteboardGraphState {
  let anyChanged = false;
  const nextNodes = graph.nodes.map((node) => {
    const widgets = node.genUiApp?.widgets;
    if (!node.genUiApp || !Array.isArray(widgets)) return node;

    let widgetChanged = false;
    const nextWidgets = widgets.map((widget) => {
      if (widget.type !== "historical-backtest") return widget;
      // The bounded LP series is part of the replay binding checked on restore.
      const keepCandles =
        widget.strategy === "clmm-lp" &&
        Array.isArray(widget.candles) &&
        widget.candles.length <= 120;
      if (keepCandles && widget.goldCandles === undefined) return widget;
      widgetChanged = true;
      const { goldCandles: _dropGold, ...rest } = widget;
      void _dropGold;
      return { ...rest, ...(keepCandles ? {} : { candles: [] }) };
    });

    if (!widgetChanged) return node;
    anyChanged = true;
    return {
      ...node,
      genUiApp: {
        ...node.genUiApp,
        widgets: nextWidgets,
      },
    };
  });

  return anyChanged ? { ...graph, nodes: nextNodes } : graph;
}

function newestWorkspaces(
  workspaces: SavedWorkspaceRecord[],
): SavedWorkspaceRecord[] {
  return [...workspaces]
    .sort((a, b) => {
      const ta = Date.parse(a.savedAt);
      const tb = Date.parse(b.savedAt);
      return (Number.isFinite(tb) ? tb : 0) - (Number.isFinite(ta) ? ta : 0);
    })
    .slice(0, MAX_SAVED_WORKSPACES);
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

function hasValidStrategySourceShape(source: unknown): boolean {
  return (
    isPlainRecord(source) &&
    isPlainRecord(source.ir) &&
    isPlainRecord(source.market) &&
    Array.isArray(source.market.pools)
  );
}

function sanitizeRestoredNode(raw: unknown): WhiteboardNodeItem | null {
  if (!isPlainRecord(raw)) return null;
  if (
    typeof raw.id !== "string" ||
    !raw.id.trim() ||
    typeof raw.kind !== "string" ||
    typeof raw.title !== "string"
  ) {
    return null;
  }
  const node = raw as unknown as WhiteboardNodeItem;
  if (node.kind !== "genui-app" || node.genUiApp === undefined) return node;
  const spec = node.genUiApp as unknown;
  if (!isPlainRecord(spec) || !Array.isArray(spec.inputs) || !Array.isArray(spec.widgets)) {
    return { ...node, genUiApp: undefined };
  }
  if (spec.strategySource !== undefined && !hasValidStrategySourceShape(spec.strategySource)) {
    return {
      ...node,
      genUiApp: {
        ...(spec as unknown as GenUiAppSpec),
        projectionOnly: "coverage",
        executionSteps: [],
        executionEdges: [],
      },
    };
  }
  return node;
}

function sanitizeRestoredGraph(v: unknown): WhiteboardGraphState | null {
  if (!isValidGraph(v)) return null;
  const nodes = v.nodes
    .map(sanitizeRestoredNode)
    .filter((n): n is WhiteboardNodeItem => n !== null);
  const nodeIds = new Set(nodes.map((n) => n.id));
  const edges = v.edges.filter(
    (e): e is WhiteboardGraphState["edges"][number] =>
      isPlainRecord(e) &&
      typeof e.id === "string" &&
      typeof e.source === "string" &&
      typeof e.target === "string" &&
      nodeIds.has(e.source) &&
      nodeIds.has(e.target),
  );
  return { nodes, edges };
}

function deserializeWorkspace(value: unknown): SavedWorkspaceRecord | null {
  if (!isPlainRecord(value)) return null;
  const { id, name, savedAt, activePoolAddress, graph, dockLayout } = value;
  const sanitizedGraph = sanitizeRestoredGraph(graph);
  if (typeof name !== "string" || !name.trim() || typeof savedAt !== "string" ||
      typeof activePoolAddress !== "string" || !sanitizedGraph) return null;

  // Legacy /save records included a derived nodeCount and no dock layout.
  return {
    ...(typeof id === "string" ? { id } : {}),
    name, savedAt, activePoolAddress, graph: sanitizedGraph,
    dockLayout: isPlainRecord(dockLayout) ? dockLayout : null,
  };
}

function withRun(runs: StrategyRunRecord[], run: StrategyRunRecord) {
  let retained = 0;
  return [run, ...runs.filter(r => r.id !== run.id)]
    .filter(r => r.tradingMode !== run.tradingMode || ++retained <= MAX_STRATEGY_RUNS);
}

type LedgerActions = Pick<WorkbenchStoreState, "setPaperWallet" | "topUpPaperWalletUsdc" | "resetPaperWalletState" |
  "commitDemoStep" | "upsertStrategyRun" | "closeStrategyRun" | "removeStrategyRun" | "removeStrategyRuns">;

function ledgerActions(
  set: StoreApi<WorkbenchStoreState>["setState"], get: StoreApi<WorkbenchStoreState>["getState"],
): LedgerActions {
  async function writeDemo(
    expected: PaperWalletState, update: (store: WorkbenchStoreState) => DemoSnapshot | null,
    current?: () => boolean,
  ) {
    const outcome = await savePaperWallet(expected, () => {
      const store = get();
      if (store.tradingMode !== "demo" || store.paperWallet !== expected) return null;
      return update(store);
    }, next => set({ ...next, paperWalletUnsaved: false }), current);
    if (outcome === "conflict" && get().paperWallet === expected && get().tradingMode === "demo") {
      set({ paperWalletUnsaved: true });
    }
    return outcome === "saved";
  }

  let pendingRealSave: ReturnType<typeof saveRealRunHistory> | undefined;

  // Edits to the same run that waited behind a close, removal or settlement
  // must be retried against the new record. Unrelated runs use the latest list.
  async function editRuns(
    mode: TradingMode, ids: readonly string[], change: (runs: StrategyRunRecord[]) => StrategyRunRecord[],
    current?: () => boolean, keepLocalProgress = false,
  ) {
    const { paperWallet, strategyRuns } = get();
    const prior = ids.map(id => strategyRuns.find(r => r.id === id));
    if (prior.some(r => r && r.tradingMode !== mode)) return false;
    const unchanged = (runs: StrategyRunRecord[]) => ids.every((id, i) => runs.find(r => r.id === id) === prior[i]);
    if (mode === "real") {
      // Even a synchronous v2 write now yields before publication. Rebase the
      // next edit only after its predecessor has published to this store.
      while (pendingRealSave) await pendingRealSave;
      const runs = get().strategyRuns;
      if (!unchanged(runs)) return false;
      const isCurrent = () => get().tradingMode === "real" && get().paperWallet === paperWallet &&
        get().strategyRuns === runs && current?.() !== false;
      const updated = change(runs);
      pendingRealSave = saveRealRunHistory(paperWallet, updated, isCurrent);
      try {
        const saved = await pendingRealSave;
        if (!isCurrent()) return false;
        // A storage failure cannot undo a live step. Keep its local record,
        // but never publish a failed close or deletion.
        if (saved || keepLocalProgress) set({ strategyRuns: saved ?? updated });
        return saved !== null;
      } finally {
        pendingRealSave = undefined;
      }
    }
    return writeDemo(paperWallet, store => {
      if (!unchanged(store.strategyRuns)) return null;
      return { paperWallet, strategyRuns: change(store.strategyRuns) };
    }, current);
  }

  const removeStrategyRuns: LedgerActions["removeStrategyRuns"] = async ids => {
    const { strategyRuns } = get();
    const targets = new Set(ids);
    const rows = strategyRuns.filter(r => targets.has(r.id));
    if (!rows.length || rows.length !== targets.size) return false;
    return editRuns(rows[0].tradingMode, ids, runs => runs.filter(r => !targets.has(r.id)));
  };

  return {
    setPaperWallet: (next, expected, current) =>
      writeDemo(expected, store => ({ paperWallet: next, strategyRuns: store.strategyRuns }), current),

    topUpPaperWalletUsdc: (target, expected) => writeDemo(expected, store => {
      const next = topUpPaperUsdcTo(expected, target);
      return next === expected ? null : { paperWallet: next, strategyRuns: store.strategyRuns };
    }),

    resetPaperWalletState: expected => writeDemo(expected, store => ({
      paperWallet: createInitialPaperWallet(),
      strategyRuns: store.strategyRuns.filter(r => r.tradingMode !== "demo"),
    })),

    commitDemoStep: (before, after, run, stepId, current) => {
      const expectedRun = get().strategyRuns.find(r => r.id === run.id);
      return writeDemo(before, store => {
        const prior = store.strategyRuns.find(r => r.id === run.id);
        const step = run.steps.find(s => s.stepId === stepId);
        if (prior !== expectedRun || (prior && prior.tradingMode !== "demo") ||
            run.tradingMode !== "demo" || prior?.status === "closed" ||
            prior?.steps.some(s => s.stepId === stepId && s.state === "executed") ||
            step?.state !== "executed" || !step.demoReceipt ||
            !reconcilesReceipt(before, after, step.demoReceipt) ||
            after.trades[0]?.id !== JSON.stringify([run.id, stepId]) ||
            before.trades.some(trade => trade.id === after.trades[0].id)) return null;
        return { paperWallet: after, strategyRuns: withRun(store.strategyRuns, run) };
      }, current);
    },

    upsertStrategyRun: async (run, current) => {
      if (run.tradingMode === "demo" && get().strategyRuns.some(r => r.id === run.id && r.status === "closed")) return false;
      return editRuns(run.tradingMode, [run.id], runs => withRun(runs, run), current, true);
    },

    closeStrategyRun: async id => {
      const prior = get().strategyRuns.find(r => r.id === id);
      if (!prior || prior.status === "closed") return false;
      return editRuns(prior.tradingMode, [id], runs => runs.map(r => r.id === id
        ? { ...r, status: "closed", updatedAt: new Date().toISOString() } : r));
    },

    removeStrategyRun: id => removeStrategyRuns([id]),
    removeStrategyRuns,
  };
}

export const useWorkbenchStore = create<WorkbenchStoreState>()((set, get) => ({
  graph: EMPTY_GRAPH,
  selectedNodeId: null,
  pools: [],
  activePoolAddress: "",
  watchlist: [],
  rightOpen: false,
  savedWorkspaces: [],
  activeWorkspaceName: "",
  focusNodeRequest: null,
  swapAmountPrefill: null,
  tradingMode: "demo",
  paperWallet: createInitialPaperWallet(),
  paperWalletUnsaved: false,
  liveTrades: [],
  strategyRuns: [],
  coingeckoModeLabel: "CoinGecko API",
  walletRefreshSeq: 0,
  workspaceSessionId: 1,
  retiredNodeIds: [],
  hydrated: false,

  setGraph: (next) => {
    const prev = get().graph;
    const resolved = typeof next === "function" ? next(prev) : next;
    set({ graph: resolved });
    const syncWorkspaces = (savedWorkspaces: SavedWorkspaceRecord[]) => set({ savedWorkspaces });
    if (resolved.nodes.length > 0) {
      writeStorageJson(GRAPH_STORAGE_KEY, resolved, syncWorkspaces);
    } else {
      writeStorageJson(GRAPH_STORAGE_KEY, null, syncWorkspaces);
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
    writeStorageJson(GRAPH_STORAGE_KEY, nextGraph, (savedWorkspaces) => set({ savedWorkspaces }));
  },

  removeNode: (nodeId) => {
    const { graph: prev, selectedNodeId, retiredNodeIds: prevRetired } = get();
    const nodes = prev.nodes.filter((n) => n.id !== nodeId);
    if (nodes.length === prev.nodes.length) return;
    const edges = prev.edges.filter((e) => e.source !== nodeId && e.target !== nodeId);
    const nextGraph: WhiteboardGraphState = { nodes, edges };
    const retiredNodeIds = prevRetired.includes(nodeId)
      ? prevRetired
      : [...prevRetired.slice(-255), nodeId];
    set({
      graph: nextGraph,
      retiredNodeIds,
      selectedNodeId: selectedNodeId === nodeId ? null : selectedNodeId,
    });
    writeStorageJson(
      GRAPH_STORAGE_KEY,
      nodes.length > 0 ? nextGraph : null,
      (savedWorkspaces) => set({ savedWorkspaces }),
    );
  },

  setSelectedNodeId: (nodeId) => {
    set({ selectedNodeId: nodeId });
    if (!get().hydrated) return;
    const storage = getStorage();
    if (storage) {
      try {
        if (nodeId) {
          safeLocalStorageSet(SELECTED_NODE_STORAGE_KEY, nodeId);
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
    set((s) => ({ activePoolAddress: poolAddress, swapAmountPrefill: s.swapAmountPrefill?.poolAddress === poolAddress ? s.swapAmountPrefill : null }));
    const storage = getStorage();
    if (storage) {
      try {
        if (poolAddress && poolAddress.trim()) {
          safeLocalStorageSet(ACTIVE_POOL_STORAGE_KEY, poolAddress.trim());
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
    writeStorageJson(WATCHLIST_STORAGE_KEY, next, (savedWorkspaces) => set({ savedWorkspaces }));
  },

  setRightOpen: (open) => set({ rightOpen: open }),

  requestFocusNode: (nodeId) => {
    const prevSeq = get().focusNodeRequest?.seq ?? 0;
    set({
      selectedNodeId: nodeId,
      focusNodeRequest: { nodeId, seq: prevSeq + 1 },
    });
    if (!get().hydrated) return;
    const storage = getStorage();
    if (storage && nodeId) {
      safeLocalStorageSet(SELECTED_NODE_STORAGE_KEY, nodeId);
    }
  },

  requestSwapAmountPrefill: (value) => {
    if (get().activePoolAddress !== value.poolAddress) return;
    set({ swapAmountPrefill: { ...value, seq: (get().swapAmountPrefill?.seq ?? 0) + 1 } });
  },

  setTradingMode: (mode) => {
    set({ tradingMode: mode });
    const storage = getStorage();
    if (storage) {
      safeLocalStorageSet(TRADING_MODE_STORAGE_KEY, mode);
    }
  },

  ...ledgerActions(set, get),

  recordLiveTrade: (trade) => {
    const history = get().liveTrades;
    const index = trade.signature ? history.findIndex(t => t.signature === trade.signature) : -1;
    const merged = mergeTrade(history[index], trade);
    if (!merged) return;
    const next = index < 0 ? [merged, ...history].slice(0, 100) : history.map((t, i) => i === index ? merged : t);
    set({ liveTrades: next });
    writeStorageJson(LIVE_TRADES_STORAGE_KEY, next, (savedWorkspaces) => set({ savedWorkspaces }));
  },

  setCoingeckoModeLabel: (label) => set({ coingeckoModeLabel: label }),

  requestWalletRefresh: () => set((s) => ({ walletRefreshSeq: s.walletRefreshSeq + 1 })),

  setSavedWorkspaces: (workspaces) => {
    const bounded = newestWorkspaces(workspaces).map((ws) => ({
      ...ws,
      graph: stripBulkyBacktestCandlesFromGraph(ws.graph),
    }));
    const storage = getStorage();
    if (!storage) return false;
    if (bounded.length === 0) {
      try {
        storage.removeItem(WORKSPACES_STORAGE_KEY);
        set({ savedWorkspaces: [] });
        return true;
      } catch {
        const persisted = readPersistedWorkspaces();
        if (persisted !== null) set({ savedWorkspaces: persisted });
        return false;
      }
    }
    const ok = safeLocalStorageSet(WORKSPACES_STORAGE_KEY, JSON.stringify(bounded));
    const persisted = readPersistedWorkspaces();
    if (!ok || persisted === null || persisted.length === 0) {
      if (persisted !== null) set({ savedWorkspaces: persisted });
      return false;
    }
    set({ savedWorkspaces: persisted });
    return true;
  },

  setActiveWorkspaceName: (name) => set({ activeWorkspaceName: name }),

  bumpWorkspaceSession: () =>
    set((s) => ({
      workspaceSessionId: s.workspaceSessionId + 1,
      retiredNodeIds: [],
    })),

  hydrateFromStorage: () => {
    const storage = getStorage();
    if (!storage) {
      // A blocked storage getter is not evidence of a new $1,000 account.
      if (typeof window === "undefined") return;
      set({ ...loadDemoSnapshot(null), hydrated: true });
      return;
    }

    const patch: Partial<WorkbenchStoreState> = { hydrated: true };

    try {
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

    Object.assign(patch, loadDemoSnapshot(storage), { paperWalletUnsaved: false });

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

    const savedGraph = sanitizeRestoredGraph(readStorageJson(GRAPH_STORAGE_KEY));
    if (savedGraph && savedGraph.nodes.length > 0) {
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
      patch.savedWorkspaces = newestWorkspaces(
        savedWorkspaces.map(deserializeWorkspace).filter((ws) => ws !== null),
      );
    }

    set(patch);
  },
}));
