import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import * as Tooltip from "@radix-ui/react-tooltip";
import { LanguageProvider } from "@/lib/i18n";
import { VerdictChecklistCard } from "@/components/terminal/right-panel/VerdictChecklistCard";
import { TerminalBottomTabs } from "@/components/terminal/TerminalBottomTabs";
import type { PreTradeVerdictSummary } from "@/lib/solana-onchain";
import type { TerminalCoinOverview, TerminalPoolDetail } from "@/terminal/types";

function Providers({ children }: { children: React.ReactNode }) {
  const [client] = React.useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { retry: false } },
      }),
  );
  return (
    <QueryClientProvider client={client}>
      <LanguageProvider>
        <Tooltip.Provider>{children}</Tooltip.Provider>
      </LanguageProvider>
    </QueryClientProvider>
  );
}

const PASSING_VERDICT: PreTradeVerdictSummary = {
  level: "safe",
  passedCount: 1,
  warnCount: 0,
  failedCount: 0,
  totalCount: 1,
  effectiveSlippagePct: 0.01,
  maxLossUsd: 0,
  checks: [
    {
      id: "mint",
      labelEn: "Mint authority",
      labelVi: "Quyền Mint",
      status: "pass",
      detailEn: "Revoked",
      detailVi: "Đã thu hồi",
    },
  ],
};

const SAMPLE_POOL_DETAIL: TerminalPoolDetail = {
  address: "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE",
  name: "SOL / USDC",
  dexId: "orca",
  dexName: "Orca",
  feeTierBps: 4,
  poolCreatedAt: "2024-01-01T00:00:00Z",
  baseToken: {
    address: "So11111111111111111111111111111111111111112",
    symbol: "SOL",
    name: "Solana",
    decimals: 9,
    imageUrl: null,
    coingeckoCoinId: "solana",
  },
  quoteToken: {
    address: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    symbol: "USDC",
    name: "USD Coin",
    decimals: 6,
    imageUrl: null,
  },
  priceUsd: 56.25,
  priceNative: 1,
  marketCapUsd: 33_500_000_000,
  fdvUsd: 36_000_000_000,
  reserveUsd: 13_920_000,
  priceChangePct: { m5: 0.2, m15: -0.4, m30: -0.5, h1: -0.8, h6: 1.5, h24: -1.4 },
  volumeUsd: { m5: 150_000, m15: 420_000, m30: 850_000, h1: 1_000_000, h6: 16_000_000, h24: 70_890_000 },
  transactions: {
    m5: { buys: 42, sells: 31, buyers: 30, sellers: 25, uniqueTraders: 50 },
    h1: { buys: 520, sells: 480, buyers: 310, sellers: 290, uniqueTraders: 540 },
    h6: { buys: 3100, sells: 2900, buyers: 1400, sellers: 1300, uniqueTraders: 2500 },
    h24: { buys: 12000, sells: 11500, buyers: 4200, sellers: 4100, uniqueTraders: 7600 },
  },
  geckoTerminalUrl: "https://www.geckoterminal.com/solana/pools/Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE",
  jupiterSwapUrl: "https://jup.ag",
  solscanTokenUrl: "https://solscan.io/token/So11111111111111111111111111111111111111112",
};

const SAMPLE_OVERVIEW: TerminalCoinOverview = {
  coingeckoCoinId: "solana",
  name: "Solana",
  symbol: "SOL",
  imageUrl: null,
  description: null,
  categories: ["Smart Contract Platform", "Layer 1", "Solana Ecosystem"],
  marketCapRank: 7,
  marketCapUsd: 33_500_000_000,
  fdvUsd: 36_000_000_000,
  high24hUsd: 58.1,
  low24hUsd: 54.4,
  athUsd: 293.31,
  athChangePct: -80.8,
  athDate: "2025-01-19T00:00:00Z",
  atlUsd: 0.5,
  atlChangePct: 11148.0,
  atlDate: "2020-05-11T00:00:00Z",
  circulatingSupply: 572_000_000,
  totalSupply: 623_000_000,
  maxSupply: null,
  priceChange7dPct: -5.2,
  priceChange30dPct: 12.4,
  gtScore: 89.6,
  gtVerified: true,
  isHoneypot: false,
  mintAuthority: null,
  freezeAuthority: null,
  links: {
    homepage: "https://solana.com",
    twitter: "https://x.com/solana",
    telegram: "javascript:alert(1)",
    discord: null,
  },
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Trader upgrades: live Round-trip readout & CoinGecko Pro Market tab", () => {
  it("renders live Jupiter Round-trip cost instead of static -15% drop math", () => {
    render(
      <VerdictChecklistCard
        verdict={PASSING_VERDICT}
        roundTripChangePct={-0.59}
        roundTripLoading={false}
        isBuySide
        quoteSymbol="USDC"
        liveImpactPct={0.01}
        intelPending={false}
        intelError={false}
        rpcVerified
        onRetryIntel={vi.fn()}
      />,
      { wrapper: Providers },
    );

    const readout = screen.getByTestId("verdict-roundtrip-cost");
    expect(readout.textContent).toContain("Round-trip:");
    expect(readout.textContent).toContain("-0.59%");
    expect(document.body.textContent).not.toContain("-15% drop");
  });

  it("renders Market bottom tab with CoinGecko Pro orderflow, 1h/5h fade, valuation, and safe links", () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({ trades: [], holders: [], relatedPools: [] }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      ),
    );

    render(
      <TerminalBottomTabs
        poolAddress={SAMPLE_POOL_DETAIL.address}
        baseSymbol="SOL"
        baseMint={SAMPLE_POOL_DETAIL.baseToken.address}
        poolDetail={SAMPLE_POOL_DETAIL}
        coinOverview={SAMPLE_OVERVIEW}
        livePriceUsd={56.25}
        onSelectPoolAddress={vi.fn()}
      />,
      { wrapper: Providers },
    );

    const marketTabBtn = screen.getByRole("tab", { name: /Market/i });
    fireEvent.click(marketTabBtn);

    const panel = screen.getByTestId("market-overview-tab");
    expect(panel.textContent).toContain("Orderflow");
    expect(panel.textContent).toContain("#7");
    expect(panel.textContent).toContain("GT 89.6/100");
    expect(panel.textContent).toContain("CoinGecko Pro");
    // 1h = 1M, prior 5h avg = (16M - 1M) / 5 = 3M -> (1 - 3)/3 = -66.7%
    expect(screen.getByTestId("market-vol-fade").textContent).toContain("-66.7%");
    // Ensures unsafe javascript: link is dropped while https links remain
    expect(screen.queryByRole("link", { name: "TG" })).toBeNull();
    expect(screen.getByRole("link", { name: "CoinGecko" }).getAttribute("href")).toBe(
      "https://www.coingecko.com/en/coins/solana",
    );
  });
});
