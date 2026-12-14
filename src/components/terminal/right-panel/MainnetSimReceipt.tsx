"use client";

import { ExternalLink } from "lucide-react";
import { useLanguage } from "@/lib/i18n";
import type { JupiterSimulateResponse } from "@/lib/jupiter-simulate";
import { localizeExecutionError } from "./helpers";

export interface MainnetSimReceiptProps {
  simResult: JupiterSimulateResponse | null;
  simError: string | null;
  fallbackImpactPct: number | null;
  hasWalletProvider: boolean;
}

export function MainnetSimReceipt({
  simResult,
  simError,
  fallbackImpactPct,
  hasWalletProvider,
}: MainnetSimReceiptProps) {
  const { locale, t } = useLanguage();
  const isVi = locale === "vi";

  const isOk = Boolean(simResult?.ok);
  const effectiveSimImpact = simResult?.priceImpactPct ?? fallbackImpactPct ?? 0;
  const isHighImpactSim =
    isOk && Number.isFinite(effectiveSimImpact) && effectiveSimImpact >= 10;
  const isRouteWarn = Boolean(
    simResult &&
      !simResult.ok &&
      (simResult.slot !== null ||
        simResult.unitsConsumed !== null ||
        simResult.logs.length > 0),
  );
  const statusPillClass = isHighImpactSim
    ? effectiveSimImpact >= 25
      ? "border-down/35 bg-down/10 text-down"
      : "border-amber-400/35 bg-amber-400/10 text-amber-300"
    : isOk
      ? "border-up/30 bg-up/10 text-up"
      : isRouteWarn
        ? "border-amber-400/30 bg-amber-400/10 text-amber-300"
        : "border-down/30 bg-down/10 text-down";
  const statusPillText = isHighImpactSim
    ? t(
        `⚠ Trượt giá ${effectiveSimImpact.toFixed(1)}%`,
        `⚠ ${effectiveSimImpact.toFixed(1)}% Impact`,
      )
    : isOk
      ? t("✓ Hợp lệ", "✓ Valid")
      : isRouteWarn
        ? t("⚠ Kiểm tra số dư / Tuyến", "⚠ Check Balance / Route")
        : t("✗ Lỗi mô phỏng", "✗ Simulation Error");
  const rawErrorDetail = !isOk ? (simResult?.errSummary ?? simError) : null;
  const errorDetailText = rawErrorDetail
    ? localizeExecutionError(rawErrorDetail, isVi)
    : null;
  const inlinePrograms = simResult ? simResult.programsInvoked.slice(0, 3) : [];
  const overflowPrograms = simResult ? simResult.programsInvoked.slice(3) : [];

  return (
    <div
      data-testid="simulate-tx-receipt"
      className="mt-2 space-y-2 rounded-[var(--radius-control)] border border-border bg-surface-1 p-2"
    >
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <span
          className={`inline-flex items-center rounded border px-1.5 py-0.5 font-mono text-[11px] font-semibold ${statusPillClass}`}
        >
          {statusPillText}
        </span>
        {simResult && (
          <span className="inline-flex items-center gap-1 font-mono text-[11px] tabular-nums text-zinc-400">
            <span>
              {simResult.simulationMode === "connected-wallet"
                ? hasWalletProvider
                  ? t("Ví đã kết nối", "Connected")
                  : t("Chỉ đọc", "Watch-only")
                : t("Ví công khai", "Dry-run")}
            </span>
            <span className="text-zinc-600" aria-hidden="true">
              ·
            </span>
            <span className="text-zinc-300">
              {simResult.latencyMs.toLocaleString("en-US")} ms
            </span>
          </span>
        )}
      </div>

      {isHighImpactSim && (
        <div
          role="alert"
          data-testid="simulate-tx-impact-warning"
          className="rounded border border-down/30 bg-down/10 px-2 py-1.5 text-[11px] leading-snug text-red-200"
        >
          {t(
            `Lệnh mô phỏng mất ~${effectiveSimImpact.toFixed(1)}% giá trị do trượt giá cực lớn / thanh khoản mỏng.`,
            `Simulated swap loses ~${effectiveSimImpact.toFixed(1)}% of value due to extreme slippage / thin liquidity.`,
          )}
        </div>
      )}

      {errorDetailText && (
        <div
          role="status"
          className={`rounded border px-2 py-1 text-[11px] leading-snug ${
            isRouteWarn
              ? "border-amber-400/25 bg-amber-400/10 text-amber-200"
              : "border-down/30 bg-down/10 text-red-200"
          }`}
        >
          {errorDetailText}
        </div>
      )}

      {simResult && (
        <details className="daneon-disclosure nodrag nopan border-t border-border pt-1.5">
          <summary className="text-[11px] font-medium text-zinc-400 hover:text-zinc-100">
            Solana RPC · simulateTransaction
          </summary>

          <div className="mt-2 space-y-2">
            <p className="text-[11px] text-zinc-400">{t("Kết quả mô phỏng tại slot ghi bên dưới. Khi gửi, giá và trạng thái tài khoản có thể đổi.",
              "Simulation at the slot below. Prices and account state can change before submission.")}</p>
            <div className="grid grid-cols-2 gap-1.5 font-mono text-[11px] tabular-nums">
              <div className="rounded border border-border bg-surface-2 px-2 py-1">
                <div className="font-sans text-[10px] text-zinc-500">Slot</div>
                <div className="whitespace-nowrap font-semibold text-zinc-100">
                  {simResult.slot !== null
                    ? `#${simResult.slot.toLocaleString("en-US")}`
                    : "—"}
                </div>
              </div>
              <div className="rounded border border-border bg-surface-2 px-2 py-1">
                <div className="font-sans text-[10px] text-zinc-500">
                  Compute Units
                </div>
                <div className="whitespace-nowrap font-semibold text-zinc-100">
                  {simResult.unitsConsumed !== null
                    ? `${simResult.unitsConsumed.toLocaleString("en-US")} CU`
                    : "—"}
                </div>
              </div>
            </div>

            {inlinePrograms.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {inlinePrograms.map((prog) => (
                  <span
                    key={prog}
                    className="rounded border border-border bg-surface-2 px-1.5 py-0.5 font-mono text-[10.5px] text-zinc-300"
                  >
                    CPI: {prog}
                  </span>
                ))}
              </div>
            )}

            <div className="flex items-center justify-between gap-2 text-[10.5px] text-zinc-400">
              <span
                className="truncate font-mono text-zinc-500"
                title={simResult.rpcEndpointLabel}
              >
                {simResult.rpcEndpointLabel}
              </span>
              <a
                href={`https://solscan.io/account/${simResult.simulatedSigner}`}
                target="_blank"
                rel="noopener noreferrer"
                className="nodrag nopan inline-flex shrink-0 items-center gap-1 font-mono text-accent hover:underline"
              >
                <span>Solscan</span>
                <ExternalLink className="h-3 w-3" aria-hidden="true" />
              </a>
            </div>

            {(simResult.logs.length > 0 || overflowPrograms.length > 0) && (
              <details className="daneon-disclosure nodrag nopan border-t border-border/70 pt-1.5">
                <summary className="text-[10.5px] font-medium text-zinc-500 hover:text-zinc-200">
                  {t("Xem log thực thi", "View execution logs")}
                </summary>
                <div className="mt-1.5 space-y-1.5">
                  {overflowPrograms.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {overflowPrograms.map((prog) => (
                        <span
                          key={prog}
                          className="rounded border border-border bg-surface-2 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400"
                        >
                          CPI: {prog}
                        </span>
                      ))}
                    </div>
                  )}
                  {simResult.logs.length > 0 && (
                    <pre className="daneon-scroll max-h-44 overflow-y-auto rounded-[var(--radius-control)] border border-border bg-surface-0 p-2 font-mono text-[10.5px] leading-relaxed whitespace-pre-wrap break-all text-zinc-300">
                      {simResult.logs.join("\n")}
                    </pre>
                  )}
                </div>
              </details>
            )}
          </div>
        </details>
      )}
    </div>
  );
}
