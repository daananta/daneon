import { PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { formatQuoteAtoms, formatQuoteDelta } from "@/lib/quote-display";
import { discoveryPools, selectDisplayPool } from "@/lib/pool-discovery";
import type { SolanaPool } from "@/lib/types";

describe("Trader-facing amounts", () => {
  it("keeps the quoted floor and changes down to a single atom", () => {
    expect(formatQuoteAtoms("199999999", 6)).toBe("199.999999");
    expect(formatQuoteAtoms("-1", 6, true)).toBe("−0.000001");
    expect(formatQuoteAtoms("1", 9, true)).toBe("+0.000000001");
    expect(formatQuoteAtoms("0", 9, true)).toBe("0");
    expect(formatQuoteAtoms("1000", 0)).toBe("1,000");
    expect(formatQuoteAtoms("18446744073709551615", 9)).toBe("18,446,744,073.709551615");
    expect(formatQuoteDelta(-0.0000004)).toBe("−0.0000004%");
    expect(formatQuoteDelta(0)).toBe("0%");
  });

  it("does not invent an amount from missing decimals, an invalid floor or overflow", () => {
    expect(formatQuoteAtoms("1", null)).toBe("—");
    expect(formatQuoteAtoms("1", -1)).toBe("—");
    expect(formatQuoteAtoms("1", 6.5)).toBe("—");
    for (const raw of ["1e2", "1.5", "-100", "18446744073709551616", "", null]) {
      expect(formatQuoteAtoms(raw, 6)).toBe("—");
    }
    expect(formatQuoteDelta(NaN)).toBe("—");
  });
});

describe("Discovery shortlist", () => {
  function key(name: string) {
    const bytes = new Uint8Array(32);
    bytes.set(new TextEncoder().encode(name));
    return new PublicKey(bytes).toBase58();
  }
  function pool(symbol: string, override: Partial<SolanaPool> = {}): SolanaPool {
    return {
      address: key("pool-" + symbol), baseSymbol: symbol, baseMint: key(symbol),
      quoteSymbol: "SOL", quoteMint: "So11111111111111111111111111111111111111112",
      reserveUsd: 100_000, ...override,
    } as SolanaPool;
  }
  it("keeps source order, skipping the selected token, duplicates and unpriced liquidity", () => {
    const pools = [
      pool("Another", {baseMint: key("Selected")}), pool("Selected"), pool("First"),
      pool("Alias", {baseMint: key("First")}), pool("fiRst"), pool("Empty", {reserveUsd: 0}),
      pool("Invalid", {reserveUsd: NaN}), pool("Second"), pool("Third"), pool("Fourth"), pool("Fifth"),
    ];
    expect(discoveryPools(pools, key("pool-Selected")).map(p => p.baseSymbol)).toEqual(["First", "Second", "Third", "Fourth"]);
  });
  it("uses only an exact mint and a non-stale, liquid quote for token previews", () => {
    const mint = key("Jito");
    const markets = {
      source: "geckoterminal-public", stale: false,
      pools: [
        pool("Jito", { baseMint: key("Alias"), reserveUsd: 10_000_000, priceUsd: 9 }),
        pool("Pool1", { baseMint: mint, priceUsd: 70 }),
        pool("Pool2", { baseMint: mint, reserveUsd: 300_000, priceUsd: 71 }),
        pool("Pool3", { baseMint: mint, reserveUsd: 500_000, priceUsd: 72, suspiciousFlags: ["flag"] }),
        pool("Pool4", { baseMint: mint, reserveUsd: 900_000, priceUsd: 73, quoteMint: key("Other") }),
      ],
    };
    expect(selectDisplayPool(markets, mint)?.priceUsd).toBe(71);
    expect(selectDisplayPool({ ...markets, stale: true }, mint)).toBeNull();
    expect(selectDisplayPool({ ...markets, source: "fallback" }, mint)).toBeNull();
    expect(selectDisplayPool(markets, key("Unavailable"))).toBeNull();
  });

  it("ranks eligible activity and turnover before truncating, without changing trending order", () => {
    const pools = [
      pool("NoData"), pool("Down", { activity1hPct: -7 }), pool("Up", { activity1hPct: 5 }),
      pool("Flat", { activity1hPct: 0, volume24hUsd: 300_000 }),
      pool("Fading", { activity1hPct: -65, volume24hUsd: 50_000, reserveUsd: 10_000 }),
      pool("Rising", { activity1hPct: 90 }), pool("Empty", { activity1hPct: 100, reserveUsd: 0 }),
    ];
    const symbols = (view: Parameters<typeof discoveryPools>[2]) =>
      discoveryPools(pools, "", view).map(p => p.baseSymbol);
    expect(symbols("fading")).toEqual(["Fading", "Down"]);
    expect(symbols("rising")).toEqual(["Rising", "Up"]);
    expect(symbols("turnover")).toEqual(["Fading", "Flat"]);
    expect(symbols("trending")).toEqual(["NoData", "Down", "Up", "Flat"]);
  });

  it("omits flagged entries and incorrect quote identities", () => {
    expect(discoveryPools([
      pool("Flagged", {suspiciousFlags: ["warning"]}), pool("Wrong", {quoteMint: "wrongMint"}),
      pool("Incorrect", {quoteMint: key("other")}), pool("USDC"), pool("Known"),
    ], "").map(p => p.baseSymbol)).toEqual(["Known"]);
  });
});
