// @vitest-environment happy-dom
import fs from "node:fs";
import path from "node:path";
import React, { type ReactNode } from "react";
import { TooltipProvider } from "@radix-ui/react-tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BreakingPointPanel } from "@/components/genui/BreakingPointPanel";
import { KpiMathPanel } from "@/components/genui/KpiMathPanel";
import { TerminalBottomTabs } from "@/components/terminal/TerminalBottomTabs";
import { TerminalHeaderStrip } from "@/components/terminal/TerminalHeaderStrip";
import { ExitIntelligence } from "@/components/terminal/right-panel/ExitIntelligence";
import { MarketEvidence } from "@/components/terminal/right-panel/MarketEvidence";
import { DaNeonWorkbench, shouldAutoOpenAiSidebar } from "@/components/workbench/DaNeonWorkbench";
import { ExitReplay } from "@/components/workbench/ExitReplay";
import { RightAiChatPane } from "@/components/workbench/right/RightAiChatPane";
import { ExecutionPipelineRunner } from "@/panels/execution/ExecutionFlowPanel";
import { GenUiPanel } from "@/panels/genui/GenUiPanel";
import { QUOTE_RELATIVE_TOLERANCE } from "@/lib/genui/replay-series";
import { buildGenUiMarketContext, evaluateGenUiApp, type GenUiAppSpec } from "@/lib/genui-engine";
import { LanguageProvider } from "@/lib/i18n";
import { evaluateMarket } from "@/lib/market-risk/evaluate";
import type { PoolEvidence } from "@/lib/market-risk/liquidity-flow";
import { readPoolReplay } from "@/lib/replay/pool-limit";
import { readPunchReplay } from "@/lib/replay/punch";
import recorded from "@/lib/replay/punch-market.json";
import { SOL_MINT, USDC_MINT } from "@/lib/solana-assets";
import { buildStarterFallbackIR } from "@/lib/strategy-ir/starter-fallback";
import { compileStrategyIR } from "@/lib/strategy-ir/compiler";
import { GRAPH_STORAGE_KEY, useWorkbenchStore } from "@/store/workbenchStore";
import { DEFAULT_NODE_PARAMS, type WhiteboardNodeItem } from "@/whiteboard/types";
import { SOL_POOL } from "./helpers/pbt-strategy-ir-arbs";
import { solAuditFixture } from "./helpers/token-audit-fixture";

vi.mock("next/dynamic", () => ({
  default: () => () => null,
}));
vi.mock("@/components/workbench/CoinPickerDropdown", () => ({ CoinPickerDropdown: () => null }));
vi.mock("@/components/workbench/right/PoolDiscovery", () => ({ PoolDiscovery: () => <div data-testid="mock-pool-discovery">Trending pools</div> }));
vi.mock("@/lib/live-tick-hub", () => ({
  useLiveMintTick: () => ({ priceUsd: null, prevPriceUsd: null, source: "coingecko", updatedAt: 0, isLive: false, tickSeq: 0 }),
  useLiveMintPrices: () => ({}),
  getMintTickSnapshot: () => ({ priceUsd: null, updatedAt: 0, source: "coingecko" }),
}));
vi.mock("sonner", () => ({
  toast: { info: vi.fn(), success: vi.fn(), warning: vi.fn(), error: vi.fn(), dismiss: vi.fn() },
}));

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

beforeEach(() => {
  localStorage.setItem("daneon.locale", "en");
  client = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0, staleTime: Infinity } } });
  useWorkbenchStore.setState(useWorkbenchStore.getInitialState(), true);
});

afterEach(() => {
  cleanup();
  client.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
  useWorkbenchStore.setState(useWorkbenchStore.getInitialState(), true);
});

describe("PR 4.4 · P0 #1: ExitReplay warning bar tones and unit-clear width formula", () => {
  it("marks Order share (pool limits) and Last hour (quote refresh) with data-tone=warn while keeping caps/baselines neutral", () => {
    const pool = readPoolReplay()!;
    const price = readPunchReplay()!;
    const dialogRef = React.createRef<HTMLDialogElement>();
    const { container } = render(
      <ExitReplay recording={{ pool, price }} dialog={dialogRef} onViewOrder={vi.fn()} />,
      { wrapper: Providers },
    );

    const dialog = container.querySelector("dialog")!;
    const poolBars = dialog.querySelectorAll("i");
    expect(poolBars).toHaveLength(2);
    // Order share exceeds TVL cap -> warn tone at 100%
    expect(poolBars[0].getAttribute("data-tone")).toBe("warn");
    expect(poolBars[0].style.width).toBe("100%");
    // TVL cap is neutral reference benchmark -> no warn tone, width = (capBps/100)/share * 100
    expect(poolBars[1].getAttribute("data-tone")).toBeNull();
    const expectedCapPct = ((pool.capBps / 100) / Number(pool.rows[0].share)) * 100;
    expect(Number.parseFloat(poolBars[1].style.width)).toBeCloseTo(expectedCapPct, 4);

    // Default state is + TVL cap active (0/3); toggling to Cost only shows 1/3 and back shows 0/3
    expect(screen.getByTestId("with-cap").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("pool-result").textContent).toContain("0/3");
    fireEvent.click(screen.getByTestId("cost-only"));
    expect(screen.getByTestId("pool-result").textContent).toContain("1/3");
    fireEvent.click(screen.getByTestId("with-cap"));
    expect(screen.getByTestId("pool-result").textContent).toContain("0/3");

    // Scene 02: Prior 5h avg neutral, Last hour warning tone
    fireEvent.click(screen.getByTestId("scene-price"));
    const priceBars = dialog.querySelectorAll("i");
    expect(priceBars).toHaveLength(2);
    expect(priceBars[0].getAttribute("data-tone")).toBeNull();
    expect(priceBars[1].getAttribute("data-tone")).toBe("warn");
  });

  it("clears ?replay=exit from the URL on close so reloading the page does not re-open the dialog", () => {
    const pool = readPoolReplay()!;
    const price = readPunchReplay()!;
    window.history.replaceState(null, "", "/?replay=exit&foo=1#top");
    const dialogRef = React.createRef<HTMLDialogElement>();
    const onViewOrder = vi.fn();
    render(
      <ExitReplay recording={{ pool, price }} dialog={dialogRef} onViewOrder={onViewOrder} />,
      { wrapper: Providers },
    );

    expect(window.location.search).toContain("replay=exit");
    fireEvent.click(screen.getByTestId("replay-to-order"));
    expect(window.location.search).toBe("?foo=1");
    expect(window.location.hash).toBe("#top");
    expect(onViewOrder).toHaveBeenCalledOnce();
    window.history.replaceState(null, "", "/");
  });
});

describe("PR 4.4 · P0 #2: README and docs match post-batch constants and guidance", () => {
  it("documents 0.5% (5e-3) tolerance, 5s BisonFi negative cache, new Assistant chat, and deepseek-flash env", () => {
    const readme = fs.readFileSync(path.resolve(process.cwd(), "README.md"), "utf8");
    const demoDoc = fs.readFileSync(path.resolve(process.cwd(), "docs/demo.md"), "utf8");
    expect(QUOTE_RELATIVE_TOLERANCE).toBe(5e-3);
    expect(readme).not.toContain("one part per million");
    expect(readme).toContain("0.5% (`5e-3`)");
    expect(readme).toContain("caches an unavailable estimate for 5 seconds before retrying");
    expect(readme).toContain("Trending pools** (in a new Assistant chat)");
    expect(readme).toContain("LP backtest** (in a new Assistant chat)");
    expect(readme).toContain("LLM_MODEL=deepseek-flash");
    expect(demoDoc).toContain("opens with **+ TVL cap** active");
  });
});

describe("PR 4.4 · P0 #3: RightAiChatPane never auto-scrolls away from Trending pools when empty", () => {
  it("resets scrollTop to 0 and skips bottom scrollTo on an empty chat", () => {
    const scrollToSpy = vi.fn();
    Element.prototype.scrollTo = scrollToSpy;
    const { container } = render(
      <RightAiChatPane
        onExplorePool={vi.fn()}
        visible
        graph={{ nodes: [], edges: [] }}
        activePoolAddress={SOL_POOL.address}
        onPlanApplied={vi.fn()}
      />,
      { wrapper: Providers },
    );
    const feed = container.querySelector(".daneon-scroll") as HTMLDivElement;
    expect(feed).toBeTruthy();
    expect(feed.scrollTop).toBe(0);
    expect(scrollToSpy).not.toHaveBeenCalled();
  });
});

describe("PR 4.4 · P0 #4: TerminalHeaderStrip omits dangling dash when feeTierBps is null", () => {
  it("renders PumpSwap without a trailing dash when feeTierBps is null, and keeps fee when present or 0", () => {
    const basePool = { ...SOL_POOL, dexName: "PumpSwap", feeTierBps: null };
    const { rerender } = render(
      <TerminalHeaderStrip
        pool={basePool}
        poolDetail={null}
        coinOverview={null}
        isWatchlisted={false}
        onToggleWatchlist={vi.fn()}
      />,
      { wrapper: Providers },
    );
    expect(screen.getByText("PumpSwap")).toBeTruthy();
    expect(screen.queryByText(/PumpSwap\s*·\s*—/)).toBeNull();

    rerender(
      <TerminalHeaderStrip
        pool={{ ...basePool, dexName: "Orca Whirlpools", feeTierBps: 4 }}
        poolDetail={null}
        coinOverview={null}
        isWatchlisted={false}
        onToggleWatchlist={vi.fn()}
      />,
    );
    expect(screen.getByText("Orca · 0.04%")).toBeTruthy();

    rerender(
      <TerminalHeaderStrip
        pool={{ ...basePool, dexName: "Orca Whirlpools", feeTierBps: 0 }}
        poolDetail={null}
        coinOverview={null}
        isWatchlisted={false}
        onToggleWatchlist={vi.fn()}
      />,
    );
    expect(screen.getByText("Orca · 0%")).toBeTruthy();
  });
});

describe("PR 4.4 · P0 #5: BreakingPointPanel widens Test loss limit input and keeps price-touch note in Methods", () => {
  it("uses a widened tabular-nums input and places daily touch explanation inside Methods and limits", () => {
    const now = Date.UTC(2030, 1, 1, 0, 0, 1);
    const pool = {
      ...SOL_POOL,
      priceUsd: 130.123456,
      observation: { source: "coingecko-pro" as const, observedAt: now },
    };
    const { evidence } = solAuditFixture(pool, 556.5899502, now);
    const ir = buildStarterFallbackIR("Simulate buying SOL with 556.5899502 USDC", "en");
    const spec = compileStrategyIR(ir, evidence, { now }).spec;
    const market = buildGenUiMarketContext(pool);
    const evaluated = evaluateGenUiApp(spec, {}, market);
    const through = Math.floor(now / 86_400_000) * 86_400;
    client.setQueryData(["market-risk", "thresholds", { pool: pool.address, mint: pool.baseMint, quote: pool.quoteMint }], {
      pool: { address: pool.address, base: pool.baseMint, quote: pool.quoteMint, price: pool.priceUsd, observedAt: now },
      history: {
        observedAt: now - 10_000,
        through,
        source: "coingecko-pro",
        bars: Array.from({ length: 20 }, (_, i) => ({ time: through - (20 - i) * 86_400, low: 100, high: 160, close: 130 })),
        pairs: 19,
        sigma: 42.5,
      },
    });
    const { container } = render(
      <BreakingPointPanel spec={spec} evaluated={evaluated} market={market} pool={pool} now={now} />,
      { wrapper: Providers },
    );
    const input = screen.getByTestId<HTMLInputElement>("loss-limit");
    expect(input.className).toContain("w-36");
    expect(input.className).toContain("text-sm");
    expect(input.className).toContain("tabular-nums");
    const details = container.querySelector("details")!;
    expect(details.textContent).toContain("Counts daily lows");
  });
});

describe("PR 4.4 · P1 #6: KpiMathPanel, ExitIntelligence, MarketEvidence copy & source formatting", () => {
  it("formats calculation steps compactly with raw tooltip and humanized labels in KpiMathPanel", () => {
    const spec: GenUiAppSpec = {
      version: "1.0",
      specId: "math_spec_1",
      badge: "Test",
      subtitle: "Summary",
      inputs: [{ key: "capitalUsd", label: "Capital", kind: "slider", min: 100, max: 1000, step: 10, defaultValue: 500, unit: "$" }],
      computed: [
        { key: "netEquityUsd", formula: "capitalUsd / 3" },
        { key: "borrow_kamino_hf", formula: "netEquityUsd / 100" },
        { key: "lp1_fee", formula: "borrow_kamino_hf * 2" },
        { key: "finalValue", formula: "lp1_fee * 10" },
      ],
      widgets: [{
        type: "kpi-grid",
        title: "Metrics",
        items: [{ label: "Final Value", formula: "finalValue", format: "usd" }],
      }],
    };
    const market = buildGenUiMarketContext(SOL_POOL);
    const evaluated = evaluateGenUiApp(spec, {}, market);
    render(
      <KpiMathPanel
        spec={spec}
        evaluated={evaluated}
        market={market}
        pool={SOL_POOL}
        target={{ widget: 0, item: 0 }}
        select={vi.fn()}
        now={Date.now()}
      />,
      { wrapper: Providers },
    );
    const expectedRaw = String(500 / 3);
    expect(screen.getByText("Net equity USD")).toBeTruthy();
    expect(screen.getByText("netEquityUsd")).toBeTruthy();
    expect(screen.getByText("Borrow Kamino health factor")).toBeTruthy();
    expect(screen.getByText("LP 1 fee")).toBeTruthy();
    const compactNode = screen.getByTitle(expectedRaw);
    expect(compactNode.textContent).toContain("166.6666667");
  });

  it("displays CoinGecko Pro instead of raw coingecko-pro slug in ExitIntelligence math disclosure", () => {
    const now = Date.now();
    const { container } = render(
      <ExitIntelligence
        market={{
          poolAddress: SOL_POOL.address,
          poolQuoteMint: USDC_MINT,
          dex: "Orca",
          request: {
            intent: { inputMint: USDC_MINT, outputMint: SOL_MINT, amountRaw: "100000000", slippageBps: 50 },
            baseDecimals: 9,
            quoteDecimals: 6,
            minimumRaw: "1",
          },
        }}
        quoteSymbol="USDC"
        snapshot={null}
        report={{
          loading: false,
          now,
          pool: null,
          tape: null,
          holders: { source: "coingecko-pro", top10: 12, top40: 25, observedAt: now, updatedAt: now },
          quality: { source: "coingecko-pro", score: 82.5, honeypot: false, observedAt: now },
          common: [],
          sizes: [],
          incomplete: false,
          wrappedSol: false,
        }}
        now={now}
        limit={60}
        cap=""
        setCap={vi.fn()}
        capBps={null}
        allowEstimate={false}
        setAllowEstimate={vi.fn()}
      />,
      { wrapper: Providers },
    );
    const math = container.querySelector("details")!;
    expect(math.textContent).toContain("CoinGecko Pro · GT Score");
    expect(math.textContent).toContain("CoinGecko Pro · Top 40");
    expect(math.textContent).not.toContain("coingecko-pro");
  });

  it("prefixes chart-pool warnings with Chart pool · <DEX> in MarketEvidence", () => {
    const now = Date.parse(recorded.asOf);
    const pool: PoolEvidence = {
      ...recorded.selected.pool,
      source: "coingecko-pro",
      activity: { ...recorded.selected.pool.activity, changePct: 0 },
    };
    const tape = { ...recorded.selected.tape, source: "coingecko-pro" as const, count: 300, flagged: 18, observedAt: now, last: now };
    const report = evaluateMarket(pool, [], { pool, holders: null, tape }, [], now);
    render(
      <MarketEvidence
        market={{
          poolAddress: pool.address,
          poolQuoteMint: pool.quote,
          dex: "Orca",
          request: {
            intent: { inputMint: USDC_MINT, outputMint: pool.base, amountRaw: "100000000", slippageBps: 50 },
            baseDecimals: 6,
            quoteDecimals: 6,
            minimumRaw: "1",
          },
        }}
        report={{ ...report, loading: false, now }}
      />,
      { wrapper: Providers },
    );
    expect(screen.getByText(/Chart pool · Orca · 18 of 300 swaps flagged/)).toBeTruthy();
  });
});

describe("PR 4.4 · P1 #7: Viewport sidebar defaults, View current order focus, and Edit block label", () => {
  it("closes Assistant by default at <=1366px and opens at >1366px unless explicitly overridden", () => {
    expect(shouldAutoOpenAiSidebar(1440, null)).toBe(true);
    expect(shouldAutoOpenAiSidebar(1367, null)).toBe(true);
    expect(shouldAutoOpenAiSidebar(1366, null)).toBe(false);
    expect(shouldAutoOpenAiSidebar(1280, null)).toBe(false);
    expect(shouldAutoOpenAiSidebar(1280, "open")).toBe(true);
    expect(shouldAutoOpenAiSidebar(1280, "closed")).toBe(false);
    expect(shouldAutoOpenAiSidebar(390, "open")).toBe(false);
  });

  it("focuses the active pool-root tab when View current order is clicked from ExitReplay", async () => {
    const poolRoot: WhiteboardNodeItem = {
      id: "node_pool_root",
      kind: "pool-root",
      title: "SOL / USDC",
      poolAddress: SOL_POOL.address,
      collapsed: false,
      params: { ...DEFAULT_NODE_PARAMS },
    };
    const emptyTab: WhiteboardNodeItem = {
      id: "new_tab_1",
      kind: "new-tab",
      title: "New Tab",
      poolAddress: "",
      collapsed: false,
      params: { ...DEFAULT_NODE_PARAMS },
    };
    localStorage.setItem(GRAPH_STORAGE_KEY, JSON.stringify({ nodes: [poolRoot, emptyTab], edges: [] }));
    useWorkbenchStore.setState({ selectedNodeId: "new_tab_1", activePoolAddress: SOL_POOL.address });
    client.setQueryData(["solana-pools", "top-solana"], { pools: [SOL_POOL] });
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ pools: [SOL_POOL] })));

    render(
      <DaNeonWorkbench replay={{ pool: readPoolReplay()!, price: readPunchReplay()! }} />,
      { wrapper: Providers },
    );
    await act(async () => {});

    fireEvent.click(screen.getByTestId("replay-to-order"));
    expect(useWorkbenchStore.getState().focusNodeRequest?.nodeId).toBe("node_pool_root");
  });

  it("transforms an empty new-tab into a pool-root when View current order is clicked with no pool-root open", async () => {
    const emptyTab: WhiteboardNodeItem = {
      id: "new_tab_only",
      kind: "new-tab",
      title: "New Tab",
      poolAddress: "",
      collapsed: false,
      params: { ...DEFAULT_NODE_PARAMS },
    };
    localStorage.setItem(GRAPH_STORAGE_KEY, JSON.stringify({ nodes: [emptyTab], edges: [] }));
    useWorkbenchStore.setState({ selectedNodeId: "new_tab_only", activePoolAddress: SOL_POOL.address });
    client.setQueryData(["solana-pools", "top-solana"], { pools: [SOL_POOL] });
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ pools: [SOL_POOL] })));

    render(
      <DaNeonWorkbench replay={{ pool: readPoolReplay()!, price: readPunchReplay()! }} />,
      { wrapper: Providers },
    );
    await act(async () => {});

    fireEvent.click(screen.getByTestId("replay-to-order"));
    const nodes = useWorkbenchStore.getState().graph.nodes;
    expect(nodes).toHaveLength(1);
    expect(nodes[0].id).toBe("new_tab_only");
    expect(nodes[0].kind).toBe("pool-root");
    expect(nodes[0].poolAddress).toBe(SOL_POOL.address);
    expect(useWorkbenchStore.getState().focusNodeRequest?.nodeId).toBe("new_tab_only");
  });

  it("labels the block editor button Edit block instead of Inspect in GenUiPanel", () => {
    const now = Date.now();
    const { evidence } = solAuditFixture(SOL_POOL, 100, now);
    const ir = buildStarterFallbackIR("Simulate buying SOL with 100 USDC", "en");
    const spec = compileStrategyIR(ir, evidence, { now }).spec;
    render(
      <GenUiPanel
        title="SOL Audit"
        spec={spec}
        values={{}}
        pool={SOL_POOL}
        mode="dock"
        onChangeValue={vi.fn()}
      />,
      { wrapper: Providers },
    );
    const btn = screen.getByTestId("genui-inspect-toggle");
    expect(btn.textContent).toContain("Edit block");
    expect(btn.getAttribute("aria-label")).toBe("Edit block");
    expect(btn.textContent).not.toContain("Inspect");
  });
});

describe("PR 4.4 · P1 #8: ExecutionFlowPanel handoff pill wrapping & TerminalBottomTabs mobile layout", () => {
  it("renders multi-line wrappable rounded-md handoff pills inside a min-w-0 flex-1 wrapper in ExecutionPipelineRunner", () => {
    const config = {
      specId: "pill_test_spec",
      titleVi: "Quy trình thử",
      titleEn: "Test Pipeline",
      baseSymbol: "SOL",
      baseMint: SOL_MINT,
      poolAddress: SOL_POOL.address,
      steps: [
        {
          id: "step_1",
          stepNumber: 1,
          protocol: "jito" as const,
          actionKind: "stake" as const,
          titleVi: "Stake SOL",
          titleEn: "Stake SOL",
          subtitleVi: "Stake 100 SOL",
          subtitleEn: "Stake 100 SOL",
          inputMint: SOL_MINT,
          inputSymbol: "SOL",
          outputMint: "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn",
          outputSymbol: "jitoSOL",
          amountUsd: 5500,
          tokenAmountUi: 100,
          deepLinkUrl: "https://www.jito.network/staking/",
          deepLinkLabel: "Jito",
        },
        {
          id: "step_2",
          stepNumber: 2,
          protocol: "kamino" as const,
          actionKind: "kamino-borrow" as const,
          titleVi: "Vay USDC",
          titleEn: "Borrow USDC",
          subtitleVi: "Vay USDC từ Kamino",
          subtitleEn: "Borrow USDC on Kamino",
          inputMint: "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn",
          inputSymbol: "jitoSOL",
          outputMint: USDC_MINT,
          outputSymbol: "USDC",
          amountUsd: 2200,
          dependsOnStepId: "step_1",
          deepLinkUrl: "https://app.kamino.finance/",
          deepLinkLabel: "Kamino",
        },
      ],
      edges: [
        {
          from: "step_1",
          to: "step_2",
          kind: "handoff" as const,
          label: "Route staked jitoSOL collateral into Kamino Main Market borrow vault with long handoff text",
        },
      ],
    };

    render(
      <ExecutionPipelineRunner
        config={config}
        linkedGenUiNode={null}
        resolvedPool={SOL_POOL}
        walletAddress={null}
        walletProvider={null}
      />,
      { wrapper: Providers },
    );

    const edge = screen.getByTestId("exec-flow-edge-1");
    const pill = edge.querySelector("span[class*='rounded-md']") as HTMLElement | null;
    expect(pill).toBeTruthy();
    expect(pill!.className).toContain("min-h-7");
    expect(pill!.className).toContain("py-1");
    expect(pill!.className).toContain("leading-snug");
    expect(pill!.className).toContain("max-w-full");
    expect(pill!.className).toContain("break-words");
    expect(pill!.className).not.toContain("rounded-full");
    expect(pill!.parentElement?.className).toContain("min-w-0");
    expect(pill!.parentElement?.className).toContain("flex-1");
  });

  it("hides Maker column & uses compact mobile padding in Transactions, and omits dangling dash in Pools subline", async () => {
    const now = Date.now();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          trades: [
            {
              txHash: "5xMockTxHash111111111111111111111111111111111",
              timestamp: now - 10_000,
              kind: "buy",
              volumeUsd: 55.1,
              priceUsd: 55.1,
              fromTokenAmount: 55.1,
              toTokenAmount: 1,
              makerAddress: "6666MockMaker1111111111111111111111111111rjRH",
              isWhale: false,
              isAnomalous: false,
            },
          ],
          tradesFetchedAt: new Date(now).toISOString(),
          tradesStale: false,
          holders: [],
          relatedPools: [
            {
              address: "PumpPoolMock111111111111111111111111111111",
              name: "PUNCH / SOL",
              dexId: "pumpswap",
              dexName: "PumpSwap",
              priceUsd: 0.004,
              priceChange24hPct: 12,
              volume24hUsd: 250_000,
              reserveUsd: 120_000,
              feeTierBps: null,
            },
          ],
        }),
      ),
    );

    render(
      <TerminalBottomTabs
        poolAddress={SOL_POOL.address}
        baseSymbol="SOL"
        baseMint={SOL_MINT}
        poolDetail={null}
        coinOverview={null}
        onSelectPoolAddress={vi.fn()}
      />,
      { wrapper: Providers },
    );

    const makerTh = await screen.findByRole("columnheader", { name: "Maker" });
    expect(makerTh.className).toContain("hidden");
    expect(makerTh.className).toContain("@[460px]:table-cell");

    const totalTh = screen.getByRole("columnheader", { name: /Total USD/i });
    expect(totalTh.className).toContain("px-1.5");
    expect(totalTh.className).toContain("@[460px]:px-2");

    // Switch to Pools tab and verify PumpSwap does not render a dangling "· —" subline
    fireEvent.click(screen.getByRole("tab", { name: /Pools/i }));
    const poolsTable = await screen.findByRole("table");
    const poolsText = poolsTable.textContent ?? "";
    expect(poolsText).toContain("PumpSwap");
    expect(poolsText).not.toMatch(/PumpSwap\s*·\s*—/);
  });
});
