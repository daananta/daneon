"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { matchesExactIn, type SwapIntent } from "@/lib/swap-intent";
import type { JupiterLiveQuote } from "@/lib/solana-onchain";
import { ENTRY_QUOTE_MAX_AGE_MS } from "@/lib/ticket-quote";
import { readExitQuote } from "@/lib/round-trip-quotes";

export function useExitQuote(
  entry: JupiterLiveQuote | null,
  intent: SwapIntent,
  quoteDecimals: number,
  observedAt: number | null,
  paused = false,
) {
  const enabled = !!entry && entry.source === "jupiter-live" &&
    matchesExactIn(entry, intent) && entry.outputDecimals !== null;
  const queryKey = ["sell-back", intent.inputMint, intent.outputMint, intent.amountRaw,
    intent.slippageBps, entry?.outAmount, entry?.outputDecimals, observedAt, quoteDecimals];
  const result = useQuery<Awaited<ReturnType<typeof readExitQuote>>>({
    queryKey,
    enabled: enabled && !paused,
    retry: false,
    refetchOnWindowFocus: false,
    refetchInterval: paused ? false : undefined,
    staleTime: paused ? Infinity : query => Math.max(0, (query.state.data?.observedAt ?? 0)
      + ENTRY_QUOTE_MAX_AGE_MS - query.state.dataUpdatedAt),
    gcTime: 30_000,
    queryFn: ({ signal }) => entry ? readExitQuote(entry, intent, quoteDecimals, signal) : null,
  });
  // Keep only the reviewed reverse leg for this exact ticket while its executor
  // owns the submission deadline. Never carry it into another amount or mint.
  const scope = JSON.stringify(queryKey);
  const value = enabled && !result.isError && (paused || !result.isStale) ? result.data ?? null : null;
  const [last, setLast] = useState<{ scope: string; value: NonNullable<typeof value> } | null>(null);
  if (!paused && value) {
    if (last?.scope !== scope || last.value !== value) setLast({ scope, value });
  } else if (last && (!enabled || last.scope !== scope || !paused)) {
    setLast(null);
  }
  return {
    value: enabled && paused && last?.scope === scope ? last.value : value,
    loading: enabled && result.isFetching,
  };
}

export type ExitQuote = ReturnType<typeof useExitQuote>;
