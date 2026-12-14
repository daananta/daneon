"use client";

import { useEffect } from "react";
import { isAwaitingStatus, needsReconciliation, readSwapStatus } from "@/lib/swap-confirmation";
import { useWorkbenchStore } from "@/store/workbenchStore";

// The signer polls immediately. Resume reads after a timeout, reload or a
// reconnect. This path has no wallet provider and can never submit a swap.
export function usePendingSwaps(address: string | null) {
  const enabled = useWorkbenchStore(s => s.hydrated && s.tradingMode === "real" && !!address &&
    s.liveTrades.some(t => t.walletAddress === address && needsReconciliation(t, Date.now())));
  useEffect(() => {
    if (!enabled || !address) return;
    let cursor = 0;
    let busy = false;
    const controller = new AbortController();
    const refresh = async () => {
      if (busy || document.hidden || controller.signal.aborted) return;
      const now = Date.now();
      const pending = useWorkbenchStore.getState().liveTrades.filter(t =>
        t.walletAddress === address && needsReconciliation(t, now) &&
        (!isAwaitingStatus(t) || now - Date.parse(t.timestamp) >= 35_000));
      if (!pending.length) return;
      const trade = pending[cursor++ % pending.length];
      busy = true;
      try {
        const next = await readSwapStatus(trade, AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]));
        if (!next || controller.signal.aborted) return;
        const store = useWorkbenchStore.getState();
        if (store.tradingMode !== "real" ||
            !store.liveTrades.some(t => t.signature === trade.signature && t.walletAddress === address)) return;
        store.recordLiveTrade(next);
        if (!isAwaitingStatus(next)) store.requestWalletRefresh();
      } catch {
        // Missing RPC evidence leaves the existing signature pending.
      } finally {
        busy = false;
      }
    };
    void refresh();
    const timer = window.setInterval(refresh, 12_000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [address, enabled]);
}
