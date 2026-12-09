"use client";

import { useState } from "react";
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
  onQuickSellPosition: (pos: QuickSellPositionPayload) => void;
}

function tokenDotColor(symbol: string): string {
  const sym = symbol.trim().toUpperCase();
  if (sym === "SOL" || sym === "WSOL" || sym === "JITOSOL" || sym === "MSOL") {
    return "#60a5fa";
  }
  if (sym === "PAXG" || sym === "XAUT") return "#f59e0b";
  if (sym === "CBBTC" || sym === "WBTC" || sym === "BTC") return "#fb923c";
  if (sym === "WETH" || sym === "ETH") return "#38bdf8";
  if (sym === "USDC" || sym === "USDT" || sym === "PYUSD") return "#22d3ee";
  return "#34d399";
}

function formatWalletQty(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return "0";
  const abs = Math.abs(amount);
  if (abs >= 1_000_000_000) return `${(amount / 1_000_000_000).toFixed(2)}B`;
  if (abs >= 1_000_000) return `${(amount / 1_000_000).toFixed(2)}M`;
  if (abs >= 10_000) return `${(amount / 1_000).toFixed(2)}K`;
  if (abs >= 100) return amount.toLocaleString("en-US", { maximumFractionDigits: 2 });
  if (abs >= 1) return amount.toLocaleString("en-US", { maximumFractionDigits: 2 });
  return Number(amount.toPrecision(4)).toString();
}

function formatShortTime(iso: string, locale: "vi" | "en"): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString(locale === "vi" ? "vi-VN" : "en-US", {
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function DemoPortfolioMini({
  paperStats,
  trades,
  baseMint,
  onOpenPortfolioTab,
  onQuickSellPosition,
}: DemoPortfolioMiniProps) {
  const { locale, t } = useLanguage();
  const [expandedOrderId, setExpandedOrderId] = useState<string | null>(null);

  // Align Total Equity & Total PnL to exact displayed cent rows (Available USDC + Σ Position $)
  // so sub-cent rounding tails never create a confusing 1¢ mismatch between Total Equity and its breakdown.
  const usdcCents = Math.round(paperStats.usdcBalance * 100);
  const displayedUsdcBalance = usdcCents / 100;
  const positionsCents = paperStats.positions.reduce(
    (sum, pos) => sum + Math.round(pos.marketValueUsd * 100),
    0,
  );
  const displayedEquityCents = usdcCents + positionsCents;
  const displayedEquityUsd = displayedEquityCents / 100;
  const depositedCents = Math.round(paperStats.depositedUsdc * 100);
  const displayedTotalPnlUsd = (displayedEquityCents - depositedCents) / 100;
  const hasNonZeroTotalPnl = Math.abs(displayedTotalPnlUsd) >= 0.005;

  const formatCompactUsd = (val: number) =>
    `$${val.toLocaleString("en-US", {
      minimumFractionDigits: Math.abs(val - Math.round(val)) < 0.005 ? 0 : 2,
      maximumFractionDigits: 2,
    })}`;

  return (
    <div data-testid="paper-portfolio-card" className="space-y-3">
      {/* Header: Tài sản | Danh mục → */}
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
          {t("Tài sản", "Holdings")}
        </span>
        {onOpenPortfolioTab && (
          <button
            type="button"
            data-testid="sidebar-open-portfolio-btn"
            onClick={onOpenPortfolioTab}
            title={t("Mở Danh mục", "Open Portfolio")}
            className="nodrag nopan inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium text-zinc-300 transition-colors hover:text-zinc-100"
          >
            <span className="whitespace-nowrap">
              {t("Danh mục", "Portfolio")} →
            </span>
          </button>
        )}
      </div>

      {/* Flat 2-Col Balance Strip (Hyperliquid/Phantom hairline — zero nested box soup) */}
      <div className="grid grid-cols-2 divide-x divide-border border-y border-border py-2.5">
        <div className="pr-3">
          <div className="text-[11px] font-medium text-[var(--ink-secondary)]">
            {t("Tổng tài sản", "Total Equity")}
          </div>
          <div className="mt-1 font-mono text-sm font-semibold tabular-nums text-zinc-50">
            {formatCompactUsd(displayedEquityUsd)}
          </div>
          {hasNonZeroTotalPnl && (
            <div
              className={`mt-0.5 font-mono text-[10.5px] font-medium tabular-nums ${
                displayedTotalPnlUsd > 0 ? "text-up" : "text-down"
              }`}
            >
              {formatSignedUsd(displayedTotalPnlUsd)}
            </div>
          )}
        </div>

        <div className="pl-3">
          <div className="text-[11px] font-medium text-[var(--ink-secondary)]">
            {t("USDC khả dụng", "Available USDC")}
          </div>
          <div className="mt-1 font-mono text-sm font-semibold tabular-nums text-zinc-100">
            {formatCompactUsd(displayedUsdcBalance)}
          </div>
        </div>
      </div>

      {/* Flat Minimalist Asset Rows (divide-y hairlines, NO box-in-box cards, NO live unit price) */}
      {paperStats.positions.length > 0 ? (
        <div className="divide-y divide-border/70">
          {paperStats.positions.map((pos) => {
            const hasPositionPnl = Math.abs(pos.unrealizedPnlUsd) >= 0.005;
            const displayedPosValueUsd = Math.round(pos.marketValueUsd * 100) / 100;
            return (
              <div
                key={pos.mint}
                className="flex items-center justify-between gap-2 py-2"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    aria-hidden="true"
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{ backgroundColor: tokenDotColor(pos.symbol) }}
                  />
                  <div className="min-w-0 truncate">
                    <span className="text-xs font-semibold text-zinc-100">
                      {pos.symbol}
                    </span>
                    <span className="ml-1 font-mono text-[11px] tabular-nums text-zinc-400">
                      · {formatWalletQty(pos.amount)}
                    </span>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  <div className="text-right font-mono tabular-nums leading-tight">
                    <div className="text-xs font-semibold text-zinc-100">
                      $
                      {displayedPosValueUsd.toLocaleString("en-US", {
                        minimumFractionDigits: 2,
                        maximumFractionDigits: 2,
                      })}
                    </div>
                    {hasPositionPnl && (
                      <div
                        className={`mt-0.5 text-[10.5px] font-medium ${
                          pos.unrealizedPnlUsd > 0 ? "text-up" : "text-down"
                        }`}
                      >
                        {formatSignedUsd(pos.unrealizedPnlUsd)} (
                        {formatSignedPct(pos.unrealizedPnlPct)})
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    data-testid={`mini-sell-${pos.symbol}`}
                    title={
                      pos.mint === baseMint
                        ? t(`Bán ${pos.symbol}`, `Sell ${pos.symbol}`)
                        : t(
                            `Chuyển sang ${pos.symbol} và chuẩn bị bán`,
                            `Switch to ${pos.symbol} and prefill sell`,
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
                    className="nodrag nopan inline-flex h-6 cursor-pointer items-center rounded-[var(--radius-control)] border border-down/35 bg-down/10 px-2 font-sans text-[11px] font-semibold text-down transition-colors hover:bg-down/20"
                  >
                    {t("Bán", "Sell")}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="py-2 text-center text-[11px] text-zinc-400">
          {t("Chưa nắm giữ token nào.", "No token positions held yet.")}
        </div>
      )}

      {/* Flat Order History Accordion (divide-y hairlines — zero nested box soup) */}
      <details
        data-testid="paper-history-toggle"
        className="daneon-disclosure nodrag nopan border-t border-border pt-2.5 text-[11px]"
      >
        <summary className="font-medium text-zinc-300 hover:text-zinc-100">
          {t(
            `Lịch sử lệnh (${trades.length})`,
            `Order History (${trades.length})`,
          )}
        </summary>
        {trades.length === 0 ? (
          <div className="mt-2 text-zinc-400">
            {t("Chưa có lệnh nào.", "No orders placed yet.")}
          </div>
        ) : (
          <div className="daneon-scroll mt-1.5 max-h-52 divide-y divide-border/70 overflow-y-auto pr-0.5 font-mono text-[11px] tabular-nums">
            {trades.slice(0, 10).map((tr) => {
              const isExpanded = expandedOrderId === tr.id;
              const inSym = tr.side === "buy" ? "USDC" : tr.symbol;
              const outSym = tr.side === "buy" ? tr.symbol : "USDC";
              const tokenQty = tr.side === "buy" ? tr.outAmountUi : tr.inAmountUi;
              const shortTime = formatShortTime(tr.timestamp, locale);
              return (
                <div key={tr.id}>
                  <button
                    type="button"
                    data-testid={`sidebar-order-row-${tr.id}`}
                    aria-expanded={isExpanded}
                    onClick={() =>
                      setExpandedOrderId((prev) => (prev === tr.id ? null : tr.id))
                    }
                    className="nodrag nopan w-full cursor-pointer py-2 text-left transition-colors hover:bg-surface-2/40"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`shrink-0 font-sans font-semibold ${
                          tr.side === "buy" ? "text-up" : "text-down"
                        }`}
                      >
                        {tr.side === "buy" ? t("Mua", "Buy") : t("Bán", "Sell")}
                      </span>
                      <span className="min-w-0 truncate text-right font-mono text-[11px] tabular-nums">
                        <span className="text-zinc-300">
                          {formatWalletQty(tokenQty)} {tr.symbol}
                        </span>
                        <span className="mx-1 text-zinc-500" aria-hidden="true">
                          ·
                        </span>
                        <span className="font-semibold text-zinc-100">
                          {formatCompactUsd(tr.notionalUsd)}
                        </span>
                      </span>
                    </div>
                    <div className="mt-0.5 flex items-center justify-between gap-2 text-[10.5px] text-zinc-400">
                      <span>{shortTime || "—"}</span>
                      {typeof tr.realizedPnlUsd === "number" &&
                        Math.abs(tr.realizedPnlUsd) >= 0.005 && (
                          <span
                            className={
                              tr.realizedPnlUsd > 0 ? "text-up" : "text-down"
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
                      className="mb-1.5 space-y-1 border-l-2 border-border bg-surface-0/70 py-1.5 pl-2.5 pr-1.5 text-[10.5px] text-zinc-300"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-sans text-zinc-400">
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
                      {tr.effectivePriceUsd > 0 && (
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-sans text-zinc-400">
                            {t("Giá khớp", "Exec. Price")}
                          </span>
                          <span className="truncate text-zinc-100">
                            {formatTokenPrice(tr.effectivePriceUsd)}
                          </span>
                        </div>
                      )}
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-sans text-zinc-400">
                          {t("Tuyến DEX", "Route")}
                        </span>
                        <span className="truncate text-zinc-200">
                          {tr.routeLabels.length > 0
                            ? tr.routeLabels.join(" → ")
                            : "Jupiter"}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-sans text-zinc-400">
                          {t("Trượt giá", "Impact")}
                        </span>
                        <span>{tr.priceImpactPct.toFixed(2)}%</span>
                      </div>
                      {(tr.mainnetSlot !== null || tr.unitsConsumed !== null) && (
                        <div className="flex items-center justify-between gap-2 text-zinc-400">
                          <span className="font-sans">Slot / CU</span>
                          <span>
                            {tr.mainnetSlot !== null
                              ? `#${tr.mainnetSlot.toLocaleString("en-US")}`
                              : "—"}
                            {tr.unitsConsumed !== null
                              ? ` · ${tr.unitsConsumed.toLocaleString("en-US")} CU`
                              : ""}
                          </span>
                        </div>
                      )}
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
