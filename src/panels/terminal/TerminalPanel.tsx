"use client";

import dynamic from "next/dynamic";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { TerminalBottomTabs } from "@/components/terminal/TerminalBottomTabs";
import { TerminalHeaderStrip } from "@/components/terminal/TerminalHeaderStrip";
import { TerminalRightStats } from "@/components/terminal/TerminalRightStats";
import { PanelState } from "@/components/ui/PanelState";
import { useLanguage } from "@/lib/i18n";
import { useLiveMintTick } from "@/lib/live-tick-hub";
import { useWorkbenchStore } from "@/store/workbenchStore";
import type {
  SolanaInjectedProvider,
  SolanaWalletPortfolio,
} from "@/lib/solana-wallet-client";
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
  allPools?: SolanaPool[];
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
  walletPortfolio?: SolanaWalletPortfolio | null;
  onOpenWalletConnect?: () => void;
  onOpenPortfolioTab?: () => void;
  onSelectRelatedPool?: (poolAddress: string, name?: string) => void;
  onSelectMarketCoin?: (symbol: string) => void;
  onSelectPoolForSell?: (poolAddress: string, symbol: string) => void;
  externalSwapAmount?: { amountUsd: number; seq: number } | null;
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
  allPools,
  mode,
  isWatchlisted,
  onToggleWatchlist,
  onCollapseToCompact,
  onLiveTickChange,
  walletAddress,
  walletProvider,
  walletPortfolio = null,
  onOpenWalletConnect,
  onOpenPortfolioTab,
  onSelectRelatedPool,
  onSelectMarketCoin,
  onSelectPoolForSell,
  externalSwapAmount,
  headerActions,
}: TerminalPanelProps) {
  const { t, tk } = useLanguage();
  const storePools = useWorkbenchStore((s) => s.pools);
  const storeSwapAmountPrefill = useWorkbenchStore((s) => s.swapAmountPrefill);
  const lastToastedErrorRef = useRef<string | null>(null);
  const leftColumnRef = useRef<HTMLDivElement | null>(null);
  const [bottomHeightPct, setBottomHeightPct] = useState<number>(38);
  const [isResizingSplit, setIsResizingSplit] = useState<boolean>(false);

  const handleSplitPointerDown = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();

      const container = leftColumnRef.current;
      if (!container) return;

      setIsResizingSplit(true);
      const prevCursor = document.body.style.cursor;
      const prevUserSelect = document.body.style.userSelect;
      document.body.style.cursor = "row-resize";
      document.body.style.userSelect = "none";

      const updateFromClientY = (clientY: number) => {
        const rect = container.getBoundingClientRect();
        if (rect.height <= 0) return;
        const pct = ((rect.bottom - clientY) / rect.height) * 100;
        const clamped = Math.min(65, Math.max(22, Math.round(pct * 10) / 10));
        setBottomHeightPct(clamped);
      };

      const onPointerMove = (moveEvent: PointerEvent) => {
        updateFromClientY(moveEvent.clientY);
      };

      const onPointerUp = () => {
        setIsResizingSplit(false);
        document.body.style.cursor = prevCursor;
        document.body.style.userSelect = prevUserSelect;
        window.removeEventListener("pointermove", onPointerMove);
        window.removeEventListener("pointerup", onPointerUp);
        window.removeEventListener("pointercancel", onPointerUp);
      };

      window.addEventListener("pointermove", onPointerMove);
      window.addEventListener("pointerup", onPointerUp);
      window.addEventListener("pointercancel", onPointerUp);
    },
    []
  );

  const handleSplitKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLDivElement>) => {
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setBottomHeightPct((prev) => Math.min(65, prev + 4));
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        setBottomHeightPct((prev) => Math.max(22, prev - 4));
      } else if (e.key === "Home") {
        e.preventDefault();
        setBottomHeightPct(38);
      }
    },
    []
  );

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

  // Keep global pools store in sync with fresher pool-full 24h% & price so Top Bar matches Chart Sub-Header
  useEffect(() => {
    if (!poolDetail || !poolDetail.address) return;
    const freshChange = poolDetail.priceChangePct?.h24;
    const freshPrice = poolDetail.priceUsd;
    const freshVol = poolDetail.volumeUsd?.h24;
    const freshTvl = poolDetail.reserveUsd;
    const currentPools = useWorkbenchStore.getState().pools;
    const idx = currentPools.findIndex((p) => p.address === poolDetail.address);
    if (idx === -1) return;
    const cur = currentPools[idx];
    const nextChange =
      typeof freshChange === "number" && Number.isFinite(freshChange)
        ? freshChange
        : cur.priceChange24h;
    const nextPrice =
      typeof freshPrice === "number" && Number.isFinite(freshPrice) && freshPrice > 0
        ? freshPrice
        : cur.priceUsd;
    const nextVol =
      typeof freshVol === "number" && Number.isFinite(freshVol) && freshVol > 0
        ? freshVol
        : cur.volume24hUsd;
    const nextTvl =
      typeof freshTvl === "number" && Number.isFinite(freshTvl) && freshTvl > 0
        ? freshTvl
        : cur.reserveUsd;
    if (
      Math.abs(cur.priceChange24h - nextChange) > 0.05 ||
      Math.abs(cur.priceUsd - nextPrice) / Math.max(cur.priceUsd, 1e-9) > 0.002
    ) {
      const updated = [...currentPools];
      updated[idx] = {
        ...cur,
        priceUsd: nextPrice,
        priceChange24h: nextChange,
        volume24hUsd: nextVol,
        reserveUsd: nextTvl,
      };
      useWorkbenchStore.getState().setPools(updated);
    }
  }, [poolDetail]);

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
        {/* Left/Center Column: Live TradingView Chart + Drag-Resize Bar + Bottom Explorer Tabs */}
        <div
          ref={leftColumnRef}
          className="flex min-h-[480px] min-w-0 flex-1 flex-col @4xl:min-h-0 @4xl:overflow-hidden"
        >
          <div className="min-h-[160px] flex-1 bg-surface-0 @4xl:min-h-0">
            <TradingViewChart
              poolAddress={pool.address}
              baseMint={baseMint}
              baseSymbol={baseSymbol}
              symbolLabel={`${baseSymbol} / ${quoteSymbol}`}
              dexLabel={dexLabel}
              spotPrice={effectiveSpotPrice}
              enableWheelZoom={mode === "dock"}
            />
          </div>

          {/* Interactive Horizontal Resize Handle Bar (Hyperliquid-style 3-dot grip) */}
          <div
            role="separator"
            tabIndex={0}
            aria-orientation="horizontal"
            aria-label={t(
              "Kéo để chỉnh chiều cao biểu đồ và bảng giao dịch",
              "Drag to resize chart and trades panel"
            )}
            aria-valuemin={22}
            aria-valuemax={65}
            aria-valuenow={Math.round(bottomHeightPct)}
            data-terminal-split-handle
            onPointerDown={handleSplitPointerDown}
            onDoubleClick={(e) => {
              e.stopPropagation();
              setBottomHeightPct(38);
            }}
            onKeyDown={handleSplitKeyDown}
            className={`group nodrag nopan flex h-2.5 shrink-0 cursor-row-resize items-center justify-center border-y transition-colors select-none ${
              isResizingSplit
                ? "border-border-focus bg-accent/20"
                : "border-border bg-surface-0 hover:bg-accent/15"
            }`}
          >
            <span className="flex items-center gap-1" aria-hidden="true">
              <span
                className={`h-1 w-1 rounded-full transition-colors ${
                  isResizingSplit
                    ? "bg-accent"
                    : "bg-zinc-500 group-hover:bg-accent"
                }`}
              />
              <span
                className={`h-1 w-1 rounded-full transition-colors ${
                  isResizingSplit
                    ? "bg-accent"
                    : "bg-zinc-500 group-hover:bg-accent"
                }`}
              />
              <span
                className={`h-1 w-1 rounded-full transition-colors ${
                  isResizingSplit
                    ? "bg-accent"
                    : "bg-zinc-500 group-hover:bg-accent"
                }`}
              />
            </span>
          </div>

          <div
            className="shrink-0 overflow-hidden bg-surface-1"
            style={{ height: `${bottomHeightPct}%`, minHeight: 150 }}
          >
            <TerminalBottomTabs
              poolAddress={pool.address}
              baseMint={baseMint}
              baseSymbol={baseSymbol}
              poolDetail={poolDetail}
              coinOverview={coinOverview}
              livePriceUsd={effectiveSpotPrice}
              walletAddress={walletAddress}
              walletPortfolio={walletPortfolio}
              onOpenWalletConnect={onOpenWalletConnect}
              onOpenPortfolioTab={onOpenPortfolioTab}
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
            walletPortfolio={walletPortfolio}
            onOpenWalletConnect={onOpenWalletConnect}
            onOpenPortfolioTab={onOpenPortfolioTab}
            onSelectPoolForSell={
              onSelectPoolForSell ??
              ((poolAddr, sym) => {
                if (poolAddr) {
                  onSelectRelatedPool?.(poolAddr, sym);
                } else if (sym) {
                  onSelectMarketCoin?.(sym);
                }
              })
            }
            externalSwapAmount={externalSwapAmount ?? storeSwapAmountPrefill}
            allPools={allPools ?? storePools}
          />
        </div>
      </div>
    </div>
  );
}

export default TerminalPanel;
