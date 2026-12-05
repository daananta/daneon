"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Loader2 } from "lucide-react";
import { useLanguage } from "@/lib/i18n";
import type { SolanaInjectedProvider } from "@/lib/solana-wallet-client";
import type { SolanaPool } from "@/lib/types";
import type { TerminalCoinOverview, TerminalPoolDetail } from "@/terminal/types";
import { TerminalBottomTabs } from "./TerminalBottomTabs";
import { TerminalHeaderStrip } from "./TerminalHeaderStrip";
import { TerminalRightStats } from "./TerminalRightStats";

const TradingViewChart = dynamic(() => import("./TradingViewChart"), {
  ssr: false,
  loading: () => (
    <div className="flex h-full w-full items-center justify-center bg-[#090a0f] text-xs text-zinc-500">
      <Loader2 className="mr-2 h-4 w-4 animate-spin text-sky-400" />
      TradingView…
    </div>
  ),
});

export interface ExpandedPoolNodeContentProps {
  pool: SolanaPool;
  isWatchlisted: boolean;
  onToggleWatchlist: () => void;
  onFocus?: () => void;
  onCollapseToCompact: () => void;
  onLiveTickChange?: (tick: {
    priceUsd: number;
    direction: "up" | "down" | "flat";
  }) => void;
  walletAddress?: string | null;
  walletProvider?: SolanaInjectedProvider | null;
  onOpenWalletConnect?: () => void;
  onSelectRelatedPool?: (poolAddress: string, name?: string) => void;
  onSelectMarketCoin?: (symbol: string) => void;
}

interface PoolFullPayload {
  poolDetail: TerminalPoolDetail | null;
  coinOverview: TerminalCoinOverview | null;
}

interface PoolFullCacheEntry {
  data: PoolFullPayload;
  expiresAt: number;
}

const POOL_FULL_CACHE = new Map<string, PoolFullCacheEntry>();
const POOL_FULL_TTL_MS = 45_000;

export function ExpandedPoolNodeContent({
  pool,
  isWatchlisted,
  onToggleWatchlist,
  onCollapseToCompact,
  onLiveTickChange,
  walletAddress,
  walletProvider,
  onOpenWalletConnect,
  onSelectRelatedPool,
  onSelectMarketCoin,
}: ExpandedPoolNodeContentProps) {
  const { t } = useLanguage();
  const [fetchedByAddr, setFetchedByAddr] = useState<
    Record<string, PoolFullPayload>
  >({});
  const [loadingAddr, setLoadingAddr] = useState<string | null>(null);
  const [liveTickState, setLiveTickState] = useState<{
    address: string;
    priceUsd: number;
    direction: "up" | "down" | "flat";
  } | null>(null);

  const handleLivePriceTick = useCallback(
    (tick: {
      priceUsd: number;
      direction: "up" | "down" | "flat";
      timestampMs: number;
      source: string;
    }) => {
      if (!Number.isFinite(tick.priceUsd) || tick.priceUsd <= 0) return;
      setLiveTickState({
        address: pool.address,
        priceUsd: tick.priceUsd,
        direction: tick.direction,
      });
      onLiveTickChange?.({
        priceUsd: tick.priceUsd,
        direction: tick.direction,
      });
    },
    [pool.address, onLiveTickChange]
  );

  const liveTick =
    liveTickState && liveTickState.address === pool.address
      ? liveTickState
      : null;

  useEffect(() => {
    const addr = pool.address;
    if (!addr) return;

    const cached = POOL_FULL_CACHE.get(addr);
    if (cached && cached.expiresAt > Date.now()) {
      return;
    }

    const controller = new AbortController();
    const load = async () => {
      setLoadingAddr(addr);
      try {
        const res = await fetch(
          `/api/terminal/pool-full?pool=${encodeURIComponent(addr)}`,
          { signal: controller.signal }
        );
        if (!res.ok) return;
        const json = (await res.json()) as {
          poolDetail?: TerminalPoolDetail | null;
          coinOverview?: TerminalCoinOverview | null;
        };
        const data: PoolFullPayload = {
          poolDetail: json.poolDetail ?? null,
          coinOverview: json.coinOverview ?? null,
        };
        POOL_FULL_CACHE.set(addr, {
          data,
          expiresAt: Date.now() + POOL_FULL_TTL_MS,
        });
        setFetchedByAddr((prev) => ({ ...prev, [addr]: data }));
      } catch (err) {
        if ((err as { name?: string })?.name === "AbortError") return;
      } finally {
        if (!controller.signal.aborted) {
          setLoadingAddr((cur) => (cur === addr ? null : cur));
        }
      }
    };

    void load();
    return () => controller.abort();
  }, [pool.address]);

  const resolvedData = useMemo<PoolFullPayload>(() => {
    if (fetchedByAddr[pool.address]) return fetchedByAddr[pool.address];
    const cached = POOL_FULL_CACHE.get(pool.address);
    if (cached) return cached.data;
    return { poolDetail: null, coinOverview: null };
  }, [fetchedByAddr, pool.address]);

  const { poolDetail, coinOverview } = resolvedData;
  const detailLoading =
    loadingAddr === pool.address && poolDetail === null;

  const baseSymbol = poolDetail?.baseToken.symbol ?? pool.baseSymbol;
  const quoteSymbol = poolDetail?.quoteToken.symbol ?? pool.quoteSymbol;
  const baseMint = poolDetail?.baseToken.address ?? pool.baseMint;
  const spotPrice = poolDetail?.priceUsd ?? pool.priceUsd;
  const dexLabel = poolDetail?.dexName ?? pool.dexName;

  return (
    <div
      data-expanded-pool-node={pool.address}
      className="flex h-full w-full flex-col overflow-hidden bg-transparent text-zinc-100"
    >
      {/* Draggable Header Bar (NO nodrag on bar, NO nowheel -> scroll scales whole terminal!) */}
      <TerminalHeaderStrip
        inCanvas
        pool={pool}
        poolDetail={poolDetail}
        coinOverview={coinOverview}
        loading={detailLoading}
        isWatchlisted={isWatchlisted}
        onToggleWatchlist={onToggleWatchlist}
        onClose={onCollapseToCompact}
        livePriceUsd={liveTick?.priceUsd ?? null}
        liveTickDirection={liveTick?.direction}
      />

      {/* Main Split Body: Left Chart + Zero-Scroll Bottom 5 Tabs | Right Zero-Scroll Stats + Jupiter Swap */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left/Center Column */}
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          {/* TradingView Candlestick Chart (NO nowheel -> mouse wheel zooms Whiteboard proportionally!) */}
          <div className="min-h-0 flex-1 border-b border-white/[0.08] bg-[#0b0e16]">
            <TradingViewChart
              poolAddress={pool.address}
              baseMint={baseMint}
              baseSymbol={baseSymbol}
              symbolLabel={`${baseSymbol} / ${quoteSymbol}`}
              dexLabel={dexLabel}
              spotPrice={spotPrice}
              onLivePriceTick={handleLivePriceTick}
            />
          </div>

          {/* 5-Tab Zero-Scroll Paginated CoinGecko / GeckoTerminal Bottom Explorer (h-[246px]) */}
          <div className="h-[246px] shrink-0 overflow-hidden">
            <TerminalBottomTabs
              poolAddress={pool.address}
              baseMint={baseMint}
              baseSymbol={baseSymbol}
              poolDetail={poolDetail}
              coinOverview={coinOverview}
              onSelectPoolAddress={(addr) => onSelectRelatedPool?.(addr)}
              onSelectMarketCoin={(sym) => onSelectMarketCoin?.(sym)}
            />
          </div>
        </div>

        {/* Right Zero-Scroll Stats + Multi-Window Activity + Security + Jupiter Swap (w-[348px]) */}
        <div
          aria-label={t("Thống kê và hoán đổi", "Stats and swap")}
          className="w-[348px] shrink-0 overflow-hidden border-l border-white/[0.08] bg-[#0e121c]"
        >
          <TerminalRightStats
            open
            pool={pool}
            poolDetail={poolDetail}
            coinOverview={coinOverview}
            detailLoading={detailLoading}
            walletAddress={walletAddress}
            walletProvider={walletProvider}
            onOpenWalletConnect={onOpenWalletConnect}
          />
        </div>
      </div>
    </div>
  );
}

export default ExpandedPoolNodeContent;
