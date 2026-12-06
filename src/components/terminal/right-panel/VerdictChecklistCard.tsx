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
  liveImpactPct: number | null;
  intelError: boolean;
  onRetryIntel: () => void;
}

export function VerdictChecklistCard({
  verdict,
  effectiveRiskAmountUsd,
  hasValidOrderAmount,
  liveImpactPct,
  intelError,
  onRetryIntel,
}: VerdictChecklistCardProps) {
  const { locale, t } = useLanguage();
  const isVi = locale === "vi";

  const verdictTier = verdict.level;
  const unsafeChecks = verdict.checks.filter((c) => c.status !== "pass");
  const unsafeFailCount = unsafeChecks.filter((c) => c.status === "fail").length;
  const unsafeWarnCount = unsafeChecks.filter((c) => c.status === "warn").length;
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
  const riskBadgeClass = isHighRisk
    ? "border-down/35 bg-down/15 text-down"
    : isSafeVerdict
      ? "border-up/35 bg-up/15 text-up"
      : "border-amber-400/35 bg-amber-400/15 text-amber-300";
  const riskCardClass = isHighRisk
    ? "border-down/35 bg-down/[0.04]"
    : isSafeVerdict
      ? "border-up/30 bg-up/[0.04]"
      : "border-amber-400/35 bg-amber-400/[0.04]";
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
      className={`rounded-[var(--radius-panel)] border p-2.5 ${riskCardClass}`}
    >
      {/* Checklist Verdict Header (no arbitrary /100 score) */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-[var(--radius-control)] border px-2 py-0.5 text-xs font-bold tracking-wide ${riskBadgeClass}`}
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
          <span
            data-testid="pretrade-verdict-summary"
            className={`truncate text-xs font-medium ${
              isHighRisk
                ? "text-down"
                : isSafeVerdict
                  ? "text-up"
                  : "text-amber-300"
            }`}
          >
            {formatPreTradeVerdictSummary(verdict, isVi)}
          </span>
        </div>
      </div>

      {/* Collapsible 6-Criteria Safety Audit Summary */}
      <details
        data-testid="verdict-criteria-toggle"
        className="daneon-disclosure nodrag nopan mt-2.5 rounded-[var(--radius-control)] border border-border bg-surface-1 px-2 py-1.5"
      >
        <summary className="text-[11px] font-medium text-zinc-200 hover:text-white">
          <span className="inline-flex flex-wrap items-center gap-1.5">
            {isSafeVerdict ? (
              <span className="font-semibold text-up">
                ✓{" "}
                {t(
                  `Đạt ${verdict.passedCount}/${verdict.totalCount} kiểm tra an toàn`,
                  `${verdict.passedCount}/${verdict.totalCount} safety checks passed`,
                )}
              </span>
            ) : (
              <>
                {unsafeFailCount > 0 && (
                  <span className="font-semibold text-down">
                    ✗{" "}
                    {t(
                      `${unsafeFailCount} rủi ro không an toàn`,
                      `${unsafeFailCount} unsafe condition${unsafeFailCount > 1 ? "s" : ""}`,
                    )}
                  </span>
                )}
                {unsafeFailCount > 0 && unsafeWarnCount > 0 && (
                  <span className="text-zinc-600" aria-hidden="true">
                    ·
                  </span>
                )}
                {unsafeWarnCount > 0 && (
                  <span className="font-semibold text-amber-300">
                    ⚠{" "}
                    {t(
                      `${unsafeWarnCount} lưu ý`,
                      `${unsafeWarnCount} warning${unsafeWarnCount > 1 ? "s" : ""}`,
                    )}
                  </span>
                )}
                <span className="text-zinc-500">
                  ({verdict.passedCount}/{verdict.totalCount})
                </span>
              </>
            )}
          </span>
        </summary>

        <div className="mt-2 space-y-1.5 border-t border-border pt-2 text-[11px]">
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
                className="nodrag nopan inline-flex shrink-0 items-center gap-1 rounded border border-border bg-surface-2 px-1.5 py-0.5 font-medium text-zinc-200 hover:bg-surface-3"
              >
                <RefreshCw className="h-3 w-3" aria-hidden="true" />
                <span>{t("Thử lại", "Retry")}</span>
              </button>
            </div>
          )}
        </div>
      </details>

      {/* Live Risk Estimate Synced to Selected Order Size & Real Jupiter Slippage */}
      <div className="mt-2 grid grid-cols-2 gap-1.5 font-mono text-[11px] tabular-nums">
        <UiTooltip
          content={t(
            `Ước tính mức lỗ nếu giá giảm 20% với lệnh $${Math.round(effectiveRiskAmountUsd).toLocaleString("en-US")}`,
            `Estimated loss if price drops 20% on a $${Math.round(effectiveRiskAmountUsd).toLocaleString("en-US")} order`,
          )}
          side="top"
        >
          <div className="cursor-help rounded-[var(--radius-control)] border border-border bg-surface-1 px-2 py-1.5">
            <div className="font-sans text-[11px] text-zinc-400">
              {t("Nếu giảm 20%", "On -20% drop")}
            </div>
            <div
              className={`mt-0.5 text-sm font-semibold ${
                hasValidOrderAmount ? "text-down" : "text-zinc-400"
              }`}
            >
              {formattedMaxLoss}
            </div>
          </div>
        </UiTooltip>
        <div className="rounded-[var(--radius-control)] border border-border bg-surface-1 px-2 py-1.5">
          <div className="font-sans text-[11px] text-zinc-400">
            {t("Trượt giá thật", "Live Impact")}
          </div>
          <div
            className={`mt-0.5 text-sm font-semibold ${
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
          </div>
        </div>
      </div>
    </section>
  );
}
