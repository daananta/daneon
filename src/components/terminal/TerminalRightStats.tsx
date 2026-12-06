"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { VersionedTransaction } from "@solana/web3.js";
import { useQuery } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowLeftRight,
  ArrowRight,
  Check,
  ChevronDown,
  Copy,
  ExternalLink,
  FlaskConical,
  Loader2,
  PieChart,
  RefreshCw,
  RotateCcw,
  Route,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  Wallet,
  Zap,
} from "lucide-react";
import { toast } from "sonner";
import { PanelState } from "@/components/ui/PanelState";
import {
  ProvenancePopover,
  type ProvenancePopoverSource,
} from "@/components/ui/ProvenancePopover";
import { UiTooltip } from "@/components/ui/Tooltip";
import {
  formatSignedPct,
  formatSignedUsd,
  formatTokenPrice,
  formatUsdCompact,
} from "@/lib/format";
import { useLanguage } from "@/lib/i18n";
import type { JupiterSimulateResponse } from "@/lib/jupiter-simulate";
import { useLiveMintPrices, useLiveMintTick } from "@/lib/live-tick-hub";
import {
  computePaperPortfolioStats,
  executePaperBuy,
  executePaperSell,
} from "@/lib/paper-wallet";
import { useWorkbenchStore } from "@/store/workbenchStore";
import {
  evaluatePreTradeVerdict,
  formatPreTradeVerdictSummary,
  parseCoinGeckoAuthorityFlag,
  type JupiterLiveQuote,
  type SolanaMintOnChainIntel,
} from "@/lib/solana-onchain";
import type {
  SolanaInjectedProvider,
  SolanaWalletPortfolio,
} from "@/lib/solana-wallet-client";
import {
  computeMinReceivedUi,
  computeQuoteRateUsd,
  DEFAULT_SWAP_SETTINGS,
  formatSlippageBpsLabel,
  loadSwapSettings,
  MAX_SLIPPAGE_BPS,
  MIN_SLIPPAGE_BPS,
  parsePositiveDecimal,
  PRIORITY_FEE_TIERS,
  sanitizeDecimalInput,
  saveSwapSettings,
  SLIPPAGE_PRESETS_BPS,
  uiAmountToRawString,
  type PriorityFeeTier,
} from "@/lib/swap-utils";
import type { SolanaPool, TokenSafetyIntel } from "@/lib/types";
import type { TerminalCoinOverview, TerminalPoolDetail } from "@/terminal/types";

const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const SOL_MINT = "So11111111111111111111111111111111111111112";
const SWAP_PRESETS = [100, 1000, 2000, 5000] as const;
const PAPER_BUY_PRESETS = [100, 200, 500] as const;
const SELL_PCT_PRESETS = [25, 50, 75, 100] as const;

const KNOWN_MINT_DECIMALS: Readonly<Record<string, number>> = {
  So11111111111111111111111111111111111111112: 9,
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: 6,
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: 6,
  J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn: 9,
  mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So: 9,
  "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs": 8,
  cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij: 8,
  "3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh": 8,
  JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN: 6,
  DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263: 5,
  EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm: 6,
  "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R": 6,
  orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE: 6,
  jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL: 9,
  HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3: 6,
  "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo": 6,
  "5GgRAEmv8ZxF2PR5hY72Qs5x1bnQ6UK2RbTPoqJ3wSwW": 6,
  C6oFsE8nXRDThzrMEQ5SxaNFGKoyyfWDDVPw37JKvPTe: 8,
  Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh: 8,
  "27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4": 6,
};

function rawAmountToUi(rawAmount: string, decimals: number): number {
  const safeDec = Math.min(18, Math.max(0, Math.round(decimals)));
  if (!/^\d+$/.test(rawAmount)) {
    const parsed = Number(rawAmount);
    return Number.isFinite(parsed) ? parsed / 10 ** safeDec : 0;
  }
  if (safeDec === 0) return Number(rawAmount);
  const padded = rawAmount.padStart(safeDec + 1, "0");
  const intPart = padded.slice(0, padded.length - safeDec);
  const fracPart = padded.slice(padded.length - safeDec);
  const num = Number(`${intPart}.${fracPart}`);
  return Number.isFinite(num) ? num : 0;
}

function formatEditableQuantity(amount: number, maxDecimals = 6): string {
  if (!Number.isFinite(amount) || amount <= 0) return "";
  const safeDec = Math.min(8, Math.max(0, maxDecimals));
  return amount.toFixed(safeDec).replace(/\.?0+$/, "");
}

function formatSwapOutputAmount(amount: number, isUsdc: boolean): string {
  if (!Number.isFinite(amount) || amount <= 0) return "0";
  if (isUsdc) {
    if (amount < 0.01) {
      return amount.toLocaleString("en-US", {
        minimumFractionDigits: 4,
        maximumFractionDigits: 4,
      });
    }
    return amount.toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  }
  const maxDigits = amount >= 1000 ? 2 : amount >= 1 ? 4 : 6;
  return amount.toLocaleString("en-US", {
    maximumFractionDigits: maxDigits,
  });
}

export interface TerminalRightStatsProps {
  open?: boolean;
  pool: SolanaPool | null;
  poolDetail: TerminalPoolDetail | null;
  coinOverview: TerminalCoinOverview | null;
  detailLoading?: boolean;
  walletAddress?: string | null;
  walletProvider?: SolanaInjectedProvider | null;
  walletPortfolio?: SolanaWalletPortfolio | null;
  onOpenWalletConnect?: () => void;
  onOpenPortfolioTab?: () => void;
  externalSwapAmount?: { amountUsd: number; seq: number } | null;
  allPools?: SolanaPool[];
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

function formatUtcShortDate(iso?: string | null, locale: "vi" | "en" = "en"): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  if (locale === "vi") {
    const day = String(d.getUTCDate()).padStart(2, "0");
    const month = String(d.getUTCMonth() + 1).padStart(2, "0");
    const year = d.getUTCFullYear();
    return `${day}/${month}/${year}`;
  }
  return d.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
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
  walletPortfolio = null,
  onOpenWalletConnect,
  onOpenPortfolioTab,
  externalSwapAmount = null,
  allPools,
  className,
  updatedAt = null,
  isStale = false,
  onRetry,
  error = null,
}: TerminalRightStatsProps) {
  const { locale, t } = useLanguage();
  const isVi = locale === "vi";
  const [swapAmountInput, setSwapAmountInput] = useState<string>("200");
  const [copiedKey, setCopiedKey] = useState<"mint" | "pool" | null>(null);

  // Global Demo Mode & virtual balance from shared Zustand store
  const swapMode = useWorkbenchStore((s) => s.tradingMode);
  const paperWallet = useWorkbenchStore((s) => s.paperWallet);
  const setPaperWallet = useWorkbenchStore((s) => s.setPaperWallet);
  const resetPaperWalletState = useWorkbenchStore((s) => s.resetPaperWalletState);

  const [tradeSide, setTradeSide] = useState<"buy" | "sell">("buy");
  const [sellInputByMint, setSellInputByMint] = useState<{
    mint: string;
    value: string;
  }>({ mint: "", value: "" });
  const [sellInputUnit, setSellInputUnit] = useState<"token" | "usd">("token");
  const [slippageBps, setSlippageBps] = useState<number>(
    DEFAULT_SWAP_SETTINGS.slippageBps
  );
  const [priorityFeeTier, setPriorityFeeTier] = useState<PriorityFeeTier>(
    DEFAULT_SWAP_SETTINGS.priorityFeeTier
  );
  const [jitoMev, setJitoMev] = useState<boolean>(DEFAULT_SWAP_SETTINGS.jitoMev);
  const [customSlippageInput, setCustomSlippageInput] = useState<string>("");
  const [slippageOpen, setSlippageOpen] = useState<boolean>(false);
  const [routePopoverOpen, setRoutePopoverOpen] = useState<boolean>(false);
  const [expandedOrderId, setExpandedOrderId] = useState<string | null>(null);
  const slippageTriggerRef = useRef<HTMLButtonElement | null>(null);
  const slippageContentRef = useRef<HTMLDivElement | null>(null);
  const routeTriggerRef = useRef<HTMLButtonElement | null>(null);
  const routeContentRef = useRef<HTMLDivElement | null>(null);

  const persistSwapSettings = (
    nextSlippageBps: number,
    nextPriorityFeeTier: PriorityFeeTier,
    nextJitoMev: boolean
  ) => {
    saveSwapSettings({
      slippageBps: nextSlippageBps,
      priorityFeeTier: nextPriorityFeeTier,
      jitoMev: nextJitoMev,
    });
  };

  // Hydrate persisted Slippage, Priority Fee & Jito MEV preferences safely after mount
  useEffect(() => {
    let cancelled = false;
    void Promise.resolve().then(() => {
      if (cancelled) return;
      const saved = loadSwapSettings();
      setSlippageBps(saved.slippageBps);
      setPriorityFeeTier(saved.priorityFeeTier);
      setJitoMev(saved.jitoMev);
      const isPreset = (SLIPPAGE_PRESETS_BPS as readonly number[]).includes(
        saved.slippageBps
      );
      if (!isPreset) {
        setCustomSlippageInput(
          String(Number((saved.slippageBps / 100).toFixed(2)))
        );
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!slippageOpen) return;
    const handlePointerDownCapture = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (
        slippageTriggerRef.current?.contains(target) ||
        slippageContentRef.current?.contains(target)
      ) {
        return;
      }
      setSlippageOpen(false);
    };
    document.addEventListener("pointerdown", handlePointerDownCapture, true);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDownCapture, true);
    };
  }, [slippageOpen]);

  useEffect(() => {
    if (!routePopoverOpen) return;
    const handlePointerDownCapture = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (
        routeTriggerRef.current?.contains(target) ||
        routeContentRef.current?.contains(target)
      ) {
        return;
      }
      setRoutePopoverOpen(false);
    };
    document.addEventListener("pointerdown", handlePointerDownCapture, true);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDownCapture, true);
    };
  }, [routePopoverOpen]);

  const [paperExecuting, setPaperExecuting] = useState(false);
  const [paperDangerConfirmScope, setPaperDangerConfirmScope] = useState<
    string | null
  >(null);
  const [prefillFlash, setPrefillFlash] = useState(false);
  const lastPrefillSeqRef = useRef<number>(0);

  useEffect(() => {
    if (
      !externalSwapAmount ||
      externalSwapAmount.seq === lastPrefillSeqRef.current
    ) {
      return;
    }
    lastPrefillSeqRef.current = externalSwapAmount.seq;
    const clamped = Math.min(
      1_000_000,
      Math.max(1, Math.round(externalSwapAmount.amountUsd))
    );
    let flashTimer: ReturnType<typeof setTimeout> | null = null;
    const timer = window.setTimeout(() => {
      setSwapAmountInput(String(clamped));
      setTradeSide("buy");
      setPrefillFlash(true);
      flashTimer = setTimeout(() => setPrefillFlash(false), 1200);
    }, 0);
    return () => {
      window.clearTimeout(timer);
      if (flashTimer) clearTimeout(flashTimer);
    };
  }, [externalSwapAmount]);

  const [jupiterQuoteState, setJupiterQuoteState] = useState<{
    key: string;
    amountRaw: string;
    slippageBps: number;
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
  const baseSymbol = poolDetail?.baseToken.symbol ?? pool?.baseSymbol ?? "TOKEN";
  const isBuySide = tradeSide === "buy";
  const quoteScopeKey = `${poolAddress}:${baseMint}:${tradeSide}`;
  const sellAmountInput =
    sellInputByMint.mint === baseMint ? sellInputByMint.value : "";
  const setSellAmountInput = (value: string) =>
    setSellInputByMint({ mint: baseMint, value });

  const liveTick = useLiveMintTick(baseMint || null, poolAddress || null);
  const activeLivePriceUsd =
    liveTick.priceUsd ?? poolDetail?.priceUsd ?? pool?.priceUsd ?? 0;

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

  const heldPaperEntries = useMemo(
    () =>
      Object.values(paperWallet.positions).map((pos) => ({
        mint: pos.mint,
        poolAddress: pos.poolAddress,
      })),
    [paperWallet.positions]
  );
  const livePaperTickPrices = useLiveMintPrices(heldPaperEntries);

  const livePricesByMint = useMemo(() => {
    const map: Record<string, number> = {};
    if (allPools) {
      for (const p of allPools) {
        if (p.baseMint && Number.isFinite(p.priceUsd) && p.priceUsd > 0 && !map[p.baseMint]) {
          map[p.baseMint] = p.priceUsd;
        }
      }
    }
    for (const [mint, price] of Object.entries(livePaperTickPrices)) {
      if (Number.isFinite(price) && price > 0) {
        map[mint] = price;
      }
    }
    if (baseMint && Number.isFinite(activeLivePriceUsd) && activeLivePriceUsd > 0) {
      map[baseMint] = activeLivePriceUsd;
    }
    return map;
  }, [allPools, livePaperTickPrices, baseMint, activeLivePriceUsd]);

  const paperStats = useMemo(
    () => computePaperPortfolioStats(paperWallet, livePricesByMint),
    [paperWallet, livePricesByMint]
  );
  const heldActivePosition = baseMint
    ? paperWallet.positions[baseMint] ?? null
    : null;

  // Real connected/watch-only wallet holdings for Buy/Sell balance hints
  const realUsdcBalance = useMemo(() => {
    if (!walletPortfolio) return null;
    const found = walletPortfolio.holdings.find((h) => h.mint === USDC_MINT);
    return found ? found.amount : 0;
  }, [walletPortfolio]);

  const realBaseHolding = useMemo(() => {
    if (!walletPortfolio || !baseMint) return null;
    const found = walletPortfolio.holdings.find((h) => h.mint === baseMint);
    if (found) return { amount: found.amount, decimals: found.decimals };
    if (baseMint === SOL_MINT) {
      return { amount: walletPortfolio.solBalance, decimals: 9 };
    }
    return { amount: 0, decimals: KNOWN_MINT_DECIMALS[baseMint] ?? 6 };
  }, [walletPortfolio, baseMint]);

  const resolvedBaseDecimals =
    heldActivePosition?.decimals ??
    realBaseHolding?.decimals ??
    solanaIntel?.onChain?.decimals ??
    KNOWN_MINT_DECIMALS[baseMint] ??
    6;

  const parsedBuyAmount = parsePositiveDecimal(swapAmountInput, 1_000_000);
  const parsedSellRawInput = parsePositiveDecimal(
    sellAmountInput,
    sellInputUnit === "usd" ? 1_000_000 : 1_000_000_000
  );
  const parsedSellAmount =
    sellInputUnit === "usd"
      ? activeLivePriceUsd > 0
        ? parsedSellRawInput / activeLivePriceUsd
        : 0
      : parsedSellRawInput;
  const activeInputAmountUi = isBuySide ? parsedBuyAmount : parsedSellAmount;
  const activeInputMint = isBuySide ? USDC_MINT : baseMint;
  const activeOutputMint = isBuySide ? baseMint : USDC_MINT;
  const activeInputDecimals = isBuySide ? 6 : resolvedBaseDecimals;
  const activeOutputDecimals = isBuySide ? resolvedBaseDecimals : 6;
  const activeAmountRaw =
    activeInputAmountUi > 0
      ? uiAmountToRawString(activeInputAmountUi, activeInputDecimals)
      : "0";

  const availableSellBalance =
    swapMode === "demo"
      ? (heldActivePosition?.amount ?? 0)
      : (realBaseHolding?.amount ?? null);

  const isDemoZeroSellBalance =
    swapMode === "demo" &&
    !isBuySide &&
    (!heldActivePosition || heldActivePosition.amount <= 0);
  const isDemoSellOverBalance =
    swapMode === "demo" &&
    !isBuySide &&
    Boolean(heldActivePosition) &&
    parsedSellAmount > (heldActivePosition?.amount ?? 0) + 1e-6;
  const isDemoBuyOverBalance =
    swapMode === "demo" &&
    isBuySide &&
    parsedBuyAmount > paperWallet.usdcBalance + 1e-4;
  const isRealBuyOverBalance =
    swapMode === "real" &&
    isBuySide &&
    realUsdcBalance !== null &&
    parsedBuyAmount > realUsdcBalance + 1e-4;
  const isRealSellOverBalance =
    swapMode === "real" &&
    !isBuySide &&
    realBaseHolding !== null &&
    parsedSellAmount > realBaseHolding.amount + 1e-6;
  const isBuyOverBalance = isDemoBuyOverBalance || isRealBuyOverBalance;
  const isSellOverBalance = isDemoSellOverBalance || isRealSellOverBalance;
  const effectiveBuyBalance =
    swapMode === "demo" ? paperWallet.usdcBalance : realUsdcBalance;

  const jupiterQuote =
    activeInputAmountUi > 0 && jupiterQuoteState?.key === quoteScopeKey
      ? jupiterQuoteState.quote
      : null;
  const quoteMatchesSlippage =
    jupiterQuoteState?.key === quoteScopeKey &&
    jupiterQuoteState.slippageBps === slippageBps;
  const quoteIsFreshForAmount =
    jupiterQuoteState?.key === quoteScopeKey &&
    jupiterQuoteState.amountRaw === activeAmountRaw;
  const isQuoteFetching = jupiterLoading && activeInputAmountUi > 0;
  const jupiterError =
    activeInputAmountUi > 0 && jupiterErrorState?.key === quoteScopeKey
      ? jupiterErrorState.message
      : null;
  const swapStatus =
    swapStatusState?.key === quoteScopeKey ? swapStatusState : null;

  const reserveUsd = poolDetail?.reserveUsd ?? pool?.reserveUsd ?? 500_000;
  const feeTierBps = poolDetail?.feeTierBps ?? pool?.feeTierBps ?? 25;
  const jupiterSwapUrl = baseMint
    ? isBuySide
      ? `https://jup.ag/swap/USDC-${baseMint}`
      : `https://jup.ag/swap/${baseMint}-USDC`
    : (poolDetail?.jupiterSwapUrl ?? pool?.jupiterSwapUrl ?? "https://jup.ag/");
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

  const effectiveRiskAmountUsd = isBuySide
    ? parsedBuyAmount > 0
      ? parsedBuyAmount
      : 200
    : parsedSellAmount > 0 && activeLivePriceUsd > 0
      ? parsedSellAmount * activeLivePriceUsd
      : 200;

  const simScopeKey = `${poolAddress}:${baseMint}:${tradeSide}:${activeAmountRaw}:${slippageBps}:${walletAddress ?? "public"}`;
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

  // Live 2-Way Jupiter Quote fetch (Buy: USDC -> Token, Sell: Token -> USDC)
  useEffect(() => {
    if (
      !open ||
      !baseMint ||
      baseMint === USDC_MINT ||
      activeInputAmountUi <= 0 ||
      activeAmountRaw === "0"
    ) {
      return;
    }
    const controller = new AbortController();
    const targetScope = quoteScopeKey;
    const targetAmountRaw = activeAmountRaw;
    const targetSlippageBps = slippageBps;

    const timer = setTimeout(() => {
      setJupiterLoading(true);
      setJupiterErrorState((prev) => (prev?.key === targetScope ? null : prev));
      const qs = new URLSearchParams({
        inputMint: activeInputMint,
        outputMint: activeOutputMint,
        amountRaw: targetAmountRaw,
        inputDecimals: String(activeInputDecimals),
        outputDecimals: String(activeOutputDecimals),
        slippageBps: String(targetSlippageBps),
        poolReserveUsd: String(Math.round(reserveUsd)),
        feeBps: String(feeTierBps),
      });

      fetch(`/api/jupiter-quote?${qs.toString()}`, { signal: controller.signal })
        .then(async (res) => {
          const data = (await res.json()) as JupiterQuotePayload;
          if (!res.ok || !data?.quote) {
            throw new Error(data?.error || `HTTP ${res.status}`);
          }
          setJupiterQuoteState({
            key: targetScope,
            amountRaw: targetAmountRaw,
            slippageBps: targetSlippageBps,
            quote: data.quote,
          });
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
    }, 240);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [
    open,
    baseMint,
    quoteScopeKey,
    activeInputAmountUi,
    activeInputMint,
    activeOutputMint,
    activeAmountRaw,
    activeInputDecimals,
    activeOutputDecimals,
    slippageBps,
    reserveUsd,
    feeTierBps,
    quoteRetryTick,
    t,
  ]);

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
      baseMint !== USDC_MINT &&
      activeInputAmountUi > 0 &&
      activeAmountRaw !== "0"
  );

  const canSimulateSwap = Boolean(
    baseMint &&
      baseMint !== USDC_MINT &&
      activeInputAmountUi > 0 &&
      activeAmountRaw !== "0"
  );

  const handleSimulateSwap = async () => {
    if (!canSimulateSwap) return;
    simAbortRef.current?.abort();
    const controller = new AbortController();
    simAbortRef.current = controller;
    const targetScope = simScopeKey;

    setSimLoadingKey(targetScope);
    setSimErrorState((prev) => (prev?.key === targetScope ? null : prev));

    try {
      const res = await fetch("/api/jupiter-simulate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          inputMint: activeInputMint,
          outputMint: activeOutputMint,
          amountRaw: activeAmountRaw,
          slippageBps,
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
    if (
      !walletAddress ||
      !walletProvider?.signAndSendTransaction ||
      !baseMint ||
      activeAmountRaw === "0"
    ) {
      return;
    }
    setSwapSigning(true);
    setSwapStatusState(null);
    const targetScope = quoteScopeKey;
    try {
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

      const versionedTx = VersionedTransaction.deserialize(txBytes);
      const signed = await walletProvider.signAndSendTransaction(versionedTx);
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
  const rawFdvUsd =
    coinOverview?.fdvUsd ?? poolDetail?.fdvUsd ?? pool?.fdvUsd ?? null;
  // Financial invariant: FDV can never be lower than circulating Market Cap
  const fdvUsd =
    rawFdvUsd !== null && marketCapUsd !== null
      ? Math.max(rawFdvUsd, marketCapUsd)
      : rawFdvUsd;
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
  const liveVolume24hUsd = vol24h > 0 ? vol24h : null;
  const liveTxns24h = poolDetail?.transactions?.h24
    ? poolDetail.transactions.h24.buys + poolDetail.transactions.h24.sells
    : pool && (pool.buys24h > 0 || pool.sells24h > 0)
      ? pool.buys24h + pool.sells24h
      : null;
  const liveJupiterImpactPct =
    typeof jupiterQuote?.priceImpactPct === "number"
      ? jupiterQuote.priceImpactPct
      : null;

  // Unified 6-criteria Checklist Pre-Trade Verdict (0 LLM calls — single source of truth, zero /100 scoring)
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
        volume24hUsd: liveVolume24hUsd,
        txns24h: liveTxns24h,
        jupiterImpactPct: liveJupiterImpactPct,
        isHoneypot: cgSafety?.isHoneypot ?? null,
        tradeAmountUsd: effectiveRiskAmountUsd,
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
      liveVolume24hUsd,
      liveTxns24h,
      liveJupiterImpactPct,
      cgSafety?.isHoneypot,
      effectiveRiskAmountUsd,
    ]
  );

  const verdictTier = verdict.level;
  const unsafeChecks = verdict.checks.filter((c) => c.status !== "pass");
  const unsafeFailCount = unsafeChecks.filter((c) => c.status === "fail").length;
  const unsafeWarnCount = unsafeChecks.filter((c) => c.status === "warn").length;
  const hasRiskWarnings = unsafeChecks.length > 0;
  const maxLossUsd = Math.round(verdict.maxLossUsd);
  const dangerConfirmKey = `${baseMint}:${swapAmountInput}`;
  const awaitingDangerConfirm =
    swapMode === "demo" &&
    isBuySide &&
    verdictTier === "danger" &&
    paperDangerConfirmScope === dangerConfirmKey;

  const handleResetPaperWallet = () => {
    resetPaperWalletState();
    setSellInputByMint({ mint: "", value: "" });
    setPaperDangerConfirmScope(null);
    setSwapAmountInput("200");
    toast.success(
      t(
        "Đã đặt lại số dư Demo về $1,000",
        "Demo balance reset to $1,000"
      )
    );
  };

  const handleExecutePaperTrade = async (bypassDangerGate = false) => {
    if (!baseMint || baseMint === USDC_MINT) {
      toast.error(
        t(
          "Chọn token khác USDC để giao dịch Demo",
          "Select a non-USDC token for Demo trading"
        )
      );
      return;
    }

    if (isBuySide) {
      if (parsedBuyAmount <= 0) {
        toast.error(
          t("Nhập số tiền USDC hợp lệ lớn hơn 0", "Enter a valid USDC amount above 0")
        );
        return;
      }
      if (parsedBuyAmount > paperWallet.usdcBalance + 1e-4) {
        toast.error(
          t(
            `Số dư USDC Demo không đủ ($${paperWallet.usdcBalance.toFixed(2)} khả dụng)`,
            `Insufficient Demo USDC ($${paperWallet.usdcBalance.toFixed(2)} available)`
          )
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
            `Bạn chưa nắm giữ ${baseSymbol} trong Ví Demo`,
            `No ${baseSymbol} position held in Demo Wallet`
          )
        );
        return;
      }
      if (parsedSellAmount <= 0 || parsedSellAmount > heldActivePosition.amount + 1e-6) {
        toast.error(
          t(
            `Nhập số lượng bán hợp lệ (tối đa ${heldActivePosition.amount.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${baseSymbol})`,
            `Enter a valid sell quantity (max ${heldActivePosition.amount.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${baseSymbol})`
          )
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
          t("Số lượng giao dịch quá nhỏ", "Order amount is too small")
        );
      }

      const res = await fetch("/api/jupiter-simulate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          inputMint: activeInputMint,
          outputMint: activeOutputMint,
          amountRaw,
          slippageBps,
        }),
      });
      const data = (await res.json()) as Partial<JupiterSimulateResponse> & {
        error?: string;
      };

      if (!res.ok) {
        throw new Error(data.error || `Simulation returned HTTP ${res.status}`);
      }

      const receipt: JupiterSimulateResponse = {
        ok: Boolean(data.ok),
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
        simulatedSigner: data.simulatedSigner ?? "",
        rpcEndpointLabel: data.rpcEndpointLabel ?? "solana-rpc",
        latencyMs: typeof data.latencyMs === "number" ? data.latencyMs : 0,
      };
      setSimResultState({ key: targetScope, data: receipt });

      const acceptedByMainnet =
        Boolean(receipt.outAmount && /^\d+$/.test(receipt.outAmount) && Number(receipt.outAmount) > 0) &&
        (receipt.ok ||
          (receipt.simulationMode === "public-dry-run" &&
            receipt.slot !== null));

      if (!acceptedByMainnet || !receipt.outAmount) {
        throw new Error(
          receipt.errSummary ||
            t(
              "Mô phỏng Solana Mainnet không xác nhận được tuyến hoán đổi",
              "Solana Mainnet simulation did not verify a valid swap route"
            )
        );
      }

      const slotText =
        receipt.slot !== null
          ? `Slot #${receipt.slot.toLocaleString("en-US")}`
          : "Mainnet";
      const cuText =
        receipt.unitsConsumed !== null
          ? `${receipt.unitsConsumed.toLocaleString("en-US")} CU`
          : "RPC";

      if (isBuySide) {
        const tokenReceived = rawAmountToUi(receipt.outAmount, tokenDecimals);
        const exec = executePaperBuy(paperWallet, {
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
        toast.success(
          t(
            `Đã mua ${exec.trade.outAmountUi.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${baseSymbol}`,
            `Bought ${exec.trade.outAmountUi.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${baseSymbol}`
          ),
          {
            description: `$${exec.trade.inAmountUi.toLocaleString("en-US", { maximumFractionDigits: 2 })} USDC · ${slotText}`,
          }
        );
      } else {
        const usdcReceived = rawAmountToUi(receipt.outAmount, 6);
        const exec = executePaperSell(paperWallet, {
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
        setSellInputByMint({ mint: baseMint, value: "" });
        const pnlStr =
          typeof exec.trade.realizedPnlUsd === "number"
            ? ` · PnL ${formatSignedUsd(exec.trade.realizedPnlUsd)}`
            : "";
        toast.success(
          t(
            `Đã bán ${baseSymbol} · +$${exec.trade.outAmountUi.toLocaleString("en-US", { maximumFractionDigits: 2 })} USDC`,
            `Sold ${baseSymbol} · +$${exec.trade.outAmountUi.toLocaleString("en-US", { maximumFractionDigits: 2 })} USDC`
          ),
          {
            description: `${slotText}${pnlStr}`,
          }
        );
      }
      void cuText;
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : t("Lỗi thực thi lệnh Demo", "Paper trade execution failed");
      setSimErrorState({ key: targetScope, message: msg });
      toast.error(t("Lệnh Demo thất bại", "Paper trade failed"), {
        description: msg,
      });
    } finally {
      setPaperExecuting(false);
    }
  };

  const effectiveUpdatedAt =
    updatedAt ?? (intelQuery.dataUpdatedAt || lastFetchedAt || null);
  const formattedCreatedDate = formatUtcShortDate(poolCreatedAt, locale);
  const routeLabelText = (() => {
    const plan = jupiterQuote?.routePlan;
    if (plan && plan.length > 0) {
      const labels = plan.map((h) => h.dexLabel.trim()).filter(Boolean);
      const unique = Array.from(new Set(labels));
      if (unique.length === 1 && labels.length > 1) {
        return `${unique[0]} (${labels.length} hops)`;
      }
      return unique.slice(0, 2).join(" → ");
    }
    return poolDetail?.dexName ?? pool?.dexName ?? t("Trực tiếp", "Direct");
  })();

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
        label: "Jupiter Swap",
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

  const isHighRisk = verdictTier === "danger" || unsafeFailCount > 0;
  const riskBadgeClass = isHighRisk
    ? "border-down/35 bg-down/15 text-down"
    : "border-amber-400/35 bg-amber-400/15 text-amber-300";
  const riskCardClass = isHighRisk
    ? "border-down/35 bg-down/[0.04]"
    : "border-amber-400/35 bg-amber-400/[0.04]";
  const riskLabel = isHighRisk
    ? t("NGUY HIỂM", "HIGH RISK")
    : t("CẨN TRỌNG", "CAUTION");

  const slippageLabel = formatSlippageBpsLabel(slippageBps);
  const isHighSlippage = slippageBps >= 500;
  const isLowSlippage = slippageBps < 10;
  const effectiveQuoteRateUsd = computeQuoteRateUsd({
    side: tradeSide,
    inAmountUi: activeInputAmountUi,
    outAmountUi: quoteIsFreshForAmount ? jupiterQuote?.outAmountUi : null,
    fallbackSpotPriceUsd: activeLivePriceUsd,
  });
  const minReceivedUi = computeMinReceivedUi(
    quoteIsFreshForAmount ? jupiterQuote?.outAmountUi : null,
    slippageBps,
    quoteMatchesSlippage && quoteIsFreshForAmount
      ? jupiterQuote?.minOutAmountUi
      : undefined
  );

  const activePriorityTierMeta =
    PRIORITY_FEE_TIERS.find((tier) => tier.id === priorityFeeTier) ??
    PRIORITY_FEE_TIERS[0];

  const handleToggleSellUnit = () => {
    const nextUnit: "token" | "usd" = sellInputUnit === "token" ? "usd" : "token";
    setSellInputUnit(nextUnit);
    if (sellAmountInput && activeLivePriceUsd > 0) {
      if (nextUnit === "usd") {
        const tokenQty = parsePositiveDecimal(sellAmountInput, 1_000_000_000);
        if (tokenQty > 0) {
          setSellAmountInput(formatEditableQuantity(tokenQty * activeLivePriceUsd, 2));
        }
      } else {
        const usdVal = parsePositiveDecimal(sellAmountInput, 1_000_000);
        if (usdVal > 0) {
          setSellAmountInput(
            formatEditableQuantity(
              usdVal / activeLivePriceUsd,
              Math.min(6, resolvedBaseDecimals)
            )
          );
        }
      }
    }
  };

  const stopEventPropagation = (e: React.SyntheticEvent) => {
    e.stopPropagation();
  };

  return (
    <aside
      aria-label={t(
        "Hoán đổi Jupiter và cảnh báo rủi ro",
        "Jupiter Swap and risk warnings"
      )}
      className={`@container ${open ? "flex" : "hidden"} h-full ${
        className ?? "w-[348px]"
      } max-w-full shrink-0 flex-col overflow-hidden bg-surface-1`}
    >
      {/* Full-bleed 36px Header Bar — aligns pixel-for-pixel with Dockview tab strip & AI sidebar */}
      <div className="flex h-9 shrink-0 items-center justify-between gap-1.5 border-b border-border bg-surface-0/80 px-2.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <Route className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
          <span className="truncate text-xs font-semibold tracking-tight text-zinc-100">
            <span className="hidden @[315px]:inline">
              {t("Hoán đổi Jupiter", "Jupiter Swap")}
            </span>
            <span className="@[315px]:hidden">{t("Hoán đổi", "Swap")}</span>
          </span>
          {(isQuoteFetching || detailLoading || intelLoading) && (
            <Loader2
              className="h-3 w-3 shrink-0 animate-spin text-accent"
              aria-hidden="true"
            />
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {/* DEX Swap Settings Popover (Slippage + Priority Fee + Jito MEV) */}
          <Popover.Root open={slippageOpen} onOpenChange={setSlippageOpen}>
            <Popover.Trigger asChild>
              <button
                ref={slippageTriggerRef}
                type="button"
                data-testid="swap-slippage-btn"
                aria-label={t(
                  `Cài đặt giao dịch: trượt giá ${slippageLabel}, phí ưu tiên ${activePriorityTierMeta.labelVi}${jitoMev ? ", bảo vệ MEV" : ""}`,
                  `Swap settings: slippage ${slippageLabel}, priority fee ${activePriorityTierMeta.labelEn}${jitoMev ? ", Jito MEV on" : ""}`
                )}
                title={t(
                  "Chỉnh trượt giá, phí ưu tiên & bảo vệ MEV",
                  "Configure slippage, priority fee & Jito MEV"
                )}
                onClick={stopEventPropagation}
                onPointerDown={stopEventPropagation}
                className={`nodrag nopan inline-flex h-6 items-center gap-1 rounded-[var(--radius-control)] border px-1.5 font-mono text-[11px] font-medium tabular-nums transition-colors ${
                  isHighSlippage
                    ? "border-amber-400/50 bg-amber-400/15 text-amber-300 hover:border-amber-400"
                    : slippageOpen
                      ? "border-accent bg-accent/15 text-accent"
                      : "border-border bg-surface-2 text-zinc-300 hover:border-border-focus hover:bg-surface-3 hover:text-zinc-100"
                }`}
              >
                <Settings2 className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span>{slippageLabel}</span>
                {priorityFeeTier !== "auto" && (
                  <Zap
                    className="h-2.5 w-2.5 shrink-0 text-amber-300"
                    aria-hidden="true"
                  />
                )}
                {jitoMev && (
                  <ShieldCheck
                    className="h-3 w-3 shrink-0 text-up"
                    aria-hidden="true"
                  />
                )}
              </button>
            </Popover.Trigger>

            <Popover.Portal>
              <Popover.Content
                ref={slippageContentRef}
                side="bottom"
                align="end"
                sideOffset={6}
                collisionPadding={12}
                onClick={stopEventPropagation}
                onPointerDown={stopEventPropagation}
                data-testid="swap-slippage-popover"
                className="nodrag nopan z-[120] w-72 rounded-[var(--radius-panel)] border border-[var(--border)] bg-[var(--surface-2)] p-3 text-xs text-zinc-200 shadow-2xl"
              >
                <div className="flex items-center justify-between gap-2 border-b border-[var(--border)] pb-2">
                  <span className="text-xs font-semibold text-zinc-100">
                    {t("Trượt giá tối đa", "Max Slippage")}
                  </span>
                  <span className="rounded bg-accent/15 px-1.5 py-0.5 font-mono text-[11px] font-semibold tabular-nums text-accent">
                    {slippageLabel}
                  </span>
                </div>

                <div className="mt-2.5 grid grid-cols-4 gap-1">
                  {SLIPPAGE_PRESETS_BPS.map((presetBps) => {
                    const active = slippageBps === presetBps && !customSlippageInput;
                    return (
                      <button
                        key={presetBps}
                        type="button"
                        data-testid={`slippage-preset-${presetBps}`}
                        onClick={() => {
                          setSlippageBps(presetBps);
                          setCustomSlippageInput("");
                          persistSwapSettings(presetBps, priorityFeeTier, jitoMev);
                        }}
                        className={`nodrag nopan rounded-[var(--radius-control)] border py-1 font-mono text-[11px] tabular-nums transition-colors ${
                          active
                            ? "border-accent/60 bg-accent/20 font-semibold text-accent"
                            : "border-border bg-surface-1 text-zinc-300 hover:border-zinc-500 hover:bg-surface-3 hover:text-white"
                        }`}
                      >
                        {formatSlippageBpsLabel(presetBps)}
                      </button>
                    );
                  })}
                </div>

                <div className="mt-2.5">
                  <label
                    htmlFor="daneon-custom-slippage"
                    className="block text-[11px] text-zinc-400"
                  >
                    {t("Tự nhập (0.05% – 50%)", "Custom (0.05% – 50%)")}
                  </label>
                  <div className="mt-1 flex items-center gap-1.5 rounded-[var(--radius-control)] border border-zinc-700/85 bg-surface-0 px-2 py-1.5 transition-colors hover:border-zinc-500 focus-within:border-accent focus-within:ring-1 focus-within:ring-accent/30">
                    <input
                      id="daneon-custom-slippage"
                      type="text"
                      inputMode="decimal"
                      autoComplete="off"
                      spellCheck={false}
                      data-testid="slippage-custom-input"
                      value={customSlippageInput}
                      placeholder={String(slippageBps / 100)}
                      onChange={(e) => {
                        const clean = sanitizeDecimalInput(e.target.value);
                        setCustomSlippageInput(clean);
                        const pct = parsePositiveDecimal(clean, 50);
                        if (pct > 0) {
                          const nextBps = Math.min(
                            MAX_SLIPPAGE_BPS,
                            Math.max(MIN_SLIPPAGE_BPS, Math.round(pct * 100))
                          );
                          setSlippageBps(nextBps);
                          persistSwapSettings(nextBps, priorityFeeTier, jitoMev);
                        }
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") setSlippageOpen(false);
                      }}
                      className="nodrag nopan min-w-0 flex-1 bg-transparent font-mono text-xs font-semibold tabular-nums text-white placeholder:text-zinc-500 outline-none focus:outline-none focus-visible:outline-none"
                    />
                    <span className="select-none font-mono text-[11px] text-zinc-400">
                      %
                    </span>
                  </div>
                </div>

                {isLowSlippage && (
                  <p className="mt-2 rounded border border-amber-400/25 bg-amber-400/10 px-2 py-1 text-[11px] leading-snug text-amber-200">
                    {t(
                      "Mức trượt giá rất thấp (<0.1%) — giao dịch dễ bị hủy khi thị trường biến động.",
                      "Very low slippage (<0.1%) — transaction may revert on volatility."
                    )}
                  </p>
                )}

                {isHighSlippage && (
                  <p className="mt-2 rounded border border-down/35 bg-down/10 px-2 py-1 text-[11px] leading-snug text-red-200">
                    {t(
                      "Trượt giá cao (≥5%) — dễ bị kẹp giá (MEV / sandwich).",
                      "High slippage (≥5%) — vulnerable to MEV / sandwich attacks."
                    )}
                  </p>
                )}

                {/* Solana Priority Fee Tier */}
                <div className="mt-3 border-t border-[var(--border)] pt-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-zinc-200">
                      <Zap className="h-3 w-3 text-amber-300" aria-hidden="true" />
                      {t("Phí ưu tiên Solana", "Solana Priority Fee")}
                    </span>
                    <span className="font-mono text-[10px] text-zinc-400">
                      {activePriorityTierMeta.estSol}
                    </span>
                  </div>
                  <div
                    data-testid="swap-priority-fee-group"
                    className="mt-1.5 grid grid-cols-3 gap-1"
                  >
                    {PRIORITY_FEE_TIERS.map((tier) => {
                      const active = priorityFeeTier === tier.id;
                      return (
                        <button
                          key={tier.id}
                          type="button"
                          data-testid={`priority-tier-${tier.id}`}
                          aria-pressed={active}
                          onClick={() => {
                            setPriorityFeeTier(tier.id);
                            persistSwapSettings(slippageBps, tier.id, jitoMev);
                          }}
                          className={`nodrag nopan rounded-[var(--radius-control)] border px-1.5 py-1 text-[11px] font-medium transition-colors ${
                            active
                              ? "border-accent/60 bg-accent/20 text-accent"
                              : "border-border bg-surface-1 text-zinc-300 hover:border-zinc-500 hover:bg-surface-3 hover:text-white"
                          }`}
                        >
                          {isVi ? tier.labelVi : tier.labelEn}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Jito MEV Protection Toggle */}
                <div className="mt-2.5 flex items-center justify-between gap-2 rounded-[var(--radius-control)] border border-border bg-surface-1 px-2.5 py-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1 text-[11px] font-semibold text-zinc-100">
                      <ShieldCheck
                        className={`h-3.5 w-3.5 shrink-0 ${
                          jitoMev ? "text-up" : "text-zinc-500"
                        }`}
                        aria-hidden="true"
                      />
                      <span>{t("Chống MEV (Jito)", "Jito MEV Protection")}</span>
                    </div>
                    <p className="mt-0.5 text-[10px] leading-snug text-zinc-400">
                      {t(
                        "Ưu tiên tuyến Jito tip giảm nguy cơ kẹp giá",
                        "Route with Jito tip to reduce sandwich attacks"
                      )}
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={jitoMev}
                    data-testid="swap-jito-mev-toggle"
                    onClick={() => {
                      const next = !jitoMev;
                      setJitoMev(next);
                      persistSwapSettings(slippageBps, priorityFeeTier, next);
                    }}
                    className={`nodrag nopan relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors ${
                      jitoMev
                        ? "border-up/60 bg-up/25"
                        : "border-border bg-surface-0"
                    }`}
                  >
                    <span
                      className={`inline-block h-3.5 w-3.5 rounded-full transition-transform ${
                        jitoMev
                          ? "translate-x-4 bg-up"
                          : "translate-x-0.5 bg-zinc-500"
                      }`}
                    />
                  </button>
                </div>

                <p className="mt-2 text-[10px] leading-snug text-zinc-500">
                  {t(
                    "Tự động lưu cho phiên sau và áp dụng đồng bộ trên Jupiter Swap.",
                    "Saved automatically across reloads and applied to Jupiter Swap."
                  )}
                </p>
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>

          {swapMode === "demo" && (
            <span
              data-testid="swap-demo-tag"
              className="rounded-[var(--radius-control)] border border-accent/30 bg-accent/10 px-1.5 py-0.5 font-mono text-[11px] font-medium leading-none text-accent"
            >
              Demo
            </span>
          )}
          <ProvenancePopover
            sources={provenanceSources}
            updatedAt={effectiveUpdatedAt}
            isStale={isStale}
          />
        </div>
      </div>

      {/* Scrollable Body — flat, unboxed terminal density */}
      <div className="daneon-scroll min-h-0 flex-1 space-y-2.5 overflow-y-auto p-2.5">
        {error && (
          <PanelState
            status="error"
            compact
            description={error}
            updatedAt={effectiveUpdatedAt}
            onRetry={onRetry}
          />
        )}

        {/* RISK GUARD ALERT — rendered ONLY when unsafe or warning conditions are detected */}
        {hasRiskWarnings && (
          <section
            data-testid="pretrade-verdict-card"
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
                  ) : (
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  )}
                  <span>{riskLabel}</span>
                </span>
                <span
                  data-testid="pretrade-verdict-summary"
                  className={`truncate text-xs font-medium ${
                    isHighRisk ? "text-down" : "text-amber-300"
                  }`}
                >
                  {formatPreTradeVerdictSummary(verdict, isVi)}
                </span>
              </div>
            </div>

          {/* Collapsible Unsafe Conditions Summary (ONLY fail/warn checks) */}
          <details
            data-testid="verdict-criteria-toggle"
            className="daneon-disclosure nodrag nopan mt-2.5 rounded-[var(--radius-control)] border border-border bg-surface-1 px-2 py-1.5"
          >
            <summary className="text-[11px] font-medium text-zinc-200 hover:text-white">
              <span className="inline-flex flex-wrap items-center gap-1.5">
                {unsafeFailCount > 0 && (
                  <span className="font-semibold text-down">
                    ✗{" "}
                    {t(
                      `${unsafeFailCount} rủi ro không an toàn`,
                      `${unsafeFailCount} unsafe condition${unsafeFailCount > 1 ? "s" : ""}`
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
                      `${unsafeWarnCount} warning${unsafeWarnCount > 1 ? "s" : ""}`
                    )}
                  </span>
                )}
              </span>
            </summary>

            <div className="mt-2 space-y-1.5 border-t border-border pt-2 text-[11px]">
              {unsafeChecks.map((check) => {
                const isWarn = check.status === "warn";
                const glyph = isWarn ? "⚠" : "✗";
                const toneClass = isWarn ? "text-amber-300" : "text-down";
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
                      <div className={`text-[11px] ${toneClass}`}>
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
            <UiTooltip
              content={t(
                `Ước tính mức lỗ nếu giá giảm 20% với lệnh $${Math.round(effectiveRiskAmountUsd).toLocaleString("en-US")}`,
                `Estimated loss if price drops 20% on a $${Math.round(effectiveRiskAmountUsd).toLocaleString("en-US")} order`
              )}
              side="top"
            >
              <div className="cursor-help rounded-[var(--radius-control)] border border-border bg-surface-1 px-2 py-1.5">
                <div className="font-sans text-[11px] text-zinc-400">
                  {t("Nếu giảm 20%", "On -20% drop")}
                </div>
                <div className="mt-0.5 text-sm font-semibold text-down">
                  -${maxLossUsd.toLocaleString("en-US")}
                </div>
              </div>
            </UiTooltip>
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
      )}

      {/* SWAP FORM (CHẾ ĐỘ DEMO / VÍ THẬT) — clean exchange-grade 2-way DEX swap */}
      <section className="space-y-2">
        {/* Unified 2-Way Buy / Sell Tabs in BOTH Demo & Real Wallet Modes */}
        <div className="nodrag nopan grid grid-cols-2 gap-1 rounded-[var(--radius-control)] border border-border bg-surface-0 p-0.5 text-xs font-semibold">
          <button
            type="button"
            data-testid="paper-side-buy"
            aria-pressed={isBuySide}
            onClick={() => {
              setTradeSide("buy");
              setPaperDangerConfirmScope(null);
            }}
            className={`rounded py-1 transition-colors ${
              isBuySide
                ? "bg-up/15 text-up"
                : "text-zinc-400 hover:text-zinc-100"
            }`}
          >
            {t("Mua", "Buy")}
          </button>
          <button
            type="button"
            data-testid="paper-side-sell"
            aria-pressed={!isBuySide}
            onClick={() => {
              setTradeSide("sell");
              setPaperDangerConfirmScope(null);
            }}
            className={`rounded py-1 transition-colors ${
              !isBuySide
                ? "bg-down/15 text-down"
                : "text-zinc-400 hover:text-zinc-100"
            }`}
          >
            {t("Bán", "Sell")}
          </button>
        </div>

        {/* Amount Input Card: Unmistakably Editable Input Box for BOTH Buy (USDC) & Sell (Token / USD) */}
        {!isBuySide ? (
          <div
            className={`rounded-[var(--radius-control)] border bg-surface-2/60 p-2.5 transition-colors ${
              isSellOverBalance ? "border-amber-400/60" : "border-border"
            }`}
          >
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <span className="font-mono font-medium text-zinc-400">
                {sellInputUnit === "usd"
                  ? t(`BÁN (${baseSymbol} · USD)`, `SELL (${baseSymbol} · USD)`)
                  : t(`BÁN (${baseSymbol})`, `SELL (${baseSymbol})`)}
              </span>
              {availableSellBalance !== null ? (
                <button
                  type="button"
                  disabled={availableSellBalance <= 0}
                  onClick={() => {
                    if (availableSellBalance <= 0) return;
                    setSellInputUnit("token");
                    setSellAmountInput(
                      formatEditableQuantity(
                        availableSellBalance,
                        Math.min(6, resolvedBaseDecimals)
                      )
                    );
                  }}
                  title={t("Nhấn để điền tối đa", "Click to fill max balance")}
                  className="nodrag nopan font-mono tabular-nums text-zinc-400 transition-colors hover:text-accent disabled:cursor-default disabled:hover:text-zinc-400"
                >
                  {t("Đang giữ:", "Held:")}{" "}
                  <span className="font-medium text-zinc-200">
                    {availableSellBalance.toLocaleString("en-US", {
                      maximumFractionDigits: 4,
                    })}{" "}
                    {baseSymbol}
                  </span>
                </button>
              ) : (
                <span className="font-mono text-[11px] text-zinc-500">
                  {t("Báo giá bán trực tiếp", "Live sell quote")}
                </span>
              )}
            </div>

            <div
              className={`mt-1.5 flex items-center gap-2 rounded-[var(--radius-control)] border bg-surface-0 px-2.5 py-2 transition-colors ${
                isSellOverBalance
                  ? "border-amber-400/75 ring-1 ring-amber-400/25"
                  : "border-zinc-700/85 hover:border-zinc-500/80 focus-within:border-accent focus-within:ring-1 focus-within:ring-accent/30"
              }`}
            >
              {sellInputUnit === "usd" && (
                <span
                  className="select-none font-mono text-sm font-semibold text-zinc-400"
                  aria-hidden="true"
                >
                  $
                </span>
              )}
              <input
                type="text"
                inputMode="decimal"
                autoComplete="off"
                spellCheck={false}
                data-testid="swap-sell-input"
                aria-invalid={isSellOverBalance || undefined}
                aria-describedby={
                  isSellOverBalance ? "swap-sell-balance-error" : undefined
                }
                value={sellAmountInput}
                onChange={(e) => setSellAmountInput(sanitizeDecimalInput(e.target.value))}
                aria-label={
                  sellInputUnit === "usd"
                    ? t(`Giá trị USD của ${baseSymbol} muốn bán`, `USD value of ${baseSymbol} to sell`)
                    : t(`Số lượng ${baseSymbol} muốn bán`, `${baseSymbol} sell amount`)
                }
                placeholder="0.00"
                className="nodrag nopan min-w-0 flex-1 bg-transparent font-mono text-[15px] font-semibold tabular-nums text-white placeholder:text-zinc-600 outline-none focus:outline-none focus-visible:outline-none"
              />
              <button
                type="button"
                data-testid="sell-unit-toggle"
                disabled={activeLivePriceUsd <= 0}
                onClick={handleToggleSellUnit}
                title={t(
                  `Chuyển đơn vị nhập giữa ${baseSymbol} và USD`,
                  `Toggle input unit between ${baseSymbol} and USD`
                )}
                className="nodrag nopan inline-flex shrink-0 items-center gap-1 rounded border border-border/80 bg-surface-2 px-1.5 py-0.5 font-mono text-[11px] font-medium text-zinc-200 transition-colors hover:border-accent/60 hover:bg-surface-3 hover:text-accent disabled:opacity-50"
              >
                <span>{sellInputUnit === "usd" ? "USD" : baseSymbol}</span>
                <ArrowLeftRight className="h-2.5 w-2.5 text-zinc-400" aria-hidden="true" />
              </button>
            </div>

            {parsedSellAmount > 0 && activeLivePriceUsd > 0 && (
              <div
                data-testid="sell-unit-conversion"
                className="mt-1 flex items-center justify-between font-mono text-[10px] tabular-nums text-zinc-500"
              >
                <span>
                  {sellInputUnit === "usd"
                    ? `≈ ${formatEditableQuantity(parsedSellAmount, Math.min(6, resolvedBaseDecimals))} ${baseSymbol}`
                    : `≈ $${(parsedSellAmount * activeLivePriceUsd).toLocaleString("en-US", {
                        minimumFractionDigits: 2,
                        maximumFractionDigits: 2,
                      })}`}
                </span>
                <span>
                  1 {baseSymbol} = {formatTokenPrice(activeLivePriceUsd)}
                </span>
              </div>
            )}

            <div className="mt-2 grid grid-cols-4 gap-1">
              {SELL_PCT_PRESETS.map((pct) => {
                const canUsePct = availableSellBalance !== null && availableSellBalance > 0;
                const targetQty = canUsePct
                  ? pct === 100
                    ? availableSellBalance
                    : Number(
                        ((availableSellBalance * pct) / 100).toFixed(
                          Math.min(6, resolvedBaseDecimals)
                        )
                      )
                  : 0;
                const active =
                  canUsePct &&
                  parsedSellAmount > 0 &&
                  Math.abs(parsedSellAmount - targetQty) <=
                    Math.max(1e-6, targetQty * 1e-3);

                return (
                  <button
                    key={pct}
                    type="button"
                    data-testid={`sell-pct-${pct}`}
                    disabled={!canUsePct}
                    onClick={() => {
                      if (!canUsePct) return;
                      if (pct === 100 || sellInputUnit === "token" || activeLivePriceUsd <= 0) {
                        if (pct === 100) setSellInputUnit("token");
                        setSellAmountInput(
                          formatEditableQuantity(
                            targetQty,
                            Math.min(6, resolvedBaseDecimals)
                          )
                        );
                      } else {
                        setSellAmountInput(
                          formatEditableQuantity(targetQty * activeLivePriceUsd, 2)
                        );
                      }
                    }}
                    className={`nodrag nopan rounded-[var(--radius-control)] border py-1 font-mono text-[11px] tabular-nums transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                      active
                        ? "border-down/50 bg-down/15 font-semibold text-down"
                        : "border-border/70 bg-surface-1 text-zinc-300 hover:bg-surface-3 hover:text-zinc-100"
                    }`}
                  >
                    {pct === 100 ? "Max" : `${pct}%`}
                  </button>
                );
              })}
            </div>
          </div>
        ) : (
          <div
            className={`rounded-[var(--radius-control)] border bg-surface-2/60 p-2.5 transition-all ${
              isBuyOverBalance
                ? "border-amber-400/60"
                : prefillFlash
                  ? "border-accent ring-1 ring-accent/50"
                  : "border-border"
            }`}
          >
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <span className="font-mono font-medium text-zinc-400">
                {t("TRẢ (USDC)", "PAY (USDC)")}
              </span>
              {swapMode === "demo" ? (
                <button
                  type="button"
                  onClick={() => {
                    const maxUsdc = Math.floor(paperWallet.usdcBalance * 100) / 100;
                    if (maxUsdc <= 0) return;
                    setSwapAmountInput(formatEditableQuantity(maxUsdc, 2));
                    setPaperDangerConfirmScope(null);
                  }}
                  title={t("Nhấn để điền tối đa số dư USDC", "Click to fill max USDC")}
                  className="nodrag nopan font-mono tabular-nums text-zinc-400 transition-colors hover:text-accent"
                >
                  {t("Số dư:", "Bal:")}{" "}
                  <span className="font-medium text-zinc-200">
                    $
                    {paperWallet.usdcBalance.toLocaleString("en-US", {
                      maximumFractionDigits: 2,
                    })}{" "}
                    USDC
                  </span>
                </button>
              ) : realUsdcBalance !== null ? (
                <button
                  type="button"
                  disabled={realUsdcBalance <= 0}
                  onClick={() => {
                    const maxUsdc = Math.floor(realUsdcBalance * 100) / 100;
                    if (maxUsdc <= 0) return;
                    setSwapAmountInput(formatEditableQuantity(maxUsdc, 2));
                  }}
                  className="nodrag nopan font-mono tabular-nums text-zinc-400 transition-colors hover:text-accent disabled:cursor-default disabled:hover:text-zinc-400"
                >
                  {t("Số dư:", "Bal:")}{" "}
                  <span className="font-medium text-zinc-200">
                    $
                    {realUsdcBalance.toLocaleString("en-US", {
                      maximumFractionDigits: 2,
                    })}{" "}
                    USDC
                  </span>
                </button>
              ) : null}
            </div>

            <div
              className={`mt-1.5 flex items-center gap-2 rounded-[var(--radius-control)] border bg-surface-0 px-2.5 py-2 transition-colors ${
                isBuyOverBalance
                  ? "border-amber-400/75 ring-1 ring-amber-400/25"
                  : "border-zinc-700/85 hover:border-zinc-500/80 focus-within:border-accent focus-within:ring-1 focus-within:ring-accent/30"
              }`}
            >
              <span
                className="select-none font-mono text-sm font-semibold text-zinc-400"
                aria-hidden="true"
              >
                $
              </span>
              <input
                type="text"
                inputMode="decimal"
                autoComplete="off"
                spellCheck={false}
                data-testid="swap-buy-input"
                aria-invalid={isBuyOverBalance || undefined}
                aria-describedby={
                  isBuyOverBalance ? "swap-buy-balance-error" : undefined
                }
                value={swapAmountInput}
                onChange={(e) => {
                  setSwapAmountInput(sanitizeDecimalInput(e.target.value));
                  setPaperDangerConfirmScope(null);
                }}
                aria-label={t("Số tiền hoán đổi (USD)", "Swap amount in USD")}
                placeholder="0.00"
                className="nodrag nopan min-w-0 flex-1 bg-transparent font-mono text-[15px] font-semibold tabular-nums text-white placeholder:text-zinc-600 outline-none focus:outline-none focus-visible:outline-none"
              />
              <span className="shrink-0 rounded bg-surface-2 px-1.5 py-0.5 font-mono text-[11px] font-medium text-zinc-300">
                USDC
              </span>
            </div>

            <div className="mt-2 grid grid-cols-4 gap-1">
              {swapMode === "demo" ? (
                <>
                  {PAPER_BUY_PRESETS.map((amt) => {
                    const active = Math.abs(parsedBuyAmount - amt) < 1e-6;
                    return (
                      <button
                        key={amt}
                        type="button"
                        onClick={() => {
                          setSwapAmountInput(String(amt));
                          setPaperDangerConfirmScope(null);
                        }}
                        className={`nodrag nopan rounded-[var(--radius-control)] border py-1 font-mono text-[11px] tabular-nums transition-colors ${
                          active
                            ? "border-accent/40 bg-accent/15 font-semibold text-accent"
                            : "border-border/70 bg-surface-1 text-zinc-400 hover:bg-surface-3 hover:text-zinc-100"
                        }`}
                      >
                        ${amt}
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    onClick={() => {
                      const maxUsdc = Math.max(
                        0,
                        Math.floor(paperWallet.usdcBalance * 100) / 100
                      );
                      if (maxUsdc <= 0) return;
                      setSwapAmountInput(formatEditableQuantity(maxUsdc, 2));
                      setPaperDangerConfirmScope(null);
                    }}
                    disabled={paperWallet.usdcBalance <= 0}
                    className="nodrag nopan rounded-[var(--radius-control)] border border-border/70 bg-surface-1 py-1 font-mono text-[11px] text-zinc-300 transition-colors hover:bg-surface-3 hover:text-accent disabled:opacity-40"
                  >
                    Max
                  </button>
                </>
              ) : (
                SWAP_PRESETS.map((amt) => {
                  const active = Math.abs(parsedBuyAmount - amt) < 1e-6;
                  return (
                    <button
                      key={amt}
                      type="button"
                      onClick={() => setSwapAmountInput(String(amt))}
                      className={`nodrag nopan rounded-[var(--radius-control)] border py-1 font-mono text-[11px] tabular-nums transition-colors ${
                        active
                          ? "border-accent/40 bg-accent/15 font-semibold text-accent"
                          : "border-border/70 bg-surface-1 text-zinc-400 hover:bg-surface-3 hover:text-zinc-100"
                      }`}
                    >
                      ${amt >= 1000 ? `${amt / 1000}K` : amt}
                    </button>
                  );
                })
              )}
            </div>
          </div>
        )}

        {/* Inline balance guard placed directly below Buy input (above quote card) */}
        {isBuyOverBalance && effectiveBuyBalance !== null && (
          <div
            id="swap-buy-balance-error"
            role="alert"
            data-testid="swap-buy-over-balance"
            className="flex items-center justify-between gap-2 rounded-[var(--radius-control)] border border-amber-400/40 bg-amber-400/12 px-2.5 py-1.5 text-[11px] text-amber-200"
          >
            <span className="leading-snug">
              {t(
                `Không đủ USDC — khả dụng $${effectiveBuyBalance.toLocaleString("en-US", { maximumFractionDigits: 2 })}`,
                `Insufficient USDC — $${effectiveBuyBalance.toLocaleString("en-US", { maximumFractionDigits: 2 })} available`
              )}
            </span>
            {effectiveBuyBalance > 0 && (
              <button
                type="button"
                data-testid="swap-buy-use-max-btn"
                onClick={() => {
                  const maxUsdc = Math.max(
                    0,
                    Math.floor(effectiveBuyBalance * 100) / 100
                  );
                  setSwapAmountInput(formatEditableQuantity(maxUsdc, 2));
                  setPaperDangerConfirmScope(null);
                }}
                className="nodrag nopan shrink-0 rounded bg-amber-400/20 px-2 py-0.5 font-mono font-semibold text-amber-100 hover:bg-amber-400/30"
              >
                {t("Dùng Max", "Use Max")}
              </button>
            )}
          </div>
        )}

        {/* Inline balance guard placed directly below Sell input (above quote card) */}
        {isSellOverBalance && availableSellBalance !== null && (
          <div
            id="swap-sell-balance-error"
            role="alert"
            data-testid="swap-sell-over-balance"
            className="flex items-center justify-between gap-2 rounded-[var(--radius-control)] border border-amber-400/40 bg-amber-400/12 px-2.5 py-1.5 text-[11px] text-amber-200"
          >
            <span className="leading-snug">
              {t(
                `Vượt số dư đang giữ (${availableSellBalance.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${baseSymbol})`,
                `Insufficient ${baseSymbol} — ${availableSellBalance.toLocaleString("en-US", { maximumFractionDigits: 4 })} held`
              )}
            </span>
            {availableSellBalance > 0 && (
              <button
                type="button"
                data-testid="swap-sell-use-max-btn"
                onClick={() => {
                  setSellInputUnit("token");
                  setSellAmountInput(
                    formatEditableQuantity(
                      availableSellBalance,
                      Math.min(6, resolvedBaseDecimals)
                    )
                  );
                }}
                className="nodrag nopan shrink-0 rounded bg-amber-400/20 px-2 py-0.5 font-mono font-semibold text-amber-100 hover:bg-amber-400/30"
              >
                {t("Dùng Max", "Use Max")}
              </button>
            )}
          </div>
        )}

        {/* Zero-Balance Guidance Notice when selling unheld token in Demo Mode */}
        {isDemoZeroSellBalance && (
          <div
            data-testid="sell-zero-balance-notice"
            className="flex items-center justify-between gap-2 rounded-[var(--radius-control)] border border-border bg-surface-2/80 px-2.5 py-2 text-[11px] text-zinc-300"
          >
            <span className="leading-snug">
              {t(
                `Chưa có ${baseSymbol} trong Ví Demo — chuyển sang tab Mua trước`,
                `No ${baseSymbol} in Demo Wallet — switch to Buy first`
              )}
            </span>
            <button
              type="button"
              data-testid="switch-to-buy-btn"
              onClick={() => {
                setTradeSide("buy");
                setPaperDangerConfirmScope(null);
              }}
              className="nodrag nopan shrink-0 rounded-[var(--radius-control)] border border-up/40 bg-up/15 px-2 py-1 text-[11px] font-semibold text-up transition-colors hover:bg-up/25"
            >
              {t("Mua ngay", "Go to Buy")}
            </button>
          </div>
        )}

        {/* Live 2-Way Jupiter Quote Card (Buy USDC -> Token & Sell Token -> USDC) */}
        {!isDemoZeroSellBalance && (
          <div data-testid="jupiter-quote-card">
            {jupiterError ? (
              <PanelState
                status="error"
                compact
                title={t("Lỗi báo giá Jupiter", "Quote failed")}
                description={jupiterError}
                onRetry={() => setQuoteRetryTick((v) => v + 1)}
              />
            ) : (
              <div
                className={`space-y-1.5 rounded-[var(--radius-control)] border border-border bg-surface-2/70 px-2.5 py-2 font-mono text-[11px] tabular-nums transition-opacity ${
                  isQuoteFetching && jupiterQuote ? "opacity-75" : ""
                }`}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span
                    data-testid="jupiter-quote-out"
                    className="min-w-0 truncate text-xs font-semibold text-zinc-100"
                  >
                    {t("Nhận", "Receive")}{" "}
                    {quoteIsFreshForAmount &&
                    typeof jupiterQuote?.outAmountUi === "number"
                      ? `${formatSwapOutputAmount(jupiterQuote.outAmountUi, !isBuySide)} ${
                          isBuySide ? baseSymbol : "USDC"
                        }`
                      : "—"}
                  </span>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <span
                      data-testid="jupiter-quote-impact"
                      className={`shrink-0 ${
                        !quoteIsFreshForAmount ||
                        typeof jupiterQuote?.priceImpactPct !== "number"
                          ? "text-zinc-500"
                          : jupiterQuote.priceImpactPct < 0.5
                            ? "text-zinc-300"
                            : jupiterQuote.priceImpactPct < 2
                              ? "text-amber-300"
                              : "text-down"
                      }`}
                    >
                      <span className="hidden @[325px]:inline">
                        {isBuySide
                          ? t("Trượt", "Impact")
                          : t("Trượt bán", "Sell impact")}
                      </span>
                      <span className="@[325px]:hidden">
                        {t("Trượt", "Impact")}
                      </span>{" "}
                      {quoteIsFreshForAmount &&
                      typeof jupiterQuote?.priceImpactPct === "number"
                        ? `${jupiterQuote.priceImpactPct.toFixed(2)}%`
                        : "—"}
                    </span>
                    <button
                      type="button"
                      data-testid="swap-quote-refresh-btn"
                      disabled={isQuoteFetching || activeInputAmountUi <= 0}
                      onClick={(e) => {
                        e.stopPropagation();
                        setQuoteRetryTick((v) => v + 1);
                      }}
                      aria-label={t("Làm mới báo giá Jupiter", "Refresh Jupiter quote")}
                      title={t("Làm mới báo giá", "Refresh quote")}
                      className="nodrag nopan inline-flex h-5 w-5 shrink-0 items-center justify-center rounded border border-border/70 bg-surface-1 text-zinc-400 transition-colors hover:border-border-focus hover:bg-surface-3 hover:text-zinc-100 disabled:opacity-40"
                    >
                      <RefreshCw
                        className={`h-3 w-3 ${isQuoteFetching ? "animate-spin text-accent" : ""}`}
                        aria-hidden="true"
                      />
                    </button>
                  </div>
                </div>

                {/* Clickable DEX Route & Fee Breakdown Popover */}
                <div className="flex min-w-0 items-center justify-between gap-1.5 overflow-hidden text-[11px] text-zinc-400">
                  <div className="flex min-w-0 items-center gap-1 overflow-hidden">
                    <span className="shrink-0 font-medium text-zinc-300">
                      {isBuySide ? "USDC" : baseSymbol}
                    </span>
                    <ArrowRight
                      className="h-3 w-3 shrink-0 text-zinc-500"
                      aria-hidden="true"
                    />
                    <Popover.Root
                      open={routePopoverOpen}
                      onOpenChange={setRoutePopoverOpen}
                    >
                      <Popover.Trigger asChild>
                        <button
                          ref={routeTriggerRef}
                          type="button"
                          data-testid="jupiter-route-pill"
                          onClick={stopEventPropagation}
                          onPointerDown={stopEventPropagation}
                          title={t(
                            "Xem chi tiết đường dẫn DEX và phí giao dịch",
                            "Inspect DEX route hops and fee breakdown"
                          )}
                          className="nodrag nopan inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1 truncate rounded-full bg-accent/10 px-2 py-0.5 font-sans text-[11px] font-medium text-accent transition-colors hover:bg-accent/20"
                        >
                          <span className="truncate">{routeLabelText}</span>
                          <ChevronDown
                            className="h-2.5 w-2.5 shrink-0 opacity-80"
                            aria-hidden="true"
                          />
                        </button>
                      </Popover.Trigger>

                      <Popover.Portal>
                        <Popover.Content
                          ref={routeContentRef}
                          side="top"
                          align="start"
                          sideOffset={6}
                          collisionPadding={12}
                          onClick={stopEventPropagation}
                          onPointerDown={stopEventPropagation}
                          data-testid="jupiter-route-popover"
                          className="nodrag nopan z-[120] w-68 rounded-[var(--radius-panel)] border border-[var(--border)] bg-[var(--surface-2)] p-3 text-xs text-zinc-200 shadow-2xl"
                        >
                          <div className="flex items-center justify-between gap-2 border-b border-[var(--border)] pb-2">
                            <span className="font-semibold text-zinc-100">
                              {t("Chi tiết tuyến Jupiter", "Jupiter Route Breakdown")}
                            </span>
                            <span className="rounded bg-accent/15 px-1.5 py-0.5 font-mono text-[10px] font-medium text-accent">
                              {jupiterQuote?.routePlan &&
                              jupiterQuote.routePlan.length > 0
                                ? `${jupiterQuote.routePlan.length} ${
                                    jupiterQuote.routePlan.length > 1
                                      ? t("chặng", "hops")
                                      : t("chặng", "hop")
                                  }`
                                : t("Trực tiếp", "Direct")}
                            </span>
                          </div>

                          <div className="mt-2 space-y-1">
                            {jupiterQuote?.routePlan &&
                            jupiterQuote.routePlan.length > 0 ? (
                              jupiterQuote.routePlan.map((hop, idx) => (
                                <div
                                  key={`${hop.dexLabel}-${idx}`}
                                  className="flex items-center justify-between gap-2 rounded border border-border/70 bg-surface-1 px-2 py-1 font-mono text-[11px]"
                                >
                                  <span className="truncate text-zinc-200">
                                    #{idx + 1} {hop.dexLabel}
                                  </span>
                                  <span className="shrink-0 text-accent">
                                    {hop.percent}%
                                  </span>
                                </div>
                              ))
                            ) : (
                              <div className="rounded border border-border/70 bg-surface-1 px-2 py-1 font-mono text-[11px] text-zinc-300">
                                {routeLabelText}
                              </div>
                            )}
                          </div>

                          <div className="mt-2.5 space-y-1 border-t border-[var(--border)] pt-2 font-mono text-[11px] tabular-nums">
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-sans text-zinc-400">
                                {t("Trượt giá dự kiến", "Price Impact")}
                              </span>
                              <span className="text-zinc-200">
                                {typeof jupiterQuote?.priceImpactPct === "number"
                                  ? `${jupiterQuote.priceImpactPct.toFixed(2)}%`
                                  : "—"}
                              </span>
                            </div>
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-sans text-zinc-400">
                                {t("Trượt giá tối đa", "Max Slippage")}
                              </span>
                              <span className="text-zinc-200">{slippageLabel}</span>
                            </div>
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-sans text-zinc-400">
                                {t("Phí ưu tiên", "Priority Fee")}
                              </span>
                              <span className="text-zinc-200">
                                {isVi
                                  ? activePriorityTierMeta.labelVi
                                  : activePriorityTierMeta.labelEn}{" "}
                                ({activePriorityTierMeta.estSol})
                              </span>
                            </div>
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-sans text-zinc-400">
                                {t("Bảo vệ MEV (Jito)", "Jito MEV")}
                              </span>
                              <span
                                className={
                                  jitoMev ? "font-semibold text-up" : "text-zinc-400"
                                }
                              >
                                {jitoMev
                                  ? t("Đang bật", "Protected")
                                  : t("Tắt", "Off")}
                              </span>
                            </div>
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-sans text-zinc-400">
                                {t("Phí nền tảng DaNeon", "Platform Fee")}
                              </span>
                              <span className="text-up">0%</span>
                            </div>
                          </div>
                        </Popover.Content>
                      </Popover.Portal>
                    </Popover.Root>
                    <ArrowRight
                      className="h-3 w-3 shrink-0 text-zinc-500"
                      aria-hidden="true"
                    />
                    <span className="shrink-0 font-medium text-zinc-100">
                      {isBuySide ? baseSymbol : "USDC"}
                    </span>
                  </div>
                </div>

                {/* 2 Essential Trader Pre-Flight Info Rows: Rate & Min. Received */}
                <div className="space-y-1 border-t border-border/70 pt-1.5 text-[11px]">
                  <div
                    data-testid="swap-rate-row"
                    className="flex items-center justify-between gap-2"
                  >
                    <span className="font-sans text-zinc-500">
                      {t("Tỷ giá", "Rate")}
                    </span>
                    <span className="truncate text-zinc-200">
                      1 {baseSymbol} ≈{" "}
                      {effectiveQuoteRateUsd > 0
                        ? formatTokenPrice(effectiveQuoteRateUsd)
                        : "—"}
                    </span>
                  </div>
                  <div
                    data-testid="swap-min-received-row"
                    className="flex items-center justify-between gap-2"
                  >
                    <span className="font-sans text-zinc-500">
                      {t("Nhận tối thiểu", "Min. received")}{" "}
                      <span className="font-mono text-zinc-500">
                        ({slippageLabel})
                      </span>
                    </span>
                    <span className="truncate font-medium text-zinc-200">
                      {minReceivedUi !== null
                        ? `${formatSwapOutputAmount(minReceivedUi, !isBuySide)} ${
                            isBuySide ? baseSymbol : "USDC"
                          }`
                        : "—"}
                    </span>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Danger Token 2-Click Confirmation Gate in Demo Buy Mode */}
        {awaitingDangerConfirm && (
          <div
            role="alert"
            data-testid="paper-danger-confirm"
            className="mt-2 space-y-2 rounded-[var(--radius-control)] border border-down/40 bg-down/10 p-2 text-[11px] text-red-200"
          >
            <div className="flex items-start gap-1.5 leading-snug">
              <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-down" aria-hidden="true" />
              <span>
                {t(
                  "Token rủi ro cao — Xác nhận tiếp tục mua?",
                  "High-risk token — Confirm order?"
                )}
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={paperExecuting}
                onClick={() => void handleExecutePaperTrade(true)}
                className="nodrag nopan inline-flex flex-1 items-center justify-center rounded-[var(--radius-control)] border border-down/50 bg-down/20 px-2 py-1 font-semibold text-red-100 transition-colors hover:bg-down/30 disabled:opacity-50"
              >
                {t("Xác nhận mua", "Confirm Buy")}
              </button>
              <button
                type="button"
                onClick={() => setPaperDangerConfirmScope(null)}
                className="nodrag nopan rounded-[var(--radius-control)] border border-border bg-surface-1 px-2 py-1 text-zinc-300 hover:bg-surface-3"
              >
                {t("Hủy", "Cancel")}
              </button>
            </div>
          </div>
        )}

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
        {swapMode === "demo" ? (
          <div className="mt-2 space-y-1.5">
            {!awaitingDangerConfirm && (
              <button
                type="button"
                data-testid="paper-execute-btn"
                disabled={
                  !canSimulateSwap ||
                  paperExecuting ||
                  (isBuySide && (parsedBuyAmount <= 0 || isDemoBuyOverBalance)) ||
                  (!isBuySide &&
                    (!heldActivePosition ||
                      parsedSellAmount <= 0 ||
                      isDemoSellOverBalance))
                }
                onClick={() => void handleExecutePaperTrade(false)}
                className={`nodrag nopan inline-flex w-full items-center justify-center gap-1.5 rounded-[var(--radius-control)] px-3 py-2 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                  isBuySide
                    ? "bg-up text-zinc-950 hover:bg-up/90"
                    : "bg-down text-zinc-50 hover:bg-down/90"
                }`}
              >
                {paperExecuting ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    <span>{t("Đang đặt lệnh...", "Placing order...")}</span>
                  </>
                ) : (
                  <span>
                    {isBuySide
                      ? isDemoBuyOverBalance
                        ? t("Không đủ USDC", "Insufficient USDC")
                        : parsedBuyAmount <= 0
                          ? t("Nhập số tiền USDC", "Enter USDC amount")
                          : t(`Mua ${baseSymbol}`, `Buy ${baseSymbol}`)
                      : isDemoZeroSellBalance
                        ? t(`Chưa có ${baseSymbol}`, `No ${baseSymbol} held`)
                        : isDemoSellOverBalance
                          ? t(`Không đủ ${baseSymbol}`, `Insufficient ${baseSymbol}`)
                          : parsedSellAmount <= 0
                            ? t(`Nhập số lượng ${baseSymbol}`, `Enter ${baseSymbol} amount`)
                            : t(`Bán ${baseSymbol}`, `Sell ${baseSymbol}`)}
                  </span>
                )}
              </button>
            )}

            <a
              href={jupiterSwapUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="nodrag nopan inline-flex w-full items-center justify-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface-1 px-2 py-1 text-[11px] font-medium text-zinc-400 transition-colors hover:border-border-focus hover:bg-surface-3 hover:text-zinc-100"
            >
              <span>{t("Mở trên Jupiter", "Open on Jupiter")}</span>
              <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </a>
          </div>
        ) : (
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
                        "Nhập số lượng hợp lệ (>0) để mô phỏng hoán đổi",
                        "Enter a valid amount (>0) to simulate swap"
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
                  disabled={
                    swapSigning ||
                    isQuoteFetching ||
                    isRealBuyOverBalance ||
                    isRealSellOverBalance
                  }
                  onClick={() => void handlePrepareAndSignSwap()}
                  className={`nodrag nopan inline-flex items-center justify-center gap-1.5 rounded-[var(--radius-control)] px-2.5 py-1.5 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-55 ${
                    isBuySide
                      ? "bg-up text-zinc-950 hover:bg-up/90"
                      : "bg-down text-zinc-50 hover:bg-down/90"
                  }`}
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
                      <span>
                        {isBuySide
                          ? isRealBuyOverBalance
                            ? t("Không đủ USDC", "Insufficient USDC")
                            : t(`Ký Mua ${baseSymbol}`, `Sign Buy ${baseSymbol}`)
                          : isRealSellOverBalance
                            ? t(`Không đủ ${baseSymbol}`, `Insufficient ${baseSymbol}`)
                            : t(`Ký Bán ${baseSymbol}`, `Sign Sell ${baseSymbol}`)}
                      </span>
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
        )}

        {/* Mini Portfolio + Live-Ticking Real-Time PnL */}
        {swapMode === "demo" && (
          <div
            data-testid="paper-portfolio-card"
            className="space-y-2 border-t border-border pt-2.5"
          >
            <div className="flex items-center justify-between gap-1.5">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                {t("Tài sản", "Holdings")}
              </span>
              <div className="flex items-center gap-1">
                {onOpenPortfolioTab && (
                  <button
                    type="button"
                    data-testid="sidebar-open-portfolio-btn"
                    onClick={onOpenPortfolioTab}
                    title={t("Mở tab Danh mục đầy đủ", "Open full Portfolio tab")}
                    className="nodrag nopan inline-flex items-center gap-1 rounded-[var(--radius-control)] border border-accent/35 bg-accent/10 px-1.5 py-0.5 text-[11px] font-medium text-accent transition-colors hover:border-accent hover:bg-accent/20"
                  >
                    <PieChart className="h-3 w-3 shrink-0" aria-hidden="true" />
                    <span className="whitespace-nowrap">
                      {t("Mở tab", "Full View")}
                    </span>
                  </button>
                )}
                <button
                  type="button"
                  data-testid="paper-reset-btn"
                  onClick={handleResetPaperWallet}
                  title={t("Đặt lại về $1,000 USDC", "Reset to $1,000 USDC")}
                  className="nodrag nopan inline-flex items-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface-2 px-1.5 py-0.5 text-[11px] text-zinc-400 transition-colors hover:border-border-focus hover:bg-surface-3 hover:text-zinc-100"
                >
                  <RotateCcw className="h-3 w-3" aria-hidden="true" />
                  <span>{t("Đặt lại", "Reset")}</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-1.5 font-mono text-[11px] tabular-nums">
              <div className="rounded border border-border bg-surface-2 px-2 py-1.5">
                <div className="truncate font-sans text-[11px] text-zinc-500">
                  {t("Tổng vốn", "Equity")}
                </div>
                <div className="truncate text-xs font-semibold text-zinc-100">
                  ${paperStats.totalEquityUsd.toLocaleString("en-US", {
                    minimumFractionDigits:
                      Math.abs(paperStats.totalEquityUsd - Math.round(paperStats.totalEquityUsd)) < 0.005
                        ? 0
                        : 2,
                    maximumFractionDigits: 2,
                  })}
                </div>
              </div>
              <div className="rounded border border-border bg-surface-2 px-2 py-1.5">
                <div className="truncate font-sans text-[11px] text-zinc-500">
                  PnL
                </div>
                <div
                  className={`truncate text-xs font-semibold ${
                    paperStats.totalPnlUsd > 0
                      ? "text-up"
                      : paperStats.totalPnlUsd < 0
                        ? "text-down"
                        : "text-zinc-200"
                  }`}
                >
                  {formatSignedUsd(paperStats.totalPnlUsd)}
                </div>
              </div>
            </div>

            <div className="flex items-center justify-between rounded border border-border bg-surface-2/60 px-2 py-1 font-mono text-[11px] tabular-nums">
              <span className="font-sans text-zinc-500">
                {t("USDC khả dụng", "Available USDC")}
              </span>
              <span className="font-semibold text-zinc-200">
                ${paperStats.usdcBalance.toLocaleString("en-US", {
                  minimumFractionDigits:
                    Math.abs(paperStats.usdcBalance - Math.round(paperStats.usdcBalance)) < 0.005
                      ? 0
                      : 2,
                  maximumFractionDigits: 2,
                })}
              </span>
            </div>

            {paperStats.positions.length > 0 && (
              <div className="space-y-1 border-t border-border pt-1.5 font-mono text-[11px] tabular-nums">
                {paperStats.positions.map((pos) => (
                  <div
                    key={pos.mint}
                    className="flex items-center justify-between gap-1.5 rounded bg-surface-2 px-2 py-1"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="font-semibold text-zinc-100">
                          {pos.symbol}
                        </span>
                        <span className="truncate text-zinc-400">
                          {pos.amount.toLocaleString("en-US", {
                            maximumFractionDigits: 4,
                          })}
                        </span>
                      </div>
                      <div className="text-[11px] text-zinc-500">
                        {formatTokenPrice(pos.livePriceUsd)} ·{" "}
                        <span
                          className={
                            pos.unrealizedPnlUsd >= 0 ? "text-up" : "text-down"
                          }
                        >
                          {formatSignedUsd(pos.unrealizedPnlUsd)} (
                          {formatSignedPct(pos.unrealizedPnlPct)})
                        </span>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <span className="font-semibold text-zinc-100">
                        ${pos.marketValueUsd.toLocaleString("en-US", {
                          minimumFractionDigits: 2,
                          maximumFractionDigits: 2,
                        })}
                      </span>
                      {pos.mint === baseMint && (
                        <button
                          type="button"
                          onClick={() => {
                            setTradeSide("sell");
                            setSellInputUnit("token");
                            setSellAmountInput(
                              formatEditableQuantity(
                                pos.amount,
                                Math.min(6, resolvedBaseDecimals)
                              )
                            );
                          }}
                          className="nodrag nopan rounded border border-down/35 bg-down/10 px-1.5 py-0.5 font-sans text-[11px] font-semibold text-down hover:bg-down/20"
                        >
                          {t("Bán", "Sell")}
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}

            <details
              data-testid="paper-history-toggle"
              className="daneon-disclosure nodrag nopan border-t border-border pt-1.5 text-[11px]"
            >
              <summary className="font-medium text-zinc-300 hover:text-zinc-100">
                {t(
                  `Lịch sử lệnh (${paperWallet.trades.length})`,
                  `Order History (${paperWallet.trades.length})`
                )}
              </summary>
              {paperWallet.trades.length === 0 ? (
                <div className="mt-1.5 text-zinc-500">
                  {t(
                    "Chưa có lệnh nào.",
                    "No orders placed yet."
                  )}
                </div>
              ) : (
                <div className="daneon-scroll mt-1.5 max-h-48 space-y-1 overflow-y-auto pr-0.5 font-mono text-[11px] tabular-nums">
                  {paperWallet.trades.slice(0, 10).map((tr) => {
                    const isExpanded = expandedOrderId === tr.id;
                    const inSym = tr.side === "buy" ? "USDC" : tr.symbol;
                    const outSym = tr.side === "buy" ? tr.symbol : "USDC";
                    return (
                      <div
                        key={tr.id}
                        className="rounded border border-border bg-surface-2 transition-colors hover:border-border-focus"
                      >
                        <button
                          type="button"
                          data-testid={`sidebar-order-row-${tr.id}`}
                          aria-expanded={isExpanded}
                          onClick={() =>
                            setExpandedOrderId((prev) =>
                              prev === tr.id ? null : tr.id
                            )
                          }
                          className="nodrag nopan w-full px-2 py-1 text-left"
                        >
                          <div className="flex items-center justify-between gap-1.5">
                            <span
                              className={`font-sans font-semibold ${
                                tr.side === "buy" ? "text-up" : "text-down"
                              }`}
                            >
                              {tr.side === "buy"
                                ? t("MUA", "BUY")
                                : t("BÁN", "SELL")}{" "}
                              {tr.symbol}
                            </span>
                            <span className="text-zinc-100">
                              ${tr.notionalUsd.toLocaleString("en-US", {
                                maximumFractionDigits: 2,
                              })}
                            </span>
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center justify-between gap-1 text-[10px] text-zinc-400">
                            <span>
                              {tr.mainnetSlot !== null
                                ? `Sim Slot #${tr.mainnetSlot.toLocaleString("en-US")}`
                                : t("Mô phỏng Mainnet", "Simulated")}
                              {tr.unitsConsumed !== null
                                ? ` · ${tr.unitsConsumed.toLocaleString("en-US")} CU`
                                : ""}
                            </span>
                            {typeof tr.realizedPnlUsd === "number" && (
                              <span
                                className={
                                  tr.realizedPnlUsd >= 0 ? "text-up" : "text-down"
                                }
                              >
                                {formatSignedUsd(tr.realizedPnlUsd)}
                              </span>
                            )}
                          </div>
                        </button>
                        {isExpanded && (
                          <div
                            data-testid="sidebar-order-receipt"
                            className="space-y-1 border-t border-border/70 bg-surface-1/80 px-2 py-1.5 text-[10px] text-zinc-300"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-sans text-zinc-500">
                                {t("Chế độ", "Mode")}
                              </span>
                              <span className="font-sans text-accent">
                                {t(
                                  "Mô phỏng Mainnet (Dry-Run)",
                                  "Simulated Mainnet Dry-Run"
                                )}
                              </span>
                            </div>
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-sans text-zinc-500">
                                {t("Luồng lệnh", "Flow")}
                              </span>
                              <span className="truncate text-zinc-100">
                                {tr.inAmountUi.toLocaleString("en-US", {
                                  maximumFractionDigits: 4,
                                })}{" "}
                                {inSym} →{" "}
                                {tr.outAmountUi.toLocaleString("en-US", {
                                  maximumFractionDigits: 4,
                                })}{" "}
                                {outSym}
                              </span>
                            </div>
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-sans text-zinc-500">
                                {t("Tuyến DEX", "Route")}
                              </span>
                              <span className="truncate text-zinc-200">
                                {tr.routeLabels.length > 0
                                  ? tr.routeLabels.join(" → ")
                                  : "Jupiter"}
                              </span>
                            </div>
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-sans text-zinc-500">
                                {t("Trượt giá", "Impact")}
                              </span>
                              <span>{tr.priceImpactPct.toFixed(2)}%</span>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </details>
          </div>
        )}

        {/* Quick Portfolio Entry in Real Mode */}
        {swapMode === "real" && onOpenPortfolioTab && (
          <button
            type="button"
            data-testid="sidebar-open-portfolio-btn"
            onClick={onOpenPortfolioTab}
            className="nodrag nopan mt-2.5 inline-flex w-full items-center justify-center gap-1.5 rounded-[var(--radius-control)] border border-border bg-surface-1 px-2.5 py-1.5 text-xs font-medium text-zinc-200 transition-colors hover:border-accent/50 hover:bg-surface-3 hover:text-accent"
          >
            <PieChart className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
            <span>{t("Mở tab Danh mục", "Open Portfolio Tab")}</span>
          </button>
        )}

        {/* On-Chain Mainnet Simulation Receipt (Live Wallet dry-run or error) */}
        {(simError || (swapMode === "real" && simResult)) &&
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
                          ? walletProvider
                            ? t("Ví đã kết nối", "Connected Wallet")
                            : t("Xem ví (Chỉ đọc)", "Watch-Only (Read-Only)")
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

            <div className="grid grid-cols-3 gap-1.5 text-[11px]">
              <a
                href={solscanTokenUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="nodrag nopan inline-flex items-center justify-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface-1 px-1.5 py-1 text-zinc-300 transition-colors hover:border-border-focus hover:text-accent"
              >
                <span>Solscan</span>
                <ExternalLink className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
              </a>
              <a
                href={coingeckoUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="nodrag nopan inline-flex items-center justify-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface-1 px-1.5 py-1 text-zinc-300 transition-colors hover:border-border-focus hover:text-accent"
              >
                <span>CoinGecko</span>
                <ExternalLink className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
              </a>
              <a
                href={geckoTerminalUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="nodrag nopan inline-flex items-center justify-center gap-1 rounded-[var(--radius-control)] border border-border bg-surface-1 px-1.5 py-1 text-zinc-300 transition-colors hover:border-border-focus hover:text-accent"
              >
                <span>GT Pool</span>
                <ExternalLink className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
              </a>
            </div>
          </div>
        </details>
      </section>
      </div>
    </aside>
  );
}
