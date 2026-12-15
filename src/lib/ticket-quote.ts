import Decimal from "decimal.js";
import { parseServerClock, resolveServerTimestamp } from "./clock-skew";
import { USDC_MINT } from "./solana-assets";
import type { JupiterLiveQuote, JupiterLiveQuoteBundle } from "./solana-onchain";
import { matchesExactIn, type SwapIntent } from "./swap-intent";

// Applies before a user starts a swap. An in-progress submission has its own checks.
export const ENTRY_QUOTE_MAX_AGE_MS = 20_000;

export function quoteIsCurrent(observedAt: number | null | undefined, now: number, maxAge = ENTRY_QUOTE_MAX_AGE_MS) {
  return observedAt != null && observedAt > 0 && now >= observedAt && now - observedAt <= maxAge;
}

export function observedQuote<Q extends JupiterLiveQuote>(quote: Q, fetchedAt: unknown) {
  const receivedAt = Date.now();
  const observedAt = typeof fetchedAt === "string" ? Date.parse(fetchedAt) : NaN;
  if (!quoteIsCurrent(observedAt, receivedAt) ||
      quote.observedAt !== observedAt) {
    throw new Error("Stale or inconsistent quote timestamp");
  }
  return { ...quote, observedAt, receivedAt };
}

export function ticketParams(
  intent: SwapIntent, inputDecimals: number | null, outputDecimals: number | null,
  reserveUsd: number, feeBps: number | null,
) {
  const params = new URLSearchParams({
    inputMint: intent.inputMint, outputMint: intent.outputMint, amountRaw: intent.amountRaw,
    slippageBps: String(intent.slippageBps), poolReserveUsd: String(reserveUsd),
  });
  if (feeBps !== null) params.set("feeBps", String(feeBps));
  // Unknown decimals must be resolved on the server. Zero is a valid scale.
  if (inputDecimals !== null) params.set("inputDecimals", String(inputDecimals));
  if (outputDecimals !== null) params.set("outputDecimals", String(outputDecimals));
  return params.toString();
}

/** The same shape is used by the ticket, reverse quotes and size comparison. */
export function isLiveTicketQuote(quote: JupiterLiveQuote, intent: SwapIntent): quote is JupiterLiveQuote & { priceImpactPct: number } {
  return quote.network === "solana" && quote.source === "jupiter-live" && matchesExactIn(quote, intent) &&
    quote.inputDecimals != null && Number.isInteger(quote.inputDecimals) && quote.inputDecimals >= 0 && quote.inputDecimals <= 18 &&
    quote.outputDecimals != null && Number.isInteger(quote.outputDecimals) && quote.outputDecimals >= 0 && quote.outputDecimals <= 18 &&
    quote.priceImpactPct != null && Number.isFinite(quote.priceImpactPct) && quote.priceImpactPct >= 0 && quote.priceImpactPct <= 100 &&
    quote.routePlan.every(hop => typeof hop?.dexLabel === "string" && typeof hop.ammKey === "string" &&
      typeof hop.inputMint === "string" && typeof hop.outputMint === "string" && Number.isFinite(hop.percent)) &&
    (quote.dexLabels == null || (Array.isArray(quote.dexLabels) && quote.dexLabels.every(l => typeof l === "string")));
}

/** The planner quotes USDC quantities, even when the separate USD valuation is off peg. */
export function plannerBuyQuote(bundle: JupiterLiveQuoteBundle | null | undefined,
  outputMint: string, usdc: number, now = Date.now()) {
  if (!bundle?.quote || !Number.isFinite(usdc) || usdc <= 0) return null;
  const q = bundle.quote;
  const normalizedUsdc = new Decimal(usdc).toDecimalPlaces(6, Decimal.ROUND_HALF_UP).toNumber();
  const atoms = new Decimal(normalizedUsdc).mul(1e6).toNumber();
  if (!Number.isSafeInteger(atoms) || atoms <= 0 ||
      q.network !== "solana" || q.inputDecimals !== 6 || q.outputDecimals == null ||
      !Number.isInteger(q.outputDecimals) || q.outputDecimals < 0 || q.outputDecimals > 18 ||
      q.observedAt !== Date.parse(bundle.fetchedAt) || !quoteIsCurrent(q.observedAt, now, 29_999) ||
      q.priceImpactPct == null || q.priceImpactPct !== q.jupiterPriceImpactPct ||
      !isLiveTicketQuote(q, { inputMint: USDC_MINT, outputMint, amountRaw: String(atoms), slippageBps: 50 })) return null;
  return { ...q, jupiterPriceImpactPct: q.priceImpactPct };
}

export async function readTicketQuote(query: string, signal: AbortSignal) {
  const response = await fetch("/api/jupiter-quote?" + query, { signal, cache: "no-store" });
  const data: { quote?: JupiterLiveQuote; error?: string; fetchedAt?: string; serverNowMs?: number } | null = await response.json();
  signal.throwIfAborted();
  const quote = data?.quote;
  if (!response.ok || !quote) throw new Error(data?.error || "Jupiter quote unavailable");
  const params = new URLSearchParams(query);
  const intent = {
    inputMint: params.get("inputMint") ?? "", outputMint: params.get("outputMint") ?? "",
    amountRaw: params.get("amountRaw") ?? "", slippageBps: Number(params.get("slippageBps")),
  };
  const decimals = quote.outputDecimals;
  const inputDecimals = quote.inputDecimals;
  const matches = quote.network === "solana" && quote.inputMint === intent.inputMint && quote.outputMint === intent.outputMint &&
    quote.inAmount === intent.amountRaw && quote.slippageBps === intent.slippageBps &&
    inputDecimals !== undefined && Number.isInteger(inputDecimals) && inputDecimals >= 0 && inputDecimals <= 18 &&
    decimals !== null && Number.isInteger(decimals) && decimals >= 0 && decimals <= 18 &&
    (!params.has("inputDecimals") || quote.inputDecimals === Number(params.get("inputDecimals"))) &&
    (!params.has("outputDecimals") || decimals === Number(params.get("outputDecimals")));
  const noRoute = quote.source === "amm-fallback" && quote.outAmount === "0" &&
    Array.isArray(quote.routePlan) && quote.routePlan.length === 0;
  if (!matches || (!noRoute && !isLiveTicketQuote(quote, intent))) throw new Error("Unexpected Jupiter quote for this order");
  // Validate the two server timestamps on the server clock BEFORE translating into client time.
  const rawFetchedMs = typeof data?.fetchedAt === "string" ? Date.parse(data.fetchedAt) : NaN;
  if (!Number.isFinite(rawFetchedMs) || quote.observedAt !== rawFetchedMs) {
    throw new Error("Stale or inconsistent quote timestamp");
  }
  const clock = parseServerClock(response, data?.serverNowMs);
  const resolved = resolveServerTimestamp(quote.observedAt, clock, Date.now(), {
    allowFastClient: true,
    maxAgeMs: ENTRY_QUOTE_MAX_AGE_MS,
    requireAnchor: true,
  });
  if (!resolved.ok) {
    throw new Error("Stale or inconsistent quote timestamp");
  }
  return observedQuote({ ...quote, observedAt: resolved.observedAt }, new Date(resolved.observedAt).toISOString());
}
