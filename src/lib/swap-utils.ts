export const SLIPPAGE_PRESETS_BPS = [10, 50, 100, 300] as const;

export const MIN_SLIPPAGE_BPS = 5; // 0.05%
export const MAX_SLIPPAGE_BPS = 5000; // 50%

export type PriorityFeeTier = "auto" | "fast" | "turbo";

export interface PersistedSwapSettings {
  slippageBps: number;
  priorityFeeTier: PriorityFeeTier;
  jitoMev: boolean;
}

export const SWAP_SETTINGS_STORAGE_KEY = "daneon_swap_settings_v1";

export const DEFAULT_SWAP_SETTINGS: PersistedSwapSettings = {
  slippageBps: 50,
  priorityFeeTier: "auto",
  jitoMev: false,
};

export const PRIORITY_FEE_TIERS: ReadonlyArray<{
  id: PriorityFeeTier;
  labelVi: string;
  labelEn: string;
  estSol: string;
  maxLamports: number;
}> = [
  { id: "auto", labelVi: "Tự động", labelEn: "Auto", estSol: "~0.0001 SOL", maxLamports: 100_000 },
  { id: "fast", labelVi: "Nhanh", labelEn: "Fast", estSol: "~0.0005 SOL", maxLamports: 500_000 },
  { id: "turbo", labelVi: "Turbo", labelEn: "Turbo", estSol: "~0.002 SOL", maxLamports: 2_000_000 },
];

export function loadSwapSettings(): PersistedSwapSettings {
  if (typeof window === "undefined") return { ...DEFAULT_SWAP_SETTINGS };
  try {
    const raw = window.localStorage.getItem(SWAP_SETTINGS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SWAP_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<PersistedSwapSettings>;
    const rawBps =
      typeof parsed.slippageBps === "number" && Number.isFinite(parsed.slippageBps)
        ? Math.round(parsed.slippageBps)
        : DEFAULT_SWAP_SETTINGS.slippageBps;
    const slippageBps = Math.min(MAX_SLIPPAGE_BPS, Math.max(MIN_SLIPPAGE_BPS, rawBps));
    const priorityFeeTier: PriorityFeeTier =
      parsed.priorityFeeTier === "fast" || parsed.priorityFeeTier === "turbo"
        ? parsed.priorityFeeTier
        : "auto";
    const jitoMev = Boolean(parsed.jitoMev);
    return { slippageBps, priorityFeeTier, jitoMev };
  } catch {
    return { ...DEFAULT_SWAP_SETTINGS };
  }
}

export function saveSwapSettings(settings: PersistedSwapSettings): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(SWAP_SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota or privacy-mode errors
  }
}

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
 * Converts a UI decimal token amount to a floored base-unit integer string without
 * floating-point scientific-notation issues or upward rounding above balance
 * (e.g. 75.5 USDC @ 6 dec -> "75500000", 1.33333367 @ 6 dec -> "1333333").
 */
export function uiAmountToRawString(amountUi: number, decimals: number): string {
  if (!Number.isFinite(amountUi) || amountUi <= 0) return "0";
  const safeDec = Math.min(18, Math.max(0, Math.round(decimals)));
  // Render with extra guard precision so IEEE-754 representation artifacts (e.g. 0.29 -> 0.28999999999999998)
  // round cleanly at the guard digit, then strictly TRUNCATE (floor) at `safeDec` so Max never exceeds balance.
  const guardDec = Math.min(20, safeDec + 4);
  const rawStr = amountUi.toFixed(guardDec);
  if (/e/i.test(rawStr)) {
    const scaled = Math.floor(amountUi * 10 ** safeDec);
    return Number.isFinite(scaled) && scaled > 0 ? BigInt(scaled).toString() : "0";
  }
  const [intPartRaw, fracPartRaw = ""] = rawStr.split(".");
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
