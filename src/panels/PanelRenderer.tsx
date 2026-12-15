"use client";

import React from "react";
import dynamic from "next/dynamic";
import type {
  SolanaInjectedProvider,
  SolanaWalletPortfolio,
} from "@/lib/solana-wallet-client";
import type { SolanaPool } from "@/lib/types";
import type { WhiteboardNodeItem } from "@/whiteboard/types";
import { TerminalPanel } from "./terminal/TerminalPanel";

function ObsidianPanelSkeleton() {
  return (
    <div
      role="status"
      aria-label="Loading panel"
      className="flex h-full w-full flex-col gap-3 bg-surface-1 p-4"
    >
      <div className="flex items-center justify-between gap-3 border-b border-border pb-3">
        <div className="h-4 w-40 animate-pulse rounded bg-surface-2" />
        <div className="h-6 w-20 animate-pulse rounded bg-surface-2" />
      </div>
      <div className="grid grid-cols-3 gap-2.5">
        <div className="h-16 animate-pulse rounded-[var(--radius-panel)] border border-border bg-surface-2/70" />
        <div className="h-16 animate-pulse rounded-[var(--radius-panel)] border border-border bg-surface-2/70" />
        <div className="h-16 animate-pulse rounded-[var(--radius-panel)] border border-border bg-surface-2/70" />
      </div>
      <div className="min-h-[120px] flex-1 animate-pulse rounded-[var(--radius-panel)] border border-border bg-surface-2/50" />
    </div>
  );
}

const ComparePanel = dynamic(
  () => import("./compare/ComparePanel").then((m) => m.ComparePanel),
  { ssr: false, loading: () => <ObsidianPanelSkeleton /> }
);
const ExecutionFlowPanel = dynamic(
  () => import("./execution/ExecutionFlowPanel").then((m) => m.ExecutionFlowPanel),
  { ssr: false, loading: () => <ObsidianPanelSkeleton /> }
);
const GenUiPanel = dynamic(
  () => import("./genui/GenUiPanel").then((m) => m.GenUiPanel),
  { ssr: false, loading: () => <ObsidianPanelSkeleton /> }
);
const QuantPanel = dynamic(
  () => import("./quant/QuantPanel").then((m) => m.QuantPanel),
  { ssr: false, loading: () => <ObsidianPanelSkeleton /> }
);
const WhalePanel = dynamic(
  () => import("./whale/WhalePanel").then((m) => m.WhalePanel),
  { ssr: false, loading: () => <ObsidianPanelSkeleton /> }
);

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
  onEvolveGenUi?: (nodeId: string) => void;
  onFocusNode?: (nodeId: string) => void;
  onOpenExecutionFlow?: (nodeId: string) => void;
  onApplyAmountToSwap?: import("@/terminal/swap-prefill").ApplyUsdcBuy;
  onRunPrompt?: (prompt: string) => void;
  onRefreshPlan?: (prompt: string, target: import("@/lib/genui/types").RefreshPlanTarget) => void;
  onOpenPortfolio?: () => void;
  walletAddress?: string | null;
  walletProvider?: SolanaInjectedProvider | null;
  walletPortfolio?: SolanaWalletPortfolio | null;
  externalSwapAmount?: import("@/store/workbenchStore").SwapAmountPrefill | null;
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
  onRemoveNode,
  onEvolveGenUi,
  onFocusNode,
  onOpenExecutionFlow,
  onApplyAmountToSwap,
  onRunPrompt,
  onRefreshPlan,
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

    case "whale-catalyst": {
      const config = node.whaleConfig;
      const requestedPool = config?.poolAddress || (!config?.symbol && !config?.mint ? node.poolAddress : undefined);
      const matches = (!config?.symbol || config.symbol.toUpperCase() === resolvedPool.baseSymbol.toUpperCase()) &&
        (!config?.mint || config.mint === resolvedPool.baseMint) &&
        (!requestedPool || requestedPool === resolvedPool.address);
      const fallback = matches ? resolvedPool : null;
      return (
        <WhalePanel
          poolAddress={requestedPool || fallback?.address}
          mint={config?.mint || fallback?.baseMint}
          symbol={config?.symbol || fallback?.baseSymbol}
          fallbackPool={fallback}
          mode={mode}
          onInspectWalletAddress={onInspectWalletAddress}
          headerActions={headerActions}
        />
      );
    }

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
          onRefreshPlan={onRefreshPlan}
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
          onRunPrompt={onRunPrompt}
          onRefreshPlan={onRefreshPlan}
        />
      );

    case "new-tab":
    case "portfolio":
      return null;

    default:
      return (
        <QuantPanel
          node={node}
          onClose={onRemoveNode ? () => onRemoveNode(node.id) : undefined}
        />
      );
  }
}

export default PanelRenderer;
