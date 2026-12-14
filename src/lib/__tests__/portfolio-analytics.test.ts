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
import { EURC_MINT, USDY_MINT } from "../solana-assets";
import { classifyWalletAsset, STABLE_MINTS, walletLedger } from "../wallet-ledger";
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

  it("groups EURC as fiat and USDY as a treasury RWA even without mint metadata", () => {
    for (const classify of [classifyWalletAsset, classifyPortfolioAssetGroup]) {
      expect(classify("USDY")).toBe("rwa");
      expect(classify("USDY", USDY_MINT)).toBe("rwa");
      expect(classify("USDC", USDY_MINT)).toBe("rwa");
      expect(classify("USDY", "unknown")).toBe("crypto");
      expect(classify("EURC", EURC_MINT)).toBe("stable");
      expect(classify("USDG")).toBe("stable");
    }
    expect(STABLE_MINTS.has(EURC_MINT)).toBe(true);
    expect(STABLE_MINTS.has(USDY_MINT)).toBe(false);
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

describe("Reconciliation by mint, position and obligation", () => {
  const wallet: SolanaWalletPortfolio = {
    address: "owner", solBalance: 0, solPriceUsd: 120, rpcSource: "rpc", fetchedAt: new Date().toISOString(),
    tokenCount: 1, token2022Count: 0, totalValueUsd: 100,
    holdings: [{ mint: PORTFOLIO_USDC_MINT, symbol: "USDC", name: "Cash", decimals: 6,
      amount: 100, priceUsd: 1, valueUsd: 100, tokenProgram: "spl-token" }],
    defiPositions: [
      { id: "deposit", mint: PORTFOLIO_SOL_MINT, kind: "lending-deposit", amountUi: 1, symbol: "SOL",
        label: "Supply", protocol: "kamino", protocolLabel: "Kamino", solscanUrl: "", valueUsd: 120 },
      { id: "loan", mint: PORTFOLIO_USDC_MINT, kind: "lending-borrow", amountUi: 80, symbol: "USDC",
        label: "Debt", protocol: "kamino", protocolLabel: "Kamino", solscanUrl: "", valueUsd: -80 },
    ],
  };
  it("counts collateral once, subtracts debt, and does not make locked cash spendable", () => {
    const snap = buildLivePortfolioAnalytics(wallet, {}, {});
    expect(snap).toMatchObject({ totalEquityUsd: 140, grossAssetsUsd: 220, defiDebtUsd: 80,
      partial: false, availableUsdcUsd: 100, stableUsd: 100 });
    expect(snap.rows.find(r => r.positionId === "deposit")).toMatchObject({ isDefiPosition: true, canSellDemo: false });
    const [deposit, loan] = wallet.defiPositions!;
    const stable = buildLivePortfolioAnalytics({ ...wallet, defiPositions: [
      { ...deposit, symbol: "USDC", mint: PORTFOLIO_USDC_MINT, amountUi: 120 }, loan,
    ] }, {}, {});
    expect(stable.stableUsd).toBe(220);
    expect(stable.availableUsdcUsd).toBe(100);
    const insolvent = buildLivePortfolioAnalytics({ ...wallet, defiPositions: [{ ...loan, valueUsd: -130 }] }, {}, {});
    expect(insolvent.totalEquityUsd).toBe(-30);
    expect(insolvent.riskLevel).toBe("high");
  });
  it("accounts for a recognized LP receipt only through its locked position", () => {
    const receipt = { ...wallet.holdings[0], mint: "receipt", symbol: "LP", decimals: 0,
      amount: 1, priceUsd: 0, valueUsd: 0 };
    const lp: SolanaWalletPortfolio = {
      ...wallet, tokenCount: 2, unpricedCount: 1, holdings: [...wallet.holdings, receipt],
      defiPositions: [{ ...wallet.defiPositions![0], kind: "clmm-lp", protocol: "orca",
        id: "lp", positionAddress: "position", mint: receipt.mint, valueUsd: 25 }],
    };
    expect(walletLedger(lp)).toMatchObject({ locked: 25, spot: 100, readOnly: true, partial: false });
    const snapshot = buildLivePortfolioAnalytics(lp, {}, {});
    expect(snapshot).toMatchObject({ partial: false, totalEquityUsd: 125 });
    expect(snapshot.rows.filter(row => row.mint === "receipt")).toMatchObject([{ isDefiPosition: true }]);
    expect(walletLedger({ ...lp, unpricedCount: 2 }).partial).toBe(true);
    expect(walletLedger({ ...lp, defiPositions: [] }).partial).toBe(true);
    expect(walletLedger({ ...lp, tokenCount: 3 }).partial).toBe(true);
  });

  it("marks duplicates and missing valuations partial without inflating the priced subtotal", () => {
    const [deposit, loan] = wallet.defiPositions!;
    for (const bad of [
      { ...wallet, holdings: [...wallet.holdings, ...wallet.holdings] },
      { ...wallet, tokenCount: 11 },
      { ...wallet, defiPositions: [deposit, deposit, loan, loan] },
      { ...wallet, defiPositions: [deposit, loan, { ...loan, id: "bad", valueUsd: 100 }] },
      { ...wallet, defiPositions: [deposit, loan, { ...deposit, id: "lp", valueUsd: 0 }] },
    ]) {
      expect(buildLivePortfolioAnalytics(bad, {}, {})).toMatchObject({
        totalEquityUsd: 140, riskLevel: "unknown", riskySharePct: null, partial: true,
      });
    }
  });
  it("does not infer the risk group of an unknown mint from its symbol", () => {
    const holding = { ...wallet.holdings[0], mint: "other" };
    expect(classifyPortfolioAssetGroup("PAXG", holding.mint)).toBe("crypto");
    expect(classifyPortfolioAssetGroup("kUSDC", "defi:kamino-supply:other")).toBe("crypto");
    expect(buildLivePortfolioAnalytics({ ...wallet, holdings: [holding], defiPositions: [] }, {}, {}))
      .toMatchObject({ stableUsd: 0, availableUsdcUsd: 0, riskLevel: "high" });
  });
});
