// @vitest-environment happy-dom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { TooltipProvider } from "@radix-ui/react-tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { LanguageProvider } from "@/lib/i18n";
import { RightAiChatPane } from "@/components/workbench/right/RightAiChatPane";
import { BreakingPointPanel } from "@/components/genui/BreakingPointPanel";
import { TerminalRightStats } from "@/components/terminal/TerminalRightStats";
import { usePoolFull } from "@/components/terminal/usePoolFull";
import { useQuoteRefresh, useTicketQuote } from "@/components/terminal/right-panel/useTicketQuote";
import { GenUiPanel } from "@/panels/genui/GenUiPanel";
import { ExecutionFlowPanel } from "@/panels/execution/ExecutionFlowPanel";
import { buildExecutionFlowFromGenUi } from "@/lib/execution-flow";
import { buildGenUiMarketContext, evaluateGenUiApp } from "@/lib/genui-engine";
import { compileStrategyIR } from "@/lib/strategy-ir/compiler";
import { executionIssue } from "@/lib/strategy-ir/execution-availability";
import type { StrategyIR } from "@/lib/strategy-ir/schema";
import { SOL_MINT, TOKEN_PROGRAM_ID, USDC_MINT } from "@/lib/solana-assets";
import { ticketParams } from "@/lib/ticket-quote";
import { DAY_SEC } from "@/lib/market-risk/closed-candles";
import type { SolanaPool } from "@/lib/types";
import type { WhiteboardNodeItem } from "@/whiteboard/types";
import { DEFAULT_NODE_PARAMS } from "@/whiteboard/types";
import { useWorkbenchStore } from "@/store/workbenchStore";
import { solAuditFixture } from "./helpers/token-audit-fixture";

const JUP_MINT = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
const SOL_POOL_ADDR = "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE";
const JUP_POOL_ADDR = "JupPoo1111111111111111111111111111111111111";

vi.mock("@/lib/live-tick-hub", () => ({
  useLiveMintTick: () => ({
    priceUsd: null,
    prevPriceUsd: null,
    source: "coingecko",
    updatedAt: 0,
    isLive: false,
    tickSeq: 0,
  }),
  useLiveMintPrices: () => ({}),
  getMintTickSnapshot: () => ({ priceUsd: null, updatedAt: 0, source: "coingecko" }),
}));

vi.mock("sonner", () => ({
  toast: { info: vi.fn(), success: vi.fn(), warning: vi.fn(), error: vi.fn() },
}));

function makePool(overrides: Partial<SolanaPool> = {}, now = Date.now()): SolanaPool {
  const baseMint = overrides.baseMint ?? SOL_MINT;
  const quoteMint = overrides.quoteMint ?? USDC_MINT;
  const address = overrides.address ?? SOL_POOL_ADDR;
  return {
    address,
    name: `${overrides.baseSymbol ?? "SOL"} / USDC 0.04%`,
    baseSymbol: overrides.baseSymbol ?? "SOL",
    quoteSymbol: "USDC",
    baseMint,
    quoteMint,
    dexId: "orca",
    dexName: "Orca",
    priceUsd: overrides.priceUsd ?? 100,
    quotePriceUsd: 1,
    priceChange24h: 0,
    volume24hUsd: 25_000_000,
    reserveUsd: 50_000_000,
    fdvUsd: null,
    buys24h: 5000,
    sells24h: 5000,
    poolCreatedAt: null,
    baseImageUrl: null,
    feeTierBps: 4,
    estimatedBaseApr: 25,
    healthScore: 90,
    healthLabel: "Strong",
    isSolPaired: false,
    geckoTerminalUrl: "",
    jupiterSwapUrl: "",
    observation: { source: "coingecko-pro", observedAt: now },
    ...overrides,
  };
}

function makeAuditSpec(pool: SolanaPool, amountUsdc: number, now: number) {
  const ir: StrategyIR = {
    mode: "token-audit",
    locale: "en",
    capital: { amount: amountUsdc, denomination: "usd", symbol: "USDC" },
    horizonDays: 30,
    shockRange: { minPct: -30, maxPct: 50 },
    wantsBacktest90d: false,
    leverageAllowed: false,
    legs: [{ id: "spot_main", kind: "spot", asset: pool.baseSymbol, funding: { source: "wallet", weightPct: 100 } }],
  };
  return compileStrategyIR(ir, solAuditFixture(pool, amountUsdc, now).evidence, { now }).spec;
}

function makeWrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return {
    client,
    Wrapper: ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={client}>
        <LanguageProvider>
          <TooltipProvider>{children}</TooltipProvider>
        </LanguageProvider>
      </QueryClientProvider>
    ),
  };
}

beforeEach(() => {
  localStorage.setItem("daneon.locale", "en");
  useWorkbenchStore.setState({
    tradingMode: "demo",
    pools: [],
    activePoolAddress: "",
    selectedNodeId: null,
    graph: { nodes: [], edges: [] },
    strategyRuns: [],
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("Batch 4 UI · B16: NDJSON plan uses verified server clock + real elapsed time without mutating snapshot", () => {
  it("avoids false immediate stale on a 15s-slow client and expires at 40s real time (while client clock is only T+25s)", async () => {
    const T = Date.UTC(2026, 11, 15, 10, 0, 0);
    vi.useFakeTimers({ toFake: ["Date"] });
    // Client is 15s slow!
    vi.setSystemTime(T - 15_000);

    const pool = makePool({}, T);
    const serverSpec = makeAuditSpec(pool, 100, T);
    const originalObs = (serverSpec.strategySource!.market.jupiter as { quote: { observedAt: number } }).quote.observedAt;
    const originalBinding = serverSpec.strategySource!.executionBinding;

    useWorkbenchStore.setState({ pools: [pool], activePoolAddress: pool.address });

    const ndjsonLine = `${JSON.stringify({
      type: "result",
      data: {
        action: "replace",
        reply: "SOL audit ready",
        toolTrace: [],
        followUpPrompts: [],
        newlyAddedNodeIds: ["genui_app_1"],
        nextGraph: {
          nodes: [
            {
              id: "genui_app_1",
              kind: "genui-app",
              title: "SOL Audit",
              poolAddress: pool.address,
              collapsed: false,
              params: { ...DEFAULT_NODE_PARAMS },
              genUiApp: serverSpec,
            },
          ],
          edges: [],
        },
        plannerSource: "local",
      },
    })}\n`;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes("/api/whiteboard-plan")) {
          const stream = new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(ndjsonLine));
              controller.close();
            },
          });
          return new Response(stream, {
            status: 200,
            headers: {
              "Content-Type": "application/x-ndjson; charset=utf-8",
              Date: new Date(T).toUTCString(),
            },
          });
        }
        return Response.json({ pools: [pool] });
      }),
    );

    let appliedSpec: typeof serverSpec | null = null;
    const { Wrapper } = makeWrapper();
    render(
      <RightAiChatPane
        visible={false}
        onExplorePool={vi.fn()}
        graph={{ nodes: [], edges: [] }}
        activePoolAddress={pool.address}
        onPlanApplied={(res) => {
          appliedSpec = res.nextGraph.nodes.find((n) => n.kind === "genui-app")?.genUiApp ?? null;
        }}
        externalPromptRequest={{ text: "Simulate buying SOL with 100 USDC", seq: 1 }}
      />,
      { wrapper: Wrapper },
    );

    await waitFor(() => expect(appliedSpec).not.toBeNull());
    // Original observation & binding MUST remain untouched!
    expect((appliedSpec!.strategySource!.market.jupiter as { quote: { observedAt: number } }).quote.observedAt).toBe(originalObs);
    expect(appliedSpec!.strategySource!.executionBinding).toBe(originalBinding);

    // Immediately on receipt (client clock T - 15s, real time T): MUST NOT be falsely stale!
    expect(executionIssue(appliedSpec!, pool)).toBeUndefined();

    // After 40s real time (client clock is T + 25s): MUST be stale (40s > 30s)!
    vi.setSystemTime(T + 25_000);
    expect(executionIssue(appliedSpec!, pool)).toBe("stale");
  });
});

describe("Batch 4 UI · M07: BreakingPointPanel rejects unclosed next-UTC-day history via real marketRead", () => {
  it("does not display 90/90 days when Date, client, and observedAt are 23:59:50 UTC and through is 00:00 next day", async () => {
    const obsAt = Date.UTC(2030, 1, 1, 23, 59, 50);
    const tomorrowUtc = Date.UTC(2030, 1, 2, 0, 0, 0) / 1000;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(obsAt);

    const pool = makePool({}, obsAt);
    const spec = makeAuditSpec(pool, 100, obsAt);
    const market = buildGenUiMarketContext(pool);
    const evaluated = evaluateGenUiApp(spec, {}, market);
    const bars = Array.from({ length: 90 }, (_, i) => ({
      time: tomorrowUtc - (90 - i) * DAY_SEC,
      low: 100,
      high: 160,
      close: 130,
    }));

    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          {
            pool: { address: pool.address, base: pool.baseMint, quote: pool.quoteMint, price: 100, observedAt: obsAt },
            history: { observedAt: obsAt, through: tomorrowUtc, source: "coingecko-pro", bars, pairs: 89, sigma: 0 },
          },
          { headers: { Date: new Date(obsAt).toUTCString() } },
        ),
      ),
    );

    const { Wrapper } = makeWrapper();
    render(<BreakingPointPanel spec={spec} evaluated={evaluated} market={market} pool={pool} now={obsAt} />, {
      wrapper: Wrapper,
    });

    await waitFor(() => {
      expect(screen.queryByText(/Fresh daily candles unavailable|Chưa có nến ngày mới/i)).not.toBeNull();
    });
    expect(screen.queryByText(/CoinGecko Pro · 90\/90 days/)).toBeNull();
  });
});

describe("Batch 4 UI · M15: TerminalRightStats re-verifies expired mint intel and disables Sign Buy", () => {
  it("refetches expired intel after 10 minutes and blocks Sign Buy when freeze authority becomes active", async () => {
    const T = Date.UTC(2026, 11, 15, 10, 0, 0);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(T);

    const jupPool = makePool({
      address: JUP_POOL_ADDR,
      baseSymbol: "JUP",
      baseMint: JUP_MINT,
      priceUsd: 1,
    }, T);

    let intelCall = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input) => {
        const now = Date.now();
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes("/api/solana-intel")) {
          intelCall += 1;
          const hasFreeze = intelCall >= 2;
          return Response.json(
            {
              coingecko: {
                mint: JUP_MINT,
                poolAddress: JUP_POOL_ADDR,
                symbol: "JUP",
                name: "Jupiter",
                imageUrl: null,
                gtScore: 90,
                gtVerified: true,
                isHoneypot: false,
                mintAuthority: "no",
                freezeAuthority: hasFreeze ? "yes" : "no",
                holdersCount: 10000,
                top10HolderPct: 12,
                categories: [],
                recentTrades: [],
                whaleTradesCount: 0,
                anomalousTradesCount: 0,
                buyVolumeSharePct: 50,
                verdict: hasFreeze ? "High Risk" : "Clean",
                verdictReasons: [],
                source: "coingecko-pro",
              },
              onChain: {
                mint: JUP_MINT,
                ok: true,
                rpcStatus: "ok",
                tokenProgram: "spl-token",
                programOwner: TOKEN_PROGRAM_ID,
                decimals: 6,
                rawSupply: "1000000000000",
                supplyUi: 1_000_000,
                isInitialized: true,
                mintAuthority: null,
                freezeAuthority: hasFreeze ? "FreezeAuth111111111111111111111111111111111" : null,
                extensions: {
                  permanentDelegate: null,
                  transferFeeConfig: null,
                  transferHook: null,
                  mintCloseAuthority: null,
                  confidentialTransferMint: null,
                  defaultAccountState: null,
                  pausableConfig: null,
                  scaledUiAmountMultiplier: null,
                  extensionNames: [],
                },
                permanentDelegate: null,
                transferFeeBasisPoints: null,
                transferFeeBps: null,
                maximumFee: null,
                transferHook: null,
                mintCloseAuthority: null,
                top5SupplyPct: 8,
                top10SupplyPct: 12,
                largestAccounts: [],
                largestAccountsStatus: "ok",
                slot: 300_000_000,
                rpcHost: "api.mainnet-beta.solana.com",
                error: null,
                fetchedAt: new Date(now).toISOString(),
              },
              riskScore: hasFreeze ? 20 : 95,
              verdict: hasFreeze ? "High Risk" : "Clean",
              criticalAlerts: [],
              fetchedAt: new Date(now).toISOString(),
            },
            { headers: { Date: new Date(now).toUTCString() } },
          );
        }
        if (url.includes("/api/jupiter-quote")) {
          const sp = new URL(url, "http://localhost").searchParams;
          const inMint = sp.get("inputMint") ?? USDC_MINT;
          const outMint = sp.get("outputMint") ?? JUP_MINT;
          const amountRaw = sp.get("amountRaw") ?? "200000000";
          const inAmt = Number(amountRaw) / 1e6;
          return Response.json(
            {
              fetchedAt: new Date(now).toISOString(),
              quote: {
                network: "solana",
                source: "jupiter-live",
                inputMint: inMint,
                outputMint: outMint,
                inputDecimals: 6,
                outputDecimals: 6,
                inAmount: amountRaw,
                outAmount: amountRaw,
                otherAmountThreshold: String(Math.floor(Number(amountRaw) * 0.995)),
                inAmountUi: inAmt,
                outAmountUi: inAmt,
                minOutAmountUi: inAmt * 0.995,
                amountUsd: inAmt,
                swapUsdValue: inAmt,
                effectivePriceUsd: 1,
                priceImpactPct: 0.1,
                jupiterPriceImpactPct: 0.1,
                singlePoolImpactPct: 0.15,
                slippageSavingsPct: 0.05,
                slippageSavingsUsd: 0.05,
                slippageBps: 50,
                routePlan: [
                  { dexLabel: "Orca", ammKey: JUP_POOL_ADDR, inputMint: inMint, outputMint: outMint, percent: 100 },
                ],
                dexLabels: ["Orca"],
                verdict: "Clean Direct Fill",
                verdictDetail: "Direct",
                contextSlot: 300_000_000,
                timeTakenMs: 20,
                observedAt: now,
              },
            },
            { headers: { Date: new Date(now).toUTCString() } },
          );
        }
        if (url.includes("/api/terminal/market-risk")) {
          return new Response(null, { status: 503 });
        }
        return Response.json({});
      }),
    );

    useWorkbenchStore.setState({ tradingMode: "real", pools: [jupPool], activePoolAddress: JUP_POOL_ADDR });
    const { Wrapper } = makeWrapper();
    render(
      <TerminalRightStats
        pool={jupPool}
        poolDetail={null}
        coinOverview={null}
        detailLoading={false}
        error={null}
        open
        walletAddress="86xCnPeV69n6t3DnyGvkKobf9FdN2H9oiVDdaMpo2MMY"
        walletProvider={{
          name: "Phantom",
          signTransaction: vi.fn(),
        } as unknown as import("@/lib/solana-wallet-client").SolanaInjectedProvider}
      />,
      { wrapper: Wrapper },
    );

    await waitFor(() => expect(intelCall).toBe(1));

    // Leave tab open 10 minutes, then edit amount 200 -> 201
    vi.setSystemTime(T + 600_000);
    const amountInput = screen.getByRole("textbox", { name: /amount|số lượng|usdc/i }) as HTMLInputElement;
    fireEvent.change(amountInput, { target: { value: "201" } });

    await waitFor(() => expect(intelCall).toBeGreaterThanOrEqual(2));
    // With freeze authority active, Sign Buy button must be disabled / blocked
    const signBtn = screen.queryByRole("button", { name: /Sign Buy|Ký mua/i }) as HTMLButtonElement | null;
    if (signBtn) expect(signBtn.disabled).toBe(true);
  });
});

describe("Batch 4 UI · M16: usePoolFull marks poolPriceStale after 120s even while refetch is hung", () => {
  it("computes observation age including proxy Age header and marks poolPriceStale=true at T+121.5s during hung refetch", async () => {
    const T = Date.UTC(2026, 11, 15, 10, 0, 0);
    vi.useFakeTimers();
    vi.setSystemTime(T + 56_000);

    let call = 0;
    const hung = Promise.withResolvers<Response>();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        call += 1;
        if (call === 1) {
          return Response.json(
            {
              fetchedAt: new Date(T + 14_000).toISOString(),
              stale: false,
              poolDetail: {
                address: SOL_POOL_ADDR,
                name: "SOL / USDC",
                dexId: "orca",
                dexName: "Orca",
                priceUsd: 100,
                reserveUsd: 50_000_000,
                baseToken: { address: SOL_MINT, symbol: "SOL", name: "Solana", decimals: 9 },
                quoteToken: { address: USDC_MINT, symbol: "USDC", name: "USD Coin", decimals: 6 },
                observation: { source: "coingecko-pro", observedAt: T },
              },
              coinOverview: null,
            },
            {
              headers: {
                Date: new Date(T + 43_000).toUTCString(),
                Age: "13",
              },
            },
          );
        }
        return hung.promise;
      }),
    );

    const { Wrapper } = makeWrapper();
    const { result } = renderHook(() => usePoolFull(SOL_POOL_ADDR, true), { wrapper: Wrapper });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(result.current.data?.poolDetail?.address).toBe(SOL_POOL_ADDR);
    expect((result.current as unknown as { poolPriceStale?: boolean }).poolPriceStale).toBe(false);

    // Advance 65.5s (to T + 121.5s): refetch triggered at T+101s is still hung, observation is 121.5s old!
    await act(async () => {
      await vi.advanceTimersByTimeAsync(65_500);
    });
    expect((result.current as unknown as { poolPriceStale?: boolean }).poolPriceStale).toBe(true);
  });
});

describe("Batch 4 UI · M17: 17s-fast client does not enter a tight quote refresh loop", () => {
  it("sends only 1 quote request in 2.5s when client clock is 17s fast and server sends valid Date", async () => {
    const serverT = Date.UTC(2026, 11, 15, 10, 0, 0);
    vi.useFakeTimers();
    // Client clock is 17s FAST!
    vi.setSystemTime(serverT + 17_000);

    const pool = makePool({}, serverT);
    const query = ticketParams(
      { inputMint: USDC_MINT, outputMint: SOL_MINT, amountRaw: "1000000000", slippageBps: 50 },
      6,
      9,
      50_000_000,
      25,
    );
    const fetchMock = vi.fn(async () => {
      const realServerNow = Date.now() - 17_000;
      const { quote } = solAuditFixture(pool, 1000, realServerNow);
      return Response.json(
        { quote, fetchedAt: new Date(realServerNow).toISOString() },
        { headers: { Date: new Date(realServerNow).toUTCString() } },
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const { Wrapper } = makeWrapper();
    const { result } = renderHook(
      () => {
        const ticket = useTicketQuote("order-1", query, false);
        useQuoteRefresh("order-1", false, ticket);
        return ticket;
      },
      { wrapper: Wrapper },
    );

    for (let i = 0; i < 8; i += 1) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(260);
      });
    }
    expect(result.current.jupiterError).toBeNull();
    expect(result.current.jupiterQuote).not.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("Batch 4 UI · N03: idle expiry automatically updates GenUiPanel and ExecutionFlowPanel with reason and Refresh", () => {
  it("switches to stale notice + Refresh plan after 31s idle in both GenUiPanel and linked ExecutionFlowPanel", async () => {
    const T = Date.UTC(2026, 11, 15, 10, 0, 0);
    vi.useFakeTimers();
    vi.setSystemTime(T);

    const pool = makePool({}, T);
    const spec = makeAuditSpec(pool, 100, T);
    const genNode: WhiteboardNodeItem = {
      id: "genui_app_1",
      kind: "genui-app",
      title: "SOL Audit",
      poolAddress: pool.address,
      collapsed: false,
      params: { ...DEFAULT_NODE_PARAMS },
      genUiApp: spec,
      genUiValues: {},
      sourcePrompt: "Simulate buying SOL with 100 USDC",
    };
    const flowConfig = buildExecutionFlowFromGenUi({ genUiNode: genNode, pool, allPools: [pool], isVi: false });
    const flowNode: WhiteboardNodeItem = {
      id: "exec_1",
      kind: "execution-flow",
      title: "Flow · SOL Audit",
      poolAddress: pool.address,
      collapsed: false,
      params: { ...DEFAULT_NODE_PARAMS },
      executionFlowConfig: flowConfig,
    };

    useWorkbenchStore.setState({
      pools: [pool],
      activePoolAddress: pool.address,
      graph: { nodes: [genNode, flowNode], edges: [] },
    });

    const onRunPrompt = vi.fn();
    const { Wrapper } = makeWrapper();
    render(
      <>
        <GenUiPanel
          node={genNode}
          spec={spec}
          pool={pool}
          title="SOL Audit"
          values={{}}
          mode="dock"
          onChangeValue={vi.fn()}
          onRunPrompt={onRunPrompt}
        />
        <ExecutionFlowPanel
          node={flowNode}
          pool={pool}
          allPools={[pool]}
          allNodes={[genNode, flowNode]}
          {...({ onRunPrompt } as Record<string, unknown>)}
        />
      </>,
      { wrapper: Wrapper },
    );

    expect(screen.queryByTestId("genui-refresh-plan-btn")).toBeNull();

    // Advance 31s with ZERO user interaction or external prop updates!
    await act(async () => {
      await vi.advanceTimersByTimeAsync(31_000);
    });

    expect(screen.queryByTestId("genui-refresh-plan-btn")).not.toBeNull();
    expect(screen.queryByTestId("exec-refresh-plan-btn")).not.toBeNull();
    expect(screen.queryByText(/0\/0 Dry run/i)).toBeNull();
  });
});
