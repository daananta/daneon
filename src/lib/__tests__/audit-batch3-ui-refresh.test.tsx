// @vitest-environment happy-dom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TooltipProvider } from "@radix-ui/react-tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { LanguageProvider } from "@/lib/i18n";
import { GenUiPanel } from "@/panels/genui/GenUiPanel";
import { ExecutionFlowPanel } from "@/panels/execution/ExecutionFlowPanel";
import { RightAiChatPane } from "@/components/workbench/right/RightAiChatPane";
import { buildExecutionFlowFromGenUi } from "@/lib/execution-flow";
import { compileStrategyIR } from "@/lib/strategy-ir/compiler";
import type { StrategyIR } from "@/lib/strategy-ir/schema";
import type { GatheredEvidence } from "@/lib/genui/types";
import { SOL_MINT, TOKEN_PROGRAM_ID, USDC_MINT } from "@/lib/solana-assets";
import type { SolanaPool } from "@/lib/types";
import type { WhiteboardNodeItem } from "@/whiteboard/types";
import { createInitialPaperWallet } from "@/lib/paper-wallet";
import { useWorkbenchStore } from "@/store/workbenchStore";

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
  toast: {
    info: vi.fn(),
    success: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
  },
}));

const FART_MINT_A = "5842jNQd51111111111111111111111111111111111";
const FART_MINT_B = "5fQPsn8ho1111111111111111111111111111111111";
const FART_POOL_A = "FartPoo1A1111111111111111111111111111111111";
const FART_POOL_B = "FartPoo1B1111111111111111111111111111111111";
const SOL_USDC_POOL_ADDR = "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE";

function demoLocks() {
  const queues = new Map<string, Promise<void>>();
  Object.defineProperty(globalThis.navigator, "locks", {
    configurable: true,
    value: {
      request: async <T,>(name: string, fn: () => Promise<T> | T): Promise<T> => {
        const prev = queues.get(name) ?? Promise.resolve();
        let release!: () => void;
        const gate = new Promise<void>((r) => {
          release = r;
        });
        queues.set(name, prev.then(() => gate));
        await prev;
        try {
          return await fn();
        } finally {
          release();
        }
      },
    },
  });
}

function Providers({ children }: { children: React.ReactNode }) {
  const [client] = React.useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  );
  return (
    <QueryClientProvider client={client}>
      <LanguageProvider>
        <TooltipProvider>{children}</TooltipProvider>
      </LanguageProvider>
    </QueryClientProvider>
  );
}

function makePool(overrides: Partial<SolanaPool> = {}, now = Date.now()): SolanaPool {
  return {
    address: overrides.address ?? SOL_USDC_POOL_ADDR,
    name: overrides.name ?? `${overrides.baseSymbol ?? "SOL"} / USDC 0.04%`,
    baseSymbol: overrides.baseSymbol ?? "SOL",
    quoteSymbol: overrides.quoteSymbol ?? "USDC",
    baseMint: overrides.baseMint ?? SOL_MINT,
    quoteMint: overrides.quoteMint ?? USDC_MINT,
    dexId: overrides.dexId ?? "orca",
    dexName: overrides.dexName ?? "Orca",
    priceUsd: overrides.priceUsd ?? 100,
    quotePriceUsd: overrides.quotePriceUsd ?? 1,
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
  const evidence: GatheredEvidence = {
    primaryPool: pool,
    pools: [pool],
    risk: {
      mint: pool.baseMint,
      poolAddress: pool.address,
      symbol: pool.baseSymbol,
      effectiveTop10Pct: 13,
      onChain: {
        mint: pool.baseMint,
        ok: true,
        rpcStatus: "ok",
        tokenProgram: "spl-token",
        programOwner: TOKEN_PROGRAM_ID,
        decimals: 6,
        rawSupply: "1000000000000",
        supplyUi: 1_000_000,
        isInitialized: true,
        mintAuthority: null,
        freezeAuthority: null,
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
        top10SupplyPct: 13,
        largestAccounts: [],
        largestAccountsStatus: "ok",
        slot: 300_000_000,
        rpcHost: "api.mainnet-beta.solana.com",
        error: null,
        fetchedAt: new Date(now).toISOString(),
      },
      coingecko: {
        mint: pool.baseMint,
        poolAddress: pool.address,
        symbol: pool.baseSymbol,
        name: pool.baseSymbol,
        imageUrl: null,
        gtScore: 90,
        gtVerified: true,
        isHoneypot: false,
        mintAuthority: "no",
        freezeAuthority: "no",
        holdersCount: 1000,
        top10HolderPct: 13,
        categories: [],
        recentTrades: [],
        whaleTradesCount: 0,
        anomalousTradesCount: 0,
        buyVolumeSharePct: 50,
        verdict: "Clean",
        verdictReasons: [],
        source: "coingecko-pro",
      },
      unified: {
        riskTier: "low",
        badgeVi: "An toàn",
        badgeEn: "Low Risk",
        score: 95,
        reasonsVi: [],
        reasonsEn: [],
        hardBlockFlags: [],
      } as unknown as NonNullable<GatheredEvidence["risk"]>["unified"],
    },
    jupiter: {
      comparisonCurve: [],
      fetchedAt: new Date(now).toISOString(),
      recommendedSplits: 1,
      quote: {
        network: "solana",
        source: "jupiter-live",
        inputMint: USDC_MINT,
        outputMint: pool.baseMint,
        inputDecimals: 6,
        outputDecimals: 6,
        inAmount: String(Math.round(amountUsdc * 1e6)),
        outAmount: String(Math.max(1, Math.round((amountUsdc / pool.priceUsd) * 1e6))),
        otherAmountThreshold: String(Math.max(1, Math.floor((amountUsdc / pool.priceUsd) * 1e6 * 0.995))),
        inAmountUi: amountUsdc,
        outAmountUi: amountUsdc / pool.priceUsd,
        minOutAmountUi: (amountUsdc / pool.priceUsd) * 0.995,
        amountUsd: amountUsdc,
        swapUsdValue: amountUsdc,
        effectivePriceUsd: pool.priceUsd,
        priceImpactPct: 0.15,
        jupiterPriceImpactPct: 0.15,
        singlePoolImpactPct: 0.2,
        slippageSavingsPct: 0.05,
        slippageSavingsUsd: 0.05,
        slippageBps: 50,
        routePlan: [
          {
            dexLabel: "Orca",
            ammKey: pool.address,
            inputMint: USDC_MINT,
            outputMint: pool.baseMint,
            percent: 100,
          },
        ],
        dexLabels: ["Orca"],
        verdict: "Clean Direct Fill",
        verdictDetail: "Direct fill",
        contextSlot: 300_000_000,
        timeTakenMs: 50,
        observedAt: now,
      },
    },
    volatility: null,
  };
  return compileStrategyIR(ir, evidence, { now }).spec;
}

beforeEach(() => {
  demoLocks();
  useWorkbenchStore.setState({
    paperWallet: createInitialPaperWallet(),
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
  vi.useRealTimers();
});

describe("Batch 3 UI · B11: GenUiPanel refresh & RightAiChatPane preserve original mint/pool and reject mismatched responses", () => {
  it("passes structured refreshTarget for FARTCOIN pool A even when workbench activePoolAddress switched to FARTCOIN pool B", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const t0 = Date.now();
    const poolA = makePool({
      address: FART_POOL_A,
      baseSymbol: "FARTCOIN",
      baseMint: FART_MINT_A,
      dexId: "orca",
      dexName: "Orca",
      priceUsd: 0.45,
    }, t0);
    const poolB = makePool({
      address: FART_POOL_B,
      baseSymbol: "FARTCOIN",
      baseMint: FART_MINT_B,
      dexId: "pumpswap",
      dexName: "PumpSwap",
      priceUsd: 0.99,
    }, t0);
    const specA = makeAuditSpec(poolA, 700.125, t0);
    useWorkbenchStore.setState({
      pools: [poolA, poolB],
      activePoolAddress: FART_POOL_B,
    });

    vi.setSystemTime(t0 + 41_000);
    const onRunPrompt = vi.fn();
    const onRefreshPlan = vi.fn();
    const nodeA: WhiteboardNodeItem = {
      id: "genui_app_1",
      kind: "genui-app",
      title: "FARTCOIN Audit",
      poolAddress: FART_POOL_A,
      collapsed: false,
      params: { capitalUsd: 700, rangeMinPct: -15, rangeMaxPct: 15, shockPct: 0, hedgeShiftPct: 0, goldWeightPct: 0, usdcWeightPct: 0, horizonDays: 30 },
      genUiApp: specA,
      sourcePrompt: "Simulate buying FARTCOIN with 700.125 USDC for 30 days",
    };

    render(
      <GenUiPanel
        node={nodeA}
        spec={specA}
        pool={poolA}
        title="FARTCOIN Audit"
        values={{}}
        mode="dock"
        onChangeValue={vi.fn()}
        onRunPrompt={onRunPrompt}
        {...({ onRefreshPlan } as Record<string, unknown>)}
      />,
      { wrapper: Providers },
    );

    const refreshBtn = screen.getByTestId("genui-refresh-plan-btn");
    fireEvent.click(refreshBtn);
    expect(onRefreshPlan).toHaveBeenCalledTimes(1);
    expect(onRefreshPlan.mock.calls[0][1]).toMatchObject({
      nodeId: "genui_app_1",
      mint: FART_MINT_A,
      poolAddress: FART_POOL_A,
      venue: "orca",
    });
  });

  it("RightAiChatPane sends pool A in POST body when refreshTarget pins pool A, and refuses to apply a response whose mint switched to B", async () => {
    const now = Date.now();
    const poolA = makePool({
      address: FART_POOL_A,
      baseSymbol: "FARTCOIN",
      baseMint: FART_MINT_A,
      dexId: "orca",
      dexName: "Orca",
      priceUsd: 0.45,
    }, now);
    const poolB = makePool({
      address: FART_POOL_B,
      baseSymbol: "FARTCOIN",
      baseMint: FART_MINT_B,
      dexId: "pumpswap",
      dexName: "PumpSwap",
      priceUsd: 0.99,
    }, now);
    const specB = makeAuditSpec(poolB, 700.125, now);

    useWorkbenchStore.setState({
      pools: [poolA, poolB],
      activePoolAddress: FART_POOL_B,
      graph: { nodes: [], edges: [] },
    });

    const postedBodies: Record<string, unknown>[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/whiteboard-plan")) {
        postedBodies.push(JSON.parse(String(init?.body ?? "{}")));
        // Simulate a server returning a mismatched plan for mint B!
        return new Response(
          JSON.stringify({
            action: "replace",
            reply: "Created plan for FARTCOIN B",
            toolTrace: [],
            followUpPrompts: [],
            newlyAddedNodeIds: ["genui_app_2"],
            nextGraph: {
              nodes: [
                {
                  id: "genui_app_2",
                  kind: "genui-app",
                  title: "FARTCOIN B",
                  poolAddress: FART_POOL_B,
                  collapsed: false,
                  params: { capitalUsd: 700, rangeMinPct: -15, rangeMaxPct: 15, shockPct: 0, hedgeShiftPct: 0, goldWeightPct: 0, usdcWeightPct: 0, horizonDays: 30 },
                  genUiApp: specB,
                },
              ],
              edges: [],
            },
            plannerSource: "local",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("{}", { status: 200 });
    });

    const onPlanApplied = vi.fn();
    render(
      <RightAiChatPane
        onExplorePool={vi.fn()}
        visible
        graph={{ nodes: [], edges: [] }}
        activePoolAddress={FART_POOL_B}
        onPlanApplied={onPlanApplied}
        externalPromptRequest={{
          text: "Simulate buying FARTCOIN with 700.125 USDC for 30 days",
          seq: 1,
          refreshTarget: {
            nodeId: "genui_app_1",
            mint: FART_MINT_A,
            symbol: "FARTCOIN",
            poolAddress: FART_POOL_A,
            venue: "orca",
            mode: "token-audit",
          },
        } as unknown as { text: string; seq: number }}
      />,
      { wrapper: Providers },
    );

    await waitFor(() => expect(postedBodies.length).toBe(1));
    expect(postedBodies[0].activePoolAddress).toBe(FART_POOL_A);
    expect(postedBodies[0].refreshTarget).toMatchObject({
      mint: FART_MINT_A,
      poolAddress: FART_POOL_A,
      venue: "orca",
    });

    // Response returned mint B instead of mint A -> MUST NOT apply to workspace!
    await waitFor(() => {
      expect(screen.queryByText(/no longer matches|không còn khớp/i)).not.toBeNull();
    });
    expect(onPlanApplied).not.toHaveBeenCalled();
  });
});

describe("Batch 3 UI · B10 live depeg blocks ExecutionFlowPanel", () => {
  it("blocks running a 100 USDC plan when the live pool's USDC price drops to 0.72 after 4 seconds", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const now = Date.now();
    const initialPool = makePool({ quotePriceUsd: 1.0 }, now);
    const spec = makeAuditSpec(initialPool, 100, now);
    const genNode: WhiteboardNodeItem = {
      id: "genui_app_1",
      kind: "genui-app",
      title: "SOL Audit",
      poolAddress: initialPool.address,
      collapsed: false,
      params: { capitalUsd: 100, rangeMinPct: -15, rangeMaxPct: 15, shockPct: 0, hedgeShiftPct: 0, goldWeightPct: 0, usdcWeightPct: 0, horizonDays: 30 },
      genUiApp: spec,
      genUiValues: {},
    };
    const flowConfig = buildExecutionFlowFromGenUi({
      genUiNode: genNode,
      pool: initialPool,
      allPools: [initialPool],
      isVi: false,
    });
    expect(flowConfig.steps.length).toBeGreaterThan(0);
    const flowNode: WhiteboardNodeItem = {
      id: "exec_1",
      kind: "execution-flow",
      title: "Flow",
      poolAddress: initialPool.address,
      collapsed: false,
      params: genNode.params,
      executionFlowConfig: flowConfig,
    };

    const fetchSpy = vi.spyOn(globalThis, "fetch");
    vi.setSystemTime(now + 4_000);
    const liveDepeggedPool = makePool({ quotePriceUsd: 0.72 }, now + 4_000);
    useWorkbenchStore.setState({
      pools: [liveDepeggedPool],
      activePoolAddress: liveDepeggedPool.address,
      graph: { nodes: [genNode, flowNode], edges: [] },
    });

    render(
      <ExecutionFlowPanel
        node={flowNode}
        pool={liveDepeggedPool}
        allPools={[liveDepeggedPool]}
        allNodes={[genNode, flowNode]}
      />,
      { wrapper: Providers },
    );

    // Must show analysis-only / funding notice and NOT offer executable run button
    expect(screen.queryByText(/Funding is unconfirmed|Chưa xác nhận đủ tài sản/i)).not.toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(useWorkbenchStore.getState().paperWallet.usdcBalance).toBe(1000);
  });
});
