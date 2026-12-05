import { describe, expect, it } from "vitest";
import { classifyPoolHygiene } from "@/lib/coingecko";
import {
  SOL_MINT,
  USDC_MINT,
  detectTokenImpersonation,
  normalizeConfusableSymbol,
} from "@/lib/solana-onchain";
import type { SolanaPool } from "@/lib/types";

function makeBasePool(overrides: Partial<SolanaPool>): SolanaPool {
  return {
    address: "pool_test_address_1111111111111111111111111",
    name: "SOL / USDC",
    baseSymbol: "SOL",
    quoteSymbol: "USDC",
    baseMint: SOL_MINT,
    quoteMint: USDC_MINT,
    dexId: "orca",
    dexName: "Orca",
    priceUsd: 57.2,
    priceChange24h: -2.1,
    volume24hUsd: 42_000_000,
    reserveUsd: 13_800_000,
    fdvUsd: 33_000_000_000,
    buys24h: 8_400,
    sells24h: 7_900,
    poolCreatedAt: "2024-01-01T00:00:00Z",
    feeTierBps: 4,
    estimatedBaseApr: 45,
    healthScore: 95,
    healthLabel: "Strong",
    isSolPaired: false,
    geckoTerminalUrl: "https://www.geckoterminal.com/solana/pools/pool_test",
    jupiterSwapUrl: `https://jup.ag/swap/USDC-${SOL_MINT}`,
    ...overrides,
  };
}

describe("normalizeConfusableSymbol & detectTokenImpersonation", () => {
  it("normalizes Armenian, Cyrillic, Greek, and Cherokee homoglyphs to ASCII uppercase", () => {
    expect(normalizeConfusableSymbol("ՍЅᎠТ")).toBe("USDT");
    expect(normalizeConfusableSymbol("РAXG")).toBe("PAXG");
    expect(normalizeConfusableSymbol("ЅОL")).toBe("SOL");
    expect(normalizeConfusableSymbol("ΑΒΕΗΙΚΜΝΟΡΤΥΧΖ")).toBe("ABEHIKMNOPTYXZ");
    expect(normalizeConfusableSymbol(" $NVDAx ")).toBe("NVDAX");
  });

  it("flags homograph and non-canonical mints while accepting official canonical Solana mints", () => {
    const scamUsdt = detectTokenImpersonation(
      "ՍЅᎠТ",
      "ScamUsdtMint1111111111111111111111111111111",
    );
    expect(scamUsdt.isHomograph).toBe(true);
    expect(scamUsdt.isFakeCanonical).toBe(true);
    expect(scamUsdt.normalizedSymbol).toBe("USDT");
    expect(scamUsdt.reasonVi).toBeTruthy();
    expect(scamUsdt.reasonEn).toBeTruthy();

    const fakePaxg = detectTokenImpersonation(
      "PAXG",
      "FakePaxgMint1111111111111111111111111111111",
    );
    expect(fakePaxg.isHomograph).toBe(false);
    expect(fakePaxg.isFakeCanonical).toBe(true);
    expect(fakePaxg.normalizedSymbol).toBe("PAXG");

    const realSol = detectTokenImpersonation("SOL", SOL_MINT);
    expect(realSol.isHomograph).toBe(false);
    expect(realSol.isFakeCanonical).toBe(false);

    const realNvdax = detectTokenImpersonation(
      "NVDAx",
      "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh",
    );
    expect(realNvdax.isHomograph).toBe(false);
    expect(realNvdax.isFakeCanonical).toBe(false);

    const realPaxg = detectTokenImpersonation(
      "PAXG",
      "5GgRAEmv8ZxF2PR5hY72Qs5x1bnQ6UK2RbTPoqJ3wSwW",
    );
    expect(realPaxg.isHomograph).toBe(false);
    expect(realPaxg.isFakeCanonical).toBe(false);
  });
});

describe("classifyPoolHygiene", () => {
  it("flags homograph ՍЅᎠТ/ՍЅᎠТ self-pair scam pool", () => {
    const scam = makeBasePool({
      name: "ՍЅᎠТ / ՍЅᎠТ",
      baseSymbol: "ՍЅᎠТ",
      quoteSymbol: "ՍЅᎠТ",
      baseMint: "ScamUsdtMint1111111111111111111111111111111",
      quoteMint: "ScamUsdtMint2222222222222222222222222222222",
      reserveUsd: 24_640_000,
      volume24hUsd: 2_500_000,
      buys24h: 120,
      sells24h: 15,
    });

    const res = classifyPoolHygiene(scam);
    expect(res.suspicious).toBe(true);
    expect(res.flags).toContain("homograph-spoof");
    expect(res.flags).toContain("fake-canonical");
    expect(res.flags).toContain("self-pair");
  });

  it("flags $477B spoofed-TVL SLUSD/92C pool", () => {
    const spoofed = makeBasePool({
      name: "SLUSD / 92C",
      baseSymbol: "SLUSD",
      quoteSymbol: "92C",
      baseMint: "SlusdMint1111111111111111111111111111111111",
      quoteMint: "92cMint111111111111111111111111111111111111",
      reserveUsd: 477_000_000_000,
      volume24hUsd: 120_000,
      buys24h: 50,
      sells24h: 45,
    });

    const res = classifyPoolHygiene(spoofed);
    expect(res.suspicious).toBe(true);
    expect(res.flags).toContain("spoofed-tvl");
  });

  it("flags fake $2.56B PAXG impersonator pool", () => {
    const fakePaxg = makeBasePool({
      name: "PAXG / USDC",
      baseSymbol: "PAXG",
      quoteSymbol: "USDC",
      baseMint: "FakePaxgMint1111111111111111111111111111111",
      quoteMint: USDC_MINT,
      priceUsd: 890,
      reserveUsd: 2_560_000_000,
      volume24hUsd: 12_000,
      buys24h: 6,
      sells24h: 3,
    });

    const res = classifyPoolHygiene(fakePaxg);
    expect(res.suspicious).toBe(true);
    expect(res.flags).toContain("fake-canonical");
    expect(res.flags).toContain("spoofed-tvl");
  });

  it("flags wash-traded pools with extreme volume across tiny transaction counts", () => {
    const wash = makeBasePool({
      name: "WASH / USDC",
      baseSymbol: "WASH",
      quoteSymbol: "USDC",
      baseMint: "WashTokenMint111111111111111111111111111111",
      quoteMint: USDC_MINT,
      reserveUsd: 350_000,
      volume24hUsd: 1_800_000,
      buys24h: 4,
      sells24h: 2,
    });

    const res = classifyPoolHygiene(wash);
    expect(res.suspicious).toBe(true);
    expect(res.flags).toContain("wash-trade");
  });

  it("passes clean canonical SOL/USDC and NVDAx/USDC pools with zero flags", () => {
    const cleanSol = makeBasePool({});
    expect(classifyPoolHygiene(cleanSol)).toEqual({
      suspicious: false,
      flags: [],
    });

    const cleanNvdax = makeBasePool({
      name: "NVDAx / USDC",
      baseSymbol: "NVDAx",
      quoteSymbol: "USDC",
      baseMint: "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh",
      quoteMint: USDC_MINT,
      priceUsd: 134.4,
      reserveUsd: 4_200_000,
      volume24hUsd: 1_850_000,
      buys24h: 440,
      sells24h: 410,
    });
    expect(classifyPoolHygiene(cleanNvdax)).toEqual({
      suspicious: false,
      flags: [],
    });
  });

  it("flags spoofed bridged stablecoins (TRC20-USDT / USDT-ERC20) and inflated $1.78B MONERO/SOL TVL", () => {
    const fakeTrc20 = makeBasePool({
      name: "TRC20-USDT / USDC",
      baseSymbol: "TRC20-USDT",
      quoteSymbol: "USDC",
      baseMint: "FakeTrc20UsdtMint11111111111111111111111111",
      quoteMint: USDC_MINT,
      priceUsd: 1.0,
      reserveUsd: 986_980_000,
      volume24hUsd: 210_000,
      buys24h: 120,
      sells24h: 110,
    });
    const res1 = classifyPoolHygiene(fakeTrc20);
    expect(res1.suspicious).toBe(true);
    expect(res1.flags).toContain("fake-canonical");
    expect(res1.flags).toContain("spoofed-tvl");

    const fakeMonero = makeBasePool({
      name: "MONERO / SOL",
      baseSymbol: "MONERO",
      quoteSymbol: "SOL",
      baseMint: "FakeMoneroMint11111111111111111111111111111",
      quoteMint: SOL_MINT,
      priceUsd: 55.34,
      reserveUsd: 1_780_000_000,
      volume24hUsd: 420_000,
      buys24h: 95,
      sells24h: 90,
    });
    const res2 = classifyPoolHygiene(fakeMonero);
    expect(res2.suspicious).toBe(true);
    expect(res2.flags).toContain("spoofed-tvl");
  });

  it("flags dead -100% rugs and extreme low-TVL wash-trade/NSFW Pump pools", () => {
    const deadRug = makeBasePool({
      name: "QRL / SOL",
      baseSymbol: "QRL",
      quoteSymbol: "SOL",
      baseMint: "DeadQrlMint11111111111111111111111111111111",
      quoteMint: SOL_MINT,
      priceUsd: 6.47e-9,
      priceChange24h: -100.0,
      reserveUsd: 229_200,
      volume24hUsd: 17_550_000,
      buys24h: 400,
      sells24h: 350,
    });
    const res1 = classifyPoolHygiene(deadRug);
    expect(res1.suspicious).toBe(true);
    expect(res1.flags).toContain("dead-rug");
    expect(res1.flags).toContain("wash-trade");

    const nsfwPump = makeBasePool({
      name: "P=NIS / SOL",
      baseSymbol: "P=NIS",
      quoteSymbol: "SOL",
      baseMint: "NsfwPumpMint1111111111111111111111111111111",
      quoteMint: SOL_MINT,
      priceUsd: 0.002,
      priceChange24h: 3607.7,
      reserveUsd: 73_600,
      volume24hUsd: 7_210_000,
      buys24h: 900,
      sells24h: 820,
    });
    const res2 = classifyPoolHygiene(nsfwPump);
    expect(res2.suspicious).toBe(true);
    expect(res2.flags).toContain("spam-ticker");
    expect(res2.flags).toContain("wash-trade");
  });
});
