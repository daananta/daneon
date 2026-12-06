import { describe, expect, it } from "vitest";
import {
  computePaperPortfolioStats,
  createInitialPaperWallet,
  executePaperBuy,
  executePaperSell,
  INITIAL_PAPER_USDC,
  resetPaperWallet,
} from "@/lib/paper-wallet";

const SOL_MINT = "So11111111111111111111111111111111111111112";
const ORCA_SOL_POOL = "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE";

describe("paper-wallet engine ($1,000 Mainnet-Verified Demo Portfolio)", () => {
  it("initializes cleanly with $1,000 USDC, zero positions, and zero PnL", () => {
    const wallet = createInitialPaperWallet();
    expect(wallet.usdcBalance).toBe(INITIAL_PAPER_USDC);
    expect(Object.keys(wallet.positions)).toHaveLength(0);
    expect(wallet.trades).toHaveLength(0);

    const stats = computePaperPortfolioStats(wallet, {});
    expect(stats.totalEquityUsd).toBe(1_000);
    expect(stats.totalPnlUsd).toBe(0);
    expect(stats.totalPnlPct).toBe(0);
    expect(stats.realizedPnlUsd).toBe(0);
    expect(stats.unrealizedPnlUsd).toBe(0);
  });

  it("executes a $200 USDC -> SOL buy, tracks weighted avg entry, and ticks unrealized PnL live", () => {
    const initial = createInitialPaperWallet();
    const buy1 = executePaperBuy(initial, {
      mint: SOL_MINT,
      symbol: "SOL",
      poolAddress: ORCA_SOL_POOL,
      decimals: 9,
      usdcSpent: 200,
      tokenReceived: 4, // $50/SOL
      priceImpactPct: 0.02,
      routeLabels: ["Orca Whirlpool"],
      mainnetSlot: 477_800_001,
      unitsConsumed: 58_420,
    });

    expect(buy1.ok).toBe(true);
    if (!buy1.ok) return;

    expect(buy1.state.usdcBalance).toBe(800);
    expect(buy1.state.positions[SOL_MINT].amount).toBe(4);
    expect(buy1.state.positions[SOL_MINT].avgEntryPriceUsd).toBeCloseTo(50, 4);
    expect(buy1.state.positions[SOL_MINT].costBasisUsd).toBe(200);
    expect(buy1.trade.mainnetSlot).toBe(477_800_001);
    expect(buy1.trade.unitsConsumed).toBe(58_420);

    // Live price ticks UP to $60/SOL -> +$40 unrealized (+4% total equity)
    const upStats = computePaperPortfolioStats(buy1.state, { [SOL_MINT]: 60 });
    expect(upStats.positionsValueUsd).toBe(240);
    expect(upStats.totalEquityUsd).toBe(1_040);
    expect(upStats.unrealizedPnlUsd).toBe(40);
    expect(upStats.totalPnlUsd).toBe(40);
    expect(upStats.totalPnlPct).toBe(4);

    // Live price ticks DOWN to $45/SOL -> -$20 unrealized (-2% total equity)
    const downStats = computePaperPortfolioStats(buy1.state, { [SOL_MINT]: 45 });
    expect(downStats.positionsValueUsd).toBe(180);
    expect(downStats.totalEquityUsd).toBe(980);
    expect(downStats.unrealizedPnlUsd).toBe(-20);
    expect(downStats.totalPnlUsd).toBe(-20);
    expect(downStats.totalPnlPct).toBe(-2);

    // Second buy: $300 for 5 SOL ($60/SOL) -> total 9 SOL, costBasis $500, avgEntry $55.5556
    const buy2 = executePaperBuy(buy1.state, {
      mint: SOL_MINT,
      symbol: "SOL",
      usdcSpent: 300,
      tokenReceived: 5,
      mainnetSlot: 477_800_050,
      unitsConsumed: 61_000,
    });
    expect(buy2.ok).toBe(true);
    if (!buy2.ok) return;
    expect(buy2.state.usdcBalance).toBe(500);
    expect(buy2.state.positions[SOL_MINT].amount).toBe(9);
    expect(buy2.state.positions[SOL_MINT].costBasisUsd).toBe(500);
    expect(buy2.state.positions[SOL_MINT].avgEntryPriceUsd).toBeCloseTo(
      500 / 9,
      4
    );
  });

  it("executes partial and full SOL -> USDC sells with exact realized PnL and dust cleanup", () => {
    const bought = executePaperBuy(createInitialPaperWallet(), {
      mint: SOL_MINT,
      symbol: "SOL",
      usdcSpent: 400,
      tokenReceived: 8, // $50/SOL
      mainnetSlot: 477_800_100,
      unitsConsumed: 52_000,
    });
    expect(bought.ok).toBe(true);
    if (!bought.ok) return;

    // Partial sell: 50% (4 SOL) at $65/SOL -> $260 received vs $200 cost basis = +$60 realized PnL
    const partialSell = executePaperSell(bought.state, {
      mint: SOL_MINT,
      tokenSold: 4,
      usdcReceived: 260,
      priceImpactPct: 0.03,
      routeLabels: ["Meteora DLMM"],
      mainnetSlot: 477_800_200,
      unitsConsumed: 49_500,
    });
    expect(partialSell.ok).toBe(true);
    if (!partialSell.ok) return;

    expect(partialSell.state.usdcBalance).toBe(860);
    expect(partialSell.trade.realizedPnlUsd).toBe(60);
    expect(partialSell.state.positions[SOL_MINT].amount).toBe(4);
    expect(partialSell.state.positions[SOL_MINT].costBasisUsd).toBe(200);

    // Remaining 4 SOL priced at $55 -> +$20 unrealized + $60 realized = +$80 total PnL
    const midStats = computePaperPortfolioStats(partialSell.state, {
      [SOL_MINT]: 55,
    });
    expect(midStats.realizedPnlUsd).toBe(60);
    expect(midStats.unrealizedPnlUsd).toBe(20);
    expect(midStats.totalEquityUsd).toBe(1_080);
    expect(midStats.totalPnlUsd).toBe(80);

    // Full sell remaining 4 SOL at $40/SOL -> $160 received vs $200 cost basis = -$40 realized PnL
    const fullSell = executePaperSell(partialSell.state, {
      mint: SOL_MINT,
      tokenSold: 4,
      usdcReceived: 160,
      mainnetSlot: 477_800_300,
      unitsConsumed: 48_000,
    });
    expect(fullSell.ok).toBe(true);
    if (!fullSell.ok) return;

    expect(fullSell.trade.realizedPnlUsd).toBe(-40);
    expect(fullSell.state.positions[SOL_MINT]).toBeUndefined();
    expect(fullSell.state.usdcBalance).toBe(1_020);

    const endStats = computePaperPortfolioStats(fullSell.state, {
      [SOL_MINT]: 40,
    });
    expect(endStats.positions).toHaveLength(0);
    expect(endStats.realizedPnlUsd).toBe(20); // +60 - 40
    expect(endStats.unrealizedPnlUsd).toBe(0);
    expect(endStats.totalEquityUsd).toBe(1_020);
    expect(endStats.totalPnlUsd).toBe(20);
  });

  it("blocks overspend, oversell, and resets cleanly back to $1,000 USDC", () => {
    const initial = createInitialPaperWallet();

    const overspend = executePaperBuy(initial, {
      mint: SOL_MINT,
      symbol: "SOL",
      usdcSpent: 1_500,
      tokenReceived: 30,
    });
    expect(overspend.ok).toBe(false);
    expect(overspend.state.usdcBalance).toBe(1_000);

    const sellNothing = executePaperSell(initial, {
      mint: SOL_MINT,
      tokenSold: 1,
      usdcReceived: 50,
    });
    expect(sellNothing.ok).toBe(false);

    const bought = executePaperBuy(initial, {
      mint: SOL_MINT,
      symbol: "SOL",
      usdcSpent: 100,
      tokenReceived: 2,
    });
    expect(bought.ok).toBe(true);
    if (!bought.ok) return;

    const oversell = executePaperSell(bought.state, {
      mint: SOL_MINT,
      tokenSold: 5,
      usdcReceived: 250,
    });
    expect(oversell.ok).toBe(false);
    expect(oversell.state.positions[SOL_MINT].amount).toBe(2);

    const reset = resetPaperWallet();
    expect(reset.usdcBalance).toBe(1_000);
    expect(Object.keys(reset.positions)).toHaveLength(0);
    expect(reset.trades).toHaveLength(0);
  });

  it("preserves exact totalPnlUsd === realizedPnlUsd + unrealizedPnlUsd after >100 trades (beyond UI trade slice)", () => {
    let state = createInitialPaperWallet();
    // Execute 60 full buy+sell round trips (= 120 trades > 100 UI slice), earning +$1 realized profit each!
    for (let i = 0; i < 60; i += 1) {
      const b = executePaperBuy(state, {
        mint: SOL_MINT,
        symbol: "SOL",
        usdcSpent: 100,
        tokenReceived: 1,
      });
      expect(b.ok).toBe(true);
      state = b.state;

      const s = executePaperSell(state, {
        mint: SOL_MINT,
        tokenSold: 1,
        usdcReceived: 101,
      });
      expect(s.ok).toBe(true);
      state = s.state;
    }

    // Trade history slice is capped at 100, yet cumulativeRealizedPnlUsd preserves ALL 60 round-trips (+$60)!
    expect(state.trades).toHaveLength(100);
    expect(state.cumulativeRealizedPnlUsd).toBeCloseTo(60, 2);

    const stats = computePaperPortfolioStats(state, {});
    expect(stats.totalEquityUsd).toBeCloseTo(1_060, 2);
    expect(stats.realizedPnlUsd).toBeCloseTo(60, 2);
    expect(stats.unrealizedPnlUsd).toBe(0);
    expect(stats.totalPnlUsd).toBeCloseTo(stats.realizedPnlUsd + stats.unrealizedPnlUsd, 2);
  });

  it("scales sell proceeds proportionally when requested sell quantity clamps within floating-point tolerance", () => {
    const bought = executePaperBuy(createInitialPaperWallet(), {
      mint: SOL_MINT,
      symbol: "SOL",
      usdcSpent: 100,
      tokenReceived: 1,
    });
    expect(bought.ok).toBe(true);
    if (!bought.ok) return;

    // Request 1.0000005 SOL (within 1e-6 tolerance) with $100.00005 proceeds -> clamps cleanly to 1.0 SOL and scales proceeds
    const sold = executePaperSell(bought.state, {
      mint: SOL_MINT,
      tokenSold: 1.0000005,
      usdcReceived: 100.00005,
    });
    expect(sold.ok).toBe(true);
    if (!sold.ok) return;
    expect(sold.trade.inAmountUi).toBeCloseTo(1, 6);
    expect(sold.trade.outAmountUi).toBeCloseTo(100, 2);
    expect(sold.trade.realizedPnlUsd).toBeCloseTo(0, 2);
  });
});
