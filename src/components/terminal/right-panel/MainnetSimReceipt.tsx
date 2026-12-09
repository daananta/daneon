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
        `⚠ Mainnet OK · Trượt ${effectiveSimImpact.toFixed(1)}%`,
        `⚠ Mainnet OK · ${effectiveSimImpact.toFixed(1)}% Impact`,
      )
    : isOk
      ? "✓ Mainnet OK"
      : isRouteWarn
        ? t("⚠ Kiểm tra số dư / Route", "⚠ Check Balance / Route")
        : t("✗ Lỗi RPC", "✗ RPC Error");
  const rawErrorDetail = !isOk ? (simResult?.errSummary ?? simError) : null;
  const errorDetailText = rawErrorDetail
    ? localizeExecutionError(rawErrorDetail, isVi)
    : null;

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
                  ? t("Ví đã kết nối", "Connected Wallet")
                  : t("Xem ví (Chỉ đọc)", "Watch-Only (Read-Only)")
                : t("Kiểm tra thử · 0 phí", "Public Dry-Run")}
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
            `Giao dịch khớp on-chain nhưng lệnh mô phỏng mất ~${effectiveSimImpact.toFixed(1)}% giá trị do trượt giá cực lớn / thanh khoản mỏng.`,
            `Transaction executes on-chain, but the simulated swap loses ~${effectiveSimImpact.toFixed(1)}% of value due to extreme slippage / thin liquidity.`,
          )}
        </div>
      )}

      {simResult && (
        <div className="grid grid-cols-2 gap-1.5 font-mono text-[11px] tabular-nums">
          <div className="rounded border border-border bg-surface-2 px-2 py-1">
            <div className="font-sans text-[11px] text-zinc-500">Slot</div>
            <div className="whitespace-nowrap font-semibold text-zinc-100">
              {simResult.slot !== null
                ? `#${simResult.slot.toLocaleString("en-US")}`
                : "—"}
            </div>
          </div>
          <div className="rounded border border-border bg-surface-2 px-2 py-1">
            <div className="font-sans text-[11px] text-zinc-500">
              Compute Units
            </div>
            <div className="whitespace-nowrap font-semibold text-zinc-100">
              {simResult.unitsConsumed !== null
                ? `${simResult.unitsConsumed.toLocaleString("en-US")} CU`
                : "—"}
            </div>
          </div>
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

      {simResult && simResult.programsInvoked.length > 0 && (
        <div className="space-y-1">
          <div className="text-[11px] font-medium text-zinc-500">
            {t("Chương trình CPI", "CPI Programs")}
          </div>
          <div className="flex flex-wrap gap-1">
            {simResult.programsInvoked.map((prog) => (
              <span
                key={prog}
                className="rounded border border-border bg-surface-2 px-1.5 py-0.5 font-mono text-[11px] text-zinc-200"
              >
                {prog}
              </span>
            ))}
          </div>
        </div>
      )}

      {simResult && (
        <div className="flex items-center justify-between gap-2 border-t border-border pt-1.5 text-[11px] text-zinc-400">
          <span className="truncate font-mono" title={simResult.rpcEndpointLabel}>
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
      )}

      {simResult && simResult.logs.length > 0 && (
        <details className="daneon-disclosure nodrag nopan border-t border-border pt-1.5">
          <summary className="text-[11px] font-medium text-zinc-300 hover:text-zinc-100">
            {t(
              `Nhật ký BPF On-Chain (${simResult.logs.length} dòng)`,
              `On-Chain BPF Logs (${simResult.logs.length} lines)`,
            )}
          </summary>
          <pre className="daneon-scroll mt-1.5 max-h-44 overflow-y-auto rounded-[var(--radius-control)] border border-border bg-surface-0 p-2 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-all text-zinc-300">
            {simResult.logs.join("\n")}
          </pre>
        </details>
      )}
    </div>
  );
}
