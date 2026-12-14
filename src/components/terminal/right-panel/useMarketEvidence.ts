"use client";

import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { evaluateMarket } from "@/lib/market-risk/evaluate";
import type { HistoryEvidence, SelectedEvidence } from "@/lib/market-risk/provider";
import type { RoutePoolEvidence } from "@/lib/market-risk/liquidity-flow";
import { routeKeys, type Legs } from "@/lib/market-risk/route-exposure";
import type { SizeMarket } from "./OrderSizeComparison";
import { BISON_SOL_USDC } from "@/lib/market-risk/policy";
import { marketRead } from "@/lib/market-risk/query";

function identity(market: SizeMarket) {
  return { pool: market.poolAddress, mint: market.request.intent.outputMint, quote: market.poolQuoteMint };
}

export function useHistory(market: SizeMarket) {
  return useQuery({ ...marketRead<HistoryEvidence>("history", identity(market)),
    enabled: !!market.poolQuoteMint, refetchInterval: 300_000 });
}

export function useMarketEvidence(market: SizeMarket, rows: readonly Legs[], compare = false, allowEstimate = false) {
  const { pool, mint, quote } = identity(market);
  const keys = routeKeys(rows, pool, mint);
  const exits = compare ? Array.from(new Set(rows.flatMap(row => (row.exit?.routePlan ?? [])
    .filter(h => h.inputMint === mint && keys.includes(h.ammKey)).map(h => h.ammKey)))).slice(0, 2).sort() : [];
  const selected = useQuery({ ...marketRead<SelectedEvidence>("pool", { pool, mint, quote }),
    enabled: !!quote, refetchInterval: 65_000 });
  const wantsReserve = compare && keys.includes(BISON_SOL_USDC);
  const routed = useQuery({ ...marketRead<RoutePoolEvidence[]>("routes", { mint, pools: keys.join(","),
    ...(exits.length ? { exits: exits.join(",") } : {}), ...(wantsReserve ? { compare: "1" } : {}) }),
    enabled: keys.length > 0, refetchInterval: 65_000 });
  const [clock, setClock] = useState(Date.now);
  useEffect(() => {
    const tick = () => setClock(Date.now());
    const timer = window.setInterval(tick, 5_000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, []);
  const now = Math.max(clock, selected.dataUpdatedAt, routed.dataUpdatedAt);
  const report = evaluateMarket({ address: pool, base: mint, quote }, rows,
    selected.isError ? null : selected.data ?? null, routed.isError ? [] : routed.data ?? [], now, allowEstimate);
  return { ...report, now, loading: selected.isLoading || routed.isLoading };
}

export type Evidence = ReturnType<typeof useMarketEvidence>;
