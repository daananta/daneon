"use client";

import { Minimize2, X } from "lucide-react";
import { useLanguage } from "@/lib/i18n";
import {
  ComparePanel,
  buildMultiCompareQuery,
  fetchMultiCompareCached,
  getCachedMultiCompare,
  isCachedMultiCompareFresh,
  type MultiCompareFetchParams,
} from "@/panels/compare/ComparePanel";

export {
  buildMultiCompareQuery,
  fetchMultiCompareCached,
  getCachedMultiCompare,
  isCachedMultiCompareFresh,
  type MultiCompareFetchParams,
};

export interface MultiCompareNodeContentProps {
  symbols?: string[];
  preset?: "ai-meme" | "rwa" | "top";
  title?: string;
  onCollapseToCompact?: () => void;
  onDelete?: () => void;
}

export function MultiCompareNodeContent({
  symbols,
  preset,
  title,
  onCollapseToCompact,
  onDelete,
}: MultiCompareNodeContentProps) {
  const { t } = useLanguage();

  const headerActions =
    onCollapseToCompact || onDelete ? (
      <>
        {onCollapseToCompact && (
          <button
            type="button"
            title={t("Thu gọn", "Minimize")}
            aria-label={t("Thu gọn", "Minimize")}
            data-collapse-expanded-node="multi-compare"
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
    <ComparePanel
      symbols={symbols}
      preset={preset}
      title={title}
      mode="board"
      headerActions={headerActions}
    />
  );
}

export default MultiCompareNodeContent;
