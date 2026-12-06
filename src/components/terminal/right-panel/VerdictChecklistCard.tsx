"use client";

import { AlertTriangle, RefreshCw, ShieldAlert, ShieldCheck } from "lucide-react";
import { UiTooltip } from "@/components/ui/Tooltip";
import { useLanguage } from "@/lib/i18n";
import {
  formatPreTradeVerdictSummary,
  type PreTradeVerdictSummary,
} from "@/lib/solana-onchain";

export interface VerdictChecklistCardProps {
  verdict: PreTradeVerdictSummary;
  effectiveRiskAmountUsd: number;
  hasValidOrderAmount: boolean;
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
  const rawMaxLossUsd = Number.isFinite(verdict.maxLossUsd)
    ? Math.max(0, verdict.maxLossUsd)
    : 0;
  const maxLossUsd = Math.round(rawMaxLossUsd);
  const formattedMaxLoss = !hasValidOrderAmount
    ? "—"
    : rawMaxLossUsd === 0
      ? "$0"
      : maxLossUsd === 0
        ? "<$1"
        : `-$${maxLossUsd.toLocaleString("en-US")}`;

  const isHighRisk = verdictTier === "danger" || unsafeFailCount > 0;
  const isSafeVerdict = verdictTier === "safe" && !hasRiskWarnings;
  const riskStripClass = isHighRisk
    ? "bg-down/[0.07]"
    : isSafeVerdict
      ? "bg-up/[0.06]"
      : "bg-amber-400/[0.06]";
  const riskToneText = isHighRisk
    ? "text-down"
    : isSafeVerdict
      ? "text-up"
      : "text-amber-300";
  const riskLabel = isHighRisk
    ? t("NGUY HIỂM", "HIGH RISK")
    : isSafeVerdict
      ? t("AN TOÀN", "SAFE")
      : t("CẨN TRỌNG", "CAUTION");
  const orderedVerdictChecks = [
    ...unsafeChecks,
    ...verdict.checks.filter((c) => c.status === "pass"),
  ];

  return (
    <section
      data-testid="pretrade-verdict-card"
      data-verdict-tier={verdictTier}
      className={`border-b border-border px-3 py-2 ${riskStripClass}`}
    >
      {/* Flat 2-Line Hairline Verdict Strip (Mẫu 1): Tier + Expandable 6-Check Summary */}
      <details
        data-testid="verdict-criteria-toggle"
        className="daneon-disclosure nodrag nopan"
      >
        <summary className="text-[11.5px] leading-snug">
          <span className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
            <span
              className={`inline-flex shrink-0 items-center gap-1 font-semibold tracking-wide ${riskToneText}`}
            >
              {isHighRisk ? (
                <ShieldAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              ) : isSafeVerdict ? (
                <ShieldCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              ) : (
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              )}
              <span>{riskLabel}</span>
            </span>
            <span className="text-zinc-600" aria-hidden="true">
              ·
            </span>
            <span
              data-testid="pretrade-verdict-summary"
              className={`truncate font-medium ${riskToneText}`}
            >
              {formatPreTradeVerdictSummary(verdict, isVi)}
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
                    `Ước tính mức lỗ nếu giá giảm 20% với lệnh $${Math.round(effectiveRiskAmountUsd).toLocaleString("en-US")}`,
                    `Estimated loss if price drops 20% on a $${Math.round(effectiveRiskAmountUsd).toLocaleString("en-US")} order`,
                  )
                : t(
                    "Nhập số tiền lệnh để tính mức lỗ khi giảm 20%",
                    "Enter an order amount to estimate -20% downside loss",
                  )
            }
            side="top"
          >
            <span className="cursor-help text-[var(--ink-muted)]">
              {t("Nếu giảm 20%:", "-20% drop:")}{" "}
              <span
                className={`font-semibold ${
                  hasValidOrderAmount ? "text-down" : "text-zinc-400"
                }`}
              >
                {formattedMaxLoss}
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
