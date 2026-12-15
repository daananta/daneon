"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import { toast } from "sonner";
import { useLanguage } from "@/lib/i18n";
import type { JupiterLiveQuote } from "@/lib/solana-onchain";
import { quoteIsCurrent, readTicketQuote } from "@/lib/ticket-quote";

const REFRESH_SECONDS = 15;
const MIN_REFRESH_GAP_MS = 4_000;
const DEBOUNCE_MS = 240;
type Receipt = { key: string } & (
  | { quote: JupiterLiveQuote; observedAt: number; receivedAt: number; error?: never }
  | { error: string; receivedAt: number; quote?: never; observedAt?: never }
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
        if (!controller.signal.aborted) {
          setReceipt({ key, quote, observedAt: quote.observedAt, receivedAt: quote.receivedAt });
        }
      } catch (error) {
        if (controller.signal.aborted) return;
        const message = error instanceof Error ? error.message : "Jupiter quote unavailable";
        setReceipt({ key, error: message, receivedAt: Date.now() });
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
    lastReceivedAt: current?.receivedAt ?? null,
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
  const receivedAt = ticket.lastReceivedAt;
  const isFetching = useEffectEvent(() => ticket.isQuoteFetching);
  const lastRefreshTriggerRef = useRef<number>(0);
  const refresh = useEffectEvent(ticket.refresh);
  const expire = useEffectEvent(ticket.expire);

  useEffect(() => {
    if (!key || paused) return;
    const interval = REFRESH_SECONDS * 1000;
    const startNow = Date.now();
    const earliestRefresh = Math.max(
      (receivedAt ?? startNow) + MIN_REFRESH_GAP_MS,
      lastRefreshTriggerRef.current + MIN_REFRESH_GAP_MS,
    );
    const rawDeadline = (observedAt ?? receivedAt ?? startNow) + interval;
    let deadline = Math.max(rawDeadline, earliestRefresh);
    if (deadline - startNow > interval) {
      deadline = Math.max(startNow + interval, earliestRefresh);
    }
    const tick = () => {
      if (document.hidden) return;
      const now = Date.now();
      if (observedAt !== null && !quoteIsCurrent(observedAt, now)) expire();
      const cooldownUntil = Math.max(
        (receivedAt ?? 0) + MIN_REFRESH_GAP_MS,
        lastRefreshTriggerRef.current + MIN_REFRESH_GAP_MS,
      );
      if (now >= deadline && now >= cooldownUntil && !isFetching()) {
        lastRefreshTriggerRef.current = now;
        deadline = now + interval;
        refresh();
      } else if (deadline - now > interval) {
        deadline = Math.max(now + interval, cooldownUntil);
      }
      setSeconds(Math.max(1, Math.ceil((deadline - now) / 1000)));
    };
    const initial = window.setTimeout(tick, 0);
    const timer = window.setInterval(tick, 1000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearTimeout(initial);
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [key, paused, observedAt, receivedAt]);

  return seconds;
}
