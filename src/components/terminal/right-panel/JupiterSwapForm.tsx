"use client";

import type { RefObject, SyntheticEvent } from "react";
import {
  ExternalLink,
  FlaskConical,
  Loader2,
  ShieldAlert,
  Wallet,
} from "lucide-react";
import {
  formatSignedPct,
  formatSignedUsd,
  formatTokenPrice,
} from "@/lib/format";
import { useLanguage } from "@/lib/i18n";
import type { PaperPosition } from "@/lib/paper-wallet";
import type { JupiterLiveQuote } from "@/lib/solana-onchain";
import type { PriorityFeeTier } from "@/lib/swap-utils";
import type { TradingMode } from "@/store/workbenchStore";
import {
  formatEditableQuantity,
  MIN_DEMO_BUY_USD,
  MIN_DEMO_SELL_USD,
  type SwapStatusNotice,
} from "./helpers";
import { JupiterQuoteCard } from "./JupiterQuoteCard";
import { SwapAmountInputCard } from "./SwapAmountInputCard";

export interface JupiterSwapFormProps {
  swapMode: TradingMode;
  isBuySide: boolean;
  onSelectSide: (side: "buy" | "sell") => void;
  isSolQuotedPool: boolean;
  activeQuoteAsset: "USDC" | "SOL";
  onSelectQuoteAsset: (asset: "USDC" | "SOL") => void;
  baseSymbol: string;
  quoteSymbol: string;
  resolvedBaseDecimals: number;
  activeLivePriceUsd: number;
  solPriceUsd: number;

  // Buy input state
  swapAmountInput: string;
  onChangeBuyInput: (val: string) => void;
  parsedBuyAmount: number;
  isBuyNegativeInput: boolean;
  isBuyOverBalance: boolean;
  isDemoBuyOverBalance: boolean;
  isDemoDustBuy: boolean;
  isRealBuyOverBalance: boolean;
  effectiveBuyBalance: number | null;
  demoUsdcBalance: number;
  realQuoteBalance: number | null;
  prefillFlash: boolean;

  // Sell input state
  sellInputUnit: "token" | "usd";
  onSetSellInputUnit: (unit: "token" | "usd") => void;
  onToggleSellUnit: () => void;
  sellAmountInput: string;
  onChangeSellInput: (val: string) => void;
  parsedSellAmount: number;
  isSellNegativeInput: boolean;
  isSellOverBalance: boolean;
  isDemoSellOverBalance: boolean;
  isDemoDustSell: boolean;
  isRealSellOverBalance: boolean;
  isDemoZeroSellBalance: boolean;
  hasHeldDemoPosition: boolean;
  heldActivePosition?: PaperPosition | null;
  availableSellBalance: number | null;

  // Quote & route popover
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

  // Execution & guards
  isDemoSolQuoteMode: boolean;
  awaitingDangerConfirm: boolean;
  onCancelDangerConfirm: () => void;
  swapStatus: SwapStatusNotice | null;
  canSimulateSwap: boolean;
  canSignWithWallet: boolean;
  intelPendingForBuy: boolean;
  simLoading: boolean;
  paperExecuting: boolean;
  swapSigning: boolean;
  walletAddress: string | null;
  jupiterSwapUrl: string;
  onSimulateSwap: () => void;
  onExecutePaperTrade: (bypassDangerGate: boolean) => void;
  onPrepareAndSignSwap: (bypassDangerGate: boolean) => void;
  onOpenWalletConnect?: () => void;
}

export function JupiterSwapForm({
  swapMode,
  isBuySide,
  onSelectSide,
  isSolQuotedPool,
  activeQuoteAsset,
  onSelectQuoteAsset,
  baseSymbol,
  quoteSymbol,
  resolvedBaseDecimals,
  activeLivePriceUsd,
  solPriceUsd,
  swapAmountInput,
  onChangeBuyInput,
  parsedBuyAmount,
  isBuyNegativeInput,
  isBuyOverBalance,
  isDemoBuyOverBalance,
  isDemoDustBuy,
  isRealBuyOverBalance,
  effectiveBuyBalance,
  demoUsdcBalance,
  realQuoteBalance,
  prefillFlash,
  sellInputUnit,
  onSetSellInputUnit,
  onToggleSellUnit,
  sellAmountInput,
  onChangeSellInput,
  parsedSellAmount,
  isSellNegativeInput,
  isSellOverBalance,
  isDemoSellOverBalance,
  isDemoDustSell,
  isRealSellOverBalance,
  isDemoZeroSellBalance,
  hasHeldDemoPosition,
  heldActivePosition = null,
  availableSellBalance,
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
  isDemoSolQuoteMode,
  awaitingDangerConfirm,
  onCancelDangerConfirm,
  swapStatus,
  canSimulateSwap,
  canSignWithWallet,
  intelPendingForBuy,
  simLoading,
  paperExecuting,
  swapSigning,
  walletAddress,
  jupiterSwapUrl,
  onSimulateSwap,
  onExecutePaperTrade,
  onPrepareAndSignSwap,
  onOpenWalletConnect,
}: JupiterSwapFormProps) {
  const { t } = useLanguage();

  const showSellEntryPnlStrip =
    !isBuySide &&
    swapMode === "demo" &&
    Boolean(heldActivePosition && heldActivePosition.avgEntryPriceUsd > 0);
  const sellTokenQty = !isBuySide ? activeInputAmountUi : 0;
  const estProceedsUsd =
    quoteIsFreshForAmount &&
    jupiterQuote &&
    typeof jupiterQuote.outAmountUi === "number" &&
    jupiterQuote.outAmountUi > 0
      ? activeQuoteAsset === "SOL"
        ? solPriceUsd > 0
          ? jupiterQuote.outAmountUi * solPriceUsd
          : 0
        : jupiterQuote.outAmountUi
      : 0;
  const sellCostBasisUsd =
    heldActivePosition && sellTokenQty > 0
      ? heldActivePosition.avgEntryPriceUsd * sellTokenQty
      : 0;
  const estRealizedPnlUsd =
    showSellEntryPnlStrip && estProceedsUsd > 0 && sellCostBasisUsd > 0
      ? estProceedsUsd - sellCostBasisUsd
      : null;
  const estRealizedPnlPct =
    estRealizedPnlUsd !== null && sellCostBasisUsd > 0
      ? (estRealizedPnlUsd / sellCostBasisUsd) * 100
      : null;

  return (
    <>
      {/* Unified 2-Way Buy / Sell Tabs (Emerald Buy / Coral Sell — unified with primary CTAs) */}
      <div className="nodrag nopan grid grid-cols-2 gap-1 rounded-[var(--radius-control)] border border-border bg-surface-0 p-0.5 text-xs font-semibold">
        <button
          type="button"
          data-testid="paper-side-buy"
          aria-pressed={isBuySide}
          onClick={() => onSelectSide("buy")}
          className={`cursor-pointer rounded-[3px] py-1.5 transition-colors ${
            isBuySide
              ? "bg-up text-[#131417]"
              : "text-zinc-400 hover:text-zinc-100"
          }`}
        >
          {t("Mua", "Buy")}
        </button>
        <button
          type="button"
          data-testid="paper-side-sell"
          aria-pressed={!isBuySide}
          onClick={() => onSelectSide("sell")}
          className={`cursor-pointer rounded-[3px] py-1.5 transition-colors ${
            !isBuySide
              ? "bg-down text-[#131417]"
              : "text-zinc-400 hover:text-zinc-100"
          }`}
        >
          {t("Bán", "Sell")}
        </button>
      </div>

      {/* Pool Counter-Asset Selector for /SOL pools (USDC vs native SOL) */}
      {isSolQuotedPool && (
        <div
          data-testid="pool-quote-asset-selector"
          className="flex items-center justify-between gap-2 rounded-[var(--radius-control)] border border-border bg-surface-0 px-2 py-1 text-[11px]"
        >
          <span
            data-testid="pool-quote-asset-label"
            className="truncate text-zinc-400"
          >
            {isBuySide
              ? t("Trả bằng", "Pay with")
              : t("Nhận bằng", "Receive in")}
          </span>
          <div className="nodrag nopan inline-flex items-center gap-0.5 rounded bg-surface-2 p-0.5 font-mono">
            {(["USDC", "SOL"] as const).map((asset) => {
              const active = activeQuoteAsset === asset;
              return (
                <button
                  key={asset}
                  type="button"
                  data-testid={`quote-asset-toggle-${asset.toLowerCase()}`}
                  aria-pressed={active}
                  onClick={() => onSelectQuoteAsset(asset)}
                  className={`rounded px-1.5 py-0.5 text-[10px] font-semibold transition-colors ${
                    active
                      ? "bg-accent/20 text-accent"
                      : "text-zinc-400 hover:text-zinc-100"
                  }`}
                >
                  {asset}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Amount Input Card: Unmistakably Editable Input Box for BOTH Buy (USDC|SOL) & Sell (Token / USD) */}
      <SwapAmountInputCard
        swapMode={swapMode}
        isBuySide={isBuySide}
        activeQuoteAsset={activeQuoteAsset}
        baseSymbol={baseSymbol}
        quoteSymbol={quoteSymbol}
        resolvedBaseDecimals={resolvedBaseDecimals}
        activeLivePriceUsd={activeLivePriceUsd}
        solPriceUsd={solPriceUsd}
        swapAmountInput={swapAmountInput}
        onChangeBuyInput={onChangeBuyInput}
        parsedBuyAmount={parsedBuyAmount}
        isBuyNegativeInput={isBuyNegativeInput}
        isBuyOverBalance={isBuyOverBalance}
        demoUsdcBalance={demoUsdcBalance}
        realQuoteBalance={realQuoteBalance}
        prefillFlash={prefillFlash}
        sellInputUnit={sellInputUnit}
        onSetSellInputUnit={onSetSellInputUnit}
        onToggleSellUnit={onToggleSellUnit}
        sellAmountInput={sellAmountInput}
        onChangeSellInput={onChangeSellInput}
        parsedSellAmount={parsedSellAmount}
        isSellNegativeInput={isSellNegativeInput}
        isSellOverBalance={isSellOverBalance}
        availableSellBalance={availableSellBalance}
      />

      {/* Inline negative-number guard for Buy / Sell inputs */}
      {((isBuySide && isBuyNegativeInput) ||
        (!isBuySide && isSellNegativeInput)) && (
        <div
          role="alert"
          data-testid="swap-negative-input-error"
          className="flex items-center justify-between gap-2 rounded-[var(--radius-control)] border border-down/40 bg-down/10 px-2.5 py-1.5 text-[11px] text-red-200"
        >
          <span className="leading-snug">
            {t(
              "Số lượng phải lớn hơn 0 (không chấp nhận số âm)",
              "Amount must be greater than 0 (negative values rejected)",
            )}
          </span>
        </div>
      )}

      {/* Inline dust-order guard in Demo Mode (prevents phantom 0-balance rows) */}
      {((isBuySide && isDemoDustBuy) || (!isBuySide && isDemoDustSell)) && (
        <div
          role="alert"
          data-testid="swap-dust-order-error"
          className="flex items-center justify-between gap-2 rounded-[var(--radius-control)] border border-amber-400/40 bg-amber-400/12 px-2.5 py-1.5 text-[11px] text-amber-200"
        >
          <span className="leading-snug">
            {isBuySide
              ? t(
                  `Lệnh tối thiểu $${MIN_DEMO_BUY_USD.toFixed(2)} USDC`,
                  `Minimum buy is $${MIN_DEMO_BUY_USD.toFixed(2)} USDC`,
                )
              : t(
                  `Giá trị bán tối thiểu $${MIN_DEMO_SELL_USD.toFixed(2)} (hoặc chọn Tối đa)`,
                  `Minimum sell value is $${MIN_DEMO_SELL_USD.toFixed(2)} (or click Max)`,
                )}
          </span>
        </div>
      )}

      {/* Inline balance guard placed directly below Buy input (above quote card) */}
      {isBuyOverBalance && effectiveBuyBalance !== null && (
        <div
          id="swap-buy-balance-error"
          role="alert"
          data-testid="swap-buy-over-balance"
          className="flex items-center justify-between gap-2 rounded-[var(--radius-control)] border border-amber-400/40 bg-amber-400/12 px-2.5 py-1.5 text-[11px] text-amber-200"
        >
          <span className="leading-snug">
            {activeQuoteAsset === "SOL"
              ? t(
                  `Không đủ SOL — khả dụng ${effectiveBuyBalance.toLocaleString("en-US", { maximumFractionDigits: 4 })} SOL`,
                  `Insufficient SOL — ${effectiveBuyBalance.toLocaleString("en-US", { maximumFractionDigits: 4 })} SOL available`,
                )
              : t(
                  `Không đủ USDC — khả dụng $${effectiveBuyBalance.toLocaleString("en-US", { maximumFractionDigits: 2 })}`,
                  `Insufficient USDC — $${effectiveBuyBalance.toLocaleString("en-US", { maximumFractionDigits: 2 })} available`,
                )}
          </span>
          {effectiveBuyBalance > 0 && (
            <button
              type="button"
              data-testid="swap-buy-use-max-btn"
              onClick={() => {
                const maxBal =
                  activeQuoteAsset === "SOL"
                    ? Math.max(0, Number((effectiveBuyBalance - 0.01).toFixed(4)))
                    : Math.max(0, Math.floor(effectiveBuyBalance * 100) / 100);
                onChangeBuyInput(
                  formatEditableQuantity(
                    maxBal,
                    activeQuoteAsset === "SOL" ? 4 : 2,
                  ),
                );
              }}
              className="nodrag nopan shrink-0 cursor-pointer rounded bg-amber-400/20 px-2 py-0.5 font-mono font-semibold text-amber-100 hover:bg-amber-400/30"
            >
              {t("Dùng tối đa", "Use Max")}
            </button>
          )}
        </div>
      )}

      {/* Demo Mode + SOL Quote Guidance Notice */}
      {isDemoSolQuoteMode && (
        <div
          data-testid="demo-sol-quote-notice"
          className="flex items-center justify-between gap-2 rounded-[var(--radius-control)] border border-border bg-surface-2/80 px-2.5 py-1.5 text-[11px] text-zinc-300"
        >
          <span className="leading-snug">
            {t(
              "Đang báo giá theo SOL · Lệnh Demo khớp bằng USDC.",
              "Live SOL quote · Demo orders settle in USDC.",
            )}
          </span>
          <button
            type="button"
            onClick={() => onSelectQuoteAsset("USDC")}
            className="nodrag nopan shrink-0 rounded border border-border bg-surface-3 px-2 py-0.5 font-semibold text-zinc-100 hover:border-border-focus hover:bg-[var(--btn-primary-bg)] hover:text-[var(--btn-primary-fg)]"
          >
            {t("Dùng USDC", "Use USDC")}
          </button>
        </div>
      )}

      {/* Inline balance guard placed directly below Sell input (above quote card) */}
      {isSellOverBalance && availableSellBalance !== null && (
        <div
          id="swap-sell-balance-error"
          role="alert"
          data-testid="swap-sell-over-balance"
          className="flex items-center justify-between gap-2 rounded-[var(--radius-control)] border border-amber-400/40 bg-amber-400/12 px-2.5 py-1.5 text-[11px] text-amber-200"
        >
          <span className="leading-snug">
            {t(
              `Vượt số dư đang giữ (${availableSellBalance.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${baseSymbol})`,
              `Insufficient ${baseSymbol} — ${availableSellBalance.toLocaleString("en-US", { maximumFractionDigits: 4 })} held`,
            )}
          </span>
          {availableSellBalance > 0 && (
            <button
              type="button"
              data-testid="swap-sell-use-max-btn"
              onClick={() => {
                onSetSellInputUnit("token");
                onChangeSellInput(
                  formatEditableQuantity(
                    availableSellBalance,
                    Math.min(8, resolvedBaseDecimals),
                  ),
                );
              }}
              className="nodrag nopan shrink-0 cursor-pointer rounded bg-amber-400/20 px-2 py-0.5 font-mono font-semibold text-amber-100 hover:bg-amber-400/30"
            >
              {t("Dùng tối đa", "Use Max")}
            </button>
          )}
        </div>
      )}

      {/* Zero-Balance Guidance Notice when selling unheld token in Demo Mode */}
      {isDemoZeroSellBalance && (
        <div
          data-testid="sell-zero-balance-notice"
          className="flex items-center justify-between gap-2 rounded-[var(--radius-control)] border border-border bg-surface-2/80 px-2.5 py-2 text-[11px] text-zinc-300"
        >
          <span className="leading-snug">
            {t(
              `Chưa có ${baseSymbol} — chuyển sang tab Mua trước`,
              `No ${baseSymbol} held — switch to Buy first`,
            )}
          </span>
          <button
            type="button"
            data-testid="switch-to-buy-btn"
            onClick={() => onSelectSide("buy")}
            className="nodrag nopan shrink-0 rounded-[var(--radius-control)] border border-up/40 bg-up/15 px-2 py-1 text-[11px] font-semibold text-up transition-colors hover:bg-up/25"
          >
            {t("Mua ngay", "Go to Buy")}
          </button>
        </div>
      )}

      {/* Live 2-Way Jupiter Quote Card */}
      {!isDemoZeroSellBalance && (
        <JupiterQuoteCard
          isBuySide={isBuySide}
          baseSymbol={baseSymbol}
          quoteSymbol={quoteSymbol}
          activeQuoteAsset={activeQuoteAsset}
          jupiterQuote={jupiterQuote}
          jupiterError={jupiterError}
          isQuoteFetching={isQuoteFetching}
          quoteIsFreshForAmount={quoteIsFreshForAmount}
          activeInputAmountUi={activeInputAmountUi}
          quoteCountdownSec={quoteCountdownSec}
          onRefreshQuote={onRefreshQuote}
          routePopoverOpen={routePopoverOpen}
          onRoutePopoverOpenChange={onRoutePopoverOpenChange}
          routeTriggerRef={routeTriggerRef}
          routeContentRef={routeContentRef}
          routeLabelText={routeLabelText}
          slippageLabel={slippageLabel}
          priorityFeeTier={priorityFeeTier}
          jitoMev={jitoMev}
          rawQuoteRate={rawQuoteRate}
          effectiveQuoteRateUsd={effectiveQuoteRateUsd}
          minReceivedUi={minReceivedUi}
          stopEventPropagation={stopEventPropagation}
        />
      )}

      {/* Danger Token 2-Click Confirmation Gate in BOTH Demo & Live Wallet Buy Modes */}
      {awaitingDangerConfirm && (
        <div
          role="alert"
          data-testid="paper-danger-confirm"
          className="mt-2 space-y-2 rounded-[var(--radius-control)] border border-down/40 bg-down/10 p-2 text-[11px] text-red-200"
        >
          <div className="flex items-start gap-1.5 leading-snug">
            <ShieldAlert
              className="mt-0.5 h-3.5 w-3.5 shrink-0 text-down"
              aria-hidden="true"
            />
            <span>
              {swapMode === "real"
                ? t(
                    "Token rủi ro cao — Xác nhận mô phỏng & ký giao dịch trên ví?",
                    "High-risk token — Confirm simulation & wallet signature?",
                  )
                : t(
                    "Token rủi ro cao — Xác nhận tiếp tục mua?",
                    "High-risk token — Confirm order?",
                  )}
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              data-testid="danger-confirm-submit-btn"
              disabled={swapMode === "real" ? swapSigning : paperExecuting}
              onClick={() =>
                swapMode === "real"
                  ? onPrepareAndSignSwap(true)
                  : onExecutePaperTrade(true)
              }
              className="nodrag nopan inline-flex flex-1 items-center justify-center rounded-[var(--radius-control)] border border-down/50 bg-down/20 px-2 py-1 font-semibold text-red-100 transition-colors hover:bg-down/30 disabled:opacity-50"
            >
              {swapMode === "real"
                ? t("Xác nhận mô phỏng & ký", "Confirm Simulate & Sign")
                : t("Xác nhận mua", "Confirm Buy")}
            </button>
            <button
              type="button"
              onClick={onCancelDangerConfirm}
              className="nodrag nopan rounded-[var(--radius-control)] border border-border bg-surface-1 px-2 py-1 text-zinc-300 hover:bg-surface-3"
            >
              {t("Hủy", "Cancel")}
            </button>
          </div>
        </div>
      )}

      {swapStatus && (
        <div
          role={swapStatus.kind === "error" ? "alert" : "status"}
          className={`mt-2 flex items-center justify-between gap-1.5 rounded-[var(--radius-control)] border px-2.5 py-1.5 text-[11px] ${
            swapStatus.kind === "success"
              ? "border-border-focus bg-accent/10 text-zinc-100"
              : "border-down/30 bg-down/10 text-red-200"
          }`}
        >
          <span className="truncate">{swapStatus.message}</span>
          {swapStatus.signature && (
            <a
              href={`https://solscan.io/tx/${swapStatus.signature}`}
              target="_blank"
              rel="noopener noreferrer"
              className="nodrag nopan inline-flex shrink-0 items-center gap-1 font-mono text-accent hover:underline"
            >
              Solscan <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </a>
          )}
        </div>
      )}

      {/* Action CTA Row */}
      {swapMode === "demo" ? (
        <div className="mt-2 space-y-1.5">
          {showSellEntryPnlStrip && heldActivePosition && (
            <div
              data-testid="sell-entry-pnl-strip"
              className="flex items-center justify-between gap-2 rounded-[var(--radius-control)] border border-border/80 bg-surface-0/80 px-2.5 py-1.5 font-mono text-[11px] tabular-nums"
            >
              <span className="truncate text-[var(--ink-muted)]">
                <span className="font-sans">
                  {t("Giá vốn TB:", "Avg Entry:")}
                </span>{" "}
                <span className="font-semibold text-zinc-200">
                  {formatTokenPrice(heldActivePosition.avgEntryPriceUsd)}
                </span>
              </span>
              {estRealizedPnlUsd !== null && estRealizedPnlPct !== null && (
                <span className="shrink-0 text-[var(--ink-muted)]">
                  <span className="font-sans">
                    {t("PnL chốt:", "Est. PnL:")}
                  </span>{" "}
                  <span
                    className={`font-semibold ${
                      estRealizedPnlUsd >= 0.005
                        ? "text-up"
                        : estRealizedPnlUsd <= -0.005
                          ? "text-down"
                          : "text-zinc-300"
                    }`}
                  >
                    {formatSignedUsd(estRealizedPnlUsd)} (
                    {formatSignedPct(estRealizedPnlPct)})
                  </span>
                </span>
              )}
            </div>
          )}

          {isDemoSolQuoteMode ? (
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                data-testid="simulate-tx-btn"
                disabled={!canSimulateSwap || simLoading}
                onClick={onSimulateSwap}
                className="nodrag nopan inline-flex items-center justify-center gap-1.5 rounded-[var(--radius-control)] border border-border bg-surface-2 px-2.5 py-1.5 text-xs font-medium text-zinc-100 transition-colors hover:border-accent/60 hover:bg-surface-3 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {simLoading ? (
                  <>
                    <Loader2
                      className="h-3.5 w-3.5 animate-spin text-accent"
                      aria-hidden="true"
                    />
                    <span>{t("Đang chạy...", "Simulating...")}</span>
                  </>
                ) : (
                  <>
                    <FlaskConical
                      className="h-3.5 w-3.5 text-accent"
                      aria-hidden="true"
                    />
                    <span>{t("Mô phỏng SOL", "Simulate SOL")}</span>
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={() => onSelectQuoteAsset("USDC")}
                className="nodrag nopan inline-flex items-center justify-center rounded-[var(--radius-control)] bg-accent/20 px-2.5 py-1.5 text-xs font-semibold text-accent transition-colors hover:bg-accent/30"
              >
                {t("Khớp bằng USDC", "Switch to USDC")}
              </button>
            </div>
          ) : (
            !awaitingDangerConfirm && (
              <button
                type="button"
                data-testid="paper-execute-btn"
                disabled={
                  !canSimulateSwap ||
                  paperExecuting ||
                  (isBuySide &&
                    (parsedBuyAmount <= 0 || isDemoBuyOverBalance || isDemoDustBuy)) ||
                  (!isBuySide &&
                    (!hasHeldDemoPosition ||
                      parsedSellAmount <= 0 ||
                      isDemoSellOverBalance ||
                      isDemoDustSell))
                }
                onClick={() => onExecutePaperTrade(false)}
                className={`nodrag nopan inline-flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-[var(--radius-control)] border border-transparent px-3 py-2 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:border-border disabled:bg-surface-2 disabled:text-[var(--ink-secondary)] disabled:opacity-100 disabled:hover:brightness-100 ${
                  isBuySide
                    ? "bg-up text-[#131417] hover:brightness-105"
                    : "bg-down text-[#131417] hover:brightness-105"
                }`}
              >
                {paperExecuting ? (
                  <>
                    <Loader2
                      className="h-3.5 w-3.5 animate-spin"
                      aria-hidden="true"
                    />
                    <span>{t("Đang đặt lệnh...", "Placing order...")}</span>
                  </>
                ) : (
                  <span>
                    {isBuySide
                      ? t(`Mua ${baseSymbol}`, `Buy ${baseSymbol}`)
                      : t(`Bán ${baseSymbol}`, `Sell ${baseSymbol}`)}
                  </span>
                )}
              </button>
            )
          )}

          <a
            href={jupiterSwapUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="nodrag nopan inline-flex w-full items-center justify-center gap-1 py-1 text-[11px] font-medium text-zinc-400 transition-colors hover:text-zinc-200"
          >
            <span>{t("Mở trên Jupiter", "Open on Jupiter")}</span>
            <ExternalLink className="h-3 w-3" aria-hidden="true" />
          </a>
        </div>
      ) : (
        <div className="mt-2 space-y-1.5">
          <div
            className={`grid gap-1.5 ${awaitingDangerConfirm ? "grid-cols-1" : "grid-cols-2"}`}
          >
            <button
              type="button"
              data-testid="simulate-tx-btn"
              disabled={!canSimulateSwap || simLoading}
              onClick={onSimulateSwap}
              title={
                !canSimulateSwap
                  ? t(
                      "Nhập số lượng hợp lệ (>0) để mô phỏng hoán đổi",
                      "Enter a valid amount (>0) to simulate swap",
                    )
                  : walletAddress
                    ? t(
                        "Mô phỏng giao dịch trên Solana Mainnet bằng ví của bạn (không tốn phí)",
                        "Dry-run simulateTransaction on Solana Mainnet with your wallet (0 gas)",
                      )
                    : t(
                        "Mô phỏng giao dịch thực trên Solana Mainnet không cần ví (0 phí)",
                        "Dry-run real Solana Mainnet simulateTransaction without wallet (0 gas)",
                      )
              }
              className="nodrag nopan inline-flex items-center justify-center gap-1.5 rounded-[var(--radius-control)] border border-border bg-surface-2 px-2.5 py-1.5 text-xs font-medium text-zinc-100 transition-colors hover:border-accent/60 hover:bg-surface-3 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {simLoading ? (
                <>
                  <Loader2
                    className="h-3.5 w-3.5 animate-spin text-accent"
                    aria-hidden="true"
                  />
                  <span>{t("Đang chạy...", "Simulating...")}</span>
                </>
              ) : (
                <>
                  <FlaskConical
                    className="h-3.5 w-3.5 text-accent"
                    aria-hidden="true"
                  />
                  <span>{t("Mô phỏng TX", "Simulate TX")}</span>
                </>
              )}
            </button>

            {!awaitingDangerConfirm &&
              (canSignWithWallet ? (
                <button
                  type="button"
                  data-testid="live-sign-swap-btn"
                  disabled={
                    !canSimulateSwap ||
                    intelPendingForBuy ||
                    swapSigning ||
                    isQuoteFetching ||
                    isRealBuyOverBalance ||
                    isRealSellOverBalance
                  }
                  onClick={() => onPrepareAndSignSwap(false)}
                  className={`nodrag nopan inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-[var(--radius-control)] border border-transparent px-2.5 py-1.5 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:border-border disabled:bg-surface-2 disabled:text-[var(--ink-secondary)] disabled:opacity-100 disabled:hover:bg-surface-2 ${
                    isBuySide
                      ? "bg-up text-[#131417] hover:bg-up/90"
                      : "bg-down text-[#131417] hover:bg-down/90"
                  }`}
                >
                  {swapSigning ? (
                    <>
                      <Loader2
                        className="h-3.5 w-3.5 animate-spin"
                        aria-hidden="true"
                      />
                      <span>{t("Đang ký...", "Signing...")}</span>
                    </>
                  ) : (
                    <>
                      <Wallet className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>
                        {isBuySide
                          ? t(`Ký Mua ${baseSymbol}`, `Sign Buy ${baseSymbol}`)
                          : t(`Ký Bán ${baseSymbol}`, `Sign Sell ${baseSymbol}`)}
                      </span>
                    </>
                  )}
                </button>
              ) : onOpenWalletConnect ? (
                <button
                  type="button"
                  onClick={onOpenWalletConnect}
                  className="nodrag nopan inline-flex items-center justify-center gap-1.5 rounded-[var(--radius-control)] border border-border bg-surface-1 px-2.5 py-1.5 text-xs font-medium text-zinc-200 transition-colors hover:border-border-focus hover:bg-surface-3 hover:text-white"
                >
                  <Wallet
                    className="h-3.5 w-3.5 text-accent"
                    aria-hidden="true"
                  />
                  <span>{t("Kết nối ví", "Connect Wallet")}</span>
                </button>
              ) : (
                <a
                  href={jupiterSwapUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="nodrag nopan inline-flex items-center justify-center gap-1 rounded-[var(--radius-control)] bg-accent px-2.5 py-1.5 text-xs font-semibold text-[#131417] transition-colors hover:bg-accent/90"
                >
                  <span>{t("Mở Jupiter", "Open Jupiter")}</span>
                  <ExternalLink className="h-3 w-3" aria-hidden="true" />
                </a>
              ))}
          </div>

          {(canSignWithWallet || onOpenWalletConnect) && (
            <a
              href={jupiterSwapUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="nodrag nopan inline-flex w-full items-center justify-center gap-1 py-1 text-[11px] font-medium text-zinc-400 transition-colors hover:text-zinc-200"
            >
              <span>{t("Mở trên Jupiter", "Open on Jupiter")}</span>
              <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </a>
          )}
        </div>
      )}
    </>
  );
}
