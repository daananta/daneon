import type { JupiterLiveQuote } from "./solana-onchain";

const U64_MAX = BigInt("18446744073709551615");
export function positiveAtoms(value: unknown): value is string {
  return typeof value === "string" && /^[1-9]\d{0,19}$/.test(value) && BigInt(value) <= U64_MAX;
}

// Reserve a short wallet interaction window. A block height is not a slot.
export function hasSigningWindow(lastValid: unknown, current: unknown) {
  return typeof lastValid === "number" && Number.isSafeInteger(lastValid) &&
    typeof current === "number" && Number.isSafeInteger(current) && current > 0 &&
    lastValid - current >= 15;
}

// A wallet returns only a signature. Retain a digest of the reviewed message,
// never a signed transaction, for comparison against getTransaction.
export async function swapMessageHash(bytes: Uint8Array) {
  const hash = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join("");
}

export type SwapIntent = {
  inputMint: string;
  outputMint: string;
  amountRaw: string;
  slippageBps: number;
};

type ExactQuote = {
  inputMint?: string;
  outputMint?: string;
  inAmount?: string;
  outAmount?: string;
  otherAmountThreshold?: string | null;
  slippageBps?: number;
  swapMode?: string;
  routePlan?: unknown[];
};

// Never compare token amounts in float space. A refreshed route may improve,
// but must keep the user's original floor, even by a single token atom.
export function honorsMinimum(out: unknown, minimum: unknown, bps: number, floor?: string) {
  if (!positiveAtoms(out) || !positiveAtoms(minimum) ||
      !Number.isInteger(bps) || bps < 1 || bps > 5000) return false;
  const min = BigInt(minimum);
  return min <= BigInt(out) &&
    min >= BigInt(out) * BigInt(10000 - bps) / BigInt(10000) &&
    (floor === undefined || (positiveAtoms(floor) && min >= BigInt(floor)));
}

export function matchesExactIn(q: ExactQuote, intent: SwapIntent, floor?: string) {
  return intent.inputMint !== intent.outputMint &&
    q.inputMint === intent.inputMint && q.outputMint === intent.outputMint &&
    positiveAtoms(q.inAmount) && q.inAmount === intent.amountRaw &&
    (q.swapMode === undefined || q.swapMode === "ExactIn") &&
    q.slippageBps === intent.slippageBps &&
    Array.isArray(q.routePlan) && q.routePlan.length > 0 &&
    honorsMinimum(q.outAmount, q.otherAmountThreshold, intent.slippageBps, floor);
}

export function roundTrip(entry: JupiterLiveQuote, exit: JupiterLiveQuote, intent: SwapIntent) {
  if (entry.source !== "jupiter-live" || exit.source !== "jupiter-live" ||
      !matchesExactIn(entry, intent) || !matchesExactIn(exit, {
        inputMint: intent.outputMint, outputMint: intent.inputMint,
        amountRaw: entry.outAmount, slippageBps: intent.slippageBps,
      })) return null;
  const start = BigInt(entry.inAmount);
  const returned = BigInt(exit.outAmount);
  return {
    returnedRaw: exit.outAmount,
    deltaRaw: String(returned - start),
    changePct: Number(returned - start) / Number(start) * 100,
  };
}
