"use client";

import { useEffect, useRef, useState } from "react";
import { VersionedTransaction } from "@solana/web3.js";
import { toast } from "sonner";
import { formatSignedUsd, formatTokenPrice } from "@/lib/format";
import { useLanguage } from "@/lib/i18n";
import {
  isPublicDryRunQuoteVerified,
  type JupiterSimulateResponse,
} from "@/lib/jupiter-simulate";
import {
  executePaperBuy,
  executePaperSell,
  type PaperPosition,
  type PaperWalletState,
} from "@/lib/paper-wallet";
import type {
  JupiterLiveQuote,
  PreTradeVerdictSummary,
} from "@/lib/solana-onchain";
import type { SolanaInjectedProvider } from "@/lib/solana-wallet-client";
import type { PriorityFeeTier } from "@/lib/swap-utils";
import { useWorkbenchStore, type LiveTradeRecord } from "@/store/workbenchStore";
import {
  formatSwapOutputAmount,
  localizeExecutionError,
  MIN_DEMO_BUY_USD,
  MIN_DEMO_SELL_USD,
  normalizeSimulateReceipt,
  rawAmountToUi,
  USDC_MINT,
  type SwapStatusNotice,
} from "./helpers";

export { localizeExecutionError };

const CLIENT_SIMULATE_TIMEOUT_MS = 14_000;
const CLIENT_SIMULATE_MAX_ATTEMPTS = 2;
const JUPITER_V6_PROGRAM_ID = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
const MAINNET_CONFIRM_MAX_ATTEMPTS = 15;
const MAINNET_CONFIRM_POLL_INTERVAL_MS = 2_000;

type ExtendedJupiterSimulatePayload = Partial<JupiterSimulateResponse> & {
  error?: string;
  programIdsInvoked?: string[];
  targetProgramInvoked?: boolean;
};

function isJupiterProgramInvokedInSim(sim: {
  targetProgramInvoked?: boolean;
  programIdsInvoked?: string[];
  programsInvoked?: string[];
}): boolean {
  return (
    sim.targetProgramInvoked === true ||
    (Array.isArray(sim.programIdsInvoked) &&
      sim.programIdsInvoked.includes(JUPITER_V6_PROGRAM_ID)) ||
    (Array.isArray(sim.programsInvoked) &&
      sim.programsInvoked.some((p) => /Jupiter|JUP6Lkb/i.test(p)))
  );
}

async function fetchJupiterSimulateWithRetry(
  payload: Record<string, unknown>,
  options?: {
    externalSignal?: AbortSignal;
    timeoutMs?: number;
    maxAttempts?: number;
  },
): Promise<{
  res: Response;
  data: ExtendedJupiterSimulatePayload;
}> {
  const timeoutMs = options?.timeoutMs ?? CLIENT_SIMULATE_TIMEOUT_MS;
  const maxAttempts = options?.maxAttempts ?? CLIENT_SIMULATE_MAX_ATTEMPTS;
  const externalSignal = options?.externalSignal;

  let lastErr: unknown = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (externalSignal?.aborted) {
      const abortErr = new Error("Scope aborted");
      abortErr.name = "AbortError";
      throw abortErr;
    }

    const attemptController = new AbortController();
    let timedOut = false;
    const onExternalAbort = () => attemptController.abort();
    externalSignal?.addEventListener("abort", onExternalAbort, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      attemptController.abort();
    }, timeoutMs);

    try {
      const res = await fetch("/api/jupiter-simulate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: attemptController.signal,
        body: JSON.stringify(payload),
      });

      const data = (await res
        .json()
        .catch(() => ({}))) as ExtendedJupiterSimulatePayload;

      const isTransientHttp = res.status === 502 || res.status === 504;
      if (isTransientHttp && attempt < maxAttempts && !externalSignal?.aborted) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        continue;
      }

      return { res, data };
    } catch (err) {
      if (externalSignal?.aborted) {
        throw err;
      }
      lastErr = timedOut
        ? new Error("Solana RPC / Jupiter upstream timed out")
        : err;
      if (attempt < maxAttempts) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        continue;
      }
      throw lastErr;
    } finally {
      clearTimeout(timer);
      externalSignal?.removeEventListener("abort", onExternalAbort);
    }
  }

  throw lastErr instanceof Error
    ? lastErr
    : new Error("Solana RPC / Jupiter upstream timed out");
}

export interface UseSwapExecutionParams {
  poolAddress: string;
  baseMint: string;
  baseSymbol: string;
  quoteSymbol: string;
  activeQuoteAsset: "USDC" | "SOL";
  tradeSide: "buy" | "sell";
  isBuySide: boolean;
  quoteScopeKey: string;
  simScopeKey: string;
  activeInputMint: string;
  activeOutputMint: string;
  activeAmountRaw: string;
  activeInputAmountUi: number;
  activeOutputDecimals: number;
  resolvedBaseDecimals: number;
  parsedBuyAmount: number;
  parsedSellAmount: number;
  slippageBps: number;
  priorityFeeTier: PriorityFeeTier;
  jitoMev: boolean;
  canSimulateSwap: boolean;
  intelPendingForBuy: boolean;
  verdictTier: PreTradeVerdictSummary["level"];
  dangerConfirmKey: string;
  paperDangerConfirmScope: string | null;
  setPaperDangerConfirmScope: (scope: string | null) => void;
  jupiterQuote: JupiterLiveQuote | null;
  solPriceUsd: number;
  activeLivePriceUsd: number;
  walletAddress: string | null;
  walletProvider: SolanaInjectedProvider | null;
  paperWallet: PaperWalletState;
  heldActivePosition: PaperPosition | null;
  setPaperWallet: (next: PaperWalletState) => void;
  recordLiveTrade: (trade: LiveTradeRecord) => void;
  requestWalletRefresh: () => void;
  onClearSellInput: () => void;
}

export function useSwapExecution({
  poolAddress,
  baseMint,
  baseSymbol,
  quoteSymbol,
  activeQuoteAsset,
  tradeSide,
  isBuySide,
  quoteScopeKey,
  simScopeKey,
  activeInputMint,
  activeOutputMint,
  activeAmountRaw,
  activeInputAmountUi,
  activeOutputDecimals,
  resolvedBaseDecimals,
  parsedBuyAmount,
  parsedSellAmount,
  slippageBps,
  priorityFeeTier,
  jitoMev,
  canSimulateSwap,
  intelPendingForBuy,
  verdictTier,
  dangerConfirmKey,
  paperDangerConfirmScope,
  setPaperDangerConfirmScope,
  jupiterQuote,
  solPriceUsd,
  activeLivePriceUsd,
  walletAddress,
  walletProvider,
  paperWallet,
  heldActivePosition,
  setPaperWallet,
  recordLiveTrade,
  requestWalletRefresh,
  onClearSellInput,
}: UseSwapExecutionParams) {
  const { locale, t } = useLanguage();
  const isVi = locale === "vi";

  const [paperExecuting, setPaperExecuting] = useState(false);
  const [swapSigning, setSwapSigning] = useState(false);
  const [swapStatusState, setSwapStatusState] = useState<
    ({ key: string } & SwapStatusNotice) | null
  >(null);

  const [simLoadingKey, setSimLoadingKey] = useState<string | null>(null);
  const [simResultState, setSimResultState] = useState<{
    key: string;
    data: JupiterSimulateResponse;
  } | null>(null);
  const [simErrorState, setSimErrorState] = useState<{
    key: string;
    message: string;
  } | null>(null);
  const simAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      simAbortRef.current?.abort();
    };
  }, [simScopeKey]);

  const simLoading = simLoadingKey === simScopeKey;
  const simResult =
    simResultState?.key === simScopeKey ? simResultState.data : null;
  const simError =
    simErrorState?.key === simScopeKey ? simErrorState.message : null;
  const swapStatus: SwapStatusNotice | null =
    swapStatusState?.key === quoteScopeKey ? swapStatusState : null;

  const handleSimulateSwap = async () => {
    if (!canSimulateSwap) return;
    simAbortRef.current?.abort();
    const controller = new AbortController();
    simAbortRef.current = controller;
    const targetScope = simScopeKey;

    setSimLoadingKey(targetScope);
    setSimErrorState((prev) => (prev?.key === targetScope ? null : prev));

    try {
      const { res, data } = await fetchJupiterSimulateWithRetry(
        {
          inputMint: activeInputMint,
          outputMint: activeOutputMint,
          amountRaw: activeAmountRaw,
          slippageBps,
          priorityFeeTier,
          jitoMev,
          ...(walletAddress ? { userPublicKey: walletAddress } : {}),
        },
        { externalSignal: controller.signal },
      );
      if (controller.signal.aborted) return;

      if (
        typeof data.ok === "boolean" &&
        typeof data.simulatedSigner === "string"
      ) {
        const rawReceipt = normalizeSimulateReceipt(data);
        const hasOnChainSignal =
          rawReceipt.slot !== null ||
          rawReceipt.unitsConsumed !== null ||
          rawReceipt.logs.length > 0;
        const localizedErr =
          !rawReceipt.ok && !hasOnChainSignal
            ? localizeExecutionError(
                rawReceipt.errSummary ?? data.error ?? `HTTP ${res.status}`,
                isVi,
              )
            : rawReceipt.errSummary;
        const receipt: JupiterSimulateResponse =
          localizedErr !== rawReceipt.errSummary
            ? { ...rawReceipt, errSummary: localizedErr }
            : rawReceipt;
        setSimResultState({ key: targetScope, data: receipt });

        if (receipt.ok) {
          const cuText =
            receipt.unitsConsumed !== null
              ? `${receipt.unitsConsumed.toLocaleString("en-US")} CU`
              : "—";
          const slotText =
            receipt.slot !== null
              ? `Slot #${receipt.slot.toLocaleString("en-US")}`
              : "Mainnet";
          const simImpact =
            receipt.priceImpactPct ?? jupiterQuote?.priceImpactPct ?? 0;
          if (Number.isFinite(simImpact) && simImpact >= 10) {
            toast.warning(
              t(
                `Mainnet OK · Trượt giá cực lớn (${simImpact.toFixed(1)}%)`,
                `Mainnet OK · Extreme Impact (${simImpact.toFixed(1)}%)`,
              ),
              {
                description: `${slotText} · ${cuText} · ${t(
                  `Mất ~${simImpact.toFixed(1)}% giá trị khi hoán đổi`,
                  `Swap loses ~${simImpact.toFixed(1)}% of value`,
                )}`,
              },
            );
          } else {
            toast.success(
              t("Mô phỏng Mainnet thành công", "Mainnet simulation succeeded"),
              {
                description: `${slotText} · ${cuText} · ${receipt.programsInvoked.length} CPI`,
              },
            );
          }
        } else if (
          !walletAddress &&
          isPublicDryRunQuoteVerified({
            simulationMode: receipt.simulationMode,
            ok: receipt.ok,
            hasValidQuote: Boolean(
              receipt.outAmount &&
                /^\d+$/.test(receipt.outAmount) &&
                Number(receipt.outAmount) > 0,
            ),
            targetProgramInvoked: isJupiterProgramInvokedInSim({
              targetProgramInvoked: data.targetProgramInvoked,
              programIdsInvoked: data.programIdsInvoked,
              programsInvoked:
                Array.isArray(data.programsInvoked) && data.programsInvoked.length > 0
                  ? data.programsInvoked
                  : receipt.programsInvoked,
            }),
            signerBalanceLimited: receipt.signerBalanceLimited,
            rpcErr: receipt.rpcErr,
            logs: receipt.logs,
            errSummary: receipt.errSummary,
          })
        ) {
          const slotText =
            receipt.slot !== null
              ? `Slot #${receipt.slot.toLocaleString("en-US")}`
              : "Mainnet";
          toast.success(
            t(
              "Tuyến Jupiter Mainnet hợp lệ (Demo sẵn sàng khớp)",
              "Mainnet Jupiter route verified (Demo ready)",
            ),
            {
              description: `${slotText} · ${t(
                "Ví chạy thử công khai giới hạn số dư — Ví Demo vẫn khớp theo giá thực tế",
                "Public dry-run signer balance limited — Demo wallet settles on live quote",
              )}`,
            },
          );
        } else if (hasOnChainSignal) {
          toast.warning(
            t(
              "Mô phỏng phát hiện cảnh báo on-chain",
              "Simulation flagged an on-chain warning",
            ),
            {
              description:
                receipt.errSummary ??
                t("Kiểm tra số dư hoặc độ trượt giá", "Check balance or slippage"),
            },
          );
        } else {
          toast.error(
            t("Mô phỏng Mainnet thất bại", "Mainnet simulation failed"),
            {
              description: localizeExecutionError(
                receipt.errSummary ?? data.error ?? `HTTP ${res.status}`,
                isVi,
              ),
            },
          );
        }
        return;
      }

      throw new Error(
        localizeExecutionError(
          data.errSummary || data.error || `Simulation returned HTTP ${res.status}`,
          isVi,
        ),
      );
    } catch (err) {
      if (controller.signal.aborted) return;
      const rawMsg =
        err instanceof Error
          ? err.message
          : t("Không thể gọi RPC mô phỏng Mainnet", "Mainnet RPC simulation failed");
      const msg = localizeExecutionError(rawMsg, isVi);
      setSimResultState((prev) => (prev?.key === targetScope ? null : prev));
      setSimErrorState({ key: targetScope, message: msg });
      toast.error(t("Mô phỏng Mainnet thất bại", "Mainnet simulation failed"), {
        description: msg,
      });
    } finally {
      if (!controller.signal.aborted) {
        setSimLoadingKey((prev) => (prev === targetScope ? null : prev));
      }
    }
  };

  const handlePrepareAndSignSwap = async (bypassDangerGate = false) => {
    if (
      !walletAddress ||
      !walletProvider?.signAndSendTransaction ||
      !baseMint ||
      activeAmountRaw === "0"
    ) {
      return;
    }

    if (intelPendingForBuy) {
      toast.error(
        t(
          "Đang hoàn tất kiểm toán an toàn on-chain — vui lòng đợi trong giây lát",
          "Completing on-chain safety audit — please wait a moment",
        ),
      );
      return;
    }

    if (
      isBuySide &&
      verdictTier === "danger" &&
      !bypassDangerGate &&
      paperDangerConfirmScope !== dangerConfirmKey
    ) {
      setPaperDangerConfirmScope(dangerConfirmKey);
      return;
    }

    setSwapSigning(true);
    setSwapStatusState(null);
    const targetScope = quoteScopeKey;
    const targetSimScope = simScopeKey;
    try {
      const { res: simRes, data: simData } =
        await fetchJupiterSimulateWithRetry({
          inputMint: activeInputMint,
          outputMint: activeOutputMint,
          amountRaw: activeAmountRaw,
          slippageBps,
          priorityFeeTier,
          jitoMev,
          userPublicKey: walletAddress,
        });
      const rawPreflightReceipt = normalizeSimulateReceipt(simData, {
        simulationMode: "connected-wallet",
        fallbackSigner: walletAddress,
        fallbackAmountRaw: activeAmountRaw,
        isDownscaledDryRun: false,
      });
      const preflightReceipt: JupiterSimulateResponse =
        !rawPreflightReceipt.ok && rawPreflightReceipt.errSummary
          ? {
              ...rawPreflightReceipt,
              errSummary: localizeExecutionError(
                rawPreflightReceipt.errSummary,
                isVi,
              ),
            }
          : rawPreflightReceipt;
      setSimResultState({ key: targetSimScope, data: preflightReceipt });

      if (!simRes.ok || !preflightReceipt.ok) {
        throw new Error(
          preflightReceipt.errSummary ||
            localizeExecutionError(
              simData.error ||
                t(
                  "Mô phỏng tiền kiểm Mainnet thất bại — đã chặn ký giao dịch để bảo vệ ví",
                  "Pre-flight Mainnet simulation failed — signing blocked to protect wallet",
                ),
              isVi,
            ),
        );
      }

      const expectedOutAmountRaw =
        preflightReceipt.outAmount?.trim() ||
        jupiterQuote?.outAmount?.trim() ||
        undefined;
      const res = await fetch("/api/jupiter-swap", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          inputMint: activeInputMint,
          outputMint: activeOutputMint,
          amountRaw: activeAmountRaw,
          slippageBps,
          priorityFeeTier,
          jitoMev,
          userPublicKey: walletAddress,
          outputSymbol: isBuySide ? baseSymbol : quoteSymbol,
          riskOverrideConfirmed: Boolean(bypassDangerGate),
          ...(expectedOutAmountRaw && /^\d+$/.test(expectedOutAmountRaw)
            ? { expectedOutAmountRaw }
            : {}),
        }),
      });
      const data = (await res.json()) as {
        swapTransaction?: string;
        lastValidBlockHeight?: number | null;
        outAmount?: string;
        priceImpactPct?: number;
        routeLabels?: string[];
        simulation?: {
          ok?: boolean;
          slot?: number | null;
          unitsConsumed?: number | null;
          programsInvoked?: string[];
          logs?: string[];
          errSummary?: string | null;
          rpcEndpointLabel?: string;
        } | null;
        error?: string;
      };
      if (!res.ok || !data.swapTransaction) {
        throw new Error(data.error || `Swap builder returned HTTP ${res.status}`);
      }
      if (data.simulation && data.simulation.ok === false) {
        throw new Error(
          data.simulation.errSummary ||
            t(
              "Mô phỏng trực tiếp giao dịch sắp ký thất bại trên Mainnet — đã hủy ký để bảo vệ ví.",
              "Exact-transaction Mainnet simulation failed — aborted before wallet signing."
            )
        );
      }

      // TOCTOU Route Drift Guard: verify live Jupiter outAmount has not drifted below simulated preflight output
      const rawSimOut = preflightReceipt.outAmount?.trim() ?? "";
      const rawLiveOut =
        typeof data.outAmount === "string" ? data.outAmount.trim() : "";
      if (/^\d+$/.test(rawSimOut) && /^\d+$/.test(rawLiveOut)) {
        const simOut = BigInt(rawSimOut);
        const liveOut = BigInt(rawLiveOut);
        if (simOut > BigInt(0) && liveOut > BigInt(0)) {
          const safeSlippageBps = Number.isFinite(slippageBps)
            ? Math.max(0, Math.round(slippageBps))
            : 50;
          const minAcceptable =
            (simOut *
              BigInt(
                Math.max(100, 10_000 - Math.min(5_000, safeSlippageBps + 50)),
              )) /
            BigInt(10_000);
          if (liveOut < minAcceptable) {
            const simOutUi = rawAmountToUi(rawSimOut, activeOutputDecimals);
            const liveOutUi = rawAmountToUi(rawLiveOut, activeOutputDecimals);
            const outSym = isBuySide ? baseSymbol : quoteSymbol;
            const outIsUsdc = isBuySide
              ? baseMint === USDC_MINT
              : activeQuoteAsset === "USDC";
            const driftPct =
              simOutUi > 0 ? ((simOutUi - liveOutUi) / simOutUi) * 100 : 0;
            const driftMsg = t(
              `Tuyến Jupiter thực tế đã trượt -${driftPct.toFixed(2)}% thấp hơn đầu ra mô phỏng (${formatSwapOutputAmount(liveOutUi, outIsUsdc)} so với ${formatSwapOutputAmount(simOutUi, outIsUsdc)} ${outSym}) — đã tự động hủy ký ví, vui lòng thử lại.`,
              `Live Jupiter route drifted -${driftPct.toFixed(2)}% below simulated output (${formatSwapOutputAmount(liveOutUi, outIsUsdc)} vs ${formatSwapOutputAmount(simOutUi, outIsUsdc)} ${outSym}) — wallet signing aborted, please retry.`,
            );
            setSwapStatusState({
              key: targetScope,
              kind: "error",
              message: driftMsg,
            });
            toast.error(
              t(
                "Đã chặn ký ví: Tuyến Jupiter trượt giá",
                "Signing aborted: Live Jupiter route drifted",
              ),
              { description: driftMsg },
            );
            return;
          }
        }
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

      setPaperDangerConfirmScope(null);

      let confirmationStatus:
        | "finalized"
        | "confirmed"
        | "processed"
        | "submitted"
        | "failed" = "submitted";
      let confirmedSlot: number | null = preflightReceipt.slot;
      let confirmErrText: string | null = null;

      if (signature) {
        setSwapStatusState({
          key: targetScope,
          kind: "success",
          message: t(
            "Đã gửi giao dịch — đang chờ xác nhận Mainnet...",
            "Submitted — awaiting Solana Mainnet confirmation...",
          ),
          signature,
        });

        for (let attempt = 0; attempt < MAINNET_CONFIRM_MAX_ATTEMPTS; attempt += 1) {
          await new Promise((resolve) =>
            setTimeout(resolve, MAINNET_CONFIRM_POLL_INTERVAL_MS),
          );
          try {
            const confirmParams = new URLSearchParams({ signature });
            if (
              typeof data.lastValidBlockHeight === "number" &&
              Number.isFinite(data.lastValidBlockHeight) &&
              data.lastValidBlockHeight > 0
            ) {
              confirmParams.set(
                "lastValidBlockHeight",
                String(Math.floor(data.lastValidBlockHeight)),
              );
            }
            const confRes = await fetch(
              `/api/solana-confirm?${confirmParams.toString()}`,
            );
            if (!confRes.ok) continue;
            const confJson = (await confRes.json()) as {
              status?:
                | "finalized"
                | "confirmed"
                | "processed"
                | "failed"
                | "expired"
                | "pending";
              slot?: number | null;
              err?: unknown;
            };
            if (typeof confJson.slot === "number") {
              confirmedSlot = confJson.slot;
            }
            if (
              confJson.status === "finalized" ||
              confJson.status === "confirmed"
            ) {
              confirmationStatus = confJson.status;
              break;
            }
            if (confJson.status === "processed") {
              confirmationStatus = "processed";
            }
            if (confJson.status === "expired") {
              confirmationStatus = "failed";
              confirmErrText = t(
                "Blockhash giao dịch đã hết hạn trước khi được xác nhận trên Solana Mainnet.",
                "Transaction blockhash expired before confirmation on Solana Mainnet.",
              );
              break;
            }
            if (confJson.status === "failed") {
              confirmationStatus = "failed";
              confirmErrText =
                typeof confJson.err === "string"
                  ? confJson.err
                  : "On-chain transaction reverted during confirmation";
              break;
            }
          } catch {
            // Continue polling until timeout
          }
        }
      }

      const rawOut = data.outAmount ?? preflightReceipt.outAmount ?? "0";
      const outUi = rawAmountToUi(rawOut, activeOutputDecimals);
      const notionalUsd = isBuySide
        ? activeQuoteAsset === "SOL"
          ? solPriceUsd > 0
            ? activeInputAmountUi * solPriceUsd
            : outUi > 0 && activeLivePriceUsd > 0
              ? outUi * activeLivePriceUsd
              : activeInputAmountUi
          : activeInputAmountUi
        : activeQuoteAsset === "SOL"
          ? solPriceUsd > 0
            ? outUi * solPriceUsd
            : activeLivePriceUsd > 0
              ? activeInputAmountUi * activeLivePriceUsd
              : outUi
          : outUi;

      recordLiveTrade({
        id: `live_${tradeSide}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        walletAddress,
        side: tradeSide,
        mint: baseMint,
        symbol: baseSymbol,
        inAmountUi: Number(activeInputAmountUi.toFixed(6)),
        inSymbol: isBuySide ? quoteSymbol : baseSymbol,
        outAmountUi: Number(outUi.toFixed(6)),
        outSymbol: isBuySide ? baseSymbol : quoteSymbol,
        notionalUsd: Number(notionalUsd.toFixed(2)),
        priceImpactPct:
          typeof data.priceImpactPct === "number"
            ? data.priceImpactPct
            : (preflightReceipt.priceImpactPct ?? 0),
        routeLabels:
          Array.isArray(data.routeLabels) && data.routeLabels.length > 0
            ? data.routeLabels
            : preflightReceipt.routeLabels,
        signature,
        mainnetSlot: confirmedSlot,
        unitsConsumed: preflightReceipt.unitsConsumed,
        confirmationStatus,
        timestamp: new Date().toISOString(),
      });

      requestWalletRefresh();

      if (confirmationStatus === "failed") {
        const failMsg =
          confirmErrText ||
          t(
            "Giao dịch bị lỗi khi xác nhận trên Solana Mainnet",
            "Transaction failed during Solana Mainnet confirmation",
          );
        setSwapStatusState({
          key: targetScope,
          kind: "error",
          message: failMsg,
          signature: signature || undefined,
        });
        toast.error(t("Giao dịch on-chain thất bại", "On-chain swap failed"), {
          description: failMsg,
        });
        return;
      }

      const slotSuffix =
        confirmedSlot !== null
          ? ` · Slot #${confirmedSlot.toLocaleString("en-US")}`
          : "";
      const cuSuffix =
        preflightReceipt.unitsConsumed !== null
          ? ` · ${preflightReceipt.unitsConsumed.toLocaleString("en-US")} CU`
          : "";
      const isConfirmedFinal =
        confirmationStatus === "finalized" || confirmationStatus === "confirmed";
      const msg = isConfirmedFinal
        ? t(
            `Đã xác nhận trên Solana Mainnet${slotSuffix}`,
            `Confirmed on Solana Mainnet${slotSuffix}`,
          )
        : signature
          ? t(
              `Đã gửi lên Solana Mainnet · Chờ xác nhận finality${slotSuffix}`,
              `Submitted to Solana Mainnet · Pending finality${slotSuffix}`,
            )
          : t("Đã ký giao dịch trên ví", "Swap signed in wallet");

      setSwapStatusState({
        key: targetScope,
        kind: "success",
        message: msg,
        signature: signature || undefined,
      });
      const swapDesc = `${
        isBuySide
          ? `${activeInputAmountUi} ${quoteSymbol} → ${outUi.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${baseSymbol}`
          : `${activeInputAmountUi.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${baseSymbol} → ${outUi.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${quoteSymbol}`
      }${cuSuffix}`;
      if (isConfirmedFinal) {
        toast.success(msg, { description: swapDesc });
      } else {
        toast.warning(msg, { description: swapDesc });
      }
    } catch (err) {
      const rawMsg =
        err instanceof Error
          ? err.message
          : t(
              "Đã hủy hoặc từ chối ký trên ví",
              "Swap cancelled or rejected in wallet",
            );
      const msg = localizeExecutionError(rawMsg, isVi);
      setSwapStatusState({ key: targetScope, kind: "error", message: msg });
      toast.error(t("Hoán đổi Jupiter thất bại", "Jupiter swap failed"), {
        description: msg,
      });
    } finally {
      setSwapSigning(false);
    }
  };

  const handleExecutePaperTrade = async (bypassDangerGate = false) => {
    if (!baseMint || baseMint === USDC_MINT) {
      toast.error(
        t(
          "Chọn token khác USDC để giao dịch Demo",
          "Select a non-USDC token for Demo trading",
        ),
      );
      return;
    }

    if (activeQuoteAsset === "SOL") {
      toast.error(
        t(
          "Tài khoản Demo khớp lệnh bằng USDC — hãy chuyển sang USDC hoặc kết nối ví.",
          "Demo account settles in USDC — switch to USDC or connect a wallet.",
        ),
      );
      return;
    }

    if (isBuySide) {
      if (parsedBuyAmount <= 0) {
        toast.error(
          t(
            "Nhập số tiền USDC hợp lệ lớn hơn 0",
            "Enter a valid USDC amount above 0",
          ),
        );
        return;
      }
      if (parsedBuyAmount < MIN_DEMO_BUY_USD) {
        toast.error(
          t(
            `Lệnh tối thiểu $${MIN_DEMO_BUY_USD.toFixed(2)} USDC`,
            `Minimum buy is $${MIN_DEMO_BUY_USD.toFixed(2)} USDC`,
          ),
        );
        return;
      }
      if (parsedBuyAmount > paperWallet.usdcBalance + 1e-4) {
        toast.error(
          t(
            `Số dư USDC không đủ ($${paperWallet.usdcBalance.toFixed(2)} khả dụng)`,
            `Insufficient USDC ($${paperWallet.usdcBalance.toFixed(2)} available)`,
          ),
        );
        return;
      }
      if (
        verdictTier === "danger" &&
        !bypassDangerGate &&
        paperDangerConfirmScope !== dangerConfirmKey
      ) {
        setPaperDangerConfirmScope(dangerConfirmKey);
        return;
      }
    } else {
      if (!heldActivePosition || heldActivePosition.amount <= 0) {
        toast.error(
          t(
            `Bạn chưa nắm giữ ${baseSymbol}`,
            `No ${baseSymbol} position held`,
          ),
        );
        return;
      }
      if (
        parsedSellAmount <= 0 ||
        parsedSellAmount > heldActivePosition.amount + 1e-6
      ) {
        toast.error(
          t(
            `Nhập số lượng bán hợp lệ (tối đa ${heldActivePosition.amount.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${baseSymbol})`,
            `Enter a valid sell quantity (max ${heldActivePosition.amount.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${baseSymbol})`,
          ),
        );
        return;
      }
      const isFullClose =
        heldActivePosition.amount > 0 &&
        Math.abs(parsedSellAmount - heldActivePosition.amount) <= 1e-6;
      if (
        !isFullClose &&
        activeLivePriceUsd > 0 &&
        parsedSellAmount * activeLivePriceUsd < MIN_DEMO_SELL_USD
      ) {
        toast.error(
          t(
            `Giá trị bán tối thiểu $${MIN_DEMO_SELL_USD.toFixed(2)} (hoặc chọn Max để đóng hết vị thế)`,
            `Minimum sell value is $${MIN_DEMO_SELL_USD.toFixed(2)} (or click Max to close position)`,
          ),
        );
        return;
      }
    }

    setPaperExecuting(true);
    setSimErrorState(null);
    const targetScope = simScopeKey;

    try {
      const tokenDecimals = resolvedBaseDecimals;
      const amountRaw = activeAmountRaw;
      if (amountRaw === "0") {
        throw new Error(
          t("Số lượng giao dịch quá nhỏ", "Order amount is too small"),
        );
      }

      const { res, data } = await fetchJupiterSimulateWithRetry({
        inputMint: activeInputMint,
        outputMint: activeOutputMint,
        amountRaw,
        slippageBps,
        priorityFeeTier,
        jitoMev,
      });

      if (!res.ok) {
        throw new Error(
          localizeExecutionError(
            data.errSummary || data.error || `Simulation returned HTTP ${res.status}`,
            isVi,
          ),
        );
      }

      const receipt = normalizeSimulateReceipt(data);
      setSimResultState({ key: targetScope, data: receipt });

      const jupiterProgramInvoked = isJupiterProgramInvokedInSim({
        targetProgramInvoked: data.targetProgramInvoked,
        programIdsInvoked: data.programIdsInvoked,
        programsInvoked:
          Array.isArray(data.programsInvoked) && data.programsInvoked.length > 0
            ? data.programsInvoked
            : receipt.programsInvoked,
      });
      const hasValidOutAmount = Boolean(
        receipt.outAmount &&
          /^\d+$/.test(receipt.outAmount) &&
          Number(receipt.outAmount) > 0,
      );
      // SSOT Demo Mode gate: Demo paperWallet balance was already strictly verified above.
      // When Jupiter returns a verified live Mainnet quote + BPF invocation and fails solely
      // because the public dry-run signer lacks balance (e.g. Custom 6024 / 0x1788 / 0x1 / 3012),
      // do NOT block Demo Buy or Demo Sell. Real connected wallet signing keeps strict ok === true!
      const acceptedPublicDryRunBalanceShortage = isPublicDryRunQuoteVerified({
        simulationMode: receipt.simulationMode,
        ok: receipt.ok,
        hasValidQuote: hasValidOutAmount,
        targetProgramInvoked: jupiterProgramInvoked,
        signerBalanceLimited: receipt.signerBalanceLimited,
        rpcErr: receipt.rpcErr,
        logs: receipt.logs,
        errSummary: receipt.errSummary,
      });
      const acceptedByMainnet =
        hasValidOutAmount &&
        (receipt.ok || (acceptedPublicDryRunBalanceShortage && receipt.slot !== null));

      if (!acceptedByMainnet || !receipt.outAmount) {
        throw new Error(
          localizeExecutionError(
            receipt.errSummary ||
              t(
                "Mô phỏng Solana Mainnet không xác nhận được tuyến hoán đổi",
                "Solana Mainnet simulation did not verify a valid swap route",
              ),
            isVi,
          ),
        );
      }

      const slotText =
        receipt.slot !== null
          ? `Slot #${receipt.slot.toLocaleString("en-US")}`
          : "Mainnet";

      if (isBuySide) {
        const tokenReceived = rawAmountToUi(receipt.outAmount, tokenDecimals);
        const latestPaper = useWorkbenchStore.getState().paperWallet;
        const exec = executePaperBuy(latestPaper, {
          mint: baseMint,
          symbol: baseSymbol,
          poolAddress,
          decimals: tokenDecimals,
          usdcSpent: parsedBuyAmount,
          tokenReceived,
          priceImpactPct:
            receipt.priceImpactPct ?? jupiterQuote?.priceImpactPct ?? 0,
          routeLabels: receipt.routeLabels,
          mainnetSlot: receipt.slot,
          unitsConsumed: receipt.unitsConsumed,
        });
        if (!exec.ok) {
          throw new Error(exec.error);
        }
        setPaperWallet(exec.state);
        setPaperDangerConfirmScope(null);
        const execPricePart =
          exec.trade.effectivePriceUsd > 0
            ? ` @ ${formatTokenPrice(exec.trade.effectivePriceUsd)}`
            : "";
        toast.success(
          t(
            `Đã mua ${formatSwapOutputAmount(exec.trade.outAmountUi, false)} ${baseSymbol}`,
            `Bought ${formatSwapOutputAmount(exec.trade.outAmountUi, false)} ${baseSymbol}`,
          ),
          {
            description: `$${exec.trade.inAmountUi.toLocaleString("en-US", { maximumFractionDigits: 2 })} USDC${execPricePart} · ${slotText}`,
          },
        );
      } else {
        const usdcReceived = rawAmountToUi(receipt.outAmount, 6);
        const latestPaper = useWorkbenchStore.getState().paperWallet;
        const exec = executePaperSell(latestPaper, {
          mint: baseMint,
          symbol: baseSymbol,
          tokenSold: parsedSellAmount,
          usdcReceived,
          priceImpactPct:
            receipt.priceImpactPct ?? jupiterQuote?.priceImpactPct ?? 0,
          routeLabels: receipt.routeLabels,
          mainnetSlot: receipt.slot,
          unitsConsumed: receipt.unitsConsumed,
        });
        if (!exec.ok) {
          throw new Error(exec.error);
        }
        setPaperWallet(exec.state);
        onClearSellInput();
        const pnlStr =
          typeof exec.trade.realizedPnlUsd === "number"
            ? ` · PnL ${formatSignedUsd(exec.trade.realizedPnlUsd)}`
            : "";
        const soldQtyPart = `${formatSwapOutputAmount(exec.trade.inAmountUi, false)} ${baseSymbol}`;
        const execPricePart =
          exec.trade.effectivePriceUsd > 0
            ? ` @ ${formatTokenPrice(exec.trade.effectivePriceUsd)}`
            : "";
        toast.success(
          t(
            `Đã bán ${baseSymbol} · +$${exec.trade.outAmountUi.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USDC`,
            `Sold ${baseSymbol} · +$${exec.trade.outAmountUi.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USDC`,
          ),
          {
            description: `${soldQtyPart}${execPricePart} · ${slotText}${pnlStr}`,
          },
        );
      }
    } catch (err) {
      const rawMsg =
        err instanceof Error
          ? err.message
          : t("Lỗi thực thi lệnh Demo", "Paper trade execution failed");
      const msg = localizeExecutionError(rawMsg, isVi);
      setSimResultState((prev) => (prev?.key === targetScope ? null : prev));
      setSimErrorState({ key: targetScope, message: msg });
      toast.error(t("Lệnh Demo thất bại", "Paper trade failed"), {
        description: msg,
      });
    } finally {
      setPaperExecuting(false);
    }
  };

  return {
    paperExecuting,
    swapSigning,
    swapStatus,
    simLoading,
    simResult,
    simError,
    handleSimulateSwap,
    handlePrepareAndSignSwap,
    handleExecutePaperTrade,
  };
}
