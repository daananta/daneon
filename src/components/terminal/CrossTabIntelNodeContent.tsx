"use client";

import { Minimize2, X } from "lucide-react";
import { useLanguage } from "@/lib/i18n";
import type { SolanaPool } from "@/lib/types";
import {
  WhalePanel,
  buildCrossIntelQuery,
  fetchCrossIntelCached,
  getCachedCrossIntel,
  isCachedCrossIntelFresh,
  type CrossIntelFetchParams,
} from "@/panels/whale/WhalePanel";

export {
  buildCrossIntelQuery,
  fetchCrossIntelCached,
  getCachedCrossIntel,
  isCachedCrossIntelFresh,
  type CrossIntelFetchParams,
};

export interface CrossTabIntelNodeContentProps {
  poolAddress?: string;
  mint?: string;
  symbol?: string;
  fallbackPool?: SolanaPool | null;
  onCollapseToCompact?: () => void;
  onDelete?: () => void;
  onInspectWalletAddress?: (address: string) => void;
}

export function CrossTabIntelNodeContent({
  poolAddress,
  mint,
  symbol,
  fallbackPool,
  onCollapseToCompact,
  onDelete,
  onInspectWalletAddress,
}: CrossTabIntelNodeContentProps) {
  const { t } = useLanguage();

  const headerActions =
    onCollapseToCompact || onDelete ? (
      <>
        {onCollapseToCompact && (
          <button
            type="button"
            title={t("Thu gọn", "Minimize")}
            aria-label={t("Thu gọn", "Minimize")}
            data-collapse-expanded-node="cross-intel"
            onClick={(e) => {
              e.stopPropagation();
              onCollapseToCompact();
            }}
            className="flex h-6 w-6 items-center justify-center rounded-[var(--radius-control)] border border-border bg-surface-1 text-zinc-400 transition-colors hover:border-border-focus hover:bg-surface-3 hover:text-zinc-100"
          >
            <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        )}
        {onDelete && (
          <button
            type="button"
            title={t("Xóa", "Remove")}
            aria-label={t("Xóa", "Remove")}
            onClick={(e) => {
              e.stopPropagation();
              onDelete();
            }}
            className="flex h-6 w-6 items-center justify-center rounded-[var(--radius-control)] border border-border bg-surface-1 text-zinc-400 transition-colors hover:border-down/40 hover:bg-down/10 hover:text-down"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        )}
      </>
    ) : undefined;

  return (
    <WhalePanel
      poolAddress={poolAddress}
      mint={mint}
      symbol={symbol}
      fallbackPool={fallbackPool}
      mode="board"
      onInspectWalletAddress={onInspectWalletAddress}
      headerActions={headerActions}
    />
  );
}

export default CrossTabIntelNodeContent;
