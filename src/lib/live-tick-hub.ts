"use client";

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";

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
  poolAddress: string | null;
  state: LiveMintTickState;
  listeners: Set<TickListener>;
  timer: ReturnType<typeof setInterval> | null;
  inFlight: boolean;
  abortController: AbortController | null;
  consecutiveErrors: number;
  nextRetryAt: number;
}

const POLL_INTERVAL_MS = 1_000;
const IDLE_PAUSE_MS = 5 * 60 * 1_000;
const ERROR_BACKOFF_SCHEDULE_MS = [2_000, 5_000, 15_000, 30_000] as const;

export const EMPTY_TICK_STATE: LiveMintTickState = Object.freeze({
  priceUsd: null,
  updatedAt: null,
  source: null,
  error: null,
});

const channels = new Map<string, MintTickChannel>();
const lastKnownStateByMint = new Map<string, LiveMintTickState>();
const MAX_LAST_KNOWN_MINTS = 250;
let visibilityHooked = false;
let activityHooked = false;
let lastActivityAt = Date.now();

function rememberValidMintState(mint: string, state: LiveMintTickState): void {
  if (state.priceUsd === null || !Number.isFinite(state.priceUsd) || state.priceUsd <= 0) {
    return;
  }
  if (lastKnownStateByMint.size >= MAX_LAST_KNOWN_MINTS && !lastKnownStateByMint.has(mint)) {
    const oldestKey = lastKnownStateByMint.keys().next().value;
    if (oldestKey !== undefined) {
      lastKnownStateByMint.delete(oldestKey);
    }
  }
  lastKnownStateByMint.set(mint, state);
}

function isTabVisible(): boolean {
  if (typeof document === "undefined") return true;
  return document.visibilityState !== "hidden";
}

function isUserIdle(now = Date.now()): boolean {
  return now - lastActivityAt >= IDLE_PAUSE_MS;
}

function notifyChannel(channel: MintTickChannel): void {
  for (const listener of channel.listeners) {
    listener(channel.state);
  }
}

async function pollChannel(channel: MintTickChannel): Promise<void> {
  if (
    channel.inFlight ||
    channel.listeners.size === 0 ||
    !isTabVisible() ||
    isUserIdle()
  ) {
    return;
  }
  if (channel.nextRetryAt > Date.now()) return;

  channel.inFlight = true;
  const controller = new AbortController();
  channel.abortController = controller;

  try {
    const poolQuery = channel.poolAddress
      ? `&pool=${encodeURIComponent(channel.poolAddress)}`
      : "";
    const res = await fetch(
      `/api/terminal/tick?mint=${encodeURIComponent(channel.mint)}${poolQuery}`,
      { cache: "no-store", signal: controller.signal }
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
      typeof data.priceUsd === "number" &&
      Number.isFinite(data.priceUsd) &&
      data.priceUsd > 0
        ? data.priceUsd
        : null;
    if (price === null) {
      throw new Error("Invalid tick payload");
    }

    const updatedAt =
      typeof data.timestampMs === "number" && Number.isFinite(data.timestampMs)
        ? data.timestampMs
        : Date.now();
    const source =
      typeof data.source === "string" && data.source.trim()
        ? data.source
        : null;
    const prevValidPrice = channel.state.priceUsd;
    const isJupiterSource = source === "Jupiter · Solana";
    if (
      !isJupiterSource &&
      prevValidPrice !== null &&
      prevValidPrice > 0 &&
      Math.abs(price - prevValidPrice) / prevValidPrice > 0.6
    ) {
      // Reject single-tick >60% non-Jupiter fallback spikes to prevent equity flicker
      return;
    }

    const prevPriceUsd =
      typeof data.prevPriceUsd === "number" && Number.isFinite(data.prevPriceUsd)
        ? data.prevPriceUsd
        : channel.state.priceUsd;
    const direction =
      data.direction === "up" ||
      data.direction === "down" ||
      data.direction === "flat"
        ? data.direction
        : "flat";

    channel.consecutiveErrors = 0;
    channel.nextRetryAt = 0;
    channel.state = {
      priceUsd: price,
      updatedAt,
      source,
      error: null,
      direction,
      prevPriceUsd,
    };
    rememberValidMintState(channel.mint, channel.state);
    notifyChannel(channel);
  } catch (err) {
    if (controller.signal.aborted) return;
    channel.consecutiveErrors += 1;
    const backoffIdx = Math.min(
      channel.consecutiveErrors - 1,
      ERROR_BACKOFF_SCHEDULE_MS.length - 1
    );
    channel.nextRetryAt = Date.now() + ERROR_BACKOFF_SCHEDULE_MS[backoffIdx];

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
      lastActivityAt = Date.now();
      for (const ch of channels.values()) {
        if (ch.listeners.size > 0) {
          ch.nextRetryAt = 0;
          startChannelTimer(ch);
        }
      }
    } else {
      for (const ch of channels.values()) {
        stopChannelTimer(ch);
      }
    }
  });
}

function ensureActivityListeners(): void {
  if (activityHooked || typeof window === "undefined") return;
  activityHooked = true;

  const handleUserActivity = () => {
    const now = Date.now();
    const wasIdle = isUserIdle(now);
    lastActivityAt = now;
    if (wasIdle && isTabVisible()) {
      for (const ch of channels.values()) {
        if (ch.listeners.size > 0) {
          ch.nextRetryAt = 0;
          void pollChannel(ch);
        }
      }
    }
  };

  window.addEventListener("pointerdown", handleUserActivity, { passive: true });
  window.addEventListener("keydown", handleUserActivity, { passive: true });
  window.addEventListener("wheel", handleUserActivity, { passive: true });
  window.addEventListener("touchstart", handleUserActivity, { passive: true });
}

function normalizeMint(mint?: string | null): string {
  return typeof mint === "string" ? mint.trim() : "";
}

function normalizePool(poolAddress?: string | null): string | null {
  if (typeof poolAddress !== "string") return null;
  const trimmed = poolAddress.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function getMintTickSnapshot(mint?: string | null): LiveMintTickState {
  const key = normalizeMint(mint);
  if (!key) return EMPTY_TICK_STATE;
  return channels.get(key)?.state ?? lastKnownStateByMint.get(key) ?? EMPTY_TICK_STATE;
}

export function subscribeMintTick(
  mint: string,
  listener: TickListener,
  poolAddress?: string | null
): () => void {
  const key = normalizeMint(mint);
  if (!key || typeof window === "undefined") {
    return () => {};
  }

  const cleanPool = normalizePool(poolAddress);
  ensureVisibilityListener();
  ensureActivityListeners();
  lastActivityAt = Date.now();

  let channel = channels.get(key);
  if (!channel) {
    channel = {
      mint: key,
      poolAddress: cleanPool,
      state: lastKnownStateByMint.get(key) ?? EMPTY_TICK_STATE,
      listeners: new Set(),
      timer: null,
      inFlight: false,
      abortController: null,
      consecutiveErrors: 0,
      nextRetryAt: 0,
    };
    channels.set(key, channel);
  } else if (cleanPool && channel.poolAddress !== cleanPool) {
    channel.poolAddress = cleanPool;
    // Clear error backoff so CoinGecko pool fallback can succeed immediately
    channel.consecutiveErrors = 0;
    channel.nextRetryAt = 0;
  }

  channel.listeners.add(listener);
  startChannelTimer(channel);

  return () => {
    const ch = channels.get(key);
    if (!ch) return;
    ch.listeners.delete(listener);
    if (ch.listeners.size === 0) {
      rememberValidMintState(key, ch.state);
      stopChannelTimer(ch);
      channels.delete(key);
    }
  };
}

export function useLiveMintTick(
  mint?: string | null,
  poolAddress?: string | null
): LiveMintTickState {
  const normalized = normalizeMint(mint);
  const normalizedPool = normalizePool(poolAddress);

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!normalized) return () => {};
      return subscribeMintTick(
        normalized,
        () => {
          onStoreChange();
        },
        normalizedPool
      );
    },
    [normalized, normalizedPool]
  );

  const getSnapshot = useCallback(
    () => getMintTickSnapshot(normalized),
    [normalized]
  );

  const getServerSnapshot = useCallback(() => EMPTY_TICK_STATE, []);

  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}

/**
 * Subscribe reactively to live 1s tick prices for multiple mints simultaneously
 * (used by Top Bar DemoAccountButton so equity stays 100% penny-synced with Portfolio).
 */
export function useLiveMintPrices(
  entries: ReadonlyArray<{ mint: string; poolAddress?: string | null }>
): Record<string, number> {
  const key = entries
    .map((e) => `${normalizeMint(e.mint)}:${normalizePool(e.poolAddress) ?? ""}`)
    .filter((s) => !s.startsWith(":"))
    .sort()
    .join("|");

  const [prices, setPrices] = useState<Record<string, number>>(() => {
    if (!key) return {};
    const initial: Record<string, number> = {};
    for (const part of key.split("|")) {
      const [mint] = part.split(":");
      if (!mint) continue;
      const snap = getMintTickSnapshot(mint);
      if (snap.priceUsd !== null && snap.priceUsd > 0) {
        initial[mint] = snap.priceUsd;
      }
    }
    return initial;
  });

  useEffect(() => {
    if (!key) return;
    const parts = key.split("|");
    const activeMints = new Set<string>();
    for (const part of parts) {
      const [mint] = part.split(":");
      if (mint) activeMints.add(mint);
    }
    const unsubs: Array<() => void> = [];

    const syncFromChannels = () => {
      setPrices((prev) => {
        const next: Record<string, number> = {};
        for (const mint of activeMints) {
          const snap = getMintTickSnapshot(mint);
          if (snap.priceUsd !== null && snap.priceUsd > 0) {
            next[mint] = snap.priceUsd;
          } else if (prev[mint] !== undefined && prev[mint] > 0) {
            next[mint] = prev[mint];
          }
        }
        const prevKeys = Object.keys(prev);
        const nextKeys = Object.keys(next);
        if (
          prevKeys.length === nextKeys.length &&
          nextKeys.every((k) => prev[k] === next[k])
        ) {
          return prev;
        }
        return next;
      });
    };

    for (const part of parts) {
      const [mint, poolAddr] = part.split(":");
      if (!mint) continue;
      unsubs.push(
        subscribeMintTick(
          mint,
          () => {
            syncFromChannels();
          },
          poolAddr || null
        )
      );
    }
    syncFromChannels();

    return () => {
      for (const unsub of unsubs) unsub();
    };
  }, [key]);

  return useMemo(() => (key ? prices : {}), [key, prices]);
}
