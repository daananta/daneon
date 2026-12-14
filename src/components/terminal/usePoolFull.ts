"use client";

import { useQuery } from "@tanstack/react-query";
import type { TerminalCoinOverview, TerminalPoolDetail } from "@/terminal/types";

interface PoolFullPayload {
  fetchedAt: number | null;
  stale: boolean;
  poolDetail: TerminalPoolDetail | null;
  coinOverview: TerminalCoinOverview | null;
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
      const fetchedAt = Date.parse(json.fetchedAt ?? "");
      return {
        fetchedAt: Number.isFinite(fetchedAt) ? fetchedAt : null,
        stale: json.stale === true,
        poolDetail: json.poolDetail ?? null,
        coinOverview: json.coinOverview ?? null,
      };
    },
  });
}
