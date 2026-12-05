"use client";

import { useMemo, useState } from "react";
import {
  BookmarkPlus,
  Check,
  ClipboardList,
  Code2,
  Copy,
  ExternalLink,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import type { DecisionLogEntry, SolanaPool } from "@/lib/types";
import type { WhiteboardGraphState } from "@/whiteboard/types";
import { buildA2uiGraphMessages } from "@/whiteboard/a2ui-bridge";
import { formatSignedPct, formatTokenPrice } from "@/lib/format";
import { useLanguage } from "@/lib/i18n";
import { PanelState } from "@/components/ui/PanelState";

export interface RightSavedPaneProps {
  graph: WhiteboardGraphState;
  pools: SolanaPool[];
  activePool: SolanaPool | null;
  decisionLog: DecisionLogEntry[];
  onSaveQuickTrade?: () => void;
  onRemovePaperTrade: (id: string) => void;
  onClearPaperTrades: () => void;
}

export function RightSavedPane({
  graph,
  pools,
  activePool,
  decisionLog,
  onSaveQuickTrade,
  onRemovePaperTrade,
  onClearPaperTrades,
}: RightSavedPaneProps) {
  const { t } = useLanguage();
  const [copiedA2ui, setCopiedA2ui] = useState(false);

  const a2uiWireJson = useMemo(() => {
    try {
      return JSON.stringify(buildA2uiGraphMessages(graph, false), null, 2);
    } catch {
      return "[]";
    }
  }, [graph]);

  const handleCopyA2ui = async () => {
    try {
      await navigator.clipboard.writeText(a2uiWireJson);
      setCopiedA2ui(true);
      toast.success(t("Đã sao chép A2UI JSON.", "Copied A2UI JSON."));
      setTimeout(() => setCopiedA2ui(false), 1500);
    } catch {
      toast.error(t("Không thể sao chép vào clipboard.", "Clipboard copy failed."));
    }
  };

  return (
    <div className="daneon-scroll min-h-0 flex-1 space-y-3 overflow-y-auto bg-surface-1 p-3">
      {/* Saved Paper Trades / Decision Log */}
      <section>
        <div className="mb-2 flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-100">
            <ClipboardList className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
            <span>
              {t("Lệnh giấy", "Paper Trades")} ({decisionLog.length})
            </span>
          </div>

          <div className="flex items-center gap-1">
            {onSaveQuickTrade && activePool && (
              <button
                type="button"
                onClick={onSaveQuickTrade}
                title={t(
                  `Lưu lệnh giấy ${activePool.baseSymbol}`,
                  `Save ${activePool.baseSymbol} paper trade`
                )}
                className="inline-flex h-7 items-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface-2 px-2 text-[11px] font-medium text-zinc-200 transition hover:border-border-focus hover:bg-surface-3 hover:text-white"
              >
                <BookmarkPlus className="h-3 w-3 text-accent" aria-hidden="true" />
                <span>{t("Lưu lệnh", "Log Trade")}</span>
              </button>
            )}
            {decisionLog.length > 0 && (
              <button
                type="button"
                onClick={onClearPaperTrades}
                title={t("Xóa tất cả lệnh giấy", "Clear all paper trades")}
                aria-label={t("Xóa tất cả lệnh giấy", "Clear all paper trades")}
                className="inline-flex h-7 w-7 items-center justify-center rounded-[var(--radius-control)] text-zinc-400 transition hover:bg-surface-2 hover:text-down"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}
          </div>
        </div>

        {decisionLog.length === 0 ? (
          <PanelState
            status="empty"
            title={t("Chưa có lệnh giấy nào", "No saved paper trades")}
            description={t(
              "Nhấn Lưu lệnh để ghi lại điểm vào và theo dõi biến động mark-to-market trực tiếp.",
              "Click Log Trade to record an entry price and track live mark-to-market delta."
            )}
          />
        ) : (
          <div className="space-y-2">
            {decisionLog.map((entry) => {
              const livePool = pools.find((p) => p.address === entry.poolAddress);
              const currentPrice = livePool?.priceUsd ?? entry.entryPriceUsd;
              const liveDeltaPct =
                entry.entryPriceUsd > 0
                  ? ((currentPrice - entry.entryPriceUsd) / entry.entryPriceUsd) *
                    100
                  : 0;
              const isInRange =
                currentPrice >= entry.rangeMinPrice &&
                currentPrice <= entry.rangeMaxPrice;

              return (
                <article
                  key={entry.id}
                  className="rounded-[var(--radius-panel)] border border-border bg-surface-2 p-2.5 text-xs"
                >
                  <div className="mb-2 flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 font-semibold text-zinc-100">
                        <span className="truncate">{entry.poolName}</span>
                        <span className="shrink-0 rounded bg-surface-3 px-1.5 py-0.5 font-mono text-[11px] font-normal text-zinc-300">
                          {entry.labMode}
                        </span>
                      </div>
                      <div className="mt-0.5 text-[11px] text-zinc-400">
                        {entry.dexName} ·{" "}
                        {new Date(entry.createdAt).toLocaleString("en-US")}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => onRemovePaperTrade(entry.id)}
                      aria-label={t("Xóa lệnh đã lưu", "Delete saved trade")}
                      className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[var(--radius-control)] text-zinc-400 transition hover:bg-surface-3 hover:text-down"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>

                  <div className="mb-2 grid grid-cols-2 gap-1.5 rounded-[var(--radius-control)] bg-surface-1 p-2 font-mono text-[11px] tabular-nums">
                    <div>
                      <span className="text-zinc-400">{t("Vốn", "Capital")} </span>
                      <span className="text-zinc-100">
                        ${entry.capitalUsd.toLocaleString("en-US")}
                      </span>
                    </div>
                    <div>
                      <span className="text-zinc-400">APR </span>
                      <span className="text-up">{entry.estFeeApr.toFixed(1)}%</span>
                    </div>
                    <div>
                      <span className="text-zinc-400">{t("Giá vào", "Entry")} </span>
                      <span className="text-zinc-100">
                        {formatTokenPrice(entry.entryPriceUsd)}
                      </span>
                    </div>
                    <div>
                      <span className="text-zinc-400">{t("Biến động", "Mark")} </span>
                      <span
                        className={liveDeltaPct >= 0 ? "text-up" : "text-down"}
                      >
                        {formatSignedPct(liveDeltaPct)}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center justify-between text-[11px]">
                    <span className={isInRange ? "text-up" : "text-down"}>
                      {isInRange
                        ? t("Trong biên độ", "In Range")
                        : t("Ngoài biên độ", "Out of Range")}
                    </span>
                    <div className="flex items-center gap-2.5">
                      <a
                        href={entry.jupiterSwapUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-accent hover:underline"
                      >
                        <span>Jupiter</span>
                        <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      </a>
                      <a
                        href={entry.geckoTerminalUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-zinc-400 hover:text-zinc-100"
                      >
                        <span>Pool</span>
                        <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      </a>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* Collapsible A2UI v1.0 Wire Inspector */}
      <section className="rounded-[var(--radius-panel)] border border-border bg-surface-2 p-2.5">
        <details className="daneon-disclosure">
          <summary className="text-xs font-medium text-zinc-200">
            <Code2 className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
            <span>A2UI v1.0 Wire</span>
            <span className="ml-auto font-mono text-[11px] tabular-nums text-zinc-400">
              {graph.nodes.length}
            </span>
          </summary>

          <div className="mt-2.5 space-y-2">
            <div className="flex items-center justify-between text-[11px] text-zinc-400">
              <span>UAX #31 DAG</span>
              <button
                type="button"
                onClick={() => void handleCopyA2ui()}
                title={t("Sao chép JSON", "Copy JSON")}
                aria-label={t("Sao chép JSON", "Copy JSON")}
                className="inline-flex h-7 items-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface-1 px-2 text-[11px] text-zinc-200 transition hover:border-border-focus hover:bg-surface-3"
              >
                {copiedA2ui ? (
                  <Check className="h-3 w-3 text-accent" aria-hidden="true" />
                ) : (
                  <Copy className="h-3 w-3" aria-hidden="true" />
                )}
                <span>{copiedA2ui ? t("Đã chép", "Copied") : t("Sao chép", "Copy")}</span>
              </button>
            </div>

            <pre className="daneon-scroll max-h-72 overflow-auto rounded-[var(--radius-control)] border border-border bg-surface-0 p-2.5 font-mono text-[11px] leading-relaxed text-zinc-300">
              {a2uiWireJson}
            </pre>
          </div>
        </details>
      </section>
    </div>
  );
}
