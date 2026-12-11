"use client";

import type { CSSProperties } from "react";
import { ArrowLeftRight } from "lucide-react";
import { formatTokenPrice } from "@/lib/format";
import { useLanguage } from "@/lib/i18n";
import type { TradingMode } from "@/store/workbenchStore";
import {
  formatEditableQuantity,
  formatSwapOutputAmount,
  sanitizePositiveSwapInput,
} from "./helpers";

const SLIDER_NOTCHES = [0, 25, 50, 75, 100] as const;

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

function clampPct(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  if (value >= 100) return 100;
  return Math.round(value);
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
    const canSlideSell =
      availableSellBalance !== null && availableSellBalance > 0;
    const sellPct = canSlideSell
      ? clampPct((parsedSellAmount / availableSellBalance) * 100)
      : 0;

    const applySellPct = (rawPct: number) => {
      if (!canSlideSell) return;
      const pct = clampPct(rawPct);
      if (pct <= 0) {
        onChangeSellInput("");
        return;
      }
      const targetQty =
        pct >= 100
          ? availableSellBalance
          : Number(
              ((availableSellBalance * pct) / 100).toFixed(
                Math.min(6, resolvedBaseDecimals),
              ),
            );
      if (
        pct >= 100 ||
        sellInputUnit === "token" ||
        activeLivePriceUsd <= 0
      ) {
        if (pct >= 100) onSetSellInputUnit("token");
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
    };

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
              onClick={() => applySellPct(100)}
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

        <div className="mt-2 space-y-1">
          <div className="flex items-center gap-2">
            <input
              type="range"
              min={0}
              max={100}
              step={1}
              value={sellPct}
              disabled={!canSlideSell}
              data-testid="swap-sell-pct-slider"
              aria-label={t(
                `Tỷ lệ bán ${baseSymbol} (%)`,
                `Sell ${baseSymbol} percentage (%)`,
              )}
              onChange={(e) => applySellPct(Number(e.target.value))}
              style={{ "--slider-pct": `${sellPct}%` } as CSSProperties}
              className="nodrag nopan daneon-slider-coral flex-1 disabled:cursor-not-allowed disabled:opacity-40"
            />
            <span
              data-testid="swap-sell-pct-value"
              className="w-10 shrink-0 text-right font-mono text-[11px] font-medium tabular-nums text-zinc-300"
            >
              {sellPct === 100 && canSlideSell ? t("Max", "Max") : `${sellPct}%`}
            </span>
          </div>
          <div className="flex items-center justify-between pr-12">
            {SLIDER_NOTCHES.map((pct) => {
              const active = canSlideSell && sellPct === pct;
              return (
                <button
                  key={pct}
                  type="button"
                  data-testid={`sell-pct-${pct}`}
                  disabled={!canSlideSell}
                  onClick={() => applySellPct(pct)}
                  title={
                    pct === 100
                      ? t("Bán tối đa 100% số dư", "Sell 100% max balance")
                      : `${pct}%`
                  }
                  className={`nodrag nopan cursor-pointer font-mono text-[10px] tabular-nums transition-colors disabled:cursor-not-allowed disabled:opacity-35 ${
                    active
                      ? "font-semibold text-down"
                      : "text-zinc-500 hover:text-zinc-200"
                  }`}
                >
                  {pct === 100 ? "Max" : `${pct}%`}
                </button>
              );
            })}
          </div>
        </div>
      </div>
    );
  }

  // BUY side: resolve exact max available quote balance (fallback reference scale when wallet disconnected)
  const buyDecimals = activeQuoteAsset === "SOL" ? 4 : 2;
  const maxBuyFromBalance =
    swapMode === "demo" && activeQuoteAsset === "USDC"
      ? Math.max(0, Math.floor(demoUsdcBalance * 100) / 100)
      : swapMode === "real" && realQuoteBalance !== null
        ? activeQuoteAsset === "SOL"
          ? Math.max(0, Number((realQuoteBalance - 0.01).toFixed(4)))
          : Math.max(0, Math.floor(realQuoteBalance * 100) / 100)
        : null;
  const effectiveBuyMax =
    maxBuyFromBalance !== null
      ? maxBuyFromBalance
      : activeQuoteAsset === "SOL"
        ? 10
        : 5_000;
  const canSlideBuy = effectiveBuyMax > 0;
  const buyPct = canSlideBuy
    ? clampPct((parsedBuyAmount / effectiveBuyMax) * 100)
    : 0;

  const applyBuyPct = (rawPct: number) => {
    if (!canSlideBuy) return;
    const pct = clampPct(rawPct);
    if (pct <= 0) {
      onChangeBuyInput("");
      return;
    }
    const rawVal =
      pct >= 100 ? effectiveBuyMax : (effectiveBuyMax * pct) / 100;
    const rounded =
      buyDecimals === 2
        ? Math.floor(rawVal * 100) / 100
        : Math.floor(rawVal * 10_000) / 10_000;
    onChangeBuyInput(formatEditableQuantity(rounded, buyDecimals));
  };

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
            onClick={() => applyBuyPct(100)}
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
            onClick={() => applyBuyPct(100)}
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

      <div className="mt-2 space-y-1">
        <div className="flex items-center gap-2">
          <input
            type="range"
            min={0}
            max={100}
            step={1}
            value={buyPct}
            disabled={!canSlideBuy}
            data-testid="swap-buy-pct-slider"
            aria-label={t(
              `Tỷ lệ số dư ${quoteSymbol} (%)`,
              `${quoteSymbol} balance percentage (%)`,
            )}
            onChange={(e) => applyBuyPct(Number(e.target.value))}
            style={{ "--slider-pct": `${buyPct}%` } as CSSProperties}
            className="nodrag nopan daneon-slider-emerald flex-1 disabled:cursor-not-allowed disabled:opacity-40"
          />
          <span
            data-testid="swap-buy-pct-value"
            className="w-10 shrink-0 text-right font-mono text-[11px] font-medium tabular-nums text-zinc-300"
          >
            {buyPct === 100 && canSlideBuy ? "Max" : `${buyPct}%`}
          </span>
        </div>
        <div className="flex items-center justify-between pr-12">
          {SLIDER_NOTCHES.map((pct) => {
            const active = canSlideBuy && buyPct === pct;
            return (
              <button
                key={pct}
                type="button"
                data-testid={`buy-pct-${pct}`}
                disabled={!canSlideBuy}
                onClick={() => applyBuyPct(pct)}
                title={
                  pct === 100
                    ? t(`Dùng tối đa 100% số dư ${quoteSymbol}`, `Use 100% max ${quoteSymbol}`)
                    : `${pct}%`
                }
                className={`nodrag nopan cursor-pointer font-mono text-[10px] tabular-nums transition-colors disabled:cursor-not-allowed disabled:opacity-35 ${
                  active
                    ? "font-semibold text-up"
                    : "text-zinc-500 hover:text-zinc-200"
                }`}
              >
                {pct === 100 ? "Max" : `${pct}%`}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
