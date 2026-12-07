"use client";

import { useState } from "react";
import { PieChart, RotateCcw } from "lucide-react";
import {
  formatSignedPct,
  formatSignedUsd,
  formatTokenPrice,
} from "@/lib/format";
import { useLanguage } from "@/lib/i18n";
import type {
  PaperPortfolioStats,
  PaperTradeRecord,
} from "@/lib/paper-wallet";
import { formatSwapOutputAmount } from "./helpers";

export interface QuickSellPositionPayload {
  mint: string;
  symbol: string;
  amount: number;
  poolAddress: string;
  decimals: number;
}

export interface DemoPortfolioMiniProps {
  paperStats: PaperPortfolioStats;
  trades: PaperTradeRecord[];
  baseMint: string;
  onOpenPortfolioTab?: () => void;
  onResetPaperWallet: () => void;
  onQuickSellPosition: (pos: QuickSellPositionPayload) => void;
}

export function DemoPortfolioMini({
  paperStats,
  trades,
  baseMint,
  onOpenPortfolioTab,
  onResetPaperWallet,
  onQuickSellPosition,
}: DemoPortfolioMiniProps) {
  const { t } = useLanguage();
  const [expandedOrderId, setExpandedOrderId] = useState<string | null>(null);

  return (
    <div
      data-testid="paper-portfolio-card"
      className="space-y-2"
    >
      <div className="flex items-center justify-between gap-1.5">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-300">
          {t("Tài sản", "Holdings")}
        </span>
        <div className="flex items-center gap-1">
          {onOpenPortfolioTab && (
            <button
              type="button"
              data-testid="sidebar-open-portfolio-btn"
              onClick={onOpenPortfolioTab}
              title={t("Mở tab Danh mục đầy đủ", "Open full Portfolio tab")}
              className="nodrag nopan inline-flex items-center gap-1 rounded-[var(--radius-control)] border border-accent-solid/40 bg-accent-solid/15 px-1.5 py-0.5 text-[11px] font-medium text-accent transition-colors hover:border-accent-solid hover:bg-accent-solid/25 hover:text-zinc-50"
            >
              <PieChart className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span className="whitespace-nowrap">{t("Mở tab", "Full View")}</span>
            </button>
          )}
          <button
            type="button"
            data-testid="paper-reset-btn"
            onClick={onResetPaperWallet}
            title={t("Đặt lại về $1,000 USDC", "Reset to $1,000 USDC")}
            className="nodrag nopan inline-flex items-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface-2 px-1.5 py-0.5 text-[11px] text-zinc-400 transition-colors hover:border-border-focus hover:bg-surface-3 hover:text-zinc-100"
          >
            <RotateCcw className="h-3 w-3" aria-hidden="true" />
            <span>{t("Đặt lại", "Reset")}</span>
          </button>
        </div>
      </div>

      {/* Flat Hairline Key-Value Holdings Rows (Mẫu 1 — zero nested cards) */}
      <div className="divide-y divide-border/70 border-y border-border/70 font-mono text-[11.5px] tabular-nums">
        <div className="flex items-center justify-between gap-2 py-1.5">
          <span className="font-sans text-[var(--ink-muted)]">
            {t("Tổng vốn", "Total Equity")}
          </span>
          <div className="flex items-center gap-2">
            <span className="font-semibold text-zinc-50">
              $
              {paperStats.totalEquityUsd.toLocaleString("en-US", {
                minimumFractionDigits:
                  Math.abs(
                    paperStats.totalEquityUsd - Math.round(paperStats.totalEquityUsd),
                  ) < 0.005
                    ? 0
                    : 2,
                maximumFractionDigits: 2,
              })}
            </span>
            <span
              className={`text-[11px] font-semibold ${
                paperStats.totalPnlUsd > 0
                  ? "text-up"
                  : paperStats.totalPnlUsd < 0
                    ? "text-down"
                    : "text-zinc-400"
              }`}
            >
              {formatSignedUsd(paperStats.totalPnlUsd)}
            </span>
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 py-1.5">
          <span className="font-sans text-[var(--ink-muted)]">
            {t("USDC khả dụng", "Available USDC")}
          </span>
          <span className="font-semibold text-zinc-200">
            $
            {paperStats.usdcBalance.toLocaleString("en-US", {
              minimumFractionDigits:
                Math.abs(paperStats.usdcBalance - Math.round(paperStats.usdcBalance)) <
                0.005
                  ? 0
                  : 2,
              maximumFractionDigits: 2,
            })}
          </span>
        </div>

        {paperStats.positions.map((pos) => (
          <div
            key={pos.mint}
            className="flex items-center justify-between gap-2 py-1.5"
          >
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="font-semibold text-zinc-100">{pos.symbol}</span>
                <span className="truncate text-[11px] text-[var(--ink-muted)]">
                  ({formatSwapOutputAmount(pos.amount, false)})
                </span>
              </div>
              <div className="text-[10.5px] text-[var(--ink-muted)]">
                {formatTokenPrice(pos.livePriceUsd)} ·{" "}
                <span
                  className={
                    pos.unrealizedPnlUsd >= 0 ? "text-up" : "text-down"
                  }
                >
                  {formatSignedUsd(pos.unrealizedPnlUsd)} (
                  {formatSignedPct(pos.unrealizedPnlPct)})
                </span>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              <span className="font-semibold text-zinc-100">
                $
                {pos.marketValueUsd.toLocaleString("en-US", {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
                })}
              </span>
              <button
                type="button"
                data-testid={`mini-sell-${pos.symbol}`}
                title={
                  pos.mint === baseMint
                    ? t(`Bán ${pos.symbol}`, `Sell ${pos.symbol}`)
                    : t(
                        `Chuyển sang ${pos.symbol} và chuẩn bị bán`,
                        `Switch to ${pos.symbol} and prefill sell`
                      )
                }
                onClick={() =>
                  onQuickSellPosition({
                    mint: pos.mint,
                    symbol: pos.symbol,
                    amount: pos.amount,
                    poolAddress: pos.poolAddress,
                    decimals: pos.decimals,
                  })
                }
                className="nodrag nopan rounded-[3px] border border-down/40 bg-down/10 px-1.5 py-0.5 font-sans text-[10.5px] font-semibold text-down hover:bg-down/20"
              >
                {t("Bán", "Sell")}
              </button>
            </div>
          </div>
        ))}
      </div>

      <details
        data-testid="paper-history-toggle"
        className="daneon-disclosure nodrag nopan border-t border-border pt-1.5 text-[11px]"
      >
        <summary className="font-medium text-zinc-300 hover:text-zinc-100">
          {t(
            `Lịch sử lệnh (${trades.length})`,
            `Order History (${trades.length})`,
          )}
        </summary>
        {trades.length === 0 ? (
          <div className="mt-1.5 text-zinc-500">
            {t("Chưa có lệnh nào.", "No orders placed yet.")}
          </div>
        ) : (
          <div className="daneon-scroll mt-1.5 max-h-48 space-y-1 overflow-y-auto pr-0.5 font-mono text-[11px] tabular-nums">
            {trades.slice(0, 10).map((tr) => {
              const isExpanded = expandedOrderId === tr.id;
              const inSym = tr.side === "buy" ? "USDC" : tr.symbol;
              const outSym = tr.side === "buy" ? tr.symbol : "USDC";
              return (
                <div
                  key={tr.id}
                  className="rounded border border-border bg-surface-2 transition-colors hover:border-border-focus"
                >
                  <button
                    type="button"
                    data-testid={`sidebar-order-row-${tr.id}`}
                    aria-expanded={isExpanded}
                    onClick={() =>
                      setExpandedOrderId((prev) => (prev === tr.id ? null : tr.id))
                    }
                    className="nodrag nopan w-full px-2 py-1 text-left"
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <span
                        className={`font-sans font-semibold ${
                          tr.side === "buy" ? "text-up" : "text-down"
                        }`}
                      >
                        {tr.side === "buy" ? t("MUA", "BUY") : t("BÁN", "SELL")}{" "}
                        {tr.symbol}
                      </span>
                      <span className="text-zinc-100">
                        $
                        {tr.notionalUsd.toLocaleString("en-US", {
                          maximumFractionDigits: 2,
                        })}
                      </span>
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center justify-between gap-1 text-[10px] text-zinc-400">
                      <span>
                        {tr.mainnetSlot !== null
                          ? `Sim Slot #${tr.mainnetSlot.toLocaleString("en-US")}`
                          : t("Mô phỏng Mainnet", "Simulated")}
                        {tr.unitsConsumed !== null
                          ? ` · ${tr.unitsConsumed.toLocaleString("en-US")} CU`
                          : ""}
                      </span>
                      {typeof tr.realizedPnlUsd === "number" && (
                        <span
                          className={
                            tr.realizedPnlUsd >= 0 ? "text-up" : "text-down"
                          }
                        >
                          {formatSignedUsd(tr.realizedPnlUsd)}
                        </span>
                      )}
                    </div>
                  </button>
                  {isExpanded && (
                    <div
                      data-testid="sidebar-order-receipt"
                      className="space-y-1 border-t border-border/70 bg-surface-1/80 px-2 py-1.5 text-[10px] text-zinc-300"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-sans text-zinc-500">
                          {t("Chế độ", "Mode")}
                        </span>
                        <span className="font-sans text-accent">
                          {t(
                            "Mô phỏng Mainnet (Kiểm tra thử)",
                            "Simulated Mainnet Dry-Run",
                          )}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-sans text-zinc-500">
                          {t("Luồng lệnh", "Flow")}
                        </span>
                        <span className="truncate text-zinc-100">
                          {tr.inAmountUi.toLocaleString("en-US", {
                            maximumFractionDigits: 4,
                          })}{" "}
                          {inSym} →{" "}
                          {tr.outAmountUi.toLocaleString("en-US", {
                            maximumFractionDigits: 4,
                          })}{" "}
                          {outSym}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-sans text-zinc-500">
                          {t("Tuyến DEX", "Route")}
                        </span>
                        <span className="truncate text-zinc-200">
                          {tr.routeLabels.length > 0
                            ? tr.routeLabels.join(" → ")
                            : "Jupiter"}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-sans text-zinc-500">
                          {t("Trượt giá", "Impact")}
                        </span>
                        <span>{tr.priceImpactPct.toFixed(2)}%</span>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </details>
    </div>
  );
}
