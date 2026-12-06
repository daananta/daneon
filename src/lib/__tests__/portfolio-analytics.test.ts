import { describe, expect, it } from "vitest";
import {
  createInitialPaperWallet,
  executePaperBuy,
  executePaperSell,
} from "@/lib/paper-wallet";
import {
  PORTFOLIO_SOL_MINT,
  PORTFOLIO_USDC_MINT,
  buildDemoPortfolioAnalytics,
  buildLivePortfolioAnalytics,
  classifyPortfolioAssetGroup,
  normalizeAllocationPercentages,
} from "@/lib/portfolio-analytics";
import type { SolanaWalletPortfolio } from "@/lib/solana-wallet-client";

const CBBTC_MINT = "cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij";
const NVDAX_MINT = "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh";

describe("portfolio-analytics", () => {
  it("normalizes allocation slices so percentages always sum strictly to 100.0%", () => {
    const thirds = normalizeAllocationPercentages([1, 1, 1]);
    expect(thirds.reduce((a, b) => a + b, 0)).toBeCloseTo(100, 1);

    const uneven = normalizeAllocationPercentages([
      94_588, 3_075.83, 1_541.17, 675.9, 561.13, 5.74,
    ]);
    expect(uneven.reduce((a, b) => a + b, 0)).toBeCloseTo(100, 1);
    expect(uneven.every((v) => v >= 0)).toBe(true);
  });

  it("classifies Stablecoin, Crypto, and RWA assets cleanly", () => {
    expect(classifyPortfolioAssetGroup("USDC", PORTFOLIO_USDC_MINT)).toBe("stable");
    expect(classifyPortfolioAssetGroup("USDT")).toBe("stable");
    expect(classifyPortfolioAssetGroup("PAXG")).toBe("rwa");
    expect(classifyPortfolioAssetGroup("NVDAx", NVDAX_MINT)).toBe("rwa");
    expect(classifyPortfolioAssetGroup("TSLAx")).toBe("rwa");
    expect(classifyPortfolioAssetGroup("SOL", PORTFOLIO_SOL_MINT)).toBe("crypto");
    expect(classifyPortfolioAssetGroup("cbBTC", CBBTC_MINT)).toBe("crypto");
  });

  it("computes multi-asset Demo portfolio breakdown, live PnL, and updates cleanly after selling", () => {
    let state = createInitialPaperWallet();
    const buySol = executePaperBuy(state, {
      mint: PORTFOLIO_SOL_MINT,
      symbol: "SOL",
      poolAddress: "sol_pool",
      decimals: 9,
      usdcSpent: 200,
      tokenReceived: 2, // avg $100
      mainnetSlot: 400_000_001,
      unitsConsumed: 52_000,
    });
    expect(buySol.ok).toBe(true);
    state = buySol.state;

    const buyNvdax = executePaperBuy(state, {
      mint: NVDAX_MINT,
      symbol: "NVDAx",
      poolAddress: "nvdax_pool",
      decimals: 8,
      usdcSpent: 150,
      tokenReceived: 1, // avg $150
      mainnetSlot: 400_000_002,
      unitsConsumed: 48_000,
    });
    expect(buyNvdax.ok).toBe(true);
    state = buyNvdax.state;

    // Live prices move: SOL -> $110 (+$20), NVDAx -> $165 (+$15) => Total = $650 + $220 + $165 = $1,035 (+$35 / +3.5%)
    const snap = buildDemoPortfolioAnalytics(state, {
      [PORTFOLIO_SOL_MINT]: 110,
      [NVDAX_MINT]: 165,
    });

    expect(snap.totalEquityUsd).toBeCloseTo(1035, 2);
    expect(snap.totalPnlUsd).toBeCloseTo(35, 2);
    expect(snap.totalPnlPct).toBeCloseTo(3.5, 2);
    expect(snap.stableUsd).toBeCloseTo(650, 2);
    expect(snap.rows).toHaveLength(3);
    expect(snap.rows.reduce((a, r) => a + r.weightPct, 0)).toBeCloseTo(100, 1);
    expect(snap.groups.reduce((a, g) => a + g.weightPct, 0)).toBeCloseTo(100, 1);
    expect(snap.rwaSharePct).toBeGreaterThan(15);

    // Sell all NVDAx at $165 -> USDC becomes $815, only 2 rows left, sum still 100.0%
    const sellNvdax = executePaperSell(state, {
      mint: NVDAX_MINT,
      symbol: "NVDAx",
      tokenSold: 1,
      usdcReceived: 165,
      mainnetSlot: 400_000_010,
      unitsConsumed: 45_000,
    });
    expect(sellNvdax.ok).toBe(true);
    const snapAfter = buildDemoPortfolioAnalytics(sellNvdax.state, {
      [PORTFOLIO_SOL_MINT]: 110,
    });
    expect(snapAfter.rows).toHaveLength(2);
    expect(snapAfter.stableUsd).toBeCloseTo(815, 2);
    expect(snapAfter.realizedPnlUsd).toBeCloseTo(15, 2);
    expect(snapAfter.rows.reduce((a, r) => a + r.weightPct, 0)).toBeCloseTo(100, 1);
  });

  it("handles live connected wallet holdings with high-concentration risk detection", () => {
    const livePortfolio: SolanaWalletPortfolio = {
      address: "86xCnPeV69n6t3DnyGvkKobf9FdN2H9oiVDdaMpo2MMY",
      solBalance: 1000,
      solPriceUsd: 90,
      totalValueUsd: 95_000,
      tokenCount: 2,
      token2022Count: 1,
      rpcSource: "mainnet-beta",
      fetchedAt: new Date().toISOString(),
      holdings: [
        {
          mint: PORTFOLIO_SOL_MINT,
          symbol: "SOL",
          name: "Solana",
          amount: 1000,
          decimals: 9,
          priceUsd: 90,
          valueUsd: 90_000,
          tokenProgram: "native-sol",
        },
        {
          mint: PORTFOLIO_USDC_MINT,
          symbol: "USDC",
          name: "USD Coin",
          amount: 5_000,
          decimals: 6,
          priceUsd: 1,
          valueUsd: 5_000,
          tokenProgram: "spl-token",
        },
      ],
    };

    const snap = buildLivePortfolioAnalytics(livePortfolio, {}, {});
    expect(snap.totalEquityUsd).toBeCloseTo(95_000, 1);
    expect(snap.riskLevel).toBe("high");
    expect(snap.topVolatileSymbol).toBe("SOL");
    expect(snap.totalPnlUsd).toBeNull();
    expect(snap.rows.reduce((a, r) => a + r.weightPct, 0)).toBeCloseTo(100, 1);
  });

  it("recognizes Token-2022 PAXG as RWA, stops misclassifying BONKX memecoins as RWA, tracks Demo Token-2022 count, and does not mask stablecoin depeg to $1", () => {
    const PAXG_T2022_MINT = "5GgRAEmv8ZxF2PR5hY72Qs5x1bnQ6UK2RbTPoqJ3wSwW";
    expect(classifyPortfolioAssetGroup("PAXG", PAXG_T2022_MINT)).toBe("rwa");
    expect(classifyPortfolioAssetGroup("GOLD22", PAXG_T2022_MINT)).toBe("rwa");
    expect(classifyPortfolioAssetGroup("BONKX", "FakeBonkxMint11111111111111111111111111111")).toBe("crypto");

    // Demo portfolio holding Token-2022 NVDAx + Token-2022 PAXG reports token2022Count === 2
    let demo = createInitialPaperWallet();
    demo = executePaperBuy(demo, {
      mint: NVDAX_MINT,
      symbol: "NVDAx",
      usdcSpent: 200,
      tokenReceived: 1,
    }).state;
    demo = executePaperBuy(demo, {
      mint: PAXG_T2022_MINT,
      symbol: "PAXG",
      usdcSpent: 300,
      tokenReceived: 0.1,
    }).state;
    const demoSnap = buildDemoPortfolioAnalytics(demo, {
      [NVDAX_MINT]: 200,
      [PAXG_T2022_MINT]: 3000,
    });
    expect(demoSnap.token2022Count).toBe(2);
    expect(demoSnap.rows.find((r) => r.mint === PAXG_T2022_MINT)?.tokenProgram).toBe("token-2022");

    // Depegged USDC trading at $0.92 MUST value at $0.92 (NOT hardcoded $1.00!)
    const depegPortfolio: SolanaWalletPortfolio = {
      address: "86xCnPeV69n6t3DnyGvkKobf9FdN2H9oiVDdaMpo2MMY",
      solBalance: 0,
      solPriceUsd: 100,
      totalValueUsd: 920,
      tokenCount: 1,
      token2022Count: 0,
      rpcSource: "mainnet-beta",
      fetchedAt: "2026-12-06T00:00:00Z",
      holdings: [
        {
          mint: PORTFOLIO_USDC_MINT,
          symbol: "USDC",
          name: "USD Coin",
          amount: 1_000,
          decimals: 6,
          priceUsd: 0.92,
          valueUsd: 920,
          tokenProgram: "spl-token",
        },
      ],
    };
    const depegSnap = buildLivePortfolioAnalytics(depegPortfolio, {}, {});
    expect(depegSnap.totalEquityUsd).toBeCloseTo(920, 1);
    expect(depegSnap.rows[0].livePriceUsd).toBeCloseTo(0.92, 2);
  });
});
