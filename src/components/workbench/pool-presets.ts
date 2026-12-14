import { queryOptions } from "@tanstack/react-query";
import type { PoolPreset, SolanaPool } from "@/lib/types";
import { useWorkbenchStore, type CoingeckoModeLabel } from "@/store/workbenchStore";

export type PresetPoolTelemetryState = {
  isFallback: boolean;
  label: CoingeckoModeLabel;
};

const presetPoolTelemetryMap = new Map<PoolPreset, PresetPoolTelemetryState>();

export function resolveAggregateCoingeckoModeLabel(
  states: ReadonlyMap<PoolPreset, PresetPoolTelemetryState>
): CoingeckoModeLabel {
  let hasPro = false;
  for (const entry of states.values()) {
    if (entry.isFallback) {
      return "Offline snapshot";
    }
    if (entry.label === "CoinGecko Pro") {
      hasPro = true;
    }
  }
  return hasPro ? "CoinGecko Pro" : "CoinGecko API";
}

async function fetchPoolsPreset(
  preset: PoolPreset,
  signal?: AbortSignal
) {
  const res = await fetch(`/api/pools?preset=${encodeURIComponent(preset)}`, {
    signal,
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  const data = (await res.json()) as {
    pools?: SolanaPool[];
    source?: string;
    stale?: boolean;
    error?: string;
    fetchedAt?: string | null;
  };
  const pools = Array.isArray(data.pools) ? data.pools : [];
  const isStaleOrUnavailable =
    data.stale === true || data.source === "fallback";
  const nextEntry: PresetPoolTelemetryState = isStaleOrUnavailable
    ? { isFallback: true, label: "Offline snapshot" }
    : {
        isFallback: false,
        label: data.source === "coingecko-pro" ? "CoinGecko Pro" : "CoinGecko API",
      };
  presetPoolTelemetryMap.set(preset, nextEntry);
  useWorkbenchStore
    .getState()
    .setCoingeckoModeLabel(
      resolveAggregateCoingeckoModeLabel(presetPoolTelemetryMap)
    );
  if (pools.length === 0 && data.error) {
    throw new Error(data.error);
  }
  const time = Date.parse(data.fetchedAt ?? "");
  return { pools, isSnapshot: isStaleOrUnavailable, source: data.source,
    observedAt: Number.isFinite(time) ? time : null };
}

export function poolPresetOptions(preset: PoolPreset) {
  return queryOptions({
    queryKey: ["solana-pools", preset],
    staleTime: 60_000,
    retry: false,
    queryFn: ({ signal }) => fetchPoolsPreset(preset, signal),
  });
}

export function poolSearchOptions(query: string) {
  return queryOptions({
    queryKey: ["solana-pools-search", query],
    retry: false,
    staleTime: 20_000,
    queryFn: async ({ signal }) => {
      const res = await fetch(
        `/api/pools?q=${encodeURIComponent(query)}&preset=top-solana`,
        { signal }
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { pools?: SolanaPool[]; source?: string; error?: string; stale?: boolean };
      if (!Array.isArray(data.pools) || (!data.pools.length && (data.error || data.source === "fallback"))) {
        throw new Error("CoinGecko search unavailable");
      }
      return {
        stale: data.stale === true,
        pools: Array.isArray(data.pools) ? data.pools : [],
        source: typeof data.source === "string" ? data.source : "fallback",
      };
    },
  });
}

export function selectPools(result: { pools: SolanaPool[] }) {
  return result.pools;
}
