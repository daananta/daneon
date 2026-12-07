"use client";

import { ArrowLeftRight } from "lucide-react";
import { formatTokenPrice } from "@/lib/format";
import { useLanguage } from "@/lib/i18n";
import type { TradingMode } from "@/store/workbenchStore";
import {
  formatEditableQuantity,
  formatSwapOutputAmount,
  PAPER_BUY_PRESETS,
  sanitizePositiveSwapInput,
  SELL_PCT_PRESETS,
  SOL_SWAP_PRESETS,
  SWAP_PRESETS,
} from "./helpers";

export interface SwapAmountInputCardProps {
  swapMode: TradingMode;
  isBuySide: boolean;
  activeQuoteAsset: "USDC" | "SOL";
  baseSymbol: string;
  quoteSymbol: string;
  resolvedBaseDecimals: number;
  activeLivePriceUsd: number;
  solPriceUsd: number;
  swapAmountInput: string;
  onChangeBuyInput: (val: string) => void;
  parsedBuyAmount: number;
  isBuyNegativeInput: boolean;
  isBuyOverBalance: boolean;
  demoUsdcBalance: number;
  realQuoteBalance: number | null;
  prefillFlash: boolean;
  sellInputUnit: "token" | "usd";
  onSetSellInputUnit: (unit: "token" | "usd") => void;
  onToggleSellUnit: () => void;
  sellAmountInput: string;
  onChangeSellInput: (val: string) => void;
  parsedSellAmount: number;
  isSellNegativeInput: boolean;
  isSellOverBalance: boolean;
  availableSellBalance: number | null;
}

export function SwapAmountInputCard({
  swapMode,
  isBuySide,
  activeQuoteAsset,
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
  availableSellBalance,
}: SwapAmountInputCardProps) {
  const { t } = useLanguage();

  if (!isBuySide) {
    return (
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2 text-[11px]">
          <span className="font-mono font-medium text-zinc-400">
            {sellInputUnit === "usd"
              ? t(
                  `BÁN (${baseSymbol} · USD → ${quoteSymbol})`,
                  `SELL (${baseSymbol} · USD → ${quoteSymbol})`,
                )
              : t(
                  `BÁN (${baseSymbol} → ${quoteSymbol})`,
                  `SELL (${baseSymbol} → ${quoteSymbol})`,
                )}
          </span>
          {availableSellBalance !== null ? (
            <button
              type="button"
              disabled={availableSellBalance <= 0}
              onClick={() => {
                if (availableSellBalance <= 0) return;
                onSetSellInputUnit("token");
                onChangeSellInput(
                  formatEditableQuantity(
                    availableSellBalance,
                    Math.min(8, resolvedBaseDecimals),
                  ),
                );
              }}
              title={t("Nhấn để điền tối đa", "Click to fill max balance")}
              className="nodrag nopan font-mono tabular-nums text-zinc-400 transition-colors hover:text-accent disabled:cursor-default disabled:hover:text-zinc-400"
            >
              {t("Đang giữ:", "Held:")}{" "}
              <span className="font-medium text-zinc-200">
                {formatSwapOutputAmount(availableSellBalance, false)}{" "}
                {baseSymbol}
              </span>
            </button>
          ) : (
            <span className="font-mono text-[11px] text-zinc-500">
              {t("Báo giá bán trực tiếp", "Live sell quote")}
            </span>
          )}
        </div>

        <div
          className={`mt-1.5 flex items-center gap-2 rounded-[var(--radius-control)] border bg-surface-0 px-2.5 py-2 transition-colors ${
            isSellNegativeInput
              ? "border-down/75 ring-1 ring-down/25"
              : isSellOverBalance
                ? "border-amber-400/75 ring-1 ring-amber-400/25"
                : "border-zinc-700/85 hover:border-zinc-500/80 focus-within:border-accent focus-within:ring-1 focus-within:ring-accent/30"
          }`}
        >
          {sellInputUnit === "usd" && (
            <span
              className="select-none font-mono text-sm font-semibold text-zinc-400"
              aria-hidden="true"
            >
              $
            </span>
          )}
          <input
            type="text"
            inputMode="decimal"
            autoComplete="off"
            spellCheck={false}
            data-testid="swap-sell-input"
            aria-invalid={isSellOverBalance || undefined}
            aria-describedby={
              isSellOverBalance ? "swap-sell-balance-error" : undefined
            }
            value={sellAmountInput}
            onChange={(e) =>
              onChangeSellInput(sanitizePositiveSwapInput(e.target.value))
            }
            aria-label={
              sellInputUnit === "usd"
                ? t(
                    `Giá trị USD của ${baseSymbol} muốn bán`,
                    `USD value of ${baseSymbol} to sell`,
                  )
                : t(
                    `Số lượng ${baseSymbol} muốn bán`,
                    `${baseSymbol} sell amount`,
                  )
            }
            placeholder="0.00"
            className="nodrag nopan min-w-0 flex-1 bg-transparent font-mono text-[15px] font-semibold tabular-nums text-white placeholder:text-zinc-600 outline-none focus:outline-none focus-visible:outline-none"
          />
          <button
            type="button"
            data-testid="sell-unit-toggle"
            disabled={activeLivePriceUsd <= 0}
            onClick={onToggleSellUnit}
            title={t(
              `Chuyển đơn vị nhập giữa ${baseSymbol} và USD`,
              `Toggle input unit between ${baseSymbol} and USD`,
            )}
            className="nodrag nopan inline-flex shrink-0 items-center gap-1 rounded border border-border/80 bg-surface-2 px-1.5 py-0.5 font-mono text-[11px] font-medium text-zinc-200 transition-colors hover:border-accent/60 hover:bg-surface-3 hover:text-accent disabled:opacity-50"
          >
            <span>{sellInputUnit === "usd" ? "USD" : baseSymbol}</span>
            <ArrowLeftRight
              className="h-2.5 w-2.5 text-zinc-400"
              aria-hidden="true"
            />
          </button>
        </div>

        {parsedSellAmount > 0 && activeLivePriceUsd > 0 && (
          <div
            data-testid="sell-unit-conversion"
            className="mt-1 flex items-center justify-between font-mono text-[10px] tabular-nums text-zinc-500"
          >
            <span>
              {sellInputUnit === "usd"
                ? `≈ ${formatEditableQuantity(parsedSellAmount, Math.min(6, resolvedBaseDecimals))} ${baseSymbol}`
                : `≈ $${(parsedSellAmount * activeLivePriceUsd).toLocaleString(
                    "en-US",
                    {
                      minimumFractionDigits: 2,
                      maximumFractionDigits: 2,
                    },
                  )}`}
            </span>
            <span>
              1 {baseSymbol} = {formatTokenPrice(activeLivePriceUsd)}
            </span>
          </div>
        )}

        <div className="mt-2 grid grid-cols-4 gap-1">
          {SELL_PCT_PRESETS.map((pct) => {
            const canUsePct =
              availableSellBalance !== null && availableSellBalance > 0;
            const targetQty = canUsePct
              ? pct === 100
                ? availableSellBalance
                : Number(
                    ((availableSellBalance * pct) / 100).toFixed(
                      Math.min(6, resolvedBaseDecimals),
                    ),
                  )
              : 0;
            const active =
              canUsePct &&
              parsedSellAmount > 0 &&
              Math.abs(parsedSellAmount - targetQty) <=
                Math.max(1e-6, targetQty * 1e-3);

            return (
              <button
                key={pct}
                type="button"
                data-testid={`sell-pct-${pct}`}
                disabled={!canUsePct}
                onClick={() => {
                  if (!canUsePct) return;
                  if (
                    pct === 100 ||
                    sellInputUnit === "token" ||
                    activeLivePriceUsd <= 0
                  ) {
                    if (pct === 100) onSetSellInputUnit("token");
                    onChangeSellInput(
                      formatEditableQuantity(
                        targetQty,
                        Math.min(8, resolvedBaseDecimals),
                      ),
                    );
                  } else {
                    onChangeSellInput(
                      formatEditableQuantity(targetQty * activeLivePriceUsd, 2),
                    );
                  }
                }}
                title={
                  pct === 100
                    ? t("Bán tối đa 100% số dư", "Sell 100% max balance")
                    : `${pct}%`
                }
                className={`nodrag nopan whitespace-nowrap rounded-[var(--radius-control)] border px-1 py-1 font-mono text-[10.5px] tabular-nums transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                  active
                    ? "border-down/50 bg-down/15 font-semibold text-down"
                    : "border-border/70 bg-surface-1 text-zinc-300 hover:bg-surface-3 hover:text-zinc-100"
                }`}
              >
                {pct === 100 ? t("Tối đa", "Max (100%)") : `${pct}%`}
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  return (
    <div
      className={`space-y-1.5 transition-all ${
        prefillFlash ? "ring-1 ring-accent-solid/60 rounded-[var(--radius-control)]" : ""
      }`}
    >
      <div className="flex items-center justify-between gap-2 text-[11px]">
        <span className="font-mono font-medium text-zinc-400">
          {t(`TRẢ (${quoteSymbol})`, `PAY (${quoteSymbol})`)}
        </span>
        {swapMode === "demo" && activeQuoteAsset === "USDC" ? (
          <button
            type="button"
            onClick={() => {
              const maxUsdc = Math.floor(demoUsdcBalance * 100) / 100;
              if (maxUsdc <= 0) return;
              onChangeBuyInput(formatEditableQuantity(maxUsdc, 2));
            }}
            title={t("Nhấn để điền tối đa số dư USDC", "Click to fill max USDC")}
            className="nodrag nopan font-mono tabular-nums text-zinc-400 transition-colors hover:text-accent"
          >
            {t("Số dư:", "Bal:")}{" "}
            <span className="font-medium text-zinc-200">
              $
              {demoUsdcBalance.toLocaleString("en-US", {
                maximumFractionDigits: 2,
              })}{" "}
              USDC
            </span>
          </button>
        ) : swapMode === "real" && realQuoteBalance !== null ? (
          <button
            type="button"
            disabled={realQuoteBalance <= 0}
            onClick={() => {
              const maxBal =
                activeQuoteAsset === "SOL"
                  ? Math.max(0, Number((realQuoteBalance - 0.01).toFixed(4)))
                  : Math.floor(realQuoteBalance * 100) / 100;
              if (maxBal <= 0) return;
              onChangeBuyInput(
                formatEditableQuantity(
                  maxBal,
                  activeQuoteAsset === "SOL" ? 4 : 2,
                ),
              );
            }}
            className="nodrag nopan font-mono tabular-nums text-zinc-400 transition-colors hover:text-accent disabled:cursor-default disabled:hover:text-zinc-400"
          >
            {t("Số dư:", "Bal:")}{" "}
            <span className="font-medium text-zinc-200">
              {activeQuoteAsset === "USDC" ? "$" : ""}
              {realQuoteBalance.toLocaleString("en-US", {
                maximumFractionDigits: activeQuoteAsset === "SOL" ? 4 : 2,
              })}{" "}
              {quoteSymbol}
            </span>
          </button>
        ) : null}
      </div>

      <div
        className={`mt-1 flex items-center gap-2 rounded-[var(--radius-control)] border bg-surface-0 px-2.5 py-2 transition-colors ${
          isBuyNegativeInput
            ? "border-down/75 ring-1 ring-down/25"
            : isBuyOverBalance
              ? "border-amber-400/75 ring-1 ring-amber-400/25"
              : "border-border hover:border-zinc-600 focus-within:border-border-focus focus-within:ring-1 focus-within:ring-accent-solid/30"
        }`}
      >
        {activeQuoteAsset === "USDC" && (
          <span
            className="select-none font-mono text-sm font-semibold text-zinc-400"
            aria-hidden="true"
          >
            $
          </span>
        )}
        <input
          type="text"
          inputMode="decimal"
          autoComplete="off"
          spellCheck={false}
          data-testid="swap-buy-input"
          aria-invalid={isBuyOverBalance || undefined}
          aria-describedby={
            isBuyOverBalance ? "swap-buy-balance-error" : undefined
          }
          value={swapAmountInput}
          onChange={(e) =>
            onChangeBuyInput(sanitizePositiveSwapInput(e.target.value))
          }
          aria-label={
            activeQuoteAsset === "SOL"
              ? t("Số lượng SOL hoán đổi", "Swap amount in SOL")
              : t("Số tiền hoán đổi (USD)", "Swap amount in USD")
          }
          placeholder="0.00"
          className="nodrag nopan min-w-0 flex-1 bg-transparent font-mono text-[15px] font-semibold tabular-nums text-white placeholder:text-zinc-600 outline-none focus:outline-none focus-visible:outline-none"
        />
        <span className="shrink-0 rounded bg-surface-2 px-1.5 py-0.5 font-mono text-[11px] font-medium text-zinc-300">
          {quoteSymbol}
        </span>
      </div>

      {activeQuoteAsset === "SOL" && parsedBuyAmount > 0 && solPriceUsd > 0 && (
        <div className="mt-1 flex items-center justify-between font-mono text-[10px] tabular-nums text-zinc-500">
          <span>
            ≈ $
            {(parsedBuyAmount * solPriceUsd).toLocaleString("en-US", {
              minimumFractionDigits: 2,
              maximumFractionDigits: 2,
            })}
          </span>
          <span>1 SOL = {formatTokenPrice(solPriceUsd)}</span>
        </div>
      )}

      <div className="mt-2 grid grid-cols-4 gap-1">
        {activeQuoteAsset === "SOL" ? (
          SOL_SWAP_PRESETS.map((amt) => {
            const active = Math.abs(parsedBuyAmount - amt) < 1e-6;
            return (
              <button
                key={amt}
                type="button"
                onClick={() => onChangeBuyInput(String(amt))}
                className={`nodrag nopan rounded-[var(--radius-control)] border py-1 font-mono text-[11px] tabular-nums transition-colors ${
                  active
                    ? "border-accent-solid bg-accent-solid/20 font-semibold text-zinc-50"
                    : "border-border bg-surface-2 text-zinc-400 hover:bg-surface-3 hover:text-zinc-100"
                }`}
              >
                {amt} SOL
              </button>
            );
          })
        ) : swapMode === "demo" ? (
          <>
            {PAPER_BUY_PRESETS.map((amt) => {
              const active = Math.abs(parsedBuyAmount - amt) < 1e-6;
              const exceedsBalance = amt > demoUsdcBalance + 0.005;
              return (
                <button
                  key={amt}
                  type="button"
                  onClick={() => onChangeBuyInput(String(amt))}
                  className={`nodrag nopan cursor-pointer rounded-[var(--radius-control)] border py-1 font-mono text-[11px] tabular-nums transition-colors ${
                    active
                      ? "border-accent-solid bg-accent-solid/20 font-semibold text-zinc-50"
                      : exceedsBalance
                        ? "border-border/60 bg-surface-1 text-zinc-500 opacity-50 hover:opacity-80 hover:text-zinc-300"
                        : "border-border bg-surface-2 text-zinc-300 hover:bg-surface-3 hover:text-zinc-50"
                  }`}
                >
                  ${amt}
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => {
                const maxUsdc = Math.max(
                  0,
                  Math.floor(demoUsdcBalance * 100) / 100,
                );
                if (maxUsdc <= 0) return;
                onChangeBuyInput(formatEditableQuantity(maxUsdc, 2));
              }}
              disabled={demoUsdcBalance <= 0}
              className="nodrag nopan whitespace-nowrap rounded-[var(--radius-control)] border border-border bg-surface-2 px-1 py-1 font-mono text-[11px] text-zinc-300 transition-colors hover:bg-surface-3 hover:text-zinc-50 disabled:opacity-40"
            >
              {t("Tối đa", "Max")}
            </button>
          </>
        ) : (
          SWAP_PRESETS.map((amt) => {
            const active = Math.abs(parsedBuyAmount - amt) < 1e-6;
            const exceedsRealBalance =
              realQuoteBalance !== null && amt > realQuoteBalance + 0.005;
            return (
              <button
                key={amt}
                type="button"
                onClick={() => onChangeBuyInput(String(amt))}
                className={`nodrag nopan cursor-pointer rounded-[var(--radius-control)] border py-1 font-mono text-[11px] tabular-nums transition-colors ${
                  active
                    ? "border-accent-solid bg-accent-solid/20 font-semibold text-zinc-50"
                    : exceedsRealBalance
                      ? "border-border/60 bg-surface-1 text-zinc-500 opacity-50 hover:opacity-80 hover:text-zinc-300"
                      : "border-border bg-surface-2 text-zinc-300 hover:bg-surface-3 hover:text-zinc-50"
                }`}
              >
                ${amt >= 1000 ? `${amt / 1000}K` : amt}
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}
