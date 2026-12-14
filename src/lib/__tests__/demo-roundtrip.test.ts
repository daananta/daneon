import { afterEach, describe, expect, it, vi } from "vitest";
import { demoLocks } from "./helpers/demo-locks";
import fc from "fast-check";
import { formatEditableQuantity, matchesTypedQuantity } from "@/components/terminal/right-panel/helpers";
import { uiAmountToRawString } from "../swap-utils";
import {
  computePaperPortfolioStats, createInitialPaperWallet, executePaperAssetSwap, executePaperBuy,
  executePaperSell, isCurrentDemoWallet, loadPaperWallet, PAPER_WALLET_STORAGE_KEY,
} from "../paper-wallet";
import { useWorkbenchStore } from "@/store/workbenchStore";
import { formatSignedPct, formatSignedUsd } from "../format";
import { SOL_MINT } from "../solana-onchain";

const bonk = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
const micros = (v: number) => Math.round(v * 1e6);
const buySOL = (qty: number, cost = 200) => executePaperBuy(createInitialPaperWallet(),
  { mint: SOL_MINT, symbol: "SOL", tokenReceived: qty, usdcSpent: cost }).state;
afterEach(() => { vi.unstubAllGlobals(); });

describe("Demo ledger end-to-end from a Jupiter quote through close", () => {
  it("leaves the last saved wallet on quota failure and clears the warning on recovery", async () => {
    demoLocks();
    const before = useWorkbenchStore.getState();
    let raw: string | null = null;
    const setItem = vi.fn((_key: string, value: string) => { raw = value; })
      .mockImplementationOnce(() => { throw new Error("quota"); })
      .mockImplementationOnce(() => { throw new Error("quota"); });
    vi.stubGlobal("window", { localStorage: { getItem: (key: string) => key === PAPER_WALLET_STORAGE_KEY ? raw : null, setItem } });
    try {
      const wallet = loadPaperWallet();
      useWorkbenchStore.setState({ tradingMode: "demo", paperWallet: wallet });
      expect(await before.setPaperWallet(buySOL(3), wallet)).toBe(false);
      expect(useWorkbenchStore.getState()).toMatchObject({ paperWalletUnsaved: true, paperWallet: wallet });
      expect(await before.resetPaperWalletState(wallet)).toBe(false);
      expect(useWorkbenchStore.getState()).toMatchObject({ paperWalletUnsaved: true, paperWallet: wallet });
      expect(raw).toBeNull();
      expect(await before.topUpPaperWalletUsdc(1500, wallet)).toBe(true);
      expect(useWorkbenchStore.getState()).toMatchObject({ paperWalletUnsaved: false, paperWallet: { usdcBalance: 1500 } });
      expect(loadPaperWallet().usdcBalance).toBe(1500);
    } finally {
      useWorkbenchStore.setState(before, true);
    }
  });

  it("serializes top-up and reset without replacing a newer balance or clearing runs on a failed write", async () => {
    demoLocks();
    const before = useWorkbenchStore.getState();
    let raw: string | null = null;
    const storage = {
      getItem: (key: string) => key === PAPER_WALLET_STORAGE_KEY ? raw : null,
      setItem: vi.fn((_key: string, value: string) => { raw = value; }),
    };
    vi.stubGlobal("window", { localStorage: storage });
    try {
      const initial = loadPaperWallet();
      useWorkbenchStore.setState({ tradingMode: "demo", paperWallet: initial });
      const { topUpPaperWalletUsdc, resetPaperWalletState } = before;
      expect(await topUpPaperWalletUsdc(1500, initial)).toBe(true);
      expect(await resetPaperWalletState(initial)).toBe(false);
      const current = useWorkbenchStore.getState().paperWallet;
      expect(current.usdcBalance).toBe(1500);
      raw = JSON.stringify({ ...current, usdcBalance: 2000 });
      expect(await topUpPaperWalletUsdc(2500, current)).toBe(false);
      expect(await resetPaperWalletState(current)).toBe(false);
      expect(useWorkbenchStore.getState().paperWallet).toBe(current);
      expect(storage.setItem).toHaveBeenCalledTimes(1);
      const newer = loadPaperWallet();
      useWorkbenchStore.setState({ paperWallet: newer });
      storage.setItem.mockImplementationOnce(() => { throw new Error("quota"); });
      expect(await resetPaperWalletState(newer)).toBe(false);
      expect(useWorkbenchStore.getState().paperWallet).toBe(newer);
      expect(await resetPaperWalletState(newer)).toBe(true);
      expect(loadPaperWallet().usdcBalance).toBe(1000);
      const legacy = { ...newer, readOnly: true };
      useWorkbenchStore.setState({ paperWallet: legacy });
      expect(await resetPaperWalletState(legacy)).toBe(false);
      expect(await topUpPaperWalletUsdc(3000, legacy)).toBe(false);
      expect(useWorkbenchStore.getState().paperWallet).toBe(legacy);
    } finally {
      useWorkbenchStore.setState(before, true);
    }
  });

  it("invalidates an asynchronous fill on Reset, wallet update or mode switch", () => {
    const original = createInitialPaperWallet();
    expect(isCurrentDemoWallet(original, { tradingMode: "demo", paperWallet: original })).toBe(true);
    for (const next of [{ ...original }, createInitialPaperWallet(), buySOL(3)]) {
      expect(isCurrentDemoWallet(original, { tradingMode: "demo", paperWallet: next })).toBe(false);
    }
    expect(isCurrentDemoWallet(original, { tradingMode: "real", paperWallet: original })).toBe(false);
  });

  it("blocks silent truncation, clamping and unrepresentable balances", () => {
    expect(matchesTypedQuantity("200.1234567", 200.1234567, 6)).toBe(false);
    expect(matchesTypedQuantity("200.1234560", 200.123456, 6)).toBe(true);
    expect(matchesTypedQuantity("1000001", 1000000, 6)).toBe(false);
    expect(matchesTypedQuantity("9007199254.740993", 9007199254.740993, 6)).toBe(false);
    expect(matchesTypedQuantity("0.000000001", 1e-9, 9)).toBe(true);
  });

  it("never rounds the raw amount up on a nearly whole UI quantity", () => {
    expect(uiAmountToRawString(1.999999999999, 6)).toBe("1999999");
    expect(uiAmountToRawString(26004755.64263, 5)).toBe("2600475564263");
  });

  it("refuses a second fill if the combined position cannot preserve the base units", () => {
    const first = buySOL(5_000_000);
    const result = executePaperBuy(first, { mint: SOL_MINT, symbol: "SOL", tokenReceived: 5_000_000, usdcSpent: 100 });
    expect(result.ok).toBe(false);
    expect(result.state).toBe(first);
  });

  it("does not present a small loss as breakeven", () => {
    const close = executePaperSell(buySOL(1), { mint: SOL_MINT, tokenSold: 1, usdcReceived: 199.996265 });
    const stats = computePaperPortfolioStats(close.state);
    expect(formatSignedUsd(stats.totalPnlUsd)).toBe("-$0.003735");
    expect(formatSignedPct(stats.totalPnlPct)).toBe("-0.0004%");
    expect(formatSignedPct(-1e-8)).toBe("-<0.0001%");
  });

  it("preserves every SOL atom through Max, a partial sale, reload, and final sale", async () => {
    demoLocks();
    let data: string | null = null;
    vi.stubGlobal("window", { localStorage: {
      setItem: (_: string, value: string) => { data = value; },
      getItem: (key: string) => key === PAPER_WALLET_STORAGE_KEY ? data : null,
    } });
    const first = buySOL(3.482299847);
    const formatted = formatEditableQuantity(first.positions[SOL_MINT].amount, 9);
    expect(uiAmountToRawString(Number(formatted), 9)).toBe("3482299847");
    const partial = executePaperSell(first, { mint: SOL_MINT, tokenSold: 3.482299846, usdcReceived: 199.990858 });
    expect(partial.state.positions[SOL_MINT].amount).toBe(0.000000001);
    const before = useWorkbenchStore.getState();
    try {
      useWorkbenchStore.setState({ tradingMode: "demo", paperWallet: first });
      expect(await before.setPaperWallet(partial.state, first)).toBe(true);
    } finally {
      useWorkbenchStore.setState(before, true);
    }
    const reloaded = loadPaperWallet();
    expect(reloaded).toEqual(partial.state);
    const sold = executePaperSell(reloaded, { mint: SOL_MINT, tokenSold: 1e-9, usdcReceived: 0.000001 });
    expect(sold.state.positions).toEqual({});
    expect(sold.state.cumulativeRealizedPnlUsd).toBe(-0.009141);
  });

  it("matches all six digits of USDC cash after two separate fills", () => {
    let state = buySOL(3.48229984);
    state = executePaperSell(state, { mint: SOL_MINT, tokenSold: 1.74115, usdcReceived: 99.990858 }).state;
    state = executePaperSell(state, { mint: SOL_MINT, tokenSold: 1.74114984, usdcReceived: 99.988272 }).state;
    expect(state.usdcBalance).toBe(999.97913);
    expect(computePaperPortfolioStats(state)).toMatchObject({
      realizedPnlUsd: -0.020870, totalPnlUsd: -0.020870, unrealizedPnlUsd: 0, positions: [],
    });
  });

  it("conserves base units and USD basis through multiple buys, partial sales and Max", () => {
    fc.assert(fc.property(
      fc.integer({ min: 3, max: 4_000_000_000 }), fc.integer({ min: 1, max: 99 }),
      fc.integer({ min: 1, max: 120_000_000 }), fc.integer({ min: 1, max: 200_000_000 }),
      (atoms, pct, firstProceeds, lastProceeds) => {
        const soldAtoms = Math.max(1, Math.floor(atoms * pct / 100));
        const initial = buySOL(1e-9, 2.443017);
        const bought = executePaperBuy(initial, { mint: SOL_MINT, symbol: "SOL", usdcSpent: 200.123456,
          tokenReceived: (atoms - 1) / 1e9 }).state;
        const half = executePaperSell(bought, { mint: SOL_MINT, tokenSold: soldAtoms / 1e9, usdcReceived: firstProceeds / 1e6 });
        expect(half.ok).toBe(true);
        expect(half.state.positions[SOL_MINT].amount).toBe((atoms - soldAtoms) / 1e9);
        const stats = computePaperPortfolioStats(half.state, { [SOL_MINT]: 57.41 });
        expect(micros(stats.totalPnlUsd)).toBe(micros(stats.unrealizedPnlUsd) + micros(stats.realizedPnlUsd));
        const close = executePaperSell(half.state, { mint: SOL_MINT, tokenSold: (atoms - soldAtoms) / 1e9,
          usdcReceived: lastProceeds / 1e6 });
        expect(close.ok).toBe(true);
        expect(close.state.positions).toEqual({});
        expect(micros(close.state.cumulativeRealizedPnlUsd!)).toBe(firstProceeds + lastProceeds - 202566473);
      }
    ), { numRuns: 250 });
  });

  it("transfers only the basis of the SOL sold when swapping into a five-decimal token", () => {
    const before = buySOL(1.000000001, 100.123456);
    const swap = executePaperAssetSwap(before, { fromMint: SOL_MINT, fromAmount: 1,
      toMint: bonk, toSymbol: "BONK", toAmount: 5000000.12345, toDecimals: 5 });
    expect(swap.ok).toBe(true);
    expect(swap.state.positions[SOL_MINT].amount).toBe(1e-9);
    expect(swap.state.positions[bonk].amount).toBe(5000000.12345);
    expect(micros(swap.state.positions[SOL_MINT].costBasisUsd + swap.state.positions[bonk].costBasisUsd))
      .toBe(100123456);
  });
});
