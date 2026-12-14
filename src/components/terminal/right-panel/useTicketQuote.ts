"use client";

import { useEffect, useEffectEvent, useState } from "react";
import { toast } from "sonner";
import { useLanguage } from "@/lib/i18n";
import type { JupiterLiveQuote } from "@/lib/solana-onchain";
import { quoteIsCurrent, readTicketQuote } from "@/lib/ticket-quote";

const REFRESH_SECONDS = 15;
const DEBOUNCE_MS = 240;
type Receipt = { key: string } & (
  | { quote: JupiterLiveQuote; observedAt: number; error?: never }
  | { error: string; quote?: never; observedAt?: never }
);

// A change of pool, mints, amount, decimals or tolerance invalidates all three
// views (quote, error, loading). A pool price update can refresh the same order.
export function useTicketQuote(key: string | null, query: string, paused = false) {
  const { t } = useLanguage();
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [fetching, setFetching] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const showFailure = useEffectEvent((message: string) => {
    toast.error(t("Lỗi lấy báo giá Jupiter", "Jupiter quote failed"), { description: message });
  });

  useEffect(() => {
    if (!key || paused) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setFetching(key);
      try {
        const quote = await readTicketQuote(query, controller.signal);
        if (!controller.signal.aborted) setReceipt({ key, quote, observedAt: quote.observedAt });
      } catch (error) {
        if (controller.signal.aborted) return;
        const message = error instanceof Error ? error.message : "Jupiter quote unavailable";
        setReceipt({ key, error: message });
        if (revision > 0) showFailure(message);
      } finally {
        if (!controller.signal.aborted) setFetching(null);
      }
    }, DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [key, query, revision, paused]);

  const current = receipt?.key === key ? receipt : null;
  return {
    jupiterQuote: current?.quote ?? null,
    lastFetchedAt: current?.observedAt ?? null,
    jupiterError: current?.error ?? null,
    isQuoteFetching: !!key && !paused && fetching === key,
    refresh: () => setRevision(v => v + 1),
    expire: () => setReceipt(previous => previous === current ? null : previous),
  };
}

// The executor owns the pause while preparing a swap. Do not invalidate its
// in-flight receipt or extend its separate submission deadline.
export function useQuoteRefresh(key: string | null, paused: boolean, ticket: ReturnType<typeof useTicketQuote>) {
  const [seconds, setSeconds] = useState(REFRESH_SECONDS);
  const observedAt = ticket.lastFetchedAt;
  const refresh = useEffectEvent(ticket.refresh);
  const expire = useEffectEvent(ticket.expire);

  useEffect(() => {
    if (!key || paused) return;
    const interval = REFRESH_SECONDS * 1000;
    let deadline = (observedAt ?? Date.now()) + interval;
    const tick = () => {
      if (document.hidden) return;
      const now = Date.now();
      if (observedAt !== null && !quoteIsCurrent(observedAt, now)) expire();
      if (now >= deadline || deadline - now > interval) {
        deadline = now + interval;
        refresh();
      }
      setSeconds(Math.ceil((deadline - now) / 1000));
    };
    const initial = window.setTimeout(tick, 0);
    const timer = window.setInterval(tick, 1000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearTimeout(initial);
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [key, paused, observedAt]);

  return seconds;
}
