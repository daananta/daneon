export const SLIPPAGE_PRESETS_BPS = [10, 50, 100, 300] as const;

export const MIN_SLIPPAGE_BPS = 5; // 0.05%
export const MAX_SLIPPAGE_BPS = 5000; // 50%

/**
 * Sanitizes freeform decimal input (accepts dot or comma separator, rejects letters/negatives,
 * preserves trailing dot and leading zeros while the user is actively typing).
 */
export function sanitizeDecimalInput(raw: string): string {
  const normalized = raw.replace(/,/g, ".").replace(/[^\d.]/g, "");
  const firstDot = normalized.indexOf(".");
  if (firstDot === -1) return normalized;
  const intPart = normalized.slice(0, firstDot);
  const fracPart = normalized.slice(firstDot + 1).replace(/\./g, "");
  return `${intPart}.${fracPart}`;
}

/**
 * Parses a positive decimal amount from user text input. Returns 0 when empty or invalid.
 */
export function parsePositiveDecimal(raw: string, maxVal = 10_000_000): number {
  const clean = raw.trim().replace(/,/g, ".");
  if (!clean || clean === ".") return 0;
  const num = Number(clean);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.min(maxVal, num);
}

/**
 * Converts a UI decimal token amount to an exact base-unit integer string without
 * floating-point scientific-notation issues (e.g. 75.5 USDC @ 6 dec -> "75500000").
 */
export function uiAmountToRawString(amountUi: number, decimals: number): string {
  if (!Number.isFinite(amountUi) || amountUi <= 0) return "0";
  const safeDec = Math.min(18, Math.max(0, Math.round(decimals)));
  const fixed = amountUi.toFixed(safeDec);
  const [intPartRaw, fracPartRaw = ""] = fixed.split(".");
  const intPart = intPartRaw.replace(/^0+(?=\d)/, "") || "0";
  const fracPart = fracPartRaw.padEnd(safeDec, "0").slice(0, safeDec);
  const combined = `${intPart}${fracPart}`.replace(/^0+/, "");
  return combined.length > 0 ? combined : "0";
}

/**
 * Computes minimum received output after applying user slippage tolerance (in bps).
 */
export function computeMinReceivedUi(
  outAmountUi: number | null | undefined,
  slippageBps: number,
  explicitMinOutUi?: number | null
): number | null {
  if (
    typeof explicitMinOutUi === "number" &&
    Number.isFinite(explicitMinOutUi) &&
    explicitMinOutUi > 0
  ) {
    return explicitMinOutUi;
  }
  if (typeof outAmountUi !== "number" || !Number.isFinite(outAmountUi) || outAmountUi <= 0) {
    return null;
  }
  const safeBps = Math.min(MAX_SLIPPAGE_BPS, Math.max(0, slippageBps));
  return outAmountUi * (1 - safeBps / 10_000);
}

/**
 * Computes implied USD price of 1 base token from a live Buy or Sell quote.
 */
export function computeQuoteRateUsd(params: {
  side: "buy" | "sell";
  inAmountUi: number;
  outAmountUi: number | null | undefined;
  fallbackSpotPriceUsd: number;
}): number {
  const { side, inAmountUi, outAmountUi, fallbackSpotPriceUsd } = params;
  if (
    inAmountUi > 0 &&
    typeof outAmountUi === "number" &&
    Number.isFinite(outAmountUi) &&
    outAmountUi > 0
  ) {
    const rate = side === "buy" ? inAmountUi / outAmountUi : outAmountUi / inAmountUi;
    if (Number.isFinite(rate) && rate > 0) return rate;
  }
  return Number.isFinite(fallbackSpotPriceUsd) && fallbackSpotPriceUsd > 0
    ? fallbackSpotPriceUsd
    : 0;
}

/**
 * Formats basis points cleanly as a percentage label (e.g. 10 -> "0.1%", 50 -> "0.5%", 100 -> "1%").
 */
export function formatSlippageBpsLabel(slippageBps: number): string {
  const pct = slippageBps / 100;
  const rounded = Number(pct.toFixed(2));
  return `${rounded}%`;
}
