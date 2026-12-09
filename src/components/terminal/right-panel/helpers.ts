import type { JupiterSimulateResponse } from "@/lib/jupiter-simulate";
import {
  KNOWN_MINT_DECIMALS,
  SOL_MINT,
  USDC_MINT,
  type JupiterLiveQuote,
  type SolanaMintOnChainIntel,
} from "@/lib/solana-onchain";
import { sanitizeDecimalInput } from "@/lib/swap-utils";
import type { TokenSafetyIntel } from "@/lib/types";

export { KNOWN_MINT_DECIMALS, SOL_MINT, USDC_MINT };

export const SWAP_PRESETS = [100, 1000, 2000, 5000] as const;
export const SOL_SWAP_PRESETS = [0.5, 1, 5, 10] as const;
export const PAPER_BUY_PRESETS = [100, 200, 500] as const;
export const SELL_PCT_PRESETS = [25, 50, 75, 100] as const;
export const QUOTE_REFRESH_INTERVAL_SEC = 15;
export const MIN_DEMO_BUY_USD = 1;
export const MIN_DEMO_SELL_USD = 0.01;

export interface SolanaIntelPayload {
  coingecko?: TokenSafetyIntel | null;
  onChain?: SolanaMintOnChainIntel | null;
  riskScore?: number;
  verdict?: string;
}

export interface JupiterQuotePayload {
  quote?: JupiterLiveQuote | null;
  error?: string;
}

export interface SwapStatusNotice {
  kind: "success" | "error";
  message: string;
  signature?: string;
}

/**
 * Preserves a leading minus sign so both pasted ("-50") and keystroke-by-keystroke ("-", "5", "0")
 * negative inputs remain visibly rejected (parsePositiveDecimal -> 0 + inline error, CTA disabled)
 * instead of silently stripping "-" and turning "-50" into "+50".
 */
export function sanitizePositiveSwapInput(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith("-")) {
    const rest = trimmed.slice(1);
    return `-${sanitizeDecimalInput(rest)}`;
  }
  return sanitizeDecimalInput(raw);
}

export function rawAmountToUi(rawAmount: string, decimals: number): number {
  const safeDec = Math.min(18, Math.max(0, Math.round(decimals)));
  if (!/^\d+$/.test(rawAmount)) {
    const parsed = Number(rawAmount);
    return Number.isFinite(parsed) ? parsed / 10 ** safeDec : 0;
  }
  if (safeDec === 0) return Number(rawAmount);
  const padded = rawAmount.padStart(safeDec + 1, "0");
  const intPart = padded.slice(0, padded.length - safeDec);
  const fracPart = padded.slice(padded.length - safeDec);
  const num = Number(`${intPart}.${fracPart}`);
  return Number.isFinite(num) ? num : 0;
}

/**
 * Formats a token quantity for an input box by strictly TRUNCATING (flooring) at
 * `maxDecimals` (up to 8) so clicking "Max" never rounds UP above wallet balance
 * and never drops small residual dust on 8-decimal tokens like cbBTC.
 */
export function formatEditableQuantity(amount: number, maxDecimals = 8): string {
  if (!Number.isFinite(amount) || amount <= 0) return "";
  const safeDec = Math.min(8, Math.max(0, Math.round(maxDecimals)));
  const guardDec = Math.min(18, safeDec + 4);
  const raw = amount.toFixed(guardDec);
  if (/e/i.test(raw)) {
    return amount.toFixed(safeDec).replace(/\.?0+$/, "");
  }
  const [intPart, fracRaw = ""] = raw.split(".");
  if (safeDec === 0) return intPart;
  const fracPart = fracRaw.slice(0, safeDec).replace(/0+$/, "");
  return fracPart.length > 0 ? `${intPart}.${fracPart}` : intPart;
}

export function formatSwapOutputAmount(amount: number, isUsdc: boolean): string {
  if (!Number.isFinite(amount) || amount <= 0) return "0";
  if (isUsdc) {
    if (amount < 0.01) {
      return amount.toLocaleString("en-US", {
        minimumFractionDigits: 4,
        maximumFractionDigits: 4,
      });
    }
    return amount.toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  }
  if (amount < 0.0001) {
    // Preserve significant digits for micro SOL-paired rates (e.g. BONK/SOL = 1e-7) & small cbBTC amounts
    const exp = amount.toExponential(3);
    const [mantissaRaw, expRaw] = exp.split("e-");
    const zeros = expRaw ? Math.max(0, Number(expRaw) - 1) : 0;
    const sig = (mantissaRaw ?? "").replace(".", "").replace(/0+$/, "") || "0";
    if (zeros >= 4 && zeros <= 12) {
      const sub = ["₀", "₁", "₂", "₃", "₄", "₅", "₆", "₇", "₈", "₉"];
      const subStr = String(zeros)
        .split("")
        .map((ch) => sub[Number(ch)] ?? ch)
        .join("");
      return `0.0${subStr}${sig.slice(0, 4)}`;
    }
    return amount.toPrecision(4).replace(/\.?0+$/, "");
  }
  const maxDigits = amount >= 1000 ? 2 : amount >= 1 ? 4 : amount >= 0.01 ? 6 : 8;
  return amount.toLocaleString("en-US", {
    maximumFractionDigits: maxDigits,
  });
}

export function shortAddr(addr?: string | null): string {
  if (!addr) return "—";
  if (addr.length <= 10) return addr;
  return `${addr.slice(0, 4)}…${addr.slice(-4)}`;
}

export function formatCompactSupply(val?: number | null): string {
  if (val === null || val === undefined || !Number.isFinite(val) || val <= 0) {
    return "—";
  }
  if (val >= 1_000_000_000_000) return `${(val / 1_000_000_000_000).toFixed(2)}T`;
  if (val >= 1_000_000_000) return `${(val / 1_000_000_000).toFixed(2)}B`;
  if (val >= 1_000_000) return `${(val / 1_000_000).toFixed(2)}M`;
  if (val >= 1_000) return `${(val / 1_000).toFixed(1)}K`;
  return val.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

export function formatUtcShortDate(
  iso?: string | null,
  locale: "vi" | "en" = "en",
): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  if (locale === "vi") {
    const day = String(d.getUTCDate()).padStart(2, "0");
    const month = String(d.getUTCMonth() + 1).padStart(2, "0");
    const year = d.getUTCFullYear();
    return `${day}/${month}/${year}`;
  }
  return d.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

export function normalizeSimulateReceipt(
  data: Partial<JupiterSimulateResponse> & { error?: string },
  overrides?: {
    simulationMode?: "connected-wallet" | "public-dry-run";
    fallbackSigner?: string;
    fallbackAmountRaw?: string;
    isDownscaledDryRun?: boolean;
  },
): JupiterSimulateResponse {
  const mode =
    overrides?.simulationMode ??
    (data.simulationMode === "connected-wallet"
      ? "connected-wallet"
      : "public-dry-run");
  return {
    ok: Boolean(data.ok),
    rpcErr: data.rpcErr ?? null,
    errSummary: data.errSummary ?? data.error ?? null,
    slot: typeof data.slot === "number" ? data.slot : null,
    unitsConsumed:
      typeof data.unitsConsumed === "number" ? data.unitsConsumed : null,
    logs: Array.isArray(data.logs) ? data.logs : [],
    programsInvoked: Array.isArray(data.programsInvoked)
      ? data.programsInvoked
      : [],
    outAmount: typeof data.outAmount === "string" ? data.outAmount : null,
    priceImpactPct:
      typeof data.priceImpactPct === "number" ? data.priceImpactPct : null,
    routeLabels: Array.isArray(data.routeLabels) ? data.routeLabels : [],
    simulationMode: mode,
    simulatedSigner: data.simulatedSigner ?? overrides?.fallbackSigner ?? "",
    simulatedAmountRaw: data.simulatedAmountRaw ?? overrides?.fallbackAmountRaw,
    isDownscaledDryRun:
      overrides?.isDownscaledDryRun ?? Boolean(data.isDownscaledDryRun),
    signerBalanceLimited: Boolean(data.signerBalanceLimited),
    rpcEndpointLabel: data.rpcEndpointLabel ?? "solana-rpc",
    latencyMs: typeof data.latencyMs === "number" ? data.latencyMs : 0,
  };
}

const TRANSIENT_EXECUTION_ERROR_RE =
  /this operation was aborted|the operation was aborted|aborterror|timed?\s*out|timeout|upstream timed out|http\s*(?:502|503|504)|bad gateway|gateway timeout|failed to fetch|networkerror|load failed|fetch failed|all solana mainnet rpc endpoints failed/i;

/**
 * Translates raw AbortError / upstream timeout / transient gateway failures into
 * clean trader-facing localized copy so raw browser strings like
 * "This operation was aborted" never leak into toasts or inline RPC cards.
 */
export function localizeExecutionError(
  rawMsg: string | null | undefined,
  isVi: boolean,
): string {
  const trimmed = typeof rawMsg === "string" ? rawMsg.trim() : "";
  if (!trimmed || TRANSIENT_EXECUTION_ERROR_RE.test(trimmed)) {
    return isVi
      ? "Mạng RPC Solana phản hồi chậm — vui lòng bấm thử lại"
      : "Solana RPC timed out — please retry";
  }
  return trimmed;
}
