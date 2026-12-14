"use client";

import { useQuery } from "@tanstack/react-query";
import { matchesExactIn, type SwapIntent } from "@/lib/swap-intent";
import type { JupiterLiveQuote } from "@/lib/solana-onchain";
import { ENTRY_QUOTE_MAX_AGE_MS } from "@/lib/ticket-quote";
import { readExitQuote } from "@/lib/round-trip-quotes";

export function useExitQuote(
  entry: JupiterLiveQuote | null,
  intent: SwapIntent,
  quoteDecimals: number,
  observedAt: number | null,
) {
  const enabled = !!entry && entry.source === "jupiter-live" &&
    matchesExactIn(entry, intent) && entry.outputDecimals !== null;
  const result = useQuery<Awaited<ReturnType<typeof readExitQuote>>>({
    queryKey: ["sell-back", intent.inputMint, intent.outputMint, intent.amountRaw,
      intent.slippageBps, entry?.outAmount, entry?.outputDecimals, observedAt],
    enabled,
    retry: false,
    refetchOnWindowFocus: false,
    staleTime: query => Math.max(0, (query.state.data?.observedAt ?? 0)
      + ENTRY_QUOTE_MAX_AGE_MS - query.state.dataUpdatedAt),
    gcTime: 30_000,
    queryFn: ({ signal }) => entry ? readExitQuote(entry, intent, quoteDecimals, signal) : null,
  });
  return {
    value: enabled && !result.isStale && !result.isError ? result.data ?? null : null,
    loading: enabled && result.isFetching,
  };
}

export type ExitQuote = ReturnType<typeof useExitQuote>;
