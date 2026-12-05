"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  Copy,
  ExternalLink,
  FlaskConical,
  Loader2,
  RefreshCw,
  Route,
  ShieldAlert,
  ShieldCheck,
  Wallet,
} from "lucide-react";
import { toast } from "sonner";
import { PanelState } from "@/components/ui/PanelState";
import {
  ProvenancePopover,
  type ProvenancePopoverSource,
} from "@/components/ui/ProvenancePopover";
import { formatUsdCompact } from "@/lib/format";
import { useLanguage } from "@/lib/i18n";
import type { JupiterSimulateResponse } from "@/lib/jupiter-simulate";
import {
  evaluatePreTradeVerdict,
  parseCoinGeckoAuthorityFlag,
  type JupiterLiveQuote,
  type SolanaMintOnChainIntel,
} from "@/lib/solana-onchain";
import type { SolanaInjectedProvider } from "@/lib/solana-wallet-client";
import type { SolanaPool, TokenSafetyIntel } from "@/lib/types";
import type { TerminalCoinOverview, TerminalPoolDetail } from "@/terminal/types";

const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const SWAP_PRESETS = [100, 1000, 2000, 5000] as const;

export interface TerminalRightStatsProps {
  open?: boolean;
  pool: SolanaPool | null;
  poolDetail: TerminalPoolDetail | null;
  coinOverview: TerminalCoinOverview | null;
  detailLoading?: boolean;
  walletAddress?: string | null;
  walletProvider?: SolanaInjectedProvider | null;
  onOpenWalletConnect?: () => void;
  className?: string;
  updatedAt?: number | null;
  isStale?: boolean;
  onRetry?: () => void;
  compact?: boolean;
  error?: string | null;
}

interface SolanaIntelPayload {
  coingecko?: TokenSafetyIntel | null;
  onChain?: SolanaMintOnChainIntel | null;
  riskScore?: number;
  verdict?: string;
}

interface JupiterQuotePayload {
  quote?: JupiterLiveQuote | null;
  error?: string;
}

function shortAddr(addr?: string | null): string {
  if (!addr) return "—";
  if (addr.length <= 10) return addr;
  return `${addr.slice(0, 4)}…${addr.slice(-4)}`;
}

function formatCompactSupply(val?: number | null): string {
  if (val === null || val === undefined || !Number.isFinite(val) || val <= 0) {
    return "—";
  }
  if (val >= 1_000_000_000_000) return `${(val / 1_000_000_000_000).toFixed(2)}T`;
  if (val >= 1_000_000_000) return `${(val / 1_000_000_000).toFixed(2)}B`;
  if (val >= 1_000_000) return `${(val / 1_000_000).toFixed(2)}M`;
  if (val >= 1_000) return `${(val / 1_000).toFixed(1)}K`;
  return val.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

function formatUtcShortDate(iso?: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "2-digit",
    timeZone: "UTC",
  });
}

export function TerminalRightStats({
  open = true,
  pool,
  poolDetail,
  coinOverview,
  detailLoading = false,
  walletAddress,
  walletProvider,
  onOpenWalletConnect,
  className,
  updatedAt = null,
  isStale = false,
  onRetry,
  error = null,
}: TerminalRightStatsProps) {
  const { locale, t } = useLanguage();
  const isVi = locale === "vi";
  const [swapAmountInput, setSwapAmountInput] = useState<string>("1000");
  const [copiedKey, setCopiedKey] = useState<"mint" | "pool" | null>(null);

  const [jupiterQuoteState, setJupiterQuoteState] = useState<{
    key: string;
    quote: JupiterLiveQuote;
  } | null>(null);
  const [jupiterLoading, setJupiterLoading] = useState(false);
  const [jupiterErrorState, setJupiterErrorState] = useState<{
    key: string;
    message: string;
  } | null>(null);
  const [quoteRetryTick, setQuoteRetryTick] = useState(0);

  const [swapSigning, setSwapSigning] = useState(false);
  const [swapStatusState, setSwapStatusState] = useState<{
    key: string;
    kind: "success" | "error";
    message: string;
    signature?: string;
  } | null>(null);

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

  const [lastFetchedAt, setLastFetchedAt] = useState<number | null>(null);

  const poolAddress = poolDetail?.address ?? pool?.address ?? "";
  const baseMint = poolDetail?.baseToken.address ?? pool?.baseMint ?? "";
  const quoteScopeKey = `${poolAddress}:${baseMint}`;

  const jupiterQuote =
    jupiterQuoteState?.key === quoteScopeKey ? jupiterQuoteState.quote : null;
  const jupiterError =
    jupiterErrorState?.key === quoteScopeKey ? jupiterErrorState.message : null;
  const swapStatus =
    swapStatusState?.key === quoteScopeKey ? swapStatusState : null;
  const baseSymbol = poolDetail?.baseToken.symbol ?? pool?.baseSymbol ?? "TOKEN";
  const reserveUsd = poolDetail?.reserveUsd ?? pool?.reserveUsd ?? 500_000;
  const feeTierBps = poolDetail?.feeTierBps ?? pool?.feeTierBps ?? 25;
  const jupiterSwapUrl =
    poolDetail?.jupiterSwapUrl ??
    pool?.jupiterSwapUrl ??
    (baseMint ? `https://jup.ag/swap/USDC-${baseMint}` : "https://jup.ag/");
  const geckoTerminalUrl =
    poolDetail?.geckoTerminalUrl ??
    pool?.geckoTerminalUrl ??
    (poolAddress
      ? `https://www.geckoterminal.com/solana/pools/${poolAddress}`
      : "https://www.geckoterminal.com/");
  const solscanTokenUrl =
    poolDetail?.solscanTokenUrl ??
    (baseMint ? `https://solscan.io/token/${baseMint}` : "https://solscan.io/");
  const coingeckoUrl = coinOverview?.coingeckoCoinId
    ? `https://www.coingecko.com/en/coins/${coinOverview.coingeckoCoinId}`
    : pool?.coingeckoCoinId
      ? `https://www.coingecko.com/en/coins/${pool.coingeckoCoinId}`
      : geckoTerminalUrl;

  const parsedSwapAmount = (() => {
    const num = Number(swapAmountInput);
    if (!Number.isFinite(num) || num <= 0) return 1000;
    return Math.min(1_000_000, Math.max(1, num));
  })();

  const simScopeKey = `${poolAddress}:${baseMint}:${Math.round(parsedSwapAmount)}:${walletAddress ?? "public"}`;
  const simLoading = simLoadingKey === simScopeKey;
  const simResult =
    simResultState?.key === simScopeKey ? simResultState.data : null;
  const simError =
    simErrorState?.key === simScopeKey ? simErrorState.message : null;

  useEffect(() => {
    return () => {
      simAbortRef.current?.abort();
    };
  }, [simScopeKey]);

  // Live Jupiter Quote fetch (debounced on amount/pool changes; scoped by pool:mint)
  useEffect(() => {
    if (!open || !baseMint) return;
    const controller = new AbortController();
    const targetScope = quoteScopeKey;
    const timer = setTimeout(() => {
      setJupiterLoading(true);
      setJupiterErrorState((prev) => (prev?.key === targetScope ? null : prev));
      const qs = new URLSearchParams({
        outputMint: baseMint,
        amountUsd: String(Math.round(parsedSwapAmount)),
        poolReserveUsd: String(Math.round(reserveUsd)),
        feeBps: String(feeTierBps),
      });

      fetch(`/api/jupiter-quote?${qs.toString()}`, { signal: controller.signal })
        .then(async (res) => {
          const data = (await res.json()) as JupiterQuotePayload;
          if (!res.ok || !data?.quote) {
            throw new Error(data?.error || `HTTP ${res.status}`);
          }
          setJupiterQuoteState({ key: targetScope, quote: data.quote });
          setLastFetchedAt(Date.now());
        })
        .catch((err) => {
          if ((err as { name?: string })?.name === "AbortError") return;
          const msg =
            err instanceof Error ? err.message : "Jupiter quote unavailable";
          setJupiterErrorState({ key: targetScope, message: msg });
          if (quoteRetryTick > 0) {
            toast.error(
              t("Lỗi lấy báo giá Jupiter", "Jupiter quote failed"),
              { description: msg }
            );
          }
        })
        .finally(() => {
          if (!controller.signal.aborted) setJupiterLoading(false);
        });
    }, 280);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [
    open,
    baseMint,
    quoteScopeKey,
    parsedSwapAmount,
    reserveUsd,
    feeTierBps,
    quoteRetryTick,
    t,
  ]);

  // Shared TanStack Query for Solana RPC + CoinGecko Security Audit
  const intelQuery = useQuery<SolanaIntelPayload>({
    queryKey: ["solana-intel", baseMint],
    enabled: Boolean(open && baseMint && poolAddress),
    staleTime: 60_000,
    queryFn: async ({ signal }) => {
      const qs = new URLSearchParams({
        mint: baseMint,
        pool: poolAddress,
        symbol: baseSymbol,
      });
      const res = await fetch(`/api/solana-intel?${qs.toString()}`, { signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return (await res.json()) as SolanaIntelPayload;
    },
  });

  const solanaIntel = intelQuery.data ?? null;
  const intelLoading = intelQuery.isFetching;
  const intelError =
    intelQuery.error instanceof Error
      ? intelQuery.error.message
      : intelQuery.isError
        ? "Security audit unavailable"
        : null;

  const handleCopy = async (text: string, key: "mint" | "pool") => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      toast.success(
        key === "mint"
          ? t("Đã sao chép địa chỉ Mint", "Mint address copied")
          : t("Đã sao chép địa chỉ Pool", "Pool address copied")
      );
      setTimeout(() => setCopiedKey(null), 1500);
    } catch {
      toast.error(t("Không thể sao chép địa chỉ", "Clipboard copy failed"));
    }
  };

  const canSignWithWallet = Boolean(
    walletAddress &&
      walletProvider?.signAndSendTransaction &&
      baseMint &&
      baseMint !== USDC_MINT
  );

  const canSimulateSwap = Boolean(baseMint && baseMint !== USDC_MINT);

  const handleSimulateSwap = async () => {
    if (!canSimulateSwap) return;
    simAbortRef.current?.abort();
    const controller = new AbortController();
    simAbortRef.current = controller;
    const targetScope = simScopeKey;

    setSimLoadingKey(targetScope);
    setSimErrorState((prev) => (prev?.key === targetScope ? null : prev));

    try {
      const amountRaw = String(
        Math.max(1_000_000, Math.round(parsedSwapAmount * 1_000_000))
      );
      const res = await fetch("/api/jupiter-simulate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          inputMint: USDC_MINT,
          outputMint: baseMint,
          amountRaw,
          slippageBps: 50,
          ...(walletAddress ? { userPublicKey: walletAddress } : {}),
        }),
      });

      const data = (await res.json()) as Partial<JupiterSimulateResponse> & {
        error?: string;
      };
      if (controller.signal.aborted) return;

      if (
        typeof data.ok === "boolean" &&
        typeof data.simulatedSigner === "string"
      ) {
        const receipt: JupiterSimulateResponse = {
          ok: data.ok,
          rpcErr: data.rpcErr ?? null,
          errSummary: data.errSummary ?? null,
          slot: typeof data.slot === "number" ? data.slot : null,
          unitsConsumed:
            typeof data.unitsConsumed === "number" ? data.unitsConsumed : null,
          logs: Array.isArray(data.logs) ? data.logs : [],
          programsInvoked: Array.isArray(data.programsInvoked)
            ? data.programsInvoked
            : [],
          outAmount: typeof data.outAmount === "string" ? data.outAmount : null,
          priceImpactPct:
            typeof data.priceImpactPct === "number" ? data.priceImpactPct : null,
          routeLabels: Array.isArray(data.routeLabels) ? data.routeLabels : [],
          simulationMode:
            data.simulationMode === "connected-wallet"
              ? "connected-wallet"
              : "public-dry-run",
          simulatedSigner: data.simulatedSigner,
          rpcEndpointLabel: data.rpcEndpointLabel ?? "solana-rpc",
          latencyMs: typeof data.latencyMs === "number" ? data.latencyMs : 0,
        };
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
                `Mainnet OK · Extreme Impact (${simImpact.toFixed(1)}%)`
              ),
              {
                description: `${slotText} · ${cuText} · ${t(
                  `Mất ~${simImpact.toFixed(1)}% giá trị khi hoán đổi`,
                  `Swap loses ~${simImpact.toFixed(1)}% of value`
                )}`,
              }
            );
          } else {
            toast.success(
              t("Mô phỏng Mainnet thành công", "Mainnet simulation succeeded"),
              {
                description: `${slotText} · ${cuText} · ${receipt.programsInvoked.length} CPI`,
              }
            );
          }
        } else if (
          receipt.slot !== null ||
          receipt.unitsConsumed !== null ||
          receipt.logs.length > 0
        ) {
          toast.warning(
            t(
              "Mô phỏng phát hiện cảnh báo on-chain",
              "Simulation flagged an on-chain warning"
            ),
            {
              description:
                receipt.errSummary ??
                t("Kiểm tra số dư hoặc độ trượt giá", "Check balance or slippage"),
            }
          );
        } else {
          toast.error(
            t("Mô phỏng Mainnet thất bại", "Mainnet simulation failed"),
            {
              description:
                receipt.errSummary ?? data.error ?? `HTTP ${res.status}`,
            }
          );
        }
        return;
      }

      throw new Error(data.error || `Simulation returned HTTP ${res.status}`);
    } catch (err) {
      if ((err as { name?: string })?.name === "AbortError") return;
      const msg =
        err instanceof Error
          ? err.message
          : t("Không thể gọi RPC mô phỏng Mainnet", "Mainnet RPC simulation failed");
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
    if (!walletAddress || !walletProvider?.signAndSendTransaction || !baseMint) {
      return;
    }
    setSwapSigning(true);
    setSwapStatusState(null);
    const targetScope = quoteScopeKey;
    try {
      const amountRaw = String(
        Math.max(1_000_000, Math.round(parsedSwapAmount * 1_000_000))
      );
      const res = await fetch("/api/jupiter-swap", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          inputMint: USDC_MINT,
          outputMint: baseMint,
          amountRaw,
          slippageBps: 50,
          userPublicKey: walletAddress,
        }),
      });
      const data = (await res.json()) as {
        swapTransaction?: string;
        error?: string;
      };
      if (!res.ok || !data.swapTransaction) {
        throw new Error(data.error || `Swap builder returned HTTP ${res.status}`);
      }

      const binStr = atob(data.swapTransaction);
      const txBytes = new Uint8Array(binStr.length);
      for (let i = 0; i < binStr.length; i += 1) {
        txBytes[i] = binStr.charCodeAt(i);
      }

      const signed = await walletProvider.signAndSendTransaction(txBytes);
      const signature =
        typeof signed === "string"
          ? signed
          : signed && typeof signed === "object" && "signature" in signed
            ? String(signed.signature)
            : "";

      const msg = signature
        ? t(
            "Đã gửi giao dịch lên Solana Mainnet",
            "Transaction submitted to Solana Mainnet"
          )
        : t("Đã ký giao dịch trên ví", "Swap signed in wallet");

      setSwapStatusState({
        key: targetScope,
        kind: "success",
        message: msg,
        signature: signature || undefined,
      });
      toast.success(msg);
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : t(
              "Đã hủy hoặc từ chối ký trên ví",
              "Swap cancelled or rejected in wallet"
            );
      setSwapStatusState({ key: targetScope, kind: "error", message: msg });
      toast.error(t("Hoán đổi Jupiter thất bại", "Jupiter swap failed"), {
        description: msg,
      });
    } finally {
      setSwapSigning(false);
    }
  };

  // Valuation metrics (for collapsible Pool & Contract Details)
  const marketCapUsd =
    coinOverview?.marketCapUsd ?? poolDetail?.marketCapUsd ?? null;
  const fdvUsd = coinOverview?.fdvUsd ?? poolDetail?.fdvUsd ?? pool?.fdvUsd ?? null;
  const vol24h = poolDetail?.volumeUsd.h24 ?? pool?.volume24hUsd ?? 0;
  const volToLiq = reserveUsd > 0 ? vol24h / reserveUsd : 0;
  const circulatingSupply = coinOverview?.circulatingSupply ?? null;
  const poolCreatedAt = poolDetail?.poolCreatedAt ?? pool?.poolCreatedAt ?? null;

  // On-chain security inputs for the unified 5-criteria truth engine
  const cgSafety = solanaIntel?.coingecko;
  const onChain = solanaIntel?.onChain;
  const isToken2022 = onChain?.tokenProgram === "token-2022";
  const mintAuthorityActive = onChain?.ok
    ? Boolean(onChain.mintAuthority)
    : parseCoinGeckoAuthorityFlag(
        cgSafety?.mintAuthority ?? coinOverview?.mintAuthority ?? null
      );
  const freezeAuthorityActive = onChain?.ok
    ? Boolean(onChain.freezeAuthority)
    : parseCoinGeckoAuthorityFlag(
        cgSafety?.freezeAuthority ?? coinOverview?.freezeAuthority ?? null
      );
  const hasPermanentDelegate = Boolean(
    onChain?.extensions?.permanentDelegate ?? onChain?.permanentDelegate
  );
  const transferFeeBps =
    onChain?.transferFeeBps ??
    onChain?.transferFeeBasisPoints ??
    onChain?.extensions?.transferFeeConfig?.transferFeeBasisPoints ??
    0;
  const top10Pct = onChain?.top10SupplyPct ?? cgSafety?.top10HolderPct ?? null;
  const liveTvlUsd = poolDetail?.reserveUsd ?? pool?.reserveUsd ?? null;
  const liveJupiterImpactPct =
    typeof jupiterQuote?.priceImpactPct === "number"
      ? jupiterQuote.priceImpactPct
      : null;

  // Unified 5-criteria Pre-Trade Verdict (0 LLM calls — single source of truth)
  const verdict = useMemo(
    () =>
      evaluatePreTradeVerdict({
        baseMint,
        baseSymbol,
        mintAuthorityActive,
        freezeAuthorityActive,
        isToken2022,
        hasPermanentDelegate,
        transferFeeBps,
        top10Pct,
        tvlUsd: liveTvlUsd,
        jupiterImpactPct: liveJupiterImpactPct,
        tradeAmountUsd: parsedSwapAmount,
        stopLossPct: 20,
      }),
    [
      baseMint,
      baseSymbol,
      mintAuthorityActive,
      freezeAuthorityActive,
      isToken2022,
      hasPermanentDelegate,
      transferFeeBps,
      top10Pct,
      liveTvlUsd,
      liveJupiterImpactPct,
      parsedSwapAmount,
    ]
  );

  const verdictTier = verdict.level;
  const warnCount = verdict.warnCount ?? 0;
  const maxLossUsd = Math.round(verdict.maxLossUsd);

  const effectiveUpdatedAt =
    updatedAt ?? (intelQuery.dataUpdatedAt || lastFetchedAt || null);
  const formattedCreatedDate = formatUtcShortDate(poolCreatedAt);
  const routeLabelText =
    jupiterQuote?.routePlan && jupiterQuote.routePlan.length > 0
      ? jupiterQuote.routePlan
          .slice(0, 2)
          .map((h) => h.dexLabel)
          .join(" → ")
      : (poolDetail?.dexName ?? pool?.dexName ?? t("Trực tiếp", "Direct"));

  const provenanceSources = useMemo<ProvenancePopoverSource[]>(() => {
    return [
      {
        label: "CoinGecko",
        href: coingeckoUrl,
        detail: t("Định giá, vốn hóa & nguồn cung", "Valuation, MCap & supply"),
      },
      {
        label: "GeckoTerminal",
        href: geckoTerminalUrl,
        detail: t("Thanh khoản & dòng lệnh 24H", "Liquidity & 24H order flow"),
      },
      {
        label: "Solscan / Solana RPC",
        href: solscanTokenUrl,
        detail: t(
          "Kiểm toán quyền Mint/Freeze & Token-2022",
          "Mint/Freeze & Token-2022 audit"
        ),
      },
      {
        label: "Jupiter v1",
        href: jupiterSwapUrl,
        detail: t(
          "Báo giá định tuyến & mô phỏng Mainnet",
          "Multi-hop quote & Mainnet dry-run"
        ),
      },
    ];
  }, [coingeckoUrl, geckoTerminalUrl, solscanTokenUrl, jupiterSwapUrl, t]);

  if (!pool && !poolDetail) {
    return (
      <aside
        className={`${open ? "flex" : "hidden"} h-full ${
          className ?? "w-[348px]"
        } max-w-full shrink-0 flex-col border-l border-border bg-surface-1 p-3`}
      >
        <PanelState
          status={error ? "error" : detailLoading ? "loading" : "empty"}
          description={error ?? undefined}
          updatedAt={effectiveUpdatedAt}
          onRetry={onRetry}
        />
      </aside>
    );
  }

  const verdictBadgeClass =
    verdictTier === "safe"
      ? "border-up/35 bg-up/15 text-up"
      : verdictTier === "caution"
        ? "border-amber-400/35 bg-amber-400/15 text-amber-300"
        : "border-down/35 bg-down/15 text-down";
  const verdictLabel =
    verdictTier === "safe"
      ? t("AN TOÀN", "SAFE")
      : verdictTier === "caution"
        ? t("CẨN TRỌNG", "CAUTION")
        : t("NGUY HIỂM", "HIGH RISK");

  return (
    <aside
      aria-label={t(
        "Phán quyết nhanh trước giao dịch và Hoán đổi Jupiter",
        "Pre-Trade Verdict and Jupiter Swap"
      )}
      className={`${open ? "flex" : "hidden"} h-full ${
        className ?? "w-[348px]"
      } daneon-scroll max-w-full shrink-0 flex-col gap-2.5 overflow-y-auto border-l border-border bg-surface-1 p-2.5`}
    >
      {error && (
        <PanelState
          status="error"
          compact
          description={error}
          updatedAt={effectiveUpdatedAt}
          onRetry={onRetry}
        />
      )}

      {/* CARD 1: PHÁN QUYẾT NHANH (0 LLM calls — unified 5-criteria truth engine) */}
      <section
        data-testid="pretrade-verdict-card"
        className="rounded-[var(--radius-panel)] border border-border bg-surface-2 p-2.5"
      >
        {/* Verdict Header + Score + Single Provenance Popover */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <span
              className={`inline-flex items-center gap-1.5 rounded-[var(--radius-control)] border px-2 py-0.5 text-xs font-bold tracking-wide ${verdictBadgeClass}`}
            >
              {verdictTier === "safe" ? (
                <ShieldCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              ) : verdictTier === "caution" ? (
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              ) : (
                <ShieldAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              )}
              <span>{verdictLabel}</span>
            </span>
            <span
              className={`font-mono text-xs font-semibold tabular-nums ${
                verdictTier === "danger"
                  ? "text-down"
                  : verdictTier === "caution"
                    ? "text-amber-300"
                    : "text-zinc-200"
              }`}
            >
              {verdict.score}/100
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {(detailLoading || intelLoading) && (
              <Loader2
                className="h-3.5 w-3.5 animate-spin text-accent"
                aria-hidden="true"
              />
            )}
            <ProvenancePopover
              sources={provenanceSources}
              updatedAt={effectiveUpdatedAt}
              isStale={isStale}
            />
          </div>
        </div>

        {/* Sleek Collapsible 5-Criteria Pass/Fail Summary */}
        <details
          data-testid="verdict-criteria-toggle"
          className="daneon-disclosure nodrag nopan mt-2.5 rounded-[var(--radius-control)] border border-border bg-surface-1 px-2 py-1.5"
        >
          <summary className="text-[11px] font-medium text-zinc-200 hover:text-white">
            {verdict.failedCount === 0 && warnCount === 0 ? (
              <span className="font-semibold text-up">
                ✓{" "}
                {t(
                  `Đạt ${verdict.passedCount}/${verdict.totalCount} tiêu chí`,
                  `Passed ${verdict.passedCount}/${verdict.totalCount} checks`
                )}
              </span>
            ) : verdict.failedCount > 0 ? (
              <span className="inline-flex flex-wrap items-center gap-1.5">
                <span className="font-semibold text-up">
                  ✓{" "}
                  {t(
                    `Đạt ${verdict.passedCount}/${verdict.totalCount}`,
                    `Passed ${verdict.passedCount}/${verdict.totalCount}`
                  )}
                </span>
                <span className="text-zinc-600" aria-hidden="true">
                  ·
                </span>
                <span className="font-semibold text-down">
                  ✗{" "}
                  {t(
                    `Không đạt ${verdict.failedCount}`,
                    `Failed ${verdict.failedCount}`
                  )}
                </span>
                {warnCount > 0 && (
                  <>
                    <span className="text-zinc-600" aria-hidden="true">
                      ·
                    </span>
                    <span className="font-semibold text-amber-300">
                      ⚠ {t(`${warnCount} lưu ý`, `${warnCount} warn`)}
                    </span>
                  </>
                )}
              </span>
            ) : (
              <span className="inline-flex flex-wrap items-center gap-1.5">
                <span className="font-semibold text-up">
                  ✓{" "}
                  {t(
                    `Đạt ${verdict.passedCount}/${verdict.totalCount}`,
                    `Passed ${verdict.passedCount}/${verdict.totalCount}`
                  )}
                </span>
                <span className="text-zinc-600" aria-hidden="true">
                  ·
                </span>
                <span className="font-semibold text-amber-300">
                  ⚠{" "}
                  {t(
                    `Lưu ý ${warnCount}`,
                    `${warnCount} warning${warnCount > 1 ? "s" : ""}`
                  )}
                </span>
              </span>
            )}
          </summary>

          <div className="mt-2 space-y-1.5 border-t border-border pt-2 text-[11px]">
            {verdict.checks.map((check) => {
              const glyph =
                check.status === "pass"
                  ? "✓"
                  : check.status === "warn"
                    ? "⚠"
                    : "✗";
              const toneClass =
                check.status === "pass"
                  ? "text-up"
                  : check.status === "warn"
                    ? "text-amber-300"
                    : "text-down";
              return (
                <div
                  key={check.id}
                  className="flex items-start gap-1.5 leading-snug"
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
                    <div
                      className={`text-[11px] ${
                        check.status === "pass" ? "text-zinc-400" : toneClass
                      }`}
                    >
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
                  onClick={() => void intelQuery.refetch()}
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
          <div className="rounded-[var(--radius-control)] border border-border bg-surface-1 px-2 py-1.5">
            <div className="font-sans text-[11px] text-zinc-400">
              {t("Lỗ tối đa (-20%)", "Est. Max Loss (-20%)")}
            </div>
            <div className="mt-0.5 text-sm font-semibold text-down">
              -${maxLossUsd.toLocaleString("en-US")}
            </div>
          </div>
          <div className="rounded-[var(--radius-control)] border border-border bg-surface-1 px-2 py-1.5">
            <div className="font-sans text-[11px] text-zinc-400">
              {t("Trượt giá thật", "Live Impact")}
            </div>
            <div
              className={`mt-0.5 text-sm font-semibold ${
                typeof jupiterQuote?.priceImpactPct !== "number"
                  ? "text-zinc-400"
                  : jupiterQuote.priceImpactPct >= 10
                    ? "font-bold text-down"
                    : jupiterQuote.priceImpactPct >= 2
                      ? "text-amber-300"
                      : jupiterQuote.priceImpactPct < 0.5
                        ? "text-up"
                        : "text-zinc-200"
              }`}
            >
              {typeof jupiterQuote?.priceImpactPct === "number"
                ? `${jupiterQuote.priceImpactPct.toFixed(2)}%`
                : "—"}
            </div>
          </div>
        </div>
      </section>

      {/* CARD 2: HOÁN ĐỔI JUPITER & MÔ PHỎNG TX MAINNET */}
      <section className="rounded-[var(--radius-panel)] border border-border bg-surface-2 p-2.5">
        <div className="mb-2 flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
            <Route className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
            <span>{t("Hoán đổi Jupiter", "Jupiter Live Swap")}</span>
          </div>
          {jupiterLoading && (
            <Loader2
              className="h-3.5 w-3.5 animate-spin text-accent"
              aria-hidden="true"
            />
          )}
        </div>

        {/* Amount Input + Quick Presets ($100, $1K, $2K, $5K) */}
        <div className="rounded-[var(--radius-control)] border border-border bg-surface-1 p-2">
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-[11px] text-zinc-400">
              {t("TRẢ (USDC)", "PAY (USDC)")}
            </span>
            <input
              type="number"
              min={1}
              max={1000000}
              step={100}
              value={swapAmountInput}
              onChange={(e) => setSwapAmountInput(e.target.value)}
              aria-label={t("Số tiền hoán đổi (USD)", "Swap amount in USD")}
              className="nodrag nopan w-28 bg-transparent text-right font-mono text-sm font-semibold tabular-nums text-white focus:outline-none"
            />
          </div>
          <div className="mt-2 grid grid-cols-4 gap-1">
            {SWAP_PRESETS.map((amt) => {
              const active = Math.round(parsedSwapAmount) === amt;
              return (
                <button
                  key={amt}
                  type="button"
                  onClick={() => setSwapAmountInput(String(amt))}
                  className={`nodrag nopan rounded-[var(--radius-control)] py-1 font-mono text-[11px] tabular-nums transition-colors ${
                    active
                      ? "bg-accent/15 font-medium text-accent"
                      : "bg-surface-2 text-zinc-400 hover:bg-surface-3 hover:text-zinc-100"
                  }`}
                >
                  ${amt >= 1000 ? `${amt / 1000}K` : amt}
                </button>
              );
            })}
          </div>
        </div>

        {/* Live Output + Route */}
        <div className="mt-2">
          {jupiterError ? (
            <PanelState
              status="error"
              compact
              title={t("Lỗi báo giá Jupiter", "Quote failed")}
              description={jupiterError}
              onRetry={() => setQuoteRetryTick((v) => v + 1)}
            />
          ) : (
            <div className="space-y-1.5 rounded-[var(--radius-control)] border border-border bg-surface-1 px-2.5 py-2 font-mono text-[11px] tabular-nums">
              <div className="flex items-center justify-between gap-2">
                <span className="truncate text-xs font-semibold text-zinc-100">
                  {t("Nhận", "Out")}{" "}
                  {typeof jupiterQuote?.outAmountUi === "number"
                    ? `${jupiterQuote.outAmountUi.toLocaleString("en-US", {
                        maximumFractionDigits: 4,
                      })} ${baseSymbol}`
                    : "—"}
                </span>
                <span
                  className={`shrink-0 ${
                    (jupiterQuote?.priceImpactPct ?? 0) < 0.5
                      ? "text-zinc-300"
                      : (jupiterQuote?.priceImpactPct ?? 0) < 2
                        ? "text-amber-300"
                        : "text-down"
                  }`}
                >
                  {t("Trượt", "Imp")}{" "}
                  {typeof jupiterQuote?.priceImpactPct === "number"
                    ? `${jupiterQuote.priceImpactPct.toFixed(2)}%`
                    : "—"}
                </span>
              </div>

              <div className="flex min-w-0 items-center gap-1 overflow-hidden text-[11px] text-zinc-400">
                <span className="shrink-0 rounded bg-surface-2 px-1.5 py-0.5 text-zinc-300">
                  USDC
                </span>
                <ArrowRight
                  className="h-3 w-3 shrink-0 text-zinc-500"
                  aria-hidden="true"
                />
                <span
                  title={routeLabelText}
                  className="min-w-0 flex-1 truncate rounded border border-border bg-surface-2 px-1.5 py-0.5 text-accent"
                >
                  {routeLabelText}
                </span>
                <ArrowRight
                  className="h-3 w-3 shrink-0 text-zinc-500"
                  aria-hidden="true"
                />
                <span className="shrink-0 rounded bg-surface-2 px-1.5 py-0.5 text-zinc-100">
                  {baseSymbol}
                </span>
              </div>
            </div>
          )}
        </div>

        {swapStatus && (
          <div
            role={swapStatus.kind === "error" ? "alert" : "status"}
            className={`mt-2 flex items-center justify-between gap-1.5 rounded-[var(--radius-control)] border px-2.5 py-1.5 text-[11px] ${
              swapStatus.kind === "success"
                ? "border-border-focus bg-accent/10 text-zinc-100"
                : "border-down/30 bg-down/10 text-red-200"
            }`}
          >
            <span className="truncate">{swapStatus.message}</span>
            {swapStatus.signature && (
              <a
                href={`https://solscan.io/tx/${swapStatus.signature}`}
                target="_blank"
                rel="noopener noreferrer"
                className="nodrag nopan inline-flex shrink-0 items-center gap-1 font-mono text-accent hover:underline"
              >
                Solscan <ExternalLink className="h-3 w-3" aria-hidden="true" />
              </a>
            )}
          </div>
        )}

        {/* Action CTA Row */}
        <div className="mt-2 space-y-1.5">
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              data-testid="simulate-tx-btn"
              disabled={!canSimulateSwap || simLoading}
              onClick={() => void handleSimulateSwap()}
              title={
                !canSimulateSwap
                  ? t(
                      "Chọn token khác USDC để mô phỏng hoán đổi",
                      "Select a non-USDC token to simulate swap"
                    )
                  : walletAddress
                    ? t(
                        "Mô phỏng giao dịch trên Solana Mainnet bằng ví của bạn (không tốn phí)",
                        "Dry-run simulateTransaction on Solana Mainnet with your wallet (0 gas)"
                      )
                    : t(
                        "Mô phỏng giao dịch thực trên Solana Mainnet không cần ví (0 phí)",
                        "Dry-run real Solana Mainnet simulateTransaction without wallet (0 gas)"
                      )
              }
              className="nodrag nopan inline-flex items-center justify-center gap-1.5 rounded-[var(--radius-control)] border border-border bg-surface-2 px-2.5 py-1.5 text-xs font-medium text-zinc-100 transition-colors hover:border-accent/60 hover:bg-surface-3 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {simLoading ? (
                <>
                  <Loader2
                    className="h-3.5 w-3.5 animate-spin text-accent"
                    aria-hidden="true"
                  />
                  <span>{t("Đang chạy...", "Simulating...")}</span>
                </>
              ) : (
                <>
                  <FlaskConical
                    className="h-3.5 w-3.5 text-accent"
                    aria-hidden="true"
                  />
                  <span>{t("Mô phỏng TX", "Simulate TX")}</span>
                </>
              )}
            </button>

            {canSignWithWallet ? (
              <button
                type="button"
                disabled={swapSigning || jupiterLoading}
                onClick={() => void handlePrepareAndSignSwap()}
                className="nodrag nopan inline-flex items-center justify-center gap-1.5 rounded-[var(--radius-control)] bg-accent px-2.5 py-1.5 text-xs font-semibold text-zinc-950 transition-colors hover:bg-accent/90 disabled:opacity-60"
              >
                {swapSigning ? (
                  <>
                    <Loader2
                      className="h-3.5 w-3.5 animate-spin"
                      aria-hidden="true"
                    />
                    <span>{t("Đang ký...", "Signing...")}</span>
                  </>
                ) : (
                  <>
                    <Wallet className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{t("Ký Swap", "Sign Swap")}</span>
                  </>
                )}
              </button>
            ) : onOpenWalletConnect ? (
              <button
                type="button"
                onClick={onOpenWalletConnect}
                className="nodrag nopan inline-flex items-center justify-center gap-1.5 rounded-[var(--radius-control)] border border-border bg-surface-1 px-2.5 py-1.5 text-xs font-medium text-zinc-200 transition-colors hover:border-border-focus hover:bg-surface-3 hover:text-white"
              >
                <Wallet
                  className="h-3.5 w-3.5 text-accent"
                  aria-hidden="true"
                />
                <span>{t("Kết nối ví", "Connect Wallet")}</span>
              </button>
            ) : (
              <a
                href={jupiterSwapUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="nodrag nopan inline-flex items-center justify-center gap-1 rounded-[var(--radius-control)] bg-accent px-2.5 py-1.5 text-xs font-semibold text-zinc-950 transition-colors hover:bg-accent/90"
              >
                <span>{t("Mở Jupiter", "Open Jupiter")}</span>
                <ExternalLink className="h-3 w-3" aria-hidden="true" />
              </a>
            )}
          </div>

          {(canSignWithWallet || onOpenWalletConnect) && (
            <a
              href={jupiterSwapUrl}
              target="_blank"
              rel="noopener noreferrer"
              className={`nodrag nopan inline-flex w-full items-center justify-center gap-1 rounded-[var(--radius-control)] px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                canSignWithWallet
                  ? "border border-border bg-surface-1 text-zinc-200 hover:border-border-focus hover:bg-surface-3"
                  : "bg-accent text-zinc-950 hover:bg-accent/90"
              }`}
            >
              <span>
                {canSignWithWallet
                  ? t("Mở trên Jupiter", "Open on Jupiter")
                  : t("Mở Jupiter", "Open Jupiter")}
              </span>
              <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </a>
          )}
        </div>

        {/* On-Chain Mainnet Simulation Receipt */}
        {(simResult || simError) &&
          (() => {
            const isOk = Boolean(simResult?.ok);
            const effectiveSimImpact =
              simResult?.priceImpactPct ?? jupiterQuote?.priceImpactPct ?? 0;
            const isHighImpactSim =
              isOk &&
              Number.isFinite(effectiveSimImpact) &&
              effectiveSimImpact >= 10;
            const isRouteWarn = Boolean(
              simResult &&
                !simResult.ok &&
                (simResult.slot !== null ||
                  simResult.unitsConsumed !== null ||
                  simResult.logs.length > 0)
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
                  `⚠ Mainnet OK · ${effectiveSimImpact.toFixed(1)}% Impact`
                )
              : isOk
                ? "✓ Mainnet OK"
                : isRouteWarn
                  ? t("⚠ Kiểm tra số dư / Route", "⚠ Check Balance / Route")
                  : t("✗ Lỗi RPC", "✗ RPC Error");
            const errorDetailText = !isOk
              ? simResult?.errSummary ?? simError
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
                          ? t("Ví đã kết nối", "Connected Wallet")
                          : t("Dry-Run · 0 phí", "Public Dry-Run")}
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
                      `Transaction executes on-chain, but the simulated swap loses ~${effectiveSimImpact.toFixed(1)}% of value due to extreme slippage / thin liquidity.`
                    )}
                  </div>
                )}

                {simResult && (
                  <div className="grid grid-cols-2 gap-1.5 font-mono text-[11px] tabular-nums">
                    <div className="rounded border border-border bg-surface-2 px-2 py-1">
                      <div className="font-sans text-[11px] text-zinc-500">
                        Slot
                      </div>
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
                    <span
                      className="truncate font-mono"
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
                )}

                {simResult && simResult.logs.length > 0 && (
                  <details className="daneon-disclosure nodrag nopan border-t border-border pt-1.5">
                    <summary className="text-[11px] font-medium text-zinc-300 hover:text-zinc-100">
                      {t(
                        `Nhật ký BPF On-Chain (${simResult.logs.length} dòng)`,
                        `On-Chain BPF Logs (${simResult.logs.length} lines)`
                      )}
                    </summary>
                    <pre className="daneon-scroll mt-1.5 max-h-44 overflow-y-auto rounded-[var(--radius-control)] border border-border bg-surface-0 p-2 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-all text-zinc-300">
                      {simResult.logs.join("\n")}
                    </pre>
                  </details>
                )}
              </div>
            );
          })()}

        {/* Collapsible Pool & Contract Details */}
        <details className="daneon-disclosure nodrag nopan mt-2.5 border-t border-border pt-2">
          <summary className="text-[11px] font-medium text-zinc-400 hover:text-zinc-100">
            {t("Chi tiết Pool & Contract", "Pool & Contract Details")}
          </summary>
          <div className="mt-2 space-y-2">
            <div className="grid grid-cols-3 gap-1.5 font-mono text-[11px] tabular-nums">
              <div className="rounded-[var(--radius-control)] border border-border bg-surface-1 px-2 py-1">
                <div className="truncate font-sans text-[11px] text-zinc-500">
                  {t("Vốn hóa", "MCap")}
                </div>
                <div className="mt-0.5 truncate font-semibold text-zinc-100">
                  {marketCapUsd !== null ? formatUsdCompact(marketCapUsd) : "—"}
                </div>
              </div>
              <div className="rounded-[var(--radius-control)] border border-border bg-surface-1 px-2 py-1">
                <div className="truncate font-sans text-[11px] text-zinc-500">
                  FDV
                </div>
                <div className="mt-0.5 truncate font-semibold text-zinc-100">
                  {fdvUsd !== null ? formatUsdCompact(fdvUsd) : "—"}
                </div>
              </div>
              <div className="rounded-[var(--radius-control)] border border-border bg-surface-1 px-2 py-1">
                <div className="truncate font-sans text-[11px] text-zinc-500">
                  TVL
                </div>
                <div className="mt-0.5 truncate font-semibold text-zinc-100">
                  {reserveUsd > 0 ? formatUsdCompact(reserveUsd) : "—"}
                </div>
              </div>
              <div className="rounded-[var(--radius-control)] border border-border bg-surface-1 px-2 py-1">
                <div className="truncate font-sans text-[11px] text-zinc-500">
                  {t("KL/TVL", "Vol/TVL")}
                </div>
                <div className="mt-0.5 truncate font-semibold text-accent">
                  {volToLiq > 0 ? `${volToLiq.toFixed(2)}x` : "—"}
                </div>
              </div>
              <div className="rounded-[var(--radius-control)] border border-border bg-surface-1 px-2 py-1">
                <div className="truncate font-sans text-[11px] text-zinc-500">
                  {t("Lưu hành", "Circ.")}
                </div>
                <div className="mt-0.5 truncate font-semibold text-zinc-200">
                  {formatCompactSupply(circulatingSupply)}
                </div>
              </div>
              <div className="min-w-0 rounded-[var(--radius-control)] border border-border bg-surface-1 px-2 py-1">
                <div className="truncate font-sans text-[11px] text-zinc-500">
                  {t("Tạo pool", "Created")}
                </div>
                <div
                  title={formattedCreatedDate}
                  className="mt-0.5 truncate font-semibold text-zinc-200"
                >
                  {formattedCreatedDate}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-1.5 font-mono text-[11px]">
              <button
                type="button"
                onClick={() => void handleCopy(baseMint, "mint")}
                title={baseMint}
                className="nodrag nopan inline-flex flex-1 items-center justify-between gap-1 rounded-[var(--radius-control)] border border-border bg-surface-1 px-2 py-1 text-zinc-300 transition-colors hover:border-border-focus hover:text-accent"
              >
                <span className="truncate">
                  <span className="text-zinc-500">Mint </span>
                  {shortAddr(baseMint)}
                </span>
                {copiedKey === "mint" ? (
                  <Check
                    className="h-3 w-3 shrink-0 text-accent"
                    aria-hidden="true"
                  />
                ) : (
                  <Copy
                    className="h-3 w-3 shrink-0 text-zinc-500"
                    aria-hidden="true"
                  />
                )}
              </button>
              <button
                type="button"
                onClick={() => void handleCopy(poolAddress, "pool")}
                title={poolAddress}
                className="nodrag nopan inline-flex flex-1 items-center justify-between gap-1 rounded-[var(--radius-control)] border border-border bg-surface-1 px-2 py-1 text-zinc-300 transition-colors hover:border-border-focus hover:text-accent"
              >
                <span className="truncate">
                  <span className="text-zinc-500">Pool </span>
                  {shortAddr(poolAddress)}
                </span>
                {copiedKey === "pool" ? (
                  <Check
                    className="h-3 w-3 shrink-0 text-accent"
                    aria-hidden="true"
                  />
                ) : (
                  <Copy
                    className="h-3 w-3 shrink-0 text-zinc-500"
                    aria-hidden="true"
                  />
                )}
              </button>
            </div>
          </div>
        </details>
      </section>
    </aside>
  );
}
