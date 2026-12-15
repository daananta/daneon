"use client";

import { useEffect, useRef, useState } from "react";
import { isAwaitingStatus, readSwapStatus, receiptMismatch, unresolvedSwap } from "@/lib/swap-confirmation";
import { decodeSwapTransaction, verifySwapTransaction } from "@/lib/verify-swap-transaction";
import { canSignMainnet } from "@/lib/execution-policy";
import { isLiveTicketQuote, quoteIsCurrent } from "@/lib/ticket-quote";
import { hasSigningWindow, honorsMinimum, swapMessageHash } from "@/lib/swap-intent";
import { toast } from "sonner";
import { formatSignedUsd, formatTokenPrice } from "@/lib/format";
import { useLanguage } from "@/lib/i18n";
import {
  isPublicDryRunQuoteVerified,
  verifiedSimulationOutput,
  type JupiterSimulateResponse,
} from "@/lib/jupiter-simulate";
import {
  executePaperBuy,
  executePaperSell,
  isCurrentDemoWallet,
  type PaperPosition,
  type PaperWalletState,
} from "@/lib/paper-wallet";
import type {
  JupiterLiveQuote,
  PreTradeVerdictSummary,
} from "@/lib/solana-onchain";
import type { SolanaInjectedProvider } from "@/lib/solana-wallet-client";
import { exactAmountUi, type PriorityFeeTier } from "@/lib/swap-utils";
import { useWorkbenchStore, type LiveTradeRecord, type WorkbenchStoreState } from "@/store/workbenchStore";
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
  swapSigning: boolean;
  setSwapSigning: (signing: boolean) => void;
  paperExecuting: boolean;
  setPaperExecuting: (executing: boolean) => void;
  poolAddress: string;
  baseMint: string;
  baseSymbol: string;
  quoteSymbol: string;
  activeQuoteAsset: "USDC" | "SOL";
  tradeSide: "buy" | "sell";
  isBuySide: boolean;
  quoteScopeKey: string;
  simScopeKey: string;
  liveBlock: string | null;
  lastFetchedAt: number | null;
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
  isIntelExpiredForSign?: () => boolean;
  onRefreshExpiredIntel?: () => void;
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
  setPaperWallet: WorkbenchStoreState["setPaperWallet"];
  recordLiveTrade: (trade: LiveTradeRecord) => void;
  requestWalletRefresh: () => void;
  onClearSellInput: () => void;
}

export function useSwapExecution({
  swapSigning, setSwapSigning, paperExecuting, setPaperExecuting,
  liveBlock, lastFetchedAt,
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
  isIntelExpiredForSign,
  onRefreshExpiredIntel,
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

  const tradingMode = useWorkbenchStore((s) => s.tradingMode);
  const signing = useRef(false);
  const settlingDemo = useRef(false);
  const activeOrder = useRef<string | null>(null);
  const order = [tradingMode, simScopeKey, activeOutputDecimals, resolvedBaseDecimals,
    tradingMode === "real" ? liveBlock : "", lastFetchedAt].join(":");
  useEffect(() => {
    activeOrder.current = order;
    return () => { activeOrder.current = null; };
  }, [order, walletProvider]);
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
  const currentNotice = swapStatusState?.key === quoteScopeKey ? swapStatusState : null;
  const recorded = useWorkbenchStore(s => currentNotice?.signature && tradingMode === "real"
    ? s.liveTrades.find(tr => tr.signature === currentNotice.signature && tr.walletAddress === walletAddress)
    : undefined);
  const swapStatus: SwapStatusNotice | null = recorded && receiptMismatch(recorded)
    ? { kind: "error", signature: recorded.signature,
        message: t("Lệnh và biên nhận không khớp. Kiểm tra Solscan.", "Order and receipt differ. Check Solscan.") }
    : recorded?.confirmationStatus === "failed" || recorded?.confirmationStatus === "expired"
      ? { kind: "error", signature: recorded.signature, message: recorded.confirmationStatus === "failed"
          ? t("Giao dịch thất bại trên chuỗi.", "On-chain swap failed.")
          : t("Hết hạn. Kiểm tra ví trước khi gửi lại.", "Expired. Check wallet history before retrying.") }
      : recorded && !isAwaitingStatus(recorded)
        ? { kind: "success", signature: recorded.signature, message: recorded.receipt
            ? t("Đã đối soát số dư trên chuỗi.", "On-chain balances reconciled.")
            : t("Đã xác nhận chữ ký, chưa đối soát số khớp.", "Signature confirmed. Fill amounts unverified.") }
        : currentNotice;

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

  const handlePrepareAndSignSwap = async () => {
    if (swapSigning || paperExecuting || signing.current || useWorkbenchStore.getState().tradingMode !== "real" ||
        !canSignMainnet("terminal", "jupiter")) return;
    if (
      !walletAddress ||
      !walletProvider?.signAndSendTransaction ||
      !baseMint ||
      activeAmountRaw === "0"
    ) {
      return;
    }

    if (intelPendingForBuy || isIntelExpiredForSign?.()) {
      onRefreshExpiredIntel?.();
      toast.error(
        t(
          "Đang làm mới kiểm toán an toàn on-chain — vui lòng đợi trong giây lát",
          "Refreshing on-chain safety audit — please wait a moment",
        ),
      );
      return;
    }

    if (liveBlock || !lastFetchedAt || !quoteIsCurrent(lastFetchedAt, Date.now()) ||
        !jupiterQuote?.otherAmountThreshold || jupiterQuote.source !== "jupiter-live" ||
        !isLiveTicketQuote(jupiterQuote, {
          inputMint: activeInputMint, outputMint: activeOutputMint,
          amountRaw: activeAmountRaw, slippageBps,
        })) {
      toast.error(liveBlock || t("Hãy làm mới báo giá.", "Refresh the quote before signing."));
      return;
    }

    const previous = unresolvedSwap(useWorkbenchStore.getState().liveTrades, walletAddress, {
      inputMint: activeInputMint, outputMint: activeOutputMint, amountRaw: activeAmountRaw, slippageBps,
    });
    if (previous && (isAwaitingStatus(previous) || !window.confirm(t(
      "Lệnh trước đã hết hạn nhưng chưa rõ kết quả. Bạn đã kiểm tra lịch sử ví và vẫn muốn gửi lệnh mới?",
      "Previous blockhash expired with an unknown outcome. Have you checked wallet history and still want a new swap?",
    )))) return;
    const expectedOutAmountRaw = jupiterQuote.outAmount;
    const minimumOutAmountRaw = jupiterQuote.otherAmountThreshold;
    signing.current = true;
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

      if (!simRes.ok || !verifiedSimulationOutput(simData, activeAmountRaw, minimumOutAmountRaw, walletAddress)) {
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

      if (activeOrder.current !== order) {
        throw new Error(t("Lệnh đã thay đổi. Hãy kiểm tra lại.", "Order changed. Review again."));
      }
      const res = await fetch("/api/jupiter-swap", {
        signal: AbortSignal.timeout(20_000),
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
          expectedOutAmountRaw,
          minimumOutAmountRaw,
        }),
      });
      const data = (await res.json()) as {
        swapTransaction?: string;
        lastValidBlockHeight?: number | null;
        otherAmountThreshold?: string;
        outAmount?: string;
        priceImpactPct?: number;
        routeLabels?: string[];
        simulation?: {
          ok?: boolean;
          targetProgramInvoked?: boolean;
          currentBlockHeight?: number;
          rpcErr?: unknown;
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
      if (data.simulation?.ok !== true || data.simulation.rpcErr !== null ||
          data.simulation.targetProgramInvoked !== true || !Number.isSafeInteger(data.simulation.slot) ||
          Number(data.simulation.slot) <= 0 ||
          !hasSigningWindow(data.lastValidBlockHeight, data.simulation.currentBlockHeight)) {
        throw new Error(
          data.simulation?.errSummary ||
            t(
              "Mô phỏng trực tiếp giao dịch sắp ký thất bại trên Mainnet — đã hủy ký để bảo vệ ví.",
              "Exact-transaction Mainnet simulation failed — aborted before wallet signing."
            )
        );
      }

      if (!honorsMinimum(data.outAmount, data.otherAmountThreshold, slippageBps, minimumOutAmountRaw)) {
        throw new Error(t("Mức nhận tối thiểu đã đổi. Hãy xem lại.", "Minimum received changed. Review a new quote."));
      }

      const binStr = atob(data.swapTransaction);
      const txBytes = new Uint8Array(binStr.length);
      for (let i = 0; i < binStr.length; i += 1) {
        txBytes[i] = binStr.charCodeAt(i);
      }

      const versionedTx = decodeSwapTransaction(txBytes);
      if (!verifySwapTransaction(versionedTx, {
        wallet: walletAddress, inputMint: activeInputMint, outputMint: activeOutputMint,
        amountRaw: activeAmountRaw, slippageBps, quotedOut: data.outAmount ?? "",
        minimumOut: minimumOutAmountRaw, priorityFeeTier,
      })) {
        throw new Error(t("Không xác thực được lệnh Jupiter. Đã hủy ký.", "Unverified swap instructions. Signing cancelled."));
      }
      const messageHash = await swapMessageHash(versionedTx.message.serialize());
      if (versionedTx.message.header.numRequiredSignatures !== 1 ||
          versionedTx.message.staticAccountKeys[0]?.toBase58() !== walletAddress ||
          walletProvider.publicKey?.toBase58() !== walletAddress ||
          activeOrder.current !== order || !quoteIsCurrent(lastFetchedAt, Date.now(), 30_000) ||
          useWorkbenchStore.getState().tradingMode !== "real") {
        throw new Error(t("Ví, lệnh hoặc báo giá đã thay đổi. Đã hủy ký.", "Wallet, order or quote changed. Signing cancelled."));
      }
      const signed = await walletProvider.signAndSendTransaction(versionedTx);
      const signature =
        typeof signed === "string"
          ? signed
          : signed && typeof signed === "object" && "signature" in signed
            ? String(signed.signature)
            : "";

      if (!/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(signature)) {
        throw new Error(t("Ví chưa trả mã giao dịch hợp lệ. Kiểm tra lịch sử ví trước khi thử lại.",
          "Wallet did not return a valid signature. Check wallet history before retrying."));
      }
      setPaperDangerConfirmScope(null);

      const quotedOutUi = rawAmountToUi(data.outAmount!, activeOutputDecimals);
      const quotedValue = isBuySide ? activeInputAmountUi : quotedOutUi;
      const pending: LiveTradeRecord = {
        id: `live_${signature}`, signature, messageHash, walletAddress, side: tradeSide,
        mint: baseMint, symbol: baseSymbol, inputMint: activeInputMint, outputMint: activeOutputMint,
        amountRaw: activeAmountRaw, quotedOutRaw: data.outAmount, minimumOutRaw: minimumOutAmountRaw,
        inAmountUi: activeInputAmountUi, inSymbol: isBuySide ? quoteSymbol : baseSymbol,
        outAmountUi: quotedOutUi, outSymbol: isBuySide ? baseSymbol : quoteSymbol,
        solUsdAtSubmission: activeQuoteAsset === "SOL" && solPriceUsd > 0 ? solPriceUsd : undefined,
        notionalUsd: activeQuoteAsset === "SOL" ? quotedValue * Math.max(0, solPriceUsd) : quotedValue,
        priceImpactPct: data.priceImpactPct ?? jupiterQuote.priceImpactPct,
        routeLabels: data.routeLabels ?? preflightReceipt.routeLabels,
        lastValidBlockHeight: data.lastValidBlockHeight,
        mainnetSlot: null, unitsConsumed: null, confirmationStatus: "submitted", timestamp: new Date().toISOString(),
      };
      recordLiveTrade(pending);

      setSwapStatusState({
        key: targetScope, kind: "success", signature,
        message: t("Đã gửi giao dịch, đang chờ xác nhận Mainnet...", "Submitted, awaiting Solana Mainnet confirmation..."),
      });
      let result = pending;
      const deadline = Date.now() + MAINNET_CONFIRM_POLL_INTERVAL_MS * MAINNET_CONFIRM_MAX_ATTEMPTS;
      for (let attempt = 0; attempt < MAINNET_CONFIRM_MAX_ATTEMPTS; attempt += 1) {
        await new Promise(resolve => setTimeout(resolve, MAINNET_CONFIRM_POLL_INTERVAL_MS));
        const latest = useWorkbenchStore.getState().liveTrades.find(t => t.signature === signature);
        if (latest && !isAwaitingStatus(latest)) {
          result = latest;
          break;
        }
        try {
          const remaining = deadline - Date.now();
          if (remaining <= 0) break;
          const next = await readSwapStatus(result, AbortSignal.timeout(Math.min(remaining, 12_000)));
          if (!next) continue;
          recordLiveTrade(next);
          result = useWorkbenchStore.getState().liveTrades.find(t => t.signature === signature) ?? next;
          if (!isAwaitingStatus(result)) break;
        } catch {
          // A transport failure is not evidence of a failed swap.
        }
      }
      const { receipt, inAmountUi: inUi, outAmountUi: outUi, mainnetSlot: confirmedSlot, confirmationStatus } = result;
      requestWalletRefresh();
      if (receiptMismatch(result)) {
        const message = t("Giao dịch hoặc số dư thực tế lệch lệnh. Kiểm tra Solscan trước khi giao dịch tiếp.",
          "Transaction or balances differ from the reviewed order. Check Solscan before trading again.");
        setSwapStatusState({ key: targetScope, kind: "error", message, signature });
        toast.warning(message);
        return;
      }

      if (confirmationStatus === "expired") {
        const message = t("Blockhash đã hết hạn. Kiểm tra ví trước khi gửi lại.", "Blockhash expired. Check wallet history before retrying.");
        setSwapStatusState({ key: targetScope, kind: "error", message, signature });
        toast.warning(message);
        return;
      }
      if (confirmationStatus === "failed") {
        const failMsg = t("Giao dịch bị lỗi khi xác nhận trên Solana Mainnet", "Transaction failed during Solana Mainnet confirmation");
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
        receipt?.unitsConsumed != null
          ? ` · ${receipt.unitsConsumed.toLocaleString("en-US")} CU`
          : "";
      const isConfirmedFinal =
        confirmationStatus === "finalized" || confirmationStatus === "confirmed";
      const msg = isConfirmedFinal && !receipt
        ? t("Đã xác nhận chữ ký, chưa đối soát số khớp.", "Signature confirmed. Fill amounts unverified.")
        : isConfirmedFinal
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
      const label = receipt ? t("Số dư on-chain", "On-chain balances") : t("Báo giá", "Quote");
      const swapDesc = `${label} · ${inUi} ${pending.inSymbol} → ${outUi} ${pending.outSymbol}${cuSuffix}`;
      if (isConfirmedFinal && receipt) {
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
      signing.current = false;
      setSwapSigning(false);
    }
  };

  const handleExecutePaperTrade = async (bypassDangerGate = false) => {
    if (swapSigning || paperExecuting || settlingDemo.current) return;
    if (paperWallet.readOnly) {
      toast.error(t("Dữ liệu Demo không đầy đủ. Ví đang ở chế độ chỉ đọc.", "Demo data is incomplete. The wallet is read only."));
      return;
    }
    if (!isCurrentDemoWallet(paperWallet, useWorkbenchStore.getState())) return;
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
      if (parsedBuyAmount > paperWallet.usdcBalance) {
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
        parsedSellAmount > heldActivePosition.amount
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
        parsedSellAmount === heldActivePosition.amount;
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

    const minimum = jupiterQuote?.otherAmountThreshold;
    if (!canSimulateSwap || !lastFetchedAt || !quoteIsCurrent(lastFetchedAt, Date.now()) ||
        !minimum || jupiterQuote?.source !== "jupiter-live" ||
        jupiterQuote.outputDecimals !== activeOutputDecimals ||
        !isLiveTicketQuote(jupiterQuote, { inputMint: activeInputMint, outputMint: activeOutputMint,
          amountRaw: activeAmountRaw, slippageBps })) {
      toast.error(t("Hãy làm mới báo giá Jupiter.", "Refresh the Jupiter quote."));
      return;
    }
    settlingDemo.current = true;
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

      if (!isCurrentDemoWallet(paperWallet, useWorkbenchStore.getState())) {
        throw new Error(t("Ví Demo đã thay đổi. Lệnh cũ đã hủy.", "Demo wallet changed. Previous order cancelled."));
      }
      const receipt = normalizeSimulateReceipt(data);
      setSimResultState({ key: targetScope, data: receipt });

      const verifiedOut = verifiedSimulationOutput(data, amountRaw, minimum);
      const received = exactAmountUi(verifiedOut, isBuySide ? tokenDecimals : 6);
      const paid = exactAmountUi(amountRaw, isBuySide ? 6 : tokenDecimals);
      if (received === null || paid === null) {
        throw new Error(
          localizeExecutionError(
            receipt.errSummary ||
              t(
                "Không xác minh được lượng nhận tối thiểu. Hãy làm mới báo giá.",
                "Could not verify the minimum output. Refresh the quote.",
              ),
            isVi,
          ),
        );
      }

      if (activeOrder.current !== order || !quoteIsCurrent(lastFetchedAt, Date.now(), 30_000) || useWorkbenchStore.getState().tradingMode !== "demo") {
        throw new Error(t("Lệnh Demo đã thay đổi. Vui lòng thử lại.", "Demo order changed. Review again."));
      }
      const slotText =
        receipt.slot !== null
          ? `Slot #${receipt.slot.toLocaleString("en-US")}`
          : "Mainnet";

      if (isBuySide) {
        const tokenReceived = received;
        const exec = executePaperBuy(paperWallet, {
          mint: baseMint,
          symbol: baseSymbol,
          poolAddress,
          decimals: tokenDecimals,
          usdcSpent: paid,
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
        if (exec.trade.inAmountUi !== paid || exec.trade.outAmountUi !== received ||
            !await setPaperWallet(exec.state, paperWallet, () =>
              activeOrder.current === order && quoteIsCurrent(lastFetchedAt, Date.now(), 30_000))) {
          throw new Error(t("Không thể lưu lệnh Demo. Số dư chưa đổi.", "Demo fill not saved. Balance unchanged."));
        }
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
        const usdcReceived = received;
        const exec = executePaperSell(paperWallet, {
          mint: baseMint,
          symbol: baseSymbol,
          tokenSold: paid,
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
        if (exec.trade.inAmountUi !== paid || exec.trade.outAmountUi !== received ||
            !await setPaperWallet(exec.state, paperWallet, () =>
              activeOrder.current === order && quoteIsCurrent(lastFetchedAt, Date.now(), 30_000))) {
          throw new Error(t("Không thể lưu lệnh Demo. Số dư chưa đổi.", "Demo fill not saved. Balance unchanged."));
        }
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
      settlingDemo.current = false;
      setPaperExecuting(false);
    }
  };

  return {
    swapStatus,
    simLoading,
    simResult,
    simError,
    handleSimulateSwap,
    handlePrepareAndSignSwap,
    handleExecutePaperTrade,
  };
}
