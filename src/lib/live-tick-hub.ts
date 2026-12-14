"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { isValidSolanaPubkey } from "@/lib/solana-wallet-client";
import { setBoundedMap } from "@/lib/rate-limit";

export interface LiveMintTickState {
  priceUsd: number | null;
  updatedAt: number | null;
  source: string | null;
  error: string | null;
  direction?: "up" | "down" | "flat";
  prevPriceUsd?: number | null;
}

type TickListener = (state: LiveMintTickState) => void;

export interface SubscribeMintTickOptions {
  pollIntervalMs?: number;
}

interface TickSubscription {
  listener: TickListener;
  pollIntervalMs: number;
}

interface MintTickChannel {
  mint: string;
  poolAddress: string | null;
  state: LiveMintTickState;
  listeners: Set<TickSubscription>;
  pollIntervalMs: number;
  timer: ReturnType<typeof setInterval> | null;
  inFlight: boolean;
  abortController: AbortController | null;
  consecutiveErrors: number;
  nextRetryAt: number;
}

export const ACTIVE_POLL_INTERVAL_MS = 2_000;
export const BACKGROUND_POLL_INTERVAL_MS = 6_000;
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
const pendingOutliers = new Map<string, { priceUsd: number; count: number }>();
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
  for (const sub of channel.listeners) {
    sub.listener(channel.state);
  }
}

function getEffectivePollIntervalMs(channel: MintTickChannel): number {
  let minMs = Number.POSITIVE_INFINITY;
  for (const sub of channel.listeners) {
    if (
      Number.isFinite(sub.pollIntervalMs) &&
      sub.pollIntervalMs > 0 &&
      sub.pollIntervalMs < minMs
    ) {
      minMs = sub.pollIntervalMs;
    }
  }
  return Number.isFinite(minMs) ? minMs : ACTIVE_POLL_INTERVAL_MS;
}

async function pollChannel(channel: MintTickChannel): Promise<void> {
  if (
    !isSubscribableMint(channel.mint) ||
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
    const validPool = normalizePool(channel.poolAddress);
    const poolQuery = validPool
      ? `&pool=${encodeURIComponent(validPool)}`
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
    if (controller.signal.aborted) return;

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
      channel.state.updatedAt !== null && Date.now() - channel.state.updatedAt <= 60_000 &&
      Math.abs(price - prevValidPrice) / prevValidPrice > 0.6
    ) {
      // Confirm a large move before replacing a recent price. An old price must not pin the chart.
      const candidate = pendingOutliers.get(channel.mint);
      const count = candidate && Math.abs(price - candidate.priceUsd) / candidate.priceUsd <= 0.15
        ? candidate.count + 1 : 1;
      if (count < 2) {
        setBoundedMap(pendingOutliers, channel.mint, { priceUsd: price, count }, MAX_LAST_KNOWN_MINTS);
        return;
      }
    }
    pendingOutliers.delete(channel.mint);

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
  const desiredIntervalMs = getEffectivePollIntervalMs(channel);
  if (channel.timer === null) {
    channel.pollIntervalMs = desiredIntervalMs;
    void pollChannel(channel);
    channel.timer = setInterval(() => {
      void pollChannel(channel);
    }, desiredIntervalMs);
  } else if (channel.pollIntervalMs !== desiredIntervalMs) {
    clearInterval(channel.timer);
    channel.pollIntervalMs = desiredIntervalMs;
    channel.timer = setInterval(() => {
      void pollChannel(channel);
    }, desiredIntervalMs);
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

function isSubscribableMint(mint: string): boolean {
  if (!mint) return false;
  if (mint === "defi" || mint.startsWith("defi:")) return false;
  return isValidSolanaPubkey(mint);
}

function normalizePool(poolAddress?: string | null): string | null {
  if (typeof poolAddress !== "string") return null;
  const trimmed = poolAddress.trim();
  if (!trimmed || trimmed === "defi" || trimmed.startsWith("defi:")) {
    return null;
  }
  return isValidSolanaPubkey(trimmed) ? trimmed : null;
}

export function getMintTickSnapshot(mint?: string | null): LiveMintTickState {
  const key = normalizeMint(mint);
  if (!isSubscribableMint(key)) return EMPTY_TICK_STATE;
  return channels.get(key)?.state ?? lastKnownStateByMint.get(key) ?? EMPTY_TICK_STATE;
}

export function subscribeMintTick(
  mint: string,
  listener: TickListener,
  poolAddress?: string | null,
  options?: SubscribeMintTickOptions
): () => void {
  const key = normalizeMint(mint);
  if (!isSubscribableMint(key) || typeof window === "undefined") {
    return () => {};
  }

  const cleanPool = normalizePool(poolAddress);
  const requestedIntervalMs =
    typeof options?.pollIntervalMs === "number" &&
    Number.isFinite(options.pollIntervalMs) &&
    options.pollIntervalMs >= 1_000
      ? options.pollIntervalMs
      : ACTIVE_POLL_INTERVAL_MS;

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
      pollIntervalMs: requestedIntervalMs,
      timer: null,
      inFlight: false,
      abortController: null,
      consecutiveErrors: 0,
      nextRetryAt: 0,
    };
    channels.set(key, channel);
  } else if (!channel.poolAddress && cleanPool) {
    // Adopt poolAddress only if the open channel does not yet have a valid one;
    // never clobber an existing valid poolAddress or reset exponential backoff.
    channel.poolAddress = cleanPool;
  }

  const subscription: TickSubscription = {
    listener,
    pollIntervalMs: requestedIntervalMs,
  };
  channel.listeners.add(subscription);
  startChannelTimer(channel);

  return () => {
    const ch = channels.get(key);
    if (!ch) return;
    ch.listeners.delete(subscription);
    if (ch.listeners.size === 0) {
      rememberValidMintState(key, ch.state);
      pendingOutliers.delete(key);
      stopChannelTimer(ch);
      channels.delete(key);
    } else if (ch.timer !== null) {
      startChannelTimer(ch);
    }
  };
}

export function useLiveMintTick(
  mint?: string | null,
  poolAddress?: string | null
): LiveMintTickState {
  const rawMint = normalizeMint(mint);
  const normalized = isSubscribableMint(rawMint) ? rawMint : "";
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
 * Subscribe reactively to live background tick prices (6s cadence) for multiple mints simultaneously
 * (used by Top Bar DemoAccountButton & PortfolioPanel). Diffs added/removed mint keys in place
 * so unchanged channels are never torn down or aborted when entries change.
 */
export function useLiveMintPrices(
  entries: ReadonlyArray<{ mint: string; poolAddress?: string | null }>
): Record<string, number> {
  const key = entries
    .map((e) => {
      const mint = normalizeMint(e.mint);
      if (!isSubscribableMint(mint)) return "";
      const pool = normalizePool(e.poolAddress) ?? "";
      return `${mint}:${pool}`;
    })
    .filter((s) => s.length > 0 && !s.startsWith(":"))
    .sort()
    .join("|");

  const [prices, setPrices] = useState<Record<string, number>>(() => {
    if (!key) return {};
    const initial: Record<string, number> = {};
    for (const part of key.split("|")) {
      const [mint] = part.split(":");
      if (!mint || !isSubscribableMint(mint)) continue;
      const snap = getMintTickSnapshot(mint);
      if (snap.priceUsd !== null && snap.priceUsd > 0) {
        initial[mint] = snap.priceUsd;
      }
    }
    return initial;
  });

  const subsRef = useRef<Map<string, () => void>>(new Map());
  const activeMintsRef = useRef<Set<string>>(new Set());

  const syncFromChannels = useCallback(() => {
    const activeMints = activeMintsRef.current;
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
  }, []);

  useEffect(() => {
    const desiredByMint = new Map<string, string | null>();
    if (key) {
      for (const part of key.split("|")) {
        const sepIdx = part.indexOf(":");
        const mint = sepIdx === -1 ? part : part.slice(0, sepIdx);
        const poolAddr = sepIdx === -1 ? "" : part.slice(sepIdx + 1);
        if (!mint || !isSubscribableMint(mint)) continue;
        const cleanPool = normalizePool(poolAddr);
        const existing = desiredByMint.get(mint);
        if (existing === undefined || (!existing && cleanPool)) {
          desiredByMint.set(mint, cleanPool);
        }
      }
    }

    const subs = subsRef.current;
    activeMintsRef.current = new Set(desiredByMint.keys());

    // 1. Tear down ONLY removed mints
    for (const [mint, unsub] of subs.entries()) {
      if (!desiredByMint.has(mint)) {
        unsub();
        subs.delete(mint);
      }
    }

    // 2. Subscribe ONLY newly added mints (keep existing channels alive!)
    for (const [mint, poolAddr] of desiredByMint.entries()) {
      if (!subs.has(mint)) {
        const unsub = subscribeMintTick(
          mint,
          syncFromChannels,
          poolAddr,
          { pollIntervalMs: BACKGROUND_POLL_INTERVAL_MS }
        );
        subs.set(mint, unsub);
      } else if (poolAddr) {
        const existingChannel = channels.get(mint);
        if (existingChannel && !existingChannel.poolAddress) {
          existingChannel.poolAddress = poolAddr;
        }
      }
    }

    syncFromChannels();
  }, [key, syncFromChannels]);

  // Release all remaining subscriptions cleanly on unmount
  useEffect(() => {
    const subs = subsRef.current;
    const activeMints = activeMintsRef.current;
    return () => {
      for (const unsub of subs.values()) {
        unsub();
      }
      subs.clear();
      activeMints.clear();
    };
  }, []);

  return useMemo(() => (key ? prices : {}), [key, prices]);
}
