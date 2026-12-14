import { comparisonSizes } from "./order-size-comparison";
import type { JupiterLiveQuote } from "./solana-onchain";
import { isLiveTicketQuote, observedQuote, quoteIsCurrent } from "./ticket-quote";
import { roundTrip, type SwapIntent } from "./swap-intent";

export interface ComparisonRequest {
  intent: SwapIntent;
  quoteDecimals: number;
  baseDecimals: number;
  minimumRaw: string;
}

class QuoteRateLimit extends Error {
  constructor(readonly retryAt: number) {
    super("Quote rate limit");
  }
}

function validDecimals(decimals: number | null): decimals is number {
  return decimals !== null && Number.isInteger(decimals) && decimals >= 0 && decimals <= 18;
}

async function readExactQuote(
  intent: SwapIntent, inputDecimals: number, outputDecimals: number, signal: AbortSignal,
): Promise<(JupiterLiveQuote & { priceImpactPct: number }) | null> {
  const qs = new URLSearchParams({
    inputMint: intent.inputMint, outputMint: intent.outputMint, amountRaw: intent.amountRaw,
    slippageBps: String(intent.slippageBps), inputDecimals: String(inputDecimals),
    outputDecimals: String(outputDecimals),
  });
  const response = await fetch(`/api/jupiter-quote?${qs}`, { signal, cache: "no-store" });
  if (response.status === 429) {
    const seconds = Number(response.headers.get("Retry-After"));
    throw new QuoteRateLimit(Date.now() + (Number.isInteger(seconds) && seconds > 0 ? seconds : 60) * 1000);
  }
  if (!response.ok) throw new Error(`Quote unavailable (${response.status})`);
  const { quote, fetchedAt } = await response.json() as { quote?: JupiterLiveQuote; fetchedAt?: string };
  signal.throwIfAborted();
  if (!quote || !isLiveTicketQuote(quote, intent) || quote.inputDecimals !== inputDecimals ||
      quote.outputDecimals !== outputDecimals) return null;
  return observedQuote(quote, fetchedAt);
}

/** The reverse leg must sell exactly what this entry would return, including dust. */
export async function readExitQuote(
  entry: JupiterLiveQuote, intent: SwapIntent, quoteDecimals: number, signal: AbortSignal,
) {
  if (!quoteIsCurrent(entry.observedAt, Date.now()) || !isLiveTicketQuote(entry, intent) ||
      entry.inputDecimals !== quoteDecimals ||
      !validDecimals(entry.outputDecimals) || !validDecimals(quoteDecimals)) return null;
  const exit = await readExactQuote({
    inputMint: intent.outputMint, outputMint: intent.inputMint,
    amountRaw: entry.outAmount, slippageBps: intent.slippageBps,
  }, entry.outputDecimals, quoteDecimals, signal);
  if (!exit || !quoteIsCurrent(entry.observedAt, Date.now())) return null;
  const trip = roundTrip(entry, exit, intent);
  return trip && {
    ...trip, observedAt: Math.min(entry.observedAt!, exit.observedAt!), decimals: quoteDecimals, slot: exit.contextSlot, exitImpactPct: exit.priceImpactPct,
    routePlan: exit.routePlan,
  };
}

/** A single bounded snapshot. Each size has its own routes and may fail independently. */
export async function compareOrderSizes(request: ComparisonRequest, parent: AbortSignal) {
  const { intent, quoteDecimals, baseDecimals, minimumRaw } = request;
  const sizes = comparisonSizes(intent.amountRaw, minimumRaw);
  if (sizes.length < 2 || !validDecimals(quoteDecimals) || !validDecimals(baseDecimals) ||
      !intent.inputMint || !intent.outputMint || intent.inputMint === intent.outputMint ||
      !Number.isInteger(intent.slippageBps) || intent.slippageBps < 1 || intent.slippageBps > 5000) {
    throw new Error("Invalid size comparison");
  }
  parent.throwIfAborted();
  const startedAt = Date.now();
  const signal = AbortSignal.any([parent, AbortSignal.timeout(15_000)]);
  let rateLimitedUntil = 0;
  const rows = await Promise.all(sizes.map(async amountRaw => {
    const buy = { ...intent, amountRaw };
    let entry: Awaited<ReturnType<typeof readExactQuote>> = null;
    let exit: Awaited<ReturnType<typeof readExitQuote>> = null;
    try {
      entry = await readExactQuote(buy, quoteDecimals, baseDecimals, signal);
      if (entry && !rateLimitedUntil && !signal.aborted) {
        exit = await readExitQuote(entry, buy, quoteDecimals, signal);
      }
    } catch (error) {
      parent.throwIfAborted();
      if (error instanceof QuoteRateLimit) rateLimitedUntil = Math.max(rateLimitedUntil, error.retryAt);
      // Network failures and malformed responses leave the missing leg unpriced.
    }
    return { amountRaw, entry, exit };
  }));
  parent.throwIfAborted();
  const oldest = rows.reduce((at, row) => Math.min(at, row.entry?.observedAt ?? at, row.exit?.observedAt ?? at), startedAt);
  return { rows, startedAt: oldest, rateLimitedUntil, timedOut: signal.aborted };
}

export type ComparisonRow = Awaited<ReturnType<typeof compareOrderSizes>>["rows"][number];
