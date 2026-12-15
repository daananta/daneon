import { TooltipProvider } from "@radix-ui/react-tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TerminalRightStats } from "@/components/terminal/TerminalRightStats";
import { AccountModePopover } from "@/components/workbench/AccountModePopover";
import { DaNeonWorkbench } from "@/components/workbench/DaNeonWorkbench";
import { ExecutionPipelineRunner } from "@/panels/execution/ExecutionFlowPanel";
import { useWorkbenchStore, WATCH_WALLET_STORAGE_KEY } from "@/store/workbenchStore";
import { DEFAULT_NODE_PARAMS, type WhiteboardNodeItem } from "@/whiteboard/types";
import { buildExecutionFlowFromGenUi } from "../execution-flow";
import { poolLimitCase } from "../replay/pool-limit";
import { readPunchReplay } from "../replay/punch";
import { SOL_MINT, USDC_MINT } from "../solana-assets";
import { compileStrategyIR, validateStrategyIR } from "../strategy-ir";
import { JUP_POOL, SOL_POOL } from "./helpers/pbt-strategy-ir-arbs";

vi.mock("@/lib/live-tick-hub", () => ({
  useLiveMintTick: () => ({ priceUsd: null }),
  useLiveMintPrices: () => ({}),
}));

vi.mock("next/dynamic", () => ({ default: () => () => null }));
vi.mock("@/components/workbench/right/RightSidebar", () => ({ RightSidebar: () => null }));
vi.mock("@/components/workbench/CoinPickerDropdown", () => ({ CoinPickerDropdown: () => null }));

let client: QueryClient;

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  useWorkbenchStore.setState(useWorkbenchStore.getInitialState(), true);
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Unexpected request")));
});

afterEach(() => {
  cleanup();
  client.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  useWorkbenchStore.setState(useWorkbenchStore.getInitialState(), true);
});

// Keep the real quote validators and both directions of the ticket active.
function quoteResponse(params: URLSearchParams) {
  const inputMint = params.get("inputMint");
  const outputMint = params.get("outputMint");
  const inAmount = params.get("amountRaw");
  const inputDecimals = Number(params.get("inputDecimals"));
  const outputDecimals = Number(params.get("outputDecimals"));
  const price = (mint: string | null) => mint === SOL_MINT ? SOL_POOL.priceUsd : mint === USDC_MINT ? 1 : JUP_POOL.priceUsd;
  const inAmountUi = Number(inAmount) / 10 ** inputDecimals;
  const outAmountUi = inAmountUi * price(inputMint) / price(outputMint) * 0.999;
  const outAmount = String(Math.floor(outAmountUi * 10 ** outputDecimals));
  const observedAt = Date.now();
  return Response.json(
    {
      fetchedAt: new Date(observedAt).toISOString(),
      quote: {
        network: "solana", source: "jupiter-live", observedAt, inputMint, outputMint, inAmount, outAmount,
        inputDecimals, outputDecimals, inAmountUi,
        outAmountUi: Number(outAmount) / 10 ** outputDecimals, otherAmountThreshold: outAmount,
        slippageBps: Number(params.get("slippageBps")), priceImpactPct: 0.1, dexLabels: ["Orca"],
        routePlan: [{ dexLabel: "Orca", ammKey: SOL_POOL.address, inputMint, outputMint, percent: 100 }],
      },
    },
    { headers: { Date: new Date(observedAt).toUTCString() } },
  );
}

function renderLiveBuy(pool: typeof SOL_POOL, readIntel: () => Response | Promise<Response>) {
  useWorkbenchStore.setState({ tradingMode: "real" });
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    const { pathname, searchParams } = new URL(url, "http://localhost");
    if (pathname === "/api/solana-intel") return readIntel();
    if (pathname === "/api/jupiter-quote") return quoteResponse(searchParams);
    throw new Error("Unexpected request " + pathname);
  }));
  render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <TerminalRightStats pool={pool} poolDetail={null} coinOverview={null}
          walletAddress={USDC_MINT} walletProvider={{ connect: vi.fn(), signAndSendTransaction: vi.fn() }} />
      </TooltipProvider>
    </QueryClientProvider>
  );
  return screen.getByTestId<HTMLButtonElement>("live-sign-swap-btn");
}

describe("TerminalRightStats live buy", () => {
  const blocked = "On-chain mint verification unavailable. Live buy blocked.";
  const verified = { onChain: { ok: true, decimals: 6, top10SupplyPct: 8 } };

  it.each([
    ["HTTP error", () => Response.json({ error: "RPC unavailable" }, { status: 503 })],
    ["unverified mint", () => Response.json({ onChain: { ok: false } })],
    ["missing audit", () => Response.json({})],
  ] as const)("blocks JUP with a valid round trip but %s", async (_, readIntel) => {
    const button = renderLiveBuy(JUP_POOL, readIntel);
    await waitFor(() => expect(client.getQueriesData({ queryKey: ["sell-back"] })
      .some(([, value]) => !!value)).toBe(true));
    expect(screen.getByText(blocked)).toBeTruthy();
    expect(button.disabled).toBe(true);
  });

  it("blocks a failed refresh even when the last successful audit is still cached", async () => {
    const readIntel = vi.fn().mockReturnValueOnce(Response.json(verified))
      .mockReturnValueOnce(Response.json({}, { status: 502 }));
    const button = renderLiveBuy(JUP_POOL, readIntel);
    await waitFor(() => expect(button.disabled).toBe(false));
    await act(() => client.invalidateQueries({ queryKey: ["solana-intel"] }));
    await screen.findByText(blocked);
    expect(client.getQueryData(["solana-intel", JUP_POOL.baseMint, JUP_POOL.address])).toEqual(verified);
    expect(button.disabled).toBe(true);
  });

  it("allows USDC to SOL with a valid round trip even if intel fails", async () => {
    const button = renderLiveBuy(SOL_POOL, () => Response.json({}, { status: 503 }));
    await waitFor(() => expect(button.disabled).toBe(false));
    expect(button.textContent).toContain("Sign Buy SOL");
    expect(screen.queryByText(blocked)).toBeNull();
  });

  it("does not wait on an unrelated intel request when buying USDC with SOL", async () => {
    const intel = Promise.withResolvers<Response>();
    const button = renderLiveBuy({
      ...SOL_POOL, name: "USDC / SOL", priceUsd: 1, baseSymbol: "USDC", baseMint: USDC_MINT,
      quoteSymbol: "SOL", quoteMint: SOL_MINT, isSolPaired: true,
    }, () => intel.promise);
    fireEvent.click(screen.getByTestId("quote-asset-toggle-sol"));
    await waitFor(() => expect(button.disabled).toBe(false));
    expect(button.textContent).toContain("Sign Buy USDC");
    expect(client.isFetching({ queryKey: ["solana-intel"] })).toBe(1);
    await act(async () => intel.resolve(Response.json({ onChain: { ok: false } })));
    await waitFor(() => expect(client.isFetching({ queryKey: ["solana-intel"] })).toBe(0));
    expect(button.disabled).toBe(false);
  });
});

function renderAudit(amountUsd: number) {
  const pool = { ...SOL_POOL, observation: { source: "coingecko-pro" as const, observedAt: Date.now() } };
  const ir = validateStrategyIR({
    mode: "strategy", locale: "en", horizonDays: 30, shockRange: { minPct: -30, maxPct: 40 },
    capital: { amount: 1000, denomination: "usd", symbol: "USDC" },
    wantsBacktest90d: false, leverageAllowed: false,
    legs: [{ id: "spot", kind: "spot", asset: "SOL", funding: { source: "wallet", weightPct: 100 } }],
  }).ir!;
  const { spec } = compileStrategyIR(ir, { pools: [pool], primaryPool: pool, risk: null, jupiter: null, volatility: null });
  const genUiNode: WhiteboardNodeItem = {
    id: "test", title: "Buy SOL", kind: "genui-app", collapsed: false,
    poolAddress: pool.address, params: { ...DEFAULT_NODE_PARAMS }, genUiApp: spec,
  };
  const config = buildExecutionFlowFromGenUi({ genUiNode, pool, allPools: [pool], isVi: false });
  expect(config.steps[0].protocol).toBe("solana-audit");
  config.steps[0] = { ...config.steps[0], amountUsd, amountFormula: String(amountUsd) };
  useWorkbenchStore.setState({ tradingMode: "demo", pools: [pool] });
  render(
    <QueryClientProvider client={client}>
      <ExecutionPipelineRunner config={config} linkedGenUiNode={genUiNode} resolvedPool={pool} />
    </QueryClientProvider>
  );
}

describe("ExecutionFlowPanel audit", () => {
  it.each([
    { amountUsd: 0, mode: "execute" },
    { amountUsd: 0, mode: "simulate" },
    { amountUsd: 0.5, mode: "execute" },
  ])("$mode sends the $amountUsd audit and keeps the next step locked on failure", async ({ amountUsd, mode }) => {
    const request = vi.fn<typeof fetch>(async () => Response.json({
      ok: false, protocol: "solana-audit", verificationScope: "onchain-audit", auditVerdict: null,
      slot: null, unitsConsumed: null, verifiedProgramId: null, verifiedProgramName: null,
      verifiedAccounts: [], logs: [], programsInvoked: [], summaryEn: "On-chain mint verification failed.",
    }));
    vi.stubGlobal("fetch", request);
    renderAudit(amountUsd);
    if (mode === "simulate") {
      fireEvent.click(screen.getByTestId("exec-step-menu-1"));
      fireEvent.click(screen.getByTestId("exec-sim-step-1"));
    } else {
      fireEvent.click(screen.getByTestId("exec-run-step-1"));
    }
    expect(request).toHaveBeenCalledWith("/api/protocol-simulate", expect.objectContaining({ method: "POST" }));
    const [, init] = request.mock.calls[0];
    expect(JSON.parse(String(init?.body))).toMatchObject({ protocol: "solana-audit", amountUsd });
    await waitFor(() => expect(screen.getByTestId("exec-step-status-1").textContent).toContain("Error"));
    expect(screen.getByTestId<HTMLButtonElement>("exec-run-step-2").disabled).toBe(true);
    expect(useWorkbenchStore.getState().strategyRuns.flatMap(run => run.steps)
      .some(step => step.state === "executed")).toBe(false);
  });
});

function renderWorkbench() {
  const response = Promise.withResolvers<Response>();
  const request = vi.fn<(signal: AbortSignal) => Promise<Response>>().mockReturnValue(response.promise);
  vi.stubGlobal("fetch", async (url: string, options: RequestInit) => {
    if (url.startsWith("/api/solana-wallet?")) return request(options.signal!);
    if (url.startsWith("/api/pools")) return Response.json({ pools: [SOL_POOL] });
    throw new Error("Unexpected request " + url);
  });
  localStorage.setItem(WATCH_WALLET_STORAGE_KEY, JSON.stringify({ address: SOL_MINT }));
  const view = render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <DaNeonWorkbench replay={{ price: readPunchReplay()!, pool: poolLimitCase()! }} />
      </TooltipProvider>
    </QueryClientProvider>
  );
  return { ...view, request, complete: async (address: string) => {
    await act(async () => response.resolve(Response.json({ address, totalValueUsd: 42, holdings: [], tokenCount: 0 })));
  } };
}

describe("workbench restore", () => {
  it.each(["valid", "removed", "mismatched", "unmounted"])("checks the saved watch address on completion (%s)", async state => {
    const { request, complete, unmount } = renderWorkbench();
    await waitFor(() => expect(request).toHaveBeenCalledOnce());
    const [signal] = request.mock.calls[0];
    expect(signal.aborted).toBe(false);
    if (state === "unmounted") {
      unmount();
      expect(signal.aborted).toBe(true);
      return;
    }
    if (state === "removed") localStorage.removeItem(WATCH_WALLET_STORAGE_KEY);
    await complete(state === "mismatched" ? USDC_MINT : SOL_MINT);
    expect(screen.getByTestId("topbar-account-btn").dataset.walletMode).toBe(state === "valid" ? "watch" : "none");
    if (state === "valid") expect(signal.aborted).toBe(true);
  });

  it("opens the replay dialog only once while already open", () => {
    const { container } = renderWorkbench();
    const dialog = container.querySelector("dialog")!;
    const show = vi.spyOn(dialog, "showModal");
    const button = screen.getByTestId("reopen-replay");
    fireEvent.click(button);
    fireEvent.click(button);
    expect(dialog.open).toBe(true);
    expect(show).toHaveBeenCalledOnce();
  });
});

describe("wallet selection", () => {
  it("cancels an in-flight inspection on disconnect and stays disconnected after a late response", async () => {
    const pending = Promise.withResolvers<Response>();
    vi.stubGlobal("fetch", vi.fn().mockReturnValue(pending.promise));
    useWorkbenchStore.setState({ tradingMode: "real" });
    const onWalletChange = vi.fn();
    const portfolio = {
      address: SOL_MINT, solBalance: 1, solPriceUsd: 100, totalValueUsd: 100, tokenCount: 0, token2022Count: 0,
      holdings: [], rpcSource: "test", fetchedAt: new Date().toISOString(),
    };
    render(<AccountModePopover open onOpenChange={vi.fn()} onWalletChange={onWalletChange} onSimulateWallet={vi.fn()}
      wallet={{ mode: "watch", walletName: "Test", address: SOL_MINT, provider: null, portfolio }}
      externalInspectAddress={{ address: USDC_MINT, seq: 1 }} />);
    await waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    const signal = vi.mocked(fetch).mock.calls[0][1]?.signal;
    fireEvent.click(screen.getByTitle("Disconnect wallet"));
    expect(signal?.aborted).toBe(true);
    await act(async () => pending.resolve(Response.json({ ...portfolio, address: USDC_MINT })));
    expect(onWalletChange).toHaveBeenCalledExactlyOnceWith(null);
    expect(useWorkbenchStore.getState().tradingMode).toBe("demo");
  });

  it("ignores a superseded wallet even if its response body finishes last", async () => {
    const first = Promise.withResolvers<object>();
    const firstBody = vi.fn(() => first.promise);
    const portfolio = (address: string) => ({ address, totalValueUsd: 1, holdings: [], tokenCount: 0 });
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce({ ok: true, json: firstBody })
      .mockResolvedValueOnce(Response.json(portfolio(USDC_MINT))));
    const props = {
      open: false, wallet: null, onWalletChange: vi.fn(), onOpenChange: vi.fn(), onSimulateWallet: vi.fn(),
    };
    const view = render(<AccountModePopover {...props} externalInspectAddress={{ address: SOL_MINT, seq: 1 }} />);
    await waitFor(() => expect(firstBody).toHaveBeenCalledOnce());
    const signal = vi.mocked(fetch).mock.calls[0][1]?.signal;
    view.rerender(<AccountModePopover {...props} externalInspectAddress={{ address: USDC_MINT, seq: 2 }} />);
    await waitFor(() => expect(props.onWalletChange).toHaveBeenCalledWith(expect.objectContaining({ address: USDC_MINT })));
    expect(signal?.aborted).toBe(true);
    await act(async () => first.resolve(portfolio(SOL_MINT)));
    expect(props.onWalletChange).toHaveBeenCalledOnce();
  });
});
