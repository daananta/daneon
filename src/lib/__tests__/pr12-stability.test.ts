// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@radix-ui/react-tooltip";
import { TerminalRightStats } from "@/components/terminal/TerminalRightStats";
import { useWorkbenchStore, type LiveTradeRecord } from "@/store/workbenchStore";
import { usePendingSwaps } from "@/components/workbench/usePendingSwaps";
import * as ticks from "../live-tick-hub";
import {
  createInitialPaperWallet, executePaperBuy, loadDemoSnapshot, PAPER_WALLET_STORAGE_KEY,
  savePaperWallet, saveRealRunHistory,
} from "../paper-wallet";
import { STRATEGY_RUNS_STORAGE_KEY } from "../demo/stored-runs";
import type { StrategyRunRecord } from "../strategy-runs";
import { SOL_MINT, USDC_MINT } from "../solana-assets";
import { demoLocks } from "./helpers/demo-locks";
import { SOL_POOL } from "./helpers/pbt-strategy-ir-arbs";
import { PUBLIC_DRY_RUN_SIGNER } from "../jupiter-simulate";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  useWorkbenchStore.setState(useWorkbenchStore.getInitialState(), true);
});

describe("in-flight terminal orders", () => {
  const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

  function terminal() {
    vi.useFakeTimers();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const provider = { connect: vi.fn(), signAndSendTransaction: vi.fn() };
    const tick = vi.spyOn(ticks, "useLiveMintTick").mockReturnValue({ ...ticks.EMPTY_TICK_STATE, priceUsd: 100 });
    vi.spyOn(ticks, "useLiveMintPrices").mockReturnValue({});
    const simulation = Promise.withResolvers<Response>();
    const builder = vi.fn(() => Response.json({ error: "Fixture builder refused" }, { status: 409 }));
    const fetcher = vi.fn(async (path: string) => {
      const { pathname, searchParams } = new URL(path, "http://localhost");
      if (pathname === "/api/solana-intel") return Response.json({ onChain: { ok: true, decimals: 9 } });
      if (pathname === "/api/jupiter-simulate") return simulation.promise;
      if (pathname === "/api/jupiter-swap") return builder();
      if (pathname !== "/api/jupiter-quote") throw new Error("Unexpected request " + pathname);
      const inputMint = searchParams.get("inputMint");
      const outputMint = searchParams.get("outputMint");
      const inputDecimals = Number(searchParams.get("inputDecimals"));
      const outputDecimals = Number(searchParams.get("outputDecimals"));
      const inAmount = searchParams.get("amountRaw");
      const inAmountUi = Number(inAmount) / 10 ** inputDecimals;
      const outAmountUi = inputMint === SOL_MINT ? inAmountUi * 100 : inAmountUi / 100;
      const outAmount = String(Math.floor(outAmountUi * 10 ** outputDecimals));
      const nowMs = Date.now();
      return Response.json(
        {
          fetchedAt: new Date(nowMs).toISOString(),
          quote: {
            network: "solana", source: "jupiter-live", observedAt: nowMs, priceImpactPct: 0.1,
            inputMint, outputMint, inputDecimals, outputDecimals, inAmount, inAmountUi, outAmount, outAmountUi,
            otherAmountThreshold: outAmount, slippageBps: Number(searchParams.get("slippageBps")),
            routePlan: [{ dexLabel: "Orca", ammKey: SOL_POOL.address, inputMint, outputMint, percent: 100 }],
            dexLabels: ["Orca"],
          },
        },
        { headers: { Date: new Date(nowMs).toUTCString() } },
      );
    });
    vi.stubGlobal("fetch", fetcher);
    const panel = (walletAddress = USDC_MINT) => createElement(QueryClientProvider, { client },
      createElement(TooltipProvider, null, createElement(TerminalRightStats, {
        pool: SOL_POOL, poolDetail: null, coinOverview: null, walletAddress, walletProvider: provider,
      })));
    const view = render(panel());
    const finish = (live: boolean) => act(async () => simulation.resolve(Response.json({
      ok: true, rpcErr: null, targetProgramInvoked: true, isDownscaledDryRun: false, slot: 123,
      simulationMode: live ? "connected-wallet" : "public-dry-run",
      simulatedSigner: live ? USDC_MINT : PUBLIC_DRY_RUN_SIGNER,
      simulatedAmountRaw: live ? "200000000" : "1000000000",
      outAmount: live ? "2000000000" : "100000000",
    })));
    return { tick, finish, client, provider, builder, rerender: (wallet?: string) => view.rerender(panel(wallet)) };
  }

  async function startUsdSell() {
    demoLocks();
    const paperWallet = executePaperBuy(createInitialPaperWallet(), {
      mint: SOL_MINT, symbol: "SOL", tokenReceived: 3, usdcSpent: 300,
    }).state;
    useWorkbenchStore.setState({ paperWallet });
    const panel = terminal();
    fireEvent.click(screen.getByTestId("paper-side-sell"));
    fireEvent.click(screen.getByTestId("sell-unit-toggle"));
    fireEvent.change(screen.getByTestId("swap-sell-input"), { target: { value: "100" } });
    await advance(300);
    fireEvent.click(screen.getByTestId("paper-execute-btn"));
    expect(screen.getByTestId("paper-execute-btn").textContent).toContain("Placing order");
    return { ...panel, paperWallet };
  }

  it("settles exactly the reviewed Demo sell amount when the USD conversion price changes", async () => {
    const { tick, rerender, finish, builder } = await startUsdSell();
    tick.mockReturnValue({ ...ticks.EMPTY_TICK_STATE, priceUsd: 200 });
    rerender();
    expect(screen.getByTestId("sell-unit-conversion").textContent).toContain("≈ 1 SOL");
    await finish(false);
    const saved = useWorkbenchStore.getState().paperWallet;
    expect(saved.trades[0]).toMatchObject({ side: "sell", inAmountUi: 1, outAmountUi: 100 });
    expect(saved.positions[SOL_MINT].amount).toBe(2);
    expect(builder).not.toHaveBeenCalled();
  });

  it("still cancels a pending USD sell when the user edits the ticket", async () => {
    const { finish, paperWallet } = await startUsdSell();
    fireEvent.change(screen.getByTestId("swap-sell-input"), { target: { value: "200" } });
    await finish(false);
    expect(useWorkbenchStore.getState().paperWallet).toBe(paperWallet);
    expect(useWorkbenchStore.getState().paperWalletUnsaved).toBe(false);
    expect(localStorage.getItem(PAPER_WALLET_STORAGE_KEY)).toBeNull();
  });

  it("keeps the verified reverse leg past 20s and scopes builder notices to the original mode and wallet", async () => {
    useWorkbenchStore.setState({ tradingMode: "real" });
    const { client, finish, builder, provider, rerender } = terminal();
    await advance(300);
    await advance(10);
    expect(client.getQueriesData({ queryKey: ["sell-back"] }).some(([, value]) => !!value)).toBe(true);
    await advance(9_000);
    fireEvent.click(screen.getByTestId("live-sign-swap-btn"));
    expect(screen.getByTestId("live-sign-swap-btn").textContent).toContain("Signing");
    await advance(12_000);
    // A cache refresh must not evict the reviewed reverse leg during execution.
    act(() => { client.setQueriesData({ queryKey: ["sell-back"] }, null); });
    await advance(1);
    rerender();
    await finish(true);
    expect(builder).toHaveBeenCalledOnce();
    expect(provider.signAndSendTransaction).not.toHaveBeenCalled();
    expect(screen.getByText("Fixture builder refused")).toBeTruthy();
    act(() => useWorkbenchStore.setState({ tradingMode: "demo" }));
    expect(screen.queryByText("Fixture builder refused")).toBeNull();
    act(() => useWorkbenchStore.setState({ tradingMode: "real" }));
    rerender(SOL_MINT);
    expect(screen.queryByText("Fixture builder refused")).toBeNull();
  });
});

describe("mint tick recovery", () => {
  it("confirms a large move only on a nearby second tick and clears the candidate on accepted ticks", async () => {
    vi.useFakeTimers();
    let priceUsd = 100;
    let source = "GeckoTerminal";
    vi.stubGlobal("fetch", async () => Response.json({ priceUsd, source, timestampMs: Date.now() }));
    const stop = ticks.subscribeMintTick(SOL_MINT, vi.fn());
    const tick = async (price: number, expected: number, provider = "GeckoTerminal") => {
      priceUsd = price;
      source = provider;
      await vi.advanceTimersByTimeAsync(ticks.ACTIVE_POLL_INTERVAL_MS);
      expect(ticks.getMintTickSnapshot(SOL_MINT).priceUsd).toBe(expected);
    };
    try {
      await vi.advanceTimersByTimeAsync(0);
      await tick(10, 100);
      await tick(20, 100);
      await tick(23, 23); // exactly 15% from the new candidate
      await tick(80, 23);
      await tick(22, 22);
      await tick(80, 22);
      await tick(200, 200, "Jupiter · Solana");
      await tick(78, 200);
      await tick(77, 77);
    } finally {
      stop();
    }
  });

  it("accepts an unconfirmed large move once the prior price is older than 60 seconds", async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ priceUsd: 100, timestampMs: Date.now() - 58_000 }))
      .mockResolvedValueOnce(Response.json({ priceUsd: 10 }))
      .mockResolvedValueOnce(Response.json({ priceUsd: 20 }));
    vi.stubGlobal("fetch", fetcher);
    const stop = ticks.subscribeMintTick(USDC_MINT, vi.fn());
    try {
      await vi.advanceTimersByTimeAsync(2_000);
      expect(ticks.getMintTickSnapshot(USDC_MINT).priceUsd).toBe(100);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(ticks.getMintTickSnapshot(USDC_MINT).priceUsd).toBe(20);
    } finally {
      stop();
    }
  });
});

function submitted(ageMs: number, id = "5"): LiveTradeRecord {
  return {
    id, walletAddress: SOL_MINT, signature: id.repeat(88), confirmationStatus: "submitted",
    side: "buy", mint: SOL_MINT, symbol: "SOL", inputMint: USDC_MINT, outputMint: SOL_MINT,
    inAmountUi: 100, inSymbol: "USDC", outAmountUi: 1, outSymbol: "SOL", notionalUsd: 100,
    priceImpactPct: 0.1, routeLabels: [], mainnetSlot: null, unitsConsumed: null,
    timestamp: new Date(Date.now() - ageMs).toISOString(),
  };
}

describe("pending swaps", () => {
  it("keeps polling after switching to Demo, respects the foreground poller and stops on failure", async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ status: "failed", slot: 11, err: "failed" }));
    vi.stubGlobal("fetch", fetcher);
    const clear = vi.spyOn(window, "clearInterval");
    useWorkbenchStore.setState({ hydrated: true, tradingMode: "real", liveTrades: [submitted(0)] });
    renderHook(() => usePendingSwaps(SOL_MINT));
    act(() => useWorkbenchStore.setState({ tradingMode: "demo" }));
    await act(() => vi.advanceTimersByTimeAsync(24_000));
    expect(fetcher).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(12_000));
    expect(fetcher).toHaveBeenCalledOnce();
    expect(useWorkbenchStore.getState().liveTrades[0].confirmationStatus).toBe("failed");
    expect(clear).toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("restarts after the 24-hour cutoff even while an older submission remains in the ledger", async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn(async () => Response.json({ status: "pending", slot: null }));
    vi.stubGlobal("fetch", fetcher);
    const interval = vi.spyOn(window, "setInterval");
    const clear = vi.spyOn(window, "clearInterval");
    const old = submitted(86_400_000 - 1);
    useWorkbenchStore.setState({ hydrated: true, liveTrades: [old] });
    renderHook(() => usePendingSwaps(SOL_MINT));
    await act(() => vi.advanceTimersByTimeAsync(12_000));
    expect(fetcher).toHaveBeenCalledOnce();
    expect(clear).toHaveBeenCalledWith(interval.mock.results[0].value);
    const fresh = submitted(36_000, "7");
    await act(async () => useWorkbenchStore.setState({ liveTrades: [fresh, old] }));
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher).toHaveBeenLastCalledWith(expect.stringContaining("signature=" + fresh.signature), expect.anything());
  });
});

function storageFixture() {
  const locks = demoLocks();
  const data = new Map<string, string>();
  const writes: boolean[] = [];
  const setItem = vi.fn((key: string, raw: string) => {
    writes.push(locks.held());
    data.set(key, raw);
  });
  vi.stubGlobal("window", { localStorage: { getItem: (key: string) => data.get(key) ?? null, setItem } });
  return { data, setItem, writes, locks };
}

const realRun: StrategyRunRecord = {
  id: "real-1", titleEn: "Live", titleVi: "Thật", baseSymbol: "SOL", baseMint: SOL_MINT,
  poolAddress: "", executionMode: "step-by-step", tradingMode: "real", capitalUsd: 200,
  entryPriceUsd: 100, status: "in_progress", steps: [],
  createdAt: "2026-12-12T00:00:00Z", updatedAt: "2026-12-12T00:00:00Z",
};

describe("workbench hydration and persistence", () => {
  it("leaves SSR unhydrated and finishes browser hydration with a zero read-only balance on denial", () => {
    const { hydrateFromStorage } = useWorkbenchStore.getState();
    vi.stubGlobal("window", undefined);
    hydrateFromStorage();
    expect(useWorkbenchStore.getState().hydrated).toBe(false);
    vi.stubGlobal("window", { get localStorage() { throw new DOMException("denied", "SecurityError"); } });
    hydrateFromStorage();
    expect(useWorkbenchStore.getState()).toMatchObject({
      hydrated: true, paperWallet: { readOnly: true, usdcBalance: 0 }, strategyRuns: [],
    });
  });

  it("distinguishes cancelled edits and redundant top-ups from real storage conflicts", async () => {
    const { data, setItem } = storageFixture();
    useWorkbenchStore.getState().hydrateFromStorage();
    const { paperWallet, topUpPaperWalletUsdc, setPaperWallet } = useWorkbenchStore.getState();
    const publish = vi.fn();
    expect(await savePaperWallet(paperWallet, () => null, publish)).toBe("noop");
    expect(await topUpPaperWalletUsdc(paperWallet.usdcBalance, paperWallet)).toBe(false);
    let active = true;
    const pending = setPaperWallet({ ...paperWallet, usdcBalance: 1 }, paperWallet, () => active);
    active = false;
    expect(await pending).toBe(false);
    expect(useWorkbenchStore.getState().paperWalletUnsaved).toBe(false);
    expect(setItem).not.toHaveBeenCalled();
    data.set(PAPER_WALLET_STORAGE_KEY, "changed in another tab");
    const prepare = () => ({ paperWallet, strategyRuns: [] });
    expect(await savePaperWallet(paperWallet, prepare, publish)).toBe("conflict");
    expect(await topUpPaperWalletUsdc(2000, paperWallet)).toBe(false);
    expect(useWorkbenchStore.getState().paperWalletUnsaved).toBe(true);
    expect(setItem).not.toHaveBeenCalled();
    data.delete(PAPER_WALLET_STORAGE_KEY);
    expect(await savePaperWallet(paperWallet, prepare, publish)).toBe("saved");
    expect(publish).toHaveBeenCalledOnce();
    expect(await topUpPaperWalletUsdc(2000, paperWallet)).toBe(true);
    expect(useWorkbenchStore.getState().paperWalletUnsaved).toBe(false);
  });

  it("serializes legacy history with migration and refuses stale or superseded edits", async () => {
    const { data, writes, locks, setItem } = storageFixture();
    useWorkbenchStore.getState().hydrateFromStorage();
    useWorkbenchStore.setState({ tradingMode: "real" });
    const state = useWorkbenchStore.getState();
    let active = true;
    const cancelled = state.upsertStrategyRun(realRun, () => active);
    active = false;
    expect(await cancelled).toBe(false);
    expect(setItem).not.toHaveBeenCalled();
    expect(useWorkbenchStore.getState().strategyRuns).toEqual([]);
    expect(await state.upsertStrategyRun(realRun)).toBe(true);
    expect(writes).toEqual([true]);
    expect(locks.request).toHaveBeenCalledWith("daneon.demo.wallet", { mode: "exclusive" }, expect.any(Function));
    const stale = state.removeStrategyRun(realRun.id);
    data.set(STRATEGY_RUNS_STORAGE_KEY, "[]");
    expect(await stale).toBe(false);
    expect(useWorkbenchStore.getState().strategyRuns).toEqual([realRun]);
    expect(writes).toEqual([true]);
    expect(data.get(STRATEGY_RUNS_STORAGE_KEY)).toBe("[]");
  });

  it.each([1, 2])("preserves concurrent edits to separate Real runs and rejects a stale edit (v%i)", async version => {
    const { data, writes } = storageFixture();
    const second = { ...realRun, id: "real-2" };
    const wallet = createInitialPaperWallet();
    data.set(PAPER_WALLET_STORAGE_KEY, JSON.stringify(version === 1 ? wallet :
      { ...wallet, snapshotVersion: 2, demoRuns: [] }));
    data.set(STRATEGY_RUNS_STORAGE_KEY, JSON.stringify([realRun, second]));
    useWorkbenchStore.getState().hydrateFromStorage();
    useWorkbenchStore.setState({ tradingMode: "real" });
    const { closeStrategyRun, upsertStrategyRun } = useWorkbenchStore.getState();
    const results = await Promise.all([
      closeStrategyRun(realRun.id), closeStrategyRun(second.id), upsertStrategyRun(realRun),
    ]);
    expect(results).toEqual([true, true, false]);
    const rows = useWorkbenchStore.getState().strategyRuns;
    expect(rows.map(r => r.status)).toEqual(["closed", "closed"]);
    expect(JSON.parse(data.get(STRATEGY_RUNS_STORAGE_KEY)!)).toEqual(rows);
    expect(writes).toEqual([version === 1, version === 1]);
  });

  it("does not overwrite the shared list if another tab migrates before the lock is granted", async () => {
    const { data, setItem } = storageFixture();
    const { paperWallet } = loadDemoSnapshot();
    const pending = saveRealRunHistory(paperWallet, [realRun]);
    data.set(PAPER_WALLET_STORAGE_KEY, JSON.stringify({ ...paperWallet, snapshotVersion: 2, demoRuns: [] }));
    expect(await pending).toBeNull();
    expect(setItem).not.toHaveBeenCalled();
    const combined = loadDemoSnapshot().paperWallet;
    vi.stubGlobal("navigator", {});
    expect(await saveRealRunHistory(combined, [realRun], () => false)).toBeNull();
    expect(await saveRealRunHistory(combined, [realRun])).toEqual([realRun]);
    expect(setItem).toHaveBeenCalledExactlyOnceWith(STRATEGY_RUNS_STORAGE_KEY, JSON.stringify([realRun]));
  });
});
