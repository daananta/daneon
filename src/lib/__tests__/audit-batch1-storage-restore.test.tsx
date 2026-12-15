// @vitest-environment happy-dom
import { TooltipProvider } from "@radix-ui/react-tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DaNeonWorkbench } from "@/components/workbench/DaNeonWorkbench";
import type { DockviewWorkspaceProps } from "@/components/workbench/DockviewWorkspace";
import { GenUiPanel, type GenUiPanelProps } from "@/panels/genui/GenUiPanel";
import {
  GRAPH_STORAGE_KEY,
  KNOWN_POOLS_STORAGE_KEY,
  safeLocalStorageSet,
  useWorkbenchStore,
  WORKSPACES_STORAGE_KEY,
} from "@/store/workbenchStore";
import { DEFAULT_NODE_PARAMS, type WhiteboardNodeItem } from "@/whiteboard/types";
import type { GenUiAppSpec } from "../genui-engine";
import { replayBindingIssue } from "../genui/replay-binding";
import { replayMarket } from "../genui/replay-series";
import { DAY_SEC, poolReplayPath } from "../market-risk/closed-candles";
import { compileStrategyIR } from "../strategy-ir/compiler";
import {
  executionBinding,
  executionIssue,
  projectionReason,
} from "../strategy-ir/execution-availability";
import { buildStarterFallbackIR } from "../strategy-ir/starter-fallback";
import { SOL_POOL } from "./helpers/pbt-strategy-ir-arbs";

const dock = vi.hoisted(() => vi.fn<(props: DockviewWorkspaceProps) => ReactNode>(() => null));
vi.mock("next/dynamic", () => ({
  default: () => (props: DockviewWorkspaceProps | GenUiPanelProps) =>
    "graph" in props ? dock(props) : "spec" in props ? <GenUiPanel {...props} /> : null,
}));
vi.mock("@/components/terminal/TerminalRightStats", () => ({ TerminalRightStats: () => null }));
vi.mock("@/components/terminal/TerminalBottomTabs", () => ({ TerminalBottomTabs: () => null }));
vi.mock("@/components/terminal/TerminalHeaderStrip", () => ({ TerminalHeaderStrip: () => null }));
vi.mock("@/components/workbench/CoinPickerDropdown", () => ({ CoinPickerDropdown: () => null }));
vi.mock("@/components/workbench/right/PoolDiscovery", () => ({ PoolDiscovery: () => null }));
vi.mock("@/components/genui/DynamicGenUiRenderer", () => ({
  DynamicGenUiRenderer: () => <div data-testid="mock-genui-renderer" />,
  MathVerifiedPopoverBadge: () => null,
}));
vi.mock("@/lib/live-tick-hub", () => ({
  useLiveMintTick: vi.fn(() => ({ priceUsd: null })),
  useLiveMintPrices: () => ({}),
  getMintTickSnapshot: () => ({ priceUsd: null }),
}));

const store = useWorkbenchStore.getState;
const poolAddress = "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE";
const pool = {
  ...SOL_POOL,
  address: poolAddress,
  quotePriceUsd: 1,
  clmmObservation: {
    source: "solana-rpc" as const,
    venue: "orca" as const,
    address: poolAddress,
    baseMint: SOL_POOL.baseMint,
    quoteMint: SOL_POOL.quoteMint,
    observedAt: Date.now(),
    slot: 44,
  },
};

function makeNode(
  id: string,
  kind: WhiteboardNodeItem["kind"] = "pool-root",
): WhiteboardNodeItem {
  return { id, kind, title: id, poolAddress: pool.address, params: { ...DEFAULT_NODE_PARAMS } };
}

function makeReplaySpec(): GenUiAppSpec {
  const through = Math.floor(Date.now() / (DAY_SEC * 1000)) * DAY_SEC;
  const provider = "coingecko-pro" as const;
  const paths = {
    pair: poolReplayPath(pool.address, "day", "token", through - 1),
    baseUsd: poolReplayPath(pool.address, "day", "usd", through - 1),
    quoteUsd: poolReplayPath(pool.address, "day", "usd", through - 1, "quote"),
  };
  const ohlcvCandles = Array.from({ length: 91 }, (_, i) => ({
    t: through - (91 - i) * DAY_SEC,
    d: String(i),
    c: 100 + i,
    baseUsd: 100 + i,
    directQuoteUsd: 1,
    quoteUsd: 1,
  }));
  const ir = buildStarterFallbackIR("Backtest SOL/USDC LP ±15% for 90 days with $1000", "en");
  return compileStrategyIR(ir, {
    pools: [pool],
    primaryPool: pool,
    risk: null,
    jupiter: null,
    volatility: null,
    ohlcvCandles,
    ohlcvSource: provider,
    ohlcvMarket: { ...replayMarket(pool, DAY_SEC), paths, through, provider, requestedDays: 90 },
  }).spec;
}

function createQuotaStorage(limit: { maxValueChars?: number; maxTotalChars?: number }) {
  const data = new Map<string, string>();
  const totalChars = (excludeKey?: string) => {
    let sum = 0;
    for (const [k, v] of data.entries()) {
      if (k !== excludeKey) sum += v.length;
    }
    return sum;
  };
  const makeQuotaError = () => {
    const err = new Error("QuotaExceededError");
    err.name = "QuotaExceededError";
    return err;
  };
  const mock: Storage = {
    get length() {
      return data.size;
    },
    clear() {
      data.clear();
    },
    getItem(key: string) {
      return data.has(key) ? data.get(key)! : null;
    },
    key(index: number) {
      return [...data.keys()][index] ?? null;
    },
    removeItem(key: string) {
      data.delete(key);
    },
    setItem(key: string, value: string) {
      if (limit.maxValueChars !== undefined && value.length > limit.maxValueChars) {
        throw makeQuotaError();
      }
      if (limit.maxTotalChars !== undefined && totalChars(key) + value.length > limit.maxTotalChars) {
        throw makeQuotaError();
      }
      data.set(key, value);
    },
  };
  return { mock, data };
}

let client: QueryClient;

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Unexpected fetch")));
  useWorkbenchStore.setState(useWorkbenchStore.getInitialState(), true);
});

afterEach(() => {
  cleanup();
  client.clear();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  dock.mockReset();
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
  useWorkbenchStore.setState(useWorkbenchStore.getInitialState(), true);
});

function Providers({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={client}>
      <TooltipProvider>{children}</TooltipProvider>
    </QueryClientProvider>
  );
}

describe("B19 · QuotaExceededError preserves previous workspaces, syncs RAM, and reports failure", () => {
  it("keeps Old intact in storage and RAM and reports error when saving 91-candle LP exceeds quota", async () => {
    const { mock } = createQuotaStorage({ maxValueChars: 15_000 });
    vi.spyOn(window, "localStorage", "get").mockReturnValue(mock);

    const oldChart = makeNode("chart_old");
    mock.setItem(GRAPH_STORAGE_KEY, JSON.stringify({ nodes: [oldChart], edges: [] }));
    client.setQueryData(["solana-pools", "top-solana"], { pools: [pool] });

    render(<DaNeonWorkbench />, { wrapper: Providers });
    await act(async () => {});
    if (screen.getByTestId("right-ai-sidebar").getAttribute("data-state") === "closed") {
      fireEvent.click(screen.getByTestId("toggle-ai-sidebar"));
    }

    const sidebar = within(screen.getByTestId("right-ai-sidebar"));
    const send = (prompt: string) => {
      fireEvent.change(sidebar.getByLabelText("Enter prompt or command"), {
        target: { value: prompt },
      });
      fireEvent.click(sidebar.getByRole("button", { name: "Send" }));
    };

    // Save Old workspace (small, succeeds)
    send("/save Old");
    const savedBefore = mock.getItem(WORKSPACES_STORAGE_KEY);
    expect(savedBefore).not.toBeNull();
    expect(JSON.parse(savedBefore!).map((w: { name: string }) => w.name)).toEqual(["Old"]);
    expect(store().savedWorkspaces.map((w) => w.name)).toEqual(["Old"]);
    expect(store().activeWorkspaceName).toBe("Old");

    // Load a bound 91-candle LP graph (>15,000 chars serialized)
    const lpSpec = makeReplaySpec();
    const lpNode: WhiteboardNodeItem = {
      ...makeNode("lp_node", "genui-app"),
      title: "SOL LP 90d",
      genUiApp: lpSpec,
      sourcePrompt: "Backtest SOL/USDC LP ±15% for 90 days with $1000",
    };
    expect(JSON.stringify(lpNode).length).toBeGreaterThan(15_000);
    act(() => {
      useWorkbenchStore.setState({ graph: { nodes: [lpNode], edges: [] } });
    });

    // Attempt to save LP under the 15,000-char storage cap
    send("/save LP");

    // 1. Storage MUST NOT be wiped — Old is preserved!
    const savedAfter = mock.getItem(WORKSPACES_STORAGE_KEY);
    expect(savedAfter).not.toBeNull();
    expect(JSON.parse(savedAfter!).map((w: { name: string }) => w.name)).toEqual(["Old"]);
    // 2. RAM matches storage (LP is NOT falsely present, activeWorkspaceName stays Old)
    expect(store().savedWorkspaces.map((w) => w.name)).toEqual(["Old"]);
    expect(store().activeWorkspaceName).toBe("Old");
    // 3. UI chat must NOT claim "Saved workspace \"LP\"."
    expect(sidebar.queryByText('Saved workspace "LP".')).toBeNull();

    // 4. Reload simulation still recovers Old cleanly
    act(() => {
      useWorkbenchStore.setState(useWorkbenchStore.getInitialState(), true);
      store().hydrateFromStorage();
    });
    expect(store().savedWorkspaces.map((w) => w.name)).toEqual(["Old"]);
  });

  it("evicts KNOWN_POOLS cache before dropping old workspaces and restores workspaces when another key fails quota", () => {
    const oldWs = {
      id: "ws_old",
      name: "Old",
      savedAt: "2026-12-14T00:00:00.000Z",
      activePoolAddress: pool.address,
      graph: { nodes: [makeNode("c1")], edges: [] },
      dockLayout: null,
    };
    const newWs = {
      ...oldWs,
      id: "ws_new",
      name: "New",
      savedAt: "2026-12-15T00:00:00.000Z",
    };

    // Total quota fits [New, Old] ONLY after evicting KNOWN_POOLS_STORAGE_KEY
    const oldLen = JSON.stringify([oldWs]).length;
    const combinedLen = JSON.stringify([newWs, oldWs]).length;
    const { mock } = createQuotaStorage({ maxTotalChars: combinedLen + 100 });
    vi.spyOn(window, "localStorage", "get").mockReturnValue(mock);
    mock.setItem(WORKSPACES_STORAGE_KEY, JSON.stringify([oldWs]));
    mock.setItem(KNOWN_POOLS_STORAGE_KEY, "x".repeat(combinedLen - oldLen + 50)); // fits with Old, overflows [New, Old]

    const ok = store().setSavedWorkspaces([newWs, oldWs]);
    expect(ok).toBe(true);
    expect(mock.getItem(KNOWN_POOLS_STORAGE_KEY)).toBeNull();
    expect(JSON.parse(mock.getItem(WORKSPACES_STORAGE_KEY)!).map((w: { name: string }) => w.name)).toEqual([
      "New",
      "Old",
    ]);

    // Another key (GRAPH_STORAGE_KEY) tries to write an oversized payload exceeding total quota:
    // must fail cleanly and restore saved workspaces so reload never loses them!
    const oversizedGraph = "g".repeat(combinedLen + 500);
    expect(safeLocalStorageSet(GRAPH_STORAGE_KEY, oversizedGraph)).toBe(false);
    expect(mock.getItem(WORKSPACES_STORAGE_KEY)).not.toBeNull();
    expect(JSON.parse(mock.getItem(WORKSPACES_STORAGE_KEY)!).map((w: { name: string }) => w.name)).toEqual([
      "New",
      "Old",
    ]);

    // Reload recovers both New and Old
    useWorkbenchStore.setState(useWorkbenchStore.getInitialState(), true);
    store().hydrateFromStorage();
    expect(store().savedWorkspaces.map((w) => w.name)).toEqual(["New", "Old"]);
  });

  it("syncs RAM to the actually persisted list when partial eviction drops older workspaces to fit quota", () => {
    const oldWs = {
      id: "ws_old",
      name: "Old",
      savedAt: "2026-12-14T00:00:00.000Z",
      activePoolAddress: pool.address,
      graph: { nodes: [makeNode("c1")], edges: [] },
      dockLayout: null,
    };
    const lpNode: WhiteboardNodeItem = {
      ...makeNode("lp_node", "genui-app"),
      title: "SOL LP 90d",
      genUiApp: makeReplaySpec(),
    };
    const lpWs = {
      id: "ws_lp",
      name: "LP",
      savedAt: "2026-12-15T00:00:00.000Z",
      activePoolAddress: pool.address,
      graph: { nodes: [lpNode], edges: [] },
      dockLayout: null,
    };
    const lpOnlyLen = JSON.stringify([lpWs]).length;
    const bothLen = JSON.stringify([lpWs, oldWs]).length;
    expect(bothLen).toBeGreaterThan(lpOnlyLen);

    // Quota fits [LP] alone, but NOT [LP, Old]
    const { mock } = createQuotaStorage({ maxValueChars: lpOnlyLen + 10 });
    vi.spyOn(window, "localStorage", "get").mockReturnValue(mock);
    mock.setItem(WORKSPACES_STORAGE_KEY, JSON.stringify([oldWs]));

    expect(store().setSavedWorkspaces([lpWs, oldWs])).toBe(true);
    expect(store().savedWorkspaces.map((w) => w.name)).toEqual(["LP"]);
    expect(
      JSON.parse(mock.getItem(WORKSPACES_STORAGE_KEY)!).map((w: { name: string }) => w.name),
    ).toEqual(["LP"]);

    // Reload matches RAM exactly
    useWorkbenchStore.setState(useWorkbenchStore.getInitialState(), true);
    store().hydrateFromStorage();
    expect(store().savedWorkspaces.map((w) => w.name)).toEqual(["LP"]);
  });
});

describe("B20 · Corrupt snapshot missing strategySource.market.pools fails closed without crashing layout", () => {
  it("returns coverage without throwing in executionIssue/projectionReason/executionBinding/replayBindingIssue", () => {
    const valid = makeReplaySpec();
    expect(executionIssue(valid, pool)).toBeUndefined();

    const missingPools = structuredClone(valid);
    delete (missingPools.strategySource!.market as { pools?: unknown }).pools;

    expect(() => executionBinding(missingPools)).not.toThrow();
    expect(() => projectionReason(missingPools)).not.toThrow();
    expect(projectionReason(missingPools)).toBe("coverage");
    expect(executionIssue(missingPools, pool)).toBe("coverage");
    expect(() => replayBindingIssue(missingPools)).not.toThrow();

    const missingMarket = structuredClone(valid);
    delete (missingMarket.strategySource as { market?: unknown }).market;
    expect(() => executionBinding(missingMarket)).not.toThrow();
    expect(executionIssue(missingMarket, pool)).toBe("coverage");
    expect(() => replayBindingIssue(missingMarket)).not.toThrow();
  });

  it("isolates damaged GenUI tab in non-executable mode and keeps valid chart tab intact on restore", async () => {
    const validSpec = makeReplaySpec();
    const corruptSpec = structuredClone(validSpec);
    delete (corruptSpec.strategySource!.market as { pools?: unknown }).pools;

    const chartNode = makeNode("chart_1", "pool-root");
    const genUiNode: WhiteboardNodeItem = {
      ...makeNode("genui_bad", "genui-app"),
      title: "Broken Snapshot",
      genUiApp: corruptSpec,
    };

    localStorage.setItem(
      GRAPH_STORAGE_KEY,
      JSON.stringify({ nodes: [chartNode, genUiNode], edges: [] }),
    );
    client.setQueryData(["solana-pools", "top-solana"], { pools: [pool] });

    // Let Dockview mock render the actual GenUiPanel for genui-app nodes and a marker for pool-root
    dock.mockImplementation(({ graph, pools }) => (
      <div data-testid="dock-rendered">
        {graph.nodes.map((n) =>
          n.kind === "pool-root" ? (
            <div key={n.id} data-testid={`chart-tab-${n.id}`}>
              {n.title}
            </div>
          ) : n.kind === "genui-app" ? (
            <div key={n.id} data-testid={`genui-tab-${n.id}`}>
              <GenUiPanel
                node={n}
                title={n.title}
                spec={n.genUiApp}
                values={n.genUiValues ?? {}}
                pool={pools[0] ?? pool}
                mode="dock"
                onChangeValue={() => {}}
                onResetValues={() => {}}
              />
            </div>
          ) : null,
        )}
      </div>
    ));

    render(<DaNeonWorkbench />, { wrapper: Providers });
    await act(async () => {});

    // 1. Layout MUST NOT trip WorkbenchErrorBoundary
    expect(screen.queryByText("Workspace layout error")).toBeNull();
    expect(screen.queryByText(/Cannot read properties of undefined/i)).toBeNull();
    // 2. Valid chart tab is preserved and rendered
    expect(screen.getByTestId("chart-tab-chart_1")).toBeTruthy();
    // 3. Corrupt GenUI tab is isolated in non-executable mode
    const genUiTab = screen.getByTestId("genui-tab-genui_bad");
    expect(genUiTab).toBeTruthy();
    expect(within(genUiTab).getByRole("status").textContent).toMatch(/Analysis only/i);
    // 4. Stored graph is NOT wiped
    expect(localStorage.getItem(GRAPH_STORAGE_KEY)).not.toBeNull();
    const restoredGenUi = store().graph.nodes.find((n) => n.id === "genui_bad");
    expect(restoredGenUi?.genUiApp?.projectionOnly).toBe("coverage");
    expect(restoredGenUi?.genUiApp?.executionSteps).toEqual([]);
  });

  it("restores an intact GenUI snapshot normally without downgrading execution eligibility", async () => {
    const validSpec = makeReplaySpec();
    const chartNode = makeNode("chart_ok", "pool-root");
    const genUiNode: WhiteboardNodeItem = {
      ...makeNode("genui_ok", "genui-app"),
      title: "Valid Snapshot",
      genUiApp: validSpec,
    };

    localStorage.setItem(
      GRAPH_STORAGE_KEY,
      JSON.stringify({ nodes: [chartNode, genUiNode], edges: [] }),
    );
    store().hydrateFromStorage();

    const restored = store().graph.nodes.find((n) => n.id === "genui_ok");
    expect(restored?.genUiApp?.projectionOnly).toBeUndefined();
    expect(executionIssue(restored?.genUiApp, pool)).toBeUndefined();
  });

  it("also sanitizes corrupt saved workspace snapshots during hydrateFromStorage / /load", () => {
    const corruptSpec = structuredClone(makeReplaySpec());
    delete (corruptSpec.strategySource!.market as { pools?: unknown }).pools;
    localStorage.setItem(
      WORKSPACES_STORAGE_KEY,
      JSON.stringify([
        {
          id: "ws_corrupt",
          name: "CorruptWS",
          savedAt: "2026-12-15T00:00:00.000Z",
          activePoolAddress: pool.address,
          graph: {
            nodes: [
              makeNode("chart_keep", "pool-root"),
              { ...makeNode("genui_corrupt", "genui-app"), genUiApp: corruptSpec },
            ],
            edges: [],
          },
          dockLayout: null,
        },
      ]),
    );
    store().hydrateFromStorage();
    expect(store().savedWorkspaces).toHaveLength(1);
    const ws = store().savedWorkspaces[0];
    expect(ws.graph.nodes.map((n) => n.id)).toEqual(["chart_keep", "genui_corrupt"]);
    expect(ws.graph.nodes[1].genUiApp?.projectionOnly).toBe("coverage");
    expect(ws.graph.nodes[1].genUiApp?.executionSteps).toEqual([]);
  });
});
