import { describe, expect, it, vi, afterEach } from "vitest";
import { formatTokenPrice } from "@/lib/format";
import { fetchSolanaPools } from "@/lib/coingecko";
import {
  localizeGenUiSpecForLocale,
  localizeGenUiTitle,
} from "@/lib/genui/localize-spec";
import { buildWalletSurgerySpec } from "@/lib/genui/presets/wallet-surgery";
import { buildDemoWalletPortfolioSnapshot } from "@/lib/solana-wallet-client";
import { createInitialPaperWallet } from "@/lib/paper-wallet";
import {
  DEFAULT_SWAP_SETTINGS,
  loadSwapSettings,
  saveSwapSettings,
  SWAP_SETTINGS_STORAGE_KEY,
} from "@/lib/swap-utils";
import type { WalletSurgeryReport } from "@/lib/solana-wallet-surgery";
import type { SolanaPool } from "@/lib/types";

describe("Fresh-Eyes Blind Audit root-cause invariants", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("formats micro-priced tokens (e.g. BONK) with readable subscript zeros instead of <$0.00001", () => {
    expect(formatTokenPrice(0.00000842)).toBe("$0.0₅842");
    expect(formatTokenPrice(0.00001423)).toBe("$0.0₄1423");
    expect(formatTokenPrice(0.0000001234)).toBe("$0.0₆1234");
    expect(formatTokenPrice(0.004215)).toBe("$0.004215");
    expect(formatTokenPrice(0.4215)).toBe("$0.4215");
    expect(formatTokenPrice(57.32)).toBe("$57.32");
    expect(formatTokenPrice(1850.25)).toBe("$1,850.25");
    expect(formatTokenPrice(0)).toBe("$0.00");
  });

  it("never falls back to stale mock pools when searching an unknown symbol (e.g. ZZZZ999)", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ data: [], included: [] }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const res = await fetchSolanaPools("ZZZZ999", "top-solana");
    expect(res.pools).toEqual([]);
    expect(res.source).not.toBe("fallback");
  });

  it("persists and clamps Swap Settings (slippage, priority fee, Jito MEV) in localStorage", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
      },
    });

    expect(loadSwapSettings()).toEqual(DEFAULT_SWAP_SETTINGS);

    saveSwapSettings({
      slippageBps: 75,
      priorityFeeTier: "turbo",
      jitoMev: true,
    });
    expect(loadSwapSettings()).toEqual({
      slippageBps: 75,
      priorityFeeTier: "turbo",
      jitoMev: true,
    });

    // Out-of-range values are clamped safely
    store.set(
      SWAP_SETTINGS_STORAGE_KEY,
      JSON.stringify({ slippageBps: 999999, priorityFeeTier: "invalid", jitoMev: 1 })
    );
    expect(loadSwapSettings()).toEqual({
      slippageBps: 5000,
      priorityFeeTier: "auto",
      jitoMev: true,
    });
  });

  it("prioritizes livePricesByMint over stale pool or snapshot prices in buildDemoWalletPortfolioSnapshot", () => {
    const wallet = createInitialPaperWallet();
    wallet.usdcBalance = 500;
    wallet.positions["So11111111111111111111111111111111111111112"] = {
      mint: "So11111111111111111111111111111111111111112",
      symbol: "SOL",
      poolAddress: "sol-pool-1",
      decimals: 9,
      amount: 2.5,
      avgEntryPriceUsd: 57,
      costBasisUsd: 142.5,
      lastPriceUsd: 57,
      updatedAt: new Date().toISOString(),
    };

    const stalePool = {
      address: "sol-pool-1",
      name: "SOL / USDC",
      baseSymbol: "SOL",
      quoteSymbol: "USDC",
      baseMint: "So11111111111111111111111111111111111111112",
      quoteMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
      priceUsd: 184.5, // stale fallback price
    } as SolanaPool;

    const snapshot = buildDemoWalletPortfolioSnapshot(wallet, [stalePool], {
      So11111111111111111111111111111111111111112: 57.4,
    });
    const solHolding = snapshot.holdings.find((h) => h.symbol === "SOL");
    expect(solHolding?.priceUsd).toBeCloseTo(57.4, 2);
    expect(solHolding?.valueUsd).toBeCloseTo(143.5, 2);
    expect(snapshot.totalValueUsd).toBeCloseTo(643.5, 2);
  });

  it("localizes persisted GenUI Wallet Surgery specs cleanly between VI and EN and preserves swap target", () => {
    const paxgPool = {
      address: "paxg-pool-address",
      name: "PAXG / USDC",
      baseSymbol: "PAXG",
      quoteSymbol: "USDC",
      baseMint: "paxg-mint",
      quoteMint: "usdc-mint",
      priceUsd: 3000,
    } as SolanaPool;

    const report: WalletSurgeryReport = {
      address: "demo-wallet-paper",
      label: "Ví Demo $1K",
      source: "demo-wallet",
      rpcSource: "demo-paper-wallet",
      totalValueUsd: 1000,
      riskyBeforeUsd: 350,
      goldBeforeUsd: 0,
      stableBeforeUsd: 650,
      riskySharePct: 35,
      tokenCount: 2,
      token2022Count: 0,
      redFlagCount: 0,
      topRiskSymbol: "SOL",
      topRiskSharePct: 35,
      maxExitSlippagePct: 0.05,
      auditedHoldings: [
        {
          mint: "So11111111111111111111111111111111111111112",
          symbol: "SOL",
          name: "Solana",
          amount: 6.1,
          valueUsd: 350,
          weightPct: 35,
          bucket: "risky",
          tokenProgram: "native-sol",
          hasPermanentDelegate: false,
          mintAuthorityActive: false,
          freezeAuthorityActive: false,
          transferFeeBps: 0,
          exitSlippagePct: 0.05,
          riskLevel: "ok",
          flagsVi: [],
          flagsEn: [],
        },
      ],
      fetchedAt: new Date().toISOString(),
      solCandles90d: [],
      goldCandles90d: [],
    };

    const viSpec = buildWalletSurgerySpec({
      report,
      rebalanceTargetPool: paxgPool,
      isVi: true,
    });

    expect(viSpec.swapTargetSymbol).toBe("PAXG");
    expect(viSpec.swapTargetPoolAddress).toBe("paxg-pool-address");
    const enTitle = localizeGenUiTitle("Tái cân bằng Ví Demo $1K", "en");
    expect(enTitle).toContain("Demo");
    expect(enTitle).toContain("Rebalance");
    expect(localizeGenUiTitle(enTitle, "vi")).toBe("Tái cân bằng Ví Demo $1K");
    expect(localizeGenUiTitle("Phẫu thuật Ví Demo $1K", "en")).toBe("Rebalance · Demo $1K");
    expect(localizeGenUiTitle("Surgery · Demo $1K Wallet", "vi")).toBe(
      "Tái cân bằng Ví Demo $1K"
    );

    const enSpec = localizeGenUiSpecForLocale(viSpec, "en");
    expect(enSpec.badge).not.toContain("PHẪU THUẬT");
    expect(enSpec.badge).not.toContain("Surgery");
    expect(enSpec.badge).toContain("Rebalance");
    expect(enSpec.subtitle).not.toContain("tài sản");
    expect(enSpec.swapTargetSymbol).toBe("PAXG");
    expect(enSpec.swapTargetPoolAddress).toBe("paxg-pool-address");
  });
});
