"use client";

import { RefreshCw } from "lucide-react";
import { UiTooltip } from "@/components/ui/Tooltip";
import { useLanguage } from "@/lib/i18n";
import type { PreTradeVerdictSummary } from "@/lib/solana-onchain";

export interface VerdictChecklistCardProps {
  verdict: PreTradeVerdictSummary;
  effectiveRiskAmountUsd: number;
  hasValidOrderAmount: boolean;
  stressDropPct?: number;
  baseSymbol?: string;
  isBuySide?: boolean;
  quoteSymbol?: string;
  liveImpactPct: number | null;
  intelError: boolean;
  onRetryIntel: () => void;
}

export function VerdictChecklistCard({
  verdict,
  effectiveRiskAmountUsd,
  hasValidOrderAmount,
  stressDropPct = 15,
  baseSymbol = "TOKEN",
  isBuySide = true,
  quoteSymbol = "USDC",
  liveImpactPct,
  intelError,
  onRetryIntel,
}: VerdictChecklistCardProps) {
  const { locale, t } = useLanguage();
  const isVi = locale === "vi";

  const verdictTier = verdict.level;
  const unsafeChecks = verdict.checks.filter((c) => c.status !== "pass");
  const unsafeFailCount = unsafeChecks.filter((c) => c.status === "fail").length;
  const hasRiskWarnings = unsafeChecks.length > 0;
  const resolvedStressDropPct =
    typeof stressDropPct === "number" &&
    Number.isFinite(stressDropPct) &&
    stressDropPct > 0
      ? stressDropPct
      : 15;
  const stressLossUsd =
    hasValidOrderAmount &&
    Number.isFinite(effectiveRiskAmountUsd) &&
    effectiveRiskAmountUsd > 0
      ? effectiveRiskAmountUsd * (resolvedStressDropPct / 100)
      : 0;
  const formattedStressLoss = !hasValidOrderAmount
    ? "—"
    : stressLossUsd === 0
      ? "$0"
      : stressLossUsd < 0.01
        ? "<$0.01"
        : stressLossUsd < 10
          ? `-$${stressLossUsd.toFixed(2)}`
          : `-$${Math.round(stressLossUsd).toLocaleString("en-US")}`;
  const volatilityTierVi =
    resolvedStressDropPct <= 1
      ? `nhóm stablecoin (${baseSymbol}, biến động rất thấp)`
      : resolvedStressDropPct <= 5
        ? `nhóm vàng token hóa (${baseSymbol}, biến động thấp)`
        : resolvedStressDropPct <= 10
          ? `nhóm cổ phiếu RWA (${baseSymbol}, biến động trung bình)`
          : resolvedStressDropPct <= 15
            ? `nhóm tài sản lớn blue-chip (${baseSymbol})`
            : `nhóm altcoin/biến động cao (${baseSymbol})`;
  const volatilityTierEn =
    resolvedStressDropPct <= 1
      ? `stablecoin tier (${baseSymbol}, very low volatility)`
      : resolvedStressDropPct <= 5
        ? `tokenized gold tier (${baseSymbol}, low volatility)`
        : resolvedStressDropPct <= 10
          ? `RWA equity tier (${baseSymbol}, moderate volatility)`
          : resolvedStressDropPct <= 15
            ? `major blue-chip tier (${baseSymbol})`
            : `high-volatility alt/meme tier (${baseSymbol})`;

  const isHighRisk = verdictTier === "danger" || unsafeFailCount > 0;
  const isSafeVerdict = verdictTier === "safe" && !hasRiskWarnings;
  const dotClass = isHighRisk
    ? "bg-down"
    : isSafeVerdict
      ? "bg-up"
      : "bg-amber-400";
  const summaryTextClass = isHighRisk
    ? "text-down"
    : isSafeVerdict
      ? "text-zinc-200"
      : "text-amber-300";
  const orderedVerdictChecks = [
    ...unsafeChecks,
    ...verdict.checks.filter((c) => c.status === "pass"),
  ];
  const topFinding =
    unsafeChecks.find((c) => c.status === "fail") ?? unsafeChecks[0] ?? null;
  const rawFindingText = topFinding
    ? (isVi ? topFinding.detailVi : topFinding.detailEn) ||
      (isVi ? topFinding.labelVi : topFinding.labelEn)
    : t("Mint/Freeze đã hủy · An toàn", "Mint/Freeze revoked · Clear");
  const primaryFindingText =
    topFinding && unsafeChecks.length > 1
      ? `${rawFindingText} (+${unsafeChecks.length - 1})`
      : rawFindingText;

  return (
    <section
      data-testid="pretrade-verdict-card"
      data-verdict-tier={verdictTier}
      className="border-b border-border bg-surface-1 px-3 py-2"
    >
      {/* Flat Scannable On-Chain Fact Strip (zero ceremonial ALL-CAPS banners) */}
      <details
        data-testid="verdict-criteria-toggle"
        className="daneon-disclosure nodrag nopan"
      >
        <summary className="text-[11.5px] leading-snug">
          <span className="flex min-w-0 flex-1 items-center gap-1.5">
            <span
              className={`h-1.5 w-1.5 shrink-0 rounded-full ${dotClass}`}
              aria-hidden="true"
            />
            <span
              data-testid="pretrade-verdict-summary"
              title={primaryFindingText}
              className={`truncate font-medium ${summaryTextClass}`}
            >
              {primaryFindingText}
            </span>
          </span>
        </summary>

        <div className="mt-2 space-y-1.5 border-t border-border/80 pt-2 text-[11px]">
          {orderedVerdictChecks.map((check) => {
            const isPass = check.status === "pass";
            const isWarn = check.status === "warn";
            const glyph = isPass ? "✓" : isWarn ? "⚠" : "✗";
            const toneClass = isPass
              ? "text-up"
              : isWarn
                ? "text-amber-300"
                : "text-down";
            return (
              <div
                key={check.id}
                className={`flex items-start gap-1.5 leading-snug ${
                  isPass && hasRiskWarnings ? "opacity-75" : ""
                }`}
              >
                <span
                  className={`shrink-0 font-mono font-bold ${toneClass}`}
                  aria-hidden="true"
                >
                  {glyph}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="font-medium text-zinc-200">
                    {isVi ? check.labelVi : check.labelEn}
                  </div>
                  <div className={`text-[11px] ${isPass ? "text-zinc-400" : toneClass}`}>
                    {isVi ? check.detailVi : check.detailEn}
                  </div>
                </div>
              </div>
            );
          })}

          {intelError && (
            <div className="flex items-center justify-between gap-2 border-t border-border pt-1.5 text-[11px] text-amber-300">
              <span className="truncate">
                {t("RPC chậm — thử tải lại", "RPC delayed — retry audit")}
              </span>
              <button
                type="button"
                onClick={onRetryIntel}
                className="nodrag nopan inline-flex shrink-0 items-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface-2 px-1.5 py-0.5 font-medium text-zinc-200 hover:bg-surface-3"
              >
                <RefreshCw className="h-3 w-3" aria-hidden="true" />
                <span>{t("Thử lại", "Retry")}</span>
              </button>
            </div>
          )}
        </div>
      </details>

      {/* Inline 1-Row Risk Readout synced to Order Size & Live Jupiter Impact */}
      <div className="mt-1.5 flex items-center justify-between gap-2 font-mono text-[11px] tabular-nums">
        {!isBuySide && quoteSymbol === "USDC" ? (
          <span className="text-[var(--ink-muted)]">
            {t("Thoát về USDC:", "Exiting to USDC:")}{" "}
            <span className="font-semibold text-up">
              {t("Chốt tiền mặt", "Cash exit")}
            </span>
          </span>
        ) : (
          <UiTooltip
            content={
              hasValidOrderAmount
                ? t(
                    `Ước tính mức lỗ nếu ${baseSymbol} giảm ${resolvedStressDropPct}% với lệnh $${Math.round(effectiveRiskAmountUsd).toLocaleString("en-US")} — hiệu chuẩn theo ${volatilityTierVi}.`,
                    `Estimated loss if ${baseSymbol} drops ${resolvedStressDropPct}% on a $${Math.round(effectiveRiskAmountUsd).toLocaleString("en-US")} order — calibrated for ${volatilityTierEn}.`,
                  )
                : t(
                    `Nhập số tiền lệnh để ước tính mức lỗ khi ${baseSymbol} giảm ${resolvedStressDropPct}% (${volatilityTierVi}).`,
                    `Enter an order amount to estimate -${resolvedStressDropPct}% downside loss (${volatilityTierEn}).`,
                  )
            }
            side="top"
          >
            <span
              data-testid="verdict-stress-risk"
              className="cursor-help text-[var(--ink-muted)]"
            >
              {t(
                `Nếu giảm ${resolvedStressDropPct}%:`,
                `-${resolvedStressDropPct}% drop:`,
              )}{" "}
              <span
                className={`font-semibold ${
                  hasValidOrderAmount ? "text-down" : "text-zinc-400"
                }`}
              >
                {formattedStressLoss}
              </span>
            </span>
          </UiTooltip>
        )}
        <span className="text-[var(--ink-muted)]">
          {t("Ảnh hưởng giá:", "Price Impact:")}{" "}
          <span
            className={`font-semibold ${
              liveImpactPct === null
                ? "text-zinc-400"
                : liveImpactPct >= 10
                  ? "font-bold text-down"
                  : liveImpactPct >= 2
                    ? "text-amber-300"
                    : liveImpactPct < 0.5
                      ? "text-up"
                      : "text-zinc-200"
            }`}
          >
            {liveImpactPct !== null ? `${liveImpactPct.toFixed(2)}%` : "—"}
          </span>
        </span>
      </div>
    </section>
  );
}
