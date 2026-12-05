"use client";

import dynamic from "next/dynamic";
import { useEffect, useMemo, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { TerminalBottomTabs } from "@/components/terminal/TerminalBottomTabs";
import { TerminalHeaderStrip } from "@/components/terminal/TerminalHeaderStrip";
import { TerminalRightStats } from "@/components/terminal/TerminalRightStats";
import { PanelState } from "@/components/ui/PanelState";
import { useLanguage } from "@/lib/i18n";
import { useLiveMintTick } from "@/lib/live-tick-hub";
import type { SolanaInjectedProvider } from "@/lib/solana-wallet-client";
import type { SolanaPool } from "@/lib/types";
import type { TerminalCoinOverview, TerminalPoolDetail } from "@/terminal/types";

const TradingViewChart = dynamic(
  () => import("@/components/terminal/TradingViewChart"),
  {
    ssr: false,
    loading: () => (
      <div className="flex h-full w-full items-center justify-center bg-surface-0 p-4">
        <PanelState status="loading" title="TradingView" compact />
      </div>
    ),
  }
);

export interface TerminalPanelProps {
  pool: SolanaPool;
  mode: "dock" | "board";
  isWatchlisted: boolean;
  onToggleWatchlist: () => void;
  onCollapseToCompact?: () => void;
  onLiveTickChange?: (tick: {
    priceUsd: number;
    direction: "up" | "down" | "flat";
  }) => void;
  walletAddress?: string | null;
  walletProvider?: SolanaInjectedProvider | null;
  onOpenWalletConnect?: () => void;
  onSelectRelatedPool?: (poolAddress: string, name?: string) => void;
  onSelectMarketCoin?: (symbol: string) => void;
  headerActions?: React.ReactNode;
}

interface PoolFullPayload {
  poolDetail: TerminalPoolDetail | null;
  coinOverview: TerminalCoinOverview | null;
}

async function fetchPoolFull(poolAddress: string): Promise<PoolFullPayload> {
  const res = await fetch(
    `/api/terminal/pool-full?pool=${encodeURIComponent(poolAddress)}`
  );
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  const json = (await res.json()) as {
    poolDetail?: TerminalPoolDetail | null;
    coinOverview?: TerminalCoinOverview | null;
  };
  return {
    poolDetail: json.poolDetail ?? null,
    coinOverview: json.coinOverview ?? null,
  };
}

export function TerminalPanel({
  pool,
  mode,
  isWatchlisted,
  onToggleWatchlist,
  onCollapseToCompact,
  onLiveTickChange,
  walletAddress,
  walletProvider,
  onOpenWalletConnect,
  onSelectRelatedPool,
  onSelectMarketCoin,
  headerActions,
}: TerminalPanelProps) {
  const { t, tk } = useLanguage();
  const lastToastedErrorRef = useRef<string | null>(null);

  const {
    data: poolFullData,
    isLoading,
    isError,
    error,
    dataUpdatedAt,
    refetch,
  } = useQuery<PoolFullPayload, Error>({
    queryKey: ["terminal-pool-full", pool.address],
    queryFn: () => fetchPoolFull(pool.address),
    enabled: Boolean(pool.address),
    staleTime: 30_000,
    retry: 1,
  });

  useEffect(() => {
    if (!isError || !error) {
      lastToastedErrorRef.current = null;
      return;
    }
    const sig = `${pool.address}:${error.message}`;
    if (lastToastedErrorRef.current === sig) return;
    lastToastedErrorRef.current = sig;
    toast.error(`${tk("apiError")} (${pool.baseSymbol}): ${error.message}`);
  }, [isError, error, pool.address, pool.baseSymbol, tk]);

  const poolDetail = poolFullData?.poolDetail ?? null;
  const coinOverview = poolFullData?.coinOverview ?? null;
  const detailLoading = isLoading && poolDetail === null;

  const baseSymbol = poolDetail?.baseToken.symbol ?? pool.baseSymbol;
  const quoteSymbol = poolDetail?.quoteToken.symbol ?? pool.quoteSymbol;
  const baseMint = poolDetail?.baseToken.address ?? pool.baseMint;
  const spotPrice = poolDetail?.priceUsd ?? pool.priceUsd;
  const dexLabel = poolDetail?.dexName ?? pool.dexName;

  const liveTick = useLiveMintTick(baseMint);

  useEffect(() => {
    if (
      onLiveTickChange &&
      liveTick.priceUsd !== null &&
      Number.isFinite(liveTick.priceUsd) &&
      liveTick.priceUsd > 0
    ) {
      onLiveTickChange({
        priceUsd: liveTick.priceUsd,
        direction: liveTick.direction ?? "flat",
      });
    }
  }, [liveTick.priceUsd, liveTick.direction, onLiveTickChange]);

  const effectiveSpotPrice = useMemo(
    () => (liveTick.priceUsd !== null ? liveTick.priceUsd : spotPrice),
    [liveTick.priceUsd, spotPrice]
  );

  return (
    <div
      data-expanded-pool-node={pool.address}
      data-panel-mode={mode}
      className="@container flex h-full w-full flex-col overflow-hidden bg-surface-1 text-zinc-100"
    >
      <div className="flex shrink-0 items-center border-b border-border bg-surface-2">
        <div className="min-w-0 flex-1">
          <TerminalHeaderStrip
            inCanvas={mode === "board"}
            pool={pool}
            poolDetail={poolDetail}
            coinOverview={coinOverview}
            loading={detailLoading}
            isWatchlisted={isWatchlisted}
            onToggleWatchlist={onToggleWatchlist}
            onClose={headerActions ? undefined : onCollapseToCompact}
            livePriceUsd={liveTick.priceUsd}
            liveTickDirection={liveTick.direction}
            updatedAt={liveTick.updatedAt ?? (dataUpdatedAt || null)}
            isStale={isError}
          />
        </div>
        {headerActions && (
          <div className="nodrag nopan flex shrink-0 items-center border-l border-border px-2">
            {headerActions}
          </div>
        )}
      </div>

      {isError && error && (
        <div className="shrink-0 border-b border-border bg-surface-1 px-3 py-1.5">
          <PanelState
            status="error"
            compact
            title={tk("apiError")}
            description={error.message}
            updatedAt={dataUpdatedAt || null}
            onRetry={() => void refetch()}
          />
        </div>
      )}

      {/* Responsive Split Body: Side-by-side at @4xl (>=896px), cleanly stacked on narrower resizes */}
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto daneon-scroll @4xl:flex-row @4xl:overflow-hidden">
        {/* Left/Center Column: Live TradingView Chart + Bottom Explorer Tabs */}
        <div className="flex min-w-0 flex-1 flex-col @4xl:min-h-0 @4xl:overflow-hidden">
          <div className="min-h-[240px] flex-1 border-b border-border bg-surface-0 @4xl:min-h-0">
            <TradingViewChart
              poolAddress={pool.address}
              baseMint={baseMint}
              baseSymbol={baseSymbol}
              symbolLabel={`${baseSymbol} / ${quoteSymbol}`}
              dexLabel={dexLabel}
              spotPrice={effectiveSpotPrice}
            />
          </div>

          <div className="h-[240px] shrink-0 overflow-hidden bg-surface-1">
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

        {/* Right Stats + Multi-Window Activity + Security + Jupiter Swap */}
        <div
          aria-label={t("Thống kê và hoán đổi", "Stats and swap")}
          className="w-full shrink-0 border-t border-border bg-surface-1 @4xl:h-full @4xl:w-[340px] @4xl:overflow-hidden @4xl:border-l @4xl:border-t-0"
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

export default TerminalPanel;
