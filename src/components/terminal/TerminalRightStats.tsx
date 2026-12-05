"use client";

import { useEffect, useState } from "react";
import {
  ArrowRight,
  Check,
  Copy,
  ExternalLink,
  Loader2,
  Route,
  ShieldAlert,
  ShieldCheck,
  Wallet,
} from "lucide-react";
import type { SolanaPool, TokenSafetyIntel } from "@/lib/types";
import type {
  JupiterLiveQuote,
  SolanaMintOnChainIntel,
} from "@/lib/solana-onchain";
import type { SolanaInjectedProvider } from "@/lib/solana-wallet-client";
import type { TerminalCoinOverview, TerminalPoolDetail } from "@/terminal/types";
import { formatSignedPct, formatUsdCompact } from "@/lib/format";
import { useLanguage } from "@/lib/i18n";
import { ProvenanceBadge } from "@/components/ui/ProvenanceBadge";

const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

type ActivityWindow = "m5" | "h1" | "h6" | "h24";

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
}

interface SolanaIntelPayload {
  coingecko?: TokenSafetyIntel | null;
  onChain?: SolanaMintOnChainIntel | null;
  riskScore?: number;
  verdict?: string;
}

interface JupiterQuotePayload {
  quote?: JupiterLiveQuote | null;
}

const WINDOW_TABS: Array<{ key: ActivityWindow; label: string }> = [
  { key: "m5", label: "5M" },
  { key: "h1", label: "1H" },
  { key: "h6", label: "6H" },
  { key: "h24", label: "24H" },
];

const SWAP_PRESETS = [100, 1000, 5000, 25000];

function shortAddr(addr?: string | null): string {
  if (!addr) return "—";
  if (addr.length <= 10) return addr;
  return `${addr.slice(0, 4)}…${addr.slice(-4)}`;
}

function formatCompactSupply(val?: number | null): string {
  if (val === null || val === undefined || !Number.isFinite(val) || val <= 0) return "—";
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
}: TerminalRightStatsProps) {
  const { t } = useLanguage();
  const [activeWindow, setActiveWindow] = useState<ActivityWindow>("h24");
  const [swapAmountInput, setSwapAmountInput] = useState<string>("1000");
  const [copiedKey, setCopiedKey] = useState<"mint" | "pool" | null>(null);

  const [jupiterQuote, setJupiterQuote] = useState<JupiterLiveQuote | null>(null);
  const [jupiterLoading, setJupiterLoading] = useState(false);

  const [swapSigning, setSwapSigning] = useState(false);
  const [swapStatus, setSwapStatus] = useState<{
    kind: "success" | "error";
    message: string;
    signature?: string;
  } | null>(null);

  const [solanaIntel, setSolanaIntel] = useState<SolanaIntelPayload | null>(null);
  const [intelLoading, setIntelLoading] = useState(false);

  const poolAddress = poolDetail?.address ?? pool?.address ?? "";
  const baseMint = poolDetail?.baseToken.address ?? pool?.baseMint ?? "";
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

  // Live Jupiter Quote fetch (debounced on amount/pool changes)
  useEffect(() => {
    if (!open || !baseMint) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      setJupiterLoading(true);
      const qs = new URLSearchParams({
        outputMint: baseMint,
        amountUsd: String(Math.round(parsedSwapAmount)),
        poolReserveUsd: String(Math.round(reserveUsd)),
        feeBps: String(feeTierBps),
      });

      fetch(`/api/jupiter-quote?${qs.toString()}`, { signal: controller.signal })
        .then((res) => (res.ok ? res.json() : null))
        .then((data: JupiterQuotePayload | null) => {
          if (data?.quote) setJupiterQuote(data.quote);
        })
        .catch(() => {
          // Keep previous quote or fallback cleanly
        })
        .finally(() => {
          if (!controller.signal.aborted) setJupiterLoading(false);
        });
    }, 280);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [open, baseMint, parsedSwapAmount, reserveUsd, feeTierBps]);

  // Live Solana RPC + CoinGecko Security Audit fetch
  useEffect(() => {
    if (!open || !baseMint || !poolAddress) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      setIntelLoading(true);
      const qs = new URLSearchParams({
        mint: baseMint,
        pool: poolAddress,
        symbol: baseSymbol,
      });

      fetch(`/api/solana-intel?${qs.toString()}`, { signal: controller.signal })
        .then((res) => (res.ok ? res.json() : null))
        .then((data: SolanaIntelPayload | null) => {
          if (data) setSolanaIntel(data);
        })
        .catch(() => {
          // Ignore transient fetch errors
        })
        .finally(() => {
          if (!controller.signal.aborted) setIntelLoading(false);
        });
    }, 0);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [open, baseMint, poolAddress, baseSymbol]);

  const handleCopy = async (text: string, key: "mint" | "pool") => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1500);
    } catch {
      // Ignore clipboard failure
    }
  };

  const canSignWithWallet = Boolean(
    walletAddress && walletProvider?.signAndSendTransaction && baseMint && baseMint !== USDC_MINT
  );

  const handlePrepareAndSignSwap = async () => {
    if (!walletAddress || !walletProvider?.signAndSendTransaction || !baseMint) return;
    setSwapSigning(true);
    setSwapStatus(null);
    try {
      const amountRaw = String(Math.max(1_000_000, Math.round(parsedSwapAmount * 1_000_000)));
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

      setSwapStatus({
        kind: "success",
        message: signature
          ? t(
              "Đã gửi giao dịch lên Solana Mainnet",
              "Transaction submitted to Solana Mainnet"
            )
          : t("Đã ký giao dịch trên ví", "Swap signed in wallet"),
        signature: signature || undefined,
      });
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : t(
              "Đã hủy hoặc từ chối ký trên ví",
              "Swap cancelled or rejected in wallet"
            );
      setSwapStatus({ kind: "error", message: msg });
    } finally {
      setSwapSigning(false);
    }
  };

  // Multi-window activity stats
  const windowStats = poolDetail?.transactions[activeWindow] ?? {
    buys: activeWindow === "h24" ? (pool?.buys24h ?? 0) : 0,
    sells: activeWindow === "h24" ? (pool?.sells24h ?? 0) : 0,
    buyers: 0,
    sellers: 0,
    uniqueTraders: 0,
  };
  const windowVolume =
    poolDetail?.volumeUsd[activeWindow] ??
    (activeWindow === "h24" ? (pool?.volume24hUsd ?? 0) : 0);

  const totalTxns = windowStats.buys + windowStats.sells;
  const buyPct = totalTxns > 0 ? (windowStats.buys / totalTxns) * 100 : 50;

  // Valuation metrics
  const marketCapUsd = coinOverview?.marketCapUsd ?? poolDetail?.marketCapUsd ?? null;
  const fdvUsd = coinOverview?.fdvUsd ?? poolDetail?.fdvUsd ?? pool?.fdvUsd ?? null;
  const vol24h = poolDetail?.volumeUsd.h24 ?? pool?.volume24hUsd ?? 0;
  const volToLiq = reserveUsd > 0 ? vol24h / reserveUsd : 0;
  const circulatingSupply = coinOverview?.circulatingSupply ?? null;
  const poolCreatedAt = poolDetail?.poolCreatedAt ?? pool?.poolCreatedAt ?? null;

  // Security metrics
  const cgSafety = solanaIntel?.coingecko;
  const onChain = solanaIntel?.onChain;
  const riskScore = solanaIntel?.riskScore ?? null;
  const isToken2022 = onChain?.tokenProgram === "token-2022";
  const mintAuth = onChain?.mintAuthority ?? coinOverview?.mintAuthority ?? null;
  const freezeAuth = onChain?.freezeAuthority ?? coinOverview?.freezeAuthority ?? null;
  const permDelegate = onChain?.extensions?.permanentDelegate ?? null;
  const top10Pct = onChain?.top10SupplyPct ?? cgSafety?.top10HolderPct ?? null;

  return (
    <aside
      aria-label={t(
        "Hoạt động thị trường, Định giá, Bảo mật và Hoán đổi Jupiter",
        "Market Activity, Valuation, Security Audit and Jupiter Swap"
      )}
      className={`${
        open ? "flex" : "hidden"
      } h-full ${
        className ?? "w-[348px]"
      } max-w-full shrink-0 flex-col justify-between gap-2 overflow-hidden border-l border-white/[0.07] bg-[#0b0c10] p-2.5`}
    >
      {/* 1. HOẠT ĐỘNG THỊ TRƯỜNG (Compact 4-window strip + buy/sell bar + 1-line counts) */}
      <section className="rounded-lg border border-white/[0.07] bg-[#0e1017] p-2.5">
        <div className="mb-1.5 flex items-center justify-between">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
            {t("HOẠT ĐỘNG THỊ TRƯỜNG", "Market Activity")}
          </span>
          <div className="flex items-center gap-1.5 font-mono text-[10px] tabular-nums text-zinc-400">
            {detailLoading && <Loader2 className="h-3 w-3 animate-spin text-sky-400" />}
            <span>
              {t("KL", "Vol")}{" "}
              <strong className="font-semibold text-zinc-100">
                {formatUsdCompact(windowVolume)}
              </strong>
            </span>
            <ProvenanceBadge source="geckoterminal" href={geckoTerminalUrl} compact />
          </div>
        </div>

        {/* 4 Window Selector Strip (5M / 1H / 6H / 24H) */}
        <div className="grid grid-cols-4 gap-1">
          {WINDOW_TABS.map((tab) => {
            const pct =
              poolDetail?.priceChangePct[tab.key] ??
              (tab.key === "h24" ? (pool?.priceChange24h ?? 0) : 0);
            const selected = activeWindow === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => setActiveWindow(tab.key)}
                className={`nodrag nopan rounded border px-1 py-1 text-center transition ${
                  selected
                    ? "border-sky-400/40 bg-sky-400/[0.09]"
                    : "border-white/[0.05] bg-[#090a0f] hover:border-white/[0.12]"
                }`}
              >
                <div className="text-[9.5px] font-medium leading-none text-zinc-400">
                  {tab.label}
                </div>
                <div
                  className={`mt-1 font-mono text-[10.5px] font-semibold leading-none tabular-nums ${
                    pct >= 0 ? "text-emerald-400" : "text-rose-400"
                  }`}
                >
                  {formatSignedPct(pct)}
                </div>
              </button>
            );
          })}
        </div>

        {/* Slim Buy/Sell Bar + 1-Line Counts */}
        <div className="mt-2 space-y-1">
          <div className="flex h-1.5 overflow-hidden rounded-full bg-white/[0.06]">
            <div
              className="bg-emerald-400/85 transition-all"
              style={{ width: `${buyPct.toFixed(1)}%` }}
            />
            <div
              className="bg-rose-400/85 transition-all"
              style={{ width: `${(100 - buyPct).toFixed(1)}%` }}
            />
          </div>
          <div className="flex items-center justify-between font-mono text-[10px] tabular-nums">
            <span className="text-emerald-400">
              {t("Mua", "Buys")} {windowStats.buys.toLocaleString("en-US")}
            </span>
            <span className="text-zinc-500">
              {totalTxns.toLocaleString("en-US")} {t("GD", "txns")}
              {windowStats.uniqueTraders > 0
                ? ` · ${windowStats.uniqueTraders.toLocaleString("en-US")} ${t("ví", "traders")}`
                : ""}
            </span>
            <span className="text-rose-400">
              {t("Bán", "Sells")} {windowStats.sells.toLocaleString("en-US")}
            </span>
          </div>
        </div>
      </section>

      {/* 2. ĐỊNH GIÁ & THANH KHOẢN (Compact 3×2 micro-grid + 1-line Mint/Pool copy & links) */}
      <section className="rounded-lg border border-white/[0.07] bg-[#0e1017] p-2.5">
        <div className="mb-1.5 flex items-center justify-between gap-1.5">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
            {t("ĐỊNH GIÁ & THANH KHOẢN", "Market & Valuation")}
          </span>
          <ProvenanceBadge source="coingecko" href={coingeckoUrl} compact />
        </div>

        <div className="grid grid-cols-3 gap-1 font-mono text-[10.5px] tabular-nums">
          <div className="rounded border border-white/[0.05] bg-[#090a0f] px-1.5 py-1">
            <div className="truncate font-sans text-[9.5px] text-zinc-500">
              {t("Vốn hóa", "Market Cap")}
            </div>
            <div className="mt-0.5 truncate font-semibold text-zinc-100">
              {marketCapUsd !== null ? formatUsdCompact(marketCapUsd) : "—"}
            </div>
          </div>
          <div className="rounded border border-white/[0.05] bg-[#090a0f] px-1.5 py-1">
            <div className="truncate font-sans text-[9.5px] text-zinc-500">FDV</div>
            <div className="mt-0.5 truncate font-semibold text-zinc-100">
              {fdvUsd !== null ? formatUsdCompact(fdvUsd) : "—"}
            </div>
          </div>
          <div className="rounded border border-white/[0.05] bg-[#090a0f] px-1.5 py-1">
            <div className="truncate font-sans text-[9.5px] text-zinc-500">TVL</div>
            <div className="mt-0.5 truncate font-semibold text-zinc-100">
              {reserveUsd > 0 ? formatUsdCompact(reserveUsd) : "—"}
            </div>
          </div>
          <div className="rounded border border-white/[0.05] bg-[#090a0f] px-1.5 py-1">
            <div className="truncate font-sans text-[9.5px] text-zinc-500">
              {t("KL/TVL", "Vol/TVL")}
            </div>
            <div className="mt-0.5 truncate font-semibold text-sky-300">
              {volToLiq > 0 ? `${volToLiq.toFixed(2)}x` : "—"}
            </div>
          </div>
          <div className="rounded border border-white/[0.05] bg-[#090a0f] px-1.5 py-1">
            <div className="truncate font-sans text-[9.5px] text-zinc-500">
              {t("Cung lưu hành", "Circ. Supply")}
            </div>
            <div className="mt-0.5 truncate font-semibold text-zinc-200">
              {formatCompactSupply(circulatingSupply)}
            </div>
          </div>
          <div className="rounded border border-white/[0.05] bg-[#090a0f] px-1.5 py-1">
            <div className="truncate font-sans text-[9.5px] text-zinc-500">
              {t("Tạo pool", "Created")}
            </div>
            <div className="mt-0.5 truncate font-semibold text-zinc-200">
              {formatUtcShortDate(poolCreatedAt)}
            </div>
          </div>
        </div>

        {/* 1-Line Mint/Pool Copy & Solscan/GeckoTerminal Links */}
        <div className="mt-1.5 flex items-center justify-between gap-1 font-mono text-[9.5px]">
          <div className="flex min-w-0 items-center gap-1">
            <button
              type="button"
              onClick={() => void handleCopy(baseMint, "mint")}
              title={baseMint}
              className="nodrag nopan inline-flex items-center gap-1 rounded border border-white/[0.06] bg-[#090a0f] px-1.5 py-0.5 text-zinc-300 transition hover:border-sky-400/40 hover:text-sky-300"
            >
              <span className="text-zinc-500">Mint</span>
              <span>{shortAddr(baseMint)}</span>
              {copiedKey === "mint" ? (
                <Check className="h-2.5 w-2.5 text-emerald-400" />
              ) : (
                <Copy className="h-2.5 w-2.5 text-zinc-500" />
              )}
            </button>
            <button
              type="button"
              onClick={() => void handleCopy(poolAddress, "pool")}
              title={poolAddress}
              className="nodrag nopan inline-flex items-center gap-1 rounded border border-white/[0.06] bg-[#090a0f] px-1.5 py-0.5 text-zinc-300 transition hover:border-sky-400/40 hover:text-sky-300"
            >
              <span className="text-zinc-500">Pool</span>
              <span>{shortAddr(poolAddress)}</span>
              {copiedKey === "pool" ? (
                <Check className="h-2.5 w-2.5 text-emerald-400" />
              ) : (
                <Copy className="h-2.5 w-2.5 text-zinc-500" />
              )}
            </button>
          </div>

          <div className="flex shrink-0 items-center gap-1 font-sans">
            <a
              href={solscanTokenUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="nodrag nopan inline-flex items-center gap-0.5 rounded border border-white/[0.07] bg-white/[0.03] px-1.5 py-0.5 text-zinc-300 transition hover:bg-white/[0.08] hover:text-white"
            >
              Solscan
              <ExternalLink className="h-2.5 w-2.5" />
            </a>
            <a
              href={geckoTerminalUrl}
              target="_blank"
              rel="noopener noreferrer"
              title="GeckoTerminal"
              className="nodrag nopan inline-flex items-center gap-0.5 rounded border border-white/[0.07] bg-white/[0.03] px-1.5 py-0.5 text-zinc-400 transition hover:bg-white/[0.08] hover:text-zinc-200"
            >
              GT
              <ExternalLink className="h-2.5 w-2.5" />
            </a>
          </div>
        </div>
      </section>

      {/* 3. BẢO MẬT ON-CHAIN SOLANA (Ultra-compact 2-row horizontal pill strip) */}
      <section className="rounded-lg border border-white/[0.07] bg-[#0e1017] p-2">
        <div className="mb-1.5 flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
            {(riskScore ?? 80) < 50 ? (
              <ShieldAlert className="h-3 w-3 text-rose-400" />
            ) : (
              <ShieldCheck className="h-3 w-3 text-emerald-400" />
            )}
            <span>{t("BẢO MẬT ON-CHAIN SOLANA", "Solana On-Chain Security")}</span>
          </div>
          <div className="flex items-center gap-1.5">
            {intelLoading && <Loader2 className="h-3 w-3 animate-spin text-sky-400" />}
            <ProvenanceBadge source="solana-rpc" href={solscanTokenUrl} compact />
          </div>
        </div>

        {/* Row 1: Điểm an toàn | Mint | Freeze */}
        <div className="grid grid-cols-3 gap-1 font-mono text-[10px] tabular-nums">
          <div className="flex items-center justify-between rounded border border-white/[0.05] bg-[#090a0f] px-1.5 py-1">
            <span className="font-sans text-[9.5px] text-zinc-500">
              {t("Điểm", "Score")}
            </span>
            <span
              className={`font-semibold ${
                riskScore === null
                  ? "text-zinc-400"
                  : riskScore >= 75
                    ? "text-emerald-400"
                    : riskScore >= 50
                      ? "text-amber-300"
                      : "text-rose-400"
              }`}
            >
              {riskScore !== null ? `${riskScore}/100` : "—"}
            </span>
          </div>
          <div className="flex items-center justify-between rounded border border-white/[0.05] bg-[#090a0f] px-1.5 py-1">
            <span className="font-sans text-[9.5px] text-zinc-500">Mint</span>
            <span className={mintAuth ? "text-amber-300" : "text-emerald-400"}>
              {mintAuth ? t("Còn", "Active") : t("Hủy ✓", "Off ✓")}
            </span>
          </div>
          <div className="flex items-center justify-between rounded border border-white/[0.05] bg-[#090a0f] px-1.5 py-1">
            <span className="font-sans text-[9.5px] text-zinc-500">Freeze</span>
            <span className={freezeAuth ? "text-amber-300" : "text-emerald-400"}>
              {freezeAuth ? t("Còn", "Active") : t("Hủy ✓", "Off ✓")}
            </span>
          </div>
        </div>

        {/* Row 2: Token-2022 / SPL | Top 10 */}
        <div className="mt-1 grid grid-cols-2 gap-1 font-mono text-[10px] tabular-nums">
          <div className="flex items-center justify-between rounded border border-white/[0.05] bg-[#090a0f] px-1.5 py-1">
            <span className="font-sans text-[9.5px] text-zinc-500">
              {t("Chuẩn", "Standard")}
            </span>
            <span
              className={
                permDelegate
                  ? "text-rose-400"
                  : isToken2022
                    ? "text-amber-300"
                    : "text-sky-300"
              }
            >
              {isToken2022
                ? permDelegate
                  ? "T-2022 · Del!"
                  : "Token-2022"
                : "SPL Token"}
            </span>
          </div>
          <div className="flex items-center justify-between rounded border border-white/[0.05] bg-[#090a0f] px-1.5 py-1">
            <span className="font-sans text-[9.5px] text-zinc-500">Top 10</span>
            <span className={(top10Pct ?? 0) > 50 ? "text-rose-400" : "text-sky-300"}>
              {top10Pct !== null ? `${top10Pct.toFixed(1)}%` : "—"}
            </span>
          </div>
        </div>
      </section>

      {/* 4. HOÁN ĐỔI TRỰC TIẾP JUPITER (Compact amount + presets + output/slippage + CTA) */}
      <section className="rounded-lg border border-white/[0.07] bg-[#0e1017] p-2.5">
        <div className="mb-1.5 flex items-center justify-between">
          <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
            <Route className="h-3 w-3 text-sky-400" />
            <span>{t("HOÁN ĐỔI TRỰC TIẾP JUPITER", "Jupiter Live Swap")}</span>
          </div>
          <div className="flex items-center gap-1.5">
            {jupiterLoading && <Loader2 className="h-3 w-3 animate-spin text-sky-400" />}
            <ProvenanceBadge source="jupiter" href={jupiterSwapUrl} compact />
          </div>
        </div>

        {/* Amount Input + Preset Pills */}
        <div className="rounded border border-white/[0.07] bg-[#090a0f] p-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-[10px] text-zinc-500">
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
              className="nodrag nopan w-24 bg-transparent text-right font-mono text-xs font-semibold tabular-nums text-white focus:outline-none"
            />
          </div>
          <div className="mt-1.5 grid grid-cols-4 gap-1">
            {SWAP_PRESETS.map((amt) => {
              const active = Math.round(parsedSwapAmount) === amt;
              return (
                <button
                  key={amt}
                  type="button"
                  onClick={() => setSwapAmountInput(String(amt))}
                  className={`nodrag nopan rounded py-0.5 font-mono text-[9.5px] tabular-nums transition ${
                    active
                      ? "bg-sky-400/20 text-sky-300"
                      : "bg-white/[0.04] text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-200"
                  }`}
                >
                  ${amt >= 1000 ? `${amt / 1000}K` : amt}
                </button>
              );
            })}
          </div>
        </div>

        {/* Output + Slippage + Compact 1-line Route */}
        <div className="mt-1.5 space-y-1 rounded border border-white/[0.05] bg-[#090a0f] px-2 py-1.5 font-mono text-[10px] tabular-nums">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate font-semibold text-emerald-400">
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
                  ? "text-emerald-400"
                  : (jupiterQuote?.priceImpactPct ?? 0) < 2
                    ? "text-amber-300"
                    : "text-rose-400"
              }`}
            >
              {t("Trượt", "Imp")}{" "}
              {typeof jupiterQuote?.priceImpactPct === "number"
                ? `${jupiterQuote.priceImpactPct.toFixed(2)}%`
                : "—"}
            </span>
          </div>

          <div className="flex items-center gap-1 overflow-hidden text-[9px] text-zinc-400">
            <span className="shrink-0 rounded bg-white/[0.06] px-1 py-0 text-zinc-300">
              USDC
            </span>
            <ArrowRight className="h-2.5 w-2.5 shrink-0 text-zinc-600" />
            <span className="truncate rounded border border-sky-400/20 bg-sky-400/10 px-1 py-0 text-sky-200">
              {jupiterQuote?.routePlan && jupiterQuote.routePlan.length > 0
                ? jupiterQuote.routePlan
                    .slice(0, 2)
                    .map((h) => h.dexLabel)
                    .join(" → ")
                : (poolDetail?.dexName ?? pool?.dexName ?? t("Trực tiếp", "Direct"))}
            </span>
            <ArrowRight className="h-2.5 w-2.5 shrink-0 text-zinc-600" />
            <span className="shrink-0 rounded bg-emerald-400/15 px-1 py-0 text-emerald-300">
              {baseSymbol}
            </span>
          </div>
        </div>

        {swapStatus && (
          <div
            className={`mt-1.5 flex items-center justify-between gap-1.5 rounded border px-2 py-1 text-[9.5px] ${
              swapStatus.kind === "success"
                ? "border-emerald-400/25 bg-emerald-400/10 text-emerald-200"
                : "border-rose-400/25 bg-rose-500/10 text-rose-200"
            }`}
          >
            <span className="truncate">{swapStatus.message}</span>
            {swapStatus.signature && (
              <a
                href={`https://solscan.io/tx/${swapStatus.signature}`}
                target="_blank"
                rel="noopener noreferrer"
                className="nodrag nopan inline-flex shrink-0 items-center gap-0.5 font-mono text-sky-300 underline"
              >
                Solscan <ExternalLink className="h-2.5 w-2.5" />
              </a>
            )}
          </div>
        )}

        {/* Action CTA Row */}
        <div className="mt-1.5 flex items-center gap-1.5">
          {canSignWithWallet ? (
            <button
              type="button"
              disabled={swapSigning || jupiterLoading}
              onClick={() => void handlePrepareAndSignSwap()}
              className="nodrag nopan inline-flex flex-1 items-center justify-center gap-1 rounded-md bg-emerald-400 px-2.5 py-1.5 text-[11px] font-semibold text-zinc-950 transition hover:bg-emerald-300 disabled:opacity-60"
            >
              {swapSigning ? (
                <>
                  <Loader2 className="h-3 w-3 animate-spin" />
                  <span>{t("Đang ký...", "Signing...")}</span>
                </>
              ) : (
                <>
                  <Wallet className="h-3 w-3" />
                  <span>{t("Ký Swap Jupiter", "Sign Swap")}</span>
                </>
              )}
            </button>
          ) : onOpenWalletConnect ? (
            <button
              type="button"
              onClick={onOpenWalletConnect}
              className="nodrag nopan inline-flex flex-1 items-center justify-center gap-1 rounded-md border border-white/[0.09] bg-white/[0.04] px-2 py-1.5 text-[10.5px] font-medium text-zinc-200 transition hover:border-sky-400/35 hover:bg-sky-400/10 hover:text-sky-200"
            >
              <Wallet className="h-3 w-3 text-sky-400" />
              <span>{t("Kết nối ví", "Connect Wallet")}</span>
            </button>
          ) : null}

          <a
            href={jupiterSwapUrl}
            target="_blank"
            rel="noopener noreferrer"
            className={`nodrag nopan inline-flex items-center justify-center gap-1 rounded-md px-2.5 py-1.5 text-[10.5px] font-semibold transition ${
              canSignWithWallet
                ? "border border-white/[0.08] bg-white/[0.03] text-zinc-200 hover:bg-white/[0.08]"
                : "flex-1 bg-sky-400 text-zinc-950 hover:bg-sky-300"
            }`}
          >
            <span>{canSignWithWallet ? "Jupiter" : t("Mở trên Jupiter", "Open Jupiter")}</span>
            <ExternalLink className="h-3 w-3" />
          </a>
        </div>
      </section>
    </aside>
  );
}
