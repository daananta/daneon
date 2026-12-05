"use client";

import { useCallback, useSyncExternalStore } from "react";

export interface LiveMintTickState {
  priceUsd: number | null;
  updatedAt: number | null;
  source: string | null;
  error: string | null;
  direction?: "up" | "down" | "flat";
  prevPriceUsd?: number | null;
}

type TickListener = (state: LiveMintTickState) => void;

interface MintTickChannel {
  mint: string;
  state: LiveMintTickState;
  listeners: Set<TickListener>;
  timer: ReturnType<typeof setInterval> | null;
  inFlight: boolean;
  abortController: AbortController | null;
}

const POLL_INTERVAL_MS = 1_000;

export const EMPTY_TICK_STATE: LiveMintTickState = Object.freeze({
  priceUsd: null,
  updatedAt: null,
  source: null,
  error: null,
});

const channels = new Map<string, MintTickChannel>();
let visibilityHooked = false;

function isTabVisible(): boolean {
  if (typeof document === "undefined") return true;
  return document.visibilityState !== "hidden";
}

function notifyChannel(channel: MintTickChannel): void {
  for (const listener of channel.listeners) {
    listener(channel.state);
  }
}

async function pollChannel(channel: MintTickChannel): Promise<void> {
  if (channel.inFlight || channel.listeners.size === 0 || !isTabVisible()) return;
  channel.inFlight = true;
  const controller = new AbortController();
  channel.abortController = controller;

  try {
    const res = await fetch(
      `/api/terminal/tick?mint=${encodeURIComponent(channel.mint)}`,
      { cache: "no-store", signal: controller.signal },
    );
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const data = (await res.json()) as {
      priceUsd?: unknown;
      prevPriceUsd?: unknown;
      direction?: unknown;
      timestampMs?: unknown;
      source?: unknown;
    };

    const price =
      typeof data.priceUsd === "number" && Number.isFinite(data.priceUsd) && data.priceUsd > 0
        ? data.priceUsd
        : null;
    if (price === null) {
      throw new Error("Invalid tick payload");
    }

    const updatedAt =
      typeof data.timestampMs === "number" && Number.isFinite(data.timestampMs)
        ? data.timestampMs
        : Date.now();
    const source = typeof data.source === "string" && data.source.trim() ? data.source : null;
    const prevPriceUsd =
      typeof data.prevPriceUsd === "number" && Number.isFinite(data.prevPriceUsd)
        ? data.prevPriceUsd
        : channel.state.priceUsd;
    const direction =
      data.direction === "up" || data.direction === "down" || data.direction === "flat"
        ? data.direction
        : "flat";

    channel.state = {
      priceUsd: price,
      updatedAt,
      source,
      error: null,
      direction,
      prevPriceUsd,
    };
    notifyChannel(channel);
  } catch (err) {
    if (controller.signal.aborted) return;
    const message = err instanceof Error ? err.message : "Tick fetch failed";
    if (channel.state.error !== message) {
      channel.state = {
        ...channel.state,
        error: message,
      };
      notifyChannel(channel);
    }
  } finally {
    channel.inFlight = false;
    if (channel.abortController === controller) {
      channel.abortController = null;
    }
  }
}

function stopChannelTimer(channel: MintTickChannel): void {
  if (channel.timer !== null) {
    clearInterval(channel.timer);
    channel.timer = null;
  }
  if (channel.abortController) {
    channel.abortController.abort();
    channel.abortController = null;
  }
  channel.inFlight = false;
}

function startChannelTimer(channel: MintTickChannel): void {
  if (channel.listeners.size === 0 || !isTabVisible()) return;
  if (channel.timer === null) {
    void pollChannel(channel);
    channel.timer = setInterval(() => {
      void pollChannel(channel);
    }, POLL_INTERVAL_MS);
  }
}

function ensureVisibilityListener(): void {
  if (visibilityHooked || typeof document === "undefined") return;
  visibilityHooked = true;
  document.addEventListener("visibilitychange", () => {
    if (isTabVisible()) {
      for (const ch of channels.values()) {
        if (ch.listeners.size > 0) startChannelTimer(ch);
      }
    } else {
      for (const ch of channels.values()) {
        stopChannelTimer(ch);
      }
    }
  });
}

function normalizeMint(mint?: string | null): string {
  return typeof mint === "string" ? mint.trim() : "";
}

export function getMintTickSnapshot(mint?: string | null): LiveMintTickState {
  const key = normalizeMint(mint);
  if (!key) return EMPTY_TICK_STATE;
  return channels.get(key)?.state ?? EMPTY_TICK_STATE;
}

export function subscribeMintTick(
  mint: string,
  listener: TickListener,
): () => void {
  const key = normalizeMint(mint);
  if (!key || typeof window === "undefined") {
    return () => {};
  }

  ensureVisibilityListener();

  let channel = channels.get(key);
  if (!channel) {
    channel = {
      mint: key,
      state: EMPTY_TICK_STATE,
      listeners: new Set(),
      timer: null,
      inFlight: false,
      abortController: null,
    };
    channels.set(key, channel);
  }

  channel.listeners.add(listener);
  startChannelTimer(channel);

  return () => {
    const ch = channels.get(key);
    if (!ch) return;
    ch.listeners.delete(listener);
    if (ch.listeners.size === 0) {
      stopChannelTimer(ch);
      channels.delete(key);
    }
  };
}

export function useLiveMintTick(mint?: string | null): LiveMintTickState {
  const normalized = normalizeMint(mint);

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!normalized) return () => {};
      return subscribeMintTick(normalized, () => {
        onStoreChange();
      });
    },
    [normalized],
  );

  const getSnapshot = useCallback(
    () => getMintTickSnapshot(normalized),
    [normalized],
  );

  const getServerSnapshot = useCallback(() => EMPTY_TICK_STATE, []);

  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
