// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createElement } from "react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StrategyFlowGraph } from "@/components/execution/StrategyFlowGraph";
import { RightAiChatPane, type RightAiChatPaneProps } from "@/components/workbench/right/RightAiChatPane";
import { ExecutionPipelineRunner, type ExecutionPipelineRunnerProps } from "@/panels/execution/ExecutionFlowPanel";
import { PortfolioPanel } from "@/panels/portfolio/PortfolioPanel";
import { useWorkbenchStore } from "@/store/workbenchStore";
import { DEFAULT_NODE_PARAMS, type WhiteboardNodeItem } from "@/whiteboard/types";
import * as settlement from "../demo/settle";
import { buildExecutionFlowFromGenUi } from "../execution-flow";
import { buildExecutionFlowGraph } from "../execution-graph";
import { PUBLIC_DRY_RUN_SIGNER } from "../jupiter-simulate";
import { loadDemoSnapshot } from "../paper-wallet";
import { PROTOCOL_PROGRAM_IDS, type ProtocolSimulateResponse } from "../protocol-simulate";
import { SOL_MINT, USDC_MINT } from "../solana-assets";
import { compileStrategyIR, validateStrategyIR } from "../strategy-ir";
import { buildInitialStrategyRun, STRATEGY_RUNS_STORAGE_KEY } from "../strategy-runs";
import { demoLocks } from "./helpers/demo-locks";
import { JUP_POOL, SOL_POOL, SOL_RAYDIUM_POOL } from "./helpers/pbt-strategy-ir-arbs";

vi.mock("@/lib/live-tick-hub", () => ({
  getMintTickSnapshot: () => ({ priceUsd: null }),
  useLiveMintPrices: () => ({}),
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

let client: QueryClient;
const request = vi.fn<typeof fetch>();
const button = (id: string) => screen.getByTestId<HTMLButtonElement>(id);

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  request.mockReset().mockRejectedValue(new Error("Unexpected request"));
  vi.stubGlobal("fetch", request);
  useWorkbenchStore.setState(useWorkbenchStore.getInitialState(), true);
  useWorkbenchStore.setState({ ...loadDemoSnapshot(), tradingMode: "demo", pools: [SOL_POOL, SOL_RAYDIUM_POOL] });
});

afterEach(() => {
  cleanup();
  client.clear();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
  useWorkbenchStore.setState(useWorkbenchStore.getInitialState(), true);
});

function strategy(source = SOL_POOL) {
  const pool = { ...source, observation: { source: "coingecko-pro" as const, observedAt: Date.now() } };
  const { ir } = validateStrategyIR({
    mode: "strategy", locale: "en", horizonDays: 30, shockRange: { minPct: -30, maxPct: 40 },
    capital: { amount: 100, denomination: "usd", symbol: "USDC" },
    wantsBacktest90d: false, leverageAllowed: false,
    legs: [{ id: "spot", kind: "spot", asset: "SOL", funding: { source: "wallet", weightPct: 100 } }],
  });
  const { spec } = compileStrategyIR(ir!, { pools: [pool], primaryPool: pool, risk: null, jupiter: null, volatility: null });
  const genUiNode: WhiteboardNodeItem = {
    id: "spot-node", title: "Buy SOL", kind: "genui-app", collapsed: false,
    poolAddress: pool.address, params: { ...DEFAULT_NODE_PARAMS }, genUiApp: spec,
  };
  const config = buildExecutionFlowFromGenUi({ genUiNode, pool, allPools: [pool], isVi: false });
  return { config, linkedGenUiNode: genUiNode, resolvedPool: pool };
}

function runner(props: ExecutionPipelineRunnerProps) {
  return createElement(QueryClientProvider, { client }, createElement(ExecutionPipelineRunner, props));
}

const simulation = {
  slot: null, unitsConsumed: null, priceImpactPct: null, outAmountUi: null, outSymbol: null,
  logs: [], routeLabels: [], verifiedAccounts: [], programsInvoked: [],
  verifiedProgramId: null, verifiedProgramName: null, summaryVi: "", summaryEn: "",
  warningVi: null, warningEn: null, deepLinkUrl: "", deepLinkLabel: "", solscanUrl: "",
  latencyMs: 0, simulatedSigner: "", rpcEndpointLabel: "fixture",
};

function audit(level: "danger" | "safe", extra: Partial<ProtocolSimulateResponse> = {}) {
  const failed = level === "danger";
  return Response.json({
    ...simulation, protocol: "solana-audit", protocolLabel: "Audit", verificationScope: "onchain-audit",
    simulationMode: "rpc-verify", ok: !failed,
    auditVerdict: {
      level, passedCount: failed ? 0 : 1, failedCount: failed ? 1 : 0, totalCount: 1, warnCount: 0,
      checks: [{ id: "mint", status: failed ? "fail" : "pass", labelEn: "Mint", labelVi: "Mint", detailVi: "", detailEn: "" }],
      maxLossUsd: 0, effectiveSlippagePct: 0,
    },
    ...extra,
  } satisfies ProtocolSimulateResponse);
}

function swap(extra: Partial<ProtocolSimulateResponse> = {}) {
  return Response.json({
    ...simulation, ok: true, protocol: "jupiter", protocolLabel: "Jupiter",
    simulationMode: "public-dry-run", simulatedSigner: PUBLIC_DRY_RUN_SIGNER,
    inputMint: USDC_MINT, outputMint: SOL_MINT, inputDecimals: 6, outputDecimals: 9,
    inAmountUi: 100, outAmountUi: 0.7, outSymbol: "SOL", slot: 42, unitsConsumed: 300,
    verificationScope: "bpf-tx-simulation", programIdsInvoked: [PROTOCOL_PROGRAM_IDS.jupiter.programId],
    routeLabels: ["Orca"], ...extra,
  } satisfies ProtocolSimulateResponse);
}

function storedRun(config: ExecutionPipelineRunnerProps["config"], tradingMode: "demo" | "real" = "demo") {
  return buildInitialStrategyRun({
    id: "history", config, resolvedAmounts: {}, executionMode: "batch", tradingMode,
    walletAddress: SOL_MINT, entryPriceUsd: SOL_POOL.priceUsd,
  });
}

describe("PR 3.2 execution", () => {
  it.each(["pending", "executed"] as const)("keeps %s wallet history read-only in simulation mode", async state => {
    const props = strategy();
    const run = storedRun(props.config, "real");
    const signature = "legacySignature";
    Object.assign(run.steps[1], { state, txSignature: signature });
    const raw = JSON.stringify([run]);
    localStorage.setItem(STRATEGY_RUNS_STORAGE_KEY, raw);
    useWorkbenchStore.setState({ ...loadDemoSnapshot(), tradingMode: "real" });
    render(runner({ ...props, walletAddress: SOL_MINT }));
    expect(screen.queryByTestId("exec-mode-step")).toBeNull();
    expect(screen.queryByTestId("exec-mode-batch")).toBeNull();
    expect(screen.queryByTestId("exec-run-batch-btn")).toBeNull();
    expect(button("exec-run-step-2").disabled).toBe(true);
    const status = () => screen.getByTestId("exec-step-status-2").textContent;
    expect(status()).toContain(state === "pending" ? "Pending" : "Executed");
    request.mockResolvedValueOnce(audit("safe"));
    await act(async () => button("exec-simulate-all-btn").click());
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0][0]).toBe("/api/protocol-simulate");
    expect(status()).toContain(state === "pending" ? "Pending" : "Executed");
    fireEvent.click(button("exec-reset-progress-btn"));
    expect(document.querySelector(`a[href="https://solscan.io/tx/${signature}"]`)).not.toBeNull();
    expect(localStorage.getItem(STRATEGY_RUNS_STORAGE_KEY)).toBe(raw);
    expect(useWorkbenchStore.getState().strategyRuns).toEqual([run]);
  });

  it("restores pending signatures even when wallet history loads during a dry run", async () => {
    const props = strategy();
    const run = storedRun(props.config, "real");
    run.steps[1].txSignature = "pendingSignature";
    useWorkbenchStore.setState({ tradingMode: "real" });
    const pending = Promise.withResolvers<Response>();
    request.mockReturnValueOnce(pending.promise);
    render(runner({ ...props, walletAddress: SOL_MINT }));
    fireEvent.click(button("exec-step-menu-2"));
    fireEvent.click(button("exec-sim-step-2"));
    expect(request).toHaveBeenCalledTimes(1);
    localStorage.setItem(STRATEGY_RUNS_STORAGE_KEY, JSON.stringify([run]));
    act(() => useWorkbenchStore.setState(loadDemoSnapshot()));
    await act(async () => pending.resolve(swap()));
    expect(screen.getByTestId("exec-step-status-2").textContent).toContain("Pending");
    expect(document.querySelector('a[href="https://solscan.io/tx/pendingSignature"]')).not.toBeNull();
  });

  it.each(["exec-simulate-all-btn", "exec-run-batch-btn"])("isolates %s across a pool switch and unmount", async id => {
    demoLocks();
    const first = strategy();
    const next = strategy(SOL_RAYDIUM_POOL);
    next.config.specId = first.config.specId;
    const old = Promise.withResolvers<Response>();
    const current = Promise.withResolvers<Response>();
    const last = Promise.withResolvers<Response>();
    // Ignore cancellation in the fake transport to exercise stale continuations too.
    request.mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise);
    const view = render(runner(first));
    fireEvent.click(button("exec-mode-batch"));
    const run = button(id);
    const other = button(id === "exec-simulate-all-btn" ? "exec-run-batch-btn" : "exec-simulate-all-btn");
    act(() => { run.click(); run.click(); other.click(); });
    expect(request).toHaveBeenCalledTimes(1);
    const signal = request.mock.calls[0][1]?.signal;
    expect(signal?.aborted).toBe(false);
    view.rerender(runner(next));
    expect(signal?.aborted).toBe(true);
    expect(button(id).disabled).toBe(false);
    fireEvent.click(button(id));
    expect(request).toHaveBeenCalledTimes(2);
    await act(async () => old.resolve(audit("safe")));
    expect(button(id).disabled).toBe(true);
    expect(request).toHaveBeenCalledTimes(2);
    expect(useWorkbenchStore.getState().strategyRuns).toEqual([]);
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
    if (id === "exec-simulate-all-btn") request.mockResolvedValueOnce(swap());
    await act(async () => current.resolve(audit("danger")));
    expect(button(id).disabled).toBe(false);
    request.mockReturnValueOnce(last.promise);
    fireEvent.click(button(id));
    const lastSignal = request.mock.calls.at(-1)?.[1]?.signal;
    expect(lastSignal?.aborted).toBe(false);
    view.unmount();
    expect(lastSignal?.aborted).toBe(true);
    await act(async () => last.reject(new Error("late rejection")));
  });

  it.each(["exec-run-step-1", "exec-run-batch-btn"])("unlocks the next demo step only after acknowledging danger via %s", async id => {
    demoLocks();
    request.mockResolvedValueOnce(audit("danger"));
    render(runner(strategy()));
    if (id === "exec-run-batch-btn") fireEvent.click(button("exec-mode-batch"));
    await act(async () => button(id).click());
    expect(button("exec-run-step-2").disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Acknowledge risk & unlock" }));
    expect(button("exec-run-step-2").disabled).toBe(false);
    expect(useWorkbenchStore.getState().strategyRuns[0].steps[0].state).toBe("blocked");
    expect(useWorkbenchStore.getState().paperWallet.trades).toHaveLength(0);
    if (id === "exec-run-batch-btn") request.mockResolvedValueOnce(audit("danger"));
    request.mockResolvedValueOnce(swap());
    await act(async () => button(id === "exec-run-batch-btn" ? id : "exec-run-step-2").click());
    const { paperWallet, strategyRuns } = loadDemoSnapshot();
    expect(paperWallet.trades).toHaveLength(1);
    expect(paperWallet.usdcBalance).toBe(900);
    expect(strategyRuns[0].steps[1].state).toBe("executed");
    expect(strategyRuns[0].steps[1].demoReceipt).toBeDefined();
  });

  it("does not use an unrelated blocked route to offer an override for a failed batch", async () => {
    demoLocks();
    request.mockResolvedValueOnce(swap({ dryRunResized: true }))
      .mockResolvedValueOnce(Response.json({ error: "Audit unavailable" }, { status: 503 }));
    render(runner(strategy()));
    fireEvent.click(button("exec-step-menu-2"));
    await act(async () => button("exec-sim-step-2").click());
    expect(screen.getByTestId("exec-step-status-2").textContent).toContain("Blocked");
    fireEvent.click(button("exec-mode-batch"));
    await act(async () => button("exec-run-batch-btn").click());
    expect(screen.getByTestId("exec-safety-halt-banner").textContent).toContain("Audit unavailable");
    expect(screen.queryByText("Acknowledge risk & unlock")).toBeNull();
    expect(button("exec-run-step-2").disabled).toBe(true);
    expect(button("exec-run-batch-btn").disabled).toBe(false);
  });

  it.each([
    { verificationScope: "bpf-tx-simulation" as const },
    { auditVerdict: null, dryRunResized: true },
  ])("does not offer an override for an invalid audit %j", async extra => {
    demoLocks();
    request.mockResolvedValueOnce(audit("danger", extra));
    render(runner(strategy()));
    fireEvent.click(button("exec-mode-batch"));
    await act(async () => button("exec-run-batch-btn").click());
    expect(screen.getByTestId("exec-safety-halt-banner").textContent).toContain("Audit result unavailable");
    expect(screen.queryByText("Acknowledge risk & unlock")).toBeNull();
    expect(button("exec-run-step-2").disabled).toBe(true);
  });
});

describe("PR 3.2 graph and previews", () => {
  it("numbers cards and graph nodes together, keeping scenarios and their descendants display-only", async () => {
    const props = strategy();
    const [auditStep, buy] = props.config.steps;
    const conditional = { ...buy, id: "if-price", conditionFormula: "shockPct >= -100" };
    const child = { ...buy, id: "after-price", dependsOnStepId: conditional.id };
    props.config.steps = [auditStep, conditional, child, buy];
    request.mockResolvedValueOnce(audit("safe")).mockResolvedValueOnce(swap());
    render(runner(props));
    if (!screen.queryByTestId("strategy-flow-graph")) fireEvent.click(button("exec-toggle-graph-btn"));
    const spot = screen.getByTestId(`graph-node-${buy.id}`);
    expect(spot.getAttribute("aria-label")).toMatch(/^Step 2\b/);
    expect(spot.getAttribute("role")).toBe("button");
    for (const scenario of [conditional, child]) {
      const node = screen.getByTestId(`graph-node-${scenario.id}`);
      expect(node.getAttribute("aria-label")).toMatch(/^Scenario\b/);
      expect(node.getAttribute("role")).toBe("img");
      expect(node.hasAttribute("tabindex")).toBe(false);
    }
    expect(screen.getAllByTestId(/^exec-step-card-/)).toHaveLength(2);
    await act(async () => button("exec-simulate-all-btn").click());
    expect(request.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).protocol))
      .toEqual(["solana-audit", "jupiter"]);
  });

  it("starts observing after an empty mount, and disconnects when the graph disappears", () => {
    const observe = vi.fn();
    const disconnect = vi.fn();
    let resize: (width: number) => void;
    vi.stubGlobal("ResizeObserver", class {
      constructor(callback: (entries: { contentRect: { width: number } }[]) => void) {
        resize = width => callback([{ contentRect: { width } }]);
      }
      observe = observe;
      disconnect = disconnect;
    });
    const steps = strategy().config.steps.map(step => ({ step, live: { amountUsd: 100 } }));
    const graph = (empty: boolean) => createElement(StrategyFlowGraph, {
      graph: buildExecutionFlowGraph(empty ? [] : steps, undefined, "en"),
      locale: "en", stepStatusById: {}, hoveredStepId: null, focusedStepId: null,
      onHoverStep: vi.fn(), onSelectStep: vi.fn(),
    });
    const view = render(graph(true));
    expect(observe).not.toHaveBeenCalled();
    view.rerender(graph(false));
    expect(observe).toHaveBeenCalledTimes(1);
    act(() => resize(360));
    expect(screen.getByTestId("strategy-flow-graph").getAttribute("data-rankdir")).toBe("TB");
    view.rerender(graph(true));
    expect(disconnect).toHaveBeenCalledTimes(1);
    view.rerender(graph(false));
    expect(observe).toHaveBeenCalledTimes(2);
    view.unmount();
    expect(disconnect).toHaveBeenCalledTimes(2);
  });

  it("reuses the settlement preview on hover and menu changes, and recomputes for a new wallet", async () => {
    demoLocks();
    const preview = vi.spyOn(settlement, "settleDemoStep");
    request.mockResolvedValueOnce(audit("safe")).mockResolvedValueOnce(swap());
    render(runner(strategy()));
    await act(async () => button("exec-run-step-1").click());
    fireEvent.click(button("exec-step-menu-2"));
    await act(async () => button("exec-sim-step-2").click());
    const count = preview.mock.calls.length;
    expect(count).toBeGreaterThan(0);
    expect(preview.mock.results.at(-1)?.value).toMatchObject({ ok: true });
    fireEvent.mouseEnter(screen.getByTestId("exec-step-card-2"));
    fireEvent.click(button("exec-step-menu-2"));
    expect(preview).toHaveBeenCalledTimes(count);
    const wallet = useWorkbenchStore.getState().paperWallet;
    expect(wallet.trades).toHaveLength(0);
    act(() => useWorkbenchStore.setState({ paperWallet: { ...wallet, usdcBalance: 50 } }));
    expect(preview.mock.calls.length).toBeGreaterThan(count);
    expect(preview.mock.results.at(-1)?.value).toMatchObject({ ok: false });
    expect(button("exec-run-step-2").disabled).toBe(true);
  });
});

function showRun(run: ReturnType<typeof storedRun>, pools = [SOL_POOL]) {
  useWorkbenchStore.setState({ strategyRuns: [run] });
  const onOpenPoolChart = vi.fn();
  render(createElement(PortfolioPanel, {
    pools, walletAddress: null, walletPortfolio: null, onOpenWalletConnect: vi.fn(),
    onOpenPoolChart, onRunAiPrompt: vi.fn(),
  }));
  const row = within(screen.getByTestId(`portfolio-workflow-run-${run.id}`));
  fireEvent.click(row.getByRole("button"));
  return { row, onOpenPoolChart };
}

describe("PR 3.2 portfolio", () => {
  it.each(["close", "remove"])("serializes %s clicks and releases the lock after a storage conflict", async action => {
    const pending = Promise.withResolvers<boolean>();
    const save = vi.fn().mockReturnValueOnce(pending.promise).mockResolvedValueOnce(true);
    const run = storedRun(strategy().config);
    if (action === "remove") run.status = "closed";
    useWorkbenchStore.setState(action === "close" ? { closeStrategyRun: save } : { removeStrategyRun: save });
    const { row } = showRun(run);
    const edit = row.getByRole<HTMLButtonElement>("button", {
      name: action === "close" ? "Close strategy" : "Remove strategy",
    });
    act(() => { edit.click(); edit.click(); });
    expect(edit.disabled).toBe(true);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith(run.id);
    await act(async () => pending.resolve(false));
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(edit.disabled).toBe(false);
    await act(async () => edit.click());
    expect(save).toHaveBeenCalledTimes(2);
    expect(toast.error).toHaveBeenCalledTimes(1);
  });

  it.each([
    { pool: JUP_POOL, fallback: true },
    { pool: { ...SOL_POOL, suspiciousFlags: ["untrusted"] }, fallback: true },
    { pool: { ...SOL_POOL, suspiciousFlags: ["untrusted"] }, fallback: false },
  ])("never opens a conflicting or flagged strategy pool ($pool.baseSymbol, fallback $fallback)", ({ pool, fallback }) => {
    const run = storedRun(strategy().config);
    run.poolAddress = pool.address;
    const { row, onOpenPoolChart } = showRun(run, fallback ? [pool, SOL_RAYDIUM_POOL] : [pool]);
    if (fallback) {
      fireEvent.click(row.getByRole("button", { name: "Chart" }));
      expect(onOpenPoolChart).toHaveBeenCalledWith(SOL_RAYDIUM_POOL.address, "SOL");
    } else {
      expect(row.queryByRole("button", { name: "Chart" })).toBeNull();
    }
    expect(onOpenPoolChart).not.toHaveBeenCalledWith(pool.address, expect.anything());
  });

  it("keeps connected-wallet balances and AI analysis without quick sell or signing", () => {
    const signAndSendTransaction = vi.fn();
    const onRunAiPrompt = vi.fn();
    useWorkbenchStore.setState({ tradingMode: "real" });
    render(createElement(PortfolioPanel, {
      pools: [SOL_POOL, JUP_POOL], walletAddress: SOL_MINT, walletMode: "connected",
      walletProvider: { connect: vi.fn(), signAndSendTransaction },
      walletPortfolio: {
        address: SOL_MINT, solBalance: 1, solPriceUsd: 100, totalValueUsd: 110,
        tokenCount: 1, token2022Count: 0, rpcSource: "fixture", fetchedAt: new Date().toISOString(),
        holdings: [{ mint: JUP_POOL.baseMint, symbol: "JUP", name: "Jupiter", decimals: 6,
          amount: 10, priceUsd: 1, valueUsd: 10, tokenProgram: "spl-token" }],
      },
      onOpenWalletConnect: vi.fn(), onOpenPoolChart: vi.fn(), onRunAiPrompt,
    }));
    fireEvent.click(screen.getByTestId("portfolio-pos-row-JUP"));
    expect(screen.queryByTestId("portfolio-sell-JUP")).toBeNull();
    fireEvent.click(button("portfolio-ai-surgery-btn"));
    expect(onRunAiPrompt).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("portfolio-live-rebalance-bar")).toBeNull();
    expect(request).not.toHaveBeenCalled();
    expect(signAndSendTransaction).not.toHaveBeenCalled();
  });
});

async function chat() {
  const onPlanApplied = vi.fn<RightAiChatPaneProps["onPlanApplied"]>();
  const onRunningChange = vi.fn();
  const view = render(createElement(RightAiChatPane, {
    visible: false, graph: { nodes: [], edges: [] }, activePoolAddress: SOL_POOL.address,
    onPlanApplied, onRunningChange, onExplorePool: vi.fn(),
  }));
  // Let per-tab chat hydration finish before typing.
  await act(async () => {});
  const send = (text: string) => {
    fireEvent.change(screen.getByRole("textbox"), { target: { value: text } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
  };
  return { ...view, onPlanApplied, onRunningChange, send };
}

function ndjson() {
  const cancel = vi.fn();
  let writer!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({ start(controller) { writer = controller; }, cancel });
  const response = new Response(stream, { headers: { "Content-Type": "application/x-ndjson" } });
  return { writer, cancel, response, stream };
}

describe("PR 3.2 chat", () => {
  it("patches the current store graph, including the latest slider values, sibling and edges", async () => {
    const { linkedGenUiNode: node } = strategy();
    const selected = { ...node, genUiValues: { capitalUsd: 150 } };
    const sibling = { ...node, id: "second" };
    const edges = [{ id: "link", source: node.id, target: sibling.id }];
    useWorkbenchStore.setState({ graph: { nodes: [selected, sibling], edges }, selectedNodeId: node.id });
    const { onPlanApplied, send } = await chat();
    send("add -55% shock row");
    expect(request).not.toHaveBeenCalled();
    expect(onPlanApplied).toHaveBeenCalledTimes(1);
    const [{ nextGraph, updatedNodeId }] = onPlanApplied.mock.calls[0];
    expect(updatedNodeId).toBe(selected.id);
    expect(nextGraph.edges).toEqual(edges);
    expect(nextGraph.nodes[1]).toBe(sibling);
    expect(nextGraph.nodes[0].genUiValues).toEqual(selected.genUiValues);
    const table = nextGraph.nodes[0].genUiApp?.widgets.find(w => w.type === "scenario-table");
    expect(table?.rowValues).toContain(-55);
  });

  it.each(["stop", "unmount", "error"])("cancels pending NDJSON and releases its lock on %s", async action => {
    const { response, cancel, stream, writer } = ndjson();
    request.mockResolvedValueOnce(response);
    const { send, unmount, onRunningChange, onPlanApplied } = await chat();
    send("Review this allocation");
    await waitFor(() => expect(stream.locked).toBe(true));
    expect(onRunningChange).toHaveBeenLastCalledWith(true);
    if (action === "stop") fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    if (action === "unmount") unmount();
    if (action === "error") {
      writer.enqueue(new TextEncoder().encode('{"type":"error","error":"stream failed"}\n'));
    }
    await waitFor(() => expect(stream.locked).toBe(false));
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(onRunningChange).toHaveBeenLastCalledWith(false);
    expect(onPlanApplied).not.toHaveBeenCalled();
    if (action === "error") {
      expect(toast.error).toHaveBeenCalledWith("stream failed");
    } else {
      expect(request.mock.calls[0][1]?.signal?.aborted).toBe(true);
      expect(toast.error).not.toHaveBeenCalled();
    }
    if (action !== "unmount") expect(screen.getByRole<HTMLTextAreaElement>("textbox").disabled).toBe(false);
  });

  it("discards a response arriving after Stop and decodes the new result split across chunks without a final newline", async () => {
    const first = Promise.withResolvers<Response>();
    const old = ndjson();
    const current = ndjson();
    request.mockReturnValueOnce(first.promise).mockResolvedValueOnce(current.response);
    const { send, onPlanApplied, onRunningChange } = await chat();
    send("Previous question");
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    send("New question");
    await act(async () => first.resolve(old.response));
    expect(old.cancel).toHaveBeenCalledTimes(1);
    expect(onRunningChange).toHaveBeenLastCalledWith(true);
    expect(current.stream.locked).toBe(true);
    const nextGraph = { nodes: [], edges: [] };
    const data = { nextGraph, reply: "Kết quả", action: "update_genui" };
    const bytes = new TextEncoder().encode(JSON.stringify({ type: "result", data }));
    const split = bytes.findIndex(byte => byte > 127) + 1;
    await act(async () => {
      current.writer.enqueue(bytes.slice(0, split));
      current.writer.enqueue(bytes.slice(split));
      current.writer.close();
    });
    expect(current.stream.locked).toBe(false);
    expect(onPlanApplied).toHaveBeenCalledTimes(1);
    expect(onPlanApplied).toHaveBeenCalledWith(expect.objectContaining(data), "New question");
    expect(onRunningChange.mock.calls.flat()).toEqual([true, false, true, false]);
    expect(toast.error).not.toHaveBeenCalled();
  });
});
