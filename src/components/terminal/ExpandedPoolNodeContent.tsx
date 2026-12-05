"use client";

import type { SolanaInjectedProvider } from "@/lib/solana-wallet-client";
import type { SolanaPool } from "@/lib/types";
import { TerminalPanel } from "@/panels/terminal/TerminalPanel";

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
  return (
    <TerminalPanel
      pool={pool}
      mode="board"
      isWatchlisted={isWatchlisted}
      onToggleWatchlist={onToggleWatchlist}
      onCollapseToCompact={onCollapseToCompact}
      onLiveTickChange={onLiveTickChange}
      walletAddress={walletAddress}
      walletProvider={walletProvider}
      onOpenWalletConnect={onOpenWalletConnect}
      onSelectRelatedPool={onSelectRelatedPool}
      onSelectMarketCoin={onSelectMarketCoin}
    />
  );
}

export default ExpandedPoolNodeContent;
