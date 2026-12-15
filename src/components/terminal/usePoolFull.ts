"use client";

import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  normalizeServerTimestamp,
  parseServerClock,
  resolveServerTimestamp,
  type ParsedServerClock,
} from "@/lib/clock-skew";
import { isFreshNow, MARKET } from "@/lib/market-risk/policy";
import type { TerminalCoinOverview, TerminalPoolDetail } from "@/terminal/types";

const POOL_FULL_TIMEOUT_MS = 12_000;

interface PoolFullPayload {
  fetchedAt: number | null;
  observedAt: number | null;
  stale: boolean;
  poolDetail: TerminalPoolDetail | null;
  coinOverview: TerminalCoinOverview | null;
}

function normalizeObsTimestamp(
  rawAt: number,
  serverClockOrMs: number | null | ParsedServerClock,
  clientReceivedAt: number,
): number {
  if (serverClockOrMs && typeof serverClockOrMs === "object") {
    const resolved = resolveServerTimestamp(rawAt, serverClockOrMs, clientReceivedAt, {
      allowFastClient: true,
    });
    if (!resolved.ok) {
      throw new Error(`Invalid pool observation timestamp (${resolved.reason})`);
    }
    return resolved.observedAt;
  }
  return normalizeServerTimestamp(rawAt, serverClockOrMs, clientReceivedAt, true);
}

export function normalizePoolFullPayload<T extends {
  poolDetail?: TerminalPoolDetail | null;
  fetchedAt?: string | null;
}>(
  json: T,
  serverClockOrMs: number | null | ParsedServerClock,
  clientReceivedAt = Date.now(),
): T {
  const detail = json.poolDetail;
  if (!detail) return json;
  const poolDetail = { ...detail };
  const normalize = <O extends { observedAt: number }>(observation: O) => ({
    ...observation,
    observedAt: normalizeObsTimestamp(observation.observedAt, serverClockOrMs, clientReceivedAt),
  });
  if (detail.observation) poolDetail.observation = normalize(detail.observation);
  if (detail.clmmObservation) poolDetail.clmmObservation = normalize(detail.clmmObservation);
  if (detail.feeObservation) poolDetail.feeObservation = normalize(detail.feeObservation);
  return { ...json, poolDetail };
}

export function usePoolFull(poolAddress: string, refresh = false) {
  const query = useQuery<PoolFullPayload>({
    queryKey: ["terminal-pool-full", poolAddress],
    enabled: Boolean(poolAddress),
    staleTime: 45_000,
    refetchInterval: refresh ? 45_000 : false,
    retry: 1,
    queryFn: async ({ signal }) => {
      const timeoutController = new AbortController();
      const onParentAbort = () => timeoutController.abort();
      signal.addEventListener("abort", onParentAbort, { once: true });
      const timer = window.setTimeout(() => timeoutController.abort(), POOL_FULL_TIMEOUT_MS);
      try {
        const res = await fetch(
          `/api/terminal/pool-full?pool=${encodeURIComponent(poolAddress)}`,
          { signal: timeoutController.signal, cache: "no-store" }
        );
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const json = (await res.json()) as {
          poolDetail?: TerminalPoolDetail | null;
          coinOverview?: TerminalCoinOverview | null;
          stale?: boolean;
          fetchedAt?: string;
          serverNowMs?: number;
        };
        if (json.poolDetail && json.poolDetail.address !== poolAddress) throw new Error("Pool mismatch");
        const clock = parseServerClock(res, json.serverNowMs);
        const clientReceivedAt = Date.now();
        const { poolDetail } = normalizePoolFullPayload(json, clock, clientReceivedAt);
        const parsed = Date.parse(json.fetchedAt ?? "");
        let fetchedAt: number | null = null;
        if (Number.isFinite(parsed) && parsed > 0) {
          const resolvedFetched = resolveServerTimestamp(parsed, clock, clientReceivedAt, {
            allowFastClient: true,
          });
          if (!resolvedFetched.ok) {
            throw new Error(`Invalid pool fetchedAt timestamp (${resolvedFetched.reason})`);
          }
          fetchedAt = resolvedFetched.observedAt;
        }
        const observedAt = poolDetail?.observation?.observedAt ?? fetchedAt;
        return {
          fetchedAt,
          observedAt,
          stale: json.stale === true,
          poolDetail: poolDetail ?? null,
          coinOverview: json.coinOverview ?? null,
        };
      } finally {
        window.clearTimeout(timer);
        signal.removeEventListener("abort", onParentAbort);
      }
    },
  });

  const poolPriceAt = query.data?.observedAt ?? query.data?.fetchedAt ?? null;
  const [expiryTick, setExpiryTick] = useState(0);
  useEffect(() => {
    if (poolPriceAt === null) return;
    const delay = poolPriceAt + MARKET.maxAgeMs - Date.now() + 25;
    if (delay <= 0) return;
    const timer = window.setTimeout(() => {
      setExpiryTick((n) => n + 1);
    }, Math.min(delay, 2_147_483_647));
    return () => window.clearTimeout(timer);
  }, [poolPriceAt, expiryTick]);

  void expiryTick;
  const poolPriceStale = Boolean(
    query.isError ||
      query.data?.stale ||
      ((poolPriceAt !== null || query.data?.poolDetail != null) && !isFreshNow(poolPriceAt)),
  );

  return {
    ...query,
    poolPriceAt,
    poolPriceStale,
  };
}
