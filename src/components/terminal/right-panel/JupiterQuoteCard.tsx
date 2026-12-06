"use client";

import type { RefObject, SyntheticEvent } from "react";
import * as Popover from "@radix-ui/react-popover";
import { ArrowRight, ChevronDown, RefreshCw } from "lucide-react";
import { PanelState } from "@/components/ui/PanelState";
import { formatTokenPrice } from "@/lib/format";
import { useLanguage } from "@/lib/i18n";
import type { JupiterLiveQuote } from "@/lib/solana-onchain";
import { PRIORITY_FEE_TIERS, type PriorityFeeTier } from "@/lib/swap-utils";
import { formatSwapOutputAmount } from "./helpers";

export interface JupiterQuoteCardProps {
  isBuySide: boolean;
  baseSymbol: string;
  quoteSymbol: string;
  activeQuoteAsset: "USDC" | "SOL";
  jupiterQuote: JupiterLiveQuote | null;
  jupiterError: string | null;
  isQuoteFetching: boolean;
  quoteIsFreshForAmount: boolean;
  activeInputAmountUi: number;
  quoteCountdownSec: number;
  onRefreshQuote: () => void;
  routePopoverOpen: boolean;
  onRoutePopoverOpenChange: (open: boolean) => void;
  routeTriggerRef: RefObject<HTMLButtonElement | null>;
  routeContentRef: RefObject<HTMLDivElement | null>;
  routeLabelText: string;
  slippageLabel: string;
  priorityFeeTier: PriorityFeeTier;
  jitoMev: boolean;
  rawQuoteRate: number;
  effectiveQuoteRateUsd: number;
  minReceivedUi: number | null;
  stopEventPropagation: (e: SyntheticEvent) => void;
}

export function JupiterQuoteCard({
  isBuySide,
  baseSymbol,
  quoteSymbol,
  activeQuoteAsset,
  jupiterQuote,
  jupiterError,
  isQuoteFetching,
  quoteIsFreshForAmount,
  activeInputAmountUi,
  quoteCountdownSec,
  onRefreshQuote,
  routePopoverOpen,
  onRoutePopoverOpenChange,
  routeTriggerRef,
  routeContentRef,
  routeLabelText,
  slippageLabel,
  priorityFeeTier,
  jitoMev,
  rawQuoteRate,
  effectiveQuoteRateUsd,
  minReceivedUi,
  stopEventPropagation,
}: JupiterQuoteCardProps) {
  const { locale, t } = useLanguage();
  const isVi = locale === "vi";
  const activePriorityTierMeta =
    PRIORITY_FEE_TIERS.find((tier) => tier.id === priorityFeeTier) ??
    PRIORITY_FEE_TIERS[0];

  return (
    <div data-testid="jupiter-quote-card">
      {jupiterError ? (
        <PanelState
          status="error"
          compact
          title={t("Lỗi báo giá Jupiter", "Quote failed")}
          description={jupiterError}
          onRetry={onRefreshQuote}
        />
      ) : (
        <div
          className={`space-y-1.5 rounded-[var(--radius-control)] border border-border bg-surface-2/70 px-2.5 py-2 font-mono text-[11px] tabular-nums transition-opacity ${
            isQuoteFetching && jupiterQuote ? "opacity-75" : ""
          }`}
        >
          <div className="flex items-center justify-between gap-1.5">
            <span
              data-testid="jupiter-quote-out"
              className="min-w-0 truncate text-xs font-semibold text-zinc-100"
            >
              {t("Nhận", "Receive")}{" "}
              {quoteIsFreshForAmount &&
              typeof jupiterQuote?.outAmountUi === "number"
                ? `${formatSwapOutputAmount(
                    jupiterQuote.outAmountUi,
                    !isBuySide && activeQuoteAsset === "USDC",
                  )} ${isBuySide ? baseSymbol : quoteSymbol}`
                : "—"}
            </span>
            <div className="flex shrink-0 items-center gap-1.5">
              <span
                data-testid="jupiter-quote-impact"
                className={`shrink-0 ${
                  !quoteIsFreshForAmount ||
                  typeof jupiterQuote?.priceImpactPct !== "number"
                    ? "text-zinc-500"
                    : jupiterQuote.priceImpactPct < 0.5
                      ? "text-zinc-300"
                      : jupiterQuote.priceImpactPct < 2
                        ? "text-amber-300"
                        : "text-down"
                }`}
              >
                <span className="hidden @[325px]:inline">
                  {isBuySide
                    ? t("Trượt", "Impact")
                    : t("Trượt bán", "Sell impact")}
                </span>
                <span className="@[325px]:hidden">{t("Trượt", "Impact")}</span>{" "}
                {quoteIsFreshForAmount &&
                typeof jupiterQuote?.priceImpactPct === "number"
                  ? `${jupiterQuote.priceImpactPct.toFixed(2)}%`
                  : "—"}
              </span>
              <button
                type="button"
                data-testid="swap-quote-refresh-btn"
                disabled={isQuoteFetching || activeInputAmountUi <= 0}
                onClick={(e) => {
                  e.stopPropagation();
                  onRefreshQuote();
                }}
                aria-label={t("Làm mới báo giá Jupiter", "Refresh Jupiter quote")}
                title={t(
                  `Làm mới báo giá (tự cập nhật sau ${quoteCountdownSec}s)`,
                  `Refresh quote (auto-refreshes in ${quoteCountdownSec}s)`,
                )}
                className="nodrag nopan inline-flex h-5 shrink-0 items-center gap-1 rounded border border-border/70 bg-surface-1 px-1 text-[10px] text-zinc-400 transition-colors hover:border-border-focus hover:bg-surface-3 hover:text-zinc-100 disabled:opacity-40"
              >
                <RefreshCw
                  className={`h-2.5 w-2.5 ${isQuoteFetching ? "animate-spin text-accent" : ""}`}
                  aria-hidden="true"
                />
                <span data-testid="swap-quote-countdown">
                  {quoteCountdownSec}s
                </span>
              </button>
            </div>
          </div>

          {/* Clickable DEX Route & Fee Breakdown Popover */}
          <div className="flex min-w-0 items-center justify-between gap-1.5 overflow-hidden text-[11px] text-zinc-400">
            <div className="flex min-w-0 items-center gap-1 overflow-hidden">
              <span className="shrink-0 font-medium text-zinc-300">
                {isBuySide ? quoteSymbol : baseSymbol}
              </span>
              <ArrowRight
                className="h-3 w-3 shrink-0 text-zinc-500"
                aria-hidden="true"
              />
              <Popover.Root
                open={routePopoverOpen}
                onOpenChange={onRoutePopoverOpenChange}
              >
                <Popover.Trigger asChild>
                  <button
                    ref={routeTriggerRef}
                    type="button"
                    data-testid="jupiter-route-pill"
                    onClick={stopEventPropagation}
                    onPointerDown={stopEventPropagation}
                    title={t(
                      "Xem chi tiết đường dẫn DEX và phí giao dịch",
                      "Inspect DEX route hops and fee breakdown",
                    )}
                    className="nodrag nopan inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1 truncate rounded-full bg-accent/10 px-2 py-0.5 font-sans text-[11px] font-medium text-accent transition-colors hover:bg-accent/20"
                  >
                    <span className="truncate">{routeLabelText}</span>
                    <ChevronDown
                      className="h-2.5 w-2.5 shrink-0 opacity-80"
                      aria-hidden="true"
                    />
                  </button>
                </Popover.Trigger>

                <Popover.Portal>
                  <Popover.Content
                    ref={routeContentRef}
                    side="top"
                    align="start"
                    sideOffset={6}
                    collisionPadding={12}
                    onClick={stopEventPropagation}
                    onPointerDown={stopEventPropagation}
                    data-testid="jupiter-route-popover"
                    className="nodrag nopan z-[120] w-68 rounded-[var(--radius-panel)] border border-[var(--border)] bg-[var(--surface-2)] p-3 text-xs text-zinc-200 shadow-2xl"
                  >
                    <div className="flex items-center justify-between gap-2 border-b border-[var(--border)] pb-2">
                      <span className="font-semibold text-zinc-100">
                        {t("Chi tiết tuyến Jupiter", "Jupiter Route Breakdown")}
                      </span>
                      <span className="rounded bg-accent/15 px-1.5 py-0.5 font-mono text-[10px] font-medium text-accent">
                        {jupiterQuote?.routePlan &&
                        jupiterQuote.routePlan.length > 0
                          ? `${jupiterQuote.routePlan.length} ${
                              jupiterQuote.routePlan.length > 1
                                ? t("chặng", "hops")
                                : t("chặng", "hop")
                            }`
                          : t("Trực tiếp", "Direct")}
                      </span>
                    </div>

                    <div className="mt-2 space-y-1">
                      {jupiterQuote?.routePlan &&
                      jupiterQuote.routePlan.length > 0 ? (
                        jupiterQuote.routePlan.map((hop, idx) => (
                          <div
                            key={`${hop.dexLabel}-${idx}`}
                            className="flex items-center justify-between gap-2 rounded border border-border/70 bg-surface-1 px-2 py-1 font-mono text-[11px]"
                          >
                            <span className="truncate text-zinc-200">
                              #{idx + 1} {hop.dexLabel}
                            </span>
                            <span className="shrink-0 text-accent">
                              {hop.percent}%
                            </span>
                          </div>
                        ))
                      ) : (
                        <div className="rounded border border-border/70 bg-surface-1 px-2 py-1 font-mono text-[11px] text-zinc-300">
                          {routeLabelText}
                        </div>
                      )}
                    </div>

                    <div className="mt-2.5 space-y-1 border-t border-[var(--border)] pt-2 font-mono text-[11px] tabular-nums">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-sans text-zinc-400">
                          {t("Trượt giá dự kiến", "Price Impact")}
                        </span>
                        <span className="text-zinc-200">
                          {typeof jupiterQuote?.priceImpactPct === "number"
                            ? `${jupiterQuote.priceImpactPct.toFixed(2)}%`
                            : "—"}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-sans text-zinc-400">
                          {t("Trượt giá tối đa", "Max Slippage")}
                        </span>
                        <span className="text-zinc-200">{slippageLabel}</span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-sans text-zinc-400">
                          {t("Phí ưu tiên", "Priority Fee")}
                        </span>
                        <span className="text-zinc-200">
                          {isVi
                            ? activePriorityTierMeta.labelVi
                            : activePriorityTierMeta.labelEn}{" "}
                          (
                          {jitoMev
                            ? priorityFeeTier === "turbo"
                              ? "~0.001 SOL tip"
                              : priorityFeeTier === "fast"
                                ? "~0.0003 SOL tip"
                                : "~0.0001 SOL tip"
                            : activePriorityTierMeta.estSol}
                          )
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-sans text-zinc-400">
                          {t("Bảo vệ MEV (Jito)", "Jito MEV")}
                        </span>
                        <span
                          className={
                            jitoMev ? "font-semibold text-up" : "text-zinc-400"
                          }
                        >
                          {jitoMev
                            ? t("Đang bật", "Protected")
                            : t("Tắt", "Off")}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-sans text-zinc-400">
                          {t("Phí nền tảng DaNeon", "Platform Fee")}
                        </span>
                        <span className="text-up">0%</span>
                      </div>
                    </div>
                  </Popover.Content>
                </Popover.Portal>
              </Popover.Root>
              <ArrowRight
                className="h-3 w-3 shrink-0 text-zinc-500"
                aria-hidden="true"
              />
              <span className="shrink-0 font-medium text-zinc-100">
                {isBuySide ? baseSymbol : quoteSymbol}
              </span>
            </div>
          </div>

          {/* 2 Essential Trader Pre-Flight Info Rows: Rate & Min. Received */}
          <div className="space-y-1 border-t border-border/70 pt-1.5 text-[11px]">
            <div
              data-testid="swap-rate-row"
              className="flex items-center justify-between gap-2"
            >
              <span className="font-sans text-zinc-500">
                {t("Tỷ giá", "Rate")}
              </span>
              <span className="truncate text-zinc-200">
                1 {baseSymbol} ≈{" "}
                {activeQuoteAsset === "SOL" &&
                quoteIsFreshForAmount &&
                typeof jupiterQuote?.outAmountUi === "number" &&
                jupiterQuote.outAmountUi > 0 &&
                rawQuoteRate > 0
                  ? `${formatSwapOutputAmount(rawQuoteRate, false)} SOL`
                  : effectiveQuoteRateUsd > 0
                    ? formatTokenPrice(effectiveQuoteRateUsd)
                    : "—"}
              </span>
            </div>
            <div
              data-testid="swap-min-received-row"
              className="flex items-center justify-between gap-2"
            >
              <span className="font-sans text-zinc-500">
                {t("Nhận tối thiểu", "Min. received")}{" "}
                <span className="font-mono text-zinc-500">({slippageLabel})</span>
              </span>
              <span className="truncate font-medium text-zinc-200">
                {minReceivedUi !== null
                  ? `${formatSwapOutputAmount(
                      minReceivedUi,
                      !isBuySide && activeQuoteAsset === "USDC",
                    )} ${isBuySide ? baseSymbol : quoteSymbol}`
                  : "—"}
              </span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
