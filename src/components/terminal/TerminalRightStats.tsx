"use client";

import { demoPriceSources } from "@/lib/demo/positions";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useExitQuote } from "./right-panel/useExitQuote";
import { parseServerClock, resolveServerTimestamp } from "@/lib/clock-skew";
import { fresh, isFreshNow } from "@/lib/market-risk/policy";
import { isLiveTicketQuote } from "@/lib/ticket-quote";
import { effectiveFeeBps } from "@/lib/market-risk/pool-fees";
import { useQuery } from "@tanstack/react-query";
import { Loader2, PieChart, Route, Wallet } from "lucide-react";
import { toast } from "sonner";
import { CoinIcon } from "@/components/ui/CoinIcon";
import { PanelState } from "@/components/ui/PanelState";
import { useLanguage } from "@/lib/i18n";
import { useLiveMintPrices, useLiveMintTick } from "@/lib/live-tick-hub";
import {
  buildSafePoolPricesByMint,
  computePaperPortfolioStats,
  sanitizePositionPoolAddress,
} from "@/lib/paper-wallet";
import { evaluatePreTradeVerdict, parseCoinGeckoAuthorityFlag } from "@/lib/pretrade-risk";
import { ticketParams } from "@/lib/ticket-quote";
import { useQuoteRefresh, useTicketQuote } from "./right-panel/useTicketQuote";
import type {
  SolanaInjectedProvider,
  SolanaWalletPortfolio,
} from "@/lib/solana-wallet-client";
import {
  computeQuoteRateUsd,
  DEFAULT_SWAP_SETTINGS,
  formatSlippageBpsLabel,
  loadSwapSettings,
  parsePositiveDecimal,
  saveSwapSettings,
  SLIPPAGE_PRESETS_BPS,
  uiAmountToRawString,
  type PriorityFeeTier,
} from "@/lib/swap-utils";
import type { SolanaPool } from "@/lib/types";
import { isAwaitingStatus, unresolvedSwap } from "@/lib/swap-confirmation";
import { matchesPrefill } from "@/terminal/swap-prefill";
import { useWorkbenchStore } from "@/store/workbenchStore";
import type { TerminalCoinOverview, TerminalPoolDetail } from "@/terminal/types";
import { DemoPortfolioMini } from "./right-panel/DemoPortfolioMini";
import {
  formatEditableQuantity,
  matchesTypedQuantity,
  formatUtcShortDate,
  KNOWN_MINT_DECIMALS,
  MIN_DEMO_BUY_USD,
  MIN_DEMO_SELL_USD,
  SOL_MINT,
  USDC_MINT,
  type SolanaIntelPayload,
} from "./right-panel/helpers";
import { JupiterSwapForm } from "./right-panel/JupiterSwapForm";
import { MainnetSimReceipt } from "./right-panel/MainnetSimReceipt";
import { PoolContractAccordion } from "./right-panel/PoolContractAccordion";
import { SwapSettingsPopover } from "./right-panel/SwapSettingsPopover";
import { useSwapExecution } from "./right-panel/useSwapExecution";
import { VerdictChecklistCard } from "./right-panel/VerdictChecklistCard";

const INTEL_MAX_AGE_MS = 60_000;
const intelObservedAtByPayload = new WeakMap<SolanaIntelPayload, number>();

export interface TerminalRightStatsProps {
  open?: boolean;
  pool: SolanaPool | null;
  poolDetail: TerminalPoolDetail | null;
  poolPriceAt?: number | null;
  poolPriceStale?: boolean;
  coinOverview: TerminalCoinOverview | null;
  detailLoading?: boolean;
  walletAddress?: string | null;
  walletProvider?: SolanaInjectedProvider | null;
  walletPortfolio?: SolanaWalletPortfolio | null;
  onOpenWalletConnect?: () => void;
  onOpenPortfolioTab?: () => void;
  onSelectPoolForSell?: (poolAddress: string, symbol: string) => void;
  externalSwapAmount?: import("@/store/workbenchStore").SwapAmountPrefill | null;
  allPools?: SolanaPool[];
  className?: string;
  updatedAt?: number | null;
  isStale?: boolean;
  onRetry?: () => void;
  compact?: boolean;
  error?: string | null;
}

export function TerminalRightStats({
  open = true,
  pool,
  poolDetail,
  poolPriceAt,
  poolPriceStale,
  coinOverview,
  detailLoading = false,
  walletAddress,
  walletProvider,
  walletPortfolio = null,
  onOpenWalletConnect,
  onOpenPortfolioTab,
  onSelectPoolForSell,
  externalSwapAmount = null,
  allPools,
  className,
  updatedAt = null,
  onRetry,
  error = null,
}: TerminalRightStatsProps) {
  const { locale, t } = useLanguage();
  const poolAddress = poolDetail?.address ?? pool?.address ?? "";
  const baseMint = poolDetail?.baseToken.address ?? pool?.baseMint ?? "";
  const [buyInput, setBuyInput] = useState({ poolAddress, baseMint, value: "200" });
  const swapAmountInput = buyInput.poolAddress === poolAddress && buyInput.baseMint === baseMint ? buyInput.value : "";
  const setSwapAmountInput = (value: string) => setBuyInput({ poolAddress, baseMint, value });
  const [copiedKey, setCopiedKey] = useState<"mint" | "pool" | null>(null);

  // Global Demo Mode & virtual balance from shared Zustand store
  const swapMode = useWorkbenchStore((s) => s.tradingMode);
  const paperWallet = useWorkbenchStore((s) => s.paperWallet);
  const setPaperWallet = useWorkbenchStore((s) => s.setPaperWallet);
  const recordLiveTrade = useWorkbenchStore((s) => s.recordLiveTrade);
  const requestWalletRefresh = useWorkbenchStore((s) => s.requestWalletRefresh);

  const [tradeSide, setTradeSide] = useState<"buy" | "sell">("buy");
  const [swapSigning, setSwapSigning] = useState(false);
  const [paperExecuting, setPaperExecuting] = useState(false);
  const executing = swapSigning || paperExecuting;
  const [activeRailTab, setActiveRailTab] = useState<"swap" | "wallet">("swap");
  const [quoteAssetByPool, setQuoteAssetByPool] = useState<{
    poolAddress: string;
    asset: "USDC" | "SOL";
  }>({ poolAddress: "", asset: "USDC" });
  const [sellInputByMint, setSellInputByMint] = useState<{
    mint: string;
    value: string;
  }>({ mint: "", value: "" });
  const [pendingCrossPoolSell, setPendingCrossPoolSell] = useState<{
    mint: string;
    amount: number;
    decimals: number;
  } | null>(null);
  const [sellInputUnit, setSellInputUnit] = useState<"token" | "usd">("token");
  const sellToggleAnchorRef = useRef<{
    mint: string;
    tokenInput: string;
    usdInput: string;
  } | null>(null);
  const [slippageBps, setSlippageBps] = useState<number>(
    DEFAULT_SWAP_SETTINGS.slippageBps,
  );
  const [priorityFeeTier, setPriorityFeeTier] = useState<PriorityFeeTier>(
    DEFAULT_SWAP_SETTINGS.priorityFeeTier,
  );
  const [jitoMev, setJitoMev] = useState<boolean>(DEFAULT_SWAP_SETTINGS.jitoMev);
  const [customSlippageInput, setCustomSlippageInput] = useState<string>("");
  const [slippageOpen, setSlippageOpen] = useState<boolean>(false);
  const [routePopoverOpen, setRoutePopoverOpen] = useState<boolean>(false);
  const slippageTriggerRef = useRef<HTMLButtonElement | null>(null);
  const slippageContentRef = useRef<HTMLDivElement | null>(null);
  const routeTriggerRef = useRef<HTMLButtonElement | null>(null);
  const routeContentRef = useRef<HTMLDivElement | null>(null);

  const persistSwapSettings = (
    nextSlippageBps: number,
    nextPriorityFeeTier: PriorityFeeTier,
    nextJitoMev: boolean,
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
        saved.slippageBps,
      );
      if (!isPreset) {
        setCustomSlippageInput(
          String(Number((saved.slippageBps / 100).toFixed(2))),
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

  const [paperDangerConfirmScope, setPaperDangerConfirmScope] = useState<
    string | null
  >(null);
  const [prefillFlash, setPrefillFlash] = useState(false);
  useEffect(() => {
    if (!open || !externalSwapAmount || !matchesPrefill(externalSwapAmount, poolAddress, baseMint)) return;
    const timer = window.setTimeout(() => {
      const store = useWorkbenchStore.getState();
      if (store.activePoolAddress !== poolAddress || store.swapAmountPrefill !== externalSwapAmount ||
          !matchesPrefill(externalSwapAmount, poolAddress, baseMint)) return;
      useWorkbenchStore.setState({ swapAmountPrefill: null });
      setQuoteAssetByPool({ poolAddress: "", asset: "USDC" });
      setBuyInput({ poolAddress, baseMint, value: String(externalSwapAmount.amountUsdc) });
      setTradeSide("buy");
      setActiveRailTab("swap");
      setPrefillFlash(true);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [externalSwapAmount, poolAddress, baseMint, open]);
  useEffect(() => {
    if (!prefillFlash) return;
    const timer = window.setTimeout(() => setPrefillFlash(false), 1200);
    return () => window.clearTimeout(timer);
  }, [prefillFlash]);

  const baseSymbol = poolDetail?.baseToken.symbol ?? pool?.baseSymbol ?? "TOKEN";
  const isSolQuotedPool = Boolean(
    baseMint &&
      baseMint !== SOL_MINT &&
      (poolDetail?.quoteToken.address === SOL_MINT ||
        pool?.quoteMint === SOL_MINT ||
        pool?.quoteSymbol?.toUpperCase() === "SOL" ||
        pool?.isSolPaired),
  );
  const activeQuoteAsset: "USDC" | "SOL" =
    isSolQuotedPool && quoteAssetByPool.poolAddress === poolAddress
      ? quoteAssetByPool.asset
      : "USDC";
  const setActiveQuoteAsset = (asset: "USDC" | "SOL") => {
    setQuoteAssetByPool({ poolAddress, asset });
    setPaperDangerConfirmScope(null);
    setSwapAmountInput(asset === "SOL" ? "1" : "200");
  };
  const quoteMint = activeQuoteAsset === "SOL" ? SOL_MINT : USDC_MINT;
  const quoteSymbol = activeQuoteAsset;
  const quoteDecimals = activeQuoteAsset === "SOL" ? 9 : 6;
  const isBuySide = tradeSide === "buy";
  const quoteScopeKey = `${swapMode}:${walletAddress ?? "public"}:${poolAddress}:${baseMint}:${quoteMint}:${tradeSide}`;
  const sellAmountInput =
    sellInputByMint.mint === baseMint ? sellInputByMint.value : "";
  const setSellAmountInput = (value: string) =>
    setSellInputByMint({ mint: baseMint, value });

  // Complete cross-pool quick-sell prefill the moment active pool switches to the position's token
  useEffect(() => {
    if (!pendingCrossPoolSell || !baseMint) return;
    if (pendingCrossPoolSell.mint !== baseMint) return;
    const { amount, decimals } = pendingCrossPoolSell;
    const timer = window.setTimeout(() => {
      setTradeSide("sell");
      setActiveRailTab("swap");
      setSellInputUnit("token");
      setSellInputByMint({
        mint: baseMint,
        value: formatEditableQuantity(amount, decimals),
      });
      setPendingCrossPoolSell(null);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [pendingCrossPoolSell, baseMint]);

  const liveTick = useLiveMintTick(baseMint || null, poolAddress || null);
  const activeLivePriceUsd =
    liveTick.priceUsd ?? poolDetail?.priceUsd ?? pool?.priceUsd ?? 0;

  // Shared TanStack Query for Solana RPC + CoinGecko Security Audit
  const intelQuery = useQuery<SolanaIntelPayload>({
    queryKey: ["solana-intel", baseMint, poolAddress],
    enabled: Boolean(open && baseMint && poolAddress && (poolDetail || error || swapMode === "real")),
    staleTime: INTEL_MAX_AGE_MS,
    queryFn: async ({ signal }) => {
      const qs = new URLSearchParams({
        mint: baseMint,
        pool: poolAddress,
        symbol: baseSymbol,
      });
      const res = await fetch(`/api/solana-intel?${qs.toString()}`, { signal, cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const payload = (await res.json()) as SolanaIntelPayload;
      const clientReceivedAt = Date.now();
      const clock = parseServerClock(res);
      const payloadFetchedAt = (payload as SolanaIntelPayload & { fetchedAt?: string }).fetchedAt;
      const rawFetchedMs = Date.parse(payload.onChain?.fetchedAt || payloadFetchedAt || "");
      let observedAt = clientReceivedAt;
      if (Number.isFinite(rawFetchedMs) && rawFetchedMs > 0) {
        const resolved = resolveServerTimestamp(rawFetchedMs, clock, clientReceivedAt, {
          allowFastClient: true,
        });
        if (!resolved.ok) {
          throw new Error("Invalid security audit timestamp");
        }
        observedAt = resolved.observedAt;
      }
      if (payload && typeof payload === "object") {
        intelObservedAtByPayload.set(payload, observedAt);
      }
      return payload;
    },
  });

  const solanaIntel = intelQuery.data ?? null;
  const intelObservedAt =
    (solanaIntel ? intelObservedAtByPayload.get(solanaIntel) : undefined) ??
    (intelQuery.dataUpdatedAt > 0 ? intelQuery.dataUpdatedAt : null);
  const intelLoading = intelQuery.isFetching;
  const intelError =
    intelQuery.error instanceof Error
      ? intelQuery.error.message
      : intelQuery.isError
        ? "Security audit unavailable"
        : null;

  const allPoolsByAddress = useMemo(
    () => new Map((allPools ?? []).map((p) => [p.address, p])),
    [allPools],
  );

  const imageUrlByMint = useMemo(() => {
    const map: Record<string, string> = {};
    if (pool?.baseMint && pool.baseImageUrl) {
      map[pool.baseMint] = pool.baseImageUrl;
    }
    if (allPools) {
      for (const p of allPools) {
        if (p.baseMint && p.baseImageUrl && !map[p.baseMint]) {
          map[p.baseMint] = p.baseImageUrl;
        }
      }
    }
    if (walletPortfolio?.holdings) {
      for (const h of walletPortfolio.holdings) {
        if (h.mint && h.logoUrl && !map[h.mint]) {
          map[h.mint] = h.logoUrl;
        }
      }
    }
    return map;
  }, [pool, allPools, walletPortfolio]);

  const heldPaperEntries = useMemo(
    () =>
      demoPriceSources(paperWallet.positions).map((pos) => ({
        mint: pos.mint,
        poolAddress: sanitizePositionPoolAddress(
          pos.mint,
          pos.poolAddress,
          allPoolsByAddress,
        ),
      })),
    [paperWallet.positions, allPoolsByAddress],
  );
  const livePaperTickPrices = useLiveMintPrices(heldPaperEntries);

  const livePricesByMint = useMemo(() => {
    const map = allPools ? buildSafePoolPricesByMint(allPools) : {};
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
    [paperWallet, livePricesByMint],
  );
  const heldActivePosition = baseMint
    ? (paperWallet.positions[baseMint] ?? null)
    : null;

  // Real connected/watch-only wallet holdings for Buy/Sell balance hints
  const realUsdcBalance = useMemo(() => {
    if (!walletPortfolio) return null;
    const found = walletPortfolio.holdings.find((h) => h.mint === USDC_MINT);
    return found ? found.amount : walletPortfolio.tokenCount > walletPortfolio.holdings.length ? null : 0;
  }, [walletPortfolio]);

  const realSolBalance = useMemo(() => {
    if (!walletPortfolio) return null;
    return Number.isFinite(walletPortfolio.solBalance)
      ? walletPortfolio.solBalance
      : 0;
  }, [walletPortfolio]);

  const solPriceUsd = useMemo(() => {
    const liveSol = livePricesByMint[SOL_MINT];
    if (typeof liveSol === "number" && Number.isFinite(liveSol) && liveSol > 0) {
      return liveSol;
    }
    if (
      walletPortfolio?.solPriceUsd &&
      Number.isFinite(walletPortfolio.solPriceUsd) &&
      walletPortfolio.solPriceUsd > 0
    ) {
      return walletPortfolio.solPriceUsd;
    }
    const solPool = allPools?.find(
      (p) => p.baseMint === SOL_MINT && Number.isFinite(p.priceUsd) && p.priceUsd > 0,
    );
    return solPool?.priceUsd ?? 0;
  }, [livePricesByMint, walletPortfolio, allPools]);

  const realQuoteBalance =
    activeQuoteAsset === "SOL" ? realSolBalance : realUsdcBalance;

  const realBaseHolding = useMemo<{ amount: number; decimals: number | null } | null>(() => {
    if (!walletPortfolio || !baseMint) return null;
    // Native SOL and a persistent WSOL ATA share a mint, not spendable funds.
    if (baseMint === SOL_MINT) return { amount: walletPortfolio.solBalance, decimals: 9 };
    const matches = walletPortfolio.holdings.filter((h) => h.mint === baseMint);
    if (matches.length > 0) {
      const totalAmount = matches.reduce((sum, h) => sum + h.amount, 0);
      return { amount: totalAmount, decimals: matches[0].decimals };
    }
    // If wallet holds more tokens than the top-12 RPC slice, do NOT falsely claim balance = 0
    if (walletPortfolio.tokenCount > walletPortfolio.holdings.length) {
      return null;
    }
    return { amount: 0, decimals: null };
  }, [walletPortfolio, baseMint]);

  // Authoritative decimals precedence: live Solana RPC mint account -> canonical registry -> held token -> null
  const authoritativeBaseDecimals: number | null =
    solanaIntel?.onChain?.decimals ??
    KNOWN_MINT_DECIMALS[baseMint] ??
    realBaseHolding?.decimals ??
    heldActivePosition?.decimals ??
    null;
  const resolvedBaseDecimals = authoritativeBaseDecimals ?? 6;

  const parsedBuyAmount = parsePositiveDecimal(swapAmountInput, 1_000_000);
  const parsedSellRawInput = parsePositiveDecimal(
    sellAmountInput,
    sellInputUnit === "usd" ? 1_000_000 : 1_000_000_000_000_000,
  );
  const liveSellAmount =
    sellInputUnit === "usd"
      ? activeLivePriceUsd > 0
        ? parsedSellRawInput / activeLivePriceUsd
        : 0
      : parsedSellRawInput;
  // Snapshot the committed conversion in the start handler, never read a mutable
  // ref during render. Explicit edits or a different wallet still invalidate it.
  const sellScope = `${quoteScopeKey}:${sellInputUnit}:${sellAmountInput}`;
  const frozenSellAmountRef = useRef(liveSellAmount);
  const [frozenSell, setFrozenSell] = useState<{ scope: string; amount: number } | null>(null);
  useLayoutEffect(() => {
    if (!executing) frozenSellAmountRef.current = liveSellAmount;
  }, [executing, liveSellAmount]);
  const freezeSellAmount = () => {
    if (!executing && !isBuySide) setFrozenSell({ scope: sellScope, amount: frozenSellAmountRef.current });
  };
  const parsedSellAmount = executing && frozenSell?.scope === sellScope ? frozenSell.amount : liveSellAmount;
  const activeInputAmountUi = isBuySide ? parsedBuyAmount : parsedSellAmount;
  const activeInputMint = isBuySide ? quoteMint : baseMint;
  const activeOutputMint = isBuySide ? baseMint : quoteMint;
  const activeInputDecimals = isBuySide ? quoteDecimals : resolvedBaseDecimals;
  const activeOutputDecimals = isBuySide ? resolvedBaseDecimals : quoteDecimals;
  const typedAmount = isBuySide ? parsedBuyAmount : parsedSellRawInput;
  const typedDecimals = !isBuySide && sellInputUnit === "usd" ? 6 : activeInputDecimals;
  const invalidPrecision = typedAmount > 0 && !matchesTypedQuantity(
    isBuySide ? swapAmountInput : sellAmountInput, typedAmount, typedDecimals,
  );
  const activeAmountRaw =
    activeInputAmountUi > 0 && !invalidPrecision
      ? uiAmountToRawString(activeInputAmountUi, activeInputDecimals)
      : "0";

  const availableSellBalance =
    swapMode === "demo"
      ? (heldActivePosition?.amount ?? 0)
      : (realBaseHolding?.amount ?? null);

  const isDemoSolQuoteMode = swapMode === "demo" && activeQuoteAsset === "SOL";
  const isDemoZeroSellBalance =
    swapMode === "demo" &&
    !isBuySide &&
    (!heldActivePosition || heldActivePosition.amount <= 0);
  const isDemoSellOverBalance =
    swapMode === "demo" &&
    !isBuySide &&
    Boolean(heldActivePosition) &&
    parsedSellAmount > (heldActivePosition?.amount ?? 0);
  const isDemoBuyOverBalance =
    swapMode === "demo" &&
    isBuySide &&
    activeQuoteAsset === "USDC" &&
    parsedBuyAmount > paperWallet.usdcBalance;
  const isDemoDustBuy =
    swapMode === "demo" &&
    isBuySide &&
    activeQuoteAsset === "USDC" &&
    parsedBuyAmount > 0 &&
    parsedBuyAmount < MIN_DEMO_BUY_USD;
  const isDemoDustSell =
    swapMode === "demo" &&
    !isBuySide &&
    Boolean(heldActivePosition && heldActivePosition.amount > 0) &&
    parsedSellAmount > 0 &&
    parsedSellAmount < (heldActivePosition?.amount ?? 0) &&
    activeLivePriceUsd > 0 &&
    parsedSellAmount * activeLivePriceUsd < MIN_DEMO_SELL_USD;
  const isRealBuyOverBalance =
    swapMode === "real" &&
    isBuySide &&
    realQuoteBalance !== null &&
    parsedBuyAmount > realQuoteBalance + 1e-4;
  const isRealSellOverBalance =
    swapMode === "real" &&
    !isBuySide &&
    realBaseHolding !== null &&
    parsedSellAmount > realBaseHolding.amount + 1e-6;
  const isBuyNegativeInput = swapAmountInput.trim().startsWith("-");
  const isSellNegativeInput = sellAmountInput.trim().startsWith("-");
  const isBuyOverBalance = isDemoBuyOverBalance || isRealBuyOverBalance;
  const isSellOverBalance = isDemoSellOverBalance || isRealSellOverBalance;
  const effectiveBuyBalance =
    swapMode === "demo"
      ? activeQuoteAsset === "USDC"
        ? paperWallet.usdcBalance
        : null
      : realQuoteBalance;

  const reserveUsd = poolDetail?.reserveUsd ?? pool?.reserveUsd ?? 0;
  const feeTierBps = poolDetail ? effectiveFeeBps(poolDetail) : pool ? effectiveFeeBps(pool) : null;
  const jupiterSwapUrl = baseMint
    ? isBuySide
      ? `https://jup.ag/swap/${quoteSymbol}-${baseMint}`
      : `https://jup.ag/swap/${baseMint}-${quoteSymbol}`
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

  const simScopeKey = `${quoteScopeKey}:${activeAmountRaw}:${slippageBps}:${priorityFeeTier}:${jitoMev ? "jito" : "std"}`;

  const intent = { inputMint: activeInputMint, outputMint: activeOutputMint, amountRaw: activeAmountRaw, slippageBps };
  const inputDecimals = isBuySide ? quoteDecimals : authoritativeBaseDecimals;
  const outputDecimals = isBuySide ? authoritativeBaseDecimals : quoteDecimals;
  const ticketKey = open && baseMint && baseMint !== quoteMint && activeInputAmountUi > 0 && activeAmountRaw !== "0"
    ? JSON.stringify([quoteScopeKey, activeAmountRaw, slippageBps, inputDecimals, outputDecimals])
    : null;
  const ticket = useTicketQuote(
    ticketKey,
    ticketParams(intent, inputDecimals, outputDecimals, reserveUsd, feeTierBps),
    executing,
  );
  const { jupiterQuote, jupiterError, isQuoteFetching, lastFetchedAt } = ticket;

  const handleCopy = async (text: string, key: "mint" | "pool") => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      toast.success(
        key === "mint"
          ? t("Đã sao chép địa chỉ Mint", "Mint address copied")
          : t("Đã sao chép địa chỉ Pool", "Pool address copied"),
      );
      setTimeout(() => setCopiedKey(null), 1500);
    } catch {
      toast.error(t("Không thể sao chép địa chỉ", "Clipboard copy failed"));
    }
  };

  const isSelfSwapPair = Boolean(baseMint && baseMint === quoteMint);

  // Pure wallet signer availability — never flips to "Connect Wallet" when amount is 0 or on USDC/SOL pairs
  const canSignWithWallet = Boolean(
    walletAddress && walletProvider?.signAndSendTransaction,
  );

  const canSimulateSwap = Boolean(
    baseMint &&
      !isSelfSwapPair &&
      authoritativeBaseDecimals !== null &&
      activeInputAmountUi > 0 &&
      activeAmountRaw !== "0",
  );

  // Valuation metrics (for collapsible Pool & Contract Details)
  const marketCapUsd =
    coinOverview?.marketCapUsd ?? poolDetail?.marketCapUsd ?? pool?.marketCapUsd ?? null;
  const fdvUsd =
    coinOverview?.fdvUsd ?? poolDetail?.fdvUsd ?? pool?.fdvUsd ?? null;
  const vol24h = poolDetail ? poolDetail.volumeUsd.h24 : pool?.volume24hUsd ?? null;
  const volToLiq = reserveUsd > 0 && vol24h != null ? vol24h / reserveUsd : null;
  const circulatingSupply = coinOverview?.circulatingSupply ?? null;
  const poolCreatedAt = poolDetail?.poolCreatedAt ?? pool?.poolCreatedAt ?? null;

  // On-chain security inputs for the unified 6-criteria checklist truth engine
  const cgSafety = solanaIntel?.coingecko;
  const onChain = solanaIntel?.onChain;
  const isToken2022 = onChain?.tokenProgram === "token-2022";
  const mintAuthorityActive = onChain?.ok
    ? Boolean(onChain.mintAuthority)
    : parseCoinGeckoAuthorityFlag(
        cgSafety?.mintAuthority ?? coinOverview?.mintAuthority ?? null,
      );
  const freezeAuthorityActive = onChain?.ok
    ? Boolean(onChain.freezeAuthority)
    : parseCoinGeckoAuthorityFlag(
        cgSafety?.freezeAuthority ?? coinOverview?.freezeAuthority ?? null,
      );
  const hasPermanentDelegate = Boolean(
    onChain?.extensions?.permanentDelegate ?? onChain?.permanentDelegate,
  );
  const transferFeeBps =
    onChain?.transferFeeBps ??
    onChain?.transferFeeBasisPoints ??
    onChain?.extensions?.transferFeeConfig?.transferFeeBasisPoints ??
    0;
  const hasTransferHook = Boolean(onChain?.extensions?.transferHook?.programId);
  const hasTransferHookAuthority = Boolean(
    !hasTransferHook && onChain?.extensions?.transferHook?.authority,
  );
  const isPaused = Boolean(onChain?.extensions?.pausableConfig?.paused);
  const defaultAccountStateFrozen =
    onChain?.extensions?.defaultAccountState?.toLowerCase() === "frozen";
  const hasMintCloseAuthority = Boolean(
    onChain?.extensions?.mintCloseAuthority ?? onChain?.mintCloseAuthority,
  );
  const hasConfigurableTransferFeeAuthority = Boolean(
    transferFeeBps === 0 && onChain?.extensions?.transferFeeConfig?.configAuthority,
  );
  const top10Pct = onChain?.top10SupplyPct ?? cgSafety?.top10HolderPct ?? null;
  const liveTvlUsd = poolDetail?.reserveUsd ?? pool?.reserveUsd ?? null;
  const liveVolume24hUsd = vol24h;
  const buys = poolDetail ? poolDetail.transactions.h24.buys : pool?.buys24h;
  const sells = poolDetail ? poolDetail.transactions.h24.sells : pool?.sells24h;
  const liveTxns24h = buys != null && sells != null ? buys + sells : null;
  const liveJupiterImpactPct =
    jupiterQuote?.source === "jupiter-live" &&
    typeof jupiterQuote.priceImpactPct === "number"
      ? jupiterQuote.priceImpactPct
      : null;

  const change24hPct =
    poolDetail?.priceChangePct.h24 ?? pool?.priceChange24h ?? null;
  const stressDropPct = useMemo(() => {
    const clean = baseSymbol.trim().replace(/^\$+/, "");
    const upper = clean.toUpperCase();
    if (
      upper === "USDC" ||
      upper === "USDT" ||
      upper === "PYUSD" ||
      upper === "USDS" ||
      upper === "USDG"
    ) {
      return 1;
    }
    if (upper === "PAXG" || upper === "XAUT") {
      return 5;
    }
    if (
      upper === "NVDAX" ||
      upper === "TSLAX" ||
      upper === "AAPLX" ||
      upper === "SPYX" ||
      upper === "QQQX" ||
      /^[A-Z]{2,6}x$/.test(clean)
    ) {
      return 10;
    }
    if (
      typeof change24hPct === "number" &&
      Number.isFinite(change24hPct) &&
      Math.abs(change24hPct) >= 15
    ) {
      return 30;
    }
    if (
      upper === "SOL" ||
      upper === "WSOL" ||
      upper === "WETH" ||
      upper === "ETH" ||
      upper === "CBBTC" ||
      upper === "WBTC" ||
      upper === "BTC" ||
      upper === "JITOSOL" ||
      upper === "MSOL" ||
      upper === "BSOL" ||
      upper === "JUP"
    ) {
      return 15;
    }
    return 30;
  }, [baseSymbol, change24hPct]);

  const inputPriceUsd = isBuySide ? (activeQuoteAsset === "SOL" ? solPriceUsd : 1) : activeLivePriceUsd;
  const effectiveRiskAmountUsd = activeInputAmountUi > 0 && inputPriceUsd > 0
    ? activeInputAmountUi * inputPriceUsd
    : 0;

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
        hasTransferHook,
        hasTransferHookAuthority,
        isPaused,
        defaultAccountStateFrozen,
        hasMintCloseAuthority,
        hasConfigurableTransferFeeAuthority,
        top10Pct,
        tvlUsd: liveTvlUsd,
        volume24hUsd: liveVolume24hUsd,
        txns24h: liveTxns24h,
        jupiterImpactPct: liveJupiterImpactPct,
        isHoneypot: cgSafety?.isHoneypot ?? null,
        tradeAmountUsd: effectiveRiskAmountUsd > 0 ? effectiveRiskAmountUsd : 200,
        stopLossPct: stressDropPct,
      }),
    [
      baseMint,
      baseSymbol,
      mintAuthorityActive,
      freezeAuthorityActive,
      isToken2022,
      hasPermanentDelegate,
      transferFeeBps,
      hasTransferHook,
      hasTransferHookAuthority,
      isPaused,
      defaultAccountStateFrozen,
      hasMintCloseAuthority,
      hasConfigurableTransferFeeAuthority,
      top10Pct,
      liveTvlUsd,
      liveVolume24hUsd,
      liveTxns24h,
      liveJupiterImpactPct,
      cgSafety?.isHoneypot,
      effectiveRiskAmountUsd,
      stressDropPct,
    ],
  );

  const requiresBuyIntel = isBuySide && baseMint !== SOL_MINT && baseMint !== USDC_MINT;
  const [intelExpiryTick, setIntelExpiryTick] = useState(0);
  useEffect(() => {
    if (!open || !requiresBuyIntel || intelObservedAt === null) return;
    const delay = intelObservedAt + INTEL_MAX_AGE_MS - Date.now() + 25;
    if (delay <= 0) return;
    const timer = window.setTimeout(() => {
      setIntelExpiryTick((n) => n + 1);
    }, Math.min(delay, 2_147_483_647));
    return () => window.clearTimeout(timer);
  }, [open, requiresBuyIntel, intelObservedAt, intelExpiryTick]);

  const intelIsExpired = Boolean(
    requiresBuyIntel &&
      solanaIntel &&
      !isFreshNow(intelObservedAt, INTEL_MAX_AGE_MS),
  );
  const refetchIntel = intelQuery.refetch;
  useEffect(() => {
    if (!open || !requiresBuyIntel || !solanaIntel || intelLoading) return;
    if (intelIsExpired) {
      void refetchIntel();
    }
  }, [open, requiresBuyIntel, solanaIntel, intelIsExpired, intelLoading, refetchIntel, swapAmountInput, lastFetchedAt, intelExpiryTick]);

  const intelPendingForBuy = requiresBuyIntel && intelLoading && (!solanaIntel || intelIsExpired);
  const liveAuditUnavailable = swapMode === "real" && requiresBuyIntel &&
    (intelQuery.isError || !solanaIntel || solanaIntel.onChain?.ok !== true || intelIsExpired);
  const verdictTier = verdict.level;
  const dangerConfirmKey = `${swapMode}:${baseMint}:${quoteMint}:${swapAmountInput}`;
  const validEntry = !!jupiterQuote && isLiveTicketQuote(jupiterQuote, intent) &&
    jupiterQuote.outputDecimals === activeOutputDecimals && canSimulateSwap;
  const exitQuote = useExitQuote(
    open && isBuySide && validEntry ? jupiterQuote : null, intent, quoteDecimals, lastFetchedAt, executing,
  );
  const matchingPool = poolDetail?.baseToken.address === baseMint &&
    (!pool || poolDetail.address === pool.address) ? poolDetail : null;
  const previous = useWorkbenchStore(s => unresolvedSwap(s.liveTrades, walletAddress ?? null, intent));
  const liveBlock = liveAuditUnavailable
    ? t("Chưa xác minh được mint trên chuỗi. Đã khóa mua trên Mainnet.", "On-chain mint verification unavailable. Live buy blocked.")
    : previous && isAwaitingStatus(previous)
    ? t("Lệnh trùng đang chờ xác nhận. Xem Danh mục.", "Identical swap pending. Check Portfolio.")
    : jitoMev && swapMode === "real"
    ? t("Hãy tắt tip Jito để ký. Tip chỉ dành cho mô phỏng.", "Turn off Jito tip to sign. Tips are simulation-only.")
    : !open || !validEntry
    ? t("Cần báo giá Jupiter mới khớp lệnh.", "Waiting for a matching Jupiter quote.")
    : isBuySide && verdictTier === "danger"
      ? t("Đã khóa mua do rủi ro cao.", "High risk. Live buy blocked.")
      : isBuySide && !exitQuote.value
        ? t("Cần xác minh báo giá bán lại.", "Waiting for a verified exit quote.")
        : (isBuySide && (exitQuote.value?.exitImpactPct ?? 0) >= 10) || jupiterQuote.priceImpactPct >= 10
          ? t("Tác động giá từ 10%. Đã khóa ký.", "Price impact ≥10%. Signing blocked.")
          : null;
  const awaitingDangerConfirm =
    swapMode === "demo" &&
    isBuySide &&
    verdictTier === "danger" &&
    paperDangerConfirmScope === dangerConfirmKey;

  const {
    swapStatus,
    simLoading,
    simResult,
    simError,
    handleSimulateSwap,
    handlePrepareAndSignSwap,
    handleExecutePaperTrade,
  } = useSwapExecution({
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
    isIntelExpiredForSign: () =>
      swapMode === "real" &&
      requiresBuyIntel &&
      (intelObservedAt === null || !fresh(intelObservedAt, Date.now(), INTEL_MAX_AGE_MS)),
    onRefreshExpiredIntel: () => {
      if (!intelLoading) void refetchIntel();
    },
    verdictTier,
    dangerConfirmKey,
    paperDangerConfirmScope,
    setPaperDangerConfirmScope,
    jupiterQuote,
    solPriceUsd,
    activeLivePriceUsd,
    walletAddress: walletAddress ?? null,
    walletProvider: walletProvider ?? null,
    paperWallet,
    heldActivePosition,
    setPaperWallet,
    recordLiveTrade,
    requestWalletRefresh,
    onClearSellInput: () => setSellInputByMint({ mint: baseMint, value: "" }),
  });

  const quoteCountdownSec = useQuoteRefresh(ticketKey, executing, ticket);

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
    return "—";
  })();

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

  const slippageLabel = formatSlippageBpsLabel(slippageBps);
  const rawQuoteRate = computeQuoteRateUsd({
    side: tradeSide,
    inAmountUi: activeInputAmountUi,
    outAmountUi: jupiterQuote?.outAmountUi ?? null,
    fallbackSpotPriceUsd: activeLivePriceUsd,
  });
  const effectiveQuoteRateUsd =
    activeQuoteAsset === "SOL" &&
    typeof jupiterQuote?.outAmountUi === "number" &&
    jupiterQuote.outAmountUi > 0
      ? solPriceUsd > 0
        ? rawQuoteRate * solPriceUsd
        : activeLivePriceUsd
      : rawQuoteRate;

  const handleToggleSellUnit = () => {
    const nextUnit: "token" | "usd" = sellInputUnit === "token" ? "usd" : "token";
    setSellInputUnit(nextUnit);
    if (sellAmountInput && activeLivePriceUsd > 0) {
      const anchor = sellToggleAnchorRef.current;
      if (nextUnit === "usd") {
        const tokenQty = parsePositiveDecimal(sellAmountInput, 1_000_000_000_000_000);
        if (tokenQty > 0) {
          const usdStr = formatEditableQuantity(tokenQty * activeLivePriceUsd, 2);
          sellToggleAnchorRef.current = {
            mint: baseMint,
            tokenInput: sellAmountInput,
            usdInput: usdStr,
          };
          setSellAmountInput(usdStr);
        }
      } else if (
        anchor &&
        anchor.mint === baseMint &&
        anchor.usdInput === sellAmountInput
      ) {
        setSellAmountInput(anchor.tokenInput);
      } else {
        const usdVal = parsePositiveDecimal(sellAmountInput, 1_000_000);
        if (usdVal > 0) {
          sellToggleAnchorRef.current = null;
          setSellAmountInput(
            formatEditableQuantity(
              usdVal / activeLivePriceUsd,
              resolvedBaseDecimals,
            ),
          );
        }
      }
    }
  };

  const stopEventPropagation = (e: React.SyntheticEvent) => {
    e.stopPropagation();
  };

  const realWalletHoldings =
    walletPortfolio?.holdings.filter((h) => h.amount > 0 && h.valueUsd >= 0.01) ??
    [];
  const walletHoldingsCount =
    swapMode === "demo"
      ? paperStats.positions.length
      : realWalletHoldings.length;

  return (
    <aside
      aria-label={t(
        "Hoán đổi Jupiter và ví tài sản",
        "Jupiter Swap and wallet holdings",
      )}
      className={`@container ${open ? "flex" : "hidden"} h-full ${
        className ?? "w-[348px]"
      } max-w-full shrink-0 flex-col overflow-hidden bg-surface-1`}
    >
      {/* Full-bleed 36px Header Bar — Clean 2-Tab Mode Switcher: Hoán đổi | Ví */}
      <div className="flex h-9 shrink-0 items-center justify-between gap-1.5 border-b border-border bg-surface-0 px-2.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <div
            role="tablist"
            aria-label={t("Chế độ bảng bên phải", "Right sidebar mode")}
            className="nodrag nopan inline-flex h-7 items-center gap-0.5 rounded-[var(--radius-control)] border border-border bg-surface-1 p-0.5 text-[11.5px]"
          >
            <button
              type="button"
              role="tab"
              data-testid="right-rail-tab-swap"
              aria-selected={activeRailTab === "swap"}
              onClick={() => setActiveRailTab("swap")}
              className={`inline-flex h-full cursor-pointer items-center gap-1 rounded-[3px] px-2 transition-colors ${
                activeRailTab === "swap"
                  ? "bg-surface-3 font-semibold text-zinc-50"
                  : "font-medium text-zinc-400 hover:text-zinc-100"
              }`}
            >
              <Route
                className={`h-3 w-3 shrink-0 ${
                  activeRailTab === "swap" ? "text-zinc-100" : "text-zinc-500"
                }`}
                aria-hidden="true"
              />
              <span className="whitespace-nowrap">{t("Hoán đổi", "Swap")}</span>
            </button>
            <button
              type="button"
              role="tab"
              data-testid="right-rail-tab-wallet"
              aria-selected={activeRailTab === "wallet"}
              onClick={() => setActiveRailTab("wallet")}
              className={`inline-flex h-full cursor-pointer items-center gap-1 rounded-[3px] px-2 transition-colors ${
                activeRailTab === "wallet"
                  ? "bg-surface-3 font-semibold text-zinc-50"
                  : "font-medium text-zinc-400 hover:text-zinc-100"
              }`}
            >
              <Wallet
                className={`h-3 w-3 shrink-0 ${
                  activeRailTab === "wallet" ? "text-zinc-100" : "text-zinc-500"
                }`}
                aria-hidden="true"
              />
              <span className="whitespace-nowrap">{t("Ví", "Wallet")}</span>
              {walletHoldingsCount > 0 && (
                <span className="font-mono text-[10.5px] tabular-nums text-zinc-400">
                  · {walletHoldingsCount}
                </span>
              )}
            </button>
          </div>
          {activeRailTab === "swap" &&
            (isQuoteFetching || detailLoading || intelLoading) && (
              <Loader2
                className="h-3 w-3 shrink-0 animate-spin text-zinc-400"
                aria-hidden="true"
              />
            )}
        </div>

        {activeRailTab === "swap" && (
          <div className="flex shrink-0 items-center gap-1">
            <SwapSettingsPopover
              open={slippageOpen}
              onOpenChange={setSlippageOpen}
              triggerRef={slippageTriggerRef}
              contentRef={slippageContentRef}
              slippageBps={slippageBps}
              customSlippageInput={customSlippageInput}
              priorityFeeTier={priorityFeeTier}
              jitoMev={jitoMev}
              onSelectPresetSlippage={(presetBps) => {
                setSlippageBps(presetBps);
                setCustomSlippageInput("");
                persistSwapSettings(presetBps, priorityFeeTier, jitoMev);
              }}
              onChangeCustomSlippage={(cleanInput, nextBps) => {
                setCustomSlippageInput(cleanInput);
                if (nextBps !== null) {
                  setSlippageBps(nextBps);
                  persistSwapSettings(nextBps, priorityFeeTier, jitoMev);
                }
              }}
              onSelectPriorityTier={(tier) => {
                setPriorityFeeTier(tier);
                persistSwapSettings(slippageBps, tier, jitoMev);
              }}
              onToggleJitoMev={(next) => {
                setJitoMev(next);
                persistSwapSettings(slippageBps, priorityFeeTier, next);
              }}
              stopEventPropagation={stopEventPropagation}
            />
          </div>
        )}
      </div>

      {/* Scrollable Body — Decoupled Swap vs Wallet Surfaces */}
      <div className="daneon-scroll min-h-0 flex-1 overflow-y-auto">
        {activeRailTab === "swap" ? (
          <>
            {error && (
              <div className="border-b border-border p-2.5">
                <PanelState
                  status="error"
                  compact
                  description={error}
                  updatedAt={effectiveUpdatedAt}
                  onRetry={onRetry}
                />
              </div>
            )}

            <VerdictChecklistCard
              verdict={verdict}
              effectiveRiskAmountUsd={effectiveRiskAmountUsd}
              hasValidOrderAmount={effectiveRiskAmountUsd > 0}
              stressDropPct={stressDropPct}
              baseSymbol={baseSymbol}
              isBuySide={isBuySide}
              quoteSymbol={quoteSymbol}
              liveImpactPct={liveJupiterImpactPct}
              intelPending={!solanaIntel && (intelLoading || (detailLoading && !intelError))}
              intelError={Boolean(intelError) || (!!onChain && !onChain.ok)}
              rpcVerified={onChain?.ok === true}
              onRetryIntel={() => void intelQuery.refetch()}
            />

            <section className="space-y-2.5 px-3 pt-3 pb-3">
              {isSelfSwapPair && (
                <div
                  role="alert"
                  data-testid="self-swap-blocked-alert"
                  className="rounded-[var(--radius-control)] border border-amber-400/40 bg-amber-400/10 px-2.5 py-2 text-[11px] text-amber-200"
                >
                  {t(
                    `Không thể hoán đổi cùng một đồng (${baseSymbol} → ${quoteSymbol}). Hãy chọn cặp khác hoặc chuyển đơn vị thanh toán sang SOL.`,
                    `Cannot swap identical tokens (${baseSymbol} → ${quoteSymbol}). Select another pair or switch counter-asset to SOL.`,
                  )}
                </div>
              )}
              <JupiterSwapForm
                swapMode={swapMode}
                liveBlock={liveBlock}
                missingHolderShare={isBuySide && baseMint !== SOL_MINT && top10Pct === null && !intelPendingForBuy}
                exitQuote={exitQuote}
                poolPriceAt={poolPriceAt}
                poolPriceStale={poolPriceStale}
                referencePrice={matchingPool?.priceUsd}
                sizeMarket={open && isBuySide && canSimulateSwap && !isDemoSolQuoteMode &&
                  authoritativeBaseDecimals !== null ? {
                    poolAddress,
                    rpc: intelError ? null : onChain,
                    poolSymbol: matchingPool?.quoteToken.symbol ?? pool?.quoteSymbol,
                    poolQuoteMint: matchingPool?.quoteToken.address ?? pool?.quoteMint ?? "",
                    image: matchingPool?.baseToken.imageUrl,
                    dex: matchingPool?.dexName ?? pool?.dexName,
                    request: {
                      intent, quoteDecimals, baseDecimals: authoritativeBaseDecimals,
                      minimumRaw: swapMode === "demo" ? uiAmountToRawString(MIN_DEMO_BUY_USD, quoteDecimals) : "1",
                    },
                  } : null}
                isBuySide={isBuySide}
                onSelectSide={(side) => {
                  setTradeSide(side);
                  setPaperDangerConfirmScope(null);
                }}
                isSolQuotedPool={isSolQuotedPool}
                activeQuoteAsset={activeQuoteAsset}
                onSelectQuoteAsset={setActiveQuoteAsset}
                baseSymbol={baseSymbol}
                quoteSymbol={quoteSymbol}
                resolvedBaseDecimals={resolvedBaseDecimals}
                activeLivePriceUsd={activeLivePriceUsd}
                solPriceUsd={solPriceUsd}
                swapAmountInput={swapAmountInput}
                onChangeBuyInput={(val) => {
                  setSwapAmountInput(val);
                  setPaperDangerConfirmScope(null);
                }}
                parsedBuyAmount={parsedBuyAmount}
                invalidDecimals={invalidPrecision ? typedDecimals : null}
                isBuyNegativeInput={isBuyNegativeInput}
                isBuyOverBalance={isBuyOverBalance}
                isDemoBuyOverBalance={isDemoBuyOverBalance}
                isDemoDustBuy={isDemoDustBuy}
                isRealBuyOverBalance={isRealBuyOverBalance}
                effectiveBuyBalance={effectiveBuyBalance}
                demoUsdcBalance={paperWallet.usdcBalance}
                realQuoteBalance={realQuoteBalance}
                prefillFlash={prefillFlash}
                sellInputUnit={sellInputUnit}
                onSetSellInputUnit={setSellInputUnit}
                onToggleSellUnit={handleToggleSellUnit}
                sellAmountInput={sellAmountInput}
                onChangeSellInput={setSellAmountInput}
                parsedSellAmount={parsedSellAmount}
                isSellNegativeInput={isSellNegativeInput}
                isSellOverBalance={isSellOverBalance}
                isDemoSellOverBalance={isDemoSellOverBalance}
                isDemoDustSell={isDemoDustSell}
                isRealSellOverBalance={isRealSellOverBalance}
                isDemoZeroSellBalance={isDemoZeroSellBalance}
                hasHeldDemoPosition={Boolean(heldActivePosition)}
                heldActivePosition={heldActivePosition}
                availableSellBalance={availableSellBalance}
                jupiterQuote={jupiterQuote}
                jupiterError={jupiterError}
                isQuoteFetching={isQuoteFetching}
                activeInputAmountUi={activeInputAmountUi}
                quoteCountdownSec={quoteCountdownSec}
                onRefreshQuote={ticket.refresh}
                routePopoverOpen={routePopoverOpen}
                onRoutePopoverOpenChange={setRoutePopoverOpen}
                routeTriggerRef={routeTriggerRef}
                routeContentRef={routeContentRef}
                routeLabelText={routeLabelText}
                slippageLabel={slippageLabel}
                priorityFeeTier={priorityFeeTier}
                jitoMev={jitoMev}
                rawQuoteRate={rawQuoteRate}
                effectiveQuoteRateUsd={effectiveQuoteRateUsd}
                stopEventPropagation={stopEventPropagation}
                isDemoSolQuoteMode={isDemoSolQuoteMode}
                awaitingDangerConfirm={awaitingDangerConfirm}
                onCancelDangerConfirm={() => setPaperDangerConfirmScope(null)}
                swapStatus={swapStatus}
                canSimulateSwap={canSimulateSwap && validEntry}
                canSignWithWallet={canSignWithWallet}
                intelPendingForBuy={intelPendingForBuy}
                simLoading={simLoading}
                paperExecuting={paperExecuting}
                swapSigning={swapSigning}
                walletAddress={walletAddress ?? null}
                jupiterSwapUrl={jupiterSwapUrl}
                onSimulateSwap={() => void handleSimulateSwap()}
                onExecutePaperTrade={(bypass) => {
                  freezeSellAmount();
                  void handleExecutePaperTrade(bypass);
                }}
                onPrepareAndSignSwap={() => {
                  freezeSellAmount();
                  void handlePrepareAndSignSwap();
                }}
                onOpenWalletConnect={onOpenWalletConnect}
              />

              {(simError || (swapMode === "real" && simResult)) && (
                <MainnetSimReceipt
                  simResult={simResult}
                  simError={simError}
                  fallbackImpactPct={liveJupiterImpactPct}
                  hasWalletProvider={Boolean(walletProvider)}
                />
              )}
            </section>

            <div className="border-t border-border px-3 py-2.5">
              <PoolContractAccordion
                marketCapUsd={marketCapUsd}
                fdvUsd={fdvUsd}
                reserveUsd={reserveUsd}
                volToLiq={volToLiq}
                circulatingSupply={circulatingSupply}
                formattedCreatedDate={formattedCreatedDate}
                baseMint={baseMint}
                poolAddress={poolAddress}
                copiedKey={copiedKey}
                onCopy={(text, key) => void handleCopy(text, key)}
                solscanTokenUrl={solscanTokenUrl}
                coingeckoUrl={coingeckoUrl}
                geckoTerminalUrl={geckoTerminalUrl}
              />
            </div>
          </>
        ) : (
          <div
            data-testid="right-rail-wallet-panel"
            className="space-y-3 p-3"
          >
            {swapMode === "demo" ? (
              <DemoPortfolioMini
                paperStats={paperStats}
                trades={paperWallet.trades.filter(tr => !tr.demoReceipt)}
                baseMint={baseMint}
                imageUrlByMint={imageUrlByMint}
                onOpenPortfolioTab={onOpenPortfolioTab}
                onQuickSellPosition={(pos) => {
                  setActiveRailTab("swap");
                  if (pos.mint === baseMint) {
                    setTradeSide("sell");
                    setSellInputUnit("token");
                    setSellAmountInput(
                      formatEditableQuantity(
                        pos.amount,
                        resolvedBaseDecimals,
                      ),
                    );
                    return;
                  }
                  const matchedPool =
                    allPools?.find((p) => p.address === pos.poolAddress) ??
                    allPools?.find((p) => p.baseMint === pos.mint) ??
                    null;
                  const targetAddr = matchedPool?.address || pos.poolAddress || "";
                  setPendingCrossPoolSell({
                    mint: pos.mint,
                    amount: pos.amount,
                    decimals: pos.decimals ?? 6,
                  });
                  onSelectPoolForSell?.(targetAddr, pos.symbol);
                }}
              />
            ) : walletPortfolio ? (
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                    {t("Tài sản", "Holdings")}
                  </span>
                  {onOpenPortfolioTab && (
                    <button
                      type="button"
                      data-testid="sidebar-open-portfolio-btn"
                      onClick={onOpenPortfolioTab}
                      className="nodrag nopan inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium text-zinc-300 transition-colors hover:text-zinc-100"
                    >
                      <span>{t("Danh mục", "Portfolio")} →</span>
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-2 divide-x divide-border border-y border-border py-2.5">
                  <div className="pr-3">
                    <div className="text-[11px] text-zinc-400">
                      {t("Tổng tài sản", "Total Equity")}
                    </div>
                    <div className="mt-1 font-mono text-sm font-semibold tabular-nums text-zinc-50">
                      $
                      {walletPortfolio.totalValueUsd.toLocaleString("en-US", {
                        minimumFractionDigits: 2,
                        maximumFractionDigits: 2,
                      })}
                    </div>
                  </div>
                  <div className="pl-3">
                    <div className="text-[11px] text-zinc-400">SOL</div>
                    <div className="mt-1 font-mono text-sm font-semibold tabular-nums text-zinc-100">
                      {walletPortfolio.solBalance.toLocaleString("en-US", {
                        maximumFractionDigits: 3,
                      })}{" "}
                      SOL
                    </div>
                  </div>
                </div>

                {realWalletHoldings.length > 0 && (
                  <div className="divide-y divide-border/70">
                    {realWalletHoldings.slice(0, 8).map((h) => (
                      <div
                        key={h.mint}
                        className="flex items-center justify-between gap-2 py-2 text-xs"
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <CoinIcon
                            symbol={h.symbol}
                            mint={h.mint}
                            imageUrl={h.logoUrl ?? imageUrlByMint[h.mint]}
                            size={18}
                          />
                          <div className="flex min-w-0 items-center gap-1.5">
                            <span className="truncate font-semibold text-zinc-100">
                              {h.symbol}
                            </span>
                            <span className="truncate font-mono text-[11px] tabular-nums text-zinc-400">
                              ·{" "}
                              {h.amount.toLocaleString("en-US", {
                                maximumFractionDigits: 4,
                              })}
                            </span>
                          </div>
                        </div>
                        <span className="shrink-0 font-mono text-xs font-semibold tabular-nums text-zinc-100">
                          $
                          {h.valueUsd.toLocaleString("en-US", {
                            minimumFractionDigits: 2,
                            maximumFractionDigits: 2,
                          })}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-3 py-4 text-center">
                <p className="text-xs text-zinc-400">
                  {t("Chưa kết nối ví Solana.", "No Solana wallet connected.")}
                </p>
                <div className="flex flex-col gap-1.5">
                  {onOpenWalletConnect && (
                    <button
                      type="button"
                      onClick={onOpenWalletConnect}
                      className="nodrag nopan inline-flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-[var(--radius-control)] bg-btn-primary px-3 py-1.5 text-xs font-semibold text-btn-primary-fg transition-colors hover:bg-btn-primary-hover"
                    >
                      <Wallet className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{t("Kết nối ví", "Connect Wallet")}</span>
                    </button>
                  )}
                  {onOpenPortfolioTab && (
                    <button
                      type="button"
                      data-testid="sidebar-open-portfolio-btn"
                      onClick={onOpenPortfolioTab}
                      className="nodrag nopan inline-flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-[var(--radius-control)] border border-border bg-surface-1 px-2.5 py-1.5 text-xs font-medium text-zinc-200 transition-colors hover:border-border-focus hover:bg-surface-2"
                    >
                      <PieChart
                        className="h-3.5 w-3.5 text-zinc-400"
                        aria-hidden="true"
                      />
                      <span>{t("Danh mục", "Portfolio")}</span>
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}
