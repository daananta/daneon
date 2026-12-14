"use client";

import { useEffect } from "react";
import { isAwaitingStatus, needsReconciliation, readSwapStatus } from "@/lib/swap-confirmation";
import { useWorkbenchStore } from "@/store/workbenchStore";

// The signer polls immediately. Resume reads after a timeout, reload or a
// reconnect. This path has no wallet provider and can never submit a swap.
export function usePendingSwaps(address: string | null) {
  // Keep the selector independent of the clock and the currently displayed trading mode.
  const enabled = useWorkbenchStore(s => s.hydrated && s.liveTrades.some(t => t.walletAddress === address &&
    (isAwaitingStatus(t) || t.confirmationStatus === "confirmed" || t.confirmationStatus === "expired" ||
      (t.confirmationStatus === "finalized" && !t.receipt && !t.messageMismatch))));
  useEffect(() => {
    if (!enabled || !address) return;
    let cursor = 0;
    let busy = false;
    let timer: number | undefined;
    const controller = new AbortController();
    const candidates = (now: number) => useWorkbenchStore.getState().liveTrades.filter(t => {
      const age = now - Date.parse(t.timestamp);
      return t.walletAddress === address && age >= 0 && age < 24 * 60 * 60_000 && needsReconciliation(t, now);
    });
    const stopTimer = () => {
      window.clearInterval(timer);
      timer = undefined;
    };
    const refresh = async () => {
      if (controller.signal.aborted) return;
      const now = Date.now();
      const trades = candidates(now);
      if (!trades.length) return stopTimer();
      if (timer === undefined) timer = window.setInterval(refresh, 12_000);
      if (busy || document.hidden) return;
      const pending = trades.filter(t => !isAwaitingStatus(t) || now - Date.parse(t.timestamp) >= 35_000);
      if (!pending.length) return;
      const trade = pending[cursor++ % pending.length];
      busy = true;
      try {
        const next = await readSwapStatus(trade, AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]));
        if (!next || controller.signal.aborted) return;
        const store = useWorkbenchStore.getState();
        if (!store.liveTrades.some(t => t.signature === trade.signature && t.walletAddress === address)) return;
        store.recordLiveTrade(next);
        if (!isAwaitingStatus(next)) store.requestWalletRefresh();
      } catch {
        // Missing RPC evidence leaves the existing signature pending.
      } finally {
        busy = false;
      }
    };
    // An aged-out submission can keep the boolean true when a new one arrives.
    const unsubscribe = useWorkbenchStore.subscribe((state, previous) => {
      if (state.liveTrades === previous.liveTrades) return;
      if (timer === undefined) void refresh();
      else if (!candidates(Date.now()).length) stopTimer();
    });
    void refresh();
    document.addEventListener("visibilitychange", refresh);
    return () => {
      controller.abort();
      unsubscribe();
      stopTimer();
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [address, enabled]);
}
