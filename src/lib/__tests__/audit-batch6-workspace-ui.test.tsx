// @vitest-environment happy-dom
import React, { type ReactNode } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { TooltipProvider } from "@radix-ui/react-tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DaNeonWorkbench } from "@/components/workbench/DaNeonWorkbench";
import { DockviewWorkspace, type DockviewWorkspaceProps } from "@/components/workbench/DockviewWorkspace";
import { RightSidebar } from "@/components/workbench/right/RightSidebar";
import { buildMultiCompareQuery, ComparePanel, fetchMultiCompareCached, getCachedMultiCompare } from "@/panels/compare/ComparePanel";
import { ExecutionFlowPanel } from "@/panels/execution/ExecutionFlowPanel";
import { buildCrossIntelQuery, fetchCrossIntelCached, getCachedCrossIntel, WhalePanel } from "@/panels/whale/WhalePanel";
import { buildExecutionFlowFromGenUi } from "@/lib/execution-flow";
import { LanguageProvider } from "@/lib/i18n";
import { compileStrategyIR } from "@/lib/strategy-ir/compiler";
import { appendNodeToGraph } from "@/lib/strategy-ir/graph-builder";
import type { StrategyIR } from "@/lib/strategy-ir/schema";
import { PAXG_SOLANA_MINT, SOL_MINT, USDC_MINT } from "@/lib/solana-assets";
import {
  GRAPH_STORAGE_KEY,
  useWorkbenchStore,
  WORKSPACES_STORAGE_KEY,
  type SavedWorkspaceRecord,
} from "@/store/workbenchStore";
import type { SolanaPool } from "@/lib/types";
import { DEFAULT_NODE_PARAMS, type WhiteboardNodeItem } from "@/whiteboard/types";
import { PAXG_POOL, SOL_POOL } from "./helpers/pbt-strategy-ir-arbs";
import { solAuditFixture } from "./helpers/token-audit-fixture";

const dock = vi.hoisted(() => vi.fn<(props: DockviewWorkspaceProps) => ReactNode>(() => null));
const coinPicker = vi.hoisted(() => vi.fn<(props: { onRunSlashCommand?: (cmd: { kind: string; name?: string }) => void }) => ReactNode>(() => null));

vi.mock("next/dynamic", () => ({
  default: () => (props: DockviewWorkspaceProps) => ("graph" in props ? dock(props) : null),
}));
vi.mock("@/components/terminal/TerminalRightStats", () => ({
  TerminalRightStats: ({ pool }: { pool: SolanaPool | null }) => (
    <div data-testid="mock-swap-panel" data-pool-address={pool?.address ?? ""} data-symbol={pool?.baseSymbol ?? ""} />
  ),
}));
vi.mock("@/components/terminal/TerminalBottomTabs", () => ({ TerminalBottomTabs: () => null }));
vi.mock("@/components/terminal/TerminalHeaderStrip", () => ({ TerminalHeaderStrip: () => null }));
vi.mock("@/components/workbench/CoinPickerDropdown", () => ({
  CoinPickerDropdown: (props: { onRunSlashCommand?: (cmd: { kind: string; name?: string }) => void }) => coinPicker(props),
}));
vi.mock("@/components/workbench/right/PoolDiscovery", () => ({ PoolDiscovery: () => null }));
vi.mock("@/components/genui/DynamicGenUiRenderer", () => ({
  DynamicGenUiRenderer: () => null,
  MathVerifiedPopoverBadge: () => null,
}));
vi.mock("@/lib/live-tick-hub", () => ({
  useLiveMintTick: () => ({ priceUsd: null, prevPriceUsd: null, source: "coingecko", updatedAt: 0, isLive: false, tickSeq: 0 }),
  useLiveMintPrices: () => ({}),
  getMintTickSnapshot: () => ({ priceUsd: null, updatedAt: 0, source: "coingecko" }),
}));
vi.mock("sonner", () => ({
  toast: { info: vi.fn(), success: vi.fn(), warning: vi.fn(), error: vi.fn(), dismiss: vi.fn() },
}));

const store = useWorkbenchStore.getState;
const request = vi.fn<typeof fetch>();
const SOL_ADDR = "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE";
const PAXG_ADDR = "PaxgUnlisted11111111111111111111111111111111";

const solPool: SolanaPool = {
  ...SOL_POOL,
  address: SOL_ADDR,
  quotePriceUsd: 1,
  observation: { source: "coingecko-pro", observedAt: Date.now() },
  clmmObservation: {
    source: "solana-rpc",
    venue: "orca",
    address: SOL_ADDR,
    baseMint: SOL_MINT,
    quoteMint: USDC_MINT,
    observedAt: Date.now(),
    slot: 300_000_000,
  },
};

const paxgPool: SolanaPool = {
  ...PAXG_POOL,
  address: PAXG_ADDR,
  baseSymbol: "PAXG",
  baseMint: PAXG_SOLANA_MINT,
  quotePriceUsd: 1,
  observation: { source: "coingecko-pro", observedAt: Date.now() },
};

const mkNode = (id: string, kind: WhiteboardNodeItem["kind"] = "pool-root", poolAddress = SOL_ADDR): WhiteboardNodeItem => ({
  id,
  kind,
  title: id,
  poolAddress,
  collapsed: false,
  params: { ...DEFAULT_NODE_PARAMS },
});

let client: QueryClient;

function Providers({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={client}>
      <LanguageProvider>
        <TooltipProvider>{children}</TooltipProvider>
      </LanguageProvider>
    </QueryClientProvider>
  );
}

async function mountWorkbench(nodes: WhiteboardNodeItem[], edges: Array<{ id: string; source: string; target: string }> = []) {
  localStorage.setItem(GRAPH_STORAGE_KEY, JSON.stringify({ nodes, edges }));
  client.setQueryData(["solana-pools", "top-solana"], { pools: [solPool] });
  render(<DaNeonWorkbench />, { wrapper: Providers });
  await act(async () => {});
  if (screen.getByTestId("right-ai-sidebar").getAttribute("data-state") === "closed") {
    fireEvent.click(screen.getByTestId("toggle-ai-sidebar"));
  }
  const sidebar = within(screen.getByTestId("right-ai-sidebar"));
  return (prompt: string) => {
    fireEvent.change(sidebar.getByLabelText("Enter prompt or command"), { target: { value: prompt } });
    fireEvent.click(sidebar.getByRole("button", { name: "Send" }));
  };
}

async function startHeldStream(submit: () => void) {
  let writer!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      writer = controller;
    },
  });
  request.mockResolvedValueOnce(
    new Response(stream, {
      headers: {
        "Content-Type": "application/x-ndjson",
        Date: new Date(Date.now()).toUTCString(),
      },
    }),
  );
  act(submit);
  await waitFor(() => expect(stream.locked).toBe(true));
  return async (data: object) => {
    await act(async () => {
      writer.enqueue(
        new TextEncoder().encode(
          `${JSON.stringify({ type: "result", data: { reply: "Done", plannerSource: "local", toolTrace: [], ...data } })}\n`,
        ),
      );
      writer.close();
    });
    expect(stream.locked).toBe(false);
  };
}

beforeEach(() => {
  localStorage.setItem("daneon.locale", "en");
  client = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
  request.mockReset().mockRejectedValue(new Error("Unexpected request"));
  vi.stubGlobal("fetch", request);
  useWorkbenchStore.setState(useWorkbenchStore.getInitialState(), true);
});

afterEach(() => {
  cleanup();
  client.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  dock.mockReset();
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
  useWorkbenchStore.setState(useWorkbenchStore.getInitialState(), true);
});

describe("Batch 6 · M10: stale NDJSON stream never revives closed tab or overwrites newly loaded workspace", () => {
  it("keeps a Compare tab closed (and its edge pruned) when closed before a tail_chain stream finishes", async () => {
    const chart = mkNode("chart", "pool-root");
    const compare: WhiteboardNodeItem = {
      ...mkNode("compare_1", "multi-compare"),
      compareConfig: { symbols: ["SOL", "PAXG"] },
    };
    const oldEdge = { id: "e_chart_compare", source: "chart", target: "compare_1" };

    const send = await mountWorkbench([chart, compare], [oldEdge]);
    const finish = await startHeldStream(() => send("Create an LP strategy"));

    // User closes Compare while the stream is still in-flight
    act(() => store().removeNode("compare_1"));
    expect(store().graph.nodes.map((n) => n.id)).toEqual(["chart"]);

    // Server returns tail_chain built from the stale pre-close graph (containing stripped compare_1 + oldEdge)
    const lpNode = mkNode("genui_app_1", "genui-app");
    const lpEdge = { id: "e_chart_lp", source: "chart", target: "genui_app_1" };
    await finish({
      action: "tail_chain",
      newlyAddedNodeIds: ["genui_app_1"],
      nextGraph: {
        nodes: [
          chart,
          { id: "compare_1", kind: "multi-compare", title: "compare_1", poolAddress: SOL_ADDR, params: { ...DEFAULT_NODE_PARAMS } },
          lpNode,
        ],
        edges: [oldEdge, lpEdge],
      },
    });

    // Compare MUST stay closed and oldEdge MUST NOT be resurrected!
    expect(store().graph.nodes.map((n) => n.id)).toEqual(["chart", "genui_app_1"]);
    expect(store().graph.edges).toEqual([lpEdge]);
  });

  it("discards a stale stream from Workspace A after user loads BoardB with genui_app_1", async () => {
    const chartA = mkNode("chart_a", "pool-root");
    const boardBNode: WhiteboardNodeItem = {
      ...mkNode("genui_app_1", "genui-app", PAXG_ADDR),
      title: "BoardB Strategy",
    };
    const savedBoardB: SavedWorkspaceRecord = {
      id: "ws_b",
      name: "BoardB",
      savedAt: new Date().toISOString(),
      graph: { nodes: [boardBNode], edges: [] },
      activePoolAddress: PAXG_ADDR,
      dockLayout: null,
    };
    localStorage.setItem(WORKSPACES_STORAGE_KEY, JSON.stringify([savedBoardB]));

    const send = await mountWorkbench([chartA]);
    const finishA = await startHeldStream(() => send("Create SOL strategy"));

    // User loads BoardB via Coin Picker / launcher while stream A is still in-flight!
    act(() => {
      coinPicker.mock.calls.at(-1)?.[0].onRunSlashCommand?.({ kind: "load", name: "BoardB" });
    });
    expect(store().activeWorkspaceName).toBe("BoardB");
    expect(store().graph.nodes.map((n) => n.title)).toEqual(["BoardB Strategy"]);

    // Now stale stream A resolves with action: "replace" and colliding id "genui_app_1" + chartA!
    await finishA({
      action: "replace",
      newlyAddedNodeIds: ["chart_a_new", "genui_app_1"],
      nextGraph: {
        nodes: [
          mkNode("chart_a_new", "pool-root", SOL_ADDR),
          { ...mkNode("genui_app_1", "genui-app", SOL_ADDR), title: "Stale Workspace A Plan" },
        ],
        edges: [{ id: "e_stale", source: "chart_a_new", target: "genui_app_1" }],
      },
    });

    // BoardB MUST remain completely untouched!
    expect(store().activeWorkspaceName).toBe("BoardB");
    expect(store().graph.nodes).toHaveLength(1);
    expect(store().graph.nodes[0].title).toBe("BoardB Strategy");
    expect(store().graph.nodes[0].poolAddress).toBe(PAXG_ADDR);
  });
});

describe("Batch 6 · M11: orphaned ExecutionFlowPanel never binds to a different plan reusing the same node ID", () => {
  it("stays closed/view-only when genui_app_1 is replaced by PAXG with a different specId, and buildPlanGraph avoids reusing referenced IDs", () => {
    const now = Date.now();
    const solIr: StrategyIR = {
      mode: "token-audit",
      locale: "en",
      capital: { amount: 100, denomination: "usd", symbol: "USDC" },
      horizonDays: 30,
      shockRange: { minPct: -30, maxPct: 50 },
      wantsBacktest90d: false,
      leverageAllowed: false,
      legs: [{ id: "spot_main", kind: "spot", asset: "SOL", funding: { source: "wallet", weightPct: 100 } }],
    };
    const paxgIr: StrategyIR = {
      ...solIr,
      capital: { amount: 1200, denomination: "usd", symbol: "USDC" },
      legs: [{ id: "spot_main", kind: "spot", asset: "PAXG", funding: { source: "wallet", weightPct: 100 } }],
    };

    const solSpec = {
      ...compileStrategyIR(solIr, solAuditFixture(solPool, 100, now).evidence, { now }).spec,
      specId: "spec_SOL_A",
    };
    const paxgSpec = {
      ...compileStrategyIR(paxgIr, solAuditFixture(paxgPool, 1200, now).evidence, { now }).spec,
      specId: "spec_PAXG_B",
    };

    const origSolNode: WhiteboardNodeItem = {
      ...mkNode("genui_app_1", "genui-app", SOL_ADDR),
      title: "SOL 100",
      genUiApp: solSpec,
      genUiValues: {},
    };
    const flowConfig = buildExecutionFlowFromGenUi({
      genUiNode: origSolNode,
      pool: solPool,
      allPools: [solPool, paxgPool],
      isVi: false,
    });
    expect(flowConfig.specId).toBe("spec_SOL_A");
    expect(flowConfig.sourceGenUiNodeId).toBe("genui_app_1");

    const flowNode: WhiteboardNodeItem = {
      ...mkNode("exec_1", "execution-flow", SOL_ADDR),
      title: "Flow · SOL 100",
      executionFlowConfig: flowConfig,
    };

    // Planner appendNodeToGraph with orphaned flowNode MUST NOT reuse genui_app_1!
    const built = appendNodeToGraph({
      currentGraph: { nodes: [flowNode], edges: [] },
      poolAddress: PAXG_ADDR,
      pool: paxgPool,
      nodeKind: "genui-app",
      title: "PAXG 1200",
      edgeLabel: "Plan",
      genUiApp: paxgSpec,
    });
    expect(built.newlyAddedNodeIds[0]).not.toBe("genui_app_1");

    // Even if a different plan with specId B occupies node ID genui_app_1, ExecutionFlowPanel MUST NOT bind to PAXG 1200!
    const reusedPaxgNode: WhiteboardNodeItem = {
      ...mkNode("genui_app_1", "genui-app", PAXG_ADDR),
      title: "PAXG 1200",
      genUiApp: paxgSpec,
      genUiValues: {},
    };
    useWorkbenchStore.setState({
      pools: [solPool, paxgPool],
      activePoolAddress: PAXG_ADDR,
      graph: { nodes: [reusedPaxgNode, flowNode], edges: [] },
    });

    render(
      <ExecutionFlowPanel
        node={flowNode}
        pool={paxgPool}
        allPools={[solPool, paxgPool]}
        allNodes={[reusedPaxgNode, flowNode]}
      />,
      { wrapper: Providers },
    );

    expect(screen.getByText(/Linked simulation tab closed|Tab mô phỏng liên kết đã đóng/i)).toBeTruthy();
    expect(screen.queryByText(/PAXG 1200/)).toBeNull();
  });
});

describe("Batch 6 · M12: failed 503 hydration for selected PAXG pool never falls back Swap or AI to SOL", () => {
  it("keeps PAXG activePoolAddress for AI planner and blocks Swap with Retry instead of rendering SOL", async () => {
    request.mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/terminal/pool-full")) {
        return new Response(null, { status: 503 });
      }
      if (url.includes("/api/whiteboard-plan")) {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              new TextEncoder().encode(
                `${JSON.stringify({
                  type: "result",
                  data: { action: "reply", reply: "Ack", toolTrace: [], newlyAddedNodeIds: [], nextGraph: { nodes: [], edges: [] } },
                })}\n`,
              ),
            );
            controller.close();
          },
        });
        return new Response(stream, {
          headers: { "Content-Type": "application/x-ndjson", Date: new Date().toUTCString() },
        });
      }
      return Response.json({ pools: [solPool] });
    });

    dock.mockImplementation((props) => <DockviewWorkspace {...props} />);
    const send = await mountWorkbench([{ ...mkNode("paxg_chart", "pool-root", PAXG_ADDR), title: "PAXG / USDC" }]);

    await waitFor(() => expect(dock.mock.calls.at(-1)?.[0].failedHydratePools?.[PAXG_ADDR]).toContain("503"));
    const latestDockProps = dock.mock.calls.at(-1)![0];
    // Selected PAXG failed hydration -> activePool MUST be null (NOT SOL!), activePoolAddress MUST remain PAXG!
    expect(latestDockProps.activePool).toBeNull();
    expect(latestDockProps.activePoolAddress).toBe(PAXG_ADDR);
    // Mock swap panel MUST NOT be rendered with SOL!
    const swapEl = screen.queryByTestId("mock-swap-panel");
    expect(swapEl?.getAttribute("data-symbol") ?? "").not.toBe("SOL");

    // Sending a prompt to AI planner MUST pass PAXG activePoolAddress, NEVER SOL!
    act(() => send("Check this pool"));
    await waitFor(() => {
      const planCall = request.mock.calls.find(([u]) => String(u).includes("/api/whiteboard-plan"));
      expect(planCall).toBeDefined();
      const body = JSON.parse(String(planCall![1]?.body ?? "{}"));
      expect(body.activePoolAddress).toBe(PAXG_ADDR);
    });
  });
});

describe("Batch 6 · M13 & M14: Compare & Whale enforce per-key request order and origin-based remaining TTL", () => {
  it("prevents an older Compare response from overwriting a newer Refresh in both Map and QueryClient (1 fetch per Refresh)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const T = Date.UTC(2030, 6, 1, 10, 0, 0);
    vi.setSystemTime(T);
    const symbols = ["SOL", "JUP"];
    const key = buildMultiCompareQuery({ symbols });

    const makeCompare = (priceUsd: number, fetchedAtMs: number) => ({
      source: "coingecko-pro" as const,
      fetchedAt: new Date(fetchedAtMs).toISOString(),
      items: [
        {
          pool: { ...solPool, priceUsd },
          candles: [],
          rsi14: 50,
          volToTvl: 1,
          top10HolderPct: 10,
          holdersCount: 1000,
          tokenProgram: "spl-token",
          gtScore: 90,
          provenance: { solscanUrl: "", geckoTerminalUrl: "", coingeckoUrl: "" },
        },
      ],
    });

    const req1 = Promise.withResolvers<Response>();
    const req2 = Promise.withResolvers<Response>();
    request.mockReturnValueOnce(req1.promise).mockReturnValueOnce(req2.promise);

    // T + 29.5s: start initial fetch (req1 — slow, will return Old $111 later)
    vi.setSystemTime(T + 29_500);
    render(<ComparePanel mode="dock" symbols={symbols} />, { wrapper: Providers });
    expect(request).toHaveBeenCalledTimes(1);

    // T + 30.5s: user clicks Refresh (req2 — resolves FIRST with Fresh $222)
    vi.setSystemTime(T + 30_500);
    fireEvent.click(screen.getByRole("button", { name: /Refresh|Làm mới/i }));
    await waitFor(() => expect(request).toHaveBeenCalledTimes(2));

    const freshPayload = makeCompare(222, T + 30_500);
    await act(async () => {
      req2.resolve(Response.json(freshPayload, { headers: { Date: new Date(T + 30_500).toUTCString() } }));
    });
    expect((await screen.findAllByText("$222.00")).length).toBeGreaterThan(0);

    // Now older req1 resolves LATE with Old $111!
    const oldPayload = makeCompare(111, T + 29_500);
    await act(async () => {
      req1.resolve(Response.json(oldPayload, { headers: { Date: new Date(T + 29_500).toUTCString() } }));
    });
    await act(async () => {});

    // Neither UI, Map cache, nor QueryClient may regress to Old $111, and total requests must stay 2!
    expect(request).toHaveBeenCalledTimes(2);
    expect(screen.getAllByText("$222.00").length).toBeGreaterThan(0);
    expect(screen.queryByText("$111.00")).toBeNull();
    expect(getCachedMultiCompare(key)?.items[0].pool.priceUsd).toBe(222);
    expect((client.getQueryData(["multi-compare", key]) as { items?: Array<{ pool: { priceUsd: number } }> })?.items?.[0]?.pool.priceUsd).toBe(222);
  });

  it("prevents an older Whale response from overwriting a newer Refresh in both Map and QueryClient", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const T = Date.UTC(2030, 6, 1, 10, 5, 0);
    vi.setSystemTime(T);
    const symbol = "WHALE-RACE";
    const key = buildCrossIntelQuery({ symbol });

    const makeWhale = (pairName: string, fetchedAtMs: number) => ({
      pairName,
      source: "coingecko-pro" as const,
      fetchedAt: new Date(fetchedAtMs).toISOString(),
      priceUsd: 100,
      priceChange24h: 0,
      candles: [],
      spikes: [],
      timeline: [],
      topWhaleBuyers: [],
      tapeSummary: {
        totalTrades: 0,
        totalBuyUsd: 0,
        totalSellUsd: 0,
        buySharePct: 0,
        netFlowUsd: 0,
        gtScore: null,
        top10HolderPct: null,
        uniqueBuyers: 0,
        uniqueSellers: 0,
      },
      links: { geckoTerminalUrl: "", solscanTokenUrl: "", xLiveUrl: "" },
    });

    const req1 = Promise.withResolvers<Response>();
    const req2 = Promise.withResolvers<Response>();
    request.mockReturnValueOnce(req1.promise).mockReturnValueOnce(req2.promise);

    vi.setSystemTime(T + 29_500);
    render(<WhalePanel mode="dock" symbol={symbol} />, { wrapper: Providers });
    expect(request).toHaveBeenCalledTimes(1);

    vi.setSystemTime(T + 30_500);
    fireEvent.click(screen.getByRole("button", { name: /Refresh|Làm mới/i }));
    await waitFor(() => expect(request).toHaveBeenCalledTimes(2));

    await act(async () => {
      req2.resolve(
        Response.json(makeWhale("Fresh Whale", T + 30_500), {
          headers: { Date: new Date(T + 30_500).toUTCString() },
        }),
      );
    });
    expect(await screen.findByText("Fresh Whale")).toBeTruthy();

    await act(async () => {
      req1.resolve(
        Response.json(makeWhale("Old Whale", T + 29_500), {
          headers: { Date: new Date(T + 29_500).toUTCString() },
        }),
      );
    });
    await act(async () => {});

    expect(request).toHaveBeenCalledTimes(2);
    expect(screen.getByText("Fresh Whale")).toBeTruthy();
    expect(getCachedCrossIntel(key)?.pairName).toBe("Fresh Whale");
    expect((client.getQueryData(["cross-intel", key]) as { pairName?: string })?.pairName).toBe("Fresh Whale");
  });

  it("M14: does not grant a fresh 30s TTL to a 29s-old server-cached Compare or Whale payload", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const T = Date.UTC(2030, 6, 1, 11, 0, 0);

    // Server generated payload at T, served it at T + 29s (Date = T + 29s, fetchedAt = T)
    vi.setSystemTime(T + 29_000);
    const compareSymbols = ["M14A", "M14B"];
    const compareKey = buildMultiCompareQuery({ symbols: compareSymbols });
    const whaleSym = "M14W";
    const whaleKey = buildCrossIntelQuery({ symbol: whaleSym });

    request
      .mockResolvedValueOnce(
        Response.json(
          { source: "coingecko-pro", items: [], fetchedAt: new Date(T).toISOString() },
          { headers: { Date: new Date(T + 29_000).toUTCString() } },
        ),
      )
      .mockResolvedValueOnce(
        Response.json(
          {
            pairName: "M14W / USDC",
            source: "coingecko-pro",
            fetchedAt: new Date(T).toISOString(),
            priceUsd: 1,
            priceChange24h: 0,
            candles: [],
            spikes: [],
            timeline: [],
            topWhaleBuyers: [],
            tapeSummary: {
              totalTrades: 0,
              totalBuyUsd: 0,
              totalSellUsd: 0,
              buySharePct: 0,
              netFlowUsd: 0,
              gtScore: null,
              top10HolderPct: null,
              uniqueBuyers: 0,
              uniqueSellers: 0,
            },
            links: { geckoTerminalUrl: "", solscanTokenUrl: "", xLiveUrl: "" },
          },
          { headers: { Date: new Date(T + 29_000).toUTCString() } },
        ),
      );

    await fetchMultiCompareCached({ symbols: compareSymbols });
    await fetchCrossIntelCached({ symbol: whaleSym });

    // At T + 29.5s (age 29.5s < 30s): still cached
    vi.setSystemTime(T + 29_500);
    expect(getCachedMultiCompare(compareKey)).toBeDefined();
    expect(getCachedCrossIntel(whaleKey)).not.toBeNull();

    // At T + 30.001s (and T + 58.999s): MUST be expired (NOT given another 30s until T+59s!)
    vi.setSystemTime(T + 30_001);
    expect(getCachedMultiCompare(compareKey)).toBeUndefined();
    expect(getCachedCrossIntel(whaleKey)).toBeNull();

    vi.setSystemTime(T + 58_999);
    expect(getCachedMultiCompare(compareKey)).toBeUndefined();
    expect(getCachedCrossIntel(whaleKey)).toBeNull();
  });

  it("M13/M14 fallback: keeps fallback non-fresh and prevents an older coingecko-pro response from overwriting a newer fallback Refresh", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const T = Date.UTC(2030, 6, 1, 11, 30, 0);
    vi.setSystemTime(T);
    const symbols = ["FB1", "FB2"];
    const key = buildMultiCompareQuery({ symbols });

    const req1 = Promise.withResolvers<Response>();
    const req2 = Promise.withResolvers<Response>();
    request.mockReturnValueOnce(req1.promise).mockReturnValueOnce(req2.promise);

    render(<ComparePanel mode="dock" symbols={symbols} />, { wrapper: Providers });
    expect(request).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: /Refresh|Làm mới/i }));
    await waitFor(() => expect(request).toHaveBeenCalledTimes(2));

    const fallbackPayload = {
      source: "fallback" as const,
      fetchedAt: new Date(T).toISOString(),
      items: [],
    };
    await act(async () => {
      req2.resolve(Response.json(fallbackPayload, { headers: { Date: new Date(T).toUTCString() } }));
    });
    await waitFor(() => expect((client.getQueryData(["multi-compare", key]) as { source?: string })?.source).toBe("fallback"));

    // Fallback MUST NOT be cached as fresh in Map, and QueryClient must see it as stale
    expect(getCachedMultiCompare(key)).toBeUndefined();

    // Older coingecko-pro req1 finishes late -> MUST NOT overwrite newer fallback!
    const oldPro = {
      source: "coingecko-pro" as const,
      fetchedAt: new Date(T - 5_000).toISOString(),
      items: [],
    };
    await act(async () => {
      req1.resolve(Response.json(oldPro, { headers: { Date: new Date(T - 5_000).toUTCString() } }));
    });
    await act(async () => {});
    expect(getCachedMultiCompare(key)).toBeUndefined();
    expect((client.getQueryData(["multi-compare", key]) as { source?: string })?.source).toBe("fallback");
  });
});

describe("Batch 6 · N02: RightSidebar retains preferred 510px across 1440 -> 1024 -> 320 -> 1440 with zero SSR mismatch", () => {
  it("restores 510px after clamping at 1024px and collapsing at 320px, and hydrates SSR markup without mismatch", async () => {
    const sidebarElement = (
      <Providers>
        <RightSidebar
          open
          onClose={vi.fn()}
          graph={{ nodes: [], edges: [] }}
          activePoolAddress={SOL_ADDR}
          onPlanApplied={vi.fn()}
          onExplorePool={vi.fn()}
        />
      </Providers>
    );
    const ssrHtml = renderToString(sidebarElement);
    expect(ssrHtml).toContain('data-testid="right-ai-sidebar"');
    expect(ssrHtml).not.toContain("--ai-drawer-w");

    const width = vi.spyOn(window, "innerWidth", "get").mockReturnValue(1440);
    localStorage.setItem("daneon_ai_sidebar_width_v1", "510");

    // Verify hydrateRoot produces zero recoverable hydration mismatches even with 510 saved in localStorage
    const container = document.createElement("div");
    container.innerHTML = ssrHtml;
    document.body.appendChild(container);
    const hydrationErrors: unknown[] = [];
    let root: ReturnType<typeof hydrateRoot> | null = null;
    try {
      await act(async () => {
        root = hydrateRoot(container, sidebarElement, {
          onRecoverableError: (err) => hydrationErrors.push(err),
        });
      });
      await act(async () => {});
      expect(hydrationErrors).toHaveLength(0);
    } finally {
      await act(async () => {
        root?.unmount();
      });
      container.remove();
    }

    await mountWorkbench([mkNode("chart")]);
    const drawer = screen.getByTestId("right-ai-sidebar");
    const resize = (px: number) => {
      width.mockReturnValue(px);
      fireEvent(window, new Event("resize"));
      return drawer.style.getPropertyValue("--ai-drawer-w");
    };

    expect(drawer.style.getPropertyValue("--ai-drawer-w")).toBe("510px");
    expect(resize(1024)).toBe("491px");
    expect(resize(320)).toBe("");
    // Restoring to 1440 MUST return to preferred 510px (NOT stuck at 491px)!
    expect(resize(1440)).toBe("510px");
    expect(localStorage.getItem("daneon_ai_sidebar_width_v1")).toBe("510");
  });
});
