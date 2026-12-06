"use client";

import { useCallback, useMemo, useState } from "react";
import { VersionedTransaction } from "@solana/web3.js";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  ArrowRightLeft,
  CheckCircle2,
  Circle,
  ExternalLink,
  FlaskConical,
  Link2,
  Loader2,
  Play,
  ShieldCheck,
  Wallet,
  Workflow,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import {
  buildExecutionFlowFromGenUi,
  resolveLiveStepMetrics,
  type ExecutionStepSpec,
} from "@/lib/execution-flow";
import { formatTokenPrice, formatUsdCompact } from "@/lib/format";
import { useLanguage } from "@/lib/i18n";
import type {
  ExecutionProtocol,
  ProtocolSimulateResponse,
} from "@/lib/protocol-simulate";
import type { SolanaInjectedProvider } from "@/lib/solana-wallet-client";
import type { SolanaPool } from "@/lib/types";
import { useWorkbenchStore } from "@/store/workbenchStore";
import type { WhiteboardNodeItem } from "@/whiteboard/types";

export interface ExecutionFlowPanelProps {
  node: WhiteboardNodeItem;
  pool: SolanaPool;
  allNodes: WhiteboardNodeItem[];
  allPools: SolanaPool[];
  walletAddress?: string | null;
  walletProvider?: SolanaInjectedProvider | null;
  onOpenWalletConnect?: () => void;
  onFocusNode?: (nodeId: string) => void;
  onApplyAmountToSwap?: (amountUsd: number, poolAddress?: string) => void;
}

type StepRunStatus = "idle" | "running" | "ok" | "warn" | "error";

interface StepRunState {
  status: StepRunStatus;
  response?: ProtocolSimulateResponse;
  error?: string;
  signing?: boolean;
  txSignature?: string;
  signError?: string;
}

const PROTOCOL_DISPLAY_LABELS: Record<ExecutionProtocol, string> = {
  "solana-audit": "Solana RPC",
  jupiter: "Jupiter v6",
  orca: "Orca Whirlpool",
  raydium: "Raydium CLMM",
  meteora: "Meteora DLMM",
  kamino: "Kamino Lend",
  jito: "Jito Stake",
};

const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

function shortenProgramId(id: string): string {
  if (!id || id.length <= 12) return id;
  return `${id.slice(0, 4)}…${id.slice(-4)}`;
}

function StepStatusIcon({
  status,
  className = "h-3.5 w-3.5 shrink-0",
}: {
  status: StepRunStatus;
  className?: string;
}) {
  switch (status) {
    case "running":
      return <Loader2 className={`${className} animate-spin text-accent`} aria-hidden="true" />;
    case "ok":
      return <CheckCircle2 className={`${className} text-up`} aria-hidden="true" />;
    case "warn":
      return <AlertTriangle className={`${className} text-amber-300`} aria-hidden="true" />;
    case "error":
      return <XCircle className={`${className} text-down`} aria-hidden="true" />;
    default:
      return <Circle className={`${className} text-zinc-500`} aria-hidden="true" />;
  }
}

export function ExecutionFlowPanel({
  node,
  pool,
  allNodes,
  allPools,
  walletAddress,
  walletProvider,
  onOpenWalletConnect,
  onFocusNode,
  onApplyAmountToSwap,
}: ExecutionFlowPanelProps) {
  const { locale, t } = useLanguage();
  const isVi = locale === "vi";
  const tradingMode = useWorkbenchStore((s) => s.tradingMode);

  const [stepStates, setStepStates] = useState<Record<string, StepRunState>>({});
  const [runAllBusy, setRunAllBusy] = useState(false);

  const sourceGenUiId = node.executionFlowConfig?.sourceGenUiNodeId;
  const linkedGenUiNode = useMemo(
    () =>
      sourceGenUiId
        ? allNodes.find((n) => n.id === sourceGenUiId) ?? null
        : null,
    [allNodes, sourceGenUiId]
  );

  const resolvedPool = useMemo(() => {
    const addr = node.executionFlowConfig?.poolAddress || node.poolAddress;
    if (addr) {
      const hit = allPools.find((p) => p.address === addr);
      if (hit) return hit;
    }
    return pool;
  }, [allPools, node.executionFlowConfig?.poolAddress, node.poolAddress, pool]);

  const config = useMemo(
    () =>
      node.executionFlowConfig ??
      buildExecutionFlowFromGenUi({
        genUiNode: linkedGenUiNode,
        pool: resolvedPool,
        isVi,
      }),
    [node.executionFlowConfig, linkedGenUiNode, resolvedPool, isVi]
  );

  const resolvedSteps = useMemo(
    () =>
      config.steps.map((step) => ({
        step,
        live: resolveLiveStepMetrics(step, linkedGenUiNode, resolvedPool),
      })),
    [config.steps, linkedGenUiNode, resolvedPool]
  );

  const anySyncedFromGenUi = resolvedSteps.some((entry) => entry.live.syncedFromGenUi);

  const simulateSingleStep = useCallback(
    async (
      step: ExecutionStepSpec,
      live: { amountUsd: number; rangePct?: number }
    ): Promise<{ status: StepRunStatus; response?: ProtocolSimulateResponse }> => {
      setStepStates((prev) => ({
        ...prev,
        [step.id]: {
          ...(prev[step.id] ?? { status: "idle" }),
          status: "running",
          error: undefined,
        },
      }));

      const effectiveSimWallet =
        tradingMode === "demo" && !walletProvider
          ? undefined
          : (walletAddress ?? undefined);

      try {
        const res = await fetch("/api/protocol-simulate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            protocol: step.protocol,
            inputMint: step.inputMint || USDC_MINT,
            outputMint: step.outputMint || config.baseMint,
            outputSymbol: step.outputSymbol || config.baseSymbol,
            poolAddress: step.poolAddress || config.poolAddress || resolvedPool.address,
            amountUsd: Math.max(1, Math.round(live.amountUsd * 100) / 100),
            rangePct: live.rangePct ?? step.rangePct,
            slippageBps: step.slippageBps ?? 50,
            userPublicKey: effectiveSimWallet,
          }),
        });

        const payload = (await res.json()) as ProtocolSimulateResponse & {
          error?: string;
        };

        if (!res.ok) {
          const errMsg = payload.error || `HTTP ${res.status}`;
          setStepStates((prev) => ({
            ...prev,
            [step.id]: {
              ...(prev[step.id] ?? { status: "idle" }),
              status: "error",
              error: errMsg,
            },
          }));
          return { status: "error" };
        }

        const hasWarning =
          Boolean(payload.warningVi || payload.warningEn) ||
          (typeof payload.priceImpactPct === "number" &&
            payload.priceImpactPct >= 10);

        let nextStatus: StepRunStatus;
        if (!payload.ok) {
          nextStatus =
            payload.slot !== null ||
            payload.unitsConsumed !== null ||
            Boolean(payload.auditVerdict)
              ? "warn"
              : "error";
        } else if (hasWarning) {
          nextStatus = "warn";
        } else {
          nextStatus = "ok";
        }

        setStepStates((prev) => ({
          ...prev,
          [step.id]: {
            ...(prev[step.id] ?? { status: "idle" }),
            status: nextStatus,
            response: payload,
            error: undefined,
          },
        }));
        return { status: nextStatus, response: payload };
      } catch (err) {
        const errMsg =
          err instanceof Error
            ? err.message
            : t("Không thể gọi API mô phỏng Mainnet", "Protocol simulation request failed");
        setStepStates((prev) => ({
          ...prev,
          [step.id]: {
            ...(prev[step.id] ?? { status: "idle" }),
            status: "error",
            error: errMsg,
          },
        }));
        return { status: "error" };
      }
    },
    [
      config.baseMint,
      config.baseSymbol,
      config.poolAddress,
      resolvedPool.address,
      tradingMode,
      walletAddress,
      walletProvider,
      t,
    ]
  );

  const handleSimulateAll = useCallback(async () => {
    if (runAllBusy || resolvedSteps.length === 0) return;
    setRunAllBusy(true);
    let totalCu = 0;
    let latestSlot: number | null = null;
    let okCount = 0;
    let warnCount = 0;
    let errCount = 0;

    try {
      for (const { step, live } of resolvedSteps) {
        const result = await simulateSingleStep(step, live);
        if (result.status === "ok") okCount += 1;
        else if (result.status === "warn") warnCount += 1;
        else errCount += 1;

        if (result.response?.unitsConsumed) {
          totalCu += result.response.unitsConsumed;
        }
        if (result.response?.slot) {
          latestSlot = result.response.slot;
        }
      }

      const slotPart =
        latestSlot !== null
          ? `Slot #${latestSlot.toLocaleString("en-US")}`
          : "Solana Mainnet";
      const cuPart =
        totalCu > 0 ? `${totalCu.toLocaleString("en-US")} CU` : "RPC Verified";
      const desc = `${slotPart} · ${cuPart} · ${okCount}/${resolvedSteps.length} PASS`;

      if (errCount > 0) {
        toast.error(
          t("Mô phỏng luồng có bước gặp lỗi", "Flow simulation completed with errors"),
          { description: desc }
        );
      } else if (warnCount > 0) {
        toast.warning(
          t(
            `Mô phỏng hoàn tất (${warnCount} cảnh báo rủi ro)`,
            `Simulation finished (${warnCount} risk notice${warnCount > 1 ? "s" : ""})`
          ),
          { description: desc }
        );
      } else {
        toast.success(
          t(
            "Mô phỏng toàn bộ luồng Mainnet thành công",
            "Full Mainnet flow simulation succeeded"
          ),
          { description: desc }
        );
      }
    } finally {
      setRunAllBusy(false);
    }
  }, [runAllBusy, resolvedSteps, simulateSingleStep, t]);

  const handleSignJupiterStep = useCallback(
    async (step: ExecutionStepSpec, amountUsd: number) => {
      if (!walletAddress || !walletProvider?.signAndSendTransaction) return;
      setStepStates((prev) => ({
        ...prev,
        [step.id]: {
          ...(prev[step.id] ?? { status: "idle" }),
          signing: true,
          signError: undefined,
        },
      }));

      try {
        const amountRaw = String(
          Math.max(1_000_000, Math.round(amountUsd * 1_000_000))
        );
        const res = await fetch("/api/jupiter-swap", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            inputMint: step.inputMint || USDC_MINT,
            outputMint: step.outputMint || config.baseMint,
            amountRaw,
            slippageBps: step.slippageBps ?? 50,
            userPublicKey: walletAddress,
          }),
        });
        const data = (await res.json()) as {
          swapTransaction?: string;
          error?: string;
        };
        if (!res.ok || !data.swapTransaction) {
          throw new Error(
            data.error || `Swap builder returned HTTP ${res.status}`
          );
        }

        const binStr = atob(data.swapTransaction);
        const txBytes = new Uint8Array(binStr.length);
        for (let i = 0; i < binStr.length; i += 1) {
          txBytes[i] = binStr.charCodeAt(i);
        }

        const versionedTx = VersionedTransaction.deserialize(txBytes);
        const signed = await walletProvider.signAndSendTransaction(versionedTx);
        const signature =
          typeof signed === "string"
            ? signed
            : signed && typeof signed === "object" && "signature" in signed
              ? String(signed.signature)
              : "";

        setStepStates((prev) => ({
          ...prev,
          [step.id]: {
            ...(prev[step.id] ?? { status: "ok" }),
            signing: false,
            txSignature: signature || undefined,
            signError: undefined,
          },
        }));
        toast.success(
          t(
            "Đã gửi giao dịch Jupiter lên Solana Mainnet",
            "Jupiter swap submitted to Solana Mainnet"
          )
        );
      } catch (err) {
        const msg =
          err instanceof Error
            ? err.message
            : t(
                "Đã hủy hoặc từ chối ký trên ví",
                "Swap cancelled or rejected in wallet"
              );
        setStepStates((prev) => ({
          ...prev,
          [step.id]: {
            ...(prev[step.id] ?? { status: "idle" }),
            signing: false,
            signError: msg,
          },
        }));
        toast.error(t("Ký giao dịch Jupiter thất bại", "Jupiter swap signing failed"), {
          description: msg,
        });
      }
    },
    [walletAddress, walletProvider, config.baseMint, t]
  );

  const canSignSwap = Boolean(
    walletAddress && walletProvider?.signAndSendTransaction
  );

  return (
    <div
      data-testid="execution-flow-panel"
      className="flex h-full w-full flex-col overflow-hidden bg-surface-1 text-zinc-100"
    >
      {/* Top Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface-2 px-3.5 py-2.5">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-border bg-surface-3 text-accent">
            <Workflow className="h-3.5 w-3.5" aria-hidden="true" />
          </span>
          <h2 className="truncate text-sm font-semibold tracking-tight text-zinc-100">
            {isVi ? config.titleVi : config.titleEn}
          </h2>
          <span
            data-testid="exec-sim-signer-badge"
            className={`inline-flex shrink-0 items-center rounded-[var(--radius-control)] border px-1.5 py-0.5 font-mono text-[10.5px] font-medium ${
              tradingMode === "demo" && !walletProvider
                ? "border-accent/30 bg-accent/10 text-accent"
                : walletProvider
                  ? "border-up/30 bg-up/10 text-up"
                  : "border-border bg-surface-1 text-zinc-300"
            }`}
          >
            {tradingMode === "demo" && !walletProvider
              ? t("Chế độ Demo (Dry-Run)", "Demo Dry-Run")
              : walletProvider
                ? t("Ví thật đã kết nối", "Connected Wallet")
                : walletAddress
                  ? t("Xem ví (Chỉ đọc)", "Watch-Only")
                  : t("Dry-Run công khai", "Public Dry-Run")}
          </span>
          {anySyncedFromGenUi && (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-[var(--radius-control)] border border-up/25 bg-up/10 px-2 py-0.5 text-[11px] font-medium text-up">
              <Link2 className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span>{t("Đồng bộ từ Micro-App", "Synced from Micro-App")}</span>
            </span>
          )}
          {linkedGenUiNode && onFocusNode && (
            <button
              type="button"
              data-testid="exec-back-to-genui-btn"
              onClick={() => onFocusNode(linkedGenUiNode.id)}
              className="nodrag nopan inline-flex h-6 shrink-0 items-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface-1 px-2 text-[11px] font-medium text-zinc-200 transition-colors hover:border-border-focus hover:bg-surface-3 hover:text-accent"
            >
              <ArrowLeft className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span>
                {t("Chỉnh thông số Micro-App", "Edit Micro-App Params")}
              </span>
            </button>
          )}
        </div>

        <button
          type="button"
          data-testid="exec-simulate-all-btn"
          disabled={runAllBusy || resolvedSteps.length === 0}
          onClick={() => void handleSimulateAll()}
          className="nodrag nopan inline-flex h-7 shrink-0 items-center gap-1.5 rounded-[var(--radius-control)] bg-accent px-3 text-xs font-semibold text-zinc-950 transition-colors hover:bg-accent/90 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {runAllBusy ? (
            <>
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              <span>{t("Đang mô phỏng luồng...", "Simulating Flow...")}</span>
            </>
          ) : (
            <>
              <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
              <span>
                {t("Chạy mô phỏng toàn bộ luồng", "Simulate All Steps")}
              </span>
            </>
          )}
        </button>
      </div>

      {/* Visual Step Progress Rail */}
      <div className="flex flex-wrap items-center gap-1.5 border-b border-border bg-surface-0 px-3.5 py-2 text-[11px]">
        {resolvedSteps.map(({ step }, idx) => {
          const st = stepStates[step.id]?.status ?? "idle";
          const railClass =
            st === "ok"
              ? "border-up/35 bg-up/10 text-up"
              : st === "warn"
                ? "border-amber-400/35 bg-amber-400/10 text-amber-300"
                : st === "error"
                  ? "border-down/35 bg-down/10 text-down"
                  : st === "running"
                    ? "border-border-focus bg-accent/10 text-accent"
                    : "border-border bg-surface-2 text-zinc-300";
          return (
            <div key={step.id} className="inline-flex items-center gap-1.5">
              {idx > 0 && (
                <ArrowRight
                  className="h-3.5 w-3.5 shrink-0 text-zinc-500"
                  aria-hidden="true"
                />
              )}
              <span
                className={`inline-flex items-center gap-1.5 rounded-[var(--radius-control)] border px-2 py-1 font-medium ${railClass}`}
              >
                <StepStatusIcon status={st} className="h-3.5 w-3.5 shrink-0" />
                <span className="font-mono text-[11px]">
                  {t(`Bước ${step.stepNumber}`, `Step ${step.stepNumber}`)}
                </span>
                <span className="text-zinc-500" aria-hidden="true">
                  ·
                </span>
                <span>{PROTOCOL_DISPLAY_LABELS[step.protocol]}</span>
              </span>
            </div>
          );
        })}
      </div>

      {/* Scrollable Step Cards Body */}
      <div className="daneon-scroll min-h-0 flex-1 space-y-2.5 overflow-y-auto p-3">
        {resolvedSteps.map(({ step, live }) => {
          const state = stepStates[step.id] ?? { status: "idle" as StepRunStatus };
          const res = state.response;
          const isRunning = state.status === "running";
          const effectiveWarning = res
            ? isVi
              ? res.warningVi
              : res.warningEn
            : null;
          const isHighImpact =
            typeof res?.priceImpactPct === "number" && res.priceImpactPct >= 10;

          const receiptPillClass =
            state.status === "ok"
              ? "border-up/30 bg-up/10 text-up"
              : state.status === "warn"
                ? "border-amber-400/35 bg-amber-400/10 text-amber-300"
                : "border-down/35 bg-down/10 text-down";
          const receiptPillLabel =
            state.status === "ok"
              ? "✓ Mainnet OK"
              : state.status === "warn"
                ? isHighImpact && res?.priceImpactPct !== null && res?.priceImpactPct !== undefined
                  ? t(
                      `⚠ Mainnet OK · Trượt ${res.priceImpactPct.toFixed(1)}%`,
                      `⚠ Mainnet OK · ${res.priceImpactPct.toFixed(1)}% Impact`
                    )
                  : t("⚠ Mainnet OK · Cảnh báo", "⚠ Mainnet OK · Notice")
                : t("✗ Lỗi mô phỏng", "✗ Simulation Error");

          return (
            <section
              key={step.id}
              data-testid={`exec-step-card-${step.stepNumber}`}
              className="rounded-[var(--radius-panel)] border border-border bg-surface-2 p-3"
            >
              {/* Card Header: Step # + Title + Protocol + Live Synced Amount */}
              <div className="flex flex-wrap items-start justify-between gap-2.5">
                <div className="flex min-w-0 flex-1 items-start gap-2.5">
                  <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-border-focus bg-surface-1 font-mono text-xs font-semibold text-accent">
                    {step.stepNumber}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <h3 className="text-sm font-semibold text-zinc-100">
                        {isVi ? step.titleVi : step.titleEn}
                      </h3>
                      <span className="rounded-[var(--radius-control)] border border-border bg-surface-1 px-1.5 py-0.5 font-mono text-[11px] text-accent">
                        {PROTOCOL_DISPLAY_LABELS[step.protocol]}
                      </span>
                      {live.rangePct !== undefined && (
                        <span className="rounded-[var(--radius-control)] border border-border bg-surface-1 px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-zinc-200">
                          ±{live.rangePct.toLocaleString("en-US", { maximumFractionDigits: 1 })}%
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 text-[11px] leading-snug text-zinc-400">
                      {isVi ? step.subtitleVi : step.subtitleEn}
                    </p>
                  </div>
                </div>

                {/* Live Amount Pill */}
                <div className="shrink-0 rounded-[var(--radius-control)] border border-border bg-surface-1 px-2.5 py-1.5 text-right font-mono tabular-nums">
                  <div className="text-xs font-semibold text-zinc-100">
                    ${Math.round(live.amountUsd).toLocaleString("en-US")}{" "}
                    <span className="text-zinc-400">
                      {step.inputSymbol} → {step.outputSymbol}
                    </span>
                  </div>
                  {live.syncedFromGenUi && (
                    <div className="font-sans text-[11px] text-up">
                      {t("Cập nhật theo thanh trượt", "Live slider sync")}
                    </div>
                  )}
                </div>
              </div>

              {/* Action Row */}
              <div className="mt-2.5 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  data-testid={`exec-sim-step-${step.stepNumber}`}
                  disabled={isRunning || runAllBusy}
                  onClick={() => void simulateSingleStep(step, live)}
                  className="nodrag nopan inline-flex h-7 items-center gap-1.5 rounded-[var(--radius-control)] border border-border bg-surface-1 px-2.5 text-xs font-medium text-zinc-100 transition-colors hover:border-border-focus hover:bg-surface-3 hover:text-accent disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {isRunning ? (
                    <>
                      <Loader2
                        className="h-3.5 w-3.5 animate-spin text-accent"
                        aria-hidden="true"
                      />
                      <span>{t("Đang mô phỏng...", "Simulating...")}</span>
                    </>
                  ) : (
                    <>
                      <FlaskConical
                        className="h-3.5 w-3.5 text-accent"
                        aria-hidden="true"
                      />
                      <span>{t("Mô phỏng bước này", "Simulate Step")}</span>
                    </>
                  )}
                </button>

                {step.protocol === "jupiter" && canSignSwap && (
                  <button
                    type="button"
                    disabled={Boolean(state.signing)}
                    onClick={() => void handleSignJupiterStep(step, live.amountUsd)}
                    className="nodrag nopan inline-flex h-7 items-center gap-1.5 rounded-[var(--radius-control)] bg-accent px-2.5 text-xs font-semibold text-zinc-950 transition-colors hover:bg-accent/90 disabled:opacity-60"
                  >
                    {state.signing ? (
                      <>
                        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                        <span>{t("Đang ký...", "Signing...")}</span>
                      </>
                    ) : (
                      <>
                        <Wallet className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{t("Ký Swap", "Sign Swap")}</span>
                      </>
                    )}
                  </button>
                )}

                {step.protocol === "jupiter" &&
                  !canSignSwap &&
                  tradingMode === "demo" &&
                  onApplyAmountToSwap && (
                    <button
                      type="button"
                      data-testid={`exec-push-swap-${step.stepNumber}`}
                      onClick={() =>
                        onApplyAmountToSwap(live.amountUsd, resolvedPool.address)
                      }
                      className="nodrag nopan inline-flex h-7 items-center gap-1.5 rounded-[var(--radius-control)] bg-up px-2.5 text-xs font-semibold text-zinc-950 transition-colors hover:bg-up/90"
                    >
                      <ArrowRightLeft className="h-3.5 w-3.5" aria-hidden="true" />
                      <span className="font-mono tabular-nums">
                        {t(
                          `Đổi $${Math.round(live.amountUsd).toLocaleString("en-US")}`,
                          `Swap $${Math.round(live.amountUsd).toLocaleString("en-US")}`
                        )}
                      </span>
                    </button>
                  )}

                {step.protocol === "jupiter" &&
                  !canSignSwap &&
                  tradingMode !== "demo" &&
                  onOpenWalletConnect && (
                    <button
                      type="button"
                      onClick={onOpenWalletConnect}
                      className="nodrag nopan inline-flex h-7 items-center gap-1.5 rounded-[var(--radius-control)] border border-border bg-surface-1 px-2.5 text-xs font-medium text-zinc-300 transition-colors hover:border-border-focus hover:bg-surface-3 hover:text-white"
                    >
                      <Wallet className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                      <span>{t("Kết nối ví để ký", "Connect Wallet")}</span>
                    </button>
                  )}

                <a
                  href={res?.deepLinkUrl || step.deepLinkUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="nodrag nopan inline-flex h-7 items-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface-1 px-2.5 text-xs font-medium text-zinc-300 transition-colors hover:border-border-focus hover:bg-surface-3 hover:text-zinc-100"
                >
                  <span>
                    {t(
                      `Mở ${res?.deepLinkLabel || step.deepLinkLabel}`,
                      `Open ${res?.deepLinkLabel || step.deepLinkLabel}`
                    )}
                  </span>
                  <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
                </a>
              </div>

              {/* Wallet Swap Signature / Sign Error */}
              {(state.txSignature || state.signError) && (
                <div
                  role={state.signError ? "alert" : "status"}
                  className={`mt-2 flex items-center justify-between gap-2 rounded-[var(--radius-control)] border px-2.5 py-1.5 text-[11px] ${
                    state.signError
                      ? "border-down/30 bg-down/10 text-red-200"
                      : "border-up/30 bg-up/10 text-up"
                  }`}
                >
                  <span className="truncate">
                    {state.signError ??
                      t(
                        "Giao dịch đã gửi lên Solana Mainnet",
                        "Transaction submitted to Solana Mainnet"
                      )}
                  </span>
                  {state.txSignature && (
                    <a
                      href={`https://solscan.io/tx/${state.txSignature}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex shrink-0 items-center gap-1 font-mono text-accent hover:underline"
                    >
                      Solscan <ExternalLink className="h-3 w-3" aria-hidden="true" />
                    </a>
                  )}
                </div>
              )}

              {/* Live Mainnet Simulation Receipt */}
              {(res || state.error) && (
                <div
                  data-testid={`exec-step-receipt-${step.stepNumber}`}
                  className="mt-2.5 space-y-2 rounded-[var(--radius-control)] border border-border bg-surface-1 p-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span
                      className={`inline-flex items-center rounded border px-1.5 py-0.5 font-mono text-[11px] font-semibold ${receiptPillClass}`}
                    >
                      {receiptPillLabel}
                    </span>
                    {res && (
                      <span className="inline-flex items-center gap-1.5 font-mono text-[11px] tabular-nums text-zinc-400">
                        <span>
                          {res.simulationMode === "connected-wallet"
                            ? walletProvider
                              ? t("Ví đã kết nối", "Connected Wallet")
                              : t("Xem ví (Chỉ đọc)", "Watch-Only")
                            : res.simulationMode === "rpc-verify"
                              ? "Mainnet RPC"
                              : t("Dry-Run · 0 phí", "Public Dry-Run")}
                        </span>
                        <span className="text-zinc-600" aria-hidden="true">
                          ·
                        </span>
                        <span className="text-zinc-300">
                          {res.latencyMs.toLocaleString("en-US")} ms
                        </span>
                      </span>
                    )}
                  </div>

                  {state.error && (
                    <div
                      role="alert"
                      className="rounded border border-down/30 bg-down/10 px-2 py-1.5 text-[11px] leading-snug text-red-200"
                    >
                      {state.error}
                    </div>
                  )}

                  {res && (
                    <p className="text-[11px] leading-snug text-zinc-300">
                      {isVi ? res.summaryVi : res.summaryEn}
                    </p>
                  )}

                  {effectiveWarning && (
                    <div
                      role="alert"
                      className="rounded border border-amber-400/30 bg-amber-400/10 px-2 py-1.5 text-[11px] leading-snug text-amber-200"
                    >
                      {effectiveWarning}
                    </div>
                  )}

                  {/* Telemetry Strip */}
                  {res && (
                    <div className="grid grid-cols-2 gap-1.5 font-mono text-[11px] tabular-nums sm:grid-cols-4">
                      <div className="rounded border border-border bg-surface-2 px-2 py-1.5">
                        <div className="font-sans text-[11px] text-zinc-500">
                          Slot
                        </div>
                        <div className="mt-0.5 whitespace-nowrap font-semibold text-zinc-100">
                          {res.slot !== null
                            ? `#${res.slot.toLocaleString("en-US")}`
                            : "—"}
                        </div>
                      </div>

                      <div className="rounded border border-border bg-surface-2 px-2 py-1.5">
                        <div className="font-sans text-[11px] text-zinc-500">
                          Compute Units
                        </div>
                        <div className="mt-0.5 whitespace-nowrap font-semibold text-zinc-100">
                          {res.unitsConsumed !== null
                            ? `${res.unitsConsumed.toLocaleString("en-US")} CU`
                            : "RPC"}
                        </div>
                      </div>

                      <div className="rounded border border-border bg-surface-2 px-2 py-1.5">
                        <div className="font-sans text-[11px] text-zinc-500">
                          {res.outAmountUi !== null
                            ? t("Ước tính nhận", "Est. Output")
                            : t("Trượt giá", "Impact")}
                        </div>
                        <div className="mt-0.5 truncate font-semibold text-zinc-100">
                          {res.outAmountUi !== null
                            ? `${res.outAmountUi.toLocaleString("en-US", {
                                maximumFractionDigits: 4,
                              })} ${res.outSymbol ?? step.outputSymbol}`
                            : res.priceImpactPct !== null
                              ? `${res.priceImpactPct.toFixed(2)}%`
                              : "—"}
                        </div>
                      </div>

                      <div className="rounded border border-border bg-surface-2 px-2 py-1.5">
                        <div className="font-sans text-[11px] text-zinc-500">
                          {t("Trượt giá / Program", "Impact / Program")}
                        </div>
                        <div className="mt-0.5 truncate font-semibold text-zinc-100">
                          {res.priceImpactPct !== null ? (
                            <span
                              className={
                                res.priceImpactPct >= 10
                                  ? "text-down"
                                  : res.priceImpactPct >= 2
                                    ? "text-amber-300"
                                    : "text-up"
                              }
                            >
                              {res.priceImpactPct.toFixed(2)}%
                            </span>
                          ) : res.verifiedProgramName ? (
                            res.verifiedProgramName
                          ) : (
                            "—"
                          )}
                        </div>
                      </div>
                    </div>
                  )}

                  {/* CLMM V3 Deposit Split Preview */}
                  {res?.lpDepositSplit && (
                    <div className="rounded border border-border bg-surface-2 p-2 text-[11px]">
                      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-zinc-200">
                          {t("Tỷ lệ nạp thanh khoản CLMM V3", "CLMM V3 Deposit Split")}{" "}
                          <span className="font-mono text-zinc-400">
                            [{formatTokenPrice(res.lpDepositSplit.lowerPriceUsd)} –{" "}
                            {formatTokenPrice(res.lpDepositSplit.upperPriceUsd)}]
                          </span>
                        </span>
                        {res.lpDepositSplit.poolVerifiedOnChain && (
                          <span className="inline-flex items-center gap-1 rounded border border-up/25 bg-up/10 px-1.5 py-0.5 font-mono text-[11px] text-up">
                            <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                            {t("Pool xác thực on-chain", "Pool Verified On-Chain")}
                          </span>
                        )}
                      </div>
                      <div className="grid grid-cols-2 gap-1.5 font-mono tabular-nums">
                        <div className="rounded border border-border bg-surface-1 px-2 py-1">
                          <span className="text-zinc-400">
                            {res.lpDepositSplit.baseSymbol}:{" "}
                          </span>
                          <span className="font-semibold text-zinc-100">
                            {res.lpDepositSplit.baseTokenAmount.toLocaleString("en-US", {
                              maximumFractionDigits: 4,
                            })}
                          </span>
                        </div>
                        <div className="rounded border border-border bg-surface-1 px-2 py-1">
                          <span className="text-zinc-400">USDC: </span>
                          <span className="font-semibold text-zinc-100">
                            {formatUsdCompact(res.lpDepositSplit.quoteUsdAmount)}
                          </span>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Audit Verdict Collapsible Summary */}
                  {res?.auditVerdict && (() => {
                    const av = res.auditVerdict;
                    const wc = av.warnCount ?? 0;
                    return (
                      <details className="daneon-disclosure nodrag nopan rounded border border-border bg-surface-2 px-2 py-1.5 text-[11px]">
                        <summary className="font-medium text-zinc-200 hover:text-white">
                          <span className="inline-flex flex-wrap items-center gap-1.5">
                            <span className="font-semibold text-up">
                              ✓{" "}
                              {t(
                                `Đạt ${av.passedCount}/${av.totalCount} tiêu chí`,
                                `Passed ${av.passedCount}/${av.totalCount} checks`
                              )}
                            </span>
                            {av.failedCount > 0 && (
                              <>
                                <span className="text-zinc-600" aria-hidden="true">
                                  ·
                                </span>
                                <span className="font-semibold text-down">
                                  ✗{" "}
                                  {t(
                                    `Không đạt ${av.failedCount}`,
                                    `Failed ${av.failedCount}`
                                  )}
                                </span>
                              </>
                            )}
                            {wc > 0 && (
                              <>
                                <span className="text-zinc-600" aria-hidden="true">
                                  ·
                                </span>
                                <span className="font-semibold text-amber-300">
                                  ⚠ {t(`${wc} lưu ý`, `${wc} warn`)}
                                </span>
                              </>
                            )}
                          </span>
                        </summary>
                        <div className="mt-2 space-y-1.5 border-t border-border pt-2">
                          {av.checks.map((chk) => {
                            const glyph =
                              chk.status === "pass"
                                ? "✓"
                                : chk.status === "warn"
                                  ? "⚠"
                                  : "✗";
                            const tone =
                              chk.status === "pass"
                                ? "text-up"
                                : chk.status === "warn"
                                  ? "text-amber-300"
                                  : "text-down";
                            return (
                              <div
                                key={chk.id}
                                className="flex items-start gap-1.5 leading-snug"
                              >
                                <span
                                  className={`shrink-0 font-mono font-bold ${tone}`}
                                  aria-hidden="true"
                                >
                                  {glyph}
                                </span>
                                <div className="min-w-0 flex-1">
                                  <span className="font-medium text-zinc-200">
                                    {isVi ? chk.labelVi : chk.labelEn}:{" "}
                                  </span>
                                  <span
                                    className={
                                      chk.status === "pass" ? "text-zinc-400" : tone
                                    }
                                  >
                                    {isVi ? chk.detailVi : chk.detailEn}
                                  </span>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </details>
                    );
                  })()}

                  {/* Verified Accounts (RPC) + Executed CPI Programs + Solscan Link */}
                  {res && (
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-1.5 text-[11px] text-zinc-400">
                      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                        {res.verifiedProgramId && (
                          <span
                            title={res.verifiedProgramId}
                            className="rounded border border-up/30 bg-up/10 px-1.5 py-0.5 font-mono text-up"
                          >
                            {t("RPC xác thực:", "RPC verified:")}{" "}
                            {res.verifiedProgramName || PROTOCOL_DISPLAY_LABELS[res.protocol]}{" "}
                            ({shortenProgramId(res.verifiedProgramId)})
                          </span>
                        )}
                        {res.verifiedAccounts
                          ?.filter((acc) => acc.address !== res.verifiedProgramId)
                          .slice(0, 2)
                          .map((acc) => (
                            <span
                              key={acc.address}
                              title={acc.address}
                              className="rounded border border-border bg-surface-2 px-1.5 py-0.5 font-mono text-zinc-300"
                            >
                              {acc.label} ({shortenProgramId(acc.address)})
                            </span>
                          ))}
                        {res.programsInvoked
                          .slice(0, 4)
                          .map((prog) => (
                            <span
                              key={prog}
                              className="rounded border border-accent/25 bg-accent/10 px-1.5 py-0.5 font-mono text-accent"
                            >
                              CPI: {prog}
                            </span>
                          ))}
                      </div>
                      <a
                        href={res.solscanUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="nodrag nopan inline-flex shrink-0 items-center gap-1 font-mono text-accent hover:underline"
                      >
                        <span>Solscan</span>
                        <ExternalLink className="h-3 w-3" aria-hidden="true" />
                      </a>
                    </div>
                  )}

                  {/* Collapsible On-Chain BPF Logs */}
                  {res && res.logs.length > 0 && (
                    <details className="daneon-disclosure nodrag nopan border-t border-border pt-1.5">
                      <summary className="text-[11px] font-medium text-zinc-300 hover:text-zinc-100">
                        {t(
                          `Nhật ký BPF On-Chain (${res.logs.length} dòng)`,
                          `On-Chain BPF Logs (${res.logs.length} lines)`
                        )}
                      </summary>
                      <pre className="daneon-scroll mt-1.5 max-h-44 overflow-y-auto rounded-[var(--radius-control)] border border-border bg-surface-0 p-2 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-all text-zinc-300">
                        {res.logs.join("\n")}
                      </pre>
                    </details>
                  )}
                </div>
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
}

export default ExecutionFlowPanel;
