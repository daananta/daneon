"use client";

import React from "react";
import type {
  SolanaInjectedProvider,
  SolanaWalletPortfolio,
} from "@/lib/solana-wallet-client";
import type { SolanaPool } from "@/lib/types";
import type { WhiteboardNodeItem } from "@/whiteboard/types";
import { ComparePanel } from "./compare/ComparePanel";
import { ExecutionFlowPanel } from "./execution/ExecutionFlowPanel";
import { GenUiPanel } from "./genui/GenUiPanel";
import { QuantPanel } from "./quant/QuantPanel";
import { TerminalPanel } from "./terminal/TerminalPanel";
import { WhalePanel } from "./whale/WhalePanel";

export interface PanelRendererProps {
  node: WhiteboardNodeItem;
  pool: SolanaPool;
  allPools: SolanaPool[];
  allNodes?: WhiteboardNodeItem[];
  mode: "dock" | "board";
  onUpdateNode: (
    nodeId: string,
    updater: (prev: WhiteboardNodeItem) => WhiteboardNodeItem
  ) => void;
  onRemoveNode?: (nodeId: string) => void;
  onBranchNode?: (nodeId: string) => void;
  onEvolveGenUi?: (nodeId: string) => void;
  onFocusNode?: (nodeId: string) => void;
  onOpenExecutionFlow?: (nodeId: string) => void;
  onApplyAmountToSwap?: (amountUsd: number, poolAddress?: string, symbol?: string) => void;
  onRunPrompt?: (prompt: string) => void;
  onOpenPortfolio?: () => void;
  walletAddress?: string | null;
  walletProvider?: SolanaInjectedProvider | null;
  walletPortfolio?: SolanaWalletPortfolio | null;
  externalSwapAmount?: { amountUsd: number; seq: number } | null;
  onOpenWalletConnect?: () => void;
  isWatchlisted?: (poolAddress: string) => boolean;
  onToggleWatchlist?: (pool: SolanaPool) => void;
  onSelectRelatedPool?: (poolAddress: string, name?: string) => void;
  onSelectMarketCoin?: (symbol: string) => void;
  onInspectWalletAddress?: (address: string) => void;
  /** Optional panel header actions */
  headerActions?: React.ReactNode;
  /** Optional Board-mode collapse handler for pool-root TerminalPanel */
  onCollapseToCompact?: () => void;
}

export function PanelRenderer({
  node,
  pool,
  allPools,
  allNodes,
  mode,
  onUpdateNode,
  onEvolveGenUi,
  onFocusNode,
  onOpenExecutionFlow,
  onApplyAmountToSwap,
  onRunPrompt,
  onOpenPortfolio,
  walletAddress,
  walletProvider,
  walletPortfolio,
  externalSwapAmount,
  onOpenWalletConnect,
  isWatchlisted,
  onToggleWatchlist,
  onSelectRelatedPool,
  onSelectMarketCoin,
  onInspectWalletAddress,
  headerActions,
  onCollapseToCompact,
}: PanelRendererProps): React.ReactNode {
  const resolvedPool =
    (node.poolAddress
      ? allPools.find((p) => p.address === node.poolAddress)
      : undefined) ?? pool;

  switch (node.kind) {
    case "pool-root":
      return (
        <TerminalPanel
          pool={resolvedPool}
          allPools={allPools}
          mode={mode}
          isWatchlisted={Boolean(isWatchlisted?.(resolvedPool.address))}
          onToggleWatchlist={() => onToggleWatchlist?.(resolvedPool)}
          onCollapseToCompact={onCollapseToCompact}
          walletAddress={walletAddress}
          walletProvider={walletProvider}
          walletPortfolio={walletPortfolio}
          onOpenWalletConnect={onOpenWalletConnect}
          onOpenPortfolioTab={onOpenPortfolio}
          onSelectRelatedPool={onSelectRelatedPool}
          onSelectMarketCoin={onSelectMarketCoin}
          onSelectPoolForSell={(poolAddr, sym) => {
            if (poolAddr) {
              onSelectRelatedPool?.(poolAddr, sym);
            } else if (sym) {
              onSelectMarketCoin?.(sym);
            }
          }}
          externalSwapAmount={externalSwapAmount}
          headerActions={headerActions}
        />
      );

    case "whale-catalyst":
      return (
        <WhalePanel
          poolAddress={node.whaleConfig?.poolAddress || node.poolAddress || resolvedPool.address}
          mint={node.whaleConfig?.mint || resolvedPool.baseMint}
          symbol={node.whaleConfig?.symbol || resolvedPool.baseSymbol}
          fallbackPool={resolvedPool}
          mode={mode}
          onInspectWalletAddress={onInspectWalletAddress}
          headerActions={headerActions}
        />
      );

    case "multi-compare":
      return (
        <ComparePanel
          symbols={node.compareConfig?.symbols}
          preset={node.compareConfig?.preset}
          title={node.compareConfig?.title || node.title}
          mode={mode}
          headerActions={headerActions}
        />
      );

    case "genui-app":
      return (
        <GenUiPanel
          node={node}
          title={node.title}
          spec={node.genUiApp}
          values={node.genUiValues ?? {}}
          pool={resolvedPool}
          mode={mode}
          onChangeValue={(key, value) =>
            onUpdateNode(node.id, (prev) => ({
              ...prev,
              genUiValues: {
                ...(prev.genUiValues ?? {}),
                [key]: value,
              },
            }))
          }
          onResetValues={() =>
            onUpdateNode(node.id, (prev) => ({
              ...prev,
              genUiValues: {},
            }))
          }
          onEvolveGenUi={
            onEvolveGenUi ? () => onEvolveGenUi(node.id) : undefined
          }
          onOpenExecutionFlow={
            onOpenExecutionFlow ? () => onOpenExecutionFlow(node.id) : undefined
          }
          onApplyAmountToSwap={onApplyAmountToSwap}
          onRunPrompt={onRunPrompt}
          onOpenPortfolio={onOpenPortfolio}
          walletAddress={walletAddress}
          walletProvider={walletProvider}
          onOpenWalletConnect={onOpenWalletConnect}
          headerActions={headerActions}
        />
      );

    case "execution-flow":
      return (
        <ExecutionFlowPanel
          node={node}
          pool={resolvedPool}
          allNodes={allNodes ?? []}
          allPools={allPools}
          walletAddress={walletAddress}
          walletProvider={walletProvider}
          onOpenWalletConnect={onOpenWalletConnect}
          onFocusNode={onFocusNode}
          onApplyAmountToSwap={onApplyAmountToSwap}
          onOpenPortfolio={onOpenPortfolio}
        />
      );

    case "new-tab":
    case "portfolio":
      return null;

    default:
      return (
        <QuantPanel
          node={node}
          pool={resolvedPool}
          mode={mode}
          onUpdateNode={onUpdateNode}
          headerActions={headerActions}
        />
      );
  }
}

export default PanelRenderer;
