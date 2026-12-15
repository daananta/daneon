"use client";

import { RefreshCw } from "lucide-react";
import { UiTooltip } from "@/components/ui/Tooltip";
import { useLanguage } from "@/lib/i18n";
import type {
  PreTradeCheckItem,
  PreTradeVerdictSummary,
} from "@/lib/solana-onchain";

function buildConciseVerdictHeadline(
  unsafeChecks: PreTradeCheckItem[],
  isVi: boolean,
): { summary: string; tooltip: string } {
  if (unsafeChecks.length === 0) {
    const clearText = isVi
      ? "Đạt kiểm tra cơ bản trước lệnh"
      : "Baseline order checks passed";
    return { summary: clearText, tooltip: clearText };
  }

  const failChecks = unsafeChecks.filter((c) => c.status === "fail");
  const primary = failChecks[0] ?? unsafeChecks[0];
  const primaryDetail =
    (isVi ? primary.detailVi : primary.detailEn) ||
    (isVi ? primary.labelVi : primary.labelEn);
  const fullTooltip =
    unsafeChecks.length > 1
      ? `${primaryDetail} (+${unsafeChecks.length - 1})`
      : primaryDetail;

  // Combine institutional Mint + Freeze warnings cleanly when neither is a critical fail
  const mintWarn = unsafeChecks.find(
    (c) => c.id === "mint" && c.status === "warn",
  );
  const freezeWarn = unsafeChecks.find(
    (c) => c.id === "freeze" && c.status === "warn",
  );
  if (failChecks.length === 0 && mintWarn && freezeWarn) {
    const combinedRaw = `${mintWarn.detailEn} ${freezeWarn.detailEn} ${mintWarn.detailVi} ${freezeWarn.detailVi}`;
    const isUnverified = /unverified|chưa xác minh/i.test(combinedRaw);
    const hasT22 = unsafeChecks.some((c) => c.id === "token2022");
    const isRwaOrStable =
      hasT22 || /rwa|stablecoin|pháp lý/i.test(combinedRaw);
    const base = isUnverified
      ? isVi
        ? "Mint/Freeze chưa xác minh RPC"
        : "Mint/Freeze unverified via RPC"
      : isRwaOrStable
        ? isVi
          ? "Mint/Freeze tổ chức · RWA"
          : "Institutional Mint/Freeze · RWA"
        : isVi
          ? "Mint/Freeze tổ chức · Cầu nối"
          : "Institutional Mint/Freeze · Bridged";
    const extra = unsafeChecks.length - 2;
    return {
      summary: extra > 0 ? `${base} (+${extra})` : base,
      tooltip: fullTooltip,
    };
  }

  const detailAll = `${primary.detailEn} ${primary.detailVi}`;
  const pctMatch = detailAll.match(/(\d+(?:\.\d+)?%)/);
  const tvlMatch = detailAll.match(/(\$[\d.,]+[KMB]?)/i);

  let headline = primaryDetail;
  if (primary.id === "mint") {
    if (primary.status === "fail") {
      headline = isVi
        ? "Quyền Mint đang bật · Rủi ro cao"
        : "Mint authority active · High risk";
    } else if (/unverified|chưa xác minh/i.test(detailAll)) {
      headline = isVi ? "Mint chưa xác minh RPC" : "Mint unverified via RPC";
    } else if (/rwa|stablecoin/i.test(detailAll)) {
      headline = isVi
        ? "Mint tổ chức · RWA"
        : "Institutional Mint · RWA";
    } else {
      headline = isVi
        ? "Mint tổ chức · Token cầu nối"
        : "Institutional Mint · Bridged";
    }
  } else if (primary.id === "freeze") {
    if (primary.status === "fail") {
      headline = isVi
        ? "Quyền Freeze đang bật · Rủi ro cao"
        : "Freeze authority active · High risk";
    } else if (/unverified|chưa xác minh/i.test(detailAll)) {
      headline = isVi ? "Freeze chưa xác minh RPC" : "Freeze unverified via RPC";
    } else if (/rwa|stablecoin/i.test(detailAll)) {
      headline = isVi
        ? "Freeze tổ chức · RWA"
        : "Institutional Freeze · RWA";
    } else {
      headline = isVi
        ? "Freeze lưu ký tổ chức"
        : "Institutional Freeze custody";
    }
  } else if (primary.id === "token2022") {
    if (primary.status === "fail") {
      if (/giả mạo|impersonat/i.test(detailAll)) {
        headline = isVi ? "Cảnh báo token giả mạo" : "Spoofed token warning";
      } else if (/paused|tạm dừng/i.test(detailAll)) {
        headline = isVi
          ? "Token-2022 đang tạm dừng"
          : "Token-2022 transfers paused";
      } else if (/frozen|đóng băng/i.test(detailAll)) {
        headline = isVi
          ? "Tài khoản mặc định bị đóng băng"
          : "Default account frozen";
      } else if (/transferhook/i.test(detailAll)) {
        headline = isVi
          ? "Token-2022 gắn TransferHook"
          : "Custom Token-2022 TransferHook";
      } else if (/permanentdelegate/i.test(detailAll)) {
        headline = isVi
          ? "Bật PermanentDelegate · Rủi ro"
          : "PermanentDelegate · High risk";
      } else if (pctMatch) {
        headline = isVi
          ? `Thuế chuyển ẩn ${pctMatch[1]}`
          : `High transfer tax ${pctMatch[1]}`;
      }
    } else if (/permanentdelegate/i.test(detailAll)) {
      headline = isVi
        ? "Token-2022 RWA · Lưu ký tổ chức"
        : "RWA Token-2022 · Custody";
    } else if (/transferhook/i.test(detailAll)) {
      headline = isVi
        ? "Token-2022 RWA · TransferHook"
        : "RWA Token-2022 · Hook";
    } else if (pctMatch) {
      headline = isVi
        ? `Phí chuyển Token-2022 ${pctMatch[1]}`
        : `Token-2022 fee ${pctMatch[1]}`;
    } else {
      headline = isVi
        ? "Token-2022 có quyền mở rộng"
        : "Mutable Token-2022 authority";
    }
  } else if (primary.id === "top10") {
    if (pctMatch) {
      headline =
        primary.status === "fail"
          ? isVi
            ? `Top 10 giữ ${pctMatch[1]} · Rủi ro xả`
            : `Top 10 hold ${pctMatch[1]} · Dump risk`
          : isVi
            ? `Top 10 giữ ${pctMatch[1]}`
            : `Top 10 hold ${pctMatch[1]}`;
    } else {
      headline = isVi
        ? "Chưa có dữ liệu Top 10"
        : "Top-10 share unavailable";
    }
  } else if (primary.id === "liquidity") {
    if (primary.status === "fail") {
      headline = /low pool activity/i.test(detailAll)
        ? isVi
          ? "Ít giao dịch trong pool"
          : "Low pool activity"
        : isVi
          ? `Thanh khoản mỏng (${tvlMatch?.[1] ?? "< $10K"})`
          : `Thin liquidity (${tvlMatch?.[1] ?? "< $10K"})`;
    } else {
      headline = tvlMatch
        ? isVi
          ? `Thanh khoản TVL ${tvlMatch[1]}`
          : `Moderate TVL ${tvlMatch[1]}`
        : isVi
          ? "Chưa có dữ liệu TVL"
          : "Pool TVL unavailable";
    }
  } else if (primary.id === "slippage") {
    if (primary.status === "fail") {
      headline = /honeypot/i.test(detailAll)
        ? isVi
          ? "Cảnh báo Honeypot"
          : "Honeypot flagged"
        : /no executable sell liquidity/i.test(detailAll)
          ? isVi ? "Thiếu thanh khoản bán" : "No sell liquidity"
          : /spoofed token/i.test(detailAll)
            ? isVi ? "Cảnh báo token giả mạo" : "Spoofed token warning"
            : isVi
              ? `Tác động giá cao ${pctMatch?.[1] ?? "≥10%"}`
              : `High price impact ${pctMatch?.[1] ?? "≥10%"}`;
    } else {
      headline = pctMatch
        ? isVi
          ? `Tác động giá ${pctMatch[1]}`
          : `Price impact ${pctMatch[1]}`
        : isVi
          ? "Chưa có báo giá Jupiter"
          : "Jupiter quote pending";
    }
  }

  const extra = unsafeChecks.length - 1;
  return {
    summary: extra > 0 ? `${headline} (+${extra})` : headline,
    tooltip: fullTooltip,
  };
}

export interface VerdictChecklistCardProps {
  verdict: PreTradeVerdictSummary;
  roundTripChangePct?: number | null;
  roundTripLoading?: boolean;
  isBuySide?: boolean;
  quoteSymbol?: string;
  liveImpactPct: number | null;
  intelPending: boolean;
  intelError: boolean;
  rpcVerified: boolean;
  onRetryIntel: () => void;
}

export function VerdictChecklistCard({
  verdict,
  roundTripChangePct = null,
  roundTripLoading = false,
  isBuySide = true,
  quoteSymbol = "USDC",
  liveImpactPct,
  intelPending,
  intelError,
  rpcVerified,
  onRetryIntel,
}: VerdictChecklistCardProps) {
  const { locale, t } = useLanguage();
  const isVi = locale === "vi";

  const verdictTier = verdict.level;
  const unsafeChecks = verdict.checks.filter((c) => c.status !== "pass");
  const unsafeFailCount = unsafeChecks.filter((c) => c.status === "fail").length;
  const hasRiskWarnings = unsafeChecks.length > 0;
  const hasLiveRoundTrip =
    typeof roundTripChangePct === "number" && Number.isFinite(roundTripChangePct);
  const formattedRoundTrip = !hasLiveRoundTrip
    ? roundTripLoading
      ? "…"
      : "—"
    : `${roundTripChangePct > 0 ? "+" : ""}${
        Math.abs(roundTripChangePct) > 0 && Math.abs(roundTripChangePct) < 0.05
          ? roundTripChangePct.toFixed(3)
          : roundTripChangePct.toFixed(2)
      }%`;

  const isHighRisk = verdictTier === "danger" || unsafeFailCount > 0;
  const isSafeVerdict = rpcVerified && verdictTier === "safe" && !hasRiskWarnings;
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
  const { summary: primaryFindingText, tooltip: primaryFindingTooltip } =
    buildConciseVerdictHeadline(unsafeChecks, isVi);
  const rpcStatus = !rpcVerified && !isHighRisk
    ? intelPending
      ? t("Đang kiểm tra mint qua RPC…", "Checking mint via Solana RPC…")
      : t("Chưa xác minh RPC", "RPC checks unavailable")
    : null;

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
              title={rpcStatus ?? primaryFindingTooltip}
              className={`truncate font-medium ${summaryTextClass}`}
            >
              {rpcStatus ?? primaryFindingText}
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

      {/* Inline 1-Row Live Execution Readout synced to Jupiter Buy + Sell-Back Quote */}
      <div className="mt-1.5 flex items-center justify-between gap-2 font-mono text-[11px] tabular-nums">
        {!isBuySide ? (
          <span className="text-[var(--ink-muted)]">
            {quoteSymbol === "USDC" ? (
              <>
                {t("Thoát về USDC:", "Exiting to USDC:")}{" "}
                <span className="font-semibold text-up">
                  {t("Chốt tiền mặt", "Cash exit")}
                </span>
              </>
            ) : (
              <>
                {t("Bán về SOL:", "Exiting to SOL:")}{" "}
                <span className="font-semibold text-zinc-200">
                  {t("Thoát trực tiếp", "Direct exit")}
                </span>
              </>
            )}
          </span>
        ) : (
          <UiTooltip
            content={t(
              "Chi phí mua và bán lại ngay lập tức theo báo giá Jupiter thực tế (chưa gồm phí mạng).",
              "Live Jupiter buy + immediate sell-back cost (excl. network fee).",
            )}
            side="top"
          >
            <span
              data-testid="verdict-roundtrip-cost"
              className="cursor-help text-[var(--ink-muted)]"
            >
              {t("Thoát 2 chiều:", "Round-trip:")}{" "}
              <span
                className={`font-semibold ${
                  !hasLiveRoundTrip
                    ? "text-zinc-400"
                    : roundTripChangePct <= -2
                      ? "font-bold text-down"
                      : roundTripChangePct <= -0.5
                        ? "text-amber-300"
                        : "text-up"
                }`}
              >
                {formattedRoundTrip}
              </span>
            </span>
          </UiTooltip>
        )}
        <span className="text-[var(--ink-muted)]">
          {isBuySide ? t("Tác động mua", "Buy impact") : t("Tác động bán", "Sell impact")}{" "}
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
