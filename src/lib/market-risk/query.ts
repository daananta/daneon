import { normalizeObservedAtDeep, parseHttpDateMs } from "../clock-skew";

export function marketRead<T>(kind: "pool" | "history" | "routes" | "thresholds" | "kamino", params: Record<string, string>) {
  return {
    queryKey: ["market-risk", kind, params],
    queryFn: async ({ signal }: { signal: AbortSignal }) => {
      const url = "/api/terminal/market-risk?" + new URLSearchParams({ kind, ...params });
      const response = await fetch(url, { signal, cache: "no-store" });
      if (!response.ok) throw new Error("Market data unavailable");
      const serverNowMs = parseHttpDateMs(response);
      return normalizeObservedAtDeep(await response.json() as T, serverNowMs, Date.now(), true);
    },
    retry: false, staleTime: kind === "history" ? 180_000 : 30_000,
    gcTime: 300_000, refetchOnWindowFocus: false,
  };
}
