import { TooltipProvider } from "@radix-ui/react-tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useTicketQuote } from "@/components/terminal/right-panel/useTicketQuote";
import type { TerminalRightStatsProps } from "@/components/terminal/TerminalRightStats";
import { DaNeonWorkbench } from "@/components/workbench/DaNeonWorkbench";
import { DockviewWorkspace, type DockviewWorkspaceProps } from "@/components/workbench/DockviewWorkspace";
import { BreakingPointPanel } from "@/components/genui/BreakingPointPanel";
import { buildMultiCompareQuery, ComparePanel, fetchMultiCompareCached, getCachedMultiCompare } from "@/panels/compare/ComparePanel";
import { ExecutionFlowPanel } from "@/panels/execution/ExecutionFlowPanel";
import { GenUiPanel, type GenUiPanelProps } from "@/panels/genui/GenUiPanel";
import { TerminalPanel } from "@/panels/terminal/TerminalPanel";
import { buildCrossIntelQuery, fetchCrossIntelCached, WhalePanel } from "@/panels/whale/WhalePanel";
import {
  GRAPH_STORAGE_KEY, stripBulkyBacktestCandlesFromGraph, useWorkbenchStore, WORKSPACES_STORAGE_KEY,
} from "@/store/workbenchStore";
import { DEFAULT_NODE_PARAMS, type WhiteboardNodeItem } from "@/whiteboard/types";
import { buildGenUiMarketContext, evaluateGenUiApp, replayBindingIssue, type GenUiAppSpec } from "../genui-engine";
import { classify } from "../harness/advice";
import { readIntent } from "../harness/intent";
import { mismatch } from "../harness/intent-check";
import { LanguageProvider, LOCALE_STORAGE_KEY } from "../i18n";
import { useLiveMintTick } from "../live-tick-hub";
import { MAX_CLOCK_SKEW_MS } from "../clock-skew";
import { replayMarket } from "../genui/replay-series";
import { DAY_SEC, poolReplayPath } from "../market-risk/closed-candles";
import { compileStrategyIR } from "../strategy-ir/compiler";
import { executionIssue } from "../strategy-ir/execution-availability";
import { buildStarterFallbackIR } from "../strategy-ir/starter-fallback";
import { ticketParams } from "../ticket-quote";
import { PAXG_POOL, SOL_POOL } from "./helpers/pbt-strategy-ir-arbs";
import { solAuditFixture } from "./helpers/token-audit-fixture";

const dock = vi.hoisted(() => vi.fn<(props: DockviewWorkspaceProps) => ReactNode>(() => null));
vi.mock("next/dynamic", () => ({
  default: () => (props: DockviewWorkspaceProps | GenUiPanelProps) =>
    "graph" in props ? dock(props) : "spec" in props ? <GenUiPanel {...props} /> : null,
}));
vi.mock("@/components/terminal/TerminalRightStats", () => ({
  TerminalRightStats: ({ poolPriceStale, error, onRetry }: TerminalRightStatsProps) => (
    <button data-testid="stats-retry" data-stale={poolPriceStale} onClick={onRetry}>{error}</button>
  ),
}));
vi.mock("@/components/terminal/TerminalBottomTabs", () => ({ TerminalBottomTabs: () => null }));
vi.mock("@/components/terminal/TerminalHeaderStrip", () => ({ TerminalHeaderStrip: () => null }));
vi.mock("@/components/workbench/CoinPickerDropdown", () => ({ CoinPickerDropdown: () => null }));
vi.mock("@/components/workbench/right/PoolDiscovery", () => ({ PoolDiscovery: () => null }));
vi.mock("@/components/genui/DynamicGenUiRenderer", () => ({
  DynamicGenUiRenderer: () => null, MathVerifiedPopoverBadge: () => null,
}));
vi.mock("@/lib/live-tick-hub", () => ({
  useLiveMintTick: vi.fn(() => ({ priceUsd: null })),
  useLiveMintPrices: () => ({}),
  getMintTickSnapshot: () => ({ priceUsd: null }),
}));

const store = useWorkbenchStore.getState;
const request = vi.fn<typeof fetch>();
const poolAddress = "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE";
const pool = {
  ...SOL_POOL, address: poolAddress, quotePriceUsd: 1,
  clmmObservation: {
    source: "solana-rpc" as const, venue: "orca" as const, address: poolAddress,
    baseMint: SOL_POOL.baseMint, quoteMint: SOL_POOL.quoteMint, observedAt: Date.now(), slot: 44,
  },
};
const node = (id: string, kind: WhiteboardNodeItem["kind"] = "pool-root"): WhiteboardNodeItem => ({
  id, kind, title: id, poolAddress: pool.address, params: { ...DEFAULT_NODE_PARAMS },
});
let client: QueryClient;

beforeEach(() => {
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
  vi.mocked(useLiveMintTick).mockReset();
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
  useWorkbenchStore.setState(useWorkbenchStore.getInitialState(), true);
});

function Providers({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={client}><TooltipProvider>{children}</TooltipProvider></QueryClientProvider>;
}

async function workbench(nodes: WhiteboardNodeItem[] = [node("chart")]) {
  localStorage.setItem(GRAPH_STORAGE_KEY, JSON.stringify({ nodes, edges: [] }));
  client.setQueryData(["solana-pools", "top-solana"], { pools: [pool] });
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

describe("ticket quote freeze", () => {
  it("aborts an in-flight refresh, holds the receipt across TVL changes, and resumes with the latest query", async () => {
    vi.useFakeTimers();
    const { quote } = solAuditFixture(pool, 100);
    const query = (reserve: number) => ticketParams({ ...quote, amountRaw: quote.inAmount }, 6, 9, reserve, 25);
    const response = () =>
      Response.json(
        { fetchedAt: new Date(quote.observedAt).toISOString(), quote },
        { headers: { Date: new Date(Date.now()).toUTCString() } },
      );
    const pending = Promise.withResolvers<Response>();
    request.mockResolvedValueOnce(response()).mockReturnValueOnce(pending.promise).mockResolvedValueOnce(response());
    const { result, rerender } = renderHook(({ reserve, paused }) => useTicketQuote("order", query(reserve), paused),
      { initialProps: { reserve: 100, paused: false } });
    const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(300); });
    await tick();
    const receipt = result.current.jupiterQuote;
    expect(receipt?.observedAt).toBe(quote.observedAt);
    rerender({ reserve: 200, paused: false });
    await tick();
    expect(result.current.isQuoteFetching).toBe(true);
    rerender({ reserve: 200, paused: true });
    expect(request.mock.calls[1][1]?.signal?.aborted).toBe(true);
    expect(result.current.isQuoteFetching).toBe(false);
    rerender({ reserve: 300, paused: true });
    await act(async () => pending.resolve(response()));
    await tick();
    expect(request).toHaveBeenCalledTimes(2);
    expect(result.current.jupiterQuote).toBe(receipt);
    rerender({ reserve: 300, paused: false });
    await tick();
    expect(request).toHaveBeenCalledTimes(3);
    expect(request.mock.calls[2][0]).toContain("poolReserveUsd=300");
    expect(result.current.isQuoteFetching).toBe(false);
  });
});

function replaySpec(principal = "$1000") {
  const through = Math.floor(Date.now() / (DAY_SEC * 1000)) * DAY_SEC;
  const provider = "coingecko-pro" as const;
  const paths = {
    pair: poolReplayPath(pool.address, "day", "token", through - 1),
    baseUsd: poolReplayPath(pool.address, "day", "usd", through - 1),
    quoteUsd: poolReplayPath(pool.address, "day", "usd", through - 1, "quote"),
  };
  // A 90-day replay has an opening mark plus 90 daily closes.
  const ohlcvCandles = Array.from({ length: 91 }, (_, i) => ({
    t: through - (91 - i) * DAY_SEC, d: String(i), c: 100 + i, baseUsd: 100 + i, directQuoteUsd: 1, quoteUsd: 1,
  }));
  const ir = buildStarterFallbackIR(`Backtest SOL/USDC LP ±15% for 90 days with ${principal}`, "en");
  return compileStrategyIR(ir, {
    pools: [pool], primaryPool: pool, risk: null, jupiter: null, volatility: null,
    ohlcvCandles, ohlcvSource: provider,
    ohlcvMarket: { ...replayMarket(pool, DAY_SEC), paths, through, provider, requestedDays: 90 },
  }).spec;
}

const history = (spec: GenUiAppSpec) => spec.widgets.find(w => w.type === "historical-backtest")!;

describe("named workspaces", () => {
  it("keeps a bound 90-day replay through /save, storage hydration and /load", async () => {
    const spec = replaySpec();
    expect(history(spec).candles).toHaveLength(91);
    expect(replayBindingIssue(spec)).toBeUndefined();
    const simulation = { ...node("lp", "genui-app"), genUiApp: spec, sourcePrompt: "Original replay" };
    const send = await workbench([simulation]);
    send("/save LP");
    expect(JSON.parse(localStorage.getItem(WORKSPACES_STORAGE_KEY)!)[0].name).toBe("LP");
    act(() => {
      store().setGraph({ nodes: [node("other")], edges: [] });
      useWorkbenchStore.setState({ savedWorkspaces: [] });
      store().hydrateFromStorage();
    });
    send("/load LP");
    const restored = store().graph.nodes[0];
    expect(restored.sourcePrompt).toBe(simulation.sourcePrompt);
    expect(history(restored.genUiApp!).candles).toEqual(history(spec).candles);
    expect(replayBindingIssue(restored.genUiApp!)).toBeUndefined();
  });

  it("keeps at most 120 LP candles per widget, dropping gold and non-LP series without mutating the board", () => {
    const spec = replaySpec();
    const lp = history(spec);
    const candles = Array.from({ length: 120 }, (_, i) => lp.candles[i % 91]);
    const goldCandles = [{ t: 1, c: 5 }];
    const widgets = [
      { ...lp, candles, goldCandles },
      { ...lp, candles: [...candles, candles[0]] },
      { ...lp, strategy: "dca" as const, goldCandles },
    ];
    const graph = { nodes: [{ ...node("lp", "genui-app"), genUiApp: { ...spec, widgets } }], edges: [] };
    const saved = stripBulkyBacktestCandlesFromGraph(graph).nodes[0].genUiApp!.widgets;
    expect(saved).toMatchObject([{ candles }, { candles: [] }, { candles: [] }]);
    expect(saved.every(w => !("goldCandles" in w))).toBe(true);
    expect(widgets[0].goldCandles).toEqual(goldCandles);
    expect(widgets[1].candles).toHaveLength(121);
    const unchanged = { nodes: [{ ...node("small", "genui-app"), genUiApp: spec }], edges: [] };
    expect(stripBulkyBacktestCandlesFromGraph(unchanged)).toBe(unchanged);
  });

  it("shows the real /load failure instead of the optimistic localized response", async () => {
    const send = await workbench();
    send("/load nonexistent");
    expect(screen.getByText('Workspace "nonexistent" not found.')).toBeTruthy();
    expect(screen.queryByText(/Loaded workspace/)).toBeNull();
  });
});

async function startPlan(submit: () => void) {
  let writer!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({ start(controller) { writer = controller; } });
  request.mockResolvedValueOnce(new Response(stream, { headers: { "Content-Type": "application/x-ndjson" } }));
  act(submit);
  await waitFor(() => expect(stream.locked).toBe(true));
  return async (result: object) => {
    const data = { reply: "Planner response", plannerSource: "local", toolTrace: [], ...result };
    await act(async () => {
      writer.enqueue(new TextEncoder().encode(JSON.stringify({ type: "result", data }) + "\n"));
      writer.close();
    });
    expect(stream.locked).toBe(false);
  };
}

describe("planner responses", () => {
  it.each(["tail_chain", "branch"])("keeps concurrent tabs and edges during %s and renders one retry notice", async action => {
    const chart = node("chart");
    const send = await workbench([chart]);
    const finish = await startPlan(() => send("  Create a simulation  "));
    const other = node("other", "multi-compare");
    const localEdge = { id: "local", source: chart.id, target: other.id };
    act(() => {
      store().setGraph({ nodes: [chart, other], edges: [localEdge] });
      store().setSelectedNodeId(other.id);
    });
    const plan = node("plan", "genui-app");
    const planEdge = { id: "planEdge", source: chart.id, target: plan.id };
    await finish({
      action, newlyAddedNodeIds: [plan.id], nextGraph: { nodes: [chart, plan], edges: [planEdge] },
      fallbackNotice: { isFallback: true, tier: "preset-fallback", reason: "timeout" },
      mathAudit: action === "branch" ? { verified: false, checksPassed: 0, checksTotal: 1 } : null,
    });
    expect(screen.getByText("Planner response")).toBeTruthy();
    expect(screen.getAllByText("AI timed out.")).toHaveLength(1);
    expect(screen.getByTestId("chat-retry-ai-btn")).toBeTruthy();
    expect(store().graph.nodes).toEqual(expect.arrayContaining([chart, other, { ...plan, sourcePrompt: "Create a simulation" }]));
    expect(store().graph.edges).toEqual([planEdge, localEdge]);
    expect(store().selectedNodeId).toBe(plan.id);
  });

  it("keeps the cold-start chart and attaches the new plan to the matching local root", async () => {
    const send = await workbench([node("placeholder", "new-tab")]);
    const finish = await startPlan(() => send("Model the pool"));
    const chart = node("bootstrapped");
    act(() => store().setGraph({ nodes: [chart], edges: [] }));
    await finish({
      action: "replace", newlyAddedNodeIds: ["server", "plan"],
      nextGraph: { nodes: [node("server"), node("plan", "genui-app")],
        edges: [{ id: "edge", source: "server", target: "plan" }] },
    });
    expect(store().graph.nodes.map(n => n.id)).toEqual(["bootstrapped", "plan"]);
    expect(store().graph.edges).toEqual([{ id: "edge", source: chart.id, target: "plan" }]);
  });

  it("reuses only the requested launcher and remaps its links when the chart opens mid-stream", async () => {
    const launcher = node("launcher", "new-tab");
    const other = node("other", "new-tab");
    await workbench([launcher, other]);
    const finish = await startPlan(() => dock.mock.calls.at(-1)![0].onTransformNewTabWithPrompt(launcher.id, "Model the pool"));
    const chart = node("chart");
    act(() => store().setGraph({ nodes: [chart, launcher, other], edges: [] }));
    await finish({
      action: "replace", newlyAddedNodeIds: ["server", "plan"],
      nextGraph: { nodes: [node("server"), node("plan", "genui-app")],
        edges: [{ id: "edge", source: "server", target: "plan" }] },
    });
    expect(store().graph.nodes).toEqual([chart, other, { ...node("launcher", "genui-app"), title: "plan", sourcePrompt: "Model the pool" }]);
    expect(store().graph.edges).toEqual([{ id: "edge", source: chart.id, target: launcher.id }]);
    expect(store().selectedNodeId).toBe(launcher.id);
  });

  it("keeps the original prompt through edits", async () => {
    const plan = { ...node("plan", "genui-app"), sourcePrompt: "Simulate the pool", genUiApp: replaySpec() };
    const send = await workbench([plan]);
    const finish = await startPlan(() => send("Rename the analysis"));
    const patch = { ...plan, title: "Updated", sourcePrompt: undefined };
    await finish({ action: "update_genui", updatedNodeId: plan.id, nextGraph: { nodes: [patch], edges: [] } });
    expect(store().graph.nodes[0]).toMatchObject({ title: "Updated", sourcePrompt: plan.sourcePrompt });
  });

  it.each(["update_genui", "mutate_params", "pinned"])("rejects a stale %s response after a slider change", async action => {
    const plan = { ...node("plan", "genui-app"), genUiApp: replaySpec() };
    const send = await workbench([plan]);
    const late = await startPlan(() => {
      if (action !== "pinned") return send("Rename this analysis");
      dock.mock.calls.at(-1)![0].onSubmitPinnedEdit!(plan.id, {
        id: "step", kind: "execution-step", label: "Step", shortTypeLabel: "Step", contextSnippet: "LP",
      }, "Explain this step");
    });
    act(() => store().updateNode(plan.id, { genUiValues: { rangePct: 18 } }));
    await late({ action: action === "pinned" ? "branch" : action, updatedNodeId: plan.id,
      nextGraph: { nodes: [{ ...plan, title: "Late" }], edges: [] } });
    expect(screen.getByText(/Your board or sliders changed/)).toBeTruthy();
    expect(store().graph.nodes[0]).toMatchObject({ title: "plan", genUiValues: { rangePct: 18 } });
  });

  it("does not resurrect an explicitly replaced wallet or its dangling links", async () => {
    const old = { ...node("old", "genui-app"), title: "Rebalance · Demo" };
    const other = { ...node("other", "genui-app"), title: "Rebalance · Demo 2" };
    const chart = node("chart");
    const send = await workbench([chart, old, other]);
    act(() => store().setGraph({ nodes: [chart, old, other], edges: [{ id: "old", source: chart.id, target: old.id }] }));
    const finish = await startPlan(() => send("Review my wallet"));
    const wallet = { ...old, id: "new", genUiApp: { widgets: [{ type: "holdings-audit", walletLabel: "Demo" }] } };
    await finish({ action: "tail_chain", newlyAddedNodeIds: ["new"], nextGraph: { nodes: [chart, wallet], edges: [] } });
    expect(store().graph.nodes.map(n => n.id).sort()).toEqual(["chart", "new", "other"]);
    expect(store().graph.edges).toEqual([]);
  });
});

function auditSpec(at: number) {
  const snapshot = { ...pool, observation: { source: "coingecko-pro" as const, observedAt: at },
    clmmObservation: { ...pool.clmmObservation, observedAt: at } };
  const { evidence } = solAuditFixture(snapshot, 100, at);
  const ir = buildStarterFallbackIR("Simulate buying SOL with 100 USDC", "en");
  return compileStrategyIR(ir, evidence, { now: at }).spec;
}

describe("simulation and execution tabs", () => {
  it("sends the saved prompt once through Dockview and chat and refreshes the stale tab in place without duplicating it", async () => {
    client.setQueryData(["terminal-pool-full", pool.address], { stale: false });
    dock.mockImplementation(props => <DockviewWorkspace {...props} />);
    const sourcePrompt = "Simulate buying SOL with 100 USDC";
    const original = { ...node("old", "genui-app"), genUiApp: auditSpec(Date.now() - 31_000), sourcePrompt };
    await workbench([original]);
    const button = await screen.findByTestId<HTMLButtonElement>("genui-refresh-plan-btn");
    const finish = await startPlan(() => fireEvent.click(button));
    expect(button.disabled).toBe(true);
    expect(request).toHaveBeenCalledOnce();
    expect(request.mock.calls[0][0]).toBe("/api/whiteboard-plan");
    expect(JSON.parse(String(request.mock.calls[0][1]?.body)).prompt).toBe(sourcePrompt);
    const refreshed = { ...node("new", "genui-app"), genUiApp: auditSpec(Date.now()) };
    await finish({ action: "tail_chain", newlyAddedNodeIds: ["new"], nextGraph: { nodes: [original, refreshed], edges: [] } });
    expect(store().graph.nodes).toHaveLength(1);
    const [current] = store().graph.nodes;
    expect(current.id).toBe("old");
    expect(executionIssue(original.genUiApp, pool)).toBe("stale");
    expect(executionIssue(current.genUiApp, pool)).toBeUndefined();
    expect(current.sourcePrompt).toBe(sourcePrompt);
    expect(store().selectedNodeId).toBe("old");
  });

  it("discards a refresh response if the user closed the stale tab while the refresh request was in-flight (M10)", async () => {
    client.setQueryData(["terminal-pool-full", pool.address], { stale: false });
    dock.mockImplementation(props => <DockviewWorkspace {...props} />);
    const sourcePrompt = "Simulate buying SOL with 100 USDC";
    const chart = node("chart");
    const original = {
      ...node("old", "genui-app"),
      genUiApp: { ...auditSpec(Date.now() - 31_000), specId: "spec_stale_1" },
      sourcePrompt,
    };
    await workbench([original, chart]);
    const button = await screen.findByTestId<HTMLButtonElement>("genui-refresh-plan-btn");
    const finish = await startPlan(() => fireEvent.click(button));

    // User closes the stale tab before the refresh stream finishes
    act(() => store().removeNode("old"));
    expect(store().graph.nodes.map(n => n.id)).toEqual(["chart"]);

    const refreshed = {
      ...node("new", "genui-app"),
      genUiApp: { ...auditSpec(Date.now()), specId: "spec_fresh_2" },
    };
    await finish({
      action: "tail_chain",
      newlyAddedNodeIds: ["new"],
      nextGraph: { nodes: [chart, original, refreshed], edges: [] },
    });

    // Closed tab MUST NOT resurrect or spawn a duplicate tab
    expect(store().graph.nodes.map(n => n.id)).toEqual(["chart"]);
  });

  it("keeps a popped-out ExecutionFlowPanel bound to the old specId disconnected when Refresh plan replaces the parent tab in-place (M11)", async () => {
    client.setQueryData(["terminal-pool-full", pool.address], { stale: false });
    dock.mockImplementation(props => <DockviewWorkspace {...props} />);
    const sourcePrompt = "Simulate buying SOL with 100 USDC";
    const oldSpec = { ...auditSpec(Date.now() - 31_000), specId: "spec_old_1" };
    const original = { ...node("old", "genui-app"), genUiApp: oldSpec, sourcePrompt };
    const poppedFlow = {
      ...node("flow_1", "execution-flow"),
      title: "Flow · Audit",
      executionFlowConfig: {
        titleVi: "Quy trình",
        titleEn: "Flow",
        baseSymbol: "SOL",
        baseMint: pool.baseMint,
        poolAddress: pool.address,
        sourceGenUiNodeId: "old",
        specId: "spec_old_1",
        steps: [],
        edges: [],
      },
    };
    await workbench([original, poppedFlow]);
    const button = await screen.findByTestId<HTMLButtonElement>("genui-refresh-plan-btn");
    const finish = await startPlan(() => fireEvent.click(button));
    const freshSpec = { ...auditSpec(Date.now()), specId: "spec_fresh_2" };
    const refreshed = { ...node("new", "genui-app"), genUiApp: freshSpec };
    await finish({
      action: "tail_chain",
      newlyAddedNodeIds: ["new"],
      nextGraph: { nodes: [original, poppedFlow, refreshed], edges: [] },
    });

    // Still 1 simulation tab (in-place updated) + 1 old popped flow tab
    const genNodes = store().graph.nodes.filter(n => n.kind === "genui-app");
    expect(genNodes).toHaveLength(1);
    expect(genNodes[0].id).toBe("old");
    expect(genNodes[0].genUiApp?.specId).toBe("spec_fresh_2");
    // Old popped flow still pins spec_old_1 -> M11 keeps it disconnected from spec_fresh_2
    const flowNode = store().graph.nodes.find(n => n.id === "flow_1")!;
    expect(flowNode.executionFlowConfig?.specId).toBe("spec_old_1");
    render(
      <ExecutionFlowPanel node={flowNode} pool={pool} allPools={[pool]} allNodes={store().graph.nodes} />,
      { wrapper: Providers },
    );
    expect(screen.getByText(/Linked simulation tab closed/i)).toBeTruthy();
  });

  it("runs the original prompt only on stale data and disables refresh during a request", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const at = Date.now();
    const spec = auditSpec(at);
    expect(executionIssue(spec, pool, at)).toBeUndefined();
    vi.setSystemTime(at + 31_000);
    expect(executionIssue(spec, pool)).toBe("stale");
    const run = vi.fn();
    const props = {
      node: { ...node("audit", "genui-app"), genUiApp: spec, sourcePrompt: "  Original request  " },
      spec, pool, title: "Audit", values: {}, mode: "dock" as const, onChangeValue: vi.fn(), onRunPrompt: run,
    };
    const view = render(<GenUiPanel {...props} isAiRunning />, { wrapper: Providers });
    const refresh = () => screen.getByTestId<HTMLButtonElement>("genui-refresh-plan-btn");
    expect(refresh().disabled).toBe(true);
    view.rerender(<GenUiPanel {...props} />);
    fireEvent.click(refresh());
    expect(run).toHaveBeenCalledExactlyOnceWith("Original request");
    expect(executionIssue(spec, pool)).toBe("stale");
    view.rerender(<GenUiPanel {...props} spec={auditSpec(Date.now())} />);
    expect(screen.queryByTestId("genui-refresh-plan-btn")).toBeNull();
  });

  it.each(["en", "vi"] as const)("routes legacy prompts through the %s planner with the saved controls", async locale => {
    vi.useFakeTimers({ toFake: ["Date"] });
    localStorage.setItem(LOCALE_STORAGE_KEY, locale);
    const run = vi.fn<(prompt: string) => void>();
    const audit = auditSpec(Date.now());
    const replay = replaySpec();
    const tokenReplay = replaySpec("1.125 SOL");
    const budget = compileStrategyIR(buildStarterFallbackIR("$1000 with $100 max loss on a 25% crash", "en"), {
      primaryPool: pool, pools: [pool, PAXG_POOL], risk: null, jupiter: null, volatility: null,
    }).spec;
    vi.setSystemTime(Date.now() + 121_000);
    for (const spec of [audit, replay, tokenReplay, budget]) expect(executionIssue(spec, pool)).toBe("stale");
    const capitalUsd = 700.125;
    const fallback = (spec: GenUiAppSpec) => (
      <LanguageProvider>
        <GenUiPanel title="Legacy" mode="dock" spec={spec} pool={pool} onChangeValue={vi.fn()} onRunPrompt={run}
          values={{ capitalUsd, rangePct: 12, maxLossBudgetUsd: 70 }} />
      </LanguageProvider>
    );
    const view = render(fallback(audit), { wrapper: Providers });
    await act(async () => {});
    const check = (expected: object) => {
      const refresh = screen.getByTestId("genui-refresh-plan-btn");
      expect(refresh.textContent).toBe(locale === "vi" ? "Cập nhật dữ liệu" : "Refresh plan");
      fireEvent.click(refresh);
      const prompt = run.mock.calls.at(-1)![0];
      const intent = readIntent(prompt, locale);
      const ir = buildStarterFallbackIR(prompt, locale);
      expect(classify(intent), prompt).toEqual({});
      expect(mismatch(intent, ir), prompt).toBeUndefined();
      expect(ir, prompt).toMatchObject(expected);
    };
    check({ mode: "token-audit", capital: { amount: capitalUsd, symbol: "USDC" },
      legs: [{ asset: "SOL", stopLossPct: 15, takeProfitPct: 35 }] });
    view.rerender(fallback(replay));
    check({ wantsBacktest90d: true, horizonDays: 90, capital: { amount: capitalUsd, denomination: "usd" },
      legs: [{ kind: "clmm-lp", baseAsset: "SOL", quoteAsset: "USDC", lowerPct: 12, upperPct: 12 }] });
    view.rerender(fallback(tokenReplay));
    check({ wantsBacktest90d: true, capital: { amount: 1.125, denomination: "token", symbol: "SOL" } });
    view.rerender(fallback(budget));
    check({ mode: "strategy", maxLossUsd: 70, crashShockPct: -25, capital: { amount: capitalUsd } });
    const holdings = (walletLabel: string): GenUiAppSpec => ({
      ...audit, strategySource: undefined, projectionOnly: "stale",
      widgets: [{ type: "holdings-audit", title: "Wallet", walletLabel, items: [] }],
    });
    view.rerender(fallback(holdings("Demo")));
    check({ mode: "wallet-audit", targetWallet: "demo" });
    view.rerender(fallback(holdings("toly.sol")));
    check({ mode: "wallet-audit", targetWallet: "toly.sol" });
    view.rerender(fallback(holdings("ABCD…1234")));
    expect(screen.queryByTestId("genui-refresh-plan-btn")).toBeNull();
  });

  it("shows an empty state instead of an executable detached flow", () => {
    render(<ExecutionFlowPanel node={node("flow", "execution-flow")} pool={pool} allPools={[pool]} allNodes={[]} />,
      { wrapper: Providers });
    expect(screen.getByText("Linked simulation tab closed")).toBeTruthy();
    expect(screen.queryByText(/0\s*\/\s*0/)).toBeNull();
  });
});

describe("daily history at UTC midnight", () => {
  it.each([
    ["previous UTC day", -50_000, -DAY_SEC, true],
    ["lagging clock", -MAX_CLOCK_SKEW_MS, 0, true],
    ["outside skew window", -MAX_CLOCK_SKEW_MS - 1, 0, false],
    ["expired", -300_001, -DAY_SEC, false],
    ["future", 1_001, 0, false],
  ] as const)("checks the observation day and freshness for %s", (_label, offset, day, valid) => {
    const midnight = Date.UTC(2030, 1, 1);
    const now = midnight + 1_000;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    const spec = auditSpec(now);
    const market = buildGenUiMarketContext(pool);
    const evaluated = evaluateGenUiApp(spec, {}, market);
    const through = midnight / 1000 + day;
    const bars = Array.from({ length: 90 }, (_, i) => ({
      time: through - (90 - i) * DAY_SEC, low: 100, high: 160, close: 130,
    }));
    client.setQueryData(["market-risk", "thresholds", { pool: pool.address, mint: pool.baseMint, quote: pool.quoteMint }], {
      pool: { address: pool.address, base: pool.baseMint, quote: pool.quoteMint, price: pool.priceUsd, observedAt: now },
      history: { observedAt: midnight + offset, through, source: "coingecko-pro", bars, pairs: 89, sigma: 0 },
    });
    render(<BreakingPointPanel {...{ spec, evaluated, market, pool, now }} />, { wrapper: Providers });
    expect(Boolean(screen.queryByText(/CoinGecko Pro · 90\/90 days/))).toBe(valid);
    expect(Boolean(screen.queryByText(/Fresh daily candles unavailable/))).toBe(!valid);
    expect(request).not.toHaveBeenCalled();
  });
});

describe("panel caches and live ticks", () => {
  it("keeps Compare's original fetch time, updates rows 5–6 and evicts at the TTL boundary", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const start = Date.now();
    const symbols = ["A1", "A2", "A3", "A4", "A5", "A6"];
    const key = buildMultiCompareQuery({ symbols });
    const items = symbols.map(symbol => ({
      pool: { ...pool, address: "pool-" + symbol, baseMint: "mint-" + symbol, baseSymbol: symbol },
      candles: [], rsi14: null, volToTvl: null, top10HolderPct: null, holdersCount: null,
      tokenProgram: "spl-token", gtScore: null, provenance: { solscanUrl: "", geckoTerminalUrl: "", coingeckoUrl: "" },
    }));
    request.mockResolvedValueOnce(Response.json({ source: "coingecko-pro", items, fetchedAt: new Date(start).toISOString() }));
    const cached = await fetchMultiCompareCached({ symbols });
    vi.setSystemTime(start + 29_999);
    expect(getCachedMultiCompare(key)).toBe(cached);
    vi.mocked(useLiveMintTick).mockImplementation(mint => ({
      updatedAt: start, source: "fixture", error: null,
      priceUsd: mint === "mint-A5" ? 505 : mint === "mint-A6" ? 606 : null,
    }));
    const view = render(<ComparePanel mode="dock" symbols={symbols} />, { wrapper: Providers });
    expect(screen.getByText("$505.00")).toBeTruthy();
    expect(screen.getByText("$606.00")).toBeTruthy();
    expect(client.getQueryState(["multi-compare", key])?.dataUpdatedAt).toBe(start);
    expect(request).toHaveBeenCalledOnce();
    view.unmount();
    vi.setSystemTime(start + 30_000);
    expect(getCachedMultiCompare(key)).toBeUndefined();
    vi.setSystemTime(start);
    expect(getCachedMultiCompare(key)).toBeUndefined();
  });

  it.each(["coingecko-pro", "fallback"])("refreshes Whale once and publishes the %s response", async source => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const start = Date.now();
    const symbol = "WHALE-" + source;
    const key = buildCrossIntelQuery({ symbol });
    const data = {
      pairName: "Initial snapshot", source: "coingecko-pro", fetchedAt: new Date(start).toISOString(),
      priceUsd: 12, priceChange24h: 0, candles: [], spikes: [], timeline: [], topWhaleBuyers: [],
      tapeSummary: { totalTrades: 0, totalBuyUsd: 0, totalSellUsd: 0, buySharePct: 0, netFlowUsd: 0,
        gtScore: null, top10HolderPct: null, uniqueBuyers: 0, uniqueSellers: 0 },
      links: { geckoTerminalUrl: "", solscanTokenUrl: "", xLiveUrl: "" },
    };
    request.mockResolvedValueOnce(Response.json(data));
    await fetchCrossIntelCached({ symbol });
    vi.setSystemTime(start + 25_000);
    render(<WhalePanel mode="dock" symbol={symbol} />, { wrapper: Providers });
    expect(client.getQueryState(["cross-intel", key])?.dataUpdatedAt).toBe(start);
    const fresh = { ...data, pairName: "Refreshed snapshot", source };
    request.mockResolvedValueOnce(Response.json(fresh));
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(await screen.findByText("Refreshed snapshot")).toBeTruthy();
    expect(client.getQueryData(["cross-intel", key])).toEqual(fresh);
    expect(request).toHaveBeenCalledTimes(2);
  });
});

describe("pool hydration and layout", () => {
  function snapshot(address: string, server = Math.floor(Date.now() / 1000) * 1000) {
    return Response.json({ poolDetail: {
      ...pool, address, baseToken: { address: pool.baseMint, symbol: pool.baseSymbol },
      quoteToken: { address: pool.quoteMint, symbol: pool.quoteSymbol },
      observation: { source: "coingecko-pro", observedAt: server - 2_000 },
    } }, { headers: { Date: new Date(server).toUTCString() } });
  }

  it("localizes saved Risk Check titles before generic Check titles in Dockview", async () => {
    localStorage.setItem(LOCALE_STORAGE_KEY, "vi");
    client.setQueryData(["terminal-pool-full", pool.address], { stale: false });
    dock.mockImplementation(props => <LanguageProvider><DockviewWorkspace {...props} /></LanguageProvider>);
    await workbench([
      { ...node("risk", "genui-app"), title: "SOL Risk Check · Pre-Trade" },
      { ...node("check", "genui-app"), title: "JUP Check · Risk Audit" },
      { ...node("wallet", "genui-app"), title: "Rebalance · Demo Wallet" },
    ]);
    const tabs = within(screen.getByTestId("dockview-workspace"));
    expect(await tabs.findByText("Đánh giá rủi ro SOL · Trước giao dịch")).toBeTruthy();
    expect(tabs.getByText("Đánh giá JUP · Kiểm tra rủi ro")).toBeTruthy();
    expect(tabs.getByText("Tái cân bằng Ví Demo")).toBeTruthy();
  });

  it("retains the desktop preference across a narrow mount, resize and restore", async () => {
    const width = vi.spyOn(window, "innerWidth", "get").mockReturnValue(280);
    localStorage.setItem("daneon_ai_sidebar_width_v1", "510");
    await workbench();
    const drawer = screen.getByTestId("right-ai-sidebar");
    const resize = (size: number) => {
      width.mockReturnValue(size);
      fireEvent(window, new Event("resize"));
      return drawer.style.getPropertyValue("--ai-drawer-w");
    };
    expect(drawer.style.getPropertyValue("--ai-drawer-w")).toBe("");
    expect(resize(1440)).toBe("510px");
    expect(resize(320)).toBe("");
    expect(resize(1440)).toBe("510px");
    expect(resize(1024)).toBe("491px");
    expect(localStorage.getItem("daneon_ai_sidebar_width_v1")).toBe("510");
  });

  it("pauses failed hydration until Retry and normalizes the successful response against HTTP Date", async () => {
    dock.mockImplementation(props => <DockviewWorkspace {...props} />);
    client.setQueryData(["terminal-pool-full", pool.address], { stale: false });
    const address = "missing";
    // Keep the chart's independent query warm so only registry hydration needs a request.
    client.setQueryData(["terminal-pool-full", address], { stale: false });
    request.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await workbench([{ ...node("custom"), poolAddress: address }]);
    const alert = (await screen.findByText("Failed to load custom")).closest<HTMLElement>('[role="alert"]')!;
    expect(alert.textContent).toContain("HTTP 503");
    act(() => store().updateNode("custom", { title: "Renamed" }));
    expect(request).toHaveBeenCalledOnce();
    const server = Math.floor(Date.now() / 1000) * 1000 + 10_000;
    request.mockResolvedValueOnce(snapshot(address, server));
    fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(store().pools.some(p => p.address === address)).toBe(true));
    expect(store().pools.find(p => p.address === address)?.observation?.observedAt).toBeLessThanOrEqual(Date.now() - 2_000);
    expect(screen.queryByText("HTTP 503")).toBeNull();
    expect(dock.mock.calls.at(-1)![0].failedHydratePools).toEqual({});
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("hydrates concurrent tabs once each and keeps distinct failures across graph changes", async () => {
    const failures = { stale: "Stale pool snapshot", absent: "Pool metadata unavailable", network: "Offline" };
    request.mockImplementation(async url => {
      const address = new URL(String(url), "http://localhost").searchParams.get("pool");
      if (address === "available") return snapshot(address);
      if (address === "network") throw new Error("Offline");
      return Response.json({ stale: address === "stale", poolDetail: null });
    });
    const addresses = ["available", ...Object.keys(failures)];
    await workbench(addresses.map(id => ({ ...node(id), poolAddress: id })));
    await waitFor(() => expect(dock.mock.calls.at(-1)![0].failedHydratePools).toEqual(failures));
    expect(store().pools.some(p => p.address === "available")).toBe(true);
    act(() => store().updateNode("absent", { title: "Changed" }));
    expect(request).toHaveBeenCalledTimes(addresses.length);
  });

  it.each(["board", "dock"])("ignores cache age but passes server errors and Retry to %s stats", async mode => {
    const queryKey = ["terminal-pool-full", pool.address];
    client.setQueryData(queryKey, { stale: false, fetchedAt: Date.now() - 46_000 }, { updatedAt: Date.now() - 46_000 });
    const pending = Promise.withResolvers<Response>();
    request.mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce(new Response(null, { status: 502 }))
      .mockResolvedValueOnce(Response.json({ stale: false }));
    if (mode === "board") {
      render(<TerminalPanel pool={pool} mode="board" isWatchlisted={false} onToggleWatchlist={vi.fn()} />,
        { wrapper: Providers });
    } else {
      dock.mockImplementation(props => <DockviewWorkspace {...props} />);
      await workbench();
    }
    const stats = () => screen.getByTestId("stats-retry");
    expect(client.getQueryState(queryKey)?.fetchStatus).toBe("fetching");
    expect(stats().getAttribute("data-stale")).toBe("false");
    await act(async () => pending.resolve(new Response(null, { status: 502 })));
    await waitFor(() => expect(stats().textContent).toBe("HTTP 502"));
    expect(stats().getAttribute("data-stale")).toBe("true");
    fireEvent.click(stats());
    await waitFor(() => expect(stats().getAttribute("data-stale")).toBe("false"));
    expect(stats().textContent).toBe("");
    expect(request).toHaveBeenCalledTimes(3);
    act(() => { client.setQueryData(queryKey, { stale: true }); });
    await waitFor(() => expect(stats().getAttribute("data-stale")).toBe("true"));
    expect(stats().textContent).toBe("");
  });
});
