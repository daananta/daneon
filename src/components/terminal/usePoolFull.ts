"use client";

import { useQuery } from "@tanstack/react-query";
import { normalizeServerTimestamp, parseHttpDateMs } from "@/lib/clock-skew";
import type { TerminalCoinOverview, TerminalPoolDetail } from "@/terminal/types";

interface PoolFullPayload {
  fetchedAt: number | null;
  stale: boolean;
  poolDetail: TerminalPoolDetail | null;
  coinOverview: TerminalCoinOverview | null;
}

export function normalizePoolFullPayload<T extends {
  poolDetail?: TerminalPoolDetail | null;
  fetchedAt?: string | null;
}>(json: T, serverNowMs: number | null, clientReceivedAt = Date.now()): T {
  const detail = json.poolDetail;
  if (!detail) return json;
  const poolDetail = { ...detail };
  const normalize = <O extends { observedAt: number }>(observation: O) => ({
    ...observation,
    observedAt: normalizeServerTimestamp(observation.observedAt, serverNowMs, clientReceivedAt, true),
  });
  if (detail.observation) poolDetail.observation = normalize(detail.observation);
  if (detail.clmmObservation) poolDetail.clmmObservation = normalize(detail.clmmObservation);
  if (detail.feeObservation) poolDetail.feeObservation = normalize(detail.feeObservation);
  return { ...json, poolDetail };
}

export function usePoolFull(poolAddress: string, refresh = false) {
  return useQuery<PoolFullPayload>({
    queryKey: ["terminal-pool-full", poolAddress],
    enabled: Boolean(poolAddress),
    staleTime: 45_000,
    refetchInterval: refresh ? 45_000 : false,
    retry: 1,
    queryFn: async ({ signal }) => {
      const res = await fetch(
        `/api/terminal/pool-full?pool=${encodeURIComponent(poolAddress)}`,
        { signal }
      );
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const json = (await res.json()) as {
        poolDetail?: TerminalPoolDetail | null;
        coinOverview?: TerminalCoinOverview | null;
        stale?: boolean;
        fetchedAt?: string;
      };
      if (json.poolDetail && json.poolDetail.address !== poolAddress) throw new Error("Pool mismatch");
      const serverNowMs = parseHttpDateMs(res);
      const clientReceivedAt = Date.now();
      const { poolDetail } = normalizePoolFullPayload(json, serverNowMs, clientReceivedAt);
      const parsed = Date.parse(json.fetchedAt ?? "");
      return {
        fetchedAt: Number.isFinite(parsed) ? normalizeServerTimestamp(parsed, serverNowMs, clientReceivedAt, true) : null,
        stale: json.stale === true,
        poolDetail: poolDetail ?? null,
        coinOverview: json.coinOverview ?? null,
      };
    },
  });
}
