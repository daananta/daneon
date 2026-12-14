import { comparisonIsCurrent } from "../order-size-comparison";
import { matchesExactIn, positiveAtoms, type SwapIntent } from "../swap-intent";

type RecordedLeg = {
  fetchedAt: string;
  inputMint: string;
  outputMint: string;
  inAmount: string;
  outAmount: string;
  contextSlot: number;
  routePlan: { inputMint: string; outputMint: string; ammKey: string; inAmount?: string; outAmount?: string; percent?: number }[];
};

// Both published cases are unsplit, single-path routes. Only the later extract
// includes hop amounts. Do not infer those amounts from percentages in the other.
function pathMatches(q: RecordedLeg, amounts: boolean) {
  if (!Number.isSafeInteger(q.contextSlot) || q.contextSlot <= 0) return false;
  let mint = q.inputMint;
  let atoms = q.inAmount;
  for (const hop of q.routePlan) {
    if (!hop?.ammKey || hop.inputMint !== mint || !hop.outputMint || hop.inputMint === hop.outputMint) return false;
    if (amounts) {
      if (hop.inAmount !== atoms || !positiveAtoms(hop.outAmount)) return false;
      atoms = hop.outAmount;
    } else if (hop.percent !== 100) return false;
    mint = hop.outputMint;
  }
  return mint === q.outputMint && (!amounts || atoms === q.outAmount);
}

export function recordedPair(entry: RecordedLeg, exit: RecordedLeg, intent: SwapIntent, asOf: number, amounts: boolean) {
  const start = Date.parse(entry.fetchedAt);
  const end = Date.parse(exit.fetchedAt);
  return start <= end && end <= asOf && comparisonIsCurrent(start, asOf) &&
    matchesExactIn(entry, intent) && matchesExactIn(exit, {
      inputMint: intent.outputMint, outputMint: intent.inputMint, amountRaw: entry.outAmount, slippageBps: intent.slippageBps,
    }) && pathMatches(entry, amounts) && pathMatches(exit, amounts);
}
