import { describe, expect, it } from "vitest";
import {
  computeMinReceivedUi,
  computeQuoteRateUsd,
  formatSlippageBpsLabel,
  parsePositiveDecimal,
  PRIORITY_FEE_TIERS,
  sanitizeDecimalInput,
  SLIPPAGE_PRESETS_BPS,
  uiAmountToRawString,
} from "@/lib/swap-utils";

describe("swap-utils", () => {
  it("sanitizes decimal inputs while preserving decimals and stripping invalid characters", () => {
    expect(sanitizeDecimalInput("75.5")).toBe("75.5");
    expect(sanitizeDecimalInput("75,5")).toBe("75.5");
    expect(sanitizeDecimalInput("$150.5abc")).toBe("150.5");
    expect(sanitizeDecimalInput("1.2.3.4")).toBe("1.234");
    expect(sanitizeDecimalInput("-42.5")).toBe("42.5");
    expect(sanitizeDecimalInput("")).toBe("");
    expect(sanitizeDecimalInput("0.")).toBe("0.");
  });

  it("parses positive decimals accurately and rejects zero/empty/invalid strings", () => {
    expect(parsePositiveDecimal("75.5")).toBe(75.5);
    expect(parsePositiveDecimal("150,25")).toBe(150.25);
    expect(parsePositiveDecimal("0")).toBe(0);
    expect(parsePositiveDecimal("")).toBe(0);
    expect(parsePositiveDecimal(".")).toBe(0);
    expect(parsePositiveDecimal("abc")).toBe(0);
    expect(parsePositiveDecimal("99999999", 1_000_000)).toBe(1_000_000);
  });

  it("converts fractional UI amounts to exact base-unit raw strings without rounding", () => {
    expect(uiAmountToRawString(75.5, 6)).toBe("75500000");
    expect(uiAmountToRawString(0.01, 6)).toBe("10000");
    expect(uiAmountToRawString(1.23456789, 9)).toBe("1234567890");
    expect(uiAmountToRawString(0.000001, 6)).toBe("1");
    expect(uiAmountToRawString(0, 6)).toBe("0");
    expect(uiAmountToRawString(-10, 6)).toBe("0");
  });

  it("computes minimum received monotonically across slippage tolerance presets", () => {
    const out = 100;
    const [m10, m50, m100, m300] = SLIPPAGE_PRESETS_BPS.map((bps) =>
      computeMinReceivedUi(out, bps)
    );
    expect(m10).toBeCloseTo(99.9, 6);
    expect(m50).toBeCloseTo(99.5, 6);
    expect(m100).toBeCloseTo(99.0, 6);
    expect(m300).toBeCloseTo(97.0, 6);
    expect(m10!).toBeGreaterThan(m50!);
    expect(m50!).toBeGreaterThan(m100!);
    expect(m100!).toBeGreaterThan(m300!);

    // Explicit Jupiter otherAmountThreshold takes precedence when provided
    expect(computeMinReceivedUi(100, 100, 98.85)).toBeCloseTo(98.85, 6);
    expect(computeMinReceivedUi(null, 50)).toBeNull();
    expect(computeMinReceivedUi(0, 50)).toBeNull();
  });

  it("computes implied USD rate for both Buy (USDC->Token) and Sell (Token->USDC)", () => {
    // Buy: spend 75.5 USDC -> receive 1.328757 SOL => ~$56.82 / SOL
    const buyRate = computeQuoteRateUsd({
      side: "buy",
      inAmountUi: 75.5,
      outAmountUi: 1.328757,
      fallbackSpotPriceUsd: 55,
    });
    expect(buyRate).toBeCloseTo(56.82, 2);

    // Sell: sell 1.5 SOL -> receive 85.20 USDC => $56.80 / SOL
    const sellRate = computeQuoteRateUsd({
      side: "sell",
      inAmountUi: 1.5,
      outAmountUi: 85.2,
      fallbackSpotPriceUsd: 55,
    });
    expect(sellRate).toBeCloseTo(56.8, 2);

    // Falls back cleanly to spot price when quote is unavailable
    expect(
      computeQuoteRateUsd({
        side: "buy",
        inAmountUi: 0,
        outAmountUi: null,
        fallbackSpotPriceUsd: 56.82,
      })
    ).toBe(56.82);
  });

  it("formats slippage bps labels cleanly", () => {
    expect(formatSlippageBpsLabel(5)).toBe("0.05%");
    expect(formatSlippageBpsLabel(10)).toBe("0.1%");
    expect(formatSlippageBpsLabel(50)).toBe("0.5%");
    expect(formatSlippageBpsLabel(100)).toBe("1%");
    expect(formatSlippageBpsLabel(300)).toBe("3%");
    expect(formatSlippageBpsLabel(125)).toBe("1.25%");
  });

  it("matches PRIORITY_FEE_TIERS estimated SOL labels to exact lamport values", () => {
    const autoTier = PRIORITY_FEE_TIERS.find((tier) => tier.id === "auto")!;
    expect(autoTier.maxLamports).toBe(100_000);
    expect(autoTier.estSol).toBe("~0.0001 SOL");
  });
});
