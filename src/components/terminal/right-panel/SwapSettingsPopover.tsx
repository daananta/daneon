"use client";

import type { RefObject, SyntheticEvent } from "react";
import * as Popover from "@radix-ui/react-popover";
import { Settings2, ShieldCheck, Zap } from "lucide-react";
import { useLanguage } from "@/lib/i18n";
import {
  formatSlippageBpsLabel,
  MAX_SLIPPAGE_BPS,
  MIN_SLIPPAGE_BPS,
  parsePositiveDecimal,
  PRIORITY_FEE_TIERS,
  SLIPPAGE_PRESETS_BPS,
  type PriorityFeeTier,
} from "@/lib/swap-utils";
import { sanitizePositiveSwapInput } from "./helpers";

export interface SwapSettingsPopoverProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  triggerRef: RefObject<HTMLButtonElement | null>;
  contentRef: RefObject<HTMLDivElement | null>;
  slippageBps: number;
  customSlippageInput: string;
  priorityFeeTier: PriorityFeeTier;
  jitoMev: boolean;
  onSelectPresetSlippage: (bps: number) => void;
  onChangeCustomSlippage: (cleanInput: string, nextBps: number | null) => void;
  onSelectPriorityTier: (tier: PriorityFeeTier) => void;
  onToggleJitoMev: (next: boolean) => void;
  stopEventPropagation: (e: SyntheticEvent) => void;
}

export function SwapSettingsPopover({
  open,
  onOpenChange,
  triggerRef,
  contentRef,
  slippageBps,
  customSlippageInput,
  priorityFeeTier,
  jitoMev,
  onSelectPresetSlippage,
  onChangeCustomSlippage,
  onSelectPriorityTier,
  onToggleJitoMev,
  stopEventPropagation,
}: SwapSettingsPopoverProps) {
  const { locale, t } = useLanguage();
  const isVi = locale === "vi";
  const slippageLabel = formatSlippageBpsLabel(slippageBps);
  const isHighSlippage = slippageBps >= 500;
  const isLowSlippage = slippageBps < 10;
  const trimmedCustom = customSlippageInput.trim();
  const isNegativeCustom = trimmedCustom.startsWith("-");
  const parsedCustomNum = trimmedCustom !== "" && !isNegativeCustom ? Number(trimmedCustom) : NaN;
  const isZeroCustom =
    trimmedCustom !== "" &&
    !isNegativeCustom &&
    Number.isFinite(parsedCustomNum) &&
    parsedCustomNum === 0;
  const isBelowMinCustom =
    trimmedCustom !== "" &&
    !isNegativeCustom &&
    Number.isFinite(parsedCustomNum) &&
    parsedCustomNum > 0 &&
    parsedCustomNum < MIN_SLIPPAGE_BPS / 100;
  const activePriorityTierMeta =
    PRIORITY_FEE_TIERS.find((tier) => tier.id === priorityFeeTier) ??
    PRIORITY_FEE_TIERS[0];

  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      <Popover.Trigger asChild>
        <button
          ref={triggerRef}
          type="button"
          data-testid="swap-slippage-btn"
          aria-label={t(
            `Cài đặt giao dịch: trượt giá ${slippageLabel}, phí ưu tiên ${activePriorityTierMeta.labelVi}${jitoMev ? ", Jito tip" : ""}`,
            `Swap settings: slippage ${slippageLabel}, priority fee ${activePriorityTierMeta.labelEn}${jitoMev ? ", Jito tip on" : ""}`,
          )}
          title={t(
            "Chỉnh trượt giá, phí ưu tiên & Jito tip",
            "Configure slippage, priority fee & Jito tip",
          )}
          onClick={stopEventPropagation}
          onPointerDown={stopEventPropagation}
          className={`nodrag nopan inline-flex h-6 items-center gap-1 rounded-[var(--radius-control)] border px-1.5 font-mono text-[11px] font-medium tabular-nums transition-colors ${
            isHighSlippage
              ? "border-amber-400/50 bg-amber-400/15 text-amber-300 hover:border-amber-400"
              : open
                ? "border-accent bg-accent/15 text-accent"
                : "border-border bg-surface-2 text-zinc-300 hover:border-border-focus hover:bg-surface-3 hover:text-zinc-100"
          }`}
        >
          <Settings2 className="h-3 w-3 shrink-0" aria-hidden="true" />
          <span>{slippageLabel}</span>
          {priorityFeeTier !== "auto" && (
            <Zap
              className="h-2.5 w-2.5 shrink-0 text-amber-300"
              aria-hidden="true"
            />
          )}
          {jitoMev && (
            <ShieldCheck
              className="h-3 w-3 shrink-0 text-up"
              aria-hidden="true"
            />
          )}
        </button>
      </Popover.Trigger>

      <Popover.Portal>
        <Popover.Content
          ref={contentRef}
          side="bottom"
          align="end"
          sideOffset={6}
          collisionPadding={12}
          onClick={stopEventPropagation}
          onPointerDown={stopEventPropagation}
          data-testid="swap-slippage-popover"
          className="nodrag nopan z-[120] w-72 rounded-[var(--radius-panel)] border border-[var(--border)] bg-[var(--surface-2)] p-3 text-xs text-zinc-200 shadow-2xl"
        >
          <div className="flex items-center justify-between gap-2 border-b border-[var(--border)] pb-2">
            <span className="text-xs font-semibold text-zinc-100">
              {t("Trượt giá tối đa", "Max Slippage")}
            </span>
            <span className="rounded bg-accent/15 px-1.5 py-0.5 font-mono text-[11px] font-semibold tabular-nums text-accent">
              {slippageLabel}
            </span>
          </div>

          <div className="mt-2.5 grid grid-cols-4 gap-1">
            {SLIPPAGE_PRESETS_BPS.map((presetBps) => {
              const active = slippageBps === presetBps && !customSlippageInput;
              return (
                <button
                  key={presetBps}
                  type="button"
                  data-testid={`slippage-preset-${presetBps}`}
                  onClick={() => onSelectPresetSlippage(presetBps)}
                  className={`nodrag nopan rounded-[var(--radius-control)] border py-1 font-mono text-[11px] tabular-nums transition-colors ${
                    active
                      ? "border-accent/60 bg-accent/20 font-semibold text-accent"
                      : "border-border bg-surface-1 text-zinc-300 hover:border-zinc-500 hover:bg-surface-3 hover:text-white"
                  }`}
                >
                  {formatSlippageBpsLabel(presetBps)}
                </button>
              );
            })}
          </div>

          <div className="mt-2.5">
            <label
              htmlFor="daneon-custom-slippage"
              className="block text-[11px] text-zinc-400"
            >
              {t("Tự nhập (0.05% – 50%)", "Custom (0.05% – 50%)")}
            </label>
            <div
              className={`mt-1 flex items-center gap-1.5 rounded-[var(--radius-control)] border bg-surface-0 px-2 py-1.5 transition-colors ${
                isNegativeCustom || isZeroCustom
                  ? "border-down/75 ring-1 ring-down/25"
                  : "border-zinc-700/85 hover:border-zinc-500 focus-within:border-accent focus-within:ring-1 focus-within:ring-accent/30"
              }`}
            >
              <input
                id="daneon-custom-slippage"
                type="text"
                inputMode="decimal"
                autoComplete="off"
                spellCheck={false}
                data-testid="slippage-custom-input"
                value={customSlippageInput}
                placeholder={String(slippageBps / 100)}
                onChange={(e) => {
                  const clean = sanitizePositiveSwapInput(e.target.value);
                  if (clean.startsWith("-")) {
                    onChangeCustomSlippage(clean, null);
                    return;
                  }
                  const rawNum = clean !== "" ? Number(clean) : NaN;
                  if (Number.isFinite(rawNum) && rawNum > MAX_SLIPPAGE_BPS / 100) {
                    onChangeCustomSlippage("50", MAX_SLIPPAGE_BPS);
                    return;
                  }
                  const pct = parsePositiveDecimal(clean, 50);
                  const nextBps =
                    pct > 0
                      ? Math.min(
                          MAX_SLIPPAGE_BPS,
                          Math.max(MIN_SLIPPAGE_BPS, Math.round(pct * 100)),
                        )
                      : null;
                  onChangeCustomSlippage(clean, nextBps);
                }}
                onBlur={() => {
                  if (isNegativeCustom || isZeroCustom) {
                    onChangeCustomSlippage("", null);
                  } else if (isBelowMinCustom) {
                    onChangeCustomSlippage("0.05", MIN_SLIPPAGE_BPS);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    if (isNegativeCustom || isZeroCustom) {
                      onChangeCustomSlippage("", null);
                    } else if (isBelowMinCustom) {
                      onChangeCustomSlippage("0.05", MIN_SLIPPAGE_BPS);
                    }
                    onOpenChange(false);
                  }
                }}
                className="nodrag nopan min-w-0 flex-1 bg-transparent font-mono text-xs font-semibold tabular-nums text-white placeholder:text-zinc-500 outline-none focus:outline-none focus-visible:outline-none"
              />
              <span className="select-none font-mono text-[11px] text-zinc-400">
                %
              </span>
            </div>
            {(isNegativeCustom || isZeroCustom) && (
              <p
                role="alert"
                data-testid="slippage-custom-error"
                className="mt-1.5 rounded border border-down/35 bg-down/10 px-2 py-1 text-[11px] leading-snug text-red-200"
              >
                {t(
                  "Trượt giá hợp lệ phải từ 0.05% đến 50% (không chấp nhận 0% hoặc số âm).",
                  "Slippage must be between 0.05% and 50% (0% and negative values rejected).",
                )}
              </p>
            )}
            {isBelowMinCustom && (
              <p
                data-testid="slippage-clamped-notice"
                className="mt-1.5 rounded border border-amber-400/25 bg-amber-400/10 px-2 py-1 text-[11px] leading-snug text-amber-200"
              >
                {t(
                  "Đã tự giới hạn ở mức tối thiểu 0.05%.",
                  "Automatically clamped to minimum 0.05%.",
                )}
              </p>
            )}
          </div>

          {isLowSlippage && (
            <p className="mt-2 rounded border border-amber-400/25 bg-amber-400/10 px-2 py-1 text-[11px] leading-snug text-amber-200">
              {t(
                "Mức trượt giá rất thấp (<0.1%) — giao dịch dễ bị hủy khi thị trường biến động.",
                "Very low slippage (<0.1%) — transaction may revert on volatility.",
              )}
            </p>
          )}

          {isHighSlippage && (
            <p className="mt-2 rounded border border-down/35 bg-down/10 px-2 py-1 text-[11px] leading-snug text-red-200">
              {t(
                "Trượt giá cao (≥5%) — dễ bị kẹp giá (MEV / sandwich).",
                "High slippage (≥5%) — vulnerable to MEV / sandwich attacks.",
              )}
            </p>
          )}

          {/* Solana Priority Fee Tier */}
          <div className="mt-3 border-t border-[var(--border)] pt-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-zinc-200">
                <Zap className="h-3 w-3 text-amber-300" aria-hidden="true" />
                {t("Phí ưu tiên Solana", "Solana Priority Fee")}
              </span>
              <span className="font-mono text-[10px] text-zinc-400">
                {activePriorityTierMeta.estSol}
              </span>
            </div>
            <div
              data-testid="swap-priority-fee-group"
              className="mt-1.5 grid grid-cols-3 gap-1"
            >
              {PRIORITY_FEE_TIERS.map((tier) => {
                const active = priorityFeeTier === tier.id;
                return (
                  <button
                    key={tier.id}
                    type="button"
                    data-testid={`priority-tier-${tier.id}`}
                    aria-pressed={active}
                    onClick={() => onSelectPriorityTier(tier.id)}
                    className={`nodrag nopan rounded-[var(--radius-control)] border px-1.5 py-1 text-[11px] font-medium transition-colors ${
                      active
                        ? "border-accent/60 bg-accent/20 text-accent"
                        : "border-border bg-surface-1 text-zinc-300 hover:border-zinc-500 hover:bg-surface-3 hover:text-white"
                    }`}
                  >
                    {isVi ? tier.labelVi : tier.labelEn}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Jito tip Protection Toggle */}
          <div className="mt-2.5 flex items-center justify-between gap-2 rounded-[var(--radius-control)] border border-border bg-surface-1 px-2.5 py-2">
            <div className="min-w-0">
              <div className="flex items-center gap-1 text-[11px] font-semibold text-zinc-100">
                <ShieldCheck
                  className={`h-3.5 w-3.5 shrink-0 ${
                    jitoMev ? "text-up" : "text-zinc-500"
                  }`}
                  aria-hidden="true"
                />
                <span>{t("Tiền tip Jito", "Jito tip")}</span>
              </div>
              <p className="mt-0.5 text-[10px] leading-snug text-zinc-400">
                {t(
                  "Thêm tip. Ví chọn đường gửi, vẫn có rủi ro MEV.",
                  "Adds a tip. Wallet chooses the route. MEV is still possible.",
                )}
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={jitoMev}
              data-testid="swap-jito-mev-toggle"
              onClick={() => onToggleJitoMev(!jitoMev)}
              className={`nodrag nopan relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors ${
                jitoMev
                  ? "border-up/60 bg-up/25"
                  : "border-border bg-surface-0"
              }`}
            >
              <span
                className={`inline-block h-3.5 w-3.5 rounded-full transition-transform ${
                  jitoMev
                    ? "translate-x-4 bg-up"
                    : "translate-x-0.5 bg-zinc-500"
                }`}
              />
            </button>
          </div>

          <p className="mt-2 text-[10px] leading-snug text-zinc-500">
            {t(
              "Tự động lưu cho phiên sau và áp dụng đồng bộ trên Jupiter Swap.",
              "Saved automatically across reloads and applied to Jupiter Swap.",
            )}
          </p>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
